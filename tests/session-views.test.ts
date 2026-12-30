import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { SessionViews } from '../src/main/session-views';
import type { Controller } from '../src/main/controller';
import type { SessionSnapshot, SidebarStatusUpdate } from '../src/shared/types';

class Reader extends EventEmitter {
  currentSnapshot?: SessionSnapshot;
  terminalVisible = false;
  background = false;
  detached = false;
  readonly created: Reader[];
  constructor(created: Reader[] = []) { super(); this.created = created; }
  sibling() { const next = new Reader(this.created); this.created.push(next); return next; }
  async watchSession(workspaceId: string, sessionId: string, goal?: SessionSnapshot['goal']) {
    this.currentSnapshot = { workspaceId, sessionId, messages: [], screen: '', status: 'idle', goal };
    return this.currentSnapshot;
  }
  hidden = false;
  setWindowsHidden(value: boolean) { this.hidden = value; }
  setBackground(value: boolean) { this.background = value; }
  kept = false;
  setKept(value: boolean) { this.kept = value; }
  refreshed = 0;
  async refresh() { this.refreshed++; return this.currentSnapshot; }
  revived = 0;
  revive() { this.revived++; }
  async resumeSession(_workspace: string, id: string) { return { id }; }
  async detach() { this.detached = true; this.currentSnapshot = undefined; }
  releaseHandoffHistory() {}
  releaseSubagents() {}
  releaseTaskOutputs() {}
  setTerminalVisible(_workspace: string, _session: string, visible: boolean) { this.terminalVisible = visible; }
}
const opened = (primary: Reader) => primary.created.map(r => r.currentSnapshot?.sessionId ?? 'detached');

test('concurrent views of one conversation share a reader, and release only their own terminal', async () => {
  const primary = new Reader();
  const views = new SessionViews(primary as unknown as Controller, () => {});
  const snapshots = await Promise.all([views.watch('w', 'a', 'primary'), views.watch('w', 'a', 'secondary')]);
  assert.equal(snapshots[0], snapshots[1]);
  assert.deepEqual(opened(primary), ['a']);
  const [reader] = primary.created;
  views.setTerminalVisible('w', 'a', true, 'primary');
  views.setTerminalVisible('w', 'a', true, 'secondary');
  views.setTerminalVisible('w', 'a', false, 'secondary');
  assert.equal(reader.terminalVisible, true);
  views.setTerminalVisible('w', 'a', true, 'secondary');
  views.release('primary');
  assert.equal(reader.terminalVisible, true);
  assert.equal(reader.background, false);
  assert.throws(() => views.readWatchedSnapshot('w', 'a', 'primary'));
  assert.equal(views.readWatchedSnapshot('w', 'a', 'secondary'), snapshots[0]);
  assert.equal(reader.refreshed, 0);
  views.release('secondary');
  assert.equal(reader.terminalVisible, false);
  assert.throws(() => views.readWatchedSnapshot('w', 'a', 'secondary'));
  // Out of both panes, the conversation stays cached for a later reopen.
  assert.equal(reader.background, true);
  assert.equal(reader.currentSnapshot?.sessionId, 'a');
  assert.throws(() => views.forSession('w', 'a'));
});

test('pane switches and late releases leave the other conversation reachable', async () => {
  const primary = new Reader();
  const views = new SessionViews(primary as unknown as Controller, () => {});
  await views.watch('w', 'a', 'primary');
  await views.watch('w', 'b', 'secondary');
  const other = views.forSession('w', 'b');
  await views.watch('w', 'b', 'primary');
  views.release('secondary');
  assert.equal(views.forSession('w', 'b'), other);
  assert.throws(() => views.forSession('w', 'a'));
  views.setTerminalVisible('w', 'a', false, 'secondary');
  assert.equal(other.currentSnapshot?.sessionId, 'b');
  views.close();
  assert.throws(() => views.forSession('w', 'b'));
  assert.ok(primary.created.every(r => r.detached), 'closing the window stops every cached reader');
});

