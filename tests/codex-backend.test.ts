// A real Codex CLI (sandbox CODEX_HOME, loopback fake service, private tmux) driven by CodexBackend: start, send, read
// the reply, stop, queue, close, discover and resume. Skipped where codex is not installed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Transport, quoteShell as q } from '../src/backend/transport';
import { CodexBackend } from '../src/codex/backend';
import { codexRead } from '../src/codex/adapter';
import { MessageDisplay } from '../src/core/message-display';
import type { ReadResult } from '../src/backend';
import type { Workspace } from '../src/shared/types';
import { DEMO_PLANS } from '../scripts/codex-matrix/plans.mjs';
import { codexWorld, skipWithoutCodex, until } from './helpers/codex-sandbox';

const plans = {
  ...DEMO_PLANS,
  hold: [{ chunks: [{ text: 'Starting a slow reply.\n' }, { text: 'still going\n', delay: 30_000 }] }],
  long: [{ chunks: Array.from({ length: 8 }, (_, i) => ({ text: `step ${i + 1}\n`, delay: 600 })) }],
};

/** The backend with the world's private tmux server, a workspace for the sandbox's trusted folder, a display it feeds. */
function harness(world: Awaited<ReturnType<typeof codexWorld>>, transport: Transport, label: string) {
  const memory = new Map<string, string>();
  const backend = new CodexBackend(transport, (...args) => ['tmux', '-L', label, ...args].map(q).join(' '), world.sandbox.binary, undefined,
    { codexConversations: () => memory, saveCodexConversation: async (session, thread) => { if (thread) memory.set(session, thread); else memory.delete(session); } });
  const workspace: Workspace = { id: 'codex-folder', name: 'work', kind: 'local', cwd: world.sandbox.work, agent: 'codex' };
  let display = new MessageDisplay('');
  const read = async (id: string): Promise<ReadResult> => {
    const result = await backend.readSession(workspace, id);
    display.ingestJsonl(result.jsonl, result.reset, result.reset ? !!result.olderCursor : undefined);
    return result;
  };
  /** A reply came after the prompt `text` (the fake answers a prompt with no plan of its own by the last plan's end). */
  const answered = (text: string) => {
    const all = display.getMessages();
    let at = all.length - 1;
    while (at >= 0 && !(all[at].role === 'user' && all[at].text === text)) at--;
    return at >= 0 && all.slice(at + 1).some(message => message.role === 'assistant' && message.source === 'jsonl') || undefined;
  };
  return { backend, workspace, memory, read, answered, reset: (id: string) => { display = new MessageDisplay(id); backend.resetRead(workspace.id, id); },
    messages: () => display.getMessages(), replies: () => display.getMessages().filter(message => message.role === 'assistant').map(message => message.text) };
}
const idleBox = (result: ReadResult) => result.active && codexRead(result)?.screen.composer?.empty && !codexRead(result)?.screen.busy ? result : undefined;

