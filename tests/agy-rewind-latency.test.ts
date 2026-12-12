// A real agy (sandbox HOME, loopback fake gateway, private tmux) reached with a network round trip on every command,
// as over SSH: a rewind (a many-line, a long and the last prompt), the prompt edited and sent in its place. agy takes
// two Escapes as one only 60–250 ms apart, so Lectern's two used to be split by the round trip and agy's box kept the
// prompt ("the box already holds text"). Skipped where agy is not installed.
import test from 'node:test';
import { agyRead } from '../src/agy/adapter';
import assert from 'node:assert/strict';
import { isolateTmux } from './helpers/private-tmux';
import { Transport, quoteShell as q } from '../src/backend/transport';
import { AgyBackend } from '../src/agy/backend';
import { MessageDisplay } from '../src/core/message-display';
import type { Workspace } from '../src/shared/types';
import { startGateway } from '../scripts/agy-matrix/fake-gateway.mjs';
import { agySandbox, findAgy, stopAgyServer } from '../scripts/agy-matrix/sandbox.mjs';

const agy = findAgy();
const ROUND_TRIP_MS = 250;
const flat = (text: string) => text.replace(/\s+/gu, '');
const until = async <T>(read: () => Promise<T | undefined>, what: string, timeoutMs = 60000): Promise<T> => {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (value !== undefined) return value;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await new Promise(resolve => setTimeout(resolve, 250));
  }
};

test('agy rewind over a slow link: the prompt put back is replaced by the edited one', { skip: !agy && 'agy is not installed', timeout: 300000 }, async () => {
  const gateway = await startGateway({ plans: {} });
  const sandbox = agySandbox({ gatewayPort: gateway.port });
  const saved = Object.fromEntries(Object.keys(sandbox.env).map(key => [key, process.env[key]]));
  Object.assign(process.env, sandbox.env);
  const tmux = isolateTmux('agyrewindlag');
  const transport = new Transport(undefined, {});
  // Every command waits a round trip first, as over SSH.
  const slow = new Proxy(transport, { get: (target, key) => key === 'run'
    ? async (...args: Parameters<Transport['run']>) => { await new Promise(resolve => setTimeout(resolve, ROUND_TRIP_MS)); return target.run(...args); }
    : Reflect.get(target, key) });
  const backend = new AgyBackend(slow, (...args) => ['tmux', '-L', 'agyrewindlag', ...args].map(q).join(' '), 'agyrewindlag', agy!);
  const folder = sandbox.folder('project');
  sandbox.trust([folder.path]);
  const workspace: Workspace = { id: 'agy-folder', name: 'project', kind: 'local', cwd: folder.path, agent: 'agy' };
  let display = new MessageDisplay('');
  const read = async (id: string) => {
    const result = await backend.readSession(workspace, id);
    display.ingestJsonl(result.jsonl, result.reset, result.reset ? !!result.olderCursor : undefined);
    return result;
  };
  const prompts = () => display.getMessages().filter(message => message.role === 'user' && message.source === 'jsonl').map(message => message.text);
  /** Until the last message is a reply to `text` and agy is idle. */
  const replied = (id: string, text: string) => until(async () => {
    const result = await read(id), last = display.getMessages().at(-1);
    return last?.role === 'assistant' && flat(prompts().at(-1) ?? '') === flat(text) && !agyRead(result)?.screen.busy ? true : undefined;
  }, `the reply to ${text.slice(0, 20)}`);
  // agy 1.5.29 lists a many-line prompt on one row (lines joined with spaces) and cuts a long one with "...".
  const lines = 'first line\nsecond line\n\nfourth line';
  const long = 'a long prompt that agy cuts in its rewind list, '.repeat(8).trim();
  try {
    const created = await backend.createSession(workspace);
    const id = created.id;
    display = new MessageDisplay(id);
    await until(async () => { const result = await read(id); return result.active && agyRead(result)?.screen.composer?.empty ? true : undefined; }, 'an idle box');
    for (const text of ['first prompt', long, lines, 'last prompt']) { await backend.sendMessage(workspace, id, text); await replied(id, text); }
    for (const [target, edited] of [['last prompt', 'edited last'], [lines, 'edited lines'], [long, 'edited long']]) {
      const all = prompts(), at = all.findIndex(text => text === target);
      assert.ok(at >= 0, `the prompt to rewind to is shown: ${target.slice(0, 20)}`);
      const pane = await read(id);
      await backend.rewindTo(workspace, id, pane.session.paneId!, pane.panePid!, all.slice(at));
      const box = agyRead(await read(id))?.screen.composer;
      assert.ok(box && !box.empty && (box.folded || flat(box.text) === flat(target)), `agy's box holds the prompt again: ${JSON.stringify(box)}`);
      await backend.sendRestored(workspace, id, edited);
      await replied(id, edited);
      assert.ok(!prompts().includes(target), 'the rewound prompt is gone');
    }
    assert.deepEqual(prompts(), ['first prompt', 'edited long']);
  } finally {
    await transport.dispose();
    await stopAgyServer(tmux);
    tmux.cleanup();
    sandbox.remove();
    await gateway.close();
    for (const [key, value] of Object.entries(saved)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
});
