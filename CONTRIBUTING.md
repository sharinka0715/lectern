# Contributing to Lectern

Thanks for helping. Bug reports, ideas and pull requests are all welcome. This page explains how to set up a development environment, how to test a change and what a pull request needs.

## Principles

Lectern drives Claude Code, Antigravity CLI and Codex CLI in tmux through a local shell or system OpenSSH. Read the [architecture](docs/architecture.md), [Antigravity](docs/agy.md) and [Codex](docs/codex.md) notes (Chinese) before changing session behavior.

- Leave model requests, permission policy and original history with the target CLI. Do not introduce hidden prompts, API proxies, telemetry, or remote services and listeners.
- Guard input against the current pane, process, conversation and screen. Only retry a proven non-send after rechecking the same preconditions. The user decides trust, approvals and answers.
- Keep login secrets on the target. Only the dedicated, user-initiated account flows may move Codex or Antigravity sign-ins there. Never copy credentials into tests, diagnostics, IPC results or app preferences.
- Treat terminal output, files and HTML as untrusted. Preserve preload allowlists, sender validation and preview isolation. HTML previews can run scripts and load remote resources. Markdown must not fetch external images automatically.

## Development setup

- Node.js 22.12 or later and npm. CI uses Node.js 24.
- macOS or Linux with tmux for the demo and integration tests. On headless Linux the suite uses `xvfb-run`. Linux image thumbnails can use Python 3 with Pillow. Some SSH tests need a local OpenSSH server.
- The demo uses a simulated Claude. CLI integration cases use installed `claude`, `agy` or `codex` binaries with isolated profiles and loopback test services. Read the unit test skip counts and the per-step logs to see what ran.

```bash
npm ci
npm run dev     # development window with source watching
npm run demo    # private tmux with scripts/mock-claude.mjs
```

## Common commands

| Task | Command |
| --- | --- |
| Type check source, tests, TypeScript scripts and fixtures, including unused local declarations and imports | `npm run typecheck` |
| Unit and integration tests | `npm test` |
| One test file | `npx tsx --test tests/transcript-store.test.ts` |
| One test case | `npx tsx --test --test-name-pattern='rewind' tests/transcript-store.test.ts` |
| Production build | `npm run build`, then `npm start` |
| One desktop end-to-end test | `npm run test:all -- --only build,multi-window-chrome-e2e` (substitute another listed step as needed) |
| Offline test suite for the current platform | `npm run test:all` (use `-- --list` to see steps) |
| Installed Claude Code without a registry query | `npm run test:cc-matrix -- --build --installed` (use a display or Xvfb) |
| SSH conversations with fake model services | `npm run test:ssh:harness` (loopback OpenSSH, tmux and the three installed CLIs, or select one with `-- --agent codex`) |
| Disconnect during pending replies and resume | `npm run test:ssh:harness -- --reconnect-every 2 --jitter --profile` (private SSH master, disconnect on turns 1 and 3 as in `test:all`). Use `--reconnect` for the first turn alone. |
| Sustained shared SSH test | `npm run test:ssh:harness -- --turns 600 --interval-ms 2100 --lag-ms 100 --idle-seconds 90 --persistent --jitter` (loopback only) |
| Five Claude Code permission modes | `npm run test:all -- --only build,native-mode-matrix` (installed CLI with a local fake service) |
| Branch UI with a generated transcript | `npm run test:all -- --only build,native-branch-ui` |
| Long-conversation benchmark | `npm run bench:conversation` (no external CLI, Electron or SSH), add `-- --retention` for snapshot cache memory, `-- --turn-index` for all three local index parsers or `-- --btw` for side question transfers |
| Direct AGY terminal control | `npm run bench:agy-pane` (Linux in a loopback-only network namespace with tmux and agy). Pass `-- --status` to enable the status line. |
| Tab, panel and read position persistence | `npm run bench:preferences` (10 and 200 tabs, up to 40 folders of 2,500 sessions each, in-memory storage) |
| Folder updates with 20,000 chats | `npm run bundle` then `npm run bench:sidebar` (display or Xvfb, simulated discovery) |
| Renderer, scrolling and background CPU | `npm run bundle` then `npm run bench:renderer` (display or Xvfb, see [performance measurements](docs/performance.md)) |
| Idle and streaming SSH traffic while hidden | `npm run bundle` then `node scripts/probe-tabs-load.mjs --hidden --window 25` (display or Xvfb, loopback SSH) |
| Repeated hide, show and tab switches | Add `--cycles 24` to the hidden SSH probe. This keeps a 2,800-turn transcript open and checks the saved reply and memory after each round. |
| Shared SSH folder in four windows | `npm run bundle` then `node scripts/probe-tabs-load.mjs --windows 4 --window 24` (display or Xvfb, loopback SSH) |
| One Claude Code matrix version | `npm run test:cc-matrix -- --build --versions latest` (resolves releases via npm and can use Xvfb) |
| Installer for this platform | `npm run dist` (written to `test-results/package/`) |
| Large sidebar, idle updates and streamed receipts | `npm run bundle` then `npm run bench:renderer -- --turns 200 --seconds 2 --sidebar 2500` |
| User guide and release notes | `npm run test:all -- --only build,release-notes-ui-e2e,i18n-ui-e2e` |

