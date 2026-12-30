import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { flushTreeReads, forgetTreeReceipts, lecternRuns, markLiveCompletionUnread, observeTreeSessions, onReceiptChange, PANE_GRACE_MS, readTreeSession, ReplyReceipts, setTreeSessionUnread, syncTreeReceiptsFromStorage, workspaceReceipts } from '../src/renderer/sidebar-receipts';
import type { SessionInfo, Workspace } from '../src/shared/types';

// Only conversations Lectern runs (a pane of its own, or one the user bound to it) get unread marks (user 2026-12-15):
// one run in a terminal of the user's own, or only saved, never does, even after Lectern ran it before.
const id = '00000000-0000-4000-8000-000000000001';
const T = 1_800_000_000_000;
const saved = (offset: number, completedThrough?: number, inode = 'i1'): SessionInfo =>
  ({ id, title: 'Chat', mapping: 'unbound', path: 'codex:thread', replyProgress: { inode, offset, completedThrough } });
const running = (offset: number, completedThrough?: number, inode = 'i1'): SessionInfo =>
  ({ ...saved(offset, completedThrough, inode), mapping: 'exact', paneId: '%3' });

test('a conversation no Lectern pane runs (Codex in a terminal of its own, saved history) is never marked unread', () => {
  const receipts = new ReplyReceipts();
  assert.equal(lecternRuns(saved(1)), false);
  assert.equal(lecternRuns(running(1)), true);
  // Listed once (the baseline), then its replies finish elsewhere, scan after scan: the bug was an unread mark here.
  receipts.observe(saved(100), T);
  receipts.observe(saved(180, 170), T + 10_000);
  receipts.observe(saved(260, 250), T + 20_000);
  assert.equal(receipts.unread(id), false);
  // The receipt still moves past them: discovery is asked only for what came after (no rescan of old replies).
  assert.deepEqual(receipts.baselines()[id], { inode: 'i1', offset: 260 });
  // Resumed in Lectern later: the replies from before do not count; the first reply in its pane does.
  receipts.observe(running(270, 250), T + 600_000);
  assert.equal(receipts.unread(id), false, 'earlier replies stay unmarked');
  receipts.observe(running(340, 330), T + 610_000);
  assert.equal(receipts.unread(id), true);
});

test('a mark from a reply in a Lectern pane stays after the pane is gone, until the conversation is read', () => {
  const receipts = new ReplyReceipts();
  receipts.observe(running(100), T);
  receipts.observe(running(150, 140), T + 10_000);
  assert.equal(receipts.unread(id), true);
  // The pane closed (quit from Lectern, or the CLI exited): still unread, across a reload too.
  const later = new ReplyReceipts(receipts.serialize());
  later.observe(saved(150), T + 3_600_000);
  assert.equal(later.unread(id), true);
  // Used in a terminal of the user's own after that: its replies add nothing, reading clears the earlier mark.
  later.observe(saved(260, 250), T + 3_700_000);
  later.read(id, { inode: 'i1', offset: 150 });
  assert.equal(later.unread(id), false);
  later.observe(saved(330, 320), T + 3_800_000);
  assert.equal(later.unread(id), false);
});

test('a reply that ended in a Lectern pane closed before the next scan counts within the grace period only', () => {
  // Seen running, then gone at the next scan with its reply done: the reply ended before the pane closed.
  const soon = new ReplyReceipts();
  soon.observe(running(100), T);
  soon.observe(saved(200, 190), T + 15_000);
  assert.equal(soon.unread(id), true);
  // Long after the last sighting (the pane ended while Lectern was closed, then the user went on in a terminal): no.
  const late = new ReplyReceipts();
  late.observe(running(100), T);
  late.observe(saved(200, 190), T + PANE_GRACE_MS + 1);
  assert.equal(late.unread(id), false);
  // The sighting time is saved: a reload keeps the grace period, and a running conversation refreshes it.
  const reloaded = new ReplyReceipts(soon.serialize());
  reloaded.observe(running(210), T + 100_000);
  reloaded.observe(saved(300, 290), T + 100_000 + PANE_GRACE_MS - 1);
  reloaded.read(id, { inode: 'i1', offset: 200 });
  assert.equal(reloaded.unread(id), true, 'the second reply, within the grace period of the later sighting');
});

test('a new id for the pane (/clear, a rewind, a new chat getting its thread) carries the pane with it', () => {
  const receipts = new ReplyReceipts();
  // A new chat under Lectern's own id before its first record, then with its file: its first reply is unread.
  receipts.observe({ id, title: 'New', mapping: 'exact', paneId: '%3' }, T);
  assert.deepEqual(receipts.baselines()[id], { inode: 'missing', offset: 0 });
  receipts.observe(running(90, 80), T + 10_000);
  assert.equal(receipts.unread(id), true);
  // /clear: the pane follows the new conversation; the old one is history and replies elsewhere stay unmarked.
  const next = '00000000-0000-4000-8000-000000000002';
  receipts.observe({ ...running(40), id: next }, T + 20_000);
  receipts.observe({ ...running(120, 110), id: next }, T + 30_000);
  assert.equal(receipts.unread(next), true);
  receipts.read(id, { inode: 'i1', offset: 90 });
  receipts.observe(saved(200, 190), T + 30_000 + PANE_GRACE_MS + 1);
  assert.equal(receipts.unread(id), false);
});

