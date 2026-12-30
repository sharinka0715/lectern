<p align="center">
  <img src="build/icons/256x256.png" width="128" height="128" alt="Lectern icon">
</p>

<h1 align="center">Lectern</h1>

<p align="center">
  A unified desktop workspace for terminal coding agents — <b>Claude Code</b>, <b>Antigravity CLI</b>, and <b>Codex CLI</b> — running locally or over SSH.
</p>

<p align="center">
  <a href="https://github.com/sharinka0715/lectern/releases/latest"><img src="https://img.shields.io/github/v/release/sharinka0715/lectern?label=release" alt="Latest release"></a>
  <a href="https://github.com/sharinka0715/lectern/actions/workflows/release.yml"><img src="https://img.shields.io/github/actions/workflow/status/sharinka0715/lectern/release.yml?label=release%20workflow" alt="Release workflow"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/sharinka0715/lectern" alt="MIT License"></a>
  <img src="https://img.shields.io/badge/platform-macOS%20%7C%20Linux-lightgrey" alt="macOS and Linux">
</p>

<p align="center">
  <b>English</b> · <a href="README.zh-CN.md">简体中文</a>
</p>

![Lectern unified multi-agent workspace](docs/images/chat-en.png)

Lectern manages the original coding CLIs in `tmux` through a local shell or the system OpenSSH client. Work can continue on the target after you close a tab. Reopen the conversation to check progress, answer questions, or take over its terminal.

Each CLI handles sign-in, model requests, permissions, and original transcripts. Remote machines need no Lectern installation or additional listening port.

## Supported Agents

Install the CLIs you need on each machine that runs sessions. Lectern warns if Claude Code is older than the version below or if Antigravity or Codex differs from the version listed. These notices allow you to proceed. If a CLI is missing, you can browse saved history but cannot start or resume its sessions.

| CLI | Command | Tested baseline | Selected capabilities |
| --- | --- | --- | --- |
| Claude Code | `claude` | `2.1.352` (oldest tested) | JSON settings, `/btw`, code restoration when offered, manual tmux pane binding |
| Antigravity CLI | `agy` | `1.6.4` | JSON settings, `/btw`, scheduled tasks, quota by model group |
| Codex CLI | `codex` | `0.180.0` | TOML profiles, `/side`, `/review`, non-blocking questions, Persistent turns and timed sleep |

All three support starting, resuming, renaming, rewinding, forking, compacting, and selecting a model and reasoning effort. Options depend on the CLI and account. Set launch mode and auto-compaction defaults by CLI, and default configuration files by machine and CLI.

## Features

### Multi-window workspace

- **Browse by project or time.** Choose All, Claude, Antigravity, or Codex at the top of the sidebar. Use **Resumed only** to hide saved history or **In progress first** to prioritize active chats across machines.
- **Manage tabs.** With preview tabs enabled, click a conversation to preview it. Double-click or send a message to keep it open. Drag a conversation tab out to open a window, or drop it onto another window’s tab strip to merge. Press `Esc` to cancel a drag.
- **Each conversation** has its own files, previews, and activity tabs. Open Terminal to see the raw screen. Take over explicitly to type directly into the CLI.

### Reading, previews, and transfers

- **Messages** support highlighted code, diffs, tables, LaTeX math, and images. Zoom in on Mermaid diagrams written with `flowchart` or `graph`. Use `Ctrl/⌘+F` to search loaded messages and the rail on the left to jump to earlier turns.
- **File links and the project tree** open code, Markdown, HTML, images, PDFs, audio, and video. Open local files in VS Code when installed. Remote projects need Remote - SSH.
- **Document previews** are read-only for DOCX, XLSX, PPTX, CSV, and TSV. Complex layouts may be simplified. ODT, ODS, and ODP previews show extracted text only. Large files may be truncated. Download the original to see the full contents.
- **Download & open** saves files under `Lectern` in the system Downloads folder. Some scripts and installers are revealed in the file manager. Use **Save as…** to choose a location. The bottom-right tray shows progress, speed, and a cancel button.

### Sending messages and following progress