test('switching back reuses the cached conversation; reopening it in place reloads', async () => {
  const primary = new Reader(), emitted: string[] = [];
  const views = new SessionViews(primary as unknown as Controller, s => emitted.push(s.sessionId));
  await views.watch('w', 'a', 'primary');
  await views.watch('w', 'b', 'primary');
  const [a] = primary.created;
  assert.equal(a.background, true);
  a.emit('snapshot', a.currentSnapshot);
  assert.deepEqual(emitted, [], 'a cached conversation does not publish');
  const again = await views.watch('w', 'a', 'primary');
  assert.equal(again, a.currentSnapshot);
  assert.equal(a.background, false);
  assert.deepEqual(opened(primary), ['a', 'b'], 'no second read of the first conversation');
  const goal = { status: 'active', source: 'transcript', condition: 'Finish the fixture', checks: 0 } as const;
  a.currentSnapshot!.goal = goal;
  assert.deepEqual((await views.watch('w', 'a', 'primary')).goal, goal);
  assert.equal(a.detached, true);
  assert.deepEqual(opened(primary), ['detached', 'b', 'a']);
  assert.equal((await views.watch('another-workspace', 'a', 'primary')).goal, undefined);
  views.prefetch('w', 'c');
  const c = primary.created.at(-1)!;
  assert.equal(c.background, true);
  assert.equal(c.currentSnapshot?.sessionId, 'c');
  views.releaseWorkspace('another-workspace');
  views.releaseWorkspace('w');
  assert.ok(primary.created.every(r => r.detached));
});

test('sidebar observations survive navigation, stay isolated, and clear when the reader can no longer report', async () => {
  const primary = new Reader(), updates: SidebarStatusUpdate[] = [], transcripts: SessionSnapshot[] = [];
  const views = new SessionViews(primary as unknown as Controller, snapshot => transcripts.push(snapshot), undefined,
    update => updates.push(update));
  const publish = (reader: Reader, status: SessionSnapshot['status']) => {
    reader.currentSnapshot = { ...reader.currentSnapshot!, paneId: '%1', status, screen: 'transcript fixture' };
    reader.emit('sidebar-status', reader.currentSnapshot);
  };
  const statuses = () => updates.map(({ workspaceId, sessionId, observation }) =>
    [workspaceId, sessionId, observation?.paneId, observation?.status]);

  await views.watch('first', 'same-id', 'primary');
  const first = primary.created[0];
  publish(first, 'working');
  publish(first, 'working');
  await views.watch('second', 'same-id', 'primary');
  const second = primary.created[1];
  publish(second, 'waiting');
  publish(first, 'idle');
  assert.deepEqual(statuses(), [
    ['first', 'same-id', '%1', 'working'],
    ['second', 'same-id', '%1', 'waiting'],
    ['first', 'same-id', '%1', 'idle'],
  ]);
  assert.ok(!JSON.stringify(updates).includes('transcript fixture'));
  assert.deepEqual(transcripts, []);

  const work = { agents: 1, shells: 1, monitors: 0, workflows: 0 };
  first.currentSnapshot = { ...first.currentSnapshot!, background: 'still running', backgroundWork: work };
  publish(first, 'idle');
  assert.deepEqual(updates.at(-1)?.observation?.backgroundWork, work);
  const withWork = updates.length;
  publish(first, 'idle');
  assert.equal(updates.length, withWork);
  first.currentSnapshot.backgroundWork = { ...work, shells: 0 };
  publish(first, 'idle');
  assert.equal(updates.at(-1)?.observation?.backgroundWork?.shells, 0);

  views.replaySidebarStatus();
  assert.deepEqual(statuses().slice(-2), [
    ['first', 'same-id', '%1', 'idle'],
    ['second', 'same-id', '%1', 'waiting'],
  ]);
  publish(second, 'offline');
  assert.deepEqual(statuses().at(-1), ['second', 'same-id', undefined, undefined]);
  views.releaseWorkspace('first');
  assert.deepEqual(statuses().at(-1), ['first', 'same-id', undefined, undefined]);
  const count = updates.length;
  first.emit('sidebar-status', { workspaceId: 'first', sessionId: 'same-id', paneId: '%1', status: 'working' });
  views.replaySidebarStatus();
  assert.equal(updates.length, count);
});

