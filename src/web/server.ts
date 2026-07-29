/**
 * WebServer: one HTTP + WebSocket server, started lazily on first connect.
 *
 * Routes:
 *   GET /                -> dashboard listing connected sessions with links
 *   GET /s/<name>/       -> xterm.js terminal page for that session
 *   WS  /s/<name>/pty    -> bidirectional PTY bridge (binary = input, text = JSON control)
 *   WS  /s/<name>/events -> status/event stream for the terminal status bar
 *
 * Page HTML and PTY-stream tinting live in ./render.ts; this file only wires
 * up HTTP + WebSocket. Multiple sessions share this single server; each gets
 * its own page and its own live terminal. Multiple browser tabs can attach to
 * the same session.
 */

import http from "node:http";
import { WebSocketServer, type WebSocket } from "ws";
import type { SessionManager } from "../session-manager.ts";
import type { SharedTerminal } from "../shared-terminal.ts";
import { renderDashboard, renderTerminal } from "./render.ts";

export class WebServer {
	private server?: http.Server;
	private wss?: WebSocketServer;
	port = 0;
	url = "";

	constructor(private manager: SessionManager) {}

	async start(): Promise<void> {
		if (this.server) return;
		this.server = http.createServer((req, res) => this.handleHttp(req, res));
		this.wss = new WebSocketServer({ noServer: true });
		this.server.on("upgrade", (req, socket, head) => this.handleUpgrade(req, socket, head));

		this.port = await new Promise<number>((resolve) => {
			this.server!.listen(0, "127.0.0.1", () => {
				const addr = this.server!.address();
				resolve(typeof addr === "object" && addr ? addr.port : 0);
			});
		});
		this.url = `http://127.0.0.1:${this.port}`;
	}

	private handleHttp(req: http.IncomingMessage, res: http.ServerResponse): void {
		const url = req.url || "/";
		const path = new URL(url, "http://localhost").pathname;
		if (path === "/" || path === "/index.html") {
			res.setHeader("content-type", "text/html; charset=utf-8");
			res.end(renderDashboard(this.manager));
			return;
		}
		const m = path.match(/^\/s\/([^/]+)\/?$/);
		if (m) {
			const name = decodeURIComponent(m[1]);
			const term = this.manager.get(name);
			res.setHeader("content-type", "text/html; charset=utf-8");
			res.end(renderTerminal(name, term ? { host: term.host, user: term.user, port: term.port } : undefined));
			return;
		}
		res.statusCode = 404;
		res.end("not found");
	}

	private handleUpgrade(req: http.IncomingMessage, socket: import("net").Socket, head: Buffer): void {
		const url = req.url || "";
		const pty = url.match(/^\/s\/([^/]+)\/pty$/);
		const events = url.match(/^\/s\/([^/]+)\/events$/);
		if (!pty && !events) {
			socket.destroy();
			return;
		}
		const name = decodeURIComponent((pty || events)![1]);
		const term = this.manager.get(name);
		if (!term) {
			socket.destroy();
			return;
		}
		this.wss!.handleUpgrade(req, socket, head, (ws) => {
			if (pty) this.attachPty(ws, term);
			else this.attachEvents(ws, term);
		});
	}

	private attachPty(ws: WebSocket, term: SharedTerminal): void {
		// Forward PTY output verbatim. Pi's commands are labelled with a `[pi]`
		// prefix by buildInjection (see marker.ts); the OSC 9 markers pass through
		// and are ignored by xterm.js, so no stream rewriting is needed here.
		const removeTap = term.addTap((chunk) => {
			if (ws.readyState === ws.OPEN) ws.send(chunk);
		});
		// Input from client: binary = raw keystrokes, text = JSON control.
		ws.on("message", (data, isBinary) => {
			if (isBinary) {
				term.sendInput(Buffer.from(data as Buffer));
			} else {
				try {
					const msg = JSON.parse(data.toString());
					if (msg.type === "resize" && msg.cols && msg.rows) {
						term.resize(Number(msg.cols), Number(msg.rows));
					}
				} catch {}
			}
		});
		ws.on("close", removeTap);
		ws.on("error", removeTap);
	}

	private attachEvents(ws: WebSocket, term: SharedTerminal): void {
		const unsub = term.onEvent((text) => {
			if (ws.readyState === ws.OPEN) ws.send(text);
		});
		ws.on("close", unsub);
		ws.on("error", unsub);
	}

	async stop(): Promise<void> {
		this.wss?.close();
		if (this.server) await new Promise<void>((r) => this.server!.close(() => r()));
		this.server = undefined;
		this.wss = undefined;
	}
}