- **Compose** with `@` for files and `/` for commands and skills. Drop or paste attachments to upload them for an SSH session. During a reply, `Enter` normally queues and `Ctrl/⌘+Enter` steers. Compaction only allows queuing. A running Codex Persistent turn takes input immediately.
- **Approvals and questions** are yours to answer. Track `/goal` across the three CLIs, answer non-blocking Codex questions inside a reply, and see **Sleeping** during a timed wait.
- **Activity** shows subagents, background terminals, and monitors or schedules supported by the CLI. The file tree shows Git changes.
- **Completion sounds** are off by default. Enable distinct sounds for the three CLIs, including in the background. Ongoing background work, rewinds, resumes, and autonomous continuations suppress the chime.
- **Personalize the workspace.** Choose a theme, font size, and time zone. The optional desktop pet can display bubbles for approvals, completed replies, and errors. Hide conversation titles in bubbles when sharing your screen.

### Connections, accounts, and privacy

- **OpenSSH** uses your local configuration, keys, SSH agent, and jump hosts. You can enter passwords and verification codes or confirm host fingerprints in Lectern.
- **Subscription quotas** show available readings and their timestamps. Picking an account or Antigravity group only changes what the bar displays. The separate **Usage** tab aggregates recorded requests, tokens, and estimated costs.
- **Switch accounts** from **Settings → Accounts** or a draft for Codex and Antigravity. Sign in separately on each machine. Credentials stay there. Antigravity switching is unavailable on remote Macs and affects the desktop app on a local Mac. Codex has restrictions with system keyrings.
- **Local diagnostics** capture conversation fragments, terminal screens, and input by default. Logs can contain sensitive material. Turn off content capture in Diagnostic logs to stop future captures. Existing logs rotate locally. Lectern does not upload them automatically. [Diagnostics and replay](docs/diagnostics.md)
- **Network access** includes SSH, optional GitHub update checks, and requests made by the CLIs. Markdown does not load remote images automatically. HTML file previews can run scripts, load relative assets, and access external HTTP(S) resources. Only preview pages you trust.

## Screenshots

**File previews** keep local and SSH files beside the conversation, including multi-sheet workbooks, Word documents, slides, HTML, Markdown, and media.

![Built-in multi-sheet Excel preview beside a conversation](docs/images/preview-en.png)

**Subscription quotas** show which machine reported a reading and when. Selecting an account changes the reading pinned in the sidebar.

![Bottom-left 3-CLI subscription quota bar and multi-account popover](docs/images/quota-en.png)

## Requirements

