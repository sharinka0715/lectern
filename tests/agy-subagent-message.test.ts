// A real agy (sandbox HOME, loopback fake gateway, private tmux): a subagent that reports back with send_message and then
// ends its turn, as agy's image-generator does. agy sends no "has gone idle" for it. Skipped where agy is not installed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { agyRead } from '../src/agy/adapter';
import { isolateTmux } from './helpers/private-tmux';
import { Transport, quoteShell as q } from '../src/backend/transport';
import { AgyBackend } from '../src/agy/backend';
import { MessageDisplay } from '../src/core/message-display';
import { mergeSubagents } from '../src/core/subagent-status';
import type { Workspace } from '../src/shared/types';
import { startGateway } from '../scripts/agy-matrix/fake-gateway.mjs';
import { agySandbox, findAgy, stopAgyServer } from '../scripts/agy-matrix/sandbox.mjs';

const agy = findAgy();
const plans = {
  DELEGATE: [{ text: 'Delegating.', calls: [{ name: 'invoke_subagent', args: { TypeName: 'self', Role: 'Image Generator', Prompt: 'CHILDREPORT draw it' } }] },
    { text: 'Waiting for the image.' }],
  CHILDREPORT: [{ text: 'Drawing.', calls: [{ name: 'send_message', args: { Recipient: '$PARENT', Message: 'Generated image: /tmp/fake.png' } }] },
    { text: 'Report sent to the parent.' }],
};
const until = async <T>(read: () => Promise<T | undefined>, what: string, timeoutMs = 40000): Promise<T> => {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (value !== undefined) return value;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await new Promise(resolve => setTimeout(resolve, 250));
  }
};

test('agy: a subagent that reports back with send_message and ends is done as agy lists it', { skip: !agy && 'agy is not installed', timeout: 240000 }, async () => {
  const gateway = await startGateway({ plans });
  const sandbox = agySandbox({ gatewayPort: gateway.port });
  const saved = Object.fromEntries(Object.keys(sandbox.env).map(key => [key, process.env[key]]));
  Object.assign(process.env, sandbox.env);
  const socket = 'agysubmsg';
  const tmux = isolateTmux(socket);
  const transport = new Transport(undefined, {});
  const backend = new AgyBackend(transport, (...args) => ['tmux', '-L', socket, ...args].map(q).join(' '), socket, agy!);
  const folder = sandbox.folder('project');
  sandbox.trust([folder.path]);
  const workspace: Workspace = { id: 'agy-submsg', name: 'project', kind: 'local', cwd: folder.path, agent: 'agy' };
  try {
    const id = (await backend.createSession(workspace)).id;
    const display = new MessageDisplay(id);
    const read = async (listing: boolean) => {
      const result = await backend.readSession(workspace, id, true, listing);
      display.ingestJsonl(result.jsonl, result.reset, result.reset ? !!result.olderCursor : undefined);
      return result;
    };
    await until(async () => { const r = await read(false); return r.active && agyRead(r)?.screen.composer?.empty && !agyRead(r)!.screen.busy ? r : undefined; }, 'an idle box');
    await backend.sendMessage(workspace, id, 'DELEGATE go');
    await until(async () => (await read(false), display.getMessages().some(m => m.role === 'assistant' && m.text.includes('[DELEGATE done]')) || undefined),
      'the main agent answering the report');
    // The report reached the parent as the subagent's message; no "has gone idle" follows it.
    const notices = display.getMessages().flatMap(m => m.taskNotifications ?? []).map(n => n.text);
    assert.ok(notices.some(text => /Message from subagent [0-9a-f-]{36}\n\nGenerated image: \/tmp\/fake\.png/.test(text)), JSON.stringify(notices));
    assert.ok(!notices.some(text => /has gone idle/.test(text)), 'agy says nothing more once a subagent has reported back');
    const agent = () => display.activity.snapshot(true).find(item => item.kind === 'agent')!;
    assert.equal(agent().status, 'running', 'by its transcript alone the subagent still runs');
    // A read not asked to list has no listing: an empty one stood for a fresh listing and the next was never asked for.
    assert.equal((await read(false)).subagents, undefined);
    // agy's own index has it idle: listed, it is done.
    const files = await until(async () => { const r = await read(true); return r.subagents?.files.length && r.subagents.files.every(f => f.finished) ? r.subagents.files : undefined; },
      'agy listing the subagent as idle');
    assert.equal(files[0].agentId, agent().taskId);
    assert.equal(mergeSubagents(display.activity.snapshot(true), files, { live: 'alive' }).find(item => item.kind === 'agent')?.status, 'completed');
  } finally {
    await transport.dispose();
    await stopAgyServer(tmux);
    tmux.cleanup();
    sandbox.remove();
    await gateway.close();
    for (const [key, value] of Object.entries(saved)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
});
