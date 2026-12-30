// A message just sent to agy is at work before agy draws its busy row (send-start.ts): some 30–60 ms after Enter its
// screen still shows the idle box, which Lectern read as idle (no stop button, the next poll a second away; CI's
// agy-commands-e2e once). The tracker on its own, then a real agy behind the loopback gateway: the read right after
// the send, and a stop pressed at once.
import test from 'node:test';
import { agyRead } from '../src/agy/adapter';
import assert from 'node:assert/strict';
import { isolateTmux } from './helpers/private-tmux';
import { Transport, quoteShell as q } from '../src/backend/transport';
import { AgyBackend } from '../src/agy/backend';
import { paneScope, PaneCache } from '../src/backend/pane-state';
import { SEND_START_MS, SendStarts } from '../src/agy/send-start';
import type { Workspace } from '../src/shared/types';
import { startGateway } from '../scripts/agy-matrix/fake-gateway.mjs';
import { agySandbox, findAgy, stopAgyServer } from '../scripts/agy-matrix/sandbox.mjs';

test('send start: at work until the reply shows, a turn ends or the time is up', () => {
  const starts = new SendStarts();
  assert.equal(starts.starting('%1', false, false, 0), false, 'nothing sent');
  starts.note('%1', 1000);
  assert.equal(starts.starting('%1', false, false, 1030), true, 'the idle box right after Enter');
  assert.equal(starts.starting('%2', false, false, 1030), false, 'another pane');
  assert.equal(starts.starting('%1', true, false, 1060), false, 'the busy row');
  assert.equal(starts.starting('%1', false, false, 1100), false, 'settled: an idle box after it is idle');
  starts.note('%1', 2000);
  assert.equal(starts.starting('%1', false, true, 2050), false, 'a reply over before any read saw it');
  starts.note('%1', 3000);
  assert.equal(starts.pending('%1', 3000 + SEND_START_MS), true);
  assert.equal(starts.starting('%1', false, false, 3001 + SEND_START_MS), false, 'no reply in time');
  assert.equal(starts.pending('%1', 3001), false);
  starts.note('%1', 4000);
  starts.forget('%1');
  assert.equal(starts.pending('%1', 4001), false);
});

test('two hosts or successive CLI processes on the same pane cannot consume each other’s pending send', () => {
  const starts = new SendStarts(), pane = { id: '%0', pid: 4040 };
  const first = paneScope({ id: 'A' }, pane);
  starts.note(first, 1000);
  for (const other of [paneScope({ id: 'B' }, pane), paneScope({ id: 'A' }, { ...pane, pid: 4041 })]) {
    assert.equal(starts.pending(other, 1010), false);
    starts.forget(other);
  }
  assert.equal(starts.pending(first, 1020), true);
  const cache = new PaneCache<number>();
  for (let pid = 1; pid <= 500; pid++) {
    cache.set(paneScope({ id: 'A' }, { ...pane, pid }), pid);
    cache.set(first, pid);
  }
  assert.equal(cache.size, 64);
  assert.equal(cache.get(first), 500);
});

const agy = findAgy();
// SLOW ends a second after it starts: the read right after the send comes before its end.
const plans = { HOLD: [{ chunks: [{ text: 'Starting a slow reply…\n' }, { text: 'still going\n', delay: 30000 }] }],
  SLOW: [{ chunks: [{ text: 'slow one\n' }, { text: 'slow two', delay: 1000 }] }] };
const until = async <T>(read: () => Promise<T | undefined>, what: string, timeoutMs = 20000): Promise<T> => {
  for (const end = Date.now() + timeoutMs; ;) {
    const value = await read();
    if (value !== undefined) return value;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await new Promise(resolve => setTimeout(resolve, 100));
  }
};

test('agy send start: busy at once after a send, and a stop at once stops the reply', { skip: !agy && 'agy is not installed', timeout: 180000 }, async () => {
  const gateway = await startGateway({ plans });
  const sandbox = agySandbox({ gatewayPort: gateway.port });
  const saved = Object.fromEntries(Object.keys(sandbox.env).map(key => [key, process.env[key]]));
  Object.assign(process.env, sandbox.env);
  const tmux = isolateTmux('agysendstart');
  const transport = new Transport(undefined, {});
  const backend = new AgyBackend(transport, (...args) => ['tmux', '-L', 'agysendstart', ...args].map(q).join(' '), 'agysendstart', agy!);
  const folder = sandbox.folder('project');
  sandbox.trust([folder.path]);
  const workspace: Workspace = { id: 'agy-folder', name: 'project', kind: 'local', cwd: folder.path, agent: 'agy' };
  try {
    const { id, paneId } = await backend.createSession(workspace);
    const idle = async () => { const read = await backend.readSession(workspace, id); return read.active && read.nativeStatus === 'idle' && agyRead(read)?.screen.composer?.empty && !agyRead(read)!.screen.busy ? read : undefined; };
    const { panePid } = await until(idle, 'an idle box');
    for (const round of [1, 2, 3]) {
      // The read Lectern makes right after sending: busy whether or not agy drew its busy row yet.
      await backend.sendMessage(workspace, id, `SLOW ${round}`);
      const first = await backend.readSession(workspace, id);
      assert.equal(first.nativeStatus, 'busy', `round ${round}: the read right after the send`);
      assert.equal(first.session.status, 'working');
      await until(idle, `round ${round}: the reply's end`);
      assert.equal((await backend.readSession(workspace, id)).nativeStatus, 'idle', `round ${round}: idle once it ended`);
    }
    // A stop pressed at once, before agy drew its busy row (no read between): it stops the reply all the same.
    await backend.sendMessage(workspace, id, 'HOLD on');
    await backend.turnAction(workspace, id, paneId!, panePid!, { kind: 'stop' });
    const stopped = await until(idle, 'the stopped reply', 10000);
    assert.doesNotMatch(agyRead(stopped)?.display ?? '', /still going/);
  } finally {
    await transport.dispose();
    await stopAgyServer(tmux);
    tmux.cleanup();
    sandbox.remove();
    await gateway.close();
    for (const [key, value] of Object.entries(saved)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
});
