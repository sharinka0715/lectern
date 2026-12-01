import assert from 'node:assert/strict';
import test from 'node:test';
import { classifyPetSession, petSessionStatus, summarize, PetSummaryPublisher, type PetEntry } from '../src/renderer/pet-summary';
import { sessionSidebarState } from '../src/renderer/sidebar-status';
import type { PetKind } from '../src/shared/pet';

const entry = (sessionId: string, kind: PetKind, title = sessionId): PetEntry => ({
  workspaceId: 'folder', sessionId, title, kind, machine: 'Machine', folder: 'Project', group: 'other',
});
const context = { first: false, focusedChats: [] };

test('classification uses waiting, actual errors, working, background, unread in order', () => {
  assert.equal(classifyPetSession({ kind: 'error', dot: 'waiting', unread: true }), 'waiting');
  assert.equal(classifyPetSession({ kind: 'error', dot: 'error', unread: true }), 'error');
  assert.equal(classifyPetSession({ kind: 'unknown', dot: 'error' }), undefined);
  assert.equal(classifyPetSession({ kind: 'working', dot: 'unread', background: true, unread: true }), 'working');
  assert.equal(classifyPetSession({ kind: 'idle', background: true, unread: true }), 'background');
  assert.equal(classifyPetSession({ kind: 'history', unread: true }), 'unread');
  assert.equal(classifyPetSession({ kind: 'history' }), undefined);
});

test('mood and sorting follow priority then stable kind-entry time', () => {
  const old = entry('older', 'waiting');
  const entries = [entry('review', 'unread', ''), entry('background', 'background'), entry('replying', 'working'),
    entry('broken', 'error'), entry('newer', 'waiting'), old];
  const { next } = summarize([old], undefined, 10, context);
  const { summary } = summarize(entries, next, 25, context);
  assert.equal(summary.mood, 'waiting');
  assert.deepEqual(summary.counts, { waiting: 2, error: 1, working: 1, background: 1, unread: 1, idle: 0 });
  assert.deepEqual(summary.items.map(i => [i.sessionId, i.since]), [
    ['older', 10], ['newer', 25], ['broken', 25], ['replying', 25], ['background', 25], ['review', 25],
  ]);
  assert.equal(summary.items.at(-1)?.title, '对话');
  for (const [filtered, mood] of [[entries.slice(0, 4), 'failed'], [entries.slice(0, 2), 'working'], [entries.slice(0, 1), 'review'], [[], 'idle']] as const) {
    assert.equal(summarize(filtered, undefined, 0, context).summary.mood, mood);
  }
});

test('only new waiting, error and unread entries produce events, except readable splits', () => {
  const prev = summarize([entry('done', 'working'), entry('same', 'error')], undefined, 10, { ...context, first: true });
  assert.deepEqual(prev.summary.events, []);
  const entries = [
    entry('wait', 'waiting'), entry('broken', 'error'), entry('same', 'error'), entry('done', 'unread'),
    entry('focused', 'waiting'), entry('other', 'unread'), entry('working', 'working'),
  ];
  const { summary, next } = summarize(entries, prev.next, 20, { ...context, focusedChats: [entry('focused', 'waiting'), entry('other', 'unread')] });
  assert.deepEqual(summary.events.map(e => [e.id, e.kind, e.sessionId, e.at]), [[1, 'waiting', 'wait', 20], [2, 'error', 'broken', 20], [3, 'done', 'done', 20]]);
  assert.equal(summary.counts.waiting, 2);
  assert.deepEqual(summarize(entries, next, 30, context).summary.events, []);
  assert.equal(summarize([entry('done', 'error')], next, 31, context).summary.events[0].id, 4);
});

test('the first summary only announces the earliest waiting session, independent of panel order', () => {
  const older = { ...entry('older', 'waiting'), group: 'active', updatedAt: '2026-01-01' } as const;
  const { next } = summarize([older], undefined, 1, { ...context, first: true, focusedChats: [older] });
  const newer = { ...older, sessionId: 'newer', updatedAt: '2026-01-02' };
  const entries = [newer, older, entry('old-error', 'error'), entry('old-unread', 'unread')];
  const { summary } = summarize(entries, next, 2, { ...context, first: true });
  assert.equal(summary.items[0].sessionId, 'newer');
  assert.deepEqual(summary.events.map(e => e.sessionId), ['older']);
  assert.deepEqual(summarize(entries, next, 2, { ...context, first: true, focusedChats: [older] }).summary.events, []);
});

test('a live idle conversation is included as open without affecting mood or producing events', () => {
  const status = petSessionStatus(sessionSidebarState({ id: 'one', title: 'One', mapping: 'exact', paneId: '%1', status: 'idle' }));
  assert.deepEqual(status, { kind: 'idle', group: 'open' });
  assert.ok(status);
  assert.equal(petSessionStatus(sessionSidebarState({ id: 'history', title: 'History', mapping: 'unbound', status: 'history' })), undefined);
  const chat = { ...entry('one', 'idle'), ...status };
  const { summary } = summarize([chat], undefined, 0, context);
  assert.equal(summary.counts.idle, 1);
  assert.equal(summary.mood, 'idle');
  assert.deepEqual(summary.items, [{ ...chat, since: 0 }]);
  assert.deepEqual(summary.events, []);
  assert.equal(summarize([chat, entry('reply', 'unread')], undefined, 0, context).summary.mood, 'review');
});

test('active and open use the sidebar time order, then other items use the original kind order', () => {
  const entries: PetEntry[] = [
    { ...entry('other-unread', 'unread'), updatedAt: '2026-11-11' },
    { ...entry('open-old', 'error'), group: 'open', updatedAt: '2026-10-01' },
    { ...entry('active-old', 'waiting'), group: 'active', updatedAt: '2026-02-01' },
    { ...entry('open-new', 'idle'), group: 'open', updatedAt: '2026-10-02' },
    { ...entry('active-new', 'working'), group: 'active', updatedAt: '2026-02-02' },
    { ...entry('active-no-record', 'background'), group: 'active' },
    { ...entry('other-error', 'error'), updatedAt: '2026-01-01' },
  ];
  assert.deepEqual(summarize(entries, undefined, 0, context).summary.items.map(i => i.sessionId), [
    'active-no-record', 'active-new', 'active-old', 'open-new', 'open-old', 'other-error', 'other-unread',
  ]);
});

test('publisher coalesces changes and keeps event ids after disabling', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
  const sent: { events: { id: number; kind: string }[]; mood: string }[] = [];
  const publisher = new PetSummaryPublisher(summary => sent.push(summary));
  publisher.update([], context);
  publisher.update([entry('wait', 'waiting')], context);
  publisher.update([entry('broken', 'error')], context);
  t.mock.timers.tick(499);
  assert.equal(sent.length, 1);
  t.mock.timers.tick(1);
  assert.equal(sent[1].mood, 'failed');
  assert.deepEqual(sent[1].events.map(e => [e.id, e.kind]), [[1, 'waiting'], [2, 'error']]);
  publisher.update([entry('broken', 'error')], context);
  t.mock.timers.tick(500);
  assert.equal(sent.length, 2);
  publisher.reset();
  publisher.update([entry('wait', 'waiting')], context);
  assert.equal(sent[2].events[0].id, 3);
});
