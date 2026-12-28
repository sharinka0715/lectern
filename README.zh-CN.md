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

Lectern 在本机或任意 SSH 机器上通过 `tmux` 运行原版终端编程代理（**Claude Code**、**Antigravity CLI**、**Codex CLI**），把每段会话汇聚到一套类 Chrome 的多窗口桌面工作台中。退出 Lectern 后会话仍在 `tmux` 里继续运行，随时打开即可无缝续接。

远端机器无需安装任何额外组件。每个 CLI 照常保留各自的登录状态、模型请求、权限策略、配置文件和历史记录；Lectern 只通过本机 shell 或系统自带的 OpenSSH 与它们交互。

## 支持的编程代理

在需要运行会话的机器上，按需安装**任意一个或多个**即可：

| 代理 CLI | 启动命令 | 已测试版本 | 在 Lectern 中的核心能力 |
| --- | --- | --- | --- |
| **Claude Code** | `claude` | `2.1.352+` | 默认 auto mode、每段对话独立 JSON 配置、模型与推理强度切换、`/goal`、`/btw`、`/compact`、`/fork`、消息回退、提示缓存与 5 小时/周额度记录 |
| **Antigravity CLI** | `agy` | `1.6.4` | 实时流式输出、审批与交互式问答、模型与推理强度切换、`/goal`、`/btw`、`/compact`、`/fork`、回退、本机与 SSH 切号、Gemini/3P 额度追踪 |
| **Codex CLI** | `codex` | `0.180.0` | 实时流式输出、停止/排队/即时插话、阻塞与异步问答、模型与推理强度、`/goal`、`/side`、自定义自动压缩阈值（`-c`）、定时等待「休眠等待」状态、本机与 SSH 切号、5 小时/周额度追踪 |

## 核心功能

### 统一多代理与类 Chrome 多窗口工作台
- **三家代理同屏管理。** 侧栏顶部提供四态切换器（**全部 / Claude / Antigravity / Codex**），既可专注单个代理，也可把三家的本机与远程项目合并查看。
- **类 Chrome 页签与独立多窗口。** 对话以顶部页签打开——单击为临时预览页签（斜体标题），双击或操作后固定。支持跟手拖动重排、拖离页签栏即无缝独立成窗（不重新加载），以及跨窗口磁吸合并页签。
- **文件、预览与活动归属到每个对话。** 文件浏览器、打开的文件预览与会话活动均绑定到各自对话并在后台保持缓存，切换页签不再重新加载。
- **跨项目排序与进行中优先。** 支持按机器和项目文件夹分组，或将所有本机与 SSH 会话统一按更新时间排列；开启「进行中优先」可将正在回复、等待确认和运行后台任务的对话置顶。
- **一键直达原始终端。** 每段会话背后都是真实的 `tmux` 会话，随时点开查看终端原屏或手动接管输入。

### 完整渲染、多格式预览与文件直下
- **完整技术 Markdown 渲染。** 支持代码语法高亮、编辑差异（diff）、GFM 表格、全面兼容三家 CLI 的 LaTeX 数学公式（`$...$`、`$$...$$`、`\(...\)`、`\[...\]`、`\begin{align}` 及表格内含竖线的公式）、可缩放拖拽的 Mermaid 流程图与图片灯箱。
- **内置本机与 SSH 文件预览。** 回复里提到的文件路径自动识别为可点击链接，右侧栏还提供完整项目文件树及 **在 VS Code 中打开**（支持本机与 Remote-SSH）。可直接只读预览代码、Markdown、**HTML 实时渲染**（支持相对路径资源与外部 CDN，可切回源码）、**零外部依赖的 Office 与 CSV/TSV 轻预览**（Word `.docx`、多工作表 Excel `.xlsx`、PowerPoint `.pptx` 幻灯片与讲稿、`.csv`/`.tsv`）、图片、PDF 及音视频。
- **一键直下自动打开与实时进度条。** 点击任意文件预览、文件树条目或图片的下载按钮，直接下载到默认目录（`~/Downloads/Lectern`）并在完成后自动打开；右下角浮动进度条实时显示进度、速率、随时取消与打开目录，同时保留「另存为…」。

