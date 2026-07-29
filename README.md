<div align="center">

# 🖥️ pi-ssh-manager

### One SSH terminal, two typists — you and your AI agent.

**Pi runs commands on your servers through a real interactive SSH shell.**
**Every keystroke streams live to a web terminal where you watch — or jump in.**

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![pi extension](https://img.shields.io/badge/pi-extension-blueviolet.svg)](https://github.com/earendil-works/pi-coding-agent)
[![ssh2](https://img.shields.io/badge/powered%20by-ssh2-blue.svg)](https://github.com/mscdex/ssh2)
[![xterm.js](https://img.shields.io/badge/terminal-xterm.js-green.svg)](https://xtermjs.org/)

![shared terminal demo](docs/screenshot.png)

*Pi checking docker containers on a live server - as seen in the shared web terminal.*

**English** · **[简体中文](README.zh-CN.md)**

</div>

---

## Why

> Pi 和人共享同一个 SSH 终端会话。Pi 敲的命令你在网页上看得见，你也能在同一页面里直接操作服务器。

The core invariant: **everything Pi does on the server flows through one shared
interactive shell**, so it is always visible in the web terminal.

## ✨ Features

- 🔭 **Full transparency** — every command Pi runs is visible in the web terminal, in real time
- 🤝 **True collaboration** — you type in the same shell Pi uses; share `sudo`, take over anytime
- 🖥️ **Real terminal** — xterm.js with colors, cursor, and full PTY semantics
- 🔀 **Multi-server** — connect several servers at once, each with its own terminal page
- 📦 **sftp built in** — binary-safe upload/download that doesn't flood the terminal
- 🔄 **Resilient** — keepalive + exponential-backoff auto-reconnect
- 🛡️ **Safe handoff** — `vim`/`top`/`tail -f` and friends are detected and handed to you

## Install

**One line with pi's built-in package manager** (recommended):

```bash
pi install git:github.com/welsione/pi-ssh-manager
```

That's it - pi clones the repo, installs dependencies, and registers the
extension automatically. Then start pi:

```bash
pi
```

<details>
<summary>Manual install (alternative)</summary>

```bash
git clone https://github.com/welsione/pi-ssh-manager.git ~/.pi/agent/extensions/pi-ssh-manager
cd ~/.pi/agent/extensions/pi-ssh-manager && npm install
```

</details>

## Configure servers

On first run a template `servers.json` is created for you. Edit it to add your
servers:

```json
{
  "servers": {
    "prod": { "host": "10.0.0.5", "user": "ubuntu", "privateKey": "~/.ssh/id_rsa", "agent": true },
    "dev":  { "host": "dev.local", "user": "root", "port": 2222 }
  },
  "default": "prod",
  "webPort": 0
}
```

- `privateKey` — path to a private key (`~` expanded). Use `agent: true` for ssh-agent.
- Password auth is prompted interactively if neither a key nor agent is configured.
- `webPort: 0` picks a random free port (recommended).

## Usage

In pi:

```
/ssh connect prod            # connect (saved server); starts web server, prints + opens the terminal URL
/ssh connect ubuntu@1.2.3.4  # ad-hoc connect; after connecting, you're asked whether to remember it
/ssh list                    # list connected + saved servers (unsaved ones are marked)
/ssh switch dev              # set the active server Pi's ssh tool targets
/ssh disconnect [name]       # disconnect one (or the active one)
/ssh url                     # reprint the dashboard URL
```

When you connect to an **ad-hoc** server (`user@host` that isn't in `servers.json`),
pi-ssh-manager asks whether to remember it. If you say yes, you can give it an
alias (default: the host/IP) and it's saved to `servers.json` so next time you
can just `/ssh connect <alias>`. Already-saved servers connect silently.

Connect on startup:

```bash
pi --ssh prod
```

You can connect **multiple servers at once**; each gets its own web terminal page
at `http://127.0.0.1:<port>/s/<name>/`. The dashboard at `/` lists them all.

## The web terminal

- Real xterm.js terminal mirroring the shared SSH session.
- Pi's commands and output appear live, as if typed by a person.
- You can type in the same terminal — your keystrokes go to the same shell.
- A status bar shows connection state and a "🤖 Pi running…" indicator when Pi
  has a command in flight.
- Multiple tabs can attach to the same session.
- When a server is **disconnected** (`/ssh disconnect` or connection lost after
  reconnect attempts are exhausted), its terminal page closes itself - trying
  `window.close()`, then falling back to a "disconnected" screen and redirecting
  to the dashboard.

## Pi's tools

### `ssh`
Run a shell command on the active (or named) server through the shared terminal.
Pi uses this for everything on the remote — `ls`, `cat`, `sed`, `grep`, etc. —
just like a human over SSH. Returns clean output (ANSI stripped), exit code, and
the remote pwd. Output is truncated (50KB / 2000 lines) to protect context.

```
ssh({ command: "systemctl status nginx", server: "prod", timeout: 60 })
ssh({ command: "tail -f /var/log/syslog", interactive: true })  # hand to the web terminal
```

- Prefer **absolute paths** — the shared shell's cwd may change between calls.
- `interactive: true` sends a raw line with no result collection, for things
  like `vim`/`top` where Pi should hand control to you in the web terminal.

### `sftp`
Binary-safe file upload/download. Doesn't go through the visible terminal (to
avoid flooding it with bytes); instead the web terminal shows a status event
("⬆ Pi uploaded …"). For text files, Pi can also use `ssh` with `cat`/`echo` to
keep it visible.

```
sftp({ action: "upload",   local: "./app.tar.gz", remote: "/srv/app.tar.gz" })
sftp({ action: "download", remote: "/etc/nginx/nginx.conf", local: "./nginx.conf" })
```

## Documentation for agents

[AGENTS.md](AGENTS.md) 是给 AI Agent 看的使用指南：工具能力边界、决策规则、
反模式与典型任务流程。如果你用其他 agent 框架，可以把这份文档注入它的上下文。

## How it works

The marker protocol is the crux. When Pi runs a command, it injects:

```sh
printf '\x1b]9;PISTART\x07'; <command>; __pi_code=$?; printf '\x1b]9;PIDONE:%d:%s\x07' "$__pi_code" "$PWD"
```

- `\x1b]9;...\x07` is an OSC sequence xterm.js **ignores** (invisible on screen),
  so the web terminal looks completely natural.
- The echoed command line and the shell prompt fall **outside** the markers, so
  Pi's captured result is just the command's clean output.
- `PIDONE:<exit>:<pwd>` tells Pi the command finished, its exit code, and the
  current remote working directory.

ANSI escape sequences (colors, cursor moves) are stripped from Pi's result for
readability, while the web terminal still renders them.

## Files

```
pi-ssh-manager/
├── package.json            # ssh2, ws
├── index.ts                # entry: flag, /ssh command, ssh + sftp tools, lifecycle
├── src/
│   ├── marker.ts           # OSC 9 marker injection + streaming parser
│   ├── shared-terminal.ts  # one SSH shell (PTY) + output taps + runCommand + sftp
│   ├── session-manager.ts  # multi-server connections + active session + servers.json
│   └── web/
│       └── server.ts       # http dashboard + per-session xterm page + WS pty/events bridge
└── servers.json            # your server config (gitignored — never commit secrets)
```

## License

[MIT](LICENSE)

## Limitations / roadmap

- `proxyJump` (bastion) config field is reserved but not yet wired (ssh2 proxy chain).
- xterm.js is loaded via CDN in the page; vendoring for offline use is a TODO.
- Pi and the human share one keyboard — there's a soft "Pi running" indicator but
  no hard mutex (intentional: it's a collaborative terminal).
- Background commands (`foo &`) return immediately to Pi; later output is
  web-only.