test('saving the same workspace target keeps only its shown goal during a fresh read', async () => {
  const primary = new Reader();
  const views = new SessionViews(primary as unknown as Controller, () => {});
  const goal = { status: 'active', source: 'probe', condition: 'Finish the fixture', checks: 0 } as const;
  async function openWithGoal() {
    const snapshot = await views.watch('w', 'a');
    snapshot.goal = goal;
  }
  await openWithGoal();
  views.releaseWorkspace('w', true);
  views.prefetch('w', 'a');
  assert.equal((await views.watch('w', 'a')).goal, goal);
  views.releaseWorkspace('w', true);
  assert.equal((await views.watch('w', 'b')).goal, undefined);
  assert.equal((await views.watch('w', 'a')).goal, undefined);
  await openWithGoal();
  views.releaseWorkspace('w', true);
  views.releaseWorkspace('w');
  assert.equal((await views.watch('w', 'a')).goal, undefined);
});

test('resuming refreshes the reader that already holds the conversation instead of reloading it', async () => {
  const primary = new Reader();
  const views = new SessionViews(primary as unknown as Controller, () => {});
  await views.watch('w', 'a', 'primary');
  const [a] = primary.created;
  assert.deepEqual(await views.resumeSession('w', 'a'), { id: 'a' });
  assert.equal(a.refreshed, 1);
  assert.equal(a.detached, false);
  assert.equal(views.forSession('w', 'a'), a);
  assert.deepEqual(opened(primary), ['a'], 'no second reader and no fresh read');
  // A conversation no pane holds still resumes; the next open reads it.
  assert.deepEqual(await views.resumeSession('w', 'b'), { id: 'b' });
  assert.equal(primary.created.length, 1);
});

test('pointing at many rows reads ahead a few, never evicting opened conversations, and a click reuses the read', async () => {
  const primary = new Reader();
  const views = new SessionViews(primary as unknown as Controller, () => {});
  await views.watch('w', 'opened');
  views.release('primary');
  for (let i = 0; i < 10; i++) views.prefetch('w', `hover-${i}`, true);
  await Promise.resolve();
  const live = () => primary.created.filter(r => !r.detached).map(r => r.currentSnapshot!.sessionId);
  assert.deepEqual(live(), ['opened', 'hover-4', 'hover-5', 'hover-6', 'hover-7', 'hover-8', 'hover-9'], 'only the latest six read-aheads stay');
  assert.ok(primary.created.filter(r => !r.detached && r.currentSnapshot!.sessionId.startsWith('hover')).every(r => r.background));
  const before = primary.created.length;
  await views.watch('w', 'hover-9');
  assert.equal(primary.created.length, before, 'opening reuses the read-ahead');
  views.release('primary');
  // Once shown it is a regular cached conversation, not a read-ahead.
  for (let i = 10; i < 20; i++) views.prefetch('w', `hover-${i}`, true);
  await Promise.resolve();
  assert.ok(live().includes('opened') && live().includes('hover-9'));
  assert.equal(live().filter(id => id.startsWith('hover-1')).length, 6);
});

