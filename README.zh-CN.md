<p align="center">
  <img src="build/icons/256x256.png" width="128" height="128" alt="Lectern 图标">
</p>

<h1 align="center">Lectern</h1>

<p align="center">
  面向终端编程代理（<b>Claude Code</b>、<b>Antigravity CLI</b>、<b>Codex CLI</b>）的统一桌面工作台，原生管理本机与 SSH 会话。
</p>

<p align="center">
  <a href="https://github.com/sharinka0715/lectern/releases/latest"><img src="https://img.shields.io/github/v/release/sharinka0715/lectern?label=release" alt="最新版本"></a>
  <a href="https://github.com/sharinka0715/lectern/actions/workflows/release.yml"><img src="https://img.shields.io/github/actions/workflow/status/sharinka0715/lectern/release.yml?label=release%20workflow" alt="发行工作流"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/sharinka0715/lectern" alt="MIT 许可证"></a>
  <img src="https://img.shields.io/badge/platform-macOS%20%7C%20Linux-lightgrey" alt="macOS 和 Linux">
</p>

<p align="center">
  <a href="README.md">English</a> · <b>简体中文</b>
</p>

![Lectern 统一多代理桌面工作台](docs/images/chat-zh-CN.png)

Lectern 通过本机 shell 或系统 OpenSSH 管理 `tmux` 里的原版编程代理，把多台机器上的对话放进一个桌面工作台。关闭页签后，任务仍可在目标机上继续。重新打开对话即可查看进展、回答问题或接管终端。

每个 CLI 负责登录、请求模型、执行权限策略并保存原始会话记录。远端无需安装 Lectern，也不用新增监听端口。

## 支持的编程代理

在每台运行会话的机器上安装要使用的 CLI。Claude Code 低于下表版本、Antigravity 或 Codex 与下表版本不同时，Lectern 会提示版本差异，仍允许启动。缺少对应 CLI 时可以浏览已有记录，但无法新建或续接该类会话。

| CLI | 命令 | 测试基线 | 有区别的操作 |
| --- | --- | --- | --- |
| Claude Code | `claude` | `2.1.352`（最早测试版本） | JSON 配置、`/btw`、可用时恢复代码、手动绑定 tmux 窗格 |
| Antigravity CLI | `agy` | `1.6.7` | JSON 配置、`/btw`、定时任务、按模型组显示额度 |
| Codex CLI | `codex` | `0.180.0` | TOML 配置、`/side`、`/review`、非阻塞问答、持续运行与休眠等待 |

三者都支持新建、续接、改名、回退、分叉、压缩、模型和推理强度选择。具体选项由目标机上的 CLI 和当前账号决定。默认启动方式和自动压缩阈值按 CLI 设置，默认配置文件按机器和 CLI 设置。

## 核心功能

### 多窗口工作台

- **按项目或时间浏览**本机和 SSH 会话。侧栏顶部可选「全部」、Claude、Antigravity 或 Codex。也可开启「只显示已续接」或「进行中优先」。
- **管理页签**。开启预览页签时，单击对话临时预览，双击或发送消息后固定。拖出对话页签可独立成窗，拖到另一窗口的页签栏可合并，`Esc` 取消拖动。
- **每个对话**有自己的文件、预览和活动页签。点「终端」可看原屏，显式接管后才能直接向 CLI 输入。

### 阅读、预览和下载

- **消息**支持代码高亮、差异、表格、LaTeX 数学公式和图片。Mermaid 的 `flowchart` 和 `graph` 流程图可以放大查看。按 `Ctrl/⌘+F` 搜索已加载的消息，点左侧轮次导航可加载更早的对话。
- **文件**可从回复链接或项目文件树打开。右侧栏支持代码、Markdown、HTML、图片、PDF 和音视频。安装 VS Code 后可打开本地文件，远程项目需要 Remote - SSH。
- **文档预览**支持只读的 DOCX、XLSX、PPTX、CSV 和 TSV。复杂版式可能简化，ODT、ODS 和 ODP 只提取文字。大文件可能只展示开头部分，查看完整内容请下载原文件。
- **下载并打开**将文件保存到系统下载目录下的 `Lectern` 文件夹。部分脚本和安装包只会在文件管理器中显示。也可选「另存为…」。传输中可在右下角查看进度、速率或取消。

### 发送与跟进

- **输入**时用 `@` 引用文件，用 `/` 查命令和技能。拖放或粘贴附件，远端会话会先上传文件。回复中通常按 `Enter` 排队，`Ctrl/⌘+Enter` 插话。压缩时只能排队，Codex 提示正在持续运行时直接插话。
- **审批和问答**由你在卡片里决定。支持追踪三种 CLI 的 `/goal`。Codex 的非阻塞问题可以在回复中作答，定时等待时会单独显示「休眠等待」。
- **活动面板**可查看子代理、后台终端以及对应 CLI 支持的监控和定时任务。文件树可查看 Git 变更。
- **回复完成提示音**默认关闭。开启后各 CLI 有不同音色，后台窗口也能播放。仍有后台工作、回退、续接或自动继续执行时会抑制提示音。
- **个性化设置**可调整主题、字号和时间显示的时区。启用「桌面宠物」后，可用气泡提醒待确认事项、回复完成和错误。共享屏幕时可隐藏气泡里的对话标题。

