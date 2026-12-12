// An Antigravity CLI reply that ends while a subagent it launched works on: the banner above the conversation, the
// sidebar's detail and the counts the controller publishes (for the activity card, the task column and quitting) all say
// one background agent runs, from agy's subagent listing (its index); once agy says it went idle, none. The transcript
// is agy 1.5.27's against the fake gateway ("SUBAGENT go": a subagent launched, the main reply done before it).
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import type { ReadResult } from '../src/backend';
import { Controller } from '../src/main/controller';
import type { WorkspaceStore } from '../src/main/store';
import type { SessionSnapshot, SubagentFile } from '../src/shared/types';
import { AgyTopology, translateLines, type TranscriptLine } from '../src/agy/transcript';

const conversation = 'a7c5e1d2-0b3f-4e6a-9c8d-000000000002', agent = '96a63a3f-5d5b-4881-a41e-69937d448f45';
function fileLines(): TranscriptLine[] {
  const lines: TranscriptLine[] = [];
  let offset = 0;
  for (const text of readFileSync(new URL('./fixtures/agy/subagents.transcript.jsonl', import.meta.url), 'utf8').split('\n')) {
    if (text) lines.push({ text, offset });
    offset += Buffer.byteLength(text) + 1;
  }
  return lines;
}

/** The snapshot after reading the first `count` lines, agy's index listing the subagent as `finished` or not. */
async function snapshotAt(count: number, finished: boolean): Promise<SessionSnapshot> {
  const workspace = { id: 'agyagents', kind: 'local', cwd: '/tmp/agy-sandbox/ws', agent: 'agy' };
  const records = translateLines(fileLines().slice(0, count), { conversation }, new AgyTopology(conversation));
  const files: SubagentFile[] = [{ agentId: agent, agentType: 'self', isBuiltIn: false, finished, modifiedAt: '2026-12-08T18:02:11.750Z' }];
  let first = true;
  const backend = {
    resetRead() {}, dispose() {}, isSshDisconnected: () => false,
    readSession: async (): Promise<ReadResult> => {
      const jsonl = Buffer.from(first ? records.map(record => JSON.stringify(record) + '\n').join('') : ''), reset = first;
      first = false;
      return { session: { id: conversation, title: 'Chat', mapping: 'exact', paneId: '%5', status: 'idle' }, panePid: 42, viewport: '', screen: '',
        nativeStatus: 'idle', nativeStartedAt: Date.parse('2026-12-08T18:00:00Z'), active: true, jsonl, reset, hasMore: false,
        subagents: { revision: finished ? 2 : 1, files },
        cli: { kind: 'agy', read: { screen: { queued: [], interrupted: false, composer: { text: '', empty: true, folded: false, bare: true }, ...(!finished && { subagents: 1 }) } } } } as unknown as ReadResult;
    },
  };
  const controller = new Controller({ get: () => workspace } as unknown as WorkspaceStore, backend as never);
  try {
    await controller.watchSession(workspace.id, conversation);
    await controller.refresh(workspace.id, conversation);
    return controller.currentSnapshot!;
  } finally { await controller.dispose(); }
}
const agents = (snapshot: SessionSnapshot) => (snapshot.activity ?? []).filter(item => item.kind === 'agent').map(item => item.status);

test('agy: a reply done while its subagent works on shows one background agent: banner, sidebar and counts', async () => {
  // After "Main agent done.": the subagent still runs (agy lists it under the box, its index has it running).
  const running = await snapshotAt(4, false);
  assert.equal(running.status, 'idle');
  assert.deepEqual(agents(running), ['running']);
  assert.equal(running.backgroundWork?.agents, 1);
  assert.match(running.notice ?? '', /本轮已结束，1 个后台代理仍在运行/);
  assert.match(running.background ?? '', /1 个/);
  // agy says it went idle, and its reply to that: nothing runs.
  const done = await snapshotAt(6, true);
  assert.deepEqual(agents(done), ['completed']);
  assert.equal(done.backgroundWork?.agents, 0);
  assert.doesNotMatch(done.notice ?? '', /后台代理/);
  assert.equal(done.background, undefined);
});
