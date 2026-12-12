// A real agy (sandbox HOME, loopback fake gateway, private tmux) driven by AgyBackend: start, send (a long prompt with
// tabs and blank lines too), permission, a written-in answer, stop, queue, close and resume, a model switch, /btw and
// /clear. Each runs twice: on this machine, and with a round trip before every command as over SSH (every key Lectern
// sends has to work there too). Skipped where agy is not installed.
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
import { agySandbox, askBeforeTools, findAgy, stopAgyServer } from '../scripts/agy-matrix/sandbox.mjs';
import { agyPermissionScreen } from '../src/agy/screen';

const agy = findAgy();
const plans = {
  TOOL_RUN: [{ chunks: [{ text: 'Running it.' }], calls: [{ name: 'run_command', args: { CommandLine: 'echo from-tool', toolSummary: 'Say hi', WaitMsBeforeAsync: 10000 } }] }, { text: 'Command done.' }],
  HOLD: [{ chunks: [{ text: 'Starting a slow reply…\n' }, { text: 'still going\n', delay: 30000 }] }],
  // Long enough that a message queued during it (several commands, 250 ms each in the slow-link run, on a slow macOS
  // runner) still finds it running: at 2.5 s the reply had ended and the message went out at once, no queued row.
  SLOW: [{ chunks: [{ text: 'slow one\n' }, { text: 'slow two', delay: 8000 }] }],
  PICK: [{ calls: [{ name: 'ask_question', args: { questions: [{ question: 'Which color?', options: ['Blue', 'Green'] }] } }] }, { text: 'Got it.' }],
};
// Longer than agy keeps a field in its transcript (about 4 KB: the middle comes back from its database), with tabs, a
// blank line and wide characters; agy's box folds a paste this long.
const LONG = [...Array.from({ length: 56 }, (_, line) => `第 ${line} 行\tcolumn\t${'一段很长的文字，'.repeat(6)}`), '', 'END-OF-LONG'].join('\n');
const until = async <T>(read: () => Promise<T | undefined>, what: string, timeoutMs = 20000): Promise<T> => {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (value !== undefined) return value;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await new Promise(resolve => setTimeout(resolve, 250));
  }
};