test('a closed conversation keeps its one reader, and once out of the pane it is evicted first of the 48 cached', async () => {
  const primary = new Reader();
  const views = new SessionViews(primary as unknown as Controller, () => {});
  await views.watch('w', 'closed');
  const [closed] = primary.created;
  // Closing turns the same reader's snapshot into history (no pane); nothing reopens it.
  closed.currentSnapshot = { ...closed.currentSnapshot!, paneId: undefined };
  assert.equal(views.forSession('w', 'closed'), closed, 'later actions still reach the closed chat');
  for (let i = 0; i < 48; i++) {
    await views.watch('w', `live-${i}`);
    primary.created.at(-1)!.currentSnapshot!.paneId = `%${i}`;
  }
  views.release('primary');
  assert.equal(primary.created.length, 49, 'one reader per conversation');
  assert.equal(closed.detached, true, 'saved history goes before running conversations');
  assert.ok(primary.created.slice(1).every(reader => !reader.detached));
});

test('a folder read revives the conversations of the folders named, shown or cached, and no others', async () => {
  const primary = new Reader();
  const views = new SessionViews(primary as unknown as Controller, () => {});
  await views.watch('gpu-a', 'shown', 'primary');
  views.prefetch('gpu-b', 'cached');
  views.prefetch('laptop', 'elsewhere');
  await new Promise(resolve => setImmediate(resolve));
  views.revive(new Set(['gpu-a', 'gpu-b']));
  const revived = Object.fromEntries(primary.created.map(reader => [reader.currentSnapshot?.sessionId, reader.revived]));
  assert.deepEqual(revived, { shown: 1, cached: 1, elsewhere: 0 });
});

test('open tabs keep their readers: read in the background, never evicted, let go once closed', async () => {
  const primary = new Reader();
  const views = new SessionViews(primary as unknown as Controller, () => {});
  await views.watch('w', 'a', 'primary');
  views.setOpenChats([{ workspaceId: 'w', sessionId: 'a' }, { workspaceId: 'w', sessionId: 'b' }, { workspaceId: 'x', sessionId: 'c' }],
    workspace => workspace === 'w');
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.deepEqual(opened(primary), ['a', 'b'], 'a tab not read yet gets its reader (its machine reachable)');
  const [a, b] = primary.created;
  assert.equal(a.kept && b.kept, true);
  assert.equal(b.background, true, 'in the background');
  await views.watch('w', 'b', 'primary');
  assert.equal(a.background, true);
  // Many more conversations pointed at: the tabs' readers stay.
  for (let i = 0; i < 60; i++) views.prefetch('w', `hover-${i}`, true);
  assert.equal(a.detached, false, 'a tab is never evicted');
  views.setOpenChats([{ workspaceId: 'w', sessionId: 'b' }]);
  assert.equal(a.detached, true, 'closed while in the background: its reader goes');
  views.setOpenChats([]);
  assert.equal(b.detached, false, 'still shown: kept until the pane shows another one');
  await views.watch('w', 'd', 'primary');
  assert.equal(b.detached, true, 'closed and then left: its reader goes');
});

test('until the tabs are known a conversation left stays cached as before', async () => {
  const primary = new Reader();
  const views = new SessionViews(primary as unknown as Controller, () => {});
  await views.watch('w', 'a', 'primary');
  await views.watch('w', 'b', 'primary');
  assert.equal(primary.created[0].detached, false);
  assert.equal(primary.created[0].kept, false);
});

test('a closed window starts no reader for its tabs', async () => {
  const primary = new Reader();
  const views = new SessionViews(primary as unknown as Controller, () => {});
  await views.watch('w', 'a', 'primary');
  views.setOpenChats([{ workspaceId: 'w', sessionId: 'a' }, { workspaceId: 'w', sessionId: 'b' }, { workspaceId: 'w', sessionId: 'c' }]);
  views.close();
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.ok(primary.created.every(reader => reader.detached), 'every reader stopped, none started after');
});

