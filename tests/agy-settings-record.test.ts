// An Antigravity CLI conversation's own settings file is kept as Claude Code's and Codex CLI's are: a new chat keeps
// what its draft chose (none too) under its own id, so resuming it later starts agy with that file again and does not
// ask again; once agy names its conversation the record goes with it too (a restart, or the chat's id no longer
// naming it after a rewind, finds it there). A scripted transport stands for the target.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { AgyBackend, type AgyConversationMemory } from '../src/agy/backend';
import { ConversationSettingsStore } from '../src/main/conversation-settings-store';
import { conversationSettingsKey } from '../src/shared/conversation-settings';
import { quoteShell as q, type Transport } from '../src/backend/transport';
import type { Workspace } from '../src/shared/types';

const chat = '0f3c2a64-5d1e-4c8b-9a7f-2b6e1d0c9a31', conversation = '7d2e9b10-3c4a-4f5e-8a6b-1c2d3e4f5a6b';
const workspace: Workspace = { id: 'w', name: 'w', kind: 'local', cwd: '/home/user/project', agent: 'agy' };
const idle = readFileSync(new URL('./fixtures/agy/screens/idle-empty.txt', import.meta.url), 'utf8');
const tmux = (...args: string[]) => ['tmux', ...args].map(q).join(' ');

/** The target for a launch: the folder, the settings file, its private copy, the pane (`started`: tmux gives one). */
function target(started = true) {
  const scripts: { tag: string; script: string }[] = [];
  const run = async (_workspace: Workspace, script: string, options: { tag?: string } = {}) => {
    const tag = options.tag ?? '';
    scripts.push({ tag, script });
    let out = '';
    if (tag === 'agy.locate') out = '/home/user/project\0/home/user/project\0tmux 3.4\0Linux\0';
    else if (tag === 'settings.file.read') out = 'o' + JSON.stringify({ model: 'Other Model' });
    else if (tag === 'settings.file.stage') out = `/tmp/lectern-settings-1000/${/[0-9a-f-]{36}\.json/.exec(script)![0]}`;
    else if (tag === 'agy.launch') out = started ? '%7\n' : 'no server\n';
    else if (tag === 'agy.startup') out = `0|agy\n\0${idle}`;
    return { stdout: Buffer.from(out), stderr: Buffer.alloc(0), code: 0 };
  };
  // environment: the PATH set-up a pane's shell gets (Transport.environment).
  return { scripts, transport: { run, environment: () => '' } as unknown as Transport };
}
/** What ConversationSettingsStore keeps, in memory. */
function memory(): AgyConversationMemory & { files: Map<string, string | null> } {
  const files = new Map<string, string | null>();
  return { files, agyConversations: () => [], async saveAgyConversation() {},
    settingsFile: (target, session) => files.get(conversationSettingsKey(target, session)),
    async saveSettingsFile(target, session, file, inherit) { const key = conversationSettingsKey(target, session); if (!inherit || !files.has(key)) files.set(key, file); } };
}

test('agy: a new chat keeps the settings file its draft chose, or none, for its resumes', async () => {
  const kept = memory();
  const withFile = target();
  const created = await new AgyBackend(withFile.transport, tmux, undefined, 'agy', undefined, kept).createSession(workspace, { id: chat }, {}, '~/agy.json');
  assert.equal(created.id, chat);
  // It started with the file (merged into a private copy, removed once agy has read it) and keeps it.
  const launch = withFile.scripts.find(item => item.tag === 'agy.launch')!.script;
  assert.match(launch, /--settings.*\/tmp\/lectern-settings-1000\/[0-9a-f-]{36}\.json/);
  assert.ok(withFile.scripts.some(item => item.tag === 'settings.file.remove'));
  assert.deepEqual([...kept.files], [[conversationSettingsKey(workspace, chat), '~/agy.json']]);
  // None chosen: kept as none (a resume does not ask for one then, as with Claude Code).
  const other = '11111111-2222-4333-8444-555555555555';
  await new AgyBackend(target().transport, tmux, undefined, 'agy', undefined, kept).createSession(workspace, { id: other });
  assert.equal(kept.files.get(conversationSettingsKey(workspace, other)), null);
  // Not started: nothing kept.
  const failed = '22222222-3333-4444-8555-666666666666';
  await assert.rejects(new AgyBackend(target(false).transport, tmux, undefined, 'agy', undefined, kept).createSession(workspace, { id: failed }, {}, '~/agy.json'));
  assert.equal(kept.files.has(conversationSettingsKey(workspace, failed)), false);
});

test('the settings store gives the conversation agy named a new chat\'s settings file too, once, never over its own', async t => {
  const root = await mkdtemp(join(tmpdir(), 'lectern-agy-settings-record-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const local = { kind: 'local' as const };
  const store = new ConversationSettingsStore(root);
  await store.load();
  await store.save(local, chat, '~/agy.json');
  await store.inherit(local, chat, conversation);
  assert.deepEqual(store.get(local, conversation), { settingsFile: '~/agy.json' });
  // Changed for the chat afterwards: the conversation keeps what it had (inherit never overwrites).
  await store.save(local, chat, null);
  await store.inherit(local, chat, conversation);
  const restored = new ConversationSettingsStore(root);
  await restored.load();
  assert.deepEqual([restored.get(local, chat), restored.get(local, conversation)], [{ settingsFile: null }, { settingsFile: '~/agy.json' }]);
  // A chat with no record (from before this was kept) gives none.
  const older = '33333333-4444-4555-8666-777777777777', named = '44444444-5555-4666-8777-888888888888';
  await restored.inherit(local, older, named);
  assert.equal(restored.get(local, named), undefined);
});