test('codex backend: a real Codex CLI behind the fake service', { skip: skipWithoutCodex, timeout: 300_000 }, async () => {
  const world = await codexWorld({ tmux: 'cxbackend', fake: { plans } });
  const transport = new Transport(undefined, {});
  const { backend, workspace, memory, read, reset, messages, replies, answered } = harness(world, transport, 'cxbackend');
  /** The box idle and empty (idleBox); timed out, the error shows the pane as last read (a macOS CI run timed out once). */
  const idleRead = async (id: string, what: string) => {
    let last: ReadResult | undefined;
    try { return await until(async () => idleBox(last = await read(id)), what); } catch (error) {
      const shown = last && codexRead(last);
      throw new Error(`${(error as Error).message}; status ${last?.session.status}, busy ${JSON.stringify(shown?.screen.busy)}, `
        + `box ${JSON.stringify(shown?.screen.composer?.text)}; the pane:\n${shown?.display ?? '(none)'}`);
    }
  };
  try {
    // A new chat: Lectern's id, the thread Codex's status line names at once (before any message), remembered.
    const created = await backend.createSession(workspace);
    assert.ok(created.paneId);
    const id = created.id;
    reset(id);
    const idle = await idleRead(id, 'an idle box');
    assert.equal(idle.nativeStatus, 'idle');
    // Codex draws its status line's thread id a moment after the box (a slow macOS runner read the box first).
    const thread = await until(async () => (await read(id), backend.threadOf(id)), 'the thread on the status line');
    assert.ok(thread && thread !== id && /^[0-9a-f-]{36}$/.test(thread));
    assert.equal(memory.get(id), thread);
    assert.equal(codexRead(idle)?.threadId, thread);
    assert.equal(idle.statusLine?.modelName, 'Fake Model');
    // The first message and its reply, read from the rollout.
    await backend.sendMessage(workspace, id, 'hello codex');
    await until(async () => (await read(id), replies().includes('REPLY to: hello codex') || undefined), 'the first reply');
    assert.equal(messages().filter(message => message.role === 'user').at(-1)?.text, 'hello codex');
    const listed = await until(async () => (await backend.discover(workspace)).sessions.find(session => session.id === id && session.title === 'Fake title'), 'the title');
    assert.deepEqual([listed.path, listed.status, listed.paneId], [`codex:${thread}`, 'idle', created.paneId]);
    // The machine's model list (models.ts), then this session's level and model switched with /model (settings.ts).
    const catalog = await backend.modelCatalog(workspace);
    assert.ok(['gpt-fake', 'gpt-fake-mini'].every(model => catalog.models.some(row => row.value === model)), JSON.stringify(catalog.models.map(row => row.value)));
    const before = await idleRead(id, 'idle before switching');
    assert.equal(before.statusLine?.modelId, 'gpt-fake');
    await backend.switchSetting(workspace, id, before.panePid, 'effort', 'high', 'High');
    assert.equal(codexRead(await read(id))?.screen.statusLine?.reasoning, 'high');
    await idleRead(id, 'idle after the first switch');
    await backend.switchSetting(workspace, id, before.panePid, 'model', 'gpt-fake-mini', 'Fake Mini');
    const switched = await until(async () => { const result = await read(id); return result.statusLine?.modelId === 'gpt-fake-mini' ? result : undefined; }, 'the new model');
    assert.equal(switched.statusLine?.modelName, 'Fake Mini');
    assert.ok(!messages().some(message => message.role === 'user' && message.text.startsWith('/model')), 'the switches are no prompts');
    await idleRead(id, 'idle after switching');
    // `!` runs a shell command in Codex's shell mode, as in Claude Code (a turn of its own, no model request); text Codex
    // would read as an unknown command or a mention list goes as a prompt.
    const asked = world.fake.requests.length;
    await backend.sendMessage(workspace, id, '!echo shell-from-lectern');
    await until(async () => (await read(id), messages().some(message => message.shell?.command === 'echo shell-from-lectern' && message.shell.stdout === 'shell-from-lectern\n') || undefined), 'the shell command');
    assert.equal(world.fake.requests.filter(request => request.kind === 'main').length, world.fake.requests.slice(0, asked).filter(request => request.kind === 'main').length, 'no model request');
    await idleRead(id, 'idle again');
    await backend.sendMessage(workspace, id, '/tmp/notes is where I keep @README');
    await until(async () => (await read(id), replies().includes('REPLY to: /tmp/notes is where I keep @README') || undefined), 'the slash prompt');
    // A long paste folds in the box ("[Pasted Content N chars]") and goes out whole.
    await idleRead(id, 'idle before the long paste');
    const long = `${'long line of text '.repeat(40)}\n${'second part '.repeat(40)}`.trim();
    await backend.sendMessage(workspace, id, long);
    await until(async () => (await read(id), messages().some(message => message.role === 'user' && message.text.replace(/\s+/g, ' ') === long.replace(/\s+/g, ' ')) || undefined), 'the long prompt');
    // Stop: Esc ends the reply; what had streamed stays, shown interrupted.
    await idleRead(id, 'idle before the hold');
    await backend.sendMessage(workspace, id, 'hold please cx:hold');
    const busy = await until(async () => { const result = await read(id); return codexRead(result)?.screen.busy && codexRead(result)?.lastTurn?.text.includes('Starting a slow reply') ? result : undefined; }, 'the slow reply');
    assert.equal(busy.nativeStatus, 'busy');
    assert.equal((await backend.discover(workspace)).sessions.find(session => session.id === id)?.status, 'working');
    await backend.turnAction(workspace, id, busy.session.paneId!, busy.panePid!, { kind: 'stop' });
    await until(async () => (await read(id), messages().filter(message => message.role === 'assistant').at(-1)?.interrupted || undefined), 'the interruption');
    // A message sent during a reply waits in Codex's queue (Tab) and goes in as a turn of its own after it.
    await idleRead(id, 'idle before the queue');
    await backend.sendMessage(workspace, id, 'long one cx:long');
    const running = await until(async () => { const result = await read(id); return codexRead(result)?.screen.busy ? result : undefined; }, 'the long reply');
    await backend.turnAction(workspace, id, running.session.paneId!, running.panePid!, { kind: 'queue', text: 'after the long one' });
    const waiting = await until(async () => { const rows = codexRead(await read(id))?.screen.pending?.queued; return rows?.length ? rows.map(row => row.text) : undefined; }, 'the queued row');
    assert.deepEqual(waiting, ['after the long one']);
    await until(async () => (await read(id), answered('after the long one')), 'the queued reply', 40_000);
    assert.ok(replies().some(text => text.includes('step 8')));
    // Closed with /quit: the conversation stays listed under the new chat's id, as history, with Codex's title.
    const last = await idleRead(id, 'idle before closing');
    const closed = await backend.closeSession(workspace, id, last.session.paneId!, last.panePid!);
    assert.deepEqual([closed?.id, closed?.title, closed?.status], [id, 'Fake title', 'history']);
    assert.ok(!(await backend.discover(workspace)).sessions.find(session => session.id === id)?.paneId);
    // A backend started again (Lectern restarted) still knows the chat's thread from what it saved.
    const restarted = new CodexBackend(transport, (...args) => ['tmux', '-L', 'cxbackend', ...args].map(q).join(' '), world.sandbox.binary, undefined,
      { codexConversations: () => memory, saveCodexConversation: async () => {} });
    assert.equal(restarted.threadOf(id), thread);
    const saved = (await restarted.discover(workspace)).sessions.find(session => session.id === id);
    assert.deepEqual([saved?.status, saved?.title, saved?.path], ['history', 'Fake title', `codex:${thread}`]);
    // History reads without a pane, then resumes in a new one (`codex resume <thread>`) with the same records.
    reset(id);
    const history = await read(id);
    assert.equal(history.active, false);
    assert.ok(replies().includes('REPLY to: hello codex'));
    const resumed = await backend.resumeSession(workspace, id);
    assert.ok(resumed.paneId);
    reset(id);
    await idleRead(id, 'the resumed box');
    assert.ok(answered('after the long one'));
    await backend.sendMessage(workspace, id, 'after resume');
    await until(async () => (await read(id), answered('after resume')), 'a reply after resuming');
    // "Discover conversations": the work folder with its thread; a folder that is not scanned lists only what Lectern knows.
    const scan = await backend.scanHistory({ kind: 'local' });
    assert.deepEqual(scan.projects.map(project => [project.cwd, project.sessionCount, project.exists]), [[world.sandbox.work, 1, true]]);
    assert.equal((await backend.discover({ ...workspace, historyScan: false })).sessions.filter(session => session.id === id).length, 1);
  } finally {
    await transport.dispose();
    assert.deepEqual(await world.cleanup(), []);
  }
});
