import assert from "node:assert/strict";
import test from "node:test";
import { getBrowserOpenCommand, tryOpenBrowser } from "../src/browser.ts";

const url = "http://127.0.0.1:13222/s/root%4010.12.253.82/";

test("uses open on macOS", () => {
	assert.deepEqual(getBrowserOpenCommand(url, "darwin"), {
		command: "open",
		args: [url],
	});
});

test("uses cmd.exe to invoke the Windows start built-in", () => {
	assert.deepEqual(getBrowserOpenCommand(url, "win32", "C:\\Windows\\System32\\cmd.exe"), {
		command: "C:\\Windows\\System32\\cmd.exe",
		args: ["/d", "/s", "/c", "start", "", url],
	});
});

test("uses xdg-open on other platforms", () => {
	assert.deepEqual(getBrowserOpenCommand(url, "linux"), {
		command: "xdg-open",
		args: [url],
	});
});

test("ignores asynchronous spawn errors", async () => {
	tryOpenBrowser(url, "win32", "pi-ssh-manager-missing.exe");
	await new Promise((resolve) => setTimeout(resolve, 50));
});
