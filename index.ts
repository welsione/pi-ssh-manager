/**
 * pi-ssh-manager - a shared SSH terminal extension for pi.
 *
 * Pi and the user share one interactive SSH shell per connected server. Pi's
 * commands are visible in a web terminal (xterm.js), and the user can type in
 * the same terminal too.
 *
 *   /ssh connect <name|user@host>   connect a server (starts the web server)
 *                                    ad-hoc user@host connections offer to be
 *                                    saved (with an alias, default = host) for
 *                                    quick reconnect next time
 *   /ssh disconnect [name]          disconnect
 *   /ssh switch <name>              set the active server for the ssh tool
 *   /ssh list                       list configured + connected servers
 *   /ssh url                        print the web dashboard URL
 *   --ssh <name|user@host>          connect on startup
 *
 * Tools: `ssh` (run a command on the active server, visible in the web terminal)
 *        `sftp` (upload/download a file; announced in the web terminal)
 */

import { Type } from "typebox";
import {
	DEFAULT_MAX_BYTES,
	DEFAULT_MAX_LINES,
	type ExtensionAPI,
	formatSize,
	truncateTail,
} from "@earendil-works/pi-coding-agent";
import { SessionManager } from "./src/session-manager.ts";
import { WebServer } from "./src/web/server.ts";
import { SharedTerminal, isInteractiveCommand } from "./src/shared-terminal.ts";

const CONFIG_PATH = joinHome(".pi/agent/extensions/pi-ssh-manager/servers.json");

