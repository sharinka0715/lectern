// A real Codex CLI reached with a network round trip on every command, as over SSH (each target command waits 250 ms
// first): the sends, the queue during a reply, a stop, an approval's keys and /quit still land once and are checked.
// Skipped where codex is not installed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Transport, quoteShell as q } from '../src/backend/transport';
import { CodexBackend } from '../src/codex/backend';
import { codexRead } from '../src/codex/adapter';
import { cliScreen } from '../src/backend/cli-screen';
import { MessageDisplay } from '../src/core/message-display';
import type { ReadResult } from '../src/backend';
import type { Workspace } from '../src/shared/types';
import { DEMO_PLANS } from '../scripts/codex-matrix/plans.mjs';
import { codexWorld, skipWithoutCodex, until } from './helpers/codex-sandbox';

const ROUND_TRIP_MS = 250;
const plans = { ...DEMO_PLANS, long: [{ chunks: Array.from({ length: 10 }, (_, i) => ({ text: `step ${i + 1}\n`, delay: 700 })) }],
  hold: [{ chunks: [{ text: 'Holding on.\n' }, { text: 'never\n', delay: 60_000 }] }] };

test('codex over a slow link: send, queue, stop, an approval and /quit, each once', { skip: skipWithoutCodex, timeout: 400_000 }, async () => {
  const world = await codexWorld({ tmux: 'cxlatency', fake: { plans } });
  const transport = new Transport(undefined, {});
  const commands: string[] = [];
  const slow = new Proxy(transport, { get: (target, key) => key === 'run'
    ? async (...args: Parameters<Transport['run']>) => {
      commands.push(args[2]?.tag ?? '');
      await new Promise(resolve => setTimeout(resolve, ROUND_TRIP_MS));
      return target.run(...args);
    }
    : Reflect.get(target, key) });
  const backend = new CodexBackend(slow, (...args) => ['tmux', '-L', 'cxlatency', ...args].map(q).join(' '), world.sandbox.binary);
  const workspace: Workspace = { id: 'codex-slow', name: 'work', kind: 'local', cwd: world.sandbox.work, agent: 'codex' };
  let display = new MessageDisplay('');
  const read = async (id: string): Promise<ReadResult> => {
    const result = await backend.readSession(workspace, id);
    display.ingestJsonl(result.jsonl, result.reset, result.reset ? !!result.olderCursor : undefined);
    return result;
  };
  const prompts = () => display.getMessages().filter(message => message.role === 'user' && message.source === 'jsonl').map(message => message.text);
  const idle = (id: string) => until(async () => { const result = await read(id); return codexRead(result)?.screen.composer?.empty && !codexRead(result)?.screen.busy ? result : undefined; }, 'an idle box', 60_000);
  try {
    const { id } = await backend.createSession(workspace);
    display = new MessageDisplay(id);
    await idle(id);
    commands.length = 0;
    await backend.sendMessage(workspace, id, 'first over a slow link');
    // A redraw can require another capture. Session verification itself costs no extra round trip.
    assert.equal(commands.includes('codex.panes'), false);
    assert.deepEqual(commands.filter(tag => tag !== 'codex.capture'), ['codex.input_observe', 'codex.paste', 'codex.keys']);
    await until(async () => (await read(id), display.getMessages().some(message => message.role === 'assistant' && message.text === 'REPLY to: first over a slow link') || undefined), 'the first reply', 60_000);
    // During a reply: queued with Tab, sent after it as a turn of its own (once).
    await idle(id);
    await backend.sendMessage(workspace, id, 'long one cx:long');
    const running = await until(async () => { const result = await read(id); return codexRead(result)?.screen.busy ? result : undefined; }, 'the long reply');
    await backend.turnAction(workspace, id, running.session.paneId!, running.panePid!, { kind: 'queue', text: 'queued over a slow link' });
    await until(async () => (await read(id), prompts().includes('queued over a slow link') || undefined), 'the queued prompt', 60_000);
    // A stop right after a send (the turn may not show yet when the key goes): Esc once, the reply interrupted.
    await idle(id);
    await backend.sendMessage(workspace, id, 'hold it cx:hold');
    const holding = await until(async () => { const result = await read(id); return codexRead(result)?.screen.busy ? result : undefined; }, 'the held reply');
    await backend.turnAction(workspace, id, holding.session.paneId!, holding.panePid!, { kind: 'stop' });
    await until(async () => (await read(id), display.getMessages().filter(message => message.role === 'assistant').at(-1)?.interrupted || undefined), 'the interruption', 60_000);
    // An approval's keys, one guarded command each.
    await idle(id);
    await backend.sendMessage(workspace, id, 'touch it cx:escalate');
    const approval = await until(async () => { const result = await read(id); return cliScreen(result.cli)?.dialog() ? result : undefined; }, 'the approval', 60_000);
    // "No, and tell Codex what to do differently", two rows down: Codex refuses the command and ends the turn.
    const card = cliScreen(approval.cli)!.dialog()!, no = card.options.find(option => option.label.startsWith('No, and tell Codex'))!;
    assert.equal(no?.number, 3);
    assert.equal(await backend.answerPermission(workspace, id, approval.session.paneId!, approval.panePid!, card, { kind: 'choose', number: no.number }), true);
    await until(async () => (await read(id), display.getMessages().filter(message => message.role === 'assistant').at(-1)?.interrupted || undefined), 'the turn ended by declining', 60_000);
    // Every prompt went in once.
    assert.deepEqual(prompts(), ['first over a slow link', 'long one cx:long', 'queued over a slow link', 'hold it cx:hold', 'touch it cx:escalate']);
    const last = await idle(id);
    const closed = await backend.closeSession(workspace, id, last.session.paneId!, last.panePid!, false, false);
    assert.equal(closed?.status, 'history');
    assert.equal((await backend.runningSessions(workspace)).length, 0);
  } finally {
    await transport.dispose();
    assert.deepEqual(await world.cleanup(), []);
  }
});
