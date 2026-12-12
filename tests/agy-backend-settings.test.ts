// A real agy (sandbox HOME, loopback fake gateway, private tmux) through Backend and the settings store Lectern keeps
// on disk: a new chat started with a settings file keeps it, under its own id and the conversation agy names; after
// Lectern starts again its resume runs agy with the file again; /clear and /fork go on with the file the process
// started with, and /fork's original resumes with it too. Skipped where agy is not installed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { agyRead } from '../src/agy/adapter';
import { Backend, type ReadResult } from '../src/backend';
import { quoteShell as q } from '../src/backend/transport';
import { MessageDisplay } from '../src/core/message-display';
import { ConversationSettingsStore } from '../src/main/conversation-settings-store';
import type { Workspace } from '../src/shared/types';
import { isolateTmux } from './helpers/private-tmux';
import { startGateway } from '../scripts/agy-matrix/fake-gateway.mjs';
import { agySandbox, findAgy, stopAgyServer } from '../scripts/agy-matrix/sandbox.mjs';

const agy = findAgy();
const until = async <T>(read: () => Promise<T | undefined>, what: string, timeoutMs = 30000): Promise<T> => {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (value !== undefined) return value;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await new Promise(resolve => setTimeout(resolve, 250));
  }
};
/** agy's command line in a pane (its shell execs agy). */
const PRIVATE_COPY = /(^|\s)--settings[ =]\S*\/lectern-settings-\d+\/[0-9a-f-]{36}\.json(\s|$)/;

test('agy backend: a new chat\'s settings file is kept for resumes after a restart, /clear and /fork', { skip: !agy && 'agy is not installed', timeout: 300000 }, async () => {
  const gateway = await startGateway({ plans: {} });
  const sandbox = agySandbox({ gatewayPort: gateway.port });
  const saved = Object.fromEntries(Object.keys(sandbox.env).map(key => [key, process.env[key]]));
  Object.assign(process.env, sandbox.env);
  // agy where Backend's host check and launches look first: the sandbox HOME's ~/.local/bin.
  mkdirSync(join(sandbox.home, '.local', 'bin'), { recursive: true });
  symlinkSync(agy!, join(sandbox.home, '.local', 'bin', 'agy'));
  const socket = 'agysettings', tmux = isolateTmux(socket);
  const folder = sandbox.folder('project');
  sandbox.trust([folder.path]);
  const workspace: Workspace = { id: 'agy-settings', name: 'project', kind: 'local', cwd: folder.path, agent: 'agy' };
  const userData = join(sandbox.root, 'user-data');
  /** Lectern starting (again): the store read from disk, a new Backend. */
  const start = async () => {
    const store = new ConversationSettingsStore(userData);
    await store.load();
    return { store, backend: new Backend({ conversationSettings: store, tmuxSocket: socket, agyCommand: agy! }) };
  };
  let { store, backend } = await start();
  let display = new MessageDisplay('');
  const read = async (id: string) => {
    const result = await backend.readSession(workspace, id);
    display.ingestJsonl(result.jsonl, result.reset, result.reset ? !!result.olderCursor : undefined);
    return result;
  };
  const replies = () => display.getMessages().filter(message => message.role === 'assistant').map(message => message.text);
  const idleBox = (id: string, what: string) => until(async () => { const r = await read(id); return r.active && agyRead(r)?.screen.composer?.empty && !agyRead(r)!.screen.busy ? r : undefined; }, what);
  const modelOf = (id: string) => until(async () => (await read(id)).statusLine?.modelName, `the model of ${id}`);
  const argsOf = (result: ReadResult) => execFileSync('ps', ['-o', 'args=', '-p', String(result.panePid)], { encoding: 'utf8' }).trim();
  try {
    const file = join(folder.path, 'agy-settings.json');
    writeFileSync(file, JSON.stringify({ model: 'Other Model' }));
    const created = await backend.createSession(workspace, {}, file);
    const id = created.id;
    // Kept for the new chat, as Claude Code's and Codex CLI's are: its resumes start with it and do not ask again.
    assert.deepEqual(store.get(workspace, id), { settingsFile: file });
    display = new MessageDisplay(id);
    const first = await idleBox(id, 'an idle box');
    assert.match(argsOf(first), PRIVATE_COPY);
    await backend.sendMessage(workspace, id, 'hello agy');
    await until(async () => (await read(id), replies().includes('REPLY to: hello agy') || undefined), 'the first reply');
    assert.equal(await modelOf(id), 'Other Model');
    // agy named the conversation: the record goes with it (it is listed under that id once the chat's no longer names it).
    const conversation = agyRead(await read(id))?.conversationId;
    assert.ok(conversation && conversation !== id);
    assert.deepEqual(store.get(workspace, conversation), { settingsFile: file });

    // Closed, Lectern started again: the chat resumes with its file (agy's default model is the file's).
    const open = await read(id);
    await backend.closeSession(workspace, id, open.session.paneId!, open.panePid!);
    await backend.dispose();
    ({ store, backend } = await start());
    assert.deepEqual(store.get(workspace, id), { settingsFile: file });
    await backend.resumeSession(workspace, id);
    display = new MessageDisplay(id);
    const resumed = await idleBox(id, 'the resumed chat');
    assert.match(argsOf(resumed), PRIVATE_COPY);
    assert.equal(await modelOf(id), 'Other Model');

    // /clear: the pane goes on with a conversation of its own, and with the file its agy started with.
    await backend.sendMessage(workspace, id, '/clear');
    await until(async () => (await read(id)).active ? undefined : true, 'the pane gone on to another conversation');
    const cleared = (await backend.discover(workspace)).sessions.find(session => session.paneId === resumed.session.paneId && session.id !== id);
    assert.ok(cleared, 'the conversation after /clear is listed');
    assert.deepEqual(store.get(workspace, cleared.id), { settingsFile: file });
    display = new MessageDisplay(cleared.id);
    await idleBox(cleared.id, 'an idle box after /clear');
    await backend.sendMessage(workspace, cleared.id, 'after clear');
    await until(async () => (await read(cleared.id), replies().includes('REPLY to: after clear') || undefined), 'a reply after /clear');

    // /fork: the fork goes on in the pane with the file; the original resumes in a pane of its own with it too.
    const live = await idleBox(cleared.id, 'an idle box before the fork');
    const { original, fork } = await backend.forkSession(workspace, cleared.id, live.session.paneId!, live.panePid!);
    assert.equal(original.id, cleared.id);
    assert.deepEqual(store.get(workspace, fork.id), { settingsFile: file });
    display = new MessageDisplay(original.id);
    const beside = await idleBox(original.id, 'the resumed original');
    assert.notEqual(beside.session.paneId, fork.paneId);
    assert.match(argsOf(beside), PRIVATE_COPY);
    assert.equal(await modelOf(original.id), 'Other Model');
  } finally {
    await backend.dispose();
    // agy writes its caches as it quits: the sandbox goes once it has.
    await stopAgyServer(tmux);
    tmux.cleanup();
    sandbox.remove();
    await gateway.close();
    for (const [key, value] of Object.entries(saved)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
});
