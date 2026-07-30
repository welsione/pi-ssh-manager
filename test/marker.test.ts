/**
 * Tests for buildInjection in src/marker.ts: the shell snippet that wraps a
 * command in PISTART/PIDONE markers.
 *
 * buildInjection returns shell source text, so the ANSI escapes appear as the
 * literal 4-char sequences `\x1b` / `\x07` (the remote printf interprets them).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { buildInjection } from "../src/marker.ts";

const PISTART = "\\x1b]9;PISTART\\x07";

test("buildInjection: wraps the command in PISTART/PIDONE markers", () => {
	const out = buildInjection("echo hello");
	assert.ok(out.includes(PISTART), "PISTART marker present");
	assert.ok(out.includes("\\x1b]9;PIDONE:"), "PIDONE marker present");
});

test("buildInjection: the command runs verbatim between the markers", () => {
	const out = buildInjection("echo hello");
	assert.ok(out.includes(`${PISTART}'; echo hello;`), "command runs after PISTART");
});

test("buildInjection: emits a single line terminated by a newline", () => {
	const out = buildInjection("ls");
	assert.ok(out.endsWith("\n"), "ends with a newline");
	assert.equal(out.split("\n").filter((l) => l.length > 0).length, 1, "single command line");
});
