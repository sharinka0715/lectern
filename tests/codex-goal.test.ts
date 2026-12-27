import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MessageDisplay } from '../src/core/message-display';
import { observeGoal } from '../src/main/goal-observation';
import { parseCodexScreen } from '../src/codex/screen';
import { codexGoalIndicator } from '../src/codex/goal';
import { codexGoalBeforeScript, parseCodexGoalBefore } from '../src/codex/read';
import { CodexTopology, translateLines, type CodexLine } from '../src/codex/transcript';
import type { JsonRecord } from '../src/core/jsonl';

const ROLLOUT = '01a28888-0000-7000-8000-000000000001';
const SID = ROLLOUT;
const encode = (records: JsonRecord[]) => Buffer.from(records.map(r => JSON.stringify(r)).join('\n') + '\n');

function mkRollout() {
  let ord = 0, sec = 0;
  const raw: string[] = [];
  const push = (type: string, payload: JsonRecord) => {
    const timestamp = `2026-12-27T04:00:${String(sec++).padStart(2, '0')}.000Z`;
    raw.push(JSON.stringify({ timestamp, ordinal: ord++, type, payload }));
  };
  const userGoalNote = (body: string) => push('response_item', { type: 'message', role: 'user',
    content: [{ type: 'input_text', text: `<codex_internal_context source="user_goal">\n${body}\n</codex_internal_context>` }] });
  const goalEvent = (objective: string, status: string, tokensUsed = 0, timeUsedSeconds = 0) =>
    push('event_msg', { type: 'thread_goal_updated', threadId: SID, goal: { threadId: SID, objective, status, tokensUsed, timeUsedSeconds } });
  const turnStart = (turnId: string) => push('event_msg', { type: 'task_started', turn_id: turnId, turn_attribution: { turn_id: turnId, turn_trigger: 'user' } });
  const turnComplete = (turnId: string) => push('event_msg', { type: 'task_complete', turn_id: turnId, duration_ms: 500 });
  const agentMsg = (turnId: string, text: string, phase = 'final_answer') =>
    push('event_msg', { type: 'item_completed', turn_id: turnId, item: { type: 'AgentMessage', id: `am-${ord}`, phase, content: [{ type: 'Text', text }] } });
  const goalTool = (callId: string, name: 'create_goal' | 'update_goal', args: JsonRecord, goal: JsonRecord) => {
    push('response_item', { type: 'function_call', call_id: callId, name, namespace: 'goal', arguments: JSON.stringify(args) });
    push('response_item', { type: 'function_call_output', call_id: callId, output: JSON.stringify({ goal }) });
  };
  const lines = (): CodexLine[] => {
    let offset = 0;
    return raw.map(text => { const item = { text, offset }; offset += Buffer.byteLength(text) + 1; return item; });
  };
  const run = (limit?: number) => {
    const slice = limit === undefined ? lines() : lines().slice(0, limit);
    const records = translateLines(slice, { rollout: ROLLOUT, sessionId: SID, cwd: '/work' }, new CodexTopology());
    const display = new MessageDisplay(SID);
    display.ingestJsonl(encode(records), true, false);
    return { display, records };
  };
  return { raw, push, userGoalNote, goalEvent, turnStart, turnComplete, agentMsg, goalTool, lines, run };
}

