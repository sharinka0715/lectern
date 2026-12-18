// A Codex conversation taken over in the terminal and released: while Codex still works the turn stays records-only
// (the screen may hold a dialog the user answered by hand), and once Codex is idle at its box the screen is the
// conversation's again, so a turn whose records are not found yet does not stay a streaming preview until the next
// chat send. Recorded Codex 0.177.3 screens; no records at all (a thread not identified yet).
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import type { ReadResult } from '../src/backend';
import { Controller } from '../src/main/controller';
import type { WorkspaceStore } from '../src/main/store';
import { parseCodexScreen } from '../src/codex/screen';

const screen = (name: string) => readFileSync(new URL(`./fixtures/codex/screens/${name}`, import.meta.url), 'utf8');

test('codex: a released takeover keeps the running turn records-only, and syncs the screen again once Codex is idle', async () => {
  const workspace = { id: 'codexmanual', kind: 'local', cwd: '/home/user/project', agent: 'codex' };
  let shown = screen('busy-working.txt'), native: 'busy' | 'idle' = 'busy';
  const backend = {
    resetRead() {}, dispose() {}, isSshDisconnected: () => false, verifyTerminalPane: async () => {}, sendTerminalInput: async () => {},
    readSession: async (): Promise<ReadResult> => ({
      session: { id: 'chat', title: 'Chat', mapping: 'exact', paneId: '%5', status: native === 'busy' ? 'working' : 'idle' }, panePid: 42,
      viewport: '', screen: '', nativeStatus: native, active: true, jsonl: Buffer.alloc(0), reset: false, hasMore: false,
      cli: { kind: 'codex', read: { screen: parseCodexScreen(shown), display: shown } } } as unknown as ReadResult),
  };
  const controller = new Controller({ get: () => workspace } as unknown as WorkspaceStore, backend as never);
  const watch = () => (controller as any).watch;
  const recovering = () => (controller as any).manualRecoveries.size > 0;
  try {
    await controller.watchSession(workspace.id, 'chat');
    const control = (await controller.setTerminalControl(workspace.id, 'chat', true))!;
    assert.ok(control);
    await controller.setTerminalControl(workspace.id, 'chat', false, control.token);
    await controller.refresh(workspace.id, 'chat');
    assert.equal(watch().manualRecovery, true, 'Codex still works: the screen is not read as the reply');
    assert.equal(recovering(), true);

    // The turn ended: released, idle at the box. Recovery ends and the screen is read again, nothing left streaming.
    shown = screen('idle-after-reply.txt'); native = 'idle';
    await controller.refresh(workspace.id, 'chat');
    assert.equal(watch().manualRecovery, false);
    assert.equal(recovering(), false, 'nor does coming back to the conversation restore it');
    await controller.refresh(workspace.id, 'chat');
    const snapshot = controller.currentSnapshot!;
    assert.equal(snapshot.status, 'idle');
    assert.ok(!snapshot.messages.some(message => message.status === 'streaming'), JSON.stringify(snapshot.messages.map(message => [message.source, message.status])));
  } finally { await controller.dispose(); }
});

test('codex: a takeover still held keeps recovery even at an idle box', async () => {
  const workspace = { id: 'codexheld', kind: 'local', cwd: '/home/user/project', agent: 'codex' };
  const shown = screen('idle-after-reply.txt');
  const backend = {
    resetRead() {}, dispose() {}, isSshDisconnected: () => false, verifyTerminalPane: async () => {}, sendTerminalInput: async () => {},
    readSession: async (): Promise<ReadResult> => ({
      session: { id: 'chat', title: 'Chat', mapping: 'exact', paneId: '%5', status: 'idle' }, panePid: 42,
      viewport: '', screen: '', nativeStatus: 'idle', active: true, jsonl: Buffer.alloc(0), reset: false, hasMore: false,
      cli: { kind: 'codex', read: { screen: parseCodexScreen(shown), display: shown } } } as unknown as ReadResult),
  };
  const controller = new Controller({ get: () => workspace } as unknown as WorkspaceStore, backend as never);
  try {
    await controller.watchSession(workspace.id, 'chat');
    assert.ok(await controller.setTerminalControl(workspace.id, 'chat', true));
    await controller.refresh(workspace.id, 'chat');
    await controller.refresh(workspace.id, 'chat');
    assert.equal((controller as any).watch.manualRecovery, true);
  } finally { await controller.dispose(); }
});
