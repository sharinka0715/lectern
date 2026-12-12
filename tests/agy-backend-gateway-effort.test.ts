// A real agy behind the fake enterprise model gateway (sandbox HOME, private tmux), driven by AgyBackend: the
// gateway seen in the model list and in the pane, a new chat at a chosen effort, a restart at another effort on the
// same conversation, and a resume with a model, effort and full access. The effort is checked where it matters: the
// thinkingLevel agy sends the gateway. Skipped where agy is not installed.
import test from 'node:test';
import { agyRead } from '../src/agy/adapter';
import assert from 'node:assert/strict';
import { isolateTmux } from './helpers/private-tmux';
import { Transport, quoteShell as q } from '../src/backend/transport';
import { AgyBackend } from '../src/agy/backend';
import { agyGatewayLaunch } from '../src/agy/models';
import { MessageDisplay } from '../src/core/message-display';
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

test('agy through an enterprise model gateway: efforts at launch, a restart for another', { skip: !agy && 'agy is not installed', timeout: 240000 }, async () => {
  const gateway = await startGateway({ modelIds: ['gemini-4-carbon', 'gemini-4-neon'], plans: { HOLD: [{ chunks: [{ text: 'slow…\n' }, { text: 'done', delay: 8000 }] }] } });
  const sandbox = agySandbox({ gatewayPort: gateway.port });
  const saved = Object.fromEntries(Object.keys(sandbox.env).map(key => [key, process.env[key]]));
  Object.assign(process.env, sandbox.env);
  const tmux = isolateTmux('agygateway');
  const transport = new Transport(undefined, {});
  const backend = new AgyBackend(transport, (...args) => ['tmux', '-L', 'agygateway', ...args].map(q).join(' '), 'agygateway', agy!);
  const folder = sandbox.folder('project');
  sandbox.trust([folder.path]);
  const workspace: Workspace = { id: 'agy-gateway', name: 'project', kind: 'local', cwd: folder.path, agent: 'agy' };
  let display = new MessageDisplay('');
  const read = async (id: string) => {
    const result = await backend.readSession(workspace, id);
    display.ingestJsonl(result.jsonl, result.reset, result.reset ? !!result.olderCursor : undefined);
    return result;
  };
  const idle = (id: string) => until(async () => { const result = await read(id); return result.active && agyRead(result)?.screen.composer?.empty && !agyRead(result)!.screen.busy ? result : undefined; }, 'an idle box');
  const replied = (id: string, text: string) => until(async () => (await read(id), display.getMessages().some(message => message.role === 'assistant' && message.text === `REPLY to: ${text}`) || undefined), `the reply to ${text}`);
  /** The newest request agy sent for this prompt (not the title generator's). */
  const sent = (text: string) => gateway.requests.filter(item => !item.title && item.request === text).at(-1);
  try {
    // The gateway is in agy's environment: the list says so, every model takes low/medium/high at launch.
    const catalog = await backend.modelCatalog(workspace);
    assert.equal(catalog.gateway, true);
    assert.deepEqual(catalog.models.slice(0, 2).map(row => [row.value, row.label, row.efforts.join(','), row.defaultEffort]),
      [['gemini-4-carbon', 'Gemini 4 Carbon', 'low,medium,high', 'medium'], ['gemini-4-neon', 'Gemini 4 Neon', 'low,medium,high', 'high']]);
    // A new chat at high: agy sends HIGH, the pane records how it started, the status line drops agy's "(Medium)".
    const created = await backend.createSession(workspace, undefined, agyGatewayLaunch(catalog, { effort: 'high' }));
    const id = created.id;
    display = new MessageDisplay(id);
    await idle(id);
    await backend.sendMessage(workspace, id, 'first at high');
    await replied(id, 'first at high');
    assert.equal(sent('first at high')?.thinking?.thinkingLevel, 'HIGH');
    assert.match(sent('first at high')!.url, /gemini-4-carbon:/);
    const running = await until(async () => { const result = await read(id); return result.statusLine?.agyGateway ? result : undefined; }, 'the status line');
    assert.deepEqual(agyRead(running)?.launch, { model: 'gemini-4-carbon', effort: 'high', bypass: false, gateway: true });
    assert.deepEqual(running.statusLine?.agyGateway, { model: 'gemini-4-carbon', effort: 'high' });
    assert.equal(running.statusLine?.modelName, 'Gemini 4 Carbon');
    const conversation = backend.conversationOf(id)!;
    // Busy: no restart.
    await backend.sendMessage(workspace, id, 'HOLD this');
    await until(async () => agyRead(await read(id))?.screen.busy || undefined, 'the reply running');
    const busy = await read(id);
    await assert.rejects(backend.relaunch(workspace, id, { paneId: busy.session.paneId!, pid: busy.panePid! }, { model: 'gemini-4-carbon', effort: 'low' }, false, null),
      /idle|空闲/);
    // Idle again: restart at low. The same conversation goes on in a new pane, everything said before still there.
    const before = await idle(id);
    const restarted = await backend.relaunch(workspace, id, { paneId: before.session.paneId!, pid: before.panePid! }, { model: 'gemini-4-carbon', effort: 'low' }, false, null);
    assert.equal(restarted.path, `agy:${conversation}`);
    const after = await idle(id);
    // A new process (the pane id can come back: the private server went with its last pane).
    assert.notEqual(after.panePid, before.panePid);
    assert.deepEqual(agyRead(after)?.launch, { model: 'gemini-4-carbon', effort: 'low', bypass: false, gateway: true });
    assert.equal(backend.conversationOf(id), conversation);
    await backend.sendMessage(workspace, id, 'second at low');
    await replied(id, 'second at low');
    assert.equal(sent('second at low')?.thinking?.thinkingLevel, 'LOW');
    assert.deepEqual(display.getMessages().filter(message => message.role === 'user').map(message => message.text), ['first at high', 'HOLD this', 'second at low']);
    // Closed, then resumed on another model and effort with full access: agy takes all three.
    const pane = await idle(id);
    await backend.closeSession(workspace, id, pane.session.paneId!, pane.panePid!);
    await until(async () => (await read(id)).active ? undefined : true, 'the pane gone');
    await backend.resumeSession(workspace, id, true, null, { model: 'gemini-4-neon', effort: 'medium' });
    const resumed = await idle(id);
    assert.deepEqual(agyRead(resumed)?.launch, { model: 'gemini-4-neon', effort: 'medium', bypass: true, gateway: true });
    await backend.sendMessage(workspace, id, 'third on neon');
    await replied(id, 'third on neon');
    assert.equal(sent('third on neon')?.thinking?.thinkingLevel, 'MEDIUM');
    assert.match(sent('third on neon')!.url, /gemini-4-neon:/);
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