for (const latency of [0, ROUND_TRIP_MS]) test(`agy backend: a real agy behind the fake gateway${latency ? `, ${latency} ms before each command as over SSH` : ''}`,
  { skip: !agy && 'agy is not installed', timeout: 300000 }, async () => {
  const gateway = await startGateway({ plans, extraModels: 20 });
  const sandbox = agySandbox({ gatewayPort: gateway.port });
  const saved = Object.fromEntries(Object.keys(sandbox.env).map(key => [key, process.env[key]]));
  Object.assign(process.env, sandbox.env);
  const socket = latency ? 'agybackendlag' : 'agybackend';
  const tmux = isolateTmux(socket);
  const transport = new Transport(undefined, {});
  const backend = new AgyBackend(slowLink(transport, latency), (...args) => ['tmux', '-L', socket, ...args].map(q).join(' '), socket, agy!);
  const folder = sandbox.folder('project');
  sandbox.trust([folder.path]);
  const workspace: Workspace = { id: 'agy-folder', name: 'project', kind: 'local', cwd: folder.path, agent: 'agy' };
  let display = new MessageDisplay('');
  const read = async (id: string) => {
    const result = await backend.readSession(workspace, id);
    display.ingestJsonl(result.jsonl, result.reset, result.reset ? !!result.olderCursor : undefined);
    return result;
  };
  const replies = () => display.getMessages().filter(message => message.role === 'assistant').map(message => message.text);
  try {
    const created = await backend.createSession(workspace);
    assert.ok(created.paneId);
    const id = created.id;
    display = new MessageDisplay(id);
    // agy may still be drawing right after the box first showed: wait for an idle, empty box.
    let seen = '';
    const idle = await until(async () => {
      const result = await read(id);
      seen = result.terminalFrame?.ansi.replace(/\x1b\[[0-9;:]*m/g, '') ?? '(no frame)';
      return result.active && agyRead(result)?.screen.composer?.empty ? result : undefined;
    }, 'an idle box').catch(error => { throw new Error(`${error.message}; the pane showed:\n${seen}`); });
    assert.equal(idle.nativeStatus, 'idle');
    // The first message names the conversation; the session keeps the new chat's id.
    await backend.sendMessage(workspace, id, 'hello agy');
    await until(async () => (await read(id), replies().includes('REPLY to: hello agy') || undefined), 'the first reply');
    const conversation = backend.conversationOf(id);
    assert.ok(conversation && conversation !== id);
    const listed = (await backend.discover(workspace)).sessions.find(session => session.id === id);
    assert.equal(listed?.path, `agy:${conversation}`);
    assert.equal(display.getMessages().filter(message => message.role === 'user').at(-1)?.text, 'hello agy');
    // A long prompt (agy folds it in its box and cuts it in its transcript) goes out whole and shows as sent, once.
    await backend.sendMessage(workspace, id, LONG);
    await until(async () => (await read(id), replies().some(text => text.startsWith('REPLY to: 第 0 行')) || undefined), 'the reply to the long prompt');
    const prompts = () => display.getMessages().filter(message => message.role === 'user').map(message => message.text);
    assert.deepEqual(prompts().slice(-1), [LONG]);
    assert.ok(gateway.requests.some(request => request.request === LONG), 'agy sent it whole, tabs and all');
    // A tool's permission dialog: the card's first choice runs it. agy 1.5.29's auto mode no longer asks: its default mode does.
    await askBeforeTools((...args) => tmux.tmux(...args), created.paneId!);
    await backend.sendMessage(workspace, id, 'TOOL_RUN now');
    const dialog = await until(async () => agyRead(await read(id))?.screen.dialog, 'the permission dialog');
    assert.equal(dialog.kind, 'command');
    assert.equal((await backend.discover(workspace)).sessions.find(session => session.id === id)?.status, 'waiting');
    const pane = (await read(id));
    // One round trip a key; the driver saw the dialog close (the card can go before the next poll).
    assert.equal(await backend.answerPermission(workspace, id, pane.session.paneId!, pane.panePid!, agyPermissionScreen(dialog), { kind: 'choose', number: 1 }), true);
    await until(async () => (await read(id), replies().some(text => text.includes('Command done.')) || undefined), 'the tool reply');
    const bash = display.getMessages().flatMap(message => message.tools).find(tool => tool.name === 'Bash');
    assert.match(bash?.result ?? '', /from-tool/);
    // A question, answered with a written-in answer from its card: one round trip a key there too.
    await until(async () => agyRead(await read(id))?.screen.composer?.empty || undefined, 'an idle box before the question');
    await backend.sendMessage(workspace, id, 'PICK one');
    const question = await until(async () => agyRead(await read(id))?.screen.dialog, 'the question');
    const card = agyPermissionScreen(question), writeIn = card.options.find(option => option.writeIn)!;
    const asking = await read(id);
    await backend.answerPermission(workspace, id, asking.session.paneId!, asking.panePid!, card, { kind: 'write', number: writeIn.number, text: 'Purple with dots' });
    await until(async () => (await read(id), replies().some(text => text.includes('Got it.')) || undefined), 'the answer');
    assert.ok(display.getMessages().flatMap(message => message.tools).some(tool => /Purple with dots/.test(tool.result ?? '')));
    // Stop: Esc ends the reply; agy keeps what had streamed and Lectern shows it interrupted.
    await backend.sendMessage(workspace, id, 'HOLD please');
    const busy = await until(async () => { const r = await read(id); return agyRead(r)?.screen.busy && agyRead(r)?.lastTurn?.text.includes('Starting a slow reply') ? r : undefined; }, 'the slow reply');
    assert.equal(busy.nativeStatus, 'busy');
    assert.equal((await backend.discover(workspace)).sessions.find(session => session.id === id)?.status, 'working');
    await backend.turnAction(workspace, id, busy.session.paneId!, busy.panePid!, { kind: 'stop' });
    await until(async () => (await read(id), display.getMessages().filter(message => message.role === 'assistant').at(-1)?.interrupted || undefined), 'the interruption');
    // A message sent during a reply waits in agy's queue and goes out after it.
    await backend.sendMessage(workspace, id, 'SLOW one');
    await until(async () => agyRead(await read(id))?.screen.busy, 'the second slow reply');
    const queued = await read(id);
    await backend.turnAction(workspace, id, queued.session.paneId!, queued.panePid!, { kind: 'queue', text: 'after the slow one' });
    // agy draws the queued row on its next frame after the Enter, which a read right away can miss (seen on CI).
    const waiting = await until(async () => { const rows = agyRead(await read(id))?.screen.queued; return rows?.length ? rows : undefined; }, 'the queued row');
    assert.deepEqual(waiting, ['after the slow one']);
    await until(async () => (await read(id), replies().includes('REPLY to: after the slow one') || undefined), 'the queued reply');
    assert.ok(replies().includes('slow one\nslow two'));
    // Closed: the conversation stays listed under the new chat's id, as history, and resumes from there.
    const last = await read(id);
    // It comes back as listed, with agy's title (not 「新对话」: the chat shows that in its row, tab and title bar).
    const closed = await backend.closeSession(workspace, id, last.session.paneId!, last.panePid!);
    assert.deepEqual([closed?.id, closed?.title, closed?.status], [id, 'Fake title', 'history']);
    const saved = (await backend.discover(workspace)).sessions.find(session => session.id === id);
    assert.equal(saved?.status, 'history');
    assert.equal(saved?.title, 'Fake title');
    const resumed = await backend.resumeSession(workspace, id);
    assert.ok(resumed.paneId);
    backend.resetRead(workspace.id, id);
    display = new MessageDisplay(id);
    const again = await read(id);
    assert.equal(again.active, true);
    assert.ok(replies().includes('REPLY to: hello agy'));
    // The catalog lists the gateway's models and the default; efforts are given at launch only (agy does not adjust
    // a gateway model's mid-conversation), and models agy doesn't know have no default level.
    const catalog = await backend.modelCatalog(workspace);
    assert.equal(catalog.gateway, true);
    assert.deepEqual(catalog.models.slice(0, 3).map(model => [model.value, model.label, model.efforts.join(','), model.defaultEffort]),
      [['gemini-fake', 'Fake Model', 'low,medium,high', undefined], ['gemini-other', 'Other Model', 'low,medium,high', undefined], ['gemini-m1', 'Model Number 1', 'low,medium,high', undefined]]);
    assert.equal(catalog.models.length, 22);
    assert.deepEqual(catalog.defaults, { settingModel: 'gemini-fake', model: 'gemini-fake' });
    await until(async () => agyRead(await read(id))?.screen.composer?.empty || undefined, 'an idle box');
    // The running session's model, switched by agy's /model <id> (far down a list that would scroll in its panel).
    await backend.switchSetting(workspace, id, again.panePid, 'model', 'gemini-m17', 'Model Number 17');
    assert.equal((await read(id)).statusLine?.modelName, 'Model Number 17');
    await until(async () => agyRead(await read(id))?.screen.composer?.empty || undefined, 'an idle box after the switch');
    await backend.switchSetting(workspace, id, again.panePid, 'model', 'gemini-other', 'Other Model');
    assert.equal((await read(id)).statusLine?.modelName, 'Other Model');
    // agy saved the switch as the default of new sessions.
    assert.equal((await backend.modelCatalog(workspace)).defaults.settingModel, 'gemini-other');
    // Neither command is a prompt in the conversation.
    assert.ok(!display.getMessages().some(message => message.role === 'user' && /^\/(model|effort)\b/.test(message.text)));
    // A side question: answered above the box, read, dismissed; nothing typed stays behind.
    const asked = await read(id);
    assert.deepEqual(await backend.askBtw(workspace, id, asked.session.paneId!, asked.panePid!, 'what is two plus two'), ['REPLY to: what is two plus two']);
    await until(async () => agyRead(await read(id))?.screen.composer?.empty || undefined, 'the box after /btw');
    await backend.sendMessage(workspace, id, 'after resume');
    await until(async () => (await read(id), replies().includes('REPLY to: after resume') || undefined), 'a reply after resuming');
    // /clear: agy goes on in the same pane with a conversation of its own, listed on its own; this one (the new chat's
    // id) is history, with its title and transcript.
    const clearing = await read(id);
    await backend.sendMessage(workspace, id, '/clear');
    const cleared = await until(async () => { const r = await read(id); return r.active ? undefined : r; }, 'the pane gone on to another conversation');
    assert.equal(cleared.session.status, 'history');
    assert.equal(backend.conversationOf(id), conversation, 'the chat is still its conversation');
    const listing = (await backend.discover(workspace)).sessions;
    const after = listing.find(session => session.paneId === clearing.session.paneId);
    assert.ok(after && after.id !== id && after.id !== conversation && after.status !== 'history', JSON.stringify(listing));
    assert.deepEqual(listing.filter(session => session.path === `agy:${conversation}`).map(session => [session.id, session.status, session.title]),
      [[id, 'history', 'Fake title']]);
    // Read afresh (a tab opened again), it is the whole conversation; the new one takes a message in that pane.
    backend.resetRead(workspace.id, id);
    display = new MessageDisplay(id);
    await read(id);
    assert.ok(replies().includes('REPLY to: hello agy') && replies().includes('REPLY to: after resume'));
    display = new MessageDisplay(after.id);
    await until(async () => agyRead(await read(after.id))?.screen.composer?.empty || undefined, 'an idle box after /clear');
    await backend.sendMessage(workspace, after.id, 'after clear');
    await until(async () => (await read(after.id), replies().includes('REPLY to: after clear') || undefined), 'a reply after /clear');
    assert.ok(!replies().includes('REPLY to: hello agy'), 'a conversation of its own');
  } finally {
    await transport.dispose();
    // agy writes its caches as it quits: the sandbox goes once it has.
    await stopAgyServer(tmux);
    tmux.cleanup();
    sandbox.remove();
    await gateway.close();
    for (const [key, value] of Object.entries(saved)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
});
