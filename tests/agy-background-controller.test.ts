// The sidebar's state, the activity card and the counts the controller publishes for an Antigravity CLI conversation
// whose background commands run on after the reply, and after a restart of agy. The transcript (agy 1.5.29, the fake
// gateway): "BGTWO now" starts two commands in the background (both end and agy reports them), "BGLONG now" one more,
// which agy killed when it exited (no end record); the poll's screen and process start are given per stage.
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import type { ReadResult } from '../src/backend';
import { Controller } from '../src/main/controller';
import type { WorkspaceStore } from '../src/main/store';
import type { SessionSnapshot } from '../src/shared/types';
import { AgyTopology, translateLines, type TranscriptLine } from '../src/agy/transcript';

const conversation = '51df5bbb-5960-4ace-9d0f-6c2735e0be16';
function fileLines(): TranscriptLine[] {
  const lines: TranscriptLine[] = [];
  let offset = 0;
  for (const text of readFileSync(new URL('./fixtures/agy/background-restart.transcript.jsonl', import.meta.url), 'utf8').split('\n')) {
    if (text) lines.push({ text, offset });
    offset += Buffer.byteLength(text) + 1;
  }
  return lines;
}

/** The snapshot after reading the first `count` lines, agy listing `tasks` commands under its box, its process started at `since`. */
async function snapshotAt(count: number, tasks: number, since: string): Promise<SessionSnapshot> {
  const workspace = { id: 'agybg', kind: 'local', cwd: '/tmp/agy-sandbox/ws', agent: 'agy' };
  const records = translateLines(fileLines().slice(0, count), { conversation }, new AgyTopology(conversation));
  let first = true;
  const backend = {
    resetRead() {}, dispose() {}, isSshDisconnected: () => false,
    readSession: async (): Promise<ReadResult> => {
      const jsonl = Buffer.from(first ? records.map(record => JSON.stringify(record) + '\n').join('') : ''), reset = first;
      first = false;
      return { session: { id: conversation, title: 'Chat', mapping: 'exact', paneId: '%5', status: 'idle' }, panePid: 42, viewport: '', screen: '',
        nativeStatus: tasks ? 'shell' : 'idle', nativeStartedAt: Date.parse(since), active: true, jsonl, reset, hasMore: false,
        cli: { kind: 'agy', read: { screen: { queued: [], interrupted: false, composer: { text: '', empty: true, folded: false, bare: true }, ...(tasks && { tasks }) } } } } as unknown as ReadResult;
    },
  };
  const controller = new Controller({ get: () => workspace } as unknown as WorkspaceStore, backend as never);
  try {
    await controller.watchSession(workspace.id, conversation);
    await controller.refresh(workspace.id, conversation);
    return controller.currentSnapshot!;
  } finally { await controller.dispose(); }
}
const shells = (snapshot: SessionSnapshot) => (snapshot.activity ?? []).filter(item => item.kind === 'shell').map(item => item.status);

test('agy: the reply done with its background commands running is idle with background work, as the sidebar shows it', async () => {
  // After "Both run in the background.": agy lists both under its box.
  const snapshot = await snapshotAt(5, 2, '2026-12-11T09:28:00Z');
  assert.equal(snapshot.status, 'idle');
  assert.deepEqual(shells(snapshot), ['running', 'running']);
  assert.equal(snapshot.backgroundWork?.shells, 2);
  assert.equal(snapshot.background, '2 个终端仍在运行');
});

test('agy: a command agy killed when it exited is no longer running once it runs again', async () => {
  const all = fileLines().length;
  // Before the restart: the long one runs, listed under the box.
  const before = await snapshotAt(all, 1, '2026-12-11T09:28:00Z');
  assert.deepEqual(shells(before).sort(), ['completed', 'completed', 'running']);
  assert.equal(before.background, '1 个终端仍在运行');
  // agy started again after it: nothing listed, the long one's end unknown (agy wrote none), nothing in the background.
  const after = await snapshotAt(all, 0, '2026-12-11T09:31:00Z');
  assert.deepEqual(shells(after).sort(), ['completed', 'completed', 'unobserved']);
  assert.equal(after.backgroundWork?.shells, 0);
  assert.equal(after.background, undefined);
});
