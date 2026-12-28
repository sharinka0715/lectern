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

Lectern drives the authentic terminal coding agents (**Claude Code**, **Antigravity CLI**, and **Codex CLI**) inside `tmux`, on your computer or on any SSH machine, and brings every conversation into one Chrome-style multi-window desktop workspace. Sessions keep running in `tmux` after you quit Lectern, so you can close the app and pick them back up whenever you return.

Nothing extra is installed on remote machines. Each CLI keeps its own sign-in, model requests, permissions, configuration, and conversation history; Lectern talks to it through your local shell or the system's OpenSSH client.

## Supported Agents

Install **any one or all three** on each machine you work with:

| Agent | Command | Tested Version | Highlights in Lectern |
| --- | --- | --- | --- |
| **Claude Code** | `claude` | `2.1.352+` | Auto mode by default, per-conversation JSON settings, model & effort switching, `/goal`, `/btw`, `/compact`, `/fork`, rewind, prompt-cache & 5h/weekly quota tracking |
| **Antigravity CLI** | `agy` | `1.6.4` | Live streaming, approvals & interactive questions, model & effort switching, `/goal`, `/btw`, `/compact`, `/fork`, rewind, local & SSH account switching, Gemini/3P quota tracking |
| **Codex CLI** | `codex` | `0.180.0` | Live streaming, stop/queue/steer, blocking & async questions, model & reasoning effort, `/goal`, `/side`, custom auto-compact limit (`-c`), `Sleeping` timed-wait status, local & SSH account switching, 5h/weekly quota tracking |

## Features

### Unified Multi-Agent & Multi-Window Workspace
- **All three harnesses in one place.** Use the 4-state sidebar switcher (**All / Claude / Antigravity / Codex**) to focus on a single CLI or view every agent's projects together.
- **Chrome-style tabs & independent windows.** Open conversations appear as tabs across the top — single-click opens a preview tab (italic), double-click or interacting pins it. Reorder tabs with cursor-glued motion, drag a tab out to tear it off into an independent window without reloading, and drag tabs across windows to merge them magnetically.
- **Per-conversation Files, Previews & Activity.** The file explorer, open file previews, and activity panel belong to each conversation and stay cached in the background, so switching tabs never reloads them.
- **Cross-project & active-first sorting.** Browse by machine and project folder, or merge all local and SSH conversations into one recency-sorted list with active replies, pending approvals, and background tasks pinned to the top.
- **One-click raw terminal.** Every conversation runs inside a real `tmux` session — inspect the raw TUI or take over input directly whenever you want.

### Rich Reading, Previews & File Transfers
- **Full technical Markdown.** Syntax-highlighted code, edit diffs, GFM tables, comprehensive LaTeX math across all three CLIs (`$...$`, `$$...$$`, `\(...\)`, `\[...\]`, `\begin{align}`, tables with pipes inside formulas), interactive zoomable Mermaid flowcharts, and a unified image lightbox.
- **Built-in file previews (local & SSH).** Mentioned file paths turn into live links automatically, and the side panel includes a full project file tree plus **Open in VS Code** (local and Remote-SSH). Preview code, Markdown, **live HTML** (relative assets & external CDN with source toggle), **zero-dependency read-only Office & CSV/TSV** (`.docx`, multi-sheet `.xlsx`, `.pptx` slides + speaker notes, `.csv`/`.tsv`), images, PDFs, audio, and video.
- **One-click Download & Open with live progress.** Click download on any previewed file, tree item, or image to download directly into `~/Downloads/Lectern` and open it automatically, with a floating progress tray showing transfer speed, cancel, and folder reveal (plus **Save As…** when you want a custom location).

### Controls, Background Work & Smart Notifications
- **Comfortable composer.** Type `@` to reference project files and `/` for commands and skills. Paste, drag, or pick files and screenshots (auto-uploaded over SSH), queue or steer replies in progress, launch or resume with full access when allowed, and configure per-CLI auto-compact token thresholds.
- **Approvals, questions & `/goal` tracking.** Approve tool calls, trust directories, and answer blocking or asynchronous questions right in the chat. Track `/goal` progress and Codex `Sleeping` timed waits without losing substantive replies during multi-step background wakeups.
- **Background tasks panel.** Monitor repository changes, subagents (each with its own conversation view), background shells, monitors, and scheduled tasks in side-panel tabs.
- **Per-CLI completion chimes.** Optional distinct chimes for Claude Code, Antigravity, and Codex (off by default, previewable in Settings). Chimes work even when windows are minimized or in the background, stay aligned with unread blue dots, and stay silent during rewinds, `/compact`, autonomous `/goal` loops, or running background tasks.

### SSH, Accounts, Quotas & Privacy
- **First-class OpenSSH support.** Reuses `~/.ssh/config`, keys, SSH agent, and jump hosts, with one-click config import, in-app password / 2FA / host-key prompts, configurable idle connection reuse, and manual disconnect.
- **Subscription quota bar & multi-account switcher.** The bottom-left bar tracks remaining 5-hour and weekly quotas for Claude Code, Antigravity, and Codex (or weekly-only where applicable). Click to open the multi-machine, multi-account picker with explicit **last-updated** timestamps, switch Antigravity/Codex accounts locally or over SSH, and view historical **Usage Statistics**.
- **Host check, themes & languages.** Automatically checks `tmux` and all three CLIs per machine with platform-specific install hints. Includes light/dark **Classic**, **Paper**, and custom live themes, English and Simplified Chinese, and configurable time zones.
- **Private & verified updates.** Zero telemetry. Aside from optional GitHub release checks (verified against `SHA256SUMS`, never installed silently), Lectern only talks to your own machines and blocks remote images in Markdown.

