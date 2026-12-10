// A renamed Antigravity CLI conversation keeps its title when its pane closes and when Lectern starts again. A new chat
// has Lectern's own id (agy names its conversation after the first message): closed, it used to come back titled
// 「新对话」 until the folder's next read, and after a restart its tab named no conversation. A scripted transport
// stands for the target: the pane, agy's summaries index, the close.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { AgyBackend, type AgyConversationMemory } from '../src/agy/backend';
import { ConversationSettingsStore } from '../src/main/conversation-settings-store';
import { quoteShell as q, type Transport } from '../src/backend/transport';
import type { Workspace } from '../src/shared/types';

const chat = '0f3c2a64-5d1e-4c8b-9a7f-2b6e1d0c9a31', conversation = '7d2e9b10-3c4a-4f5e-8a6b-1c2d3e4f5a6b';
const workspace: Workspace = { id: 'w', name: 'w', kind: 'local', cwd: '/home/user/project', agent: 'agy' };
const paneRow = ['%7', '4242', '/home/user/project', `lectern-agy-${chat.slice(0, 8)}`, 'agy', '0', chat, conversation, '/home/user/project',
  '120', '40', '0', '39', '1', '', '', '', ''].join('|~lectern~|');
const indexRow = (title: string) => ({ conversation_id: conversation, title, preview: 'hello agy', step_count: 4,
  last_modified_time: '2026-12-11 08:00:00.000000000+00:00', workspace_uris: JSON.stringify(['file:///home/user/project']), status: 'CASCADE_RUN_STATUS_IDLE' });

/** The target: a running pane of the new chat (or none), agy's index with the conversation's title. */
function target(running: boolean, title = 'Renamed title') {
  const state = { running, closed: 0 };
  const run = async (_workspace: Workspace, script: string, options: { tag?: string } = {}) => {
    const tag = options.tag ?? '', separator = /__LECTERN_AGY_[0-9a-f-]+__/.exec(script)?.[0] ?? '';
    let out = '';
    if (tag === 'agy.locate') out = '/home/user/project\0/home/user/project\0tmux 3.4\0Linux\0';
    else if (tag === 'agy.panes') out = state.running ? paneRow + '\n' : '';
    else if (tag === 'agy.close') { assert.ok(script.includes(`${q('kill-pane')} ${q('-t')} ${q('%7')}`)); state.running = false; state.closed++; }
    else if (tag === 'agy.discover') out = `${state.running ? paneRow + '\n' : ''}${separator}${JSON.stringify([indexRow(title)])}`;
    return { stdout: Buffer.from(out), stderr: Buffer.alloc(0), code: 0 };
  };
  return { state, transport: { run } as unknown as Transport };
}
const tmux = (...args: string[]) => ['tmux', ...args].map(q).join(' ');
/** What ConversationSettingsStore keeps, in memory. */
function memory(): AgyConversationMemory & { saved: Map<string, string> } {
  const saved = new Map<string, string>();
  return { saved, agyConversations: () => [...saved], async saveAgyConversation(session, value) { if (value) saved.set(session, value); else saved.delete(session); } };
}

test('agy close: the conversation comes back as the folder lists it, with the title agy has for it', async () => {
  const { state, transport } = target(true);
  const backend = new AgyBackend(transport, tmux);
  const closed = await backend.closeSession(workspace, chat, '%7', 4242);
  assert.equal(state.closed, 1);
  // Not 「新对话」: App's closeConversation puts this in the sidebar row, which the tab and the title bar name too.
  assert.deepEqual([closed?.id, closed?.title, closed?.status, closed?.path], [chat, 'Renamed title', 'history', `agy:${conversation}`]);
  // Quitting closes conversations without reading the folder again.
  const quitting = target(true);
  const reads: string[] = [];
  const counted = { run: async (...args: Parameters<Transport['run']>) => { reads.push(args[2]?.tag ?? ''); return quitting.transport.run(...args); } } as unknown as Transport;
  await new AgyBackend(counted, tmux).closeSession(workspace, chat, '%7', 4242, false, false);
  assert.ok(!reads.includes('agy.discover'), reads.join(' '));
});

test('agy: a new chat is still its conversation after a restart, once its pane is gone', async () => {
  const kept = memory();
  const before = target(true);
  await new AgyBackend(before.transport, tmux, undefined, 'agy', undefined, kept).closeSession(workspace, chat, '%7', 4242);
  assert.deepEqual([...kept.saved], [[chat, conversation]]);
  // Lectern starts again: no pane names the chat's id now.
  const after = new AgyBackend(target(false).transport, tmux, undefined, 'agy', undefined, kept);
  assert.equal(after.conversationOf(chat), conversation);
  const listed = (await after.discover(workspace)).sessions;
  assert.deepEqual(listed.map(session => [session.id, session.title, session.path]), [[chat, 'Renamed title', `agy:${conversation}`]]);
});

test('the settings store keeps the conversations agy named for new chats, and forgets one on request', async t => {
  const root = await mkdtemp(join(tmpdir(), 'lectern-agy-conversations-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = new ConversationSettingsStore(root);
  await store.load();
  const other = '11111111-2222-4333-8444-555555555555';
  await Promise.all([store.saveAgyConversation(chat, conversation), store.saveAgyConversation(other, conversation), store.save({ kind: 'local' }, chat, '~/agy.json')]);
  await store.saveAgyConversation(other, undefined);
  const restored = new ConversationSettingsStore(root);
  await restored.load();
  assert.deepEqual(restored.agyConversations(), [[chat, conversation]]);
  assert.deepEqual(restored.get({ kind: 'local' }, chat), { settingsFile: '~/agy.json' });
  // Only ids: anything else in the file is left out.
  const file = join(root, 'conversation-settings.json'), text = JSON.parse(await readFile(file, 'utf8'));
  Object.assign(text.agyConversations, { [other]: '--evil', 'not-an-id': conversation });
  await writeFile(file, JSON.stringify(text));
  const odd = new ConversationSettingsStore(root);
  await odd.load();
  assert.deepEqual(odd.agyConversations(), [[chat, conversation]]);
});
