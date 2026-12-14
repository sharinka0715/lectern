// A new Antigravity CLI chat started with full access (the draft's 「完全放行启动」): a real agy (sandbox HOME, loopback
// fake gateway, private tmux) started with --dangerously-skip-permissions, no confirmation, its pane noting the flag
// (@lectern_agy_bypass) so the mode reads as full access; a usual new chat has neither. Skipped where agy is not installed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { agyRead } from '../src/agy/adapter';
import { cliScreen } from '../src/backend/cli-screen';
import { isolateTmux } from './helpers/private-tmux';
import { Transport, quoteShell as q } from '../src/backend/transport';
import { AgyBackend } from '../src/agy/backend';
import type { Workspace } from '../src/shared/types';
import { startGateway } from '../scripts/agy-matrix/fake-gateway.mjs';
import { agySandbox, findAgy, stopAgyServer } from '../scripts/agy-matrix/sandbox.mjs';

const agy = findAgy();
const until = async <T>(read: () => Promise<T | undefined>, what: string, timeoutMs = 30000): Promise<T> => {
  for (const end = Date.now() + timeoutMs; ; await new Promise(resolve => setTimeout(resolve, 250))) {
    const value = await read();
    if (value !== undefined) return value;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
  }
};

test('agy: a new chat with full access starts with the flag and reads as full access; a usual one does not', { skip: !agy && 'agy is not installed', timeout: 180000 }, async () => {
  const gateway = await startGateway({ plans: {} });
  const sandbox = agySandbox({ gatewayPort: gateway.port });
  const saved = Object.fromEntries(Object.keys(sandbox.env).map(key => [key, process.env[key]]));
  Object.assign(process.env, sandbox.env);
  const socket = 'agybypassnew', tmux = isolateTmux(socket);
  const transport = new Transport(undefined, {});
  const backend = new AgyBackend(transport, (...args) => ['tmux', '-L', socket, ...args].map(q).join(' '), socket, agy!);
  const folder = sandbox.folder('project');
  sandbox.trust([folder.path]);
  const workspace: Workspace = { id: 'agy-bypass-new', name: 'project', kind: 'local', cwd: folder.path, agent: 'agy' };
  const started = async (bypass: boolean) => {
    const created = await backend.createSession(workspace, undefined, {}, null, bypass);
    // The mode once agy's status line has come (it says the mode it cycles in; full access is the launch's).
    const read = await until(async () => { const result = await backend.readSession(workspace, created.id);
      return agyRead(result)?.screen.composer?.empty && cliScreen(result.cli)?.executionMode() ? result : undefined; }, 'an idle box and its mode');
    const args = execFileSync('ps', ['-o', 'args=', '-p', String(read.panePid)], { encoding: 'utf8' });
    return { created, read, args };
  };
  try {
    const full = await started(true);
    assert.match(full.args, /--dangerously-skip-permissions/);
    assert.equal(agyRead(full.read)?.launch?.bypass, true);
    assert.equal(cliScreen(full.read.cli)?.executionMode()?.mode, 'bypassPermissions');
    assert.equal(full.read.directoryTrust, undefined, 'no confirmation');
    const usual = await started(false);
    assert.doesNotMatch(usual.args, /--dangerously-skip-permissions/);
    assert.equal(agyRead(usual.read)?.launch?.bypass, false);
    assert.notEqual(cliScreen(usual.read.cli)?.executionMode()?.mode, 'bypassPermissions');
  } finally {
    await transport.dispose();
    await stopAgyServer(tmux);
    tmux.cleanup();
    sandbox.remove();
    await gateway.close();
    for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
  }
});