test('codex goal: all 6 statuses (active, paused, blocked, usage_limited, budget_limited, complete) and /goal resume', () => {
  const r = mkRollout();
  // 1) Set goal -> Esc/pause at 0 tokens -> /goal resume at 0 tokens (must NOT fabricate duplicate /goal prompt)
  r.userGoalNote('User set the goal: Ship all tests.');
  r.goalEvent('Ship all tests.', 'active', 0, 0);
  assert.deepEqual([r.run().display.goal?.current?.status, r.run().display.goal?.current?.phase], ['active', 'set']);
  r.goalEvent('Ship all tests.', 'paused', 0, 0);
  assert.equal(r.run().display.goal?.current?.phase, 'paused');
  r.userGoalNote('User set goal status: "active".');
  r.goalEvent('Ship all tests.', 'active', 0, 0);
  const afterZeroResume = r.run().display;
  assert.equal(afterZeroResume.goal?.current?.phase, 'set');
  assert.ok(afterZeroResume.getMessages().filter(m => m.role === 'user').length <= 1, 'resume at 0 tokens must not create a second /goal prompt');
  // 2) Model calls update_goal(blocked) with reason -> paused (stalled), consistent with codexGoalIndicator & observeGoal
  r.turnStart('t1');
  r.goalTool('c1', 'update_goal', { status: 'blocked', reason: 'waiting for API key' }, { objective: 'Ship all tests.', status: 'blocked', tokensUsed: 1200, timeUsedSeconds: 15 });
  r.goalEvent('Ship all tests.', 'blocked', 1200, 15); // duplicate status event must be deduped
  r.agentMsg('t1', 'Stalled on API key.');
  r.turnComplete('t1');
  const blocked = r.run().display;
  assert.deepEqual(blocked.getMessages().filter(m => m.role === 'user').map(m => m.text), ['/goal Ship all tests.'], 'single /goal prompt across pause/resume');
  assert.equal(blocked.goal?.current?.status, 'active');
  assert.equal(blocked.goal?.current?.phase, 'paused');
  assert.match(blocked.goal?.current?.notice ?? '', /stalled: waiting for API key/);
  // Verify observeGoal across repeated polls with Codex's "Goal stalled (/goal resume)" hint never wipes condition
  const stalledScreen = parseCodexScreen(['• Ready', '─'.repeat(80), '› ', '─'.repeat(80), '  ← for agents · ? for shortcuts                     Goal stalled (/goal resume)'].join('\n'));
  const { indicator } = codexGoalIndicator(stalledScreen);
  assert.deepEqual(indicator, { state: 'paused' });
  const observed = observeGoal({ records: blocked.goal?.current, source: 'transcript', live: true, indicator, present: 3, absent: 0, checking: false });
  assert.equal(observed?.status, 'active');
  assert.equal(observed?.phase, 'paused');
  assert.equal(observed?.condition, 'Ship all tests.');
  // 3) /goal resume after tokensUsed > 0 -> un-pauses back to active
  r.userGoalNote('User set goal status: "active".');
  r.goalEvent('Ship all tests.', 'active', 1200, 15);
  assert.equal(r.run().display.goal?.current?.phase, 'set');
  // 4) usage_limited -> paused with usage limit notice, then resumed and completed
  r.goalEvent('Ship all tests.', 'usage_limited', 2400, 40);
  const limited = r.run().display.goal?.current!;
  assert.equal(limited.status, 'active');
  assert.equal(limited.phase, 'paused');
  assert.match(limited.notice ?? '', /usage limit reached/);
  r.userGoalNote('User set goal status: "active".');
  r.goalEvent('Ship all tests.', 'active', 2400, 40);
  r.turnStart('t2');
  r.goalTool('c2', 'update_goal', { status: 'complete' }, { objective: 'Ship all tests.', status: 'complete', tokensUsed: 3200, timeUsedSeconds: 65 });
  r.goalEvent('Ship all tests.', 'complete', 3200, 65);
  r.agentMsg('t2', 'All tests shipped!');
  r.turnComplete('t2');
  const met = r.run().display.goal?.current!;
  assert.equal(met.status, 'met');
  assert.deepEqual([met.result?.tokens, met.result?.durationMs], [3200, 65000]);
  // 5) Codex writes "User cleared the goal." right after a completed goal before setting a new one: must NOT overwrite met with cleared
  r.userGoalNote('User cleared the goal.');
  assert.equal(r.run().display.goal?.current?.status, 'met');
});

test('codex goal: budget_limited fails with metrics, /goal clear preserves condition, and readGoalBefore scans rollout prefix', () => {
  const r = mkRollout();
  r.userGoalNote('User set the goal: Keep going.');
  r.goalEvent('Keep going.', 'active', 0, 0);
  r.userGoalNote('User cleared the goal.');
  const cleared = r.run().display.goal?.current!;
  assert.equal(cleared.status, 'cleared');
  assert.equal(cleared.condition, 'Keep going.');
  // Model-created goal hitting budget_limited
  r.turnStart('t3');
  r.goalTool('c3', 'create_goal', { objective: 'Autonomous task' }, { objective: 'Autonomous task', status: 'active', tokensUsed: 0, timeUsedSeconds: 0 });
  r.goalEvent('Autonomous task', 'budget_limited', 99000, 300);
  r.turnComplete('t3');
  const failed = r.run().display.goal?.current!;
  assert.equal(failed.status, 'failed');
  assert.equal(failed.condition, 'Autonomous task');
  assert.deepEqual([failed.result?.reason, failed.result?.tokens, failed.result?.durationMs], ['budget_limited', 99000, 300000]);
  // codexGoalBeforeScript + parseCodexGoalBefore on a real temp rollout file
  const dir = mkdtempSync(join(tmpdir(), 'lectern-codex-goal-before-'));
  try {
    const file = join(dir, 'rollout.jsonl');
    const r2 = mkRollout();
    r2.userGoalNote('User set the goal: Active before cursor');
    r2.goalEvent('Active before cursor', 'active', 0, 0);
    const activeBytes = Buffer.byteLength(r2.raw.join('\n') + '\n');
    r2.goalEvent('Active before cursor', 'blocked', 500, 10);
    const blockedBytes = Buffer.byteLength(r2.raw.join('\n') + '\n');
    r2.userGoalNote('User cleared the goal.');
    const clearedBytes = Buffer.byteLength(r2.raw.join('\n') + '\n');
    writeFileSync(file, r2.raw.join('\n') + '\n');
    const inode = String(statSync(file).ino);
    const scanAt = (before: number) => {
      const out = execFileSync('sh', ['-c', codexGoalBeforeScript(file, inode, before)]).toString('utf8');
      assert.ok(out.startsWith('ok\n'));
      return parseCodexGoalBefore(out.slice(3));
    };
    assert.deepEqual(scanAt(activeBytes), { kind: 'goal', objective: 'Active before cursor', status: 'active' });
    assert.deepEqual(scanAt(blockedBytes), { kind: 'goal', objective: 'Active before cursor', status: 'blocked' });
    assert.deepEqual(scanAt(clearedBytes), { kind: 'cleared' });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
