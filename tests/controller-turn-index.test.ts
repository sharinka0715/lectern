import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { Backend, HistoryCursor, ReadResult } from '../src/backend';
import { Controller } from '../src/main/controller';
import { WorkspaceStore } from '../src/main/store';
import type { TurnIndexEntry, TurnScan } from '../src/shared/types';

// Three turns of a question and an answer; the first page holds the third, older pages the others.
function pair(n: number) {
  const row = (type: string, uuid: string, parentUuid: string | null, text: string) =>
    JSON.stringify({ type, uuid, sessionId: 'session', parentUuid, message: { role: type, content: text, ...(type === 'assistant' ? { id: uuid, stop_reason: 'end_turn' } : {}) } });
  return Buffer.from([row('user', 'u' + n, n > 1 ? 'a' + (n - 1) : null, 'Question ' + n), row('assistant', 'a' + n, 'u' + n, 'Answer ' + n)].join('\n') + '\n');
}
const first: HistoryCursor = { before: 1234, size: 9876, inode: '71' };

async function fixture(pages: Map<number, { jsonl: Buffer; olderCursor?: HistoryCursor }>, index: TurnIndexEntry[] | TurnScan, firstPage = pair(3)) {
  const directory = await mkdtemp(path.join(tmpdir(), 'lectern-turn-index-'));
  const store = new WorkspaceStore(directory);
  await store.save({ id: 'project', name: 'Turns', kind: 'local', cwd: '/tmp' });
  const scans: { before: number; tip: string }[] = [], reads: { before: number; sizeMiB?: number }[] = [];
  const backend = {
    readSession: async (): Promise<ReadResult> => ({ session: { id: 'session', title: 'Turns', mapping: 'manual' }, screen: '', active: false,
      reset: true, jsonl: firstPage, hasMore: false, olderCursor: first }),
    readOlderHistory: async (_w: unknown, _s: string, cursor: HistoryCursor, sizeMiB?: number) => { reads.push({ before: cursor.before, sizeMiB }); return pages.get(cursor.before)!; },
    turnIndex: async (_w: unknown, _s: string, cursor: HistoryCursor, tip: string) => { scans.push({ before: cursor.before, tip }); return Array.isArray(index) ? { entries: index } : index; },
    resetRead() {}, async dispose() {},
  } as unknown as Backend;
  const controller = new Controller(store, backend);
  return { controller, scans, reads, cleanup: async () => { await controller.dispose(); await rm(directory, { recursive: true, force: true }); } };
}
const older = (before: number) => ({ ...first, before });
const pages = () => new Map([[first.before, { jsonl: pair(2), olderCursor: older(600) }], [600, { jsonl: pair(1) }]]);
const index: TurnIndexEntry[] = [{ uuid: 'u1', offset: 10, prompt: 'Question 1', reply: 'Answer 1' }, { uuid: 'u2', offset: 700, prompt: 'Question 2' }];

test('older turns are scanned once from the first unread record, and a turn is loaded through on request', async () => {
  const { controller, scans, reads, cleanup } = await fixture(pages(), index);
  try {
    await controller.watchSession('project', 'session');
    assert.deepEqual(await controller.turnIndex('project', 'session'), { entries: index });
    assert.deepEqual(scans, [{ before: first.before, tip: 'a2' }], 'walked back from the parent of the oldest loaded prompt');
    // Pages read since only load some of those turns: the same list serves.
    await controller.turnIndex('project', 'session');
    assert.equal(scans.length, 1);
    const shown = await controller.loadThroughTurn('project', 'session', 'u1', 4);
    assert.deepEqual(shown.messages.filter(message => message.role === 'user').map(message => [message.text, message.recordUuid]),
      [['Question 1', 'u1'], ['Question 2', 'u2'], ['Question 3', 'u3']]);
    assert.deepEqual(reads, [{ before: first.before, sizeMiB: 4 }, { before: 600, sizeMiB: 4 }], 'pages of the preferred size until the turn is in');
    assert.equal(shown.historyPage?.hasOlder ?? false, false);
    assert.deepEqual(await controller.turnIndex('project', 'session'), { entries: [] }, 'nothing older is left');
  } finally { await cleanup(); }
});

test('loading through a far turn reads up to its start in one page; a turn never shown stops there', async () => {
  const far = await fixture(pages(), index);
  try {
    await far.controller.watchSession('project', 'session');
    await far.controller.turnIndex('project', 'session');
    // 2 MiB back from the first page: one read reaches it (the preferred size is smaller).
    await far.controller.loadThroughTurn('project', 'session', 'u2', 0.5);
    assert.equal(far.reads.length, 1);
  } finally { await far.cleanup(); }
  const ghost = await fixture(pages(), [{ uuid: 'gone', offset: 900, prompt: 'A prompt the chat does not show' }]);
  try {
    await ghost.controller.watchSession('project', 'session');
    await ghost.controller.turnIndex('project', 'session');
    await ghost.controller.loadThroughTurn('project', 'session', 'gone');
    assert.deepEqual(ghost.reads.map(read => read.before), [first.before], 'read past its offset once, then stopped');
  } finally { await ghost.cleanup(); }
});

test('loaded from a compaction on, nothing is scanned; pages read past it, the stretch before it is', async () => {
  // The first page starts at a compaction after the second turn: the summary, then the third turn.
  const compaction = [JSON.stringify({ type: 'system', subtype: 'compact_boundary', uuid: 'b', parentUuid: null, logicalParentUuid: 'a2', sessionId: 'session' }),
    JSON.stringify({ type: 'user', uuid: 's', parentUuid: 'b', sessionId: 'session', isCompactSummary: true, isVisibleInTranscriptOnly: true, message: { role: 'user', content: 'Summary' } })];
  const third = pair(3).toString().replace('"parentUuid":"a2"', '"parentUuid":"s"');
  const { controller, scans, cleanup } = await fixture(pages(), index, Buffer.from(compaction.join('\n') + '\n' + third));
  try {
    const opened = await controller.watchSession('project', 'session');
    assert.deepEqual(await controller.turnIndex('project', 'session'), { entries: [] });
    assert.deepEqual(scans, [], 'no scan on the target');
    // The page before it: the second turn, its question's parent a1 not read yet; scanned from there.
    await controller.loadEarlierMessages('project', 'session', opened.historyPage!.cursor!);
    assert.deepEqual(await controller.turnIndex('project', 'session'), { entries: index });
    assert.deepEqual(scans, [{ before: 600, tip: 'a1' }]);
  } finally { await cleanup(); }
});