test('reloading reads afresh whatever reader held the conversation: shown, kept for a tab, cached or read ahead', async () => {
  const primary = new Reader();
  const views = new SessionViews(primary as unknown as Controller, () => {});
  await views.watch('w', 'a', 'primary');
  const [a] = primary.created;
  const goal = { status: 'active', source: 'transcript', condition: 'Finish the fixture', checks: 0 } as const;
  a.currentSnapshot!.goal = goal;
  views.setTerminalVisible('w', 'a', true, 'primary');
  const reloaded = await views.reload('w', 'a', 'primary');
  const fresh = primary.created.at(-1)!;
  assert.ok(a.detached && fresh !== a, 'the old reader goes, with its pages and cursors');
  assert.equal(reloaded, fresh.currentSnapshot);
  assert.deepEqual(reloaded.goal, goal, 'the goal it showed stays while it is read again');
  assert.equal(fresh.background, false);
  assert.equal(fresh.terminalVisible, true, 'the terminal open below it stays open');
  assert.equal(views.forSession('w', 'a'), fresh);
  // Kept for its tab while another one shows: read afresh and shown here; the other one is kept in turn.
  views.setOpenChats([{ workspaceId: 'w', sessionId: 'a' }, { workspaceId: 'w', sessionId: 'b' }]);
  await views.watch('w', 'b', 'primary');
  const b = views.forSession('w', 'b') as unknown as Reader;
  assert.equal(fresh.background, true);
  await views.reload('w', 'a', 'primary');
  assert.equal(fresh.detached, true);
  assert.equal((views.forSession('w', 'a') as unknown as Reader).background, false);
  assert.ok(b.background && !b.detached, 'the tab shown before keeps its reader');
  // Read ahead (pointed at), or never read: a new reader either way.
  views.prefetch('w', 'c', true);
  const c = primary.created.at(-1)!;
  await views.reload('w', 'c', 'secondary');
  assert.equal(c.detached, true);
  assert.equal(views.forSession('w', 'c'), primary.created.at(-1));
  const before = primary.created.length;
  await views.reload('w', 'd', 'secondary');
  assert.equal(primary.created.length, before + 1);
  assert.equal(c.currentSnapshot, undefined);
  assert.throws(() => views.forSession('w', 'c'), 'no tab and out of the pane: its reader went');
});

test('reloading a conversation two panes show leaves both on the new reader', async () => {
  const primary = new Reader(), emitted: string[] = [];
  const views = new SessionViews(primary as unknown as Controller, s => emitted.push(s.sessionId));
  await Promise.all([views.watch('w', 'a', 'primary'), views.watch('w', 'a', 'secondary')]);
  views.setTerminalVisible('w', 'a', true, 'secondary');
  await views.reload('w', 'a', 'primary');
  const [old, fresh] = primary.created;
  assert.equal(old.detached, true);
  assert.equal(fresh.terminalVisible, true, 'the other pane\'s terminal stays open');
  fresh.emit('snapshot', fresh.currentSnapshot);
  assert.deepEqual(emitted, ['a'], 'its snapshots reach the panes');
  views.release('primary');
  assert.equal(fresh.background, false, 'still shown in the other pane');
  views.release('secondary');
  assert.equal(fresh.background, true);
});

test('transcripts follow the scoped views, terminal frames only the windows displaying the terminal', async () => {
  const primary = new Reader(), transcripts: string[][] = [], terminals: string[][] = [];
  const views = new SessionViews(primary as unknown as Controller,
    (_, targets) => transcripts.push([...targets]), (_, targets) => terminals.push([...targets]));
  await views.watch('w', 'a', 'primary');
  await views.watch('w', 'a', 'other:primary');
  await views.watch('w', 'b', 'third:primary');
  const [reader] = primary.created;
  const publish = () => {
    reader.emit('snapshot', reader.currentSnapshot);
    reader.emit('terminal-frame', {});
  };
  views.setTerminalVisible('w', 'a', true, 'other:primary');
  publish();
  views.release('other:primary');
  publish();
  views.release('primary');
  publish();
  assert.deepEqual(transcripts, [['primary', 'other:primary'], ['primary']]);
  assert.deepEqual(terminals, [['other:primary']]);
  views.close();
});

