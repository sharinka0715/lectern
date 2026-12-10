import assert from 'node:assert/strict';
import test from 'node:test';
import { backgroundCounts, backgroundNotice } from '../src/core/background-work';
import { MessageDisplay } from '../src/core/message-display';
import { mergeSubagentShells } from '../src/core/subagent-shells';
import { awaitingOwnWork, mergeSubagents } from '../src/core/subagent-status';
import { BACKGROUND_VERSIONS, filesAt, load, paged, readWhole, shellsAt, type Fixture, type Stage } from './helpers/background-count';

// tests/fixtures/background-count-<version>: see tests/helpers/background-count.ts. These check the activity
// (the card's list) and the banner built from it, stage by stage, as the controller builds them
// (activityOf: mergeSubagents, mergeSubagentShells, awaitingOwnWork; backgroundCounts).

/** The activity card's running subagents (their descriptions) and the banner, for a display at a stage,
 * the session's process alive. */
function shown(fixture: Fixture, display: MessageDisplay, stage: Stage) {
  const files = filesAt(fixture, stage);
  const merged = mergeSubagents(display.activity.snapshot(true), files, { live: 'alive' });
  const activity = awaitingOwnWork(mergeSubagentShells(merged, shellsAt(fixture, stage), { live: 'alive',
    notice: task => display.activity.unclaimedNotice(task), files }), files);
  const agents = activity.filter(item => item.kind === 'agent');
  const counts = backgroundCounts(activity, display.pendingBackground, 'busy', undefined, true);
  return {
    running: agents.filter(item => item.status === 'running').map(item => item.title.replace('Count helper ', '')).sort().join(','),
    waiting: agents.filter(item => item.awaitingOwnWork).map(item => item.title.replace('Count helper ', '')).join(','),
    counted: counts.agents, idle: display.status === 'idle',
    // After the reply (the controller shows it while the conversation is idle).
    notice: display.status === 'idle' ? backgroundNotice(counts) : undefined,
  };
}

// Running, as the card lists them, at each stage. W waits on its own background shells from its first
// report until its second shell has ended; N waits on its own subagent NN. The process is alive throughout
// (the resume stages are the controller's: background-banner-controller.test.ts).
const RUNNING: Record<string, string> = {
  'earlier: A and B launched': 'A,B', 'earlier: second turn while A and B run': 'A,B', 'between: A reported': 'B',
  'burst: C and D launched': 'B,C,D', 'burst: both reported': 'B', 'burst: settled': 'B',
  'interim: W reported with its shell running': 'B,W', 'interim: settled': 'B,W',
  'interim: W notified again': 'B,W', 'interim: settled again': 'B,W', 'interim: W notified a third time': 'B', 'interim: final': 'B',
  'taskstop: S stopped': 'B', 'taskstop: settled': 'B', 'nested: settled': 'B,N,NN',
  'nested: NN and then N reported': 'B', 'nested: done': 'B', 'uistop: U launched': 'B,U', 'uistop: settled': '',
  'uistop: E launched': 'E', 'interrupt: stopped': 'E', 'bang: command ran': 'E',
};
const WAITING: Record<string, string> = { 'interim: W reported with its shell running': 'W', 'interim: settled': 'W', 'interim: W notified again': 'W',
  'interim: settled again': 'W', 'nested: settled': 'N' };

for (const version of BACKGROUND_VERSIONS) {
  test(`${version}: the banner counts exactly the background subagents the activity card shows running, at every stage`, () => {
    const fixture = load(version);
    for (const stage of fixture.stages.filter(stage => stage.name in RUNNING)) {
      const view = shown(fixture, readWhole(fixture, stage.records), stage), where = `${version} ${stage.name}`;
      assert.equal(view.running, RUNNING[stage.name], where);
      assert.equal(view.waiting, WAITING[stage.name] ?? '', `${where}: waiting on its own work`);
      assert.equal(view.counted, view.running ? view.running.split(',').length : 0, where);
      assert.equal(view.notice, view.counted && view.idle ? `本轮已结束，${view.counted} 个后台代理仍在运行。` : undefined, where);
    }
  });

  test(`${version}: tail-first pages, small live reads and one whole read give the same card and banner`, () => {
    const fixture = load(version);
    for (const stage of fixture.stages.filter(stage => stage.name in RUNNING)) {
      const rows = fixture.rows.slice(0, stage.records), expected = shown(fixture, readWhole(fixture, stage.records), stage);
      for (const cut of [1, Math.floor(rows.length / 3), Math.floor(rows.length / 2), rows.length - 3].filter(cut => cut > 0 && cut < rows.length))
        assert.deepEqual(shown(fixture, paged(fixture, rows, cut, 7), stage), expected, `${version} ${stage.name}: opened at record ${cut}`);
      const live = new MessageDisplay(fixture.sid), text = rows.map(row => JSON.stringify(row) + '\n').join('');
      for (let i = 0; i < text.length; i += 4096) live.ingestJsonl(text.slice(i, i + 4096));
      assert.deepEqual(shown(fixture, live, stage), expected, `${version} ${stage.name}: live reads`);
    }
  });

  test(`${version}: turn_duration's pendingBackgroundAgentCount, as Claude Code writes it`, () => {
    const fixture = load(version), at = (name: string) => fixture.stage(name).turnDurations.at(-1)!.agents;
    // Subagents launched in an earlier turn count.
    assert.equal(at('earlier: second turn while A and B run'), 2);
    // One that reported while its own background shells run does not: Claude Code no longer waits for its report.
    assert.equal(at('interim: settled'), 1);
    assert.equal(at('interim: settled again'), 1);
    // Stopped by TaskStop or from the terminal: no longer counted; nor after the process ended and the session was resumed.
    assert.equal(at('taskstop: settled'), 1);
    assert.equal(at('uistop: settled'), 0);
    assert.equal(at('resume: settled'), 0);
    // A reply stopped with Esc writes none.
    assert.equal(fixture.stage('interrupt: stopped').turnDurations.length, fixture.stage('uistop: E launched').turnDurations.length);
  });

  test(`${version}: a later notice of a subagent that already reported while its shells run is not taken off the turn_duration count again`, () => {
    const fixture = load(version);
    // The main transcript right after W's second report was delivered, before the reply to it (a live read can
    // stop there; in the user's session no reply followed, 2026-12-10): the count after its first report already
    // left W out, B still runs.
    const settled = fixture.stage('interim: settled');
    const delivered = fixture.rows.findIndex((row, index) => index >= settled.records && row.type === 'user' &&
      JSON.stringify(row.message ?? '').includes('Count helper W'));
    assert.ok(delivered > 0, 'the second report');
    assert.equal(readWhole(fixture, delivered + 1).pendingBackground?.agents, settled.turnDurations.at(-1)!.agents);
  });
}