### 连接、账号和隐私

- **OpenSSH** 使用本机配置、密钥、SSH agent 和跳板机。需要时在应用中输入密码、验证码或核对主机指纹。
- **订阅额度**显示 CLI 提供的剩余量和上次更新时间。切换展示账号或 Antigravity 分组只改变显示。「用量统计」另按历史请求汇总 token 和估算费用。
- **切换登录账号**在「设置 → 账号」或新对话草稿里操作，仅支持 Codex 和 Antigravity。各机器分别登录，凭据留在目标机。Antigravity 不支持远程 Mac 切号，本机 Mac 切号会影响桌面版。Codex 使用系统密钥环时有切号限制。
- **本机诊断**默认记录会话片段、终端画面和输入，可能含敏感内容。可在「诊断日志」关闭原文记录，旧日志会保留到滚动清理。日志不会自动上传。[了解诊断与重放](docs/diagnostics.md)
- **网络访问**包括本机或 SSH 会话、可关闭的 GitHub 更新检查，以及 CLI 自身发起的请求。Markdown 不自动加载远程图片。HTML 文件预览能执行脚本、读取相对资源并访问外部 HTTP(S) 地址，请只预览可信页面。

## 界面预览

**文件预览**可在对话旁查看本机或 SSH 文件，包括多工作表 Excel、Word、PowerPoint、HTML、Markdown 和媒体。

![对话旁边的多工作表 Excel 预览](docs/images/preview-zh-CN.png)

**订阅额度**可按机器和账号查看。点选账号会更改侧栏显示的读数，悬停可查看更新时间和来源。

![左下角三家订阅额度栏与多账号浮窗](docs/images/quota-zh-CN.png)

## 系统要求

