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
			const term = this.manager.get(name);
			res.setHeader("content-type", "text/html; charset=utf-8");
			res.end(terminalHtml(name, this.url, term ? { host: term.host, user: term.user, port: term.port } : undefined));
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
		// Send output to this client, tinting Pi's command output region so it's
		// visually distinct from user-typed commands. We detect the OSC 9
		// PISTART/PIDONE markers in the raw stream and wrap the region with ANSI
		// color codes for the web client only (Pi's own MarkerParser sees the raw
		// stream on a separate tap, so its captured result is unaffected).
		const fmt = new WebFormatter();
		const removeTap = term.addTap((chunk) => {
			if (ws.readyState === ws.OPEN) ws.send(fmt.feed(chunk));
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
	const connected = manager.listConnected();
	const cards = connected
		.map((t) => {
			const enc = encodeURIComponent(t.name);
			const isActive = t.name === manager.getActiveName();
			const statusColor = t.status === "connected" ? "#a6e3a1" : t.status === "connecting" ? "#f9e2af" : "#f38ba8";
			const statusBg = t.status === "connected" ? "rgba(166,227,161,0.12)" : t.status === "connecting" ? "rgba(249,226,175,0.12)" : "rgba(243,139,168,0.12)";
			return `<a class="card${isActive ? " active" : ""}" href="/s/${enc}/">
				<div class="card-head">
					<span class="card-name">${escapeHtml(t.name)}</span>
					<span class="badge" style="color:${statusColor};background:${statusBg}">● ${escapeHtml(t.status)}</span>
				</div>
				<div class="card-meta">${escapeHtml(t.user)}@${escapeHtml(t.host)}:${t.port}${isActive ? " · active" : ""}</div>
			</a>`;
		})
		.join("");
	return `<!doctype html><html><head><meta charset="utf-8">
<title>pi-ssh-manager</title>
<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'%3E%3Ctext y='.9em' font-size='90'%3E🖥️%3C/text%3E%3C/svg%3E">
<style>
:root{--bg:#1e1e2e;--surface:#181825;--surface2:#313244;--text:#cdd6f4;--sub:#a6adc8;--muted:#6c7086;--accent:#89b4fa;--green:#a6e3a1;--border:#45475a}
*{box-sizing:border-box}
body{font:14px -apple-system,system-ui,sans-serif;background:var(--bg);color:var(--text);margin:0;min-height:100vh;padding:32px 16px}
.wrap{max-width:680px;margin:0 auto}
h1{font-size:20px;margin:0 0 4px;display:flex;align-items:center;gap:8px}
h1 .logo{font-size:24px}
.sub{color:var(--muted);font-size:13px;margin-bottom:24px}
.hint{background:var(--surface);border:1px solid var(--border);border-radius:10px;padding:12px 16px;color:var(--sub);font-size:13px;margin-bottom:20px}
.hint code{background:var(--surface2);padding:2px 6px;border-radius:4px;color:var(--accent);font:12px ui-monospace,monospace}
.cards{display:grid;gap:12px}
.card{display:block;text-decoration:none;color:inherit;background:var(--surface);border:1px solid var(--border);border-radius:12px;padding:14px 16px;transition:border-color .15s,transform .1s}
.card:hover{border-color:var(--accent);transform:translateY(-1px)}
.card.active{border-color:var(--green)}
.card-head{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:6px}
.card-name{font-weight:600;font-size:15px}
.badge{font-size:11px;font:11px ui-monospace,monospace;padding:2px 8px;border-radius:999px;white-space:nowrap}
.card-meta{color:var(--muted);font:12px ui-monospace,monospace}
.empty{color:var(--muted);text-align:center;padding:40px 0;font-size:13px}
</style></head><body>
<div class="wrap">
<h1><span class="logo">🖥️</span> pi-ssh-manager</h1>
<div class="sub">shared SSH terminal · ${connected.length} server${connected.length === 1 ? "" : "s"} connected</div>
<div class="hint">Connect more servers in pi with <code>/ssh connect &lt;name|user@host&gt;</code>. Click a card to open its live terminal.</div>
<div class="cards">
${cards || `<div class="empty">No servers connected yet.<br>Run <code>/ssh connect</code> in pi to start.</div>`}
</div>
</div>
</body></html>`;
}

function terminalHtml(name: string, baseUrl: string, info?: { host: string; user: string; port: number }): string {
	const host = info?.host ?? "";
	const user = info?.user ?? "";
	const port = info?.port ?? 22;
	return `<!doctype html><html><head><meta charset="utf-8">
<title>${escapeHtml(name)} - ssh</title>
<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'%3E%3Ctext y='.9em' font-size='90'%3E🖥️%3C/text%3E%3C/svg%3E">
<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/@xterm/xterm@5.5.0/css/xterm.min.css">
<style>
:root{--bg:#1e1e2e;--bar:#11111b;--surface:#313244;--text:#cdd6f4;--sub:#a6adc8;--muted:#6c7086;--accent:#89b4fa;--green:#a6e3a1;--pi:#7fb3d5;--border:#45475a}
html,body{height:100%;margin:0;background:var(--bg)}
#bar{height:32px;background:var(--bar);color:var(--text);font:12px ui-monospace,monospace;
  display:flex;align-items:center;padding:0 12px;gap:10px;border-bottom:1px solid var(--border)}
#bar .logo{font-size:14px}
#bar .server{font-weight:600;color:var(--text)}
#bar .addr{color:var(--muted)}
#bar .spacer{flex:1}
.badge{font:11px ui-monospace,monospace;padding:2px 8px;border-radius:999px;white-space:nowrap}
.badge.conn{color:var(--green);background:rgba(166,227,161,0.12)}
.badge.pi{color:var(--pi);background:rgba(127,179,213,0.15);display:none}
.badge.pi.on{display:inline-block}
.badge.pi::before{content:"";display:inline-block;width:6px;height:6px;border-radius:50%;background:var(--pi);margin-right:5px;vertical-align:middle;animation:pulse 1.2s infinite}
@keyframes pulse{0%,100%{opacity:1}50%{opacity:.3}}
#legend{position:absolute;top:32px;left:0;right:0;z-index:5;display:flex;gap:14px;padding:3px 12px;background:var(--bar);border-bottom:1px solid var(--border);font:11px ui-monospace,monospace;color:var(--muted)}
#legend .item{display:flex;align-items:center;gap:5px}
#legend .swatch{width:10px;height:10px;border-radius:2px}
#legend .swatch.pi{background:var(--pi)}
#legend .swatch.you{background:var(--text)}
#term{position:absolute;top:58px;left:0;right:0;bottom:0}
</style></head><body>
<div id="bar">
  <span class="logo">🖥️</span>
  <span class="server">${escapeHtml(name)}</span>
  <span class="addr">${escapeHtml(user)}@${escapeHtml(host)}:${port}</span>
  <span class="spacer"></span>
  <span class="badge pi" id="piBadge">Pi running</span>
  <span class="badge conn" id="connBadge">● connecting…</span>
</div>
<div id="legend">
  <span class="item"><span class="swatch pi"></span> Pi's command output</span>
  <span class="item"><span class="swatch you"></span> your commands &amp; output</span>
</div>
<div id="term"></div>
<script src="https://cdn.jsdelivr.net/npm/@xterm/xterm@5.5.0/lib/xterm.min.js"></script>
<script src="https://cdn.jsdelivr.net/npm/@xterm/addon-fit@0.10.0/lib/addon-fit.min.js"></script>
<script>
const name = ${JSON.stringify(name)};
const FitAddonCtor = (typeof FitAddon === "function") ? FitAddon : (window.FitAddon && window.FitAddon.FitAddon) || FitAddon;
const term = new Terminal({ cursorBlink: true, fontFamily: "ui-monospace,SFMono-Regular,Menlo,monospace", fontSize: 13, lineHeight: 1.2 });
const fit = new FitAddonCtor(); term.loadAddon(fit);
term.open(document.getElementById("term")); fit.fit();

const ws = new WebSocket(\`ws\${location.origin.slice(4)}/s/\${encodeURIComponent(name)}/pty\`);
const ev = new WebSocket(\`ws\${location.origin.slice(4)}/s/\${encodeURIComponent(name)}/events\`);
ws.binaryType = "arraybuffer";
const connBadge = document.getElementById("connBadge");
const piBadge = document.getElementById("piBadge");

ws.onopen = () => { connBadge.textContent = "● connected"; sendResize(); };
ws.onmessage = e => { const buf = e.data instanceof ArrayBuffer ? new Uint8Array(e.data) : new Uint8Array(BufferFromText(e.data)); term.write(buf); };
ws.onclose = () => { connBadge.textContent = "● disconnected"; connBadge.style.color = "#f38ba8"; connBadge.style.background = "rgba(243,139,168,0.12)"; showDisconnectOverlay(); };
ev.onmessage = e => {
  if (e.data === "__CLOSE__") { showDisconnectOverlay(); return; }
  if (e.data.startsWith("\u{1F916}")) { piBadge.classList.add("on"); piBadge.textContent = "Pi: " + e.data.replace(/^\u{1F916}\s*/, "").slice(0, 40); return; }
  if (e.data.startsWith("\u2714") || e.data.startsWith("\u2713")) { piBadge.classList.remove("on"); return; }
};

function showDisconnectOverlay() {
  connBadge.textContent = "● disconnected";
  if (document.getElementById("__disconnect__")) return;
  const ov = document.createElement("div");
  ov.id = "__disconnect__";
  ov.style.cssText = "position:fixed;inset:0;z-index:9999;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:16px;background:rgba(17,17,27,0.86);backdrop-filter:blur(2px);color:#cdd6f4;font:14px ui-monospace,monospace";
  ov.innerHTML =
    '<div style="font-size:40px">🔌</div>' +
    '<div style="font-size:18px;font-weight:600">This server has been disconnected</div>' +
    '<div style="color:#a6adc8">Reconnect from pi with <code style="background:#313244;padding:2px 6px;border-radius:4px">/ssh connect ' + name + '</code></div>';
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

/**
 * Tints the PTY stream for web clients: wraps the region between the OSC 9
 * PISTART and PIDONE markers (Pi's command output) with ANSI color codes so
 * Pi's output is visually distinct from user-typed commands. The OSC marker
 * bytes themselves are passed through unchanged (xterm.js ignores unknown OSC
 * sequences, so they stay invisible).
 */
const PI_TINT = "\x1b[38;5;110m"; // soft cyan
const PI_RESET = "\x1b[0m";

class WebFormatter {
	// State machine to handle OSC 9 markers split across chunks.
	private state: "normal" | "osc" = "normal";
	private oscBuf = "";

	feed(chunk: Buffer): Buffer {
		const out: number[] = [];
		const push = (s: string) => { for (let k = 0; k < s.length; k++) out.push(s.charCodeAt(k)); };
		let i = 0;
		while (i < chunk.length) {
			const b = chunk[i];
			if (this.state === "normal") {
				if (b === 0x1b && i + 3 < chunk.length && chunk[i + 1] === 0x5d && chunk[i + 2] === 0x39 && chunk[i + 3] === 0x3b) {
					// Start of an OSC 9 sequence with at least the prefix fully here.
					this.state = "osc";
					this.oscBuf = "";
					i += 4;
				} else if (b === 0x1b) {
					// ESC that might start a split OSC 9; peek ahead conservatively.
					this.state = "osc";
					this.oscBuf = String.fromCharCode(b);
					i++;
				} else {
					out.push(b);
					i++;
				}
			} else {
				// osc state: accumulate until BEL (0x07)
				if (b === 0x07) {
					const full = this.oscBuf;
					// Reconstruct the full ESC ] 9 ; <payload> BEL
					const isOsc9 = full.charCodeAt(0) === 0x1b && full.charCodeAt(1) === 0x5d && full.charCodeAt(2) === 0x39 && full.charCodeAt(3) === 0x3b;
					const payload = isOsc9 ? full.slice(4) : null;
					if (payload === "PISTART") {
						push(PI_TINT);
						push(full);
						push(String.fromCharCode(b));
					} else if (payload && payload.startsWith("PIDONE")) {
						push(full);
						push(String.fromCharCode(b));
						push(PI_RESET);
					} else {
						// Not an OSC 9 marker we care about (or not OSC 9 at all) - emit verbatim.
						push(full);
						push(String.fromCharCode(b));
					}
					this.state = "normal";
					this.oscBuf = "";
					i++;
				} else {
					this.oscBuf += String.fromCharCode(b);
					i++;
				}
			}
		}
		return Buffer.from(out);
	}
}