### 顺手操控、后台任务与智能提醒
- **高效输入框。** 输入 `@` 检索引用项目文件，输入 `/` 唤起命令与技能；拖入、粘贴或选择文件和截图（SSH 机器自动上传）；回复进行中支持排队发送或立即引导（steer）；按需开启完全放行模式，并可在设置中为各 CLI 配置自动压缩阈值。
- **审批卡、问答卡与 `/goal` 跟踪。** 不离开聊天就能确认工具调用、信任目录、回答阻塞或异步提问；完整跟踪三家 CLI 的 `/goal` 状态与 Codex 的「休眠等待」定时等待，多段执行过程折叠保留后台唤醒间的正式回复。
- **后台任务面板。** 在对话专属的右侧栏中查看仓库变更、子代理（各自展开独立对话视图）、后台终端、监控器与定时任务。
- **分 CLI 回复完成提示音。** 可选开启回复完成音效（默认关闭，可在设置中试听），Claude Code、Antigravity 与 Codex 拥有不同音色；窗口最小化或在后台时同样播音，与未读蓝点严格同步，回退、`/compact`、`/goal` 自主续跑或仍有后台任务时不误响。

### SSH、多账号、额度总览与隐私
- **原生 OpenSSH 集成。** 沿用 `~/.ssh/config`、密钥、SSH agent 和跳板机，支持一键导入配置、应用内输入密码 / 动态验证码 / 确认主机指纹、可配空闲连接复用时长与手动断开。
- **左下角三家订阅额度栏与多账号切换。** 一眼查看 Claude Code、Antigravity 与 Codex 的 5 小时及周剩余额度（无 5 小时窗口时仅显示周额度）；点击展开多机器多账号浮窗，附带明确的**上次更新时间**与来源机器，支持本机与 SSH 切换 Antigravity / Codex 账号，并提供独立的**用量统计**视图。
- **主机检查、多主题与中英文。** 自动检测每台机器的 `tmux` 与三家 CLI 并给出对应系统的安装/升级命令；内置浅色/深色**经典**、**纸页**及自定义实时主题，支持简体中文与英文及自定义时区。
- **隐私优先与可校验更新。** 无遥测。除可选的 GitHub 新版本检查（下载包经 `SHA256SUMS` 校验，绝不静默安装）外，Lectern 仅与你自己的机器通信，不加载 Markdown 中的远程图片。

## 界面预览

**内置文件与 Office 预览**：在对话旁直接查看本机或 SSH 机器上的项目文件，支持多工作表 Excel、Word、PowerPoint、实时 HTML、Markdown、代码与多媒体。

![对话旁边的多工作表 Excel 预览](docs/images/preview-zh-CN.png)

**订阅额度剩余栏与多账号切换**：左下角常驻展示三家 CLI 的剩余额度，点击展开多机器多账号详情、固定展示账号并查看上次更新时间。

![左下角三家订阅额度栏与多账号浮窗](docs/images/quota-zh-CN.png)

## 系统要求