- **Lectern 本身**运行于 **macOS**（Apple 芯片或 Intel）和 **Linux**（x64）。
- **每台运行会话的机器**（本机或 SSH 主机）需要是 macOS 或 Linux，具备 POSIX shell、[tmux](https://github.com/tmux/tmux/wiki/Installing)，以及**至少一种**受支持的代理 CLI：
  - **Claude Code**：参见 [安装文档](https://code.claude.com/docs/en/setup)（建议 `2.1.352` 或更高版本）。
  - **Antigravity CLI**：`curl -fsSL https://antigravity.google/cli/install.sh | bash`（已测试 `1.6.7`）。
  - **Codex CLI**：`npm i -g @openai/codex`（已测试 `0.180.0`）。
  - 请先在该机器的普通终端里运行一次对应 CLI，完成登录和首次初始化（或在配置文件中填好 API Key / 模型提供方）。
- **SSH** 直接使用系统自带的 OpenSSH 客户端和现有配置，远端无需额外安装任何服务。

## 下载安装

前往 [最新发行版](https://github.com/sharinka0715/lectern/releases/latest) 下载对应系统的安装包：

| 系统 | 文件 |
| --- | --- |
| macOS（Apple 芯片） | `lectern-<版本>-mac-arm64.dmg` |
| macOS（Intel） | `lectern-<版本>-mac-x64.dmg` |
| Linux | `lectern-<版本>-linux-x86_64.AppImage` 或 `lectern-<版本>-linux-amd64.deb` |

下载同一发布页的 `SHA256SUMS`。在下载目录中把下方文件名替换为所下载的安装包，按系统选择一行执行，核对输出与清单中该文件的摘要是否一致。

```bash
shasum -a 256 lectern-0.6.1-mac-arm64.dmg        # macOS 示例
sha256sum lectern-0.6.1-linux-x86_64.AppImage    # Linux 示例
```

- **macOS** 也提供对应架构的 ZIP。打开 DMG 后将 Lectern 拖入「应用程序」。未使用开发者证书签名和公证的构建可能触发系统提示，确认来源后按系统提示操作。
- **Linux** 可安装 DEB，或给 AppImage 添加执行权限后运行。

正式安装包默认在启动约 20 秒后、之后每 4 小时检查 GitHub 更新，可在设置中关闭。确认下载后，Lectern 用同一发布页的 `SHA256SUMS` 校验安装包，由你决定何时安装。

## 快速上手

1. 在目标机的终端完成 CLI 初始化。Lectern 找不到已安装的 CLI 时，在「设置 → CLI 位置」填写该机器上的可执行文件绝对路径。
2. 首次打开时选择按 CLI 分开或合并显示。之后可在侧栏顶部切换「全部」或指定 CLI。
3. 从欢迎页添加本机文件夹，或在侧栏「更多操作」中选「添加 SSH 机器」。可填主机别名、`user@hostname`，或从 `~/.ssh/config` 导入。需要认证时，点主机旁的「登录」。
4. 点机器旁的文件夹加号添加项目。手动添加的目录默认只列运行中的会话，点「扫描所有对话」加载已有历史。也可用「发现会话」查找有历史记录的目录。
5. 单击文件夹展开或收起，双击文件夹或点旁边的「+」新建对话。首次发送时启动 CLI。打开已保存的对话，点「续接会话」继续。

`~/.ssh/config` 示例：

```sshconfig
Host devbox
  HostName devbox.example.com
  User dev
  IdentityFile ~/.ssh/id_ed25519
```

- **SSH 连接**会优先复用可用的用户连接。Lectern 自建的连接默认空闲保留一小时。手动断开暂停本次应用运行中的自动重连，不影响远端 tmux 或用户自建的 SSH 连接。
- **常用快捷键**。按 `Ctrl/⌘+N` 新建对话，`Ctrl/⌘+K` 聚焦侧栏筛选框，`Ctrl/⌘+P` 搜对话和目录。输入 `>` 或按 `Ctrl/⌘+Shift+P` 只列操作。更多快捷键见左下角的「使用说明」。
- **页签和窗口**。按 `Ctrl+Tab` 切换对话页签，`Ctrl/⌘+W` 关闭当前页签，`Ctrl/⌘+Shift+N` 新建窗口，`Ctrl/⌘+Shift+W` 关闭窗口。关闭最后一个窗口通常会隐藏到托盘。隐藏后仍会跟踪回复并按设置提醒，自动检查会放慢，恢复窗口时立即刷新当前对话。退出应用时可以保留所有会话、只关闲置会话或关闭全部。
- **会话管理**默认只识别 `lectern-` 前缀的 tmux 会话，并校验窗格和进程身份。Claude Code 还可通过命令中心手动绑定终端。要结束当前代理进程，点「关闭对话」。已保存的记录可供续接。

### 侧栏状态指示说明

| 图标 | 含义 |
| --- | --- |
| 无 | 仅保存的历史记录，当前未运行 |
| 绿色实心圆 | 代理正在运行，等待你的输入 |
| 闪烁绿圆 | 代理正在生成回复（系统开启减少动态效果时不闪烁） |
| 浅蓝空心圆 | Codex 正在休眠等待。回合仍然有效，可以插话唤醒或停止 |
| 橙色实心圆 | 等待你的输入、权限确认或问答回复 |
| 红色实心圆 | 连接或会话发生异常 |
| 蓝色实心圆 | 有未读回复，或被你手动标记为未读 |
| 闪烁绿色空心圆 | 回复已完成，但仍有后台任务在运行 |
| 闪烁蓝色空心圆 | 回复已完成且仍有后台任务，同时带有未读标记 |

有后台任务时，未读会显示在空心圈上。等待操作或正在回复的状态优先显示，悬停可看详情。右键对话可以手动标记已读或未读。

## 从源码构建

需要 **Node.js 22.12+** 与 npm；演示模式与测试另需 `tmux`（macOS 或 Linux）。

```bash
git clone https://github.com/sharinka0715/lectern.git
cd lectern
npm ci
npm run dev     # 开发模式，改动后热重载
npm run demo    # 离线演示：真实 tmux + 模拟代理，不发模型请求
npm run build   # 类型检查与生产构建，随后可用 `npm start` 启动
npm run dist    # 打包当前平台安装包至 test-results/package/
```

演示使用临时工作目录、私有 tmux 和模拟 Claude，不会向模型发请求。若希望同时隔离界面偏好，可用 `LECTERN_USER_DATA="$(mktemp -d)" npm run demo`。

## 参与贡献

开发环境、测试与隐私检查见 [CONTRIBUTING.md](CONTRIBUTING.md)。维护者可从[架构说明](docs/architecture.md)、[Antigravity 适配](docs/agy.md)和 [Codex 适配](docs/codex.md)了解实现。[性能与长稳验证](docs/performance.md)收录长对话、SSH 和多页签的实测结果与复测方法。反馈问题时请参考[诊断指南](docs/diagnostics.md)，分享前检查并移除私密内容。

## 致谢

早期的 `tmux` 控制、JSONL 历史解析与会话绑定思路受 [edemko/claude-chat](https://github.com/edemko/claude-chat) 启发；Lectern 为完全独立编写的代码库。

Lectern 是独立开源项目，与 Anthropic、Google 或 OpenAI 没有任何隶属或背书关系。Claude 与 Claude Code 是 Anthropic 的商标；Antigravity 与 Gemini 是 Google 的商标；Codex 是 OpenAI 的商标。

## 许可证

[MIT](LICENSE)
