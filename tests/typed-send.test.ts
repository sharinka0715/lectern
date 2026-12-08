import { fixtureClaudeConfig } from './helpers/claude-config';
import { isolateTmux } from './helpers/private-tmux';
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Backend, quoteShell, runCommand } from '../src/backend';
import type { Workspace } from '../src/shared/types';

// A message of several lines whose first line starts with "/" is typed with that line pasted on its
// own (typed-input.ts). Claude Code 2.1.321 once lost that paste and Enter sent the other lines alone
// (CI, the matrix's multiline-idle-goal): the mock loses it on purpose (LECTERN_MOCK_DROP_SLASH_PASTES).
const TEXT = '/tmp/notes.txt is where the results go\nline two of the request\nline three, the last one';
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

async function withMock(t: { skip(message: string): void; after(fn: () => void): void }, drops: number,
  body: (backend: Backend, workspace: Workspace, root: string, capture: (pane: string) => Promise<string>) => Promise<void>,
  rehearsal?: (tag?: string) => { delayMs?: number } | undefined) {
  const previous = process.env.LECTERN_MOCK_DROP_SLASH_PASTES;
  process.env.LECTERN_MOCK_DROP_SLASH_PASTES = String(drops);
  t.after(() => { if (previous === undefined) delete process.env.LECTERN_MOCK_DROP_SLASH_PASTES; else process.env.LECTERN_MOCK_DROP_SLASH_PASTES = previous; });
  const root = await realpath(await mkdtemp(join(tmpdir(), 'lectern-typed-')));
  const workspace: Workspace = { id: 'typed-' + randomUUID().slice(0, 6), name: 'Typed', kind: 'local', cwd: root };
  fixtureClaudeConfig(join(root, 'config'));
  const socket = 'typed-' + randomUUID().slice(0, 8);
  const privateServer = isolateTmux(socket);
  const backend = new Backend({ tmuxSocket: socket, rehearsal, claudeCommand: process.execPath, claudeArgs: [resolve('scripts/mock-claude.mjs'), '--fixture-config', join(root, 'config')] });
  try {
    try { await runCommand(workspace, 'command -v tmux'); } catch { t.skip('tmux unavailable'); return; }
    const capture = async (pane: string) => (await runCommand(workspace, ['tmux', ...privateServer.args('capture-pane', '-p', '-t', pane)].map(quoteShell).join(' '))).stdout.toString();
    await body(backend, workspace, root, capture);
  } finally {
    await backend.dispose();
    privateServer.cleanup();
    await rm(root, { recursive: true, force: true });
  }
}

/** The prompts the mock received (its transcript's user records). */
function prompts(root: string): string[] {
  const projects = join(root, 'config', 'projects'), found: string[] = [];
  for (const dir of readdirSync(projects, { withFileTypes: true }).filter(entry => entry.isDirectory()))
    for (const name of readdirSync(join(projects, dir.name)).filter(name => name.endsWith('.jsonl')))
      for (const line of readFileSync(join(projects, dir.name, name), 'utf8').split('\n').filter(Boolean)) {
        const record = JSON.parse(line);
        const content = record.type === 'user' ? record.message?.content : undefined;
        if (Array.isArray(content)) found.push(...content.filter((block: { type?: string }) => block.type === 'text').map((block: { text: string }) => block.text));
      }
  return found;
}

async function ready(backend: Backend, workspace: Workspace, capture: (pane: string) => Promise<string>) {
  const session = await backend.createSession(workspace), paneId = session.paneId!;
  for (let i = 0; i < 80 && !(await capture(paneId)).includes('shortcuts'); i++) await pause(25);
  return { session, paneId };
}

test('a first line that did not land is pasted again before the other lines: the message goes whole', { skip: process.platform === 'win32', timeout: 30_000 }, async t => {
  await withMock(t, 1, async (backend, workspace, root, capture) => {
    const { session } = await ready(backend, workspace, capture);
    await backend.sendMessage(workspace, session.id, TEXT);
    for (let i = 0; i < 80 && !prompts(root).length; i++) await pause(50);
    assert.deepEqual(prompts(root), [TEXT]);
  });
});

test('a box that never holds the whole message: Enter is not pressed, the box is cleared and nothing is sent', { skip: process.platform === 'win32', timeout: 30_000 }, async t => {
  await withMock(t, 99, async (backend, workspace, root, capture) => {
    const { session, paneId } = await ready(backend, workspace, capture);
    await assert.rejects(backend.sendMessage(workspace, session.id, TEXT), /没有完整收到这条消息，没有发送，输入框已清空/);
    await pause(300);
    assert.deepEqual(prompts(root), [], 'the mock got no prompt');
    assert.match(await capture(paneId), /^❯ *$/m, 'its input box is empty again');
    // Without a lost paste the same message goes as typed.
    process.env.LECTERN_MOCK_DROP_SLASH_PASTES = '0';
  });
});

