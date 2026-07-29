/**
 * WebServer: one HTTP + WebSocket server, started lazily on first connect.
 *
 * Routes:
 *   GET /                -> dashboard listing connected sessions with links
 *   GET /s/<name>/       -> xterm.js terminal page for that session
 *   WS  /s/<name>/pty    -> bidirectional PTY bridge (binary = input, text = JSON control)
 *   WS  /s/<name>/events -> status/event stream for the terminal status bar
 *
 * Multiple sessions share this single server; each gets its own page and
 * its own live terminal. Multiple browser tabs can attach to the same session.
 */

import http from "node:http";
import { WebSocketServer, type WebSocket } from "ws";
import type { SessionManager } from "../session-manager.ts";
import type { SharedTerminal } from "../shared-terminal.ts";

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
			res.end(dashboardHtml(this.manager));
			return;
		}
		const m = path.match(/^\/s\/([^/]+)\/?$/);
		if (m) {
			const name = decodeURIComponent(m[1]);
			res.setHeader("content-type", "text/html; charset=utf-8");
			res.end(terminalHtml(name, this.url));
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
		// Send output to this client.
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

function dashboardHtml(manager: SessionManager): string {
	const rows = manager
		.listConnected()
		.map(
			(t) =>
				`<tr><td><a href="/s/${encodeURIComponent(t.name)}/">${escapeHtml(t.name)}</a></td>` +
				`<td>${escapeHtml(t.status)}</td>` +
				`<td>${t.webUrl ? `<a href="${t.webUrl}/s/${encodeURIComponent(t.name)}/">open</a>` : ""}</td></tr>`,
		)
		.join("");
	return `<!doctype html><html><head><meta charset="utf-8">
<title>pi-ssh-manager</title>
<style>
body{font:14px -apple-system,system-ui,sans-serif;max-width:760px;margin:40px auto;padding:0 16px;color:#222}
h1{font-size:18px} a{color:#2563eb} table{border-collapse:collapse;width:100%}
td,th{text-align:left;padding:6px 8px;border-bottom:1px solid #eee}
.empty{color:#888} code{background:#f4f4f4;padding:1px 4px;border-radius:3px}
</style></head><body>
<h1>pi-ssh-manager — connected servers</h1>
<p>Use <code>/ssh connect &lt;name&gt;</code> in pi to connect a server. Each connected server gets its own live terminal below.</p>
<table><thead><tr><th>server</th><th>status</th><th></th></tr></thead><tbody>
${rows || `<tr><td colspan="3" class="empty">No servers connected yet.</td></tr>`}
</tbody></table>
</body></html>`;
}

function terminalHtml(name: string, baseUrl: string): string {
	return `<!doctype html><html><head><meta charset="utf-8">
<title>${escapeHtml(name)} — ssh</title>
<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/@xterm/xterm@5.5.0/css/xterm.min.css">
<style>
html,body{height:100%;margin:0;background:#1e1e2e}
#bar{height:24px;background:#11111b;color:#cdd6f4;font:12px ui-monospace,monospace;
  display:flex;align-items:center;padding:0 10px;gap:10px}
#bar .name{font-weight:600}
#bar .status{color:#a6adc8;flex:1;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
#bar a{color:#89b4fa;text-decoration:none}
#term{position:absolute;top:24px;left:0;right:0;bottom:0}
</style></head><body>
<div id="bar"><span class="name">${escapeHtml(name)}</span><span class="status">connecting…</span><a href="/">dashboard</a></div>
<div id="term"></div>
<script src="https://cdn.jsdelivr.net/npm/@xterm/xterm@5.5.0/lib/xterm.min.js"></script>
<script src="https://cdn.jsdelivr.net/npm/@xterm/addon-fit@0.10.0/lib/addon-fit.min.js"></script>
<script>
const name = ${JSON.stringify(name)};
// CDN UMD bundles export as { FitAddon: Class } on window; normalize.
const FitAddonCtor = (typeof FitAddon === "function") ? FitAddon : (window.FitAddon && window.FitAddon.FitAddon) || FitAddon;
const term = new Terminal({ cursorBlink: true, fontFamily: "ui-monospace,monospace", fontSize: 13 });
const fit = new FitAddonCtor(); term.loadAddon(fit);
term.open(document.getElementById("term")); fit.fit();

const ws = new WebSocket(\`ws\${location.origin.slice(4)}/s/\${encodeURIComponent(name)}/pty\`);
const ev = new WebSocket(\`ws\${location.origin.slice(4)}/s/\${encodeURIComponent(name)}/events\`);
ws.binaryType = "arraybuffer";
const statusEl = document.querySelector("#bar .status");

ws.onopen = () => { statusEl.textContent = "connected"; sendResize(); };
ws.onmessage = e => { const buf = e.data instanceof ArrayBuffer ? new Uint8Array(e.data) : new Uint8Array(BufferFromText(e.data)); term.write(buf); };
ws.onclose = () => { showDisconnectOverlay(); };
ev.onmessage = e => {
  if (e.data === "__CLOSE__") { showDisconnectOverlay(); return; }
  statusEl.textContent = e.data;
};

// Cover the terminal with a non-interactive overlay marking it disconnected.
// Browsers block window.close() for tabs not opened by script, so instead of
// closing/redirecting we just dim the page and clearly mark the state, with a
// link back to the dashboard and the reconnect command.
function showDisconnectOverlay() {
  statusEl.textContent = "disconnected";
  if (document.getElementById("__disconnect__")) return;
  const ov = document.createElement("div");
  ov.id = "__disconnect__";
  ov.style.cssText = "position:fixed;inset:0;z-index:9999;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:16px;background:rgba(17,17,27,0.86);backdrop-filter:blur(2px);color:#cdd6f4;font:14px ui-monospace,monospace";
  ov.innerHTML =
    '<div style="font-size:40px">🔌</div>' +
    '<div style="font-size:18px;font-weight:600">This server has been disconnected</div>' +
    '<div style="color:#a6adc8">The SSH session was closed. Reconnect from pi with <code style="background:#313244;padding:2px 6px;border-radius:4px">/ssh connect ' + name + '</code></div>' +
    '<a href="/" style="color:#89b4fa;text-decoration:none;padding:8px 16px;border:1px solid #45475a;border-radius:6px">← back to dashboard</a>';
  document.body.appendChild(ov);
}

term.onData(d => { if (ws.readyState === 1) ws.send(new TextEncoder().encode(d)); });
term.onResize(({cols, rows}) => sendResize(cols, rows));
window.addEventListener("resize", () => fit.fit());
function sendResize(cols, rows){ cols = cols || term.cols; rows = rows || term.rows;
  if (ws.readyState === 1) ws.send(JSON.stringify({ type: "resize", cols, rows })); }

function BufferFromText(s){ const a = new Uint8Array(s.length); for (let i=0;i<s.length;i++) a[i]=s.charCodeAt(i)&0xff; return a; }
</script>
</body></html>`;
}

function escapeHtml(s: string): string {
	return s
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;");
}