test('listing idle panes does not start readers, active work is tracked until both sources settle', async () => {
  const primary = new Reader();
  const views = new SessionViews(primary as unknown as Controller, () => {});
  const idle = Array.from({ length: 100 }, (_, n) => ({ title: 'chat', mapping: 'exact' as const,
    id: String(n), paneId: '%' + n, status: 'idle' as const }));
  views.prefetchRunning('w', idle);
  assert.deepEqual(opened(primary), []);
  const active = [...idle.slice(6), { ...idle[0], status: 'working' as const }, { ...idle[1], status: 'waiting' as const },
    { ...idle[2], goalActive: true }, { ...idle[3], background: 'shell' }];
  views.prefetchRunning('w', active);
  views.prefetchRunning('w', active);
  assert.deepEqual(opened(primary), ['0', '1', '2', '3']);
  const [working, tab, goal, shell] = primary.created;
  working.currentSnapshot!.status = 'working';
  shell.currentSnapshot!.background = 'shell';
  await views.watch('w', '1');
  views.prefetchRunning('w', idle);
  assert.ok(goal.detached);
  assert.equal(tab.detached || working.detached || shell.detached, false);
  working.currentSnapshot!.status = 'idle';
  shell.currentSnapshot!.background = undefined;
  views.prefetchRunning('w', idle);
  assert.ok(working.detached && shell.detached);
  assert.equal(tab.detached, false);
  views.close();
});

test('a vanished automatic reader stops retrying, late events cannot overwrite the new reader', async () => {
  const primary = new Reader();
  const updates: SessionSnapshot[] = [];
  const views = new SessionViews(primary as unknown as Controller, () => {});
  views.observer = snapshot => updates.push(snapshot);
  const running = [{ id: 'one', title: 'session', paneId: '%1', mapping: 'exact' as const, status: 'working' as const }];
  views.prefetchRunning('w', running);
  const old = primary.created[0];
  await Promise.resolve();
  old.currentSnapshot!.status = 'offline';
  views.prefetchRunning('w', running);
  assert.equal(old.detached, false, 'discovery still sees the task');
  views.prefetchRunning('w', []);
  assert.equal(old.detached, true);
  const current = await views.watch('w', 'one');
  primary.created[1].emit('snapshot', current);
  old.emit('snapshot', old.currentSnapshot);
  assert.deepEqual(updates, [current]);
  views.close();
});

test('only the last hidden window slows the shared reader, without detaching its terminal or notification listener', async () => {
  const primary = new Reader(), sent: string[][] = [];
  const views = new SessionViews(primary as unknown as Controller, (_, slots) => sent.push([...slots]));
  await views.watch('w', 'a', 'primary');
  views.setTerminalVisible('w', 'a', true, 'primary');
  await views.watch('w', 'a', 'right:secondary');
  const [shared] = primary.created;
  views.setWindowHidden('main', true);
  assert.equal(shared.hidden, false);
  views.setWindowHidden('right', true);
  assert.equal(shared.hidden, true);
  assert.equal(shared.background, false);
  assert.equal(shared.terminalVisible, true);
  shared.emit('snapshot', shared.currentSnapshot);
  assert.deepEqual(sent, [['primary', 'right:secondary']]);
  views.setWindowHidden('right', false);
  assert.equal(shared.hidden, false);
  views.releaseWindow('right');
  assert.equal(shared.hidden, true);
  await views.reload('w', 'a', 'primary');
  const second = primary.created[1];
  assert.equal(second.hidden, true);
  assert.equal(second.terminalVisible, true);
  views.setWindowHidden('main', false);
  assert.equal(second.hidden, false);
  // A detached window can be hidden before its first watch.
  views.setWindowHidden('other', true);
  await views.watch('w', 'b', 'other:primary');
  assert.equal(primary.created[2].hidden, true);
  views.releaseWindow('other');
  await views.watch('w', 'a', 'other:secondary');
  views.setWindowHidden('main', true);
  assert.equal(second.hidden, false, 'reusing a closed window id must not inherit its visibility');
});
