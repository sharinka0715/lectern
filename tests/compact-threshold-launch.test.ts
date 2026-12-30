import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { chmod, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Backend, quoteShell, runCommand } from '../src/backend';
import { PANE_COMPACT } from '../src/codex/discovery';
import { isolateTmux } from './helpers/private-tmux';
import type { Workspace } from '../src/shared/types';

test('Antigravity and Codex launches pass Settings auto-compact threshold dynamically and leave default unset', { skip: process.platform === 'win32', timeout: 40_000 }, async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'lectern-compact-launch-')));
  const socket = 'compact-' + randomUUID().slice(0, 8);
  const privateServer = isolateTmux(socket);
  const agyCmd = join(root, 'fake-agy');
  const codexCmd = join(root, 'fake-codex');
  const agyLog = join(root, 'agy.jsonl');
  const codexLog = join(root, 'codex.jsonl');
  const agyScreen = await readFile(new URL('./fixtures/agy/screens/after-echo.txt', import.meta.url), 'utf8');
  const codexScreen = await readFile(new URL('./fixtures/codex/screens/switch-start.txt', import.meta.url), 'utf8');
  const agyWs: Workspace = { id: randomUUID(), name: 'agy-fixture', kind: 'local', cwd: root, agent: 'agy' };
  const codexWs: Workspace = { id: randomUUID(), name: 'codex-fixture', kind: 'local', cwd: root, agent: 'codex' };
  const backend = new Backend({ agyCommand: agyCmd, codexCommand: codexCmd, tmuxSocket: socket });
  try {
    try { await runCommand(agyWs, 'command -v tmux'); } catch { t.skip('tmux unavailable'); return; }
    await writeFile(agyCmd, `#!${process.execPath}
import fs from 'node:fs';
if (process.argv.includes('--version')) { console.log('1.6.1'); process.exit(0); }
fs.appendFileSync(${JSON.stringify(agyLog)}, JSON.stringify({ argv: process.argv.slice(2), override: process.env.AGY_CLI_AUTO_COMPACT_OVERRIDE ?? null }) + '\\n');
process.stdout.write(${JSON.stringify(agyScreen)});
setInterval(() => {}, 10_000);
`);
    await writeFile(codexCmd, `#!${process.execPath}
import fs from 'node:fs';
if (process.argv.includes('--version')) { console.log('codex-cli 0.179.0'); process.exit(0); }
fs.appendFileSync(${JSON.stringify(codexLog)}, JSON.stringify({ argv: process.argv.slice(2) }) + '\\n');
process.stdout.write(${JSON.stringify(codexScreen)});
setInterval(() => {}, 10_000);
`);
    await chmod(agyCmd, 0o755);
    await chmod(codexCmd, 0o755);

    const readRows = async (file: string) => (await readFile(file, 'utf8')).trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
    const paneOption = async (paneId: string, option: string) => {
      const cmd = ['tmux', ...privateServer.args('show-options', '-p', '-v', '-t', paneId, option)].map(quoteShell).join(' ');
      return (await runCommand(codexWs, `${cmd} 2>/dev/null || true`)).stdout.toString('utf8').trim();
    };

    // Default (empty): agy gets no override beyond ambient env; codex gets no -c model_auto_compact_token_limit and no @lectern_codex_compact.
    const agyPlain = await backend.createSession(agyWs);
    const codexPlain = await backend.createSession(codexWs);
    assert.ok(agyPlain.paneId && codexPlain.paneId);
    assert.notEqual(agyPlain.paneId, codexPlain.paneId);
    assert.equal(await paneOption(agyPlain.paneId, PANE_COMPACT), '');
    assert.equal((await readRows(agyLog))[0].override, process.env.AGY_CLI_AUTO_COMPACT_OVERRIDE ?? null);
    assert.equal((await readRows(codexLog))[0].argv.some((arg: string) => arg.includes('model_auto_compact_token_limit')), false);
    assert.equal(await paneOption(codexPlain.paneId, PANE_COMPACT), '');

    // Configured thresholds: agy exports AGY_CLI_AUTO_COMPACT_OVERRIDE=300K; codex passes -c model_auto_compact_token_limit=200000 and records @lectern_codex_compact.
    backend.setLaunchPreferences({ enableWorkflows: true, autoCompactThresholds: { agy: '300K', codex: '200K' } });
    const agyCustom = await backend.createSession(agyWs);
    const codexCustom = await backend.createSession(codexWs);
    assert.ok(agyCustom.paneId && codexCustom.paneId);
    assert.equal(new Set([agyPlain.paneId, agyCustom.paneId, codexPlain.paneId, codexCustom.paneId]).size, 4);
    assert.equal(await paneOption(agyCustom.paneId, PANE_COMPACT), '', 'Codex settings stay on Codex panes');
    assert.equal((await readRows(agyLog))[1].override, '300K');
    const codexArgs = (await readRows(codexLog))[1].argv as string[];
    const flagIndex = codexArgs.indexOf('model_auto_compact_token_limit=200000');
    assert.ok(flagIndex > 0 && codexArgs[flagIndex - 1] === '-c', `expected -c model_auto_compact_token_limit=200000 in ${JSON.stringify(codexArgs)}`);
    assert.equal(await paneOption(codexCustom.paneId, PANE_COMPACT), '200000');
  } finally {
    await backend.dispose();
    privateServer.cleanup();
    await rm(root, { recursive: true, force: true });
  }
});
