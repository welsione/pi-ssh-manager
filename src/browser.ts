import { spawn } from "node:child_process";

export interface BrowserOpenCommand {
	command: string;
	args: string[];
}

export function getBrowserOpenCommand(
	url: string,
	platform = process.platform,
	comSpec = process.env.ComSpec,
): BrowserOpenCommand {
	if (platform === "darwin") {
		return { command: "open", args: [url] };
	}

	if (platform === "win32") {
		// `start` is a cmd.exe built-in, not an executable that spawn can run.
		return {
			command: comSpec || "cmd.exe",
			args: ["/d", "/s", "/c", "start", "", url],
		};
	}

	return { command: "xdg-open", args: [url] };
}

export function tryOpenBrowser(
	url: string,
	platform = process.platform,
	comSpec = process.env.ComSpec,
): void {
	try {
		const { command, args } = getBrowserOpenCommand(url, platform, comSpec);
		const child = spawn(command, args, {
			detached: true,
			stdio: "ignore",
			windowsHide: true,
		});
		// spawn failures are emitted asynchronously rather than thrown.
		child.once("error", () => {});
		child.unref();
	} catch {}
}
