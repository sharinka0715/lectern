// "Back to the box" in an Antigravity CLI conversation (AgyBackend.withdrawQueue): a real agy behind the loopback
// gateway. Two messages queued while a reply is held (one of two lines, the second wider than the pane, so agy's box
// wraps it), taken back: the text is the one sent, agy's box is empty, the reply goes on and ends, nothing reaches the
// model. Nothing queued: refused, no key. Also once alt+m sent the queue ("Sending to agent..."): Up still takes it.
// Each runs twice: on this machine and with a round trip before every command, as over SSH.
import test from 'node:test';
import { agyRead } from '../src/agy/adapter';
import assert from 'node:assert/strict';
import { isolateTmux } from './helpers/private-tmux';
import { ROUND_TRIP_MS, slowLink } from './helpers/slow-link';
import { Transport, quoteShell as q } from '../src/backend/transport';
import { AgyBackend } from '../src/agy/backend';
import { MessageDisplay } from '../src/core/message-display';
import type { Workspace } from '../src/shared/types';
import { startGateway } from '../scripts/agy-matrix/fake-gateway.mjs';
import { agySandbox, findAgy, stopAgyServer } from '../scripts/agy-matrix/sandbox.mjs';

const agy = findAgy();
const plans = {
  HOLD: [{ chunks: [{ text: 'Withdraw turn starts.\n' }, { text: 'Withdraw turn ends.\n', delay: 12000 }] }],
};
const until = async <T>(read: () => Promise<T | undefined>, what: string, timeoutMs = 20000): Promise<T> => {
  for (const end = Date.now() + timeoutMs; ;) {
    const value = await read();
    if (value !== undefined) return value;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await new Promise(resolve => setTimeout(resolve, 150));
  }
};
const first = `mike first line\nthe second line ${'is wider than the pane '.repeat(8).trim()} end`;
const second = 'november second';

for (const latency of [0, ROUND_TRIP_MS]) test(`agy back to the box: two queued taken back, the reply goes on, nothing sent${latency ? `, ${latency} ms before each command as over SSH` : ''}`,
  { skip: !agy && 'agy is not installed', timeout: 240000 }, async () => {
  const gateway = await startGateway({ plans });
  const sandbox = agySandbox({ gatewayPort: gateway.port });
  const saved = Object.fromEntries(Object.keys(sandbox.env).map(key => [key, process.env[key]]));
  Object.assign(process.env, sandbox.env);
  const socket = latency ? 'agywithdrawlag' : 'agywithdraw';
  const tmux = isolateTmux(socket);
  const transport = new Transport(undefined, {});
  const backend = new AgyBackend(slowLink(transport, latency), (...args) => ['tmux', '-L', socket, ...args].map(q).join(' '), socket, agy!);
  const folder = sandbox.folder('project');
  sandbox.trust([folder.path]);
  const workspace: Workspace = { id: 'agy-folder', name: 'project', kind: 'local', cwd: folder.path, agent: 'agy' };
  try {
    const { id, paneId } = await backend.createSession(workspace);
    let display = new MessageDisplay(id);
    const read = async () => {
      const result = await backend.readSession(workspace, id);
      display.ingestJsonl(result.jsonl, result.reset, result.reset ? !!result.olderCursor : undefined);
      return result;
    };
    const texts = (role: 'user' | 'assistant') => display.getMessages().filter(message => message.role === role).map(message => message.text);
    const asked = (text: string) => gateway.requests.some(request => !request.title && request.request.includes(text));
    const { panePid } = await until(async () => { const result = await read(); return result.active && result.nativeStatus === 'idle' && agyRead(result)?.screen.composer?.empty ? result : undefined; }, 'an idle box');
    const withdraw = () => backend.turnAction(workspace, id, paneId!, panePid!, { kind: 'withdrawQueue' });
    // Nothing queued: refused, and no key went (no letter left in the box, no prompt brought back from history).
    await assert.rejects(withdraw());
    assert.equal(agyRead(await read())?.screen.composer?.empty, true);
    await backend.sendMessage(workspace, id, 'HOLD go');
    display = new MessageDisplay(id);
    // The reply's text reaches the transcript only when it ends: its busy row on the screen.
    await until(async () => agyRead(await read())?.screen.busy ? true : undefined, 'the held reply');
    await backend.sendMessage(workspace, id, first);
    await until(async () => agyRead(await read())?.screen.queued.length === 1 || undefined, 'the first queued');
    await backend.sendMessage(workspace, id, second);
    const queued = await until(async () => { const result = await read(); return agyRead(result)?.screen.queued.length === 2 ? result : undefined; }, 'both queued');
    assert.deepEqual(agyRead(queued)?.screen.queued, ['mike first line...', second]);
    assert.deepEqual(await withdraw(), { withdrawn: `${first}\n${second}` });
    const after = await read();
    assert.deepEqual(agyRead(after)?.screen.queued, []);
    assert.equal(agyRead(after)?.screen.composer?.empty, true, `agy's box emptied: ${JSON.stringify(agyRead(after)?.screen.composer)}`);
    assert.equal(after.nativeStatus, 'busy', 'the reply goes on');
    assert.equal(agyRead(after)?.screen.interrupted, false);
    await until(async () => { const result = await read(); return result.nativeStatus === 'idle' && texts('assistant').some(text => text.includes('Withdraw turn ends.')) ? result : undefined; }, 'the end of the reply', 40000);
    await new Promise(resolve => setTimeout(resolve, 2000));
    const end = await read();
    assert.equal(end.nativeStatus, 'idle', 'nothing went in after the turn');
    assert.ok(!asked('mike first line') && !asked(second), 'the model never saw them');
    assert.ok(!texts('user').some(text => text.includes(second)), JSON.stringify(texts('user')));
    // alt+m sent the queue ("Sending to agent...", it goes in when the step ends): Up still takes it back.
    await backend.sendMessage(workspace, id, 'HOLD again');
    await until(async () => agyRead(await read())?.screen.busy ? true : undefined, 'the second held reply');
    await backend.sendMessage(workspace, id, 'oscar on its way');
    await until(async () => agyRead(await read())?.screen.queued.length === 1 || undefined, 'one queued');
    await backend.turnAction(workspace, id, paneId!, panePid!, { kind: 'flushQueue' });
    assert.equal(agyRead(await read())?.screen.queueSending, true);
    assert.deepEqual(await withdraw(), { withdrawn: 'oscar on its way' });
    assert.equal(agyRead(await read())?.screen.composer?.empty, true);
    await until(async () => { const result = await read(); return result.nativeStatus === 'idle' ? result : undefined; }, 'the end of the second reply', 40000);
    await new Promise(resolve => setTimeout(resolve, 2000));
    assert.equal((await read()).nativeStatus, 'idle');
    assert.ok(!asked('oscar on its way'), 'the flush was taken back too');
  } catch (error) {
    // agy's screen when it failed (synthetic texts only).
    try { for (const pane of tmux.tmux('list-panes', '-a', '-F', '#{pane_id}').trim().split('\n')) console.error(tmux.tmux('capture-pane', '-p', '-t', pane)); } catch { /* none */ }
    throw error;
  } finally {
    await transport.dispose();
    await stopAgyServer(tmux);
    tmux.cleanup();
    sandbox.remove();
    await gateway.close();
    for (const [key, value] of Object.entries(saved)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
});