## Testing

Start with a failing regression case. Run the affected unit and desktop tests and `npm run typecheck`. For a UI change, exercise the Chinese and English interfaces. For shared session code, check the equivalent paths for all three CLIs.

| What changed | What to check |
| --- | --- |
| Parser, history or status | Sanitized fixtures in `tests/fixtures/`. Compare an initial tail followed by older pages, live chunks, and a full read. Include a rewind or fork when relevant. Test a split UTF-8 character past 4 GiB, missing line breaks and recovery after an oversized record. |
| Sending, controls or dialogs | A backend test against the actual CLI with a fake service, plus a desktop case. Repeat with per-command latency (e.g. 250 ms). Test stale screens, disconnection and uncertain submission. |
| Tabs, previews or focus | `chat-tabs-e2e`, `multi-window-chrome-e2e`, `side-panel-e2e` and relevant file tests. Cover a tab transfer with its reading position and side panel. |
| Renderer performance | `stable-messages`, `snapshot-wire`, `text-fade` and `reply-activities` unit tests, then `content-fade-e2e` and `scroll-anchor-e2e`. For background work, include `display-clock`, `session-poll`, `session-views` and `tray-ui-e2e`. |
| User guide, locale or release copy | `i18n`, `agy-wording`, `codex-wording` and `release-notes` unit tests, then both UI steps in the table above. |

`npm test` runs `tests/*.test.ts` with `tsx` and `node:test`. The [suite runner](scripts/test-all.mjs) also enables installed-CLI branch cases, type-checks, bundles and runs the [offline catalog](scripts/test-catalog.mjs). Its `build` step is **bundle only**. Explicitly include `typecheck` with `--only` if needed. `--e2e-only` reuses the existing `dist/`. A new run replaces the logs and summary under `test-results/test-all/`.

Use `--list` to inspect the plan without a display, `--shard i/n` to partition steps and unit files, and `--jobs n` for parallel steps. [Scheduling rules](scripts/test-all-plan.mjs) reserve the clipboard and run timing-sensitive steps alone. Each attempt gets a private home and tmux directory. E2E retries are opt-in locally. Review every attempt in `summary.json`, including flaky passes. A failed build marks dependent checks as blocked. If an entire selected E2E prints `SKIP <step>: <reason>`, the suite reports the step as blocked, skips retries and exits with failure. Individual unit skips remain visible in the counts.

