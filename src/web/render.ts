/**
 * Pure rendering logic for the web UI, extracted from server.ts so it can be
 * unit-tested without the HTTP/WebSocket layer.
 *
 * - dashboard.html / terminal.html are read once at load and filled per request
 *   via {{KEY}} placeholders (see `fill`).
 * - Pi vs. user commands are distinguished by a `[pi]` text label emitted by
 *   buildInjection (see marker.ts), not by color, so the PTY stream is forwarded
 *   to the browser verbatim.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { SessionManager } from "../session-manager.ts";
import type { SharedTerminal } from "../shared-terminal.ts";

// Templates are read once at module load, relative to this file so the path is
// correct regardless of the runtime CWD (same convention as index.ts).
const HERE = fileURLToPath(new URL(".", import.meta.url));
const DASHBOARD_HTML = readFileSync(join(HERE, "dashboard.html"), "utf8");
const TERMINAL_HTML = readFileSync(join(HERE, "terminal.html"), "utf8");

export const FAVICON =
	"data:image/svg+xml," +
	encodeURIComponent(
		`<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'><rect width='100' height='100' rx='24' fill='#1e1e2e'/><rect x='18' y='26' width='64' height='48' rx='8' fill='#313244' stroke='#45475a' stroke-width='2'/><text x='50' y='60' font-family='ui-monospace,monospace' font-size='24' font-weight='700' fill='#a6e3a1' text-anchor='middle'>&gt;_</text></svg>`,
	);

export function statusVisual(status: string): { color: string; bg: string; label: string; live: boolean } {
	switch (status) {
		case "connected":
			return { color: "#a6e3a1", bg: "rgba(166,227,161,0.12)", label: "connected", live: false };
		case "connecting":
			return { color: "#f9e2af", bg: "rgba(249,226,175,0.12)", label: "connecting", live: true };
		case "error":
			return { color: "#f38ba8", bg: "rgba(243,139,168,0.12)", label: "error", live: false };
		default:
			return { color: "#f38ba8", bg: "rgba(243,139,168,0.12)", label: "disconnected", live: false };
	}
}

/** Replace `{{KEY}}` placeholders in a single pass; replacement values are not re-scanned. */
export function fill(tpl: string, vars: Record<string, string>): string {
	return tpl.replace(/\{\{(\w+)\}\}/g, (_, k) => vars[k] ?? "");
}

export function escapeHtml(s: string): string {
	return s
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;");
}

/** One dashboard card. Kept in TS because it's generated per connected session. */
export function cardHtml(t: SharedTerminal, isActive: boolean): string {
	const sv = statusVisual(t.status);
	return `<a class="card${isActive ? " active" : ""}" href="/s/${encodeURIComponent(t.name)}/">
		<span class="card-dot${sv.live ? " live" : ""}" style="--c:${sv.color}"></span>
		<div class="card-body">
			<div class="card-head">
				<span class="card-name">${escapeHtml(t.name)}</span>
				<span class="badge" style="color:${sv.color};background:${sv.bg}">${escapeHtml(sv.label)}</span>
			</div>
			<div class="card-meta">${escapeHtml(t.user)}@${escapeHtml(t.host)}:${t.port}${isActive ? " · active" : ""}</div>
		</div>
		<span class="card-arrow">›</span>
	</a>`;
}

export function renderDashboard(manager: SessionManager): string {
	const connected = manager.listConnected();
	const cards = connected.length
		? connected.map((t) => cardHtml(t, t.name === manager.getActiveName())).join("")
		: `<div class="empty"><span class="em">🖥️</span>No servers connected yet.<br>Run <code>/ssh connect</code> in pi to start.</div>`;
	return fill(DASHBOARD_HTML, {
		FAVICON: FAVICON,
		COUNT: String(connected.length),
		COUNT_WORD: connected.length === 1 ? "server" : "servers",
		CARDS: cards,
	});
}

export function renderTerminal(name: string, info?: { host: string; user: string; port: number }): string {
	return fill(TERMINAL_HTML, {
		FAVICON: FAVICON,
		NAME: escapeHtml(name),
		USER: escapeHtml(info?.user ?? ""),
		HOST: escapeHtml(info?.host ?? ""),
		PORT: String(info?.port ?? 22),
		NAME_JSON: JSON.stringify(name),
	});
}

