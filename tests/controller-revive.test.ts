import assert from 'node:assert/strict';
import test from 'node:test';
import type { Backend, ReadResult } from '../src/backend';
import { Controller } from '../src/main/controller';
import type { WorkspaceStore } from '../src/main/store';
import type { SessionSnapshot } from '../src/shared/types';

const session = 'session-r';
const workspace = { id: 'gpu', kind: 'ssh', host: 'gpu', cwd: '/srv' };
const idle = '❯ \n' + '─'.repeat(40) + '\n  ? for shortcuts\n';
const settle = () => new Promise<void>(resolve => setImmediate(resolve));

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

test('a background reader whose read failed while the connection was down reads again once its machine answers', async ctx => {
  ctx.mock.timers.enable({ apis: ['setTimeout'] });
  const t = setup();
  try {
    await t.controller.watchSession(workspace.id, session);
    t.controller.setBackground(true);
    t.drop(true);
    await t.controller.refresh(workspace.id, session);
    assert.equal(t.controller.currentSnapshot?.status, 'offline');
    // Off screen, a failed reader stops reading by itself.
    const before = t.reads();
    ctx.mock.timers.tick(60_000);
    await settle();
    assert.equal(t.reads(), before, 'no reads of its own while failed in the background');
    // The machine answers again (a folder there was read): one read now.
    t.drop(false);
    t.controller.revive();
    ctx.mock.timers.tick(0);
    await settle();
    assert.equal(t.reads(), before + 1);
    assert.equal(t.controller.currentSnapshot?.status, 'idle');
    assert.equal(t.sidebar.at(-1)?.status, 'idle', 'the sidebar gets the fresh state');
  } finally { await t.controller.dispose(); }
});

test('reviving leaves a reader that has not failed alone', async ctx => {
  ctx.mock.timers.enable({ apis: ['setTimeout'] });
  const t = setup();
  try {
    await t.controller.watchSession(workspace.id, session);
    t.controller.setBackground(true);
    const before = t.reads();
    t.controller.revive();
    ctx.mock.timers.tick(300);
    await settle();
    assert.equal(t.reads(), before, 'a healthy reader keeps its own schedule');
  } finally { await t.controller.dispose(); }
});

test('duplicate folder reads from two windows share work only until completion, respecting unread baselines', async t => {
  const backend = { dispose() {}, discover: async () => {
    const n = ++reads;
    await new Promise<void>(resolve => setImmediate(resolve));
    if (n === 4) throw new Error('disconnected');
    return { sessions: [], n };
  } };
  let reads = 0;
  const store = { get: () => ({ ...workspace }) };
  const controller = new Controller(store as unknown as WorkspaceStore, backend as unknown as Backend);
  t.after(() => controller.dispose());
  t.mock.method((controller as any).catalogs, 'warm', () => {});
  const open = (offset: number) => controller.discover(workspace.id, { session: { inode: '1', offset } });
  const [one, duplicate, other] = await Promise.all([open(100), open(100), open(150)]);
  assert.equal(one, duplicate);
  assert.notEqual(one, other);
  assert.equal(reads, 2);
  await open(150);
  assert.equal(reads, 3);
  await assert.rejects(Promise.all([open(150), open(150)]), /disconnected/);
  await open(150);
  assert.equal(reads, 5);
});

test('following an announced folder scan never creates work and rejects stale settings or read positions', async t => {
  let scans = 0, notices = 0;
  let current = { ...workspace, name: 'project', kind: 'ssh' as const };
  const original = { ...current };
  const backend = {
    dispose() {},
    async discover() { scans++; return { workspace: current, sessions: [], panes: [] }; },
  };
  const controller = new Controller({ get: () => current } as unknown as WorkspaceStore, backend as unknown as Backend);
  t.after(() => controller.dispose());
  t.mock.method((controller as any).catalogs, 'warm', () => {});
  const seen = { chat: { inode: 'a', offset: 80 } };
  const follow = () => controller.joinFolderRead(current.id, seen, original);
  assert.equal(follow(), undefined);
  const ongoing = controller.discover(current.id, seen, () => notices++);
  const same = controller.discover(current.id, structuredClone(seen), () => notices++);
  const shared = follow();
  assert.ok(shared);
  assert.equal(controller.joinFolderRead(current.id, seen, { ...original, cwd: '/other' }), undefined);
  assert.equal(controller.joinFolderRead(current.id, { chat: { inode: 'new', offset: 80 } }, original), undefined);
  current = { ...current, host: 'changed' };
  assert.equal(follow(), undefined);
  current = original;
  assert.equal(await ongoing, await shared);
  assert.equal(await same, await shared);
  assert.equal(follow(), undefined);
  assert.equal(scans, 1);
  assert.equal(notices, 1);
});

test('hiding the only window slows automatic polls but preserves publication and refreshes on restore', async ctx => {
  ctx.mock.timers.enable({ apis: ['setTimeout'] });
  const t = setup(), seen: SessionSnapshot[] = [];
  t.controller.on('snapshot', snapshot => seen.push(snapshot));
  try {
    await t.controller.watchSession(workspace.id, session);
    t.controller.setWindowsHidden(true);
    await t.controller.refresh(workspace.id, session);
    const reads = t.reads();
    ctx.mock.timers.tick(4500);
    await settle();
    assert.equal(t.reads(), reads);
    assert.equal(t.controller.isBackground, false);
    assert.equal(seen.at(-1)?.status, 'idle');
    t.controller.setWindowsHidden(false);
    t.controller.setWindowsHidden(false);
    ctx.mock.timers.tick(0);
    await settle();
    assert.equal(t.reads(), reads + 1);
  } finally { await t.controller.dispose(); }
});