- **Lectern 本身**运行于 **macOS**（Apple 芯片或 Intel）和 **Linux**（x64）。
- **每台运行会话的机器**（本机或 SSH 主机）需要是 macOS 或 Linux，具备 POSIX shell、[tmux](https://github.com/tmux/tmux/wiki/Installing)，以及**至少一种**受支持的代理 CLI：
  - **Claude Code**：参见 [安装文档](https://code.claude.com/docs/en/setup)（建议 `2.1.352` 或更高版本）。
  - **Antigravity CLI**：`curl -fsSL https://antigravity.google/cli/install.sh | bash`（已测试 `1.6.4`）。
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

安装包暂未使用开发者证书签名，首次打开时系统可能会拦截提示：

- **macOS：** 打开 DMG 将 Lectern 拖入「应用程序」。若提示无法验证，前往「系统设置 → 隐私与安全性」点击「仍要打开」，或执行一次 `xattr -dr com.apple.quarantine /Applications/Lectern.app`。
- **Linux：** 给 AppImage 加上可执行权限（`chmod +x lectern-*.AppImage`）直接运行，或用 `sudo apt install ./lectern-<版本>-linux-amd64.deb` 安装 DEB。

校验安装包：将其与同版本发布页中的 `SHA256SUMS` 放在同一目录，运行：

```bash
shasum -a 256 -c SHA256SUMS --ignore-missing   # macOS
sha256sum -c SHA256SUMS --ignore-missing       # Linux
```

Lectern 在启动后及每隔数小时自动检查 GitHub 新版本（可在「设置 → 更新」关闭），下载前始终询问，绝不自动安装。

## 快速上手

1. 在目标机器上安装 `tmux` 以及你要使用的代理 CLI（`claude`、`agy`、`codex` 任选其一或多个），先在终端运行一次完成登录。
2. 打开 Lectern，在欢迎页选择「扫描本机目录」「添加本机文件夹」或「添加 SSH 远程连接」。
3. 添加 SSH 机器时，点击「+ SSH」输入 `~/.ssh/config` 里的主机别名或 `user@hostname`，也可直接「从 ~/.ssh/config 导入」。需要密码、动态验证码或确认主机指纹时，点主机旁的「登录」。
4. 点击任意机器右侧的文件夹图标添加项目目录并选择默认 CLI（或在顶部切到「全部」统一管理多 CLI 项目）。
5. 按 `⌘N` / `Ctrl+N` 新建对话，或点开历史对话后点击「续接会话」。

`~/.ssh/config` 示例：

```sshconfig
Host devbox
  HostName devbox.example.com
  User dev
  IdentityFile ~/.ssh/id_ed25519
```

- **SSH 连接复用：** Lectern 自己建立的 SSH 连接默认在最后一个会话结束后保持 1 小时（重启应用也可复用）。可在「设置 → SSH 连接」调整时长或改为退出时断开，也可在侧栏右键手动断开某台主机（远端 `tmux` 会话不受影响）。
- **后台持久化：** 退出 Lectern 后对话继续在 `tmux` 中运行。关闭页签或窗口仅关闭视图；点右上角「关闭对话」才会结束对应的代理进程。
- **`tmux` 会话隔离：** Lectern 仅管理以 `lectern-` 开头的 `tmux` 会话（如 `lectern-`、`lectern-agy-`、`lectern-codex-`），不会干扰你手动创建的其它 `tmux` 窗口。

### 侧栏状态指示说明

| 图标 | 含义 |
| --- | --- |
| 无 | 仅保存的历史记录，当前未运行 |
| 绿色实心圆 | 代理正在运行，等待你的输入 |
| 闪烁绿圆 | 代理正在生成回复（系统开启减少动态效果时不闪烁） |
| 浅蓝空心圆 | 定时等待（休眠等待，如 Codex `clock.sleep`，未在生成也未转入后台） |
| 橙色实心圆 | 等待你的输入、权限确认或问答回复 |
| 红色实心圆 | 连接或会话发生异常 |
| 蓝色实心圆 | 有未读回复，或被你手动标记为未读 |
| 闪烁绿色空心圆 | 回复已完成，但仍有后台任务在运行 |
| 闪烁蓝色空心圆 | 回复已完成且仍有后台任务，同时带有未读标记 |

以上状态仅针对由 Lectern 管理的运行中会话。在侧栏右键任意对话可手动标记已读或未读。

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

演示模式使用独立的临时目录和私有 `tmux` 服务器，不会触碰你的真实会话。

## 参与贡献

欢迎提交 Issue、功能建议和 Pull Request！开始前请先阅读 [CONTRIBUTING.md](CONTRIBUTING.md)（英文），了解开发配置、测试套件与 PR 规范。内部架构见 [docs/architecture.md](docs/architecture.md)，反馈问题时可参考 [docs/diagnostics.md](docs/diagnostics.md) 导出诊断日志。

## 致谢

早期的 `tmux` 控制、JSONL 历史解析与会话绑定思路受 [edemko/claude-chat](https://github.com/edemko/claude-chat) 启发；Lectern 为完全独立编写的代码库。

Lectern 是独立开源项目，与 Anthropic、Google 或 OpenAI 没有任何隶属或背书关系。Claude 与 Claude Code 是 Anthropic 的商标；Antigravity 与 Gemini 是 Google 的商标；Codex 是 OpenAI 的商标。

## 许可证

[MIT](LICENSE)