export default function (pi: ExtensionAPI) {
	const manager = new SessionManager(CONFIG_PATH);
	let web: WebServer | undefined;

	// --- flag ---
	pi.registerFlag("ssh", {
		description: "Connect to a remote server on startup: name or user@host",
		type: "string",
	});

	// --- /ssh command ---
	pi.registerCommand("ssh", {
		description: "Manage SSH server connections",
		getArgumentCompletions: (prefix: string) => {
			const file = manager.loadConfig();
			const names = manager.listConfigs(file);
			const items = ["connect", "disconnect", "switch", "list", "url"]
				.map((c) => ({ value: c, label: c }))
				.concat(names.map((n) => ({ value: n, label: n })));
			const filtered = items.filter((i) => i.value.startsWith(prefix));
			return filtered.length > 0 ? filtered : null;
		},
		handler: async (args: string, ctx) => {
			const [sub, ...rest] = args.trim().split(/\s+/);
			const file = manager.loadConfig();
			try {
				switch (sub) {
					case "connect": {
						const target = rest[0];
						if (!target) {
							ctx.ui.notify("Usage: /ssh connect <name|user@host>", "warning");
							return;
						}
						const cfg = manager.resolveConfig(target, file);
						const alreadySaved = manager.isSaved(target, file);
						if (!cfg.password && !cfg.privateKey && !cfg.agent) {
							// best-effort password prompt
							const pw = await ctx.ui.input(`Password for ${cfg.user}@${cfg.host}`, "");
							if (pw) cfg.password = pw;
						}
						await ensureWeb(ctx).catch(() => {});
						const term = await manager.connect(cfg);
						term.webUrl = web?.url;
						term.onStatus = () => refreshStatus(ctx);
						refreshStatus(ctx);
						ctx.ui.notify(
							`Connected: ${cfg.name}\nTerminal: ${web!.url}/s/${encodeURIComponent(cfg.name)}/`,
							"info",
						);
						tryOpenBrowser(`${web!.url}/s/${encodeURIComponent(cfg.name)}/`);
						// Offer to remember ad-hoc connections (user@host not in servers.json)
						if (!alreadySaved) {
							const remember = await ctx.ui.confirm(
								"Remember this server?",
								`${cfg.user}@${cfg.host}${cfg.port && cfg.port !== 22 ? ":" + cfg.port : ""} — save to servers.json for quick reconnect next time.`,
							);
							if (remember) {
								const alias = await ctx.ui.input(
									"Alias for this server",
									cfg.host,
								);
								const finalAlias = (alias || "").trim() || cfg.host;
								manager.saveServer(finalAlias, cfg, file);
								ctx.ui.notify(`Saved as “${finalAlias}”. Next time: /ssh connect ${finalAlias}`, "info");
							}
						}
						break;
					}
					case "disconnect": {
						const name = rest[0] || manager.getActiveName();
						if (!name || !manager.disconnect(name)) {
							ctx.ui.notify(`No such connected server: ${name ?? "(none)"}`, "warning");
							return;
						}
						refreshStatus(ctx);
						ctx.ui.notify(`Disconnected: ${name}`, "info");
						break;
					}
					case "switch": {
						const name = rest[0];
						if (!name || !manager.switchActive(name)) {
							ctx.ui.notify(`No such connected server: ${name ?? "(none)"}`, "warning");
							return;
						}
						refreshStatus(ctx);
						ctx.ui.notify(`Active server: ${name}`, "info");
						break;
					}
					case "list": {
						const connected = manager.listConnected();
						const configured = manager.listConfigs(file);
						const lines: string[] = ["Connected:"];
						for (const c of connected) {
							const saved = configured.includes(c.name) ? "" : " (unsaved)";
							lines.push(
								`  • ${c.name} [${c.status}]${c.name === manager.getActiveName() ? " (active)" : ""}${saved}  ${c.webUrl ?? ""}`,
							);
						}
						lines.push("Saved:");
						for (const n of configured) lines.push(`  - ${n}`);
						if (!configured.length) lines.push(`  (none yet - /ssh connect user@host will offer to save)`);
						ctx.ui.notify(lines.join("\n"), "info");
						break;
					}
					case "url": {
						if (!web) {
							ctx.ui.notify("Web server not started. Use /ssh connect first.", "warning");
							return;
						}
						ctx.ui.notify(`Dashboard: ${web.url}`, "info");
						break;
					}
					default:
						ctx.ui.notify(
							"Usage: /ssh connect|disconnect|switch|list|url",
							"warning",
						);
				}
			} catch (e) {
				ctx.ui.notify(`SSH error: ${(e as Error).message}`, "error");
			}
		},
	});

	// --- ssh tool (Pi runs a command on the active server, visible in web terminal) ---
	pi.registerTool({
		name: "ssh",
		label: "SSH",
		description:
			"Run a shell command on the active remote server through the shared SSH terminal. " +
			"The command and its output are visible in the web terminal page, just like a human typing over SSH. " +
			"Use this for everything on the remote server: listing files, reading (cat/sed), editing (sed/awk/echo), running programs, etc. " +
			"Prefer absolute paths since the shared shell's cwd may change. " +
			"Avoid interactive commands (vim/top/less) unless interactive:true. " +
			"Returns the command's stdout+stderr (merged), exit code, and current remote pwd.",
		promptSnippet: "Run a command on the active remote SSH server (visible in the web terminal)",
		promptGuidelines: [
			"Use ssh to operate the active remote server, like a human over SSH. It does everything via shell commands (cat/sed/grep/ls/echo).",
			"Use absolute paths with ssh since the shared shell cwd may change between calls.",
		],
		parameters: Type.Object({
			command: Type.String({ description: "Shell command to run on the remote server" }),
			server: Type.Optional(
				Type.String({
					description: "Connected server name; defaults to the active session",
				}),
			),
			timeout: Type.Optional(
				Type.Number({ description: "Timeout in seconds (default 120)" }),
			),
			interactive: Type.Optional(
				Type.Boolean({
					description:
						"Send as a raw interactive line (no result collection). Use for vim/top where Pi should hand control to the web terminal.",
				}),
			),
		}),
		async execute(_id, params, signal, _onUpdate, ctx) {
			const term = manager.get(params.server);
			if (!term) {
				throw new Error(
					"No connected SSH server. Use `/ssh connect <name|user@host>` first.",
				);
			}
			if (params.interactive) {
				term.sendInteractive(params.command);
				return {
					content: [
						{
							type: "text",
							text: `Sent to terminal (interactive, no result collected): ${params.command}`,
						},
					],
					details: { server: term.name, interactive: true },
				};
			}
			// Block interactive programs that would hang Pi in non-interactive mode
			const check = isInteractiveCommand(params.command);
			if (check.blocked) {
				throw new Error(
					`Command "${check.program}" is interactive and would hang. ` +
						`Use interactive:true to send it to the terminal for the human to operate, ` +
						`or use a non-interactive alternative (e.g. "cat" instead of "less", "sed -n" instead of "vim").`,
				);
			}
			const result = await term.runCommand(params.command, {
				timeout: params.timeout,
				signal: signal ?? undefined,
			});
			const trunc = truncateTail(result.output, {
				maxLines: DEFAULT_MAX_LINES,
				maxBytes: DEFAULT_MAX_BYTES,
			});
			let text = trunc.content;
			const meta: string[] = [`[exit ${result.exitCode}]`, `[pwd ${result.pwd}]`, `[server ${term.name}]`];
			if (trunc.truncated) {
				const tmp = writeTemp(trunc.content, result.output);
				text += `\n\n[Output truncated: ${trunc.outputLines} of ${trunc.totalLines} lines (${formatSize(trunc.outputBytes)} of ${formatSize(trunc.totalBytes)}). Full output: ${tmp}]`;
			}
			return {
				content: [{ type: "text", text: text + `\n\n${meta.join(" ")}` }],
				details: {
					exitCode: result.exitCode,
					pwd: result.pwd,
					server: term.name,
					truncated: trunc.truncated,
				},
			};
		},
	});

	// --- sftp tool (binary-safe file transfer, announced in web terminal) ---
	pi.registerTool({
		name: "sftp",
		label: "SFTP",
		description:
			"Upload or download a file to/from the active remote server (binary-safe). " +
			"Does not go through the visible terminal; instead the web terminal shows a status event. " +
			"For text files you can also use the ssh tool (cat/echo) to keep it visible.",
		promptSnippet: "Upload/download a file to/from the active remote server (binary-safe)",
		parameters: Type.Object({
			action: Type.Union([Type.Literal("upload"), Type.Literal("download")], {
				description: "upload = local->remote, download = remote->local",
			}),
			local: Type.String({ description: "Local file path" }),
			remote: Type.String({ description: "Remote file path" }),
			server: Type.Optional(
				Type.String({ description: "Connected server name; defaults to active" }),
			),
		}),
		async execute(_id, params, _signal, _onUpdate, _ctx) {
			const term = manager.get(params.server);
			if (!term) throw new Error("No connected SSH server.");
			if (params.action === "upload") {
				await term.sftpUpload(params.local, params.remote);
				return {
					content: [{ type: "text", text: `Uploaded ${params.local} -> ${term.name}:${params.remote}` }],
					details: { action: "upload", server: term.name },
				};
			}
			await term.sftpDownload(params.remote, params.local);
			return {
				content: [{ type: "text", text: `Downloaded ${term.name}:${params.remote} -> ${params.local}` }],
				details: { action: "download", server: term.name },
			};
		},
	});

	// --- lifecycle ---
	pi.on("session_start", async (_event, ctx) => {
		const flag = pi.getFlag("ssh") as string | undefined;
		if (flag) {
			try {
				const file = manager.loadConfig();
				const cfg = manager.resolveConfig(flag, file);
				if (!cfg.password && !cfg.privateKey && !cfg.agent) {
					const pw = await ctx.ui.input(`Password for ${cfg.user}@${cfg.host}`, "");
					if (pw) cfg.password = pw;
				}
				await ensureWeb(ctx).catch(() => {});
				const term = await manager.connect(cfg);
				term.webUrl = web?.url;
				term.onStatus = () => refreshStatus(ctx);
				refreshStatus(ctx);
				ctx.ui.notify(
					`Connected: ${cfg.name}\nTerminal: ${web!.url}/s/${encodeURIComponent(cfg.name)}/`,
					"info",
				);
				tryOpenBrowser(`${web!.url}/s/${encodeURIComponent(cfg.name)}/`);
				// Offer to remember ad-hoc connections on startup too
				if (!manager.isSaved(flag, file)) {
					const remember = await ctx.ui.confirm(
						"Remember this server?",
						`${cfg.user}@${cfg.host}${cfg.port && cfg.port !== 22 ? ":" + cfg.port : ""} - save to servers.json for quick reconnect next time.`,
					);
					if (remember) {
						const alias = await ctx.ui.input("Alias for this server", cfg.host);
						const finalAlias = (alias || "").trim() || cfg.host;
						manager.saveServer(finalAlias, cfg, file);
						ctx.ui.notify(`Saved as “${finalAlias}”. Next time: /ssh connect ${finalAlias}`, "info");
					}
				}
			} catch (e) {
				ctx.ui.notify(`--ssh connect failed: ${(e as Error).message}`, "error");
			}
		}
	});

	pi.on("session_shutdown", async () => {
		manager.closeAll();
		await web?.stop();
	});

	pi.on("before_agent_start", async (event) => {
		const active = manager.get();
		if (active) {
			const note =
				`\n\n[pi-ssh-manager] Active remote server: ${active.name} ` +
				`(status: ${active.status}). Use the \`ssh\` tool to run commands on it ` +
				`(visible in the web terminal${active.webUrl ? ": " + active.webUrl + "/s/" + encodeURIComponent(active.name) + "/" : ""}). ` +
				`Use \`sftp\` for binary file transfers.`;
			return { systemPrompt: event.systemPrompt + note };
		}
	});

	// --- helpers ---
	async function ensureWeb(_ctx: { ui: ExtensionAPI extends never ? never : any }): Promise<void> {
		if (!web) {
			web = new WebServer(manager);
			await web.start();
		}
	}

	function refreshStatus(ctx: { ui: any }): void {
		const active = manager.get();
		const count = manager.listConnected().length;
		if (!count) {
			ctx.ui.setStatus("ssh", undefined);
			return;
		}
		const tag = active ? `${active.name}` : "(none active)";
		ctx.ui.setStatus(
			"ssh",
			ctx.ui.theme.fg("accent", `ssh: ${tag} (${count})`) +
				(web ? " " + ctx.ui.theme.fg("dim", web.url) : ""),
		);
	}
}

// --- standalone helpers (no pi context needed) ---

function joinHome(rel: string): string {
	const { homedir } = require("node:os") as typeof import("node:os");
	const { join } = require("node:path") as typeof import("node:path");
	return join(homedir(), rel);
}

function writeTemp(label: string, full: string): string {
	const { writeFileSync, mkdtempSync } = require("node:fs") as typeof import("node:fs");
	const { tmpdir } = require("node:os") as typeof import("node:os");
	const { join } = require("node:path") as typeof import("node:path");
	const dir = mkdtempSync(join(tmpdir(), "pi-ssh-"));
	const f = join(dir, "output.txt");
	writeFileSync(f, full, "utf8");
	return f;
}

function tryOpenBrowser(url: string): void {
	try {
		const { spawn } = require("node:child_process") as typeof import("node:child_process");
		const cmd =
			process.platform === "darwin"
				? "open"
				: process.platform === "win32"
					? "start"
					: "xdg-open";
		spawn(cmd, [url], { detached: true, stdio: "ignore" }).unref();
	} catch {}
}
