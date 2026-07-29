# AGENTS.md — 使用指南（给 AI Agent 看）

本文档面向使用本扩展的 AI Agent（如 Pi）。它说明：`ssh` / `sftp` 两个工具的能力边界、最佳实践、常见陷阱与决策规则。人类用户请看 [README.md](README.md)。

## 核心心智模型

> **你和人共用同一个 shell。** 你在远端服务器上做的每件事，都会实时显示在共享的网页终端里，人也能随时在同一个终端打字。你没有"私有通道"——这正是设计意图：透明、可监督、可协作。

由此推出三条铁律：

1. **一切操作走 `ssh` 工具**——像人类敲 SSH 一样用 `ls`/`cat`/`sed`/`grep`/`awk` 等标准命令操作远端。没有独立的 read/write/edit 远端工具。
2. **优先使用绝对路径**——共享 shell 的 cwd 可能被人类改变，两次调用之间不可假设。
3. **不要秘密行动**——避免把输出重定向到看不见的地方；让命令的自然输出留在终端里。

## 工具一：`ssh`

在共享终端里执行一条 shell 命令，等待完成，返回干净结果。

```json
ssh({ "command": "systemctl status nginx --no-pager", "server": "prod", "timeout": 60 })
```

### 参数

| 参数 | 类型 | 默认 | 说明 |
|---|---|---|---|
| `command` | string | 必填 | 要执行的 shell 命令（会经过远端 shell 解析，可用管道、`&&`、重定向） |
| `server` | string | 活动会话 | 目标服务器名；省略时用当前活动连接 |
| `timeout` | number | 120 (秒) | 超时；长任务显式调大 |
| `interactive` | boolean | false | 见下文"交互式命令" |

### 返回值

```
<stdout+stderr, ANSI 已剥离, 截断至 50KB/2000 行>

[exit N] [pwd /remote/dir] [server name]
```

- **exit code** 永远可信（marker 协议捕获），用它判断成败，不要猜输出。
- **pwd** 是命令结束后的远端工作目录——你可以用来感知 cwd 漂移。

### 决策规则

**读文件** → 用 `cat` / `head` / `tail` / `sed -n '1,50p'`：

```
ssh({ command: "sed -n '1,80p' /etc/nginx/nginx.conf" })
```

**改文件** → 用 `sed -i`、heredoc、`printf` 追加等，改动前后各看一次：

```
ssh({ command: "grep -n 'listen' /etc/nginx/nginx.conf" })
ssh({ command: "sed -i 's/listen 80;/listen 8080;/' /etc/nginx/nginx.conf && grep -n 'listen' /etc/nginx/nginx.conf" })
```

**多行写入** → 用带引号的 heredoc（`<<'EOF'` 防变量展开）：

```
ssh({ command: "cat > /tmp/app.conf <<'EOF'\nkey=value\nEOF" })
```

**长任务** → 调大 timeout；或后台化 + 轮询：

```
ssh({ command: "nohup ./deploy.sh > /tmp/deploy.log 2>&1 & echo started" })
ssh({ command: "tail -20 /tmp/deploy.log" })   # 稍后轮询
```

**危险命令前先探查**：`rm` 之前先 `ls` 确认；`mv` 覆盖之前先检查目标存在性。

### 交互式命令（`interactive: true`）

vim、top、less、tail -f、ssh 跳转等**需要人接管的**命令，用 `interactive: true` 发出，然后明确告诉用户"请在网页终端里继续操作"。扩展内置了常见交互命令的自动识别（vim/top/less/htop/tmux/ssh/su 等），会自动降级为交互模式，但显式声明更清晰。

```
ssh({ command: "vim /etc/hosts", interactive: true })
```

注意：交互模式下**拿不到结果**，命令完成与否需要用户反馈或后续探测。

### sudo 与密码

- `sudo` 命令会阻塞在密码提示上。用户可以在网页终端直接输入密码（sudo 不回显，密码不会泄露给你）。
- 发 sudo 命令时**调大 timeout**（建议 180s+）给用户留输入时间，并在回复中提醒用户去网页终端输密码。
- 若 sudo 凭证在缓存期内（默认 15 分钟），不会再次提示。

### 已知边界

- **后台命令**（`foo &`）立即返回，之后的输出只出现在网页终端，你拿不到——后续用 `tail`/`cat` 日志文件来获取。
- **输出截断**：超过 50KB/2000 行会被截断。大输出先 `| tail` / `| head` 或写文件再分段读。
- **cwd 漂移**：每次调用都在当前 shell 状态上继续；人类 `cd` 过的话你也跟着漂。用返回的 `[pwd ...]` 感知，用绝对路径防御。

## 工具二：`sftp`

二进制安全的文件上传/下载。**不经过共享终端**（避免字节刷屏），网页状态栏只显示事件提示。

```json
sftp({ "action": "upload", "local": "./app.tar.gz", "remote": "/srv/app.tar.gz" })
sftp({ "action": "download", "remote": "/var/log/syslog", "local": "./syslog.txt" })
```

### 决策规则

- **二进制/大文件** → 一律用 `sftp`。
- **小文本文件** → 想让人在终端里看见内容，用 `ssh` + `cat`/`heredoc`；无所谓可见性用 `sftp`。
- **权限不足时**：先 `sftp` 到有权限的目录（如 `~/` 或 `/tmp/`），再 `ssh` + `sudo mv/cp` 到目标（提醒用户输密码）。
- 远端路径不存在父目录时先 `ssh({ command: "mkdir -p ..." })`。

## 典型任务流程示例

**部署一个静态文件到 nginx：**

```
1. ssh({ command: "ls -la /var/www/html/ && systemctl is-active nginx" })   # 探查
2. sftp({ action: "upload", local: "./index.html", remote: "/tmp/index.html" })
3. ssh({ command: "sudo cp /tmp/index.html /var/www/html/ && rm /tmp/index.html", timeout: 180 })
   → 提醒用户：sudo 需要密码时请去网页终端输入
4. ssh({ command: "curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1/" })  # 验证
```

**排查服务问题：**

```
1. ssh({ command: "systemctl status myapp --no-pager | head -20" })
2. ssh({ command: "journalctl -u myapp -n 50 --no-pager" })
3. ssh({ command: "df -h / && free -h" })
```

## 反模式（不要这么做）

- ❌ 用相对路径连续操作（cwd 会漂）→ ✅ 绝对路径
- ❌ `rm -rf` 不先 `ls` 确认 → ✅ 先探查再删除
- ❌ 交互式命令不开 `interactive` 等结果 → ✅ 开 interactive 并告知用户接管
- ❌ sudo 命令默认 timeout（用户还没输完密码就超时）→ ✅ timeout 180+
- ❌ 把敏感输出藏到用户看不见的地方 → ✅ 保持透明
- ❌ 大段二进制走 ssh 终端 → ✅ 走 sftp

## 会话管理（用户侧命令，Agent 不可调用）

连接/切换/断开是**用户在 pi 里执行的斜杠命令**，Agent 不能直接发起连接。如果没有活动连接，`ssh` 工具会返回错误并提示用户执行 `/ssh connect <name>`--此时把该提示原样转告用户即可，不要自己编造连接方式。

连接临时服务器（`user@host`）时扩展会询问用户是否记住并设置别名；Agent 无需关心此流程，仅知道已保存的服务器后续可用 `/ssh connect <别名>` 重连即可。