test('part of the message in the box (a pasted line lost further down): cleared with Ctrl+C, nothing sent', { skip: process.platform === 'win32', timeout: 30_000 }, async t => {
  // The second line holds a tab, so it is pasted on its own; starting with "/", the mock loses it.
  const text = 'Please look at these settings\n/opt/app.conf\tvalue=1\nand tell me what changed';
  await withMock(t, 99, async (backend, workspace, root, capture) => {
    const { session, paneId } = await ready(backend, workspace, capture);
    await assert.rejects(backend.sendMessage(workspace, session.id, text), /没有完整收到这条消息，没有发送，输入框已清空/);
    await pause(300);
    assert.deepEqual(prompts(root), []);
    assert.match(await capture(paneId), /^❯ *$/m);
  });
});

// During a reply (and when sending a prompt a stop or rewind put back) the text goes through the turn
// driver's pasteForTurn, which waits for its first line the same way (the matrix's multiline-rewind-goal
// on 2.1.300 left the other lines in the box without it).
const GOAL = '/goal Finish tonight\n1. run the evaluation\n2. start the training';
async function heldReply(backend: Backend, workspace: Workspace, root: string, capture: (pane: string) => Promise<string>) {
  const { session, paneId } = await ready(backend, workspace, capture);
  await backend.sendMessage(workspace, session.id, 'Hold this reply mock-hold');
  for (let i = 0; i < 200 && !/esc to interrupt/u.test(await capture(paneId)); i++) await pause(25);
  const { panePid } = await backend.readSession(workspace, session.id, true);
  return { session, paneId, pid: panePid!, release: () => writeFile(join(root, 'config', 'mock-release'), '') };
}

test('a /goal of several lines during a reply: a lost first line is pasted again before the others', { skip: process.platform === 'win32', timeout: 30_000 }, async t => {
  await withMock(t, 1, async (backend, workspace, root, capture) => {
    const { session, paneId, pid, release } = await heldReply(backend, workspace, root, capture);
    await backend.turnAction(workspace, session.id, paneId, pid, { kind: 'command', text: GOAL });
    await release();
  });
});

test('a /goal whose first line never lands during a reply: the other lines are not typed, nothing is left in the box', { skip: process.platform === 'win32', timeout: 30_000 }, async t => {
  await withMock(t, 99, async (backend, workspace, root, capture) => {
    const { session, paneId, pid, release } = await heldReply(backend, workspace, root, capture);
    await assert.rejects(backend.turnAction(workspace, session.id, paneId, pid, { kind: 'command', text: GOAL }), /没有完整收到这条消息，没有发送，输入框已清空/);
    const screen = await capture(paneId);
    assert.doesNotMatch(screen, /run the evaluation|start the training/u, 'no line of it in the box');
    assert.match(screen, /esc to interrupt/u, 'the reply goes on');
    await release();
  });
});

test('a /goal during a reply that ends after its first line: the refused rest is typed again on the new frame', { skip: process.platform === 'win32', timeout: 30_000 }, async t => {
  // The mock keeps a session record from the start (LECTERN_MOCK_PRESENCE), which every key is bound to.
  for (const [key, value] of [['LECTERN_MOCK_RECORD_AFTER_SLASH_PASTE', '1'], ['LECTERN_MOCK_PRESENCE', '1']]) {
    const previous = process.env[key];
    process.env[key] = value;
    t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous; });
  }
  // Each guarded key reaches the target 300 ms after the record it is bound to was read, so the
  // rewrites refuse the first try of the rest for certain.
  await withMock(t, 0, async (backend, workspace, root, capture) => {
    const { session, paneId, pid, release } = await heldReply(backend, workspace, root, capture);
    await backend.turnAction(workspace, session.id, paneId, pid, { kind: 'command', text: GOAL });
    await release();
  }, tag => tag === 'settings.input_observe' ? { delayMs: 300 } : undefined);
});

test('an idle send of several lines whose session record changes after the first line: the rest is typed again', { skip: process.platform === 'win32', timeout: 30_000 }, async t => {
  for (const [key, value] of [['LECTERN_MOCK_RECORD_AFTER_SLASH_PASTE', '1'], ['LECTERN_MOCK_PRESENCE', '1']]) {
    const previous = process.env[key];
    process.env[key] = value;
    t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous; });
  }
  // The keys (untagged commands) reach the target 300 ms after the record they are bound to was read.
  await withMock(t, 0, async (backend, workspace, root, capture) => {
    const { session } = await ready(backend, workspace, capture);
    await backend.sendMessage(workspace, session.id, TEXT);
    for (let i = 0; i < 80 && !prompts(root).length; i++) await pause(50);
    assert.deepEqual(prompts(root), [TEXT]);
  }, tag => tag === undefined ? { delayMs: 300 } : undefined);
});
