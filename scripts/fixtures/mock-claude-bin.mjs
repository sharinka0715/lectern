// Claude Code on a desktop test's machine as the offline fixture (scripts/mock-claude.mjs: a real TUI in the pane that
// writes real JSONL), for tests that run the app without its demo mode (which allows Claude Code folders only): a
// `claude` script on the test's PATH. It answers `--version` with the oldest release Lectern tests (no "older than
// tested" notice) and `auth`, and runs the fixture with the config directory Claude Code would use
// (CLAUDE_CONFIG_DIR, required: the fixture writes its projects and launches.jsonl there). The fixture runs as
// `node …/claude-code/cli.js` (a link beside `bin`): Lectern knows a pane's Claude Code by that command line, or by
// `claude …` (foregroundClaudePids). A prompt with `mock-hold` holds its reply after its first characters until
// releaseMockClaude.
import { readFileSync } from 'node:fs';
import { appendFile, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const fixture = fileURLToPath(new URL('../mock-claude.mjs', import.meta.url));
const tested = /OLDEST_TESTED_CLAUDE = '([\d.]+)'/.exec(readFileSync(new URL('../../src/shared/host-tools.ts', import.meta.url), 'utf8'))?.[1] ?? '2.1.337';
const quote = value => `'${value.replaceAll("'", `'"'"'`)}'`;

/** Writes `bin`/claude and links the fixture as `bin`/../lib/lectern-mock/claude-code/cli.js (directories made if
 * missing). */
export async function installMockClaude(bin) {
  const cli = path.join(path.dirname(bin), 'lib', 'lectern-mock', 'claude-code', 'cli.js');
  await mkdir(bin, { recursive: true });
  await mkdir(path.dirname(cli), { recursive: true });
  await rm(cli, { force: true });
  await symlink(fixture, cli);
  await writeFile(path.join(bin, 'claude'), `#!/bin/sh
case "$1" in (--version) echo "${tested} (Claude Code)"; exit 0;; (auth) exit 0;; esac
[ -n "$CLAUDE_CONFIG_DIR" ] || { echo 'mock claude: CLAUDE_CONFIG_DIR is not set' >&2; exit 1; }
exec ${quote(process.execPath)} ${quote(cli)} --fixture-config "$CLAUDE_CONFIG_DIR" "$@"
`, { mode: 0o755 });
}
/** Lets the reply held by `mock-hold` go on (the fixture takes the file away). */
export async function releaseMockClaude(config) {
  await appendFile(path.join(config, 'mock-release'), '');
}
/** The fixture's launches in `config`: their arguments and session ids, oldest first. */
export async function mockClaudeLaunches(config) {
  const text = await readFile(path.join(config, 'launches.jsonl'), 'utf8').catch(() => '');
  return text.split('\n').filter(Boolean).map(line => JSON.parse(line));
}
