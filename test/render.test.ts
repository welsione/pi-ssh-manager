/**
 * Tests for the pure rendering logic in src/web/render.ts.
 *
 * These import render.ts directly (it has no parameter properties, so it loads
 * under node's strip-types mode, unlike server.ts).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import {
	fill,
	escapeHtml,
	statusVisual,
	renderTerminal,
	renderDashboard,
	cardHtml,
} from "../src/web/render.ts";

// ---- fill ----

test("fill replaces a placeholder", () => {
	assert.equal(fill("a {{X}} b", { X: "1" }), "a 1 b");
});

test("fill replaces multiple placeholders", () => {
	assert.equal(fill("{{A}}{{B}}", { A: "x", B: "y" }), "xy");
});

test("fill leaves an unknown placeholder as empty string", () => {
	assert.equal(fill("a {{X}} b", {}), "a  b");
});

test("fill does not re-scan replacement values for placeholders", () => {
	// {{A}} -> "{{B}}", and {{B}} must NOT then be substituted
	assert.equal(fill("{{A}}", { A: "{{B}}", B: "X" }), "{{B}}");
});

test("fill returns the template unchanged when there are no placeholders", () => {
	assert.equal(fill("plain text", {}), "plain text");
});

// ---- escapeHtml ----

test("escapeHtml escapes < > & \"", () => {
	assert.equal(escapeHtml(`<a>&"b"`), "&lt;a&gt;&amp;&quot;b&quot;");
});

test("escapeHtml on empty string returns empty", () => {
	assert.equal(escapeHtml(""), "");
});

test("escapeHtml leaves safe text unchanged", () => {
	assert.equal(escapeHtml("hello world 123"), "hello world 123");
});

test("escapeHtml escapes & first so it does not double-encode", () => {
	// input "&lt;" -> "&" becomes "&amp;", "lt;" stays -> "&amp;lt;"
	assert.equal(escapeHtml("&lt;"), "&amp;lt;");
});

// ---- statusVisual ----

test("statusVisual: connected is green, not live", () => {
	const sv = statusVisual("connected");
	assert.equal(sv.label, "connected");
	assert.equal(sv.color, "#a6e3a1");
	assert.equal(sv.live, false);
});

test("statusVisual: connecting is yellow and live", () => {
	const sv = statusVisual("connecting");
	assert.equal(sv.label, "connecting");
	assert.equal(sv.color, "#f9e2af");
	assert.equal(sv.live, true);
});

test("statusVisual: error is red, not live", () => {
	const sv = statusVisual("error");
	assert.equal(sv.label, "error");
	assert.equal(sv.color, "#f38ba8");
	assert.equal(sv.live, false);
});

test("statusVisual: unknown status falls back to disconnected", () => {
	assert.equal(statusVisual("nonsense").label, "disconnected");
	assert.equal(statusVisual("").label, "disconnected");
});

// ---- renderTerminal ----

test("renderTerminal fills all placeholders", () => {
	const html = renderTerminal("srv", { host: "h.io", user: "u", port: 2222 });
	assert.equal(html.includes("{{"), false, "no leftover placeholders");
	assert.ok(html.includes("u@h.io:2222"), "addr injected");
	assert.ok(html.includes("<title>srv · ssh</title>"), "title injected");
});

test("renderTerminal HTML-escapes the name in title and bar", () => {
	const html = renderTerminal("<b>", { host: "h", user: "u", port: 22 });
	assert.ok(html.includes("&lt;b&gt;"), "name is escaped");
	assert.equal(html.includes("<title><b>"), false, "raw < not present");
});

test("renderTerminal injects name as a JSON-safe JS string literal", () => {
	const html = renderTerminal('a"b', { host: "h", user: "u", port: 22 });
	// JSON.stringify('a"b') === '"a\\"b"'
	assert.ok(html.includes('const name = "a\\"b";'), "JSON-encoded name for JS");
});

test("renderTerminal uses defaults when info is absent", () => {
	const html = renderTerminal("srv");
	assert.ok(html.includes("@:22"), "empty user@host and default port 22");
});

// ---- renderDashboard ----

function mockManager(servers, active) {
	return { listConnected: () => servers, getActiveName: () => active };
}

const SERVERS = [
	{ name: "s1", host: "h1", user: "u1", port: 22, status: "connected" },
	{ name: "s2", host: "h2", user: "u2", port: 2222, status: "connecting" },
];

test("renderDashboard: empty state", () => {
	const html = renderDashboard(mockManager([], undefined) as never);
	assert.equal(html.includes("{{"), false, "no leftover placeholders");
	assert.ok(html.includes("No servers connected"), "empty state shown");
	assert.ok(html.includes(">0</b>"), "count is 0");
});

test("renderDashboard: renders a card per connected server", () => {
	const html = renderDashboard(mockManager(SERVERS, "s1") as never);
	assert.ok(html.includes("u1@h1:22"));
	assert.ok(html.includes("u2@h2:2222"));
});

test("renderDashboard: marks the active server's card", () => {
	const html = renderDashboard(mockManager(SERVERS, "s1") as never);
	assert.ok(html.includes("card active"), "active card class");
	assert.ok(html.includes("· active"), "active label in meta");
});

test("renderDashboard: count word pluralizes", () => {
	const one = renderDashboard(mockManager([SERVERS[0]], undefined) as never);
	assert.ok(one.includes(">1</b> server connected"), "singular");
	const two = renderDashboard(mockManager(SERVERS, undefined) as never);
	assert.ok(two.includes(">2</b> servers connected"), "plural");
});

test("renderDashboard: escapes server names", () => {
	const html = renderDashboard(
		mockManager([{ name: "<x>", host: "h", user: "u", port: 22, status: "connected" }], undefined) as never,
	);
	assert.ok(html.includes("&lt;x&gt;"), "name escaped in card");
});

// ---- cardHtml ----

test("cardHtml: href percent-encodes the name", () => {
	const c = cardHtml({ name: "a/b", host: "h", user: "u", port: 22, status: "connected" } as never, false);
	assert.ok(c.includes('href="/s/a%2Fb/"'), "name encoded in href");
});

test("cardHtml: active flag toggles class and label", () => {
	const base = { name: "s", host: "h", user: "u", port: 22, status: "connected" } as never;
	const active = cardHtml(base, true);
	const idle = cardHtml(base, false);
	assert.ok(active.includes("card active"));
	assert.equal(idle.includes("card active"), false);
	assert.ok(active.includes("· active"));
	assert.equal(idle.includes("· active"), false);
});

test("cardHtml: shows status label", () => {
	const c = cardHtml({ name: "s", host: "h", user: "u", port: 22, status: "connecting" } as never, false);
	assert.ok(c.includes(">connecting<"), "status badge label");
});

// ---- template source guard ----

const terminalHtmlSrc = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "src", "web", "terminal.html"), "utf8");

test("terminal.html browser JS uses native template literals (not TS-escaped)", () => {
	// Extraction's main readability win: the WS url uses a real backtick
	// template literal, not the `\`...\${...}\`` escape required inside a TS
	// template string.
	assert.ok(terminalHtmlSrc.includes("`ws${location.origin"), "WS url uses a native backtick template literal");
	assert.equal(terminalHtmlSrc.includes("\\${"), false, "no backslash-escaped ${ remains in browser JS");
});
