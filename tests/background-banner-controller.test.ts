import assert from 'node:assert/strict';
import test from 'node:test';
import type { ReadResult } from '../src/backend';
import { Controller } from '../src/main/controller';
import type { WorkspaceStore } from '../src/main/store';
import type { SessionSnapshot } from '../src/shared/types';
import { BACKGROUND_VERSIONS, encode, filesAt, load, shellsAt, type Fixture } from './helpers/background-count';

// The banner above the conversation and the activity card, as the controller publishes them for the
// session of tests/fixtures/background-count-<version> at a stage (see tests/helpers/background-count.ts):
// its transcript so far, its subagent folder and W's background shells as the poll reads them. Claude Code
// runs it in a Lectern pane (busy with its background work, the input box empty) unless the stage is after
// the process ended.
const box = '❯ \n' + '─'.repeat(40) + '\n  ? for shortcuts\n';

async function snapshotAt(fixture: Fixture, name: string, { alive = true, since }: { alive?: boolean; since?: number } = {}): Promise<SessionSnapshot> {
  const stage = fixture.stage(name), workspace = { id: 'bgc', kind: 'local', cwd: '/tmp/ccm-sandbox/work' };
  let first = true;
  const backend = {
    resetRead() {}, dispose() {}, isSshDisconnected: () => false,
    readSession: async (): Promise<ReadResult> => {
      const jsonl = Buffer.from(first ? encode(fixture.rows.slice(0, stage.records)) : ''), reset = first;
      first = false;
      return { session: { id: fixture.sid, title: 'Chat', mapping: 'exact', ...(alive && { paneId: '%5' }), status: 'idle' }, ...(alive && { panePid: 42 }),
        viewport: alive ? box : '', screen: alive ? box : '', ...(alive && { nativeStatus: 'busy' }), active: alive, jsonl, reset, hasMore: false,
        ...(since !== undefined && { nativeStartedAt: since }),
        subagents: { revision: 1, files: filesAt(fixture, stage) }, subagentShells: { revision: 1, shells: shellsAt(fixture, stage) } } as unknown as ReadResult;
    },
  };
  const controller = new Controller({ get: () => workspace } as unknown as WorkspaceStore, backend as never);
  try {
    await controller.watchSession(workspace.id, fixture.sid);
    await controller.refresh(workspace.id, fixture.sid);
    return controller.currentSnapshot!;
  } finally { await controller.dispose(); }
}
const agents = (snapshot: SessionSnapshot) => Object.fromEntries((snapshot.activity ?? []).filter(item => item.kind === 'agent')
  .map(item => [item.title.replace('Count helper ', ''), item.status + (item.awaitingOwnWork ? ' (waiting)' : '')]));
const banner = (count: number) => `本轮已结束，${count} 个后台代理仍在运行。`;

for (const version of BACKGROUND_VERSIONS) {
  test(`${version}: a subagent waiting on its own background shells is still going, in the card, the sidebar and the banner`, async () => {
    const fixture = load(version);
    for (const name of ['interim: settled', 'interim: settled again']) {
      const snapshot = await snapshotAt(fixture, name);
      // Claude Code's count left W out from its first report (turn_duration 1): W resumes when a shell ends.
      assert.equal(fixture.stage(name).turnDurations.at(-1)!.agents, 1);
      assert.equal(agents(snapshot).W, 'running (waiting)', `${version} ${name}`);
      assert.equal(agents(snapshot).B, 'running', `${version} ${name}`);
      assert.equal(snapshot.backgroundWork?.agents, 2, `${version} ${name}`);
      assert.equal(snapshot.notice, banner(2), `${version} ${name}`);
    }
    // Its last shell ended and it reported for good: done.
    const final = await snapshotAt(fixture, 'interim: final');
    assert.equal(agents(final).W, 'completed');
    assert.equal(final.notice, banner(1));
  });

  test(`${version}: a subagent waiting on a subagent of its own is still going, as Claude Code counts it`, async () => {
    const snapshot = await snapshotAt(load(version), 'nested: settled');
    assert.deepEqual([agents(snapshot).N, agents(snapshot).NN], ['running (waiting)', 'running']);
    assert.equal(snapshot.notice, banner(3));
  });

  test(`${version}: a reply stopped with Esc (no turn_duration) still shows the banner`, async () => {
    const snapshot = await snapshotAt(load(version), 'interrupt: stopped');
    assert.equal(snapshot.status, 'idle');
    assert.equal(snapshot.notice, banner(1));
  });

  test(`${version}: no banner once the process that ran the subagents has ended, nor after a resume`, async () => {
    const fixture = load(version);
    // Its last turn_duration still counts E; E went with the process.
    assert.equal(fixture.stage('resume: process ended').turnDurations.at(-1)!.agents, 1);
    const ended = await snapshotAt(fixture, 'resume: process ended', { alive: false });
    assert.equal(ended.notice, undefined);
    assert.equal(agents(ended).E, 'interrupted');
    const resumed = fixture.stage('resume: resumed'), start = fixture.rows.slice(fixture.stage('resume: process ended').records, resumed.records)
      .map(row => row.timestamp).find((at): at is string => typeof at === 'string');
    const after = await snapshotAt(fixture, 'resume: resumed', { since: Date.parse(start!) - 2000 });
    assert.equal(after.notice, undefined);
  });

  test(`${version}: every subagent stopped from the terminal: nothing running, no banner`, async () => {
    const snapshot = await snapshotAt(load(version), 'uistop: settled');
    assert.deepEqual([agents(snapshot).B, agents(snapshot).U], ['stopped', 'stopped']);
    assert.equal(snapshot.notice, undefined);
  });
}