test('unread marks saved before 0.5.1 stay only for a conversation a Lectern pane runs at the next scan', () => {
  const other = '00000000-0000-4000-8000-000000000003', manual = '00000000-0000-4000-8000-000000000004';
  const v1 = JSON.stringify([[id, { inode: 'i1', offset: 120, seen: 100, unread: 117 }], [other, { inode: 'i2', offset: 50, seen: 10, unread: 40 }],
    [manual, { inode: 'i3', offset: 70, seen: 70 }, true]]);
  const receipts = new ReplyReceipts(v1, true);
  // Not shown until a scan tells; a manual mark is the user's own and stays.
  assert.equal(receipts.unread(id), false);
  assert.equal(receipts.unread(other), false);
  assert.equal(receipts.unread(manual), true);
  // Still pending after a save and a reload.
  const reloaded = new ReplyReceipts(receipts.serialize());
  assert.equal(reloaded.unread(id), false);
  reloaded.observe(running(120), T);
  reloaded.observe({ ...saved(50, undefined, 'i2'), id: other }, T);
  assert.equal(reloaded.unread(id), true, 'a Lectern pane runs it: kept');
  assert.equal(reloaded.unread(other), false, 'no pane: dropped');
  // Dropped for good: the reply counts as read, a later scan does not bring it back.
  reloaded.observe({ ...saved(60, 40, 'i2'), id: other }, T + 10_000);
  assert.equal(reloaded.unread(other), false);
  assert.equal(new ReplyReceipts(reloaded.serialize()).unread(other), false);
});

function profile(t: TestContext) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const writes: string[] = [];
  const store = new Map<string, string>();
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => { store.set(key, value); writes.push(key); },
    removeItem: (key: string) => { store.delete(key); },
  } });
  const ws: Workspace = { id: 'w-receipts', name: 'W', kind: 'local', cwd: '/w', agent: 'codex' };
  const scope = JSON.stringify([ws.id, ws.kind, ws.host, ws.port, ws.cwd, null]);
  t.after(() => {
    forgetTreeReceipts(ws.id);
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  });
  const key = `lectern.sidebar-receipts.v2:${scope}`;
  return { store, ws, scope, key, writes, savedReceipts: () => new ReplyReceipts(store.get(key)) };
}
test('the saved receipts move from v1 to v2 once, their unread marks waiting for the next scan', t => {
  const { store, ws, scope } = profile(t);
  store.set(`lectern.sidebar-receipts.v1:${scope}`, JSON.stringify([[id, { inode: 'i1', offset: 120, seen: 100, unread: 117 }]]));
  const { receipts } = workspaceReceipts(ws);
  assert.equal(store.has(`lectern.sidebar-receipts.v1:${scope}`), false);
  assert.ok(store.get(`lectern.sidebar-receipts.v2:${scope}`)?.includes('"legacy":true'));
  assert.equal(receipts.unread(id), false);
  // The folder's scan: no pane runs it, so the old mark goes; a read is kept as before.
  observeTreeSessions(ws, [saved(120)]);
  assert.equal(receipts.unread(id), false);
  assert.deepEqual(new ReplyReceipts(store.get(`lectern.sidebar-receipts.v2:${scope}`)).baselines()[id], { inode: 'i1', offset: 120 });
  readTreeSession(ws, id, { inode: 'i1', offset: 120 });
  // Live completion immediately marks unread in sync with completion sound and syncs across windows via storage events.
  assert.equal(markLiveCompletionUnread(ws, id, { inode: 'i1', offset: 240 }, T), true);
  assert.equal(workspaceReceipts(ws).receipts.unread(id), true);
  // Repeating the same offset from discovery does not re-trigger unread change; reading clears it.
  assert.equal(markLiveCompletionUnread(ws, id, { inode: 'i1', offset: 240 }, T + 1000), false);
  const v2Key = `lectern.sidebar-receipts.v2:${scope}`;
  const cleared = new ReplyReceipts(store.get(v2Key));
  cleared.read(id, { inode: 'i1', offset: 240 });
  store.set(v2Key, cleared.serialize());
  syncTreeReceiptsFromStorage(v2Key);
  assert.equal(workspaceReceipts(ws).receipts.unread(id), false);
});

