import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { readAgyStatusSample } from '../src/agy/status-line';
import { Backend, quoteShell, runCommand } from '../src/backend';
import { readStatusLineSample } from '../src/backend/native-status-line';
import type { Workspace } from '../src/shared/types';
import { fixtureClaudeConfig } from './helpers/claude-config';
import { isolateTmux } from './helpers/private-tmux';

test('status-line tmux show-options commands force UTF-8 (-u)', () => {
  assert.match(readStatusLineSample('%1', 'sock'), /'tmux' '-u' '-L' 'sock' 'show-options'/);
  assert.match(readStatusLineSample('%1'), /'tmux' '-u' 'show-options'/);
  assert.match(readAgyStatusSample('%1', 'sock'), /'tmux' '-u' '-L' 'sock' 'show-options'/);
  assert.match(readAgyStatusSample('%1'), /'tmux' '-u' 'show-options'/);
});

test('all three CLIs match live tmux panes in non-ASCII folders without a UTF-8 locale', { skip: process.platform === 'win32', timeout: 30_000 }, async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'lectern-utf8-')));
  const dir = join(root, '服务器管理');
  const home = join(root, 'home');
  const claudeDir = join(root, 'claude');
  const codexHome = join(root, 'codex');
  await mkdir(dir, { recursive: true });
  await mkdir(home, { recursive: true });
  await mkdir(claudeDir, { recursive: true });
  await mkdir(codexHome, { recursive: true });

  const envKeys = ['HOME', 'CODEX_HOME', 'LANG', 'LC_ALL', 'LC_CTYPE'] as const;
  const savedEnv = Object.fromEntries(envKeys.map(key => [key, process.env[key]]));
  fixtureClaudeConfig(claudeDir);
  process.env.HOME = home;
  process.env.CODEX_HOME = codexHome;

  const claudeWorkspace: Workspace = { id: 'utf8-claude', name: '服务器管理', kind: 'local', cwd: dir };
  const agyWorkspace: Workspace = { id: 'utf8-agy', name: '服务器管理', kind: 'local', cwd: dir, agent: 'agy' };
  const codexWorkspace: Workspace = { id: 'utf8-codex', name: '服务器管理', kind: 'local', cwd: dir, agent: 'codex' };
  const socket = 'utf8-' + randomUUID().slice(0, 8);
  const privateServer = isolateTmux(socket);
  const claudeScript = join(root, 'mock-claude.mjs');
  const backend = new Backend({ tmuxSocket: socket, claudeCommand: process.execPath, claudeArgs: [claudeScript] });

  try {
    try { await runCommand(claudeWorkspace, 'command -v tmux'); } catch { t.skip('tmux unavailable'); return; }
    await writeFile(claudeScript, `import fs from 'node:fs'; import path from 'node:path';
const out = path.join(process.env.CLAUDE_CONFIG_DIR, 'projects', process.cwd().replace(/[^A-Za-z0-9]/g, '-'));
fs.mkdirSync(out, { recursive: true });
const id = process.argv.at(-1), file = path.join(out, id + '.jsonl');
if (!fs.existsSync(file)) fs.writeFileSync(file, JSON.stringify({ type: 'user', sessionId: id, cwd: process.cwd(), uuid: 'u1', message: { content: 'hi' } }) + '\\n');
process.on('SIGTERM', () => process.exit(0));
console.log('fixture-ready');
setInterval(() => {}, 10000);`);

    // Start one live pane per CLI in the Chinese folder.
    const claudeSession = await backend.createSession(claudeWorkspace);
    const agyId = randomUUID();
    const codexId = randomUUID();
    const agyName = `lectern-agy-${agyId.slice(0, 8)}-t1`;
    const codexName = `lectern-codex-${codexId.slice(0, 8)}-t1`;
    const runTmux = (...args: string[]) => runCommand(claudeWorkspace, ['tmux', '-u', ...privateServer.args(...args)].map(quoteShell).join(' '));
    const agyPaneId = (await runTmux(
      'new-session', '-d', '-P', '-F', '#{pane_id}', '-s', agyName, '-c', dir, 'sleep 60',
      ';', 'set-option', '-p', '-t', `${agyName}:`, '@lectern_agy_session', agyId,
      ';', 'set-option', '-p', '-t', `${agyName}:`, '@lectern_agy_cwd', dir,
    )).stdout.toString('utf8').trim();
    const codexPaneId = (await runTmux(
      'new-session', '-d', '-P', '-F', '#{pane_id}', '-s', codexName, '-c', dir,
      `${quoteShell(process.execPath)} -e 'setInterval(() => {}, 10000)'`,
      ';', 'set-option', '-p', '-t', `${codexName}:`, '@lectern_codex_session', codexId,
      ';', 'set-option', '-p', '-t', `${codexName}:`, '@lectern_codex_cwd', dir,
    )).stdout.toString('utf8').trim();

    for (const mode of ['unset', 'C'] as const) {
      if (mode === 'unset') {
        delete process.env.LANG;
        delete process.env.LC_ALL;
        delete process.env.LC_CTYPE;
      } else {
        process.env.LANG = 'C';
        process.env.LC_ALL = 'C';
        delete process.env.LC_CTYPE;
      }

      // Sanity check: without -u, tmux replaces non-ASCII path characters with underscores in this locale.
      const mangled = execFileSync('tmux', privateServer.args('list-panes', '-a', '-F', '#{pane_current_path}|#{@lectern_cwd}'), {
        encoding: 'utf8',
      });
      assert.ok(!mangled.includes('服务器管理'), `expected tmux without -u to sanitize UTF-8 under ${mode} locale, got: ${mangled}`);

      const claudeDiscovery = await backend.discover(claudeWorkspace);
      assert.equal(claudeDiscovery.panes.length, 1, `Claude Code should match pane under ${mode} locale`);
      const claudeRow = claudeDiscovery.sessions.find(s => s.id === claudeSession.id);
      assert.equal(claudeRow?.paneId, claudeSession.paneId);
      assert.notEqual(claudeRow?.status, 'history');

      const agyDiscovery = await backend.discover(agyWorkspace);
      assert.equal(agyDiscovery.panes.length, 1, `Antigravity should match pane under ${mode} locale`);
      const agyRow = agyDiscovery.sessions.find(s => s.id === agyId);
      assert.equal(agyRow?.paneId, agyPaneId);

      const codexDiscovery = await backend.discover(codexWorkspace);
      assert.equal(codexDiscovery.panes.length, 1, `Codex should match pane under ${mode} locale`);
      const codexRow = codexDiscovery.sessions.find(s => s.id === codexId);
      assert.equal(codexRow?.paneId, codexPaneId);
      assert.equal(codexDiscovery.panes[0]?.active, true);
      assert.notEqual(codexRow?.status, 'history');
    }
  } finally {
    for (const key of envKeys) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
    await backend.dispose();
    privateServer.cleanup();
    await rm(root, { recursive: true, force: true });
  }
});
