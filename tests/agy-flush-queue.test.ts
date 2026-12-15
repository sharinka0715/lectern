// "Send queue now" in an Antigravity CLI conversation (AgyBackend.flushQueue): a real agy behind the loopback gateway.
// Two messages queued while a turn of several steps runs (agy 1.5.29 marks only the last with its alt+m hint), alt+m on
// the empty box: agy hands them over as one message before the turn's next step instead of after the turn.
// Twice: on this machine and with a round trip before every command, as over SSH. The step the queue waits on is held
// until the test has sent it (a gate): with 8 s, a loaded macOS runner at 250 ms a command saw the turn end first.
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
const steps = (status: string) => ({ name: 'update_steps', args: { steps: [{ title: 'Wait', status }] } });
const plans = {
  FLUSH: [{ text: 'Flush turn starts.', calls: [steps('in_progress')] },
    { chunks: [{ text: 'Still on the first step.', gate: 'step' }], calls: [steps('done')] },
    { text: 'Flush turn finished alone.' }],
};
const until = async <T>(read: () => Promise<T | undefined>, what: string, timeoutMs = 20000): Promise<T> => {
  for (const end = Date.now() + timeoutMs; ;) {
    const value = await read();
    if (value !== undefined) return value;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await new Promise(resolve => setTimeout(resolve, 150));
  }
};

for (const latency of [0, ROUND_TRIP_MS]) test(`agy send queue now: alt+m puts two queued messages in before the next step${latency ? `, ${latency} ms before each command as over SSH` : ''}`,
  { skip: !agy && 'agy is not installed', timeout: 180000 }, async () => {
  const gateway = await startGateway({ plans });
  const sandbox = agySandbox({ gatewayPort: gateway.port });
  const saved = Object.fromEntries(Object.keys(sandbox.env).map(key => [key, process.env[key]]));
  Object.assign(process.env, sandbox.env);
  const socket = latency ? 'agyflushlag' : 'agyflush';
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
    const { panePid } = await until(async () => { const result = await read(); return result.active && result.nativeStatus === 'idle' && agyRead(result)?.screen.composer?.empty ? result : undefined; }, 'an idle box');
    // Nothing queued: nothing to send now.
    await assert.rejects(backend.turnAction(workspace, id, paneId!, panePid!, { kind: 'flushQueue' }));
    await backend.sendMessage(workspace, id, 'FLUSH go');
    display = new MessageDisplay(id);
    await until(async () => (await read(), texts('assistant').some(text => text.includes('Flush turn starts.')) || undefined), 'the turn\'s first step');
    await backend.sendMessage(workspace, id, 'first flushed');
    await until(async () => { const result = await read(); return agyRead(result)?.screen.queued.length === 1 && agyRead(result)!.screen.composer?.empty ? true : undefined; }, 'the first queued');
    await backend.sendMessage(workspace, id, 'second flushed');
    const queued = await until(async () => { const result = await read(); return agyRead(result)?.screen.queued.length === 2 ? result : undefined; }, 'both queued');
    assert.equal(queued.nativeStatus, 'busy', 'busy with two queued (only the last row has the hint)');
    assert.deepEqual(agyRead(queued)?.screen.queued, ['first flushed', 'second flushed']);
    await backend.turnAction(workspace, id, paneId!, panePid!, { kind: 'flushQueue' });
    const after = await read();
    assert.ok(agyRead(after)?.screen.queueSending, 'sending once the step ends');
    // Again while they are on their way: nothing more to do.
    await backend.turnAction(workspace, id, paneId!, panePid!, { kind: 'flushQueue' });
    gateway.release('step');
    await until(async () => (await read(), texts('assistant').some(text => text.includes('REPLY to: first flushed')) || undefined), 'the reply to the queue', 30000);
    await until(async () => { const result = await read(); return result.nativeStatus === 'idle' ? result : undefined; }, 'the end of the turn', 30000);
    assert.ok(texts('user').some(text => text === 'first flushed\nsecond flushed'), `one message: ${JSON.stringify(texts('user'))}`);
    assert.ok(!texts('assistant').some(text => text.includes('Flush turn finished alone.')), 'in before the next step, not after the turn');
  } finally {
    await transport.dispose();
    await stopAgyServer(tmux);
    tmux.cleanup();
    sandbox.remove();
    await gateway.close();
    for (const [key, value] of Object.entries(saved)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
});