test('a streaming reader keeps its exact position, bounds full profile writes and flushes on completion and blur', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { ws, writes, savedReceipts } = profile(t);
  const tick = (offset: number, streaming = true) => readTreeSession(ws, id, { inode: 'i1', offset }, streaming);
  tick(1);
  for (let n = 2; n <= 100; n++) { t.mock.timers.tick(10); tick(n); }
  assert.equal(writes.length, 1);
  assert.equal(workspaceReceipts(ws).receipts.baselines()[id].offset, 100);
  assert.equal(savedReceipts().baselines()[id].offset, 1);
  t.mock.timers.tick(20);
  assert.equal(savedReceipts().baselines()[id].offset, 100);
  tick(101);
  tick(101, false);
  assert.equal(savedReceipts().baselines()[id].offset, 101);
  tick(102);
  flushTreeReads();
  assert.equal(savedReceipts().baselines()[id].offset, 102);
  assert.ok(markLiveCompletionUnread(ws, id, { inode: 'i1', offset: 103 }, T));
  tick(104);
  assert.equal(savedReceipts().unread(id), false);
  setTreeSessionUnread(ws, id, true);
  tick(105);
  tick(106);
  t.mock.timers.tick(1000);
  assert.equal(savedReceipts().unread(id), true);
  assert.equal(savedReceipts().baselines()[id].offset, 106);
  assert.equal(writes.length, 8);
});

test('another window can mark unread, rotate or forget the chat during a stream without a stale write back', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { ws, key, store, savedReceipts } = profile(t);
  readTreeSession(ws, id, { inode: 'i1', offset: 1 });
  readTreeSession(ws, id, { inode: 'i1', offset: 2 }, true);
  const remote = savedReceipts();
  remote.setUnread(id, true);
  remote.setUnread('other', true);
  store.set(key, remote.serialize());
  syncTreeReceiptsFromStorage(key);
  t.mock.timers.tick(1000);
  assert.equal(savedReceipts().baselines()[id].offset, 2);
  assert.ok(savedReceipts().unread(id) && savedReceipts().unread('other'));
  readTreeSession(ws, id, { inode: 'i1', offset: 3 }, true);
  remote.read(id, { inode: 'i2', offset: 1 });
  store.set(key, remote.serialize());
  syncTreeReceiptsFromStorage(key);
  t.mock.timers.tick(1000);
  assert.deepEqual(savedReceipts().baselines()[id], { inode: 'i2', offset: 1 });
  readTreeSession(ws, id, { inode: 'i2', offset: 4 }, true);
  forgetTreeReceipts(ws.id);
  t.mock.timers.tick(1000);
  assert.equal(store.has(key), false);
});

test('unread projections follow the exact list and visible marks without rescanning on offset changes', () => {
  const a = new ReplyReceipts(), b = new ReplyReceipts();
  const list = [saved(20)], other = [{ ...saved(20), id: 'other' }];
  a.observe(running(1), T);
  const first = a.unreadFor(list);
  assert.equal(first.size, 0);
  a.observe(running(2), T + 11000);
  a.read(id, { inode: 'i1', offset: 2 });
  assert.equal(a.unreadFor(list), first);
  a.observe(running(20, 20), T + 12000);
  assert.ok(a.unreadFor(list).has(id));
  assert.equal(first.size, 0);
  assert.equal(a.unreadFor(other).size, 0);
  b.setUnread(id, true);
  assert.ok(a.sameMarks(b)); // manual and automatic both display the same dot
  a.setUnread(id, true);
  a.read(id, { inode: 'i1', offset: 20 });
  assert.ok(a.unreadFor(list).has(id));
  a.revisit(id);
  assert.equal(a.unreadFor(list).size, 0);
  assert.equal(a.sameMarks(b), false);
  a.setUnread('other', true);
  assert.ok(a.unreadFor(other).has('other'));
  assert.equal(a.unreadFor(list).size, 0);
  assert.equal(a.sameMarks(b), false); // same number, different sessions
  a.setUnread('other', false);
  assert.equal(a.unreadFor(other).size, 0);
  a.observe(running(21, 21), T + 13000);
  assert.ok(a.unreadFor(list).has(id));
  a.setUnread(id, false);
  assert.equal(a.unreadFor(list).size, 0);
});

test('position-only storage sync updates baselines without repaint, changes and removal still notify', t => {
  const { ws, key, store, savedReceipts } = profile(t);
  let events = 0;
  const stop = onReceiptChange(() => events++);
  t.after(stop);
  readTreeSession(ws, id, { inode: 'i1', offset: 1 });
  const remote = savedReceipts();
  const sync = () => { store.set(key, remote.serialize()); syncTreeReceiptsFromStorage(key); };
  for (let i = 2; i <= 60; i++) {
    remote.read(id, { inode: 'i1', offset: i });
    sync();
  }
  assert.equal(events, 0);
  assert.equal(workspaceReceipts(ws).receipts.baselines()[id].offset, 60);
  remote.observe(running(61, 61), T);
  sync();
  assert.equal(events, 1);
  remote.setUnread(id, true);
  sync();
  assert.equal(events, 1);
  remote.setUnread(id, false);
  remote.setUnread('other', true);
  sync();
  assert.equal(events, 2);
  store.delete(key);
  syncTreeReceiptsFromStorage(key);
  assert.equal(events, 3);
  assert.deepEqual(workspaceReceipts(ws).receipts.baselines(), {});
});