For a unit step, compare the planned `files` in `summary.json` with the per-file results in `unit-files.json`. The runner rejects missing, duplicate, unexpected or empty files and inconsistent counts, even if the child exits successfully. An individual file can have platform skips. If every unit test in the selection is skipped or marked TODO, the step fails. Both reports include `omitted` entries with test names and any reasons supplied. The Actions job summary shows the first 25. On Node versions with file summaries, `ms` records execution time in each test process.

For performance changes, check the [measurement protocol and limitations](docs/performance.md). Prefer deterministic assertions on transcript continuity, IPC payloads, retained buffers and command counts over absolute time limits on shared runners. Exercise hot and cold reads, relaunch, multi-window selection, an inactive tab and cancellation during a read.

Use the Playwright wrapper in [scripts/fixtures/electron.mjs](scripts/fixtures/electron.mjs). Keep test profiles, HOME, SSH controls and tmux sockets isolated. Release the application and test servers in `finally` before removing their directories. Use the private socket explicitly for cleanup. The fixtures in `scripts/cc-matrix/`, `scripts/agy-matrix/` and `scripts/codex-matrix/` use loopback fakes. The Claude version resolver and installer can contact npm. The offline branch UI test uses a generated history. Treat other `test:native*` commands as potentially using real sign-ins, hosts and quota. Keep live probes out of the offline suite.

## Making a change

- **Use one branch per change.** Cover logic with a unit test and user-visible behavior with an end-to-end test. A bug fix should come with a test that fails without it.
- **Localize interface strings.** Use `['中文', 'English']` pairs in `src/shared/locales/` and `t('namespace.key')`. Keep placeholders consistent and use the CLI’s original text in screen parsers. The in-app guide is [help.ts](src/shared/locales/help.ts). Keep its row counts in sync with [HelpDialog.tsx](src/renderer/HelpDialog.tsx).
- **Document user-visible changes** in the single pending entry above the current version in [release-notes.ts](src/shared/release-notes.ts). Use a higher version number for this entry and confirm it at release time. Classify each item under `features`, `changes` or `fixes` and write one short sentence per language. Keep the [English](README.md) and [Chinese](README.zh-CN.md) instructions in sync.
- **Keep the version as it is.** Maintainers bump the version and publish releases.
- Follow the style of the surrounding code and run `npm run typecheck`. The repository has no separate lint step.

## Privacy

The repository is public. Code, tests, fixtures, documentation and screenshots must not contain real names, companies, host names, IP addresses, e-mail addresses, personal paths or real conversation content. Use placeholders such as `example.com`, `192.0.2.x`, `dev` and `/home/dev`, and record test samples from throwaway sessions.

Before you commit, run:

```bash
node scripts/check-private-info.mjs
```

It checks tracked and new files (including embedded readable strings and PNG metadata, without OCR) for common patterns. Terms specific to you, such as your name or machine names, can go in a git-ignored `.private-info-denylist` file (one regular expression per line). The checker reads this file locally. Keep it out of commits.

## Screenshots

The two READMEs use six images under `docs/images/`. Keep `chat`, `preview` and `quota` in both `-en.png` and `-zh-CN.png` versions. Use an isolated demo profile with fictional conversations, paths, account identities and quota readings. Capture the current window and inspect each image visually for legibility and private details.

The [staging script](scripts/readme-screenshots.mjs) follows the current single-pane and sidebar UI. After bundling, run `node scripts/readme-screenshots.mjs --locale en` or use `zh-CN`. Inspect chat, preview, tasks and sidebar sorting under `test-results/readme-screenshots/` or a temporary `--out` folder. Capture quota separately. Only replace the intended published images after review.

## Commits and pull requests

- Keep each pull request to one topic and rebase it on the current `main`.
- Write commit messages that say what changed and why, in English, with a short first line.
- In the pull request, describe the change, list the tests you ran (pushes and pull requests do not start CI by themselves), and add before/after screenshots for interface changes.
- Make sure `npm run typecheck`, the related tests and `node scripts/check-private-info.mjs` pass.
- Do not change the version number, the release workflow or signing settings in a feature pull request.

