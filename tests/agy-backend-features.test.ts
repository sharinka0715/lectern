// A real agy (sandbox HOME, loopback fake gateway, private tmux) driven by AgyBackend, for what agy has beyond
// chatting: a conversation settings file, subagents, /goal, a written-in answer, unread positions, /rename
// (running and saved) and /fork; twice, the second time with a round trip before every command as over SSH. Skipped
// where agy is not installed.
import test from 'node:test';
import { agyRead } from '../src/agy/adapter';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isolateTmux } from './helpers/private-tmux';
import { ROUND_TRIP_MS, slowLink } from './helpers/slow-link';
import { Transport, quoteShell as q } from '../src/backend/transport';
import { AgyBackend } from '../src/agy/backend';
import { agyPermissionScreen } from '../src/agy/screen';
import { MessageDisplay } from '../src/core/message-display';
import type { Workspace } from '../src/shared/types';
import { startGateway } from '../scripts/agy-matrix/fake-gateway.mjs';
import { agySandbox, findAgy, stopAgyServer } from '../scripts/agy-matrix/sandbox.mjs';

const agy = findAgy();
const subagent = (role: string, prompt: string) => ({ name: 'invoke_subagent', args: { TypeName: 'self', Role: role, Prompt: prompt } });
const plans = {
  SUBAGENT: [{ text: 'Delegating.', calls: [subagent('Greeting Helper', 'CHILDJOB say hi')] }, { text: 'Main agent done.' }],
  CHILDJOB: [{ text: 'Hi from the subagent.' }],
  WAKE: [{ text: 'Messaging.', calls: [{ name: 'send_message', args: { Recipient: '$SUBAGENT', Message: 'FOLLOWUP please' } }] }, { text: 'Sent.' }],
  FOLLOWUP: [{ text: 'Follow-up answer.' }],
  GOALX: [{ text: 'working on it' }, { text: 'all done <!-- GOAL_COMPLETE -->' }],
  PICK: [{ calls: [{ name: 'ask_question', args: { questions: [{ question: 'Which color?', options: ['Blue', 'Green'] }] } }] }, { text: 'Got it.' }],
};
const until = async <T>(read: () => Promise<T | undefined>, what: string, timeoutMs = 30000): Promise<T> => {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (value !== undefined) return value;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await new Promise(resolve => setTimeout(resolve, 250));
  }
};

