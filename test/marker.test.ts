/**
 * Tests for buildInjection in src/marker.ts: the shell snippet that labels
 * Pi's command line with `[pi]` and wraps it in PISTART/PIDONE markers.
 *
 * buildInjection returns shell source text, so the ANSI escapes appear as the
 * literal 4-char sequences `\x1b` / `\x07` (the remote printf interprets them).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { buildInjection } from "../src/marker.ts";

const PISTART = "\\x1b]9;PISTART\\x07";

test("buildInjection: disables echo first and restores it last", () => {
	const out = buildInjection("echo hello");
	assert.match(out, /^stty -echo\n/);
	assert.match(out, /stty echo\n$/);
});

test("buildInjection: prints a [pi] label using the command as a printf argument", () => {
	const out = buildInjection("echo hello");
	assert.ok(out.includes("[pi] %s"), "format string uses %s");
	assert.ok(out.includes("'echo hello'"), "command is the label argument");
});

test("buildInjection: wraps the command in PISTART/PIDONE markers", () => {
	const out = buildInjection("echo hello");
	assert.ok(out.includes(PISTART), "PISTART marker present");
	assert.ok(out.includes("\\x1b]9;PIDONE:"), "PIDONE marker present");
});

test("buildInjection: the command runs verbatim on the marker line", () => {
	const out = buildInjection("echo hello");
	assert.ok(out.includes(`${PISTART}'; echo hello;`), "command runs after PISTART");
});

test("buildInjection: single quotes escaped for the label, verbatim for execution", () => {
	const out = buildInjection("echo 'hi'");
	// Label argument is single-quote-escaped: 'echo '\''hi'\'''
	assert.ok(out.includes("'echo '\\''hi'\\'''"), "label escapes single quotes");
	// Execution keeps the command's original quotes.
	assert.ok(out.includes(`${PISTART}'; echo 'hi';`), "execution keeps original quotes");
});

test("buildInjection: emits four shell lines", () => {
	const out = buildInjection("ls");
	assert.equal(out.split("\n").filter((l) => l.length > 0).length, 4);
});