- **Lectern** runs on **macOS** (Apple silicon or Intel) and **Linux** (x64).
- **Each machine that runs sessions** (this computer or an SSH host) needs macOS or Linux with a POSIX shell, [tmux](https://github.com/tmux/tmux/wiki/Installing), and **at least one** supported agent CLI:
  - **Claude Code:** [setup guide](https://code.claude.com/docs/en/setup) (`2.1.352` or later recommended).
  - **Antigravity CLI:** `curl -fsSL https://antigravity.google/cli/install.sh | bash` (tested with `1.6.4`).
  - **Codex CLI:** `npm i -g @openai/codex` (tested with `0.180.0`).
  - Run each CLI once in a regular terminal on that machine to complete sign-in and first-run setup (or configure your provider/API key in its config file).
- **SSH** uses your system's OpenSSH client and existing configuration. Nothing extra is installed on the remote host.

## Install

Download the installer for your platform from the [latest release](https://github.com/sharinka0715/lectern/releases/latest):

| Platform | File |
| --- | --- |
| macOS (Apple silicon) | `lectern-<version>-mac-arm64.dmg` |
| macOS (Intel) | `lectern-<version>-mac-x64.dmg` |
| Linux | `lectern-<version>-linux-x86_64.AppImage` or `lectern-<version>-linux-amd64.deb` |

Get `SHA256SUMS` from the same release. In the download folder, substitute the actual filename below and run the command for your system. Compare the resulting digest with the entry for that file.

```bash
shasum -a 256 lectern-0.6.1-mac-arm64.dmg        # macOS example
sha256sum lectern-0.6.1-linux-x86_64.AppImage    # Linux example
```

- **macOS** also has ZIP archives for both architectures. Open the DMG and drag Lectern into Applications. Builds without Developer ID signing and notarization can trigger a system prompt. Check the source before proceeding.
- **Linux** users can install the DEB or make the AppImage executable and run it.

Packaged builds check GitHub for updates about 20 seconds after startup and every four hours by default. You can disable this in Settings. Lectern downloads on request, checks the installer against that release’s `SHA256SUMS`, and leaves installation to you.

## Getting Started

1. Initialize the CLI in a terminal on the target. If Lectern cannot find it, set its absolute executable path for that machine in **Settings → CLI locations**.
2. Choose separate or merged lists when prompted on first use. Switch between **All** and individual CLIs at the top of the sidebar.
3. Add a local folder on the welcome screen, or choose **More actions → Add SSH machine** in the sidebar. Enter a host alias or `user@hostname`, or import from `~/.ssh/config`. Use **Sign in** next to the machine when prompted.
4. Use the folder plus beside a machine to add a project. Manually added folders initially list running sessions. Select **Scan all conversations** to include history, or **Discover conversations** to find folders with saved chats.
5. Click a folder to expand or collapse it. Double-click it or click its **+** to start a draft. The CLI starts on the first send. Open a saved chat and select **Resume** to continue.

Example `~/.ssh/config` entry:

```sshconfig
Host devbox
  HostName devbox.example.com
  User dev
  IdentityFile ~/.ssh/id_ed25519
```

- **SSH reuse.** Lectern prefers a usable existing SSH connection. Its own connections normally persist for an hour of inactivity. Disconnecting pauses automatic reconnection for this app run and leaves remote tmux sessions and your own SSH connections intact.
- **Shortcuts.** Use `Ctrl/⌘+N` to start a chat, `Ctrl/⌘+K` to focus the sidebar filter, and `Ctrl/⌘+P` to find conversations and folders. Type `>` or press `Ctrl/⌘+Shift+P` to list actions only. See **User guide** at the bottom left for more.
- **Tabs and windows.** Press `Ctrl+Tab` to switch conversations and `Ctrl/⌘+W` to close the focused tab. Use `Ctrl/⌘+Shift+N` to open a window and `Ctrl/⌘+Shift+W` to close it. Closing the last window normally hides Lectern in the tray. While hidden, Lectern checks for replies less often and still delivers enabled notifications. Restoring a window refreshes its conversation. When quitting, keep all sessions running, close only idle sessions, or close them all.
- **Session ownership.** Lectern discovers tmux sessions prefixed with `lectern-` and checks pane and process identity. You can also bind a Claude Code pane explicitly from the command center. Use **Close conversation** to end the agent process. Saved history remains available to resume.

### Sidebar Status Indicators

| Indicator | Meaning |
| --- | --- |
| None | Saved history only, not currently running |
| Solid green | Agent is running and ready for input |
| Blinking green | Agent is replying (steady when reduced motion is enabled) |
| Pale blue ring | Codex is sleeping. The turn is still active and you can wake it with a message or stop it |
| Orange | Waiting for your input, approval, or answer |
| Red | Connection or session problem |
| Blue | Unread reply or manually marked unread |
| Pulsing green ring | Reply finished, with background tasks still running |
| Pulsing blue ring | Reply finished with background tasks still running, plus an unread mark |

An unread reply can also appear on a background ring. Waiting and active replies take precedence over the unread dot. Hover for details or right-click a conversation to mark it read or unread.

## Build from Source

Requires **Node.js 22.12+** and npm. Demo mode and tests also require `tmux` (macOS or Linux).

```bash
git clone https://github.com/sharinka0715/lectern.git
cd lectern
npm ci
npm run dev     # development window with live reload
npm run demo    # offline demo using real tmux + simulated agent, no API calls
npm run build   # type-check and production build; run with `npm start`
npm run dist    # package an installer for this platform into test-results/package/
```

The demo uses a temporary workspace, private tmux, and a simulated Claude. It makes no model requests. To isolate UI preferences as well, run `LECTERN_USER_DATA="$(mktemp -d)" npm run demo`.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for setup, tests, and privacy checks. The [architecture](docs/architecture.md), [Antigravity](docs/agy.md), [Codex](docs/codex.md), [diagnostics](docs/diagnostics.md), and [performance measurements](docs/performance.md) notes are in Chinese. Review and redact diagnostic material before sharing it.

## Acknowledgements

The original `tmux` control, JSONL transcript, and session-binding approach was inspired by [edemko/claude-chat](https://github.com/edemko/claude-chat). Lectern is an independent codebase written from scratch.

Lectern is an independent open-source project and is not affiliated with or endorsed by Anthropic, Google, or OpenAI. Claude and Claude Code are trademarks of Anthropic; Antigravity and Gemini are trademarks of Google; Codex is a trademark of OpenAI.

## License

[MIT](LICENSE)
