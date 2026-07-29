/**
 * SessionManager: owns multiple SharedTerminal instances (one per connected
 * server), each with its own web terminal page. Tracks the "active" session
 * that Pi's ssh tool targets by default.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { SharedTerminal, type ServerConfig } from "./shared-terminal.ts";

export interface ServersFile {
	servers: Record<string, Omit<ServerConfig, "name">>;
	default?: string;
	webPort?: number;
}

export class SessionManager {
	private terminals = new Map<string, SharedTerminal>();
	private activeName: string | undefined;

	constructor(private configPath: string) {}

	/** Load servers.json, creating a template if absent. */
	loadConfig(): ServersFile {
		if (!existsSync(this.configPath)) {
			const template: ServersFile = {
				servers: {
					// example: { "host": "1.2.3.4", "user": "ubuntu", "privateKey": "~/.ssh/id_rsa", "agent": true }
				},
				default: undefined,
				webPort: 0,
			};
			mkdirSync(dirname(this.configPath), { recursive: true });
			writeFileSync(this.configPath, JSON.stringify(template, null, 2) + "\n", "utf8");
			return template;
		}
		return JSON.parse(readFileSync(this.configPath, "utf8")) as ServersFile;
	}

	resolveConfig(arg: string, file: ServersFile): ServerConfig {
		// "name" -> from servers.json ; "user@host" -> ad-hoc
		if (file.servers[arg]) {
			return { name: arg, ...file.servers[arg] };
		}
		const m = arg.match(/^(?:([^@]+)@)?([^:]+)(?::(\d+))?(?::(.+))?$/);
		if (!m) throw new Error(`Cannot parse server "${arg}"`);
		const [, user, host, port, path] = m;
		return {
			name: arg,
			host,
			port: port ? Number(port) : 22,
			user: user ?? process.env.USER ?? "root",
		};
	}

	listConfigs(file: ServersFile): string[] {
		return Object.keys(file.servers);
	}

	/** Whether `name` is already saved in servers.json. */
	isSaved(name: string, file: ServersFile): boolean {
		return Object.prototype.hasOwnProperty.call(file.servers, name);
	}

	/** Save a server config under `alias` into servers.json. Returns the updated file. */
	saveServer(alias: string, cfg: ServerConfig, file: ServersFile): ServersFile {
		const { name: _name, ...rest } = cfg;
		file.servers[alias] = rest;
		if (!file.default) file.default = alias;
		mkdirSync(dirname(this.configPath), { recursive: true });
		writeFileSync(this.configPath, JSON.stringify(file, null, 2) + "\n", "utf8");
		return file;
	}

	listConnected(): { name: string; status: string; host: string; user: string; port: number; webUrl?: string }[] {
		return [...this.terminals.values()].map((t) => ({
			name: t.name,
			status: t.status,
			host: t.host,
			user: t.user,
			port: t.port,
			webUrl: t.webUrl,
		}));
	}

	get(name?: string): SharedTerminal | undefined {
		if (name) return this.terminals.get(name);
		return this.activeName ? this.terminals.get(this.activeName) : undefined;
	}

	getActiveName(): string | undefined {
		return this.activeName;
	}

	async connect(cfg: ServerConfig): Promise<SharedTerminal> {
		const existing = this.terminals.get(cfg.name);
		if (existing) {
			if (existing.status === "connected") return existing;
			existing.close();
			this.terminals.delete(cfg.name);
		}
		const term = new SharedTerminal();
		term.name = cfg.name;
		await term.connect(cfg);
		this.terminals.set(cfg.name, term);
		if (!this.activeName) this.activeName = cfg.name;
		return term;
	}

	switchActive(name: string): boolean {
		if (!this.terminals.has(name)) return false;
		this.activeName = name;
		return true;
	}

	disconnect(name: string): boolean {
		const t = this.terminals.get(name);
		if (!t) return false;
		t.close();
		this.terminals.delete(name);
		if (this.activeName === name) {
			this.activeName = [...this.terminals.keys()][0];
		}
		return true;
	}

	closeAll(): void {
		for (const t of this.terminals.values()) t.close();
		this.terminals.clear();
		this.activeName = undefined;
	}

	getConfigPath(): string {
		return this.configPath;
	}
}