## Reporting bugs

Include the version shown at the bottom of the sidebar, the desktop and target operating systems, the CLI and its version, local or SSH access, and a minimal reproduction. For multi-window issues, mention which window was focused and whether a tab was moved.

[Diagnostic logs](docs/diagnostics.md) can contain typed text, terminal screens, file paths and conversation content by default. Mark the incident, preserve a local copy and replay it offline. Share only the minimal redacted evidence. Never attach a raw log directory to a public issue.

## Project layout

| Path | Contents |
| --- | --- |
| `src/backend` | Local and SSH transport, tmux, Claude Code backend, common CLI contracts, files, account operations and usage scans |
| `src/agy`, `src/codex` | CLI-specific discovery, history conversion, screen adapters and controls |
| `src/core` | JSONL decoding, terminal screen parsing, turning records into chat messages |
| `src/main` | Electron windows and tab transfers, preload, IPC, session readers, settings, accounts, usage, previews, downloads and updates |
| `src/renderer` | React interface: sidebar, chat, input box, file preview, terminal |
| `src/shared` | Types and helpers used on both sides, translations (`locales/`), release notes |
| `src/diagnostics` | Structured diagnostics log, raw capture and redaction |
| `scripts/` | Build, packaging, offline demo, desktop tests, diagnostics replay and isolated CLI test services |
| `tests/` | Unit and integration tests and their recorded fixtures |
| `build/` | App icons and their source artwork |
| `docs/` | Architecture, CLI-specific notes, diagnostic workflows and README images |

## Releases

[CI](.github/workflows/ci.yml) runs manually or via the [release workflow](.github/workflows/release.yml). Ordinary pushes and pull requests do not start it. Linux runs three shards and macOS four. Type checking and the privacy guard run on Linux. An audit reports warnings. CI uses a pinned Claude Code and reports differences between the installed Antigravity and Codex versions and [host-tools.ts](src/shared/host-tools.ts). The separate [Claude compatibility matrix](.github/workflows/claude-code-compat.yml) resolves the npm `stable`, `latest` and `next` tags once and passes the deduplicated catalog to each worker via `CC_MATRIX_CATALOG`. The installed-only mode accepts neither a catalog nor a release list.

The [matrix planner](scripts/cc-matrix/plan.mjs) runs before dependencies are installed. Keep static imports of the scenario catalog free of Playwright and other installed packages. A full release uses two shards. A subset that fits entirely in either shard uses one job. The merger checks version, shard, scenario and feature IDs against the plan. Give every new feature a title in `FEATURES`, assign it to one scenario, and call `check` explicitly. A check can return `{ skip: reason }` when the release lacks the feature. A scenario error fails the release even if every earlier assertion passed.

Preview the GitHub release body with `npx tsx scripts/release-notes-md.ts`. The [generator](scripts/release-notes-md.ts) defaults to `package.json`. Pass a version or tag as the last argument to inspect another entry, including the pending one. Check both languages, the installer filenames and the checksum instructions.

Maintainers align the package and lockfile versions, finalize the matching bilingual note and push a matching `v*` tag. By default verification, CI and the matrix precede packaging. A manual run for an existing tag offers a test-skip option.

[Packaging](scripts/ci-package.sh) produces macOS DMG and ZIP files (arm64, x64) and Linux AppImage and DEB files (x64). The workflow launches the [unpacked app](scripts/smoke-package.mjs) and tests the [SSH askpass relay](scripts/smoke-askpass-helper.mjs) on the build hosts. It [writes and verifies SHA256SUMS](scripts/release-checksums.mjs) for the assets before publishing. Versions with a hyphen are marked as prereleases.

## License

By contributing, you agree that your contributions are licensed under the [MIT License](LICENSE).