## Screenshots

**Built-in file & Office preview**: open project files directly beside the conversation — including multi-sheet Excel workbooks, Word documents, PowerPoint decks, live HTML, Markdown, code, and media — locally or over SSH.

![Built-in multi-sheet Excel preview beside a conversation](docs/images/preview-en.png)

**Subscription quota bar & account picker**: check remaining 5-hour and weekly quotas for Claude Code, Antigravity, and Codex at a glance, or expand to pin accounts across machines with last-updated timestamps.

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

Installers are not yet signed with a developer certificate, so your OS may ask on first launch:

- **macOS:** open the DMG and drag Lectern into **Applications**. If macOS says it cannot verify the app, open **System Settings → Privacy & Security** and click **Open Anyway**, or run `xattr -dr com.apple.quarantine /Applications/Lectern.app` once.
- **Linux:** make the AppImage executable (`chmod +x lectern-*.AppImage`) and run it, or install the DEB with `sudo apt install ./lectern-<version>-linux-amd64.deb`.

To verify a download, place it alongside `SHA256SUMS` from the release and run:

```bash
shasum -a 256 -c SHA256SUMS --ignore-missing   # macOS
sha256sum -c SHA256SUMS --ignore-missing       # Linux
```

Lectern checks GitHub for updates on startup and periodically afterward (toggle in **Settings → Updates**). It always asks before downloading and never installs automatically.

## Getting Started

1. On each machine where you plan to run agents, install `tmux` and whichever agent CLI(s) you use (`claude`, `agy`, `codex`), and run each once in a terminal to sign in.
2. Launch Lectern. The welcome screen lets you **Scan local folders**, **Add a local folder**, or **Add an SSH connection**.
3. For an SSH machine, click **+ SSH** and enter a host alias from `~/.ssh/config` or `user@hostname`, or use **Import from ~/.ssh/config**. If a host needs a password, 2FA code, or host-key confirmation, click **Sign in** next to it.
4. Click the folder icon next to any machine to add a project folder and pick its CLI (or browse all CLIs together in **All** mode).
5. Start a chat with **New conversation** (`⌘N` / `Ctrl+N`), or open any past conversation and click **Resume**.

Example `~/.ssh/config` entry:

```sshconfig
Host devbox
  HostName devbox.example.com
  User dev
  IdentityFile ~/.ssh/id_ed25519
```

- **SSH connection reuse:** Lectern keeps its own SSH connections alive for 1 hour by default after the last session ends, including across app restarts. Change the duration or choose **Disconnect on quit** in **Settings → SSH connections**, or manually disconnect a host from its context menu (remote `tmux` sessions keep running).
- **Persistent sessions:** Conversations continue running in `tmux` after you quit Lectern. Closing a tab or window only closes the view; **Close conversation** ends the underlying agent process.
- **`tmux` naming:** Lectern manages sessions whose names start with `lectern-` (for example `lectern-`, `lectern-agy-`, `lectern-codex-`) and leaves your other `tmux` sessions untouched.

### Sidebar Status Indicators

| Indicator | Meaning |
| --- | --- |
| None | Saved history only, not currently running |
| Solid green | Agent is running and ready for input |
| Blinking green | Agent is replying (steady when reduced motion is enabled) |
| Hollow cool ring | Timed wait (`Sleeping`, e.g. Codex `clock.sleep` — neither generating nor in the background) |
| Orange | Waiting for your input, approval, or answer |
| Red | Connection or session problem |
| Blue | Unread reply or manually marked unread |
| Pulsing green ring | Reply finished, with background tasks still running |
| Pulsing blue ring | Reply finished with background tasks still running, plus an unread mark |

These indicators apply to sessions managed by Lectern. Right-click any conversation in the sidebar to mark it as read or unread.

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

Demo mode uses an isolated temporary folder and private `tmux` server and never touches your real conversations.

## Contributing

Bug reports, feature ideas, and pull requests are welcome! Please read [CONTRIBUTING.md](CONTRIBUTING.md) first for development setup, test suites, and PR guidelines. Internal design notes live in [docs/architecture.md](docs/architecture.md), and [docs/diagnostics.md](docs/diagnostics.md) explains how to capture diagnostic logs for bug reports (both in Chinese).

## Acknowledgements

The original `tmux` control, JSONL transcript, and session-binding approach was inspired by [edemko/claude-chat](https://github.com/edemko/claude-chat). Lectern is an independent codebase written from scratch.

Lectern is an independent open-source project and is not affiliated with or endorsed by Anthropic, Google, or OpenAI. Claude and Claude Code are trademarks of Anthropic; Antigravity and Gemini are trademarks of Google; Codex is a trademark of OpenAI.

## License

[MIT](LICENSE)