for (const latency of [0, ROUND_TRIP_MS]) test(`agy backend: settings file, subagents, goal, write-in, unread, rename and fork with a real agy${latency ? `, ${latency} ms before each command as over SSH` : ''}`,
  { skip: !agy && 'agy is not installed', timeout: 300000 }, async () => {
  const gateway = await startGateway({ plans });
  const sandbox = agySandbox({ gatewayPort: gateway.port });
  const saved = Object.fromEntries(Object.keys(sandbox.env).map(key => [key, process.env[key]]));
  Object.assign(process.env, sandbox.env);
  const socket = latency ? 'agyfeatureslag' : 'agyfeatures';
  const tmux = isolateTmux(socket);
  const transport = new Transport(undefined, {});
  const backend = new AgyBackend(slowLink(transport, latency), (...args) => ['tmux', '-L', socket, ...args].map(q).join(' '), socket, agy!);
  const folder = sandbox.folder('project');
  sandbox.trust([folder.path]);
  const workspace: Workspace = { id: 'agy-features', name: 'project', kind: 'local', cwd: folder.path, agent: 'agy' };
  let display = new MessageDisplay('');
  const read = async (id: string, listSubagents = false) => {
    const result = await backend.readSession(workspace, id, true, listSubagents);
    display.ingestJsonl(result.jsonl, result.reset, result.reset ? !!result.olderCursor : undefined);
    return result;
  };
  const replies = () => display.getMessages().filter(message => message.role === 'assistant').map(message => message.text);
  const idleBox = (id: string, what: string) => until(async () => { const r = await read(id); return r.active && agyRead(r)?.screen.composer?.empty && !agyRead(r)!.screen.busy ? r : undefined; }, what);
  try {
    // A settings file: agy checks it (it refuses unknown keys); a good one starts the session with it, never saved.
    const good = join(folder.path, 'agy-settings.json'), bad = join(folder.path, 'bad-settings.json');
    writeFileSync(good, JSON.stringify({ model: 'Other Model' }));
    writeFileSync(bad, JSON.stringify({ bogusKey: 1 }));
    const refused = await backend.validateSettings(workspace, bad);
    assert.match(refused.validation.issues?.[0]?.message ?? '', /unknown setting "bogusKey"/);
    const accepted = await backend.validateSettings(workspace, good);
    assert.equal(accepted.validation.issues, undefined);
    assert.ok(accepted.catalog?.models.length);
    const created = await backend.createSession(workspace, undefined, {}, good);
    const id = created.id;
    display = new MessageDisplay(id);
    await idleBox(id, 'an idle box');
    await backend.sendMessage(workspace, id, 'hello agy');
    await until(async () => (await read(id), replies().includes('REPLY to: hello agy') || undefined), 'the first reply');
    assert.equal((await until(async () => (await read(id)).statusLine?.modelName ? (await read(id)).statusLine : undefined, 'the status line')).modelName, 'Other Model');
    assert.doesNotMatch(readFileSync(join(sandbox.home, '.gemini/antigravity-cli/settings.json'), 'utf8'), /Other Model/);

    // Unread: past a position the sidebar saw, discovery finds where the newest finished reply ends.
    const seen = (await read(id)).transcriptPosition!;
    await backend.sendMessage(workspace, id, 'one more');
    await until(async () => (await read(id), replies().includes('REPLY to: one more') || undefined), 'another reply');
    const progress = await until(async () => {
      const listed = (await backend.discover(workspace, { [id]: seen })).sessions.find(session => session.id === id)?.replyProgress;
      return listed?.completedThrough !== undefined ? listed : undefined;
    }, 'the reply progress');
    assert.equal(progress.inode, seen.inode);
    assert.ok(progress.completedThrough! > seen.offset);

    // A subagent: a background Agent bound to its own conversation, listed and read; send_message wakes it.
    await backend.sendMessage(workspace, id, 'SUBAGENT go');
    await until(async () => (await read(id), replies().some(text => text.includes('[SUBAGENT done]')) || undefined), 'the subagent finishing');
    const listing = await until(async () => { const r = await read(id, true); return r.subagents?.files.length && r.subagents.files.every(file => file.finished) ? r.subagents : undefined; }, 'the subagent listing');
    const child = listing.files[0].agentId;
    const agent = display.activity.snapshot(true).find(item => item.kind === 'agent');
    assert.equal(agent?.taskId, child);
    assert.equal(agent?.title, 'Greeting Helper');
    assert.equal(agent?.status, 'completed');
    const childView = new MessageDisplay(id, child);
    const first = await backend.readSubagent(workspace, id, child);
    childView.ingestJsonl(first.jsonl, true, !!first.olderCursor);
    assert.deepEqual(childView.getMessages().map(message => message.text), ['CHILDJOB say hi', 'Hi from the subagent.']);
    await backend.sendMessage(workspace, id, 'WAKE it');
    await until(async () => (await read(id), replies().some(text => text.includes('[WAKE done]')) || undefined), 'the woken subagent finishing');
    const more = await backend.readSubagent(workspace, id, child, first.cursor);
    childView.ingestJsonl(more.jsonl, more.reset, more.reset ? !!more.olderCursor : undefined);
    assert.deepEqual(childView.getMessages().map(message => message.text).slice(-2), ['FOLLOWUP please', 'Follow-up answer.']);
    await assert.rejects(backend.readSubagent(workspace, id, '11111111-2222-4333-8444-555555555555'), /no such subagent|没有这个子代理/);

    // /goal: agy's stop hook sends it back until the reply says the goal is complete.
    await idleBox(id, 'an idle box before the goal');
    await backend.sendMessage(workspace, id, '/goal GOALX finish');
    await until(async () => (await read(id), display.goal?.current?.status === 'met' || undefined), 'the goal met');
    assert.equal(display.goal?.current?.condition, 'GOALX finish');
    assert.ok(replies().some(text => text.includes('all done') && !text.includes('GOAL_COMPLETE')));

    // A question's "Write-in...": typed into agy's answer field from the card.
    await idleBox(id, 'an idle box before the question');
    await backend.sendMessage(workspace, id, 'PICK one');
    const question = await until(async () => agyRead(await read(id))?.screen.dialog, 'the question');
    const card = agyPermissionScreen(question);
    const writeIn = card.options.find(option => option.writeIn)!;
    const pane = await read(id);
    await backend.answerPermission(workspace, id, pane.session.paneId!, pane.panePid!, card, { kind: 'write', number: writeIn.number, text: 'Purple with dots' });
    await until(async () => (await read(id), replies().some(text => text.includes('Got it.')) || undefined), 'the answer');
    assert.ok(display.getMessages().flatMap(message => message.tools).some(tool => /Purple with dots/.test(tool.result ?? '')));

    // /rename in the running pane, then /fork: the pane goes on with the fork, the original resumes in its own pane.
    await idleBox(id, 'an idle box before renaming');
    assert.equal((await backend.renameSession(workspace, id, 'Renamed live')).title, 'Renamed live');
    // Done once agy's index has it (a moment after agy's receipt): the folder lists it at once.
    assert.equal((await backend.discover(workspace)).sessions.find(session => session.id === id)?.title, 'Renamed live');
    const live = await idleBox(id, 'an idle box before the fork');
    const { original, fork } = await backend.forkSession(workspace, id, live.session.paneId!, live.panePid!);
    assert.equal(original.id, id);
    assert.notEqual(fork.id, id);
    assert.equal(fork.paneId, live.session.paneId);
    assert.ok(original.paneId && original.paneId !== fork.paneId);
    const sessions = (await backend.discover(workspace)).sessions;
    assert.ok(sessions.find(session => session.id === fork.id)?.paneId === fork.paneId);
    assert.ok(sessions.find(session => session.id === id)?.paneId === original.paneId);

    // Pre-fork context shows in the fork right after /fork (before any post-fork message), excludes post-fork turns in
    // the original, and appends new fork turns seamlessly on top of the inherited history.
    const forkDisplay = new MessageDisplay(fork.id);
    const forkRead1 = await backend.readSession(workspace, fork.id);
    forkDisplay.ingestJsonl(forkRead1.jsonl, forkRead1.reset, !!forkRead1.olderCursor);
    assert.ok(forkDisplay.getMessages().some(m => m.role === 'user' && m.text.includes('PICK one')), 'fork shows pre-fork prompt immediately');
    assert.ok(forkDisplay.getMessages().some(m => m.role === 'assistant' && m.text.includes('Got it.')), 'fork shows pre-fork reply immediately');
    await idleBox(fork.id, 'an idle box in the fork');
    await backend.sendMessage(workspace, fork.id, 'fork follow up');
    await until(async () => {
      const next = await backend.readSession(workspace, fork.id);
      forkDisplay.ingestJsonl(next.jsonl, next.reset, next.reset ? !!next.olderCursor : undefined);
      return forkDisplay.getMessages().some(m => m.role === 'assistant' && m.text.includes('REPLY to: fork follow up')) || undefined;
    }, 'fork follow up reply');
    assert.ok(forkDisplay.getMessages().some(m => m.role === 'assistant' && m.text.includes('Got it.')), 'pre-fork reply stays after sending in fork');
    // Continuing the original after fork must not leak into a fresh read of the fork.
    await idleBox(id, 'the resumed original before post-fork turn');
    await backend.sendMessage(workspace, id, 'original only after fork');
    await until(async () => (await read(id), replies().some(text => text.includes('REPLY to: original only after fork')) || undefined), 'original post-fork reply');
    backend.resetRead(workspace.id, fork.id);
    const forkFresh = new MessageDisplay(fork.id);
    const forkRead2 = await backend.readSession(workspace, fork.id);
    forkFresh.ingestJsonl(forkRead2.jsonl, forkRead2.reset, !!forkRead2.olderCursor);
    assert.ok(forkFresh.getMessages().some(m => m.role === 'assistant' && m.text.includes('Got it.')), 'pre-fork reply survives fresh read');
    assert.ok(forkFresh.getMessages().some(m => m.role === 'assistant' && m.text.includes('REPLY to: fork follow up')), 'post-fork reply survives fresh read');
    assert.equal(forkFresh.getMessages().some(m => m.text.includes('original only after fork')), false, 'original post-fork message must not leak into fork');

    // A saved conversation: renamed in a private resumed pane, then listed with its new title.
    const resumed = await idleBox(id, 'the resumed original');
    assert.equal((await backend.closeSession(workspace, id, resumed.session.paneId!, resumed.panePid!))?.title, 'Renamed live');
    assert.equal((await backend.discover(workspace)).sessions.find(session => session.id === id)?.status, 'history');
    assert.equal((await backend.renameSession(workspace, id, 'Renamed saved')).title, 'Renamed saved');
    assert.equal((await backend.discover(workspace)).sessions.find(session => session.id === id)?.title, 'Renamed saved');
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
