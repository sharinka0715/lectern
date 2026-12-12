// A real agy behind the fake gateway (sandbox HOME, private tmux): a /model switch whose typed command can't be
// confirmed (here a model id long enough to wrap in agy's box) is taken back out of the box, not left in it. agy
// 1.5.27 opens a completion list under "/model <prefix>", and two Esc then keep the command. Skipped without agy.
import test from 'node:test';
import { agyRead } from '../src/agy/adapter';
import assert from 'node:assert/strict';
import { isolateTmux } from './helpers/private-tmux';
import { ROUND_TRIP_MS, slowLink } from './helpers/slow-link';
import { Transport, quoteShell as q } from '../src/backend/transport';
import { AgyBackend } from '../src/agy/backend';
import type { Workspace } from '../src/shared/types';
import { startGateway } from '../scripts/agy-matrix/fake-gateway.mjs';
import { agySandbox, findAgy, stopAgyServer } from '../scripts/agy-matrix/sandbox.mjs';

const agy = findAgy();
const until = async <T>(read: () => Promise<T | undefined>, what: string, timeoutMs = 20000): Promise<T> => {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (value !== undefined) return value;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await new Promise(resolve => setTimeout(resolve, 250));
  }
};

for (const latency of [0, ROUND_TRIP_MS]) test(`agy: a switch command that can\'t be confirmed leaves the box empty${latency ? `, ${latency} ms before each command as over SSH` : ''}`, { skip: !agy && 'agy is not installed', timeout: 120000 }, async () => {
  const long = `gemini-wrap-${'w'.repeat(115)}`;
  const gateway = await startGateway({ modelIds: [long] });
  const sandbox = agySandbox({ gatewayPort: gateway.port });
  const saved = Object.fromEntries(Object.keys(sandbox.env).map(key => [key, process.env[key]]));
  Object.assign(process.env, sandbox.env);
  const socket = latency ? 'agywithdrawlag' : 'agywithdraw';
  const tmux = isolateTmux(socket);
  const transport = new Transport(undefined, {});
  const backend = new AgyBackend(slowLink(transport, latency), (...args) => ['tmux', '-L', socket, ...args].map(q).join(' '), socket, agy!);
  const folder = sandbox.folder('project');
  sandbox.trust([folder.path]);
  const workspace: Workspace = { id: 'agy-withdraw', name: 'project', kind: 'local', cwd: folder.path, agent: 'agy' };
  try {
    const { id } = await backend.createSession(workspace, undefined, { model: 'gemini-fake' });
    const idle = await until(async () => { const read = await backend.readSession(workspace, id); return agyRead(read)?.screen.composer?.empty && !agyRead(read)!.screen.busy ? read : undefined; }, 'an idle box');
    // "/model gemini-wrap-www…" is wider than the 120-column box: it wraps, so the box never reads as the command.
    await assert.rejects(backend.switchSetting(workspace, id, idle.panePid, 'model', long, long), /dialog|对话框/);
    const after = await backend.readSession(workspace, id);
    assert.equal(agyRead(after)?.screen.composer?.empty, true, `the box after: ${JSON.stringify(agyRead(after)?.screen.composer)}`);
  } finally {
    await transport.dispose();
    // agy writes its caches as it quits: the sandbox goes once it has.
    await stopAgyServer(tmux);
    tmux.cleanup();
    sandbox.remove();
    await gateway.close();
    for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
  }
});
