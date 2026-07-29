<div align="center">

# 🖥️ pi-ssh-manager

### 一个 SSH 终端，两个操作者 —— 你和你的 AI agent。

**Pi 通过真实的交互式 SSH shell 在你的服务器上执行命令。**
**每一次按键都实时流到网页终端，你可以旁观 —— 也可以随时接管。**

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![pi extension](https://img.shields.io/badge/pi-extension-blueviolet.svg)](https://github.com/earendil-works/pi-coding-agent)
[![ssh2](https://img.shields.io/badge/powered%20by-ssh2-blue.svg)](https://github.com/mscdex/ssh2)
[![xterm.js](https://img.shields.io/badge/terminal-xterm.js-green.svg)](https://xtermjs.org/)

![共享终端演示](docs/screenshot.png)

*Pi 在真实服务器上检查 docker 容器 —— 正如在共享网页终端中所见。*

**[English](README.md)** · **简体中文**

</div>

---

## 为什么做这个

> Pi 和人共享同一个 SSH 终端会话。Pi 敲的命令你在网页上看得见，你也能在同一页面里直接操作服务器。

核心不变量：**Pi 在服务器上做的一切都流经同一个共享交互式 shell**，因此始终在网页终端里可见。

## ✨ 特性

- 🔭 **完全透明** —— Pi 执行的每一条命令都实时显示在网页终端里
- 🤝 **真正的协作** —— 你在 Pi 使用的同一个 shell 里打字；共享 `sudo`，随时接管
- 🖥️ **真实终端** —— xterm.js，支持颜色、光标和完整的 PTY 语义
- 🔀 **多服务器** —— 同时连接多台服务器，每台一个独立终端页面
- 📦 **内置 sftp** —— 二进制安全的上传/下载，不会刷屏终端
- 🔄 **稳定可靠** —— keepalive + 指数退避自动重连
- 🛡️ **安全交接** —— `vim`/`top`/`tail -f` 等命令会被识别并交给你接管

## 安装

**用 pi 内置包管理器一行安装**（推荐）：

```bash
pi install git:github.com/welsione/pi-ssh-manager
```

就这么简单 -- pi 会自动克隆仓库、安装依赖并注册扩展。然后启动 pi：

```bash
pi
```

<details>
<summary>手动安装（备选）</summary>

```bash
git clone https://github.com/welsione/pi-ssh-manager.git ~/.pi/agent/extensions/pi-ssh-manager
cd ~/.pi/agent/extensions/pi-ssh-manager && npm install
```

</details>

## 配置服务器

首次运行会自动创建 `servers.json` 模板，编辑它添加你的服务器：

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

- `privateKey` —— 私钥路径（`~` 会展开）。用 `agent: true` 走 ssh-agent。
- 如果既没配私钥也没配 agent，会交互式提示输入密码。
- `webPort: 0` 随机选一个空闲端口（推荐）。

## 用法

在 pi 里：

```
/ssh connect prod            # 连接（已保存的服务器）；启动 web 服务，打印并打开终端 URL
/ssh connect ubuntu@1.2.3.4  # 临时连接；连接后会询问是否记住
/ssh list                    # 列出已连接 + 已保存的服务器（未保存的会标出）
/ssh switch dev              # 切换 Pi 的 ssh 工具的目标活动服务器
/ssh disconnect [name]       # 断开一个（或活动服务器）
/ssh url                     # 重新打印 dashboard URL
```

连接**临时**服务器（不在 `servers.json` 里的 `user@host`）时，pi-ssh-manager
会询问是否记住。选是的话可以设置别名（默认用 host/IP），保存到
`servers.json`，下次直接 `/ssh connect <别名>` 即可。已保存的服务器连接时不会
再问。

启动时连接：

```bash
pi --ssh prod
```

可以**同时连接多台服务器**；每台有自己的网页终端页面，地址是
`http://127.0.0.1:<port>/s/<name>/`。根路径 `/` 的 dashboard 列出全部。

## 网页终端

- 真实的 xterm.js 终端，镜像共享 SSH 会话。
- Pi 的命令和输出实时出现，就像人在敲一样。
- 你可以在同一个终端里打字 —— 你的按键进入同一个 shell。
- 状态栏显示连接状态，Pi 有命令在执行时显示 "🤖 Pi running…" 指示。
- 多个标签页可以附加到同一个会话。
- 服务器**断开**时（`/ssh disconnect`，或连接丢失且重连次数耗尽），其终端页面会自动关闭——先尝试 `window.close()`，失败则显示“已断开”提示并跳转回 dashboard。

## Pi 的工具

### `ssh`
在共享终端里执行一条 shell 命令。Pi 用它做远端的一切 —— `ls`、`cat`、
`sed`、`grep` 等等，就像人类敲 SSH 一样。返回干净输出（已剥离 ANSI）、
退出码和远端 pwd。输出会被截断（50KB / 2000 行）以保护上下文。

```
ssh({ command: "systemctl status nginx", server: "prod", timeout: 60 })
ssh({ command: "tail -f /var/log/syslog", interactive: true })  # 交给网页终端
```

- 优先用**绝对路径** —— 共享 shell 的 cwd 在调用间可能变化。
- `interactive: true` 发送一行原始输入、不收集结果，用于 `vim`/`top` 这类
  Pi 应该把控制权交给你的场景。

### `sftp`
二进制安全的文件上传/下载。不经过可见终端（避免字节刷屏）；
网页终端会显示状态事件（"⬆ Pi uploaded …"）。文本文件也可以用 `ssh` +
`cat`/`echo` 保持可见。

```
sftp({ action: "upload",   local: "./app.tar.gz", remote: "/srv/app.tar.gz" })
sftp({ action: "download", remote: "/etc/nginx/nginx.conf", local: "./nginx.conf" })
```

## 工作原理

marker 协议是关键。Pi 执行命令时注入：

```sh
printf '\x1b]9;PISTART\x07'; <command>; __pi_code=$?; printf '\x1b]9;PIDONE:%d:%s\x07' "$__pi_code" "$PWD"
```

- `\x1b]9;...\x07` 是一个 xterm.js **会忽略**的 OSC 序列（屏幕上不可见），
  所以网页终端看起来完全自然。
- 回显的命令行和 shell 提示符落在 marker **之外**，所以 Pi 捕获的结果
  只是命令的干净输出。
- `PIDONE:<exit>:<pwd>` 告诉 Pi 命令结束了、退出码多少、当前远端工作目录。

ANSI 转义序列（颜色、光标移动）会从 Pi 的结果里剥离以提升可读性，
而网页终端仍然正常渲染它们。

## Agent 使用文档

[AGENTS.md](AGENTS.md) 是给 AI Agent 看的使用指南：工具能力边界、决策规则、
反模式与典型任务流程。如果你用其他 agent 框架，可以把这份文档注入它的上下文。

## 文件结构

```
pi-ssh-manager/
├── package.json            # ssh2, ws
├── index.ts                # 入口：flag、/ssh 命令、ssh + sftp 工具、生命周期
├── src/
│   ├── marker.ts           # OSC 9 marker 注入 + 流式解析器
│   ├── shared-terminal.ts  # 一个 SSH shell (PTY) + 输出 tap + runCommand + sftp
│   ├── session-manager.ts  # 多服务器连接 + 活动会话 + servers.json
│   └── web/
│       └── server.ts       # http dashboard + 每会话 xterm 页面 + WS pty/events 桥
├── servers.example.json    # 配置模板（复制为 servers.json 使用）
├── servers.json            # 你的服务器配置（已 gitignore，切勿提交密钥）
└── docs/
    └── screenshot.png      # README 演示截图
```

## 限制 / 路线图

- `proxyJump`（跳板机）配置字段已预留但尚未接通（ssh2 代理链）。
- xterm.js 通过 CDN 加载；离线使用的本地化打包是 TODO。
- Pi 和人共用一个键盘 —— 有软性的 "Pi running" 指示但没有硬性互斥
 （刻意为之：这是一个协作式终端）。
- 后台命令（`foo &`）立即返回给 Pi；后续输出只在网页可见。

## 许可证

[MIT](LICENSE)
