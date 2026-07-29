/**
 * SharedTerminal: one persistent SSH interactive shell (with PTY) that is the
 * single source of truth for server interaction. Both Pi (via runCommand) and
 * the web terminal (via sendInput + output taps) operate on this same session.
 */

import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { Client, type ClientChannel } from "ssh2";
import { MarkerParser, buildInjection } from "./marker.ts";

export interface ServerConfig {
	name: string;
	host: string;
	port?: number;
	user: string;
	privateKey?: string;
	/** Use ssh-agent (SSH_AUTH_SOCK). */
	agent?: boolean;
	/** Plaintext password (prompted interactively if absent). */
	password?: string;
	/** Bastion host, e.g. "user@bastion:22". (TODO: wire proxy chain.) */
	proxyJump?: string;
}

/** Commands that take over the terminal and should not be run non-interactively. */
const INTERACTIVE_BLOCKLIST = [
	"vim", "vi", "nano", "emacs",
	"top", "htop", "btop",
	"less", "more",
	"man",
	"tmux", "screen",
	"watch",
];

/** Detect if a command starts with an interactive program that would hang Pi. */
export function isInteractiveCommand(command: string): { blocked: boolean; program?: string } {
	const trimmed = command.trim();
	// Skip leading env assignments and sudo
	const cleaned = trimmed
		.replace(/^(?:\w+\s*=\S+\s+)*/, "")
		.replace(/^sudo\s+/, "");
	const match = cleaned.match(/^(\S+)/);
	if (!match) return { blocked: false };
	const program = match[1].replace(/^.+\//, ""); // basename
	if (INTERACTIVE_BLOCKLIST.includes(program)) {
		return { blocked: true, program };
	}
	return { blocked: false };
}

export interface ReconnectResult {
	reconnected: boolean;
	attempts: number;
	error?: string;
}

export interface RunOptions {
	timeout?: number;
	signal?: AbortSignal;
}

export interface RunResult {
	output: string;
	exitCode: number;
	pwd: string;
}

export type TerminalStatus = "connecting" | "connected" | "disconnected" | "error";

type Tap = (chunk: Buffer) => void;
type EventSub = (text: string) => void;

export class SharedTerminal {
	readonly name: string;
	/** Remote host (for display). */
	host = "";
	/** Remote user (for display). */
	user = "";
	/** Remote port (for display). */
	port = 22;
	status: TerminalStatus = "disconnected";
	/** Base web URL, e.g. http://127.0.0.1:38271 (page is at /s/<name>/). */
	webUrl?: string;

	/** Called when connection status changes. */
	onStatus?: (s: TerminalStatus) => void;

	private conn?: Client;
	private channel?: ClientChannel;
	private taps = new Set<Tap>();
	private eventSubs = new Set<EventSub>();
	private cols = 80;
	private rows = 24;
	private lastConfig?: ServerConfig;
	private reconnecting = false;
	private intentionallyClosed = false;
	private maxReconnectAttempts = 3;

	async connect(cfg: ServerConfig): Promise<void> {
		this.lastConfig = cfg;
		this.host = cfg.host;
		this.user = cfg.user;
		this.port = cfg.port ?? 22;
		this.intentionallyClosed = false;
		await this.doConnect(cfg);
	}

	private async doConnect(cfg: ServerConfig): Promise<void> {
		this.status = "connecting";
		this.onStatus?.(this.status);

		const conn = new Client();
		this.conn = conn;

		await new Promise<void>((res, rej) => {
			conn.once("ready", () => res());
			conn.once("error", (e: Error) => rej(e));
			const opts: Record<string, unknown> = {
				host: cfg.host,
				port: cfg.port ?? 22,
				username: cfg.user,
				keepaliveInterval: 15000,
				keepaliveCountMax: 3,
			};
			if (cfg.agent) opts.agent = process.env.SSH_AUTH_SOCK;
			if (cfg.privateKey) opts.privateKey = readFileSync(expandHome(cfg.privateKey));
			if (cfg.password) opts.password = cfg.password;
			conn.connect(opts as ConstructorParameters<typeof Client.connect>[0]);
		});

		const channel = await new Promise<ClientChannel>((res, rej) => {
			conn.shell(
				{ term: "xterm-256color", cols: this.cols, rows: this.rows },
				(err, stream) => {
					if (err) rej(err);
					else res(stream as unknown as ClientChannel);
				},
			);
		});
		this.channel = channel;

		channel.on("data", (data: Buffer) => {
			for (const tap of this.taps) tap(data);
		});
		channel.on("close", () => {
			this.status = "disconnected";
			this.onStatus?.(this.status);
			this.channel = undefined;
			if (!this.intentionallyClosed && !this.reconnecting) {
				this.emitEvent("⚠ Connection lost, attempting reconnect…");
				this.attemptReconnect().catch(() => {});
			} else if (this.intentionallyClosed) {
				this.emitEvent("⚠ Connection closed");
			}
		});

		// Detect connection-level errors (e.g. keepalive timeout)
		conn.on("error", (e: Error) => {
			if (!this.intentionallyClosed && !this.reconnecting) {
				this.emitEvent(`⚠ Connection error: ${e.message}`);
			}
		});

		this.status = "connected";
		this.onStatus?.(this.status);
		this.emitEvent("✓ Connected");
	}

	/** Attempt to reconnect with exponential backoff (1s, 2s, 4s). */
	private async attemptReconnect(): Promise<ReconnectResult> {
		if (this.reconnecting || this.intentionallyClosed) {
			return { reconnected: false, attempts: 0, error: "already reconnecting or closed" };
		}
		if (!this.lastConfig) {
			return { reconnected: false, attempts: 0, error: "no config to reconnect" };
		}
		this.reconnecting = true;

		for (let attempt = 1; attempt <= this.maxReconnectAttempts; attempt++) {
			const delay = Math.pow(2, attempt - 1) * 1000;
			this.emitEvent(`🔄 Reconnect attempt ${attempt}/${this.maxReconnectAttempts} in ${delay}ms…`);
			await sleep(delay);
			if (this.intentionallyClosed) break;

			try {
				await this.doConnect(this.lastConfig);
				this.reconnecting = false;
				return { reconnected: true, attempts: attempt };
			} catch (e) {
				this.emitEvent(`⚠ Reconnect ${attempt} failed: ${(e as Error).message}`);
			}
		}

		this.reconnecting = false;
		this.status = "error";
		this.onStatus?.(this.status);
		// Reconnect exhausted - tell web clients to close their terminal page.
		this.emitEvent("__CLOSE__");
		return {
			reconnected: false,
			attempts: this.maxReconnectAttempts,
			error: "all reconnect attempts failed",
		};
	}

	/** Subscribe to raw PTY output. Returns an unsubscribe function. */
	addTap(t: Tap): () => void {
		this.taps.add(t);
		return () => {
			this.taps.delete(t);
		};
	}

	/** Subscribe to human-readable status events (for the web status bar). */
	onEvent(fn: EventSub): () => void {
		this.eventSubs.add(fn);
		return () => {
			this.eventSubs.delete(fn);
		};
	}

	private emitEvent(text: string): void {
		for (const s of this.eventSubs) s(text);
	}

	private setBusy(busy: boolean, label?: string): void {
		this.emitEvent(busy ? `🤖 Pi running: ${label ?? "…"}` : "✔ Pi idle");
	}

	resize(cols: number, rows: number): void {
		this.cols = cols;
		this.rows = rows;
		this.channel?.setWindow(rows, cols, 480, 640);
	}

	/** Raw input from the web terminal (user keystrokes). */
	sendInput(data: Buffer): void {
		this.channel?.write(data);
	}

	/**
	 * Run a command through the shared terminal using the marker protocol.
	 * The command and its output are visible in the web terminal; Pi receives
	 * only the clean output between the markers plus exit code + pwd.
	 */
	async runCommand(command: string, opts: RunOptions = {}): Promise<RunResult> {
		const ch = this.channel;
		if (!ch || this.status !== "connected") {
			throw new Error(
				`Server "${this.name}" is not connected (status: ${this.status}). ` +
					`Use /ssh connect to (re)connect.`,
			);
		}
		const timeout = opts.timeout ?? 120;

		const parser = new MarkerParser();
		const parts: Buffer[] = [];
		parser.onClean = (b) => parts.push(b);
		const removeTap = this.addTap((chunk) => parser.feed(chunk));

		this.setBusy(true, command.slice(0, 60));

		try {
			return await new Promise<RunResult>((resolve, reject) => {
				let settled = false;
				const timer = setTimeout(() => {
					if (settled) return;
					settled = true;
					ch.write("\x03"); // Ctrl-C to interrupt whatever is running
					reject(new Error(`timeout:${timeout}`));
				}, timeout * 1000);

				const onAbort = () => {
					if (settled) return;
					settled = true;
					ch.write("\x03");
					reject(new Error("aborted"));
				};
				opts.signal?.addEventListener("abort", onAbort, { once: true });

				parser.onMarker = (m) => {
					if (m.type === "done") {
						if (settled) return;
						settled = true;
						clearTimeout(timer);
						opts.signal?.removeEventListener("abort", onAbort);
						resolve({
							output: Buffer.concat(parts).toString("utf8"),
							exitCode: m.exit,
							pwd: m.pwd || "",
						});
					}
				};

				ch.write(buildInjection(command));
			});
		} finally {
			// buildInjection disables echo; restore it so a timeout/Ctrl-C mid
			// command can't leave the terminal echo-less. Best-effort: the channel
			// may already be gone.
			try {
				ch?.write("stty echo\n");
			} catch {}
			removeTap();
			this.setBusy(false);
		}
	}

	/** Send a raw line with no markers (interactive mode). Pi collects nothing. */
	sendInteractive(line: string): void {
		this.channel?.write(line + "\n");
		this.setBusy(true, "(interactive)");
		// Best-effort: clear busy shortly after; real completion unknown.
		setTimeout(() => this.setBusy(false), 1500);
	}

	async sftpUpload(localPath: string, remotePath: string): Promise<void> {
		await this.withSftp(async (sftp) => {
			await new Promise<void>((res, rej) => {
				sftp.fastPut(expandHome(localPath), remotePath, (e: Error | undefined) =>
					e ? rej(e) : res(),
				);
			});
		});
		this.emitEvent(`⬆ Pi uploaded ${localPath} → ${remotePath}`);
	}

	async sftpDownload(remotePath: string, localPath: string): Promise<void> {
		await this.withSftp(async (sftp) => {
			await new Promise<void>((res, rej) => {
				sftp.fastGet(remotePath, expandHome(localPath), (e: Error | undefined) =>
					e ? rej(e) : res(),
				);
			});
		});
		this.emitEvent(`⬇ Pi downloaded ${remotePath} → ${localPath}`);
	}

	private withSftp<T>(fn: (sftp: SftpLike) => Promise<T>): Promise<T> {
		const conn = this.conn;
		if (!conn) throw new Error("not connected");
		return new Promise<T>((res, rej) => {
			conn.sftp((err: Error | undefined, sftp: SftpLike) => {
				if (err) return rej(err);
				fn(sftp).then(res, rej);
			});
		});
	}

	close(): void {
		this.intentionallyClosed = true;
		this.reconnecting = false;
		try {
			this.channel?.close();
		} catch {}
		try {
			this.conn?.end();
		} catch {}
		this.taps.clear();
		this.status = "disconnected";
		this.onStatus?.(this.status);
		// Tell web clients to close/redirect their terminal page.
		this.emitEvent("__CLOSE__");
	}

	/** Whether a reconnect is currently in progress. */
	isReconnecting(): boolean {
		return this.reconnecting;
	}
}

interface SftpLike {
	fastPut(src: string, dest: string, cb: (e: Error | undefined) => void): void;
	fastGet(src: string, dest: string, cb: (e: Error | undefined) => void): void;
}

export function expandHome(p: string): string {
	if (p === "~") return homedir();
	if (p.startsWith("~/")) return resolve(homedir(), p.slice(2));
	return p;
}

function sleep(ms: number): Promise<void> {
	return new Promise((r) => setTimeout(r, ms));
}
