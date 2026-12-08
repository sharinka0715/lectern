import assert from 'node:assert/strict';
import test from 'node:test';
import type { Backend, ReadResult } from '../src/backend';
import { Controller } from '../src/main/controller';
import type { WorkspaceStore } from '../src/main/store';
import type { SessionSnapshot } from '../src/shared/types';

const session = 'session-r';
const workspace = { id: 'gpu', kind: 'ssh', host: 'gpu', cwd: '/srv' };
const idle = '❯ \n' + '─'.repeat(40) + '\n  ? for shortcuts\n';
const settle = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/** A conversation on a machine whose connection can drop (`down`): reads then time out. */
function setup() {
  let down = false, reads = 0;
  const backend = {
    resetRead() {}, dispose() {}, isSshDisconnected: () => false,
    readSession: async (): Promise<ReadResult> => {
      reads++;
      if (down) throw new Error('SSH command timed out; no input is retried automatically');
      return { session: { id: session, title: 'Chat', mapping: 'exact', paneId: '%5', status: 'idle' }, panePid: 42,
        viewport: idle, screen: idle, nativeStatus: 'idle', active: true, jsonl: Buffer.alloc(0), reset: false, hasMore: false } as ReadResult;
    },
  } as unknown as Backend;
  const controller = new Controller({ get: () => workspace } as unknown as WorkspaceStore, backend);
  const sidebar: SessionSnapshot[] = [];
  controller.on('sidebar-status', (snapshot: SessionSnapshot) => sidebar.push(snapshot));
  return { controller, sidebar, reads: () => reads, drop: (value: boolean) => { down = value; } };
}

test('a background reader whose read failed while the connection was down reads again once its machine answers', async () => {
  const t = setup();
  try {
    await t.controller.watchSession(workspace.id, session);
    t.controller.setBackground(true);
    t.drop(true);
    await t.controller.refresh(workspace.id, session);
    assert.equal(t.controller.currentSnapshot?.status, 'offline');
    // Off screen, a failed reader stops reading by itself.
    const before = t.reads();
    await settle(1500);
    assert.equal(t.reads(), before, 'no reads of its own while failed in the background');
    // The machine answers again (a folder there was read): one read now.
    t.drop(false);
    t.controller.revive();
    for (let i = 0; i < 50 && t.controller.currentSnapshot?.status === 'offline'; i++) await settle(20);
    assert.equal(t.reads(), before + 1);
    assert.equal(t.controller.currentSnapshot?.status, 'idle');
    assert.equal(t.sidebar.at(-1)?.status, 'idle', 'the sidebar gets the fresh state');
  } finally { await t.controller.dispose(); }
});

test('reviving leaves a reader that has not failed alone', async () => {
  const t = setup();
  try {
    await t.controller.watchSession(workspace.id, session);
    t.controller.setBackground(true);
    const before = t.reads();
    t.controller.revive();
    await settle(300);
    assert.equal(t.reads(), before, 'a healthy reader keeps its own schedule');
  } finally { await t.controller.dispose(); }
});
