// Regression tests for oversized single JSONL records (> 16 MiB, e.g. large Codex compaction records or huge Agy steps):
// pagination must skip past the oversized line instead of stalling ("history cursor did not move back"), emit a tiny
// parentUuid bridge so earlier turns remain attached, clamp window expansion to MAX_WINDOW, and keep live / goal scans healthy.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Transport, quoteShell as q } from '../src/backend/transport';
import { CodexBackend } from '../src/codex/backend';
import { MAX_WINDOW, codexGoalBeforeScript, decodeCodexOlder, parseCodexGoalBefore, windowOf } from '../src/codex/read';
import { translateLines } from '../src/codex/transcript';
import { AgyBackend } from '../src/agy/backend';
import { emptyLine, liveLines } from '../src/agy/read';
import { lineId } from '../src/agy/transcript';
import { MessageDisplay } from '../src/core/message-display';
import { Controller } from '../src/main/controller';
import type { WorkspaceStore } from '../src/main/store';
import type { Workspace } from '../src/shared/types';

const skipPosix = process.platform === 'win32' ? 'POSIX shell only' : false;
const shown = (display: MessageDisplay) => display.getMessages().map(m => `${m.role}: ${m.text}`);

function codexRow(ordinal: number, type: string, payload: Record<string, unknown>, ts = '2027-01-01T01:00:00.000Z'): string {
  return JSON.stringify({ timestamp: ts, ordinal, type, payload });
}

function codexTurn(startOrdinal: number, turnId: string, prompt: string, reply: string): string[] {
  return [
    codexRow(startOrdinal, 'event_msg', { type: 'task_started', turn_id: turnId, turn_attribution: { turn_trigger: 'user' } }),
    codexRow(startOrdinal + 1, 'event_msg', { type: 'item_completed', turn_id: turnId, item: { type: 'UserMessage', id: `u-${turnId}`, content: [{ type: 'text', text: prompt }] } }),
    codexRow(startOrdinal + 2, 'event_msg', { type: 'item_completed', turn_id: turnId, item: { type: 'AgentMessage', id: `a-${turnId}`, content: [{ type: 'Text', text: reply }] } }),
    codexRow(startOrdinal + 3, 'event_msg', { type: 'task_complete', turn_id: turnId, last_agent_message: reply }),
  ];
}

test('codex oversized single line (>16 MiB): older pagination skips with ordinal bridge, Controller loads earlier turns, .zst fallback & windowOf clamp work', { skip: skipPosix, timeout: 60_000 }, async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'lectern-codex-big-'));
  const work = path.join(root, 'work'), home = path.join(root, 'codex'), day = path.join(home, 'sessions/2027/01/01');
  mkdirSync(work, { recursive: true });
  mkdirSync(day, { recursive: true });
  const thread = '01a2cd2c-0000-7000-8000-000000000001';
  const rolloutPath = path.join(day, `rollout-2027-01-01T01-00-00-${thread}.jsonl`);

  const beforeGiant = [
    codexRow(0, 'session_meta', { id: thread, cwd: work }),
    ...codexTurn(1, 'turn-1', 'first prompt before giant compaction', 'first reply before giant compaction'),
  ];
  // 17 MiB single compacted line (> MAX_WINDOW = 16 MiB), with multi-byte UTF-8 near 1 MiB boundaries to verify LC_ALL=C.
  const utf8Chunk = '汉'.repeat(350_000) + 'x'.repeat(17 * 1024 * 1024 - 350_000 * 3);
  const giantLine = codexRow(5, 'compacted', { message: utf8Chunk });
  const afterGiant = codexTurn(6, 'turn-2', 'second prompt after giant compaction', 'second reply after giant compaction');

  const prefixText = beforeGiant.join('\n') + '\n';
  const giantStart = Buffer.byteLength(prefixText);
  const fullBuf = Buffer.from(prefixText + giantLine + '\n' + afterGiant.join('\n') + '\n');
  writeFileSync(rolloutPath, fullBuf);

  // windowOf must clamp expansion to MAX_WINDOW (16 MiB) rather than overshooting to 32 MiB.
  const win = windowOf(fullBuf.subarray(0, giantStart + Buffer.byteLength(giantLine) + 1), 2 * 1024 * 1024);
  assert.equal(win.aligned, false);
  assert.equal(giantStart + Buffer.byteLength(giantLine) + 1 - win.start, MAX_WINDOW);

  // JS .zst fallback in decodeCodexOlder skips the >16 MiB line identically.
  const zstBefore = giantStart + Buffer.byteLength(giantLine) + 1;
  const zstPage = decodeCodexOlder(Buffer.from('zst 42 0\n'), zstBefore, 3 * 1024 * 1024, fullBuf);
  assert.equal(zstPage.skipped, 1);
  assert.equal(zstPage.start, giantStart);
  assert.ok(zstPage.skippedHead?.includes('"ordinal":5,'));

  const saved = process.env.CODEX_HOME;
  process.env.CODEX_HOME = home;
  const transport = new Transport(undefined, {});
  const workspace: Workspace = { id: 'codex-big', name: 'work', kind: 'local', cwd: work, agent: 'codex' };
  const backend = new CodexBackend(transport, (...args) => ['tmux', '-L', `lcx-big-${process.pid}`, ...args].map(q).join(' '), 'codex', undefined, undefined, { turns: 1, rows: 256 });
  const adapter = {
    readSession: (ws: Workspace, sid: string) => backend.readSession(ws, sid),
    readOlderHistory: (ws: Workspace, sid: string, cursor: { before: number; inode: string; size: number }, sizeMiB?: number) => backend.readOlderHistory(ws, sid, cursor, sizeMiB),
    readGoalBefore: (ws: Workspace, sid: string, cursor: { before: number; inode: string; size: number }) => backend.readGoalBefore(ws, sid, cursor),
    resetRead: (wid: string, sid: string) => backend.resetRead(wid, sid),
    dispose: () => backend.dispose(),
  };
  const controller = new Controller({ get: () => workspace } as unknown as WorkspaceStore, adapter as never);
  try {
    // 1. Direct backend + MessageDisplay verification.
    const first = await backend.readSession(workspace, thread);
    assert.ok(first.olderCursor && first.olderCursor.before === zstBefore, 'first read stops right after the giant line');
    const display = new MessageDisplay(thread);
    display.ingestJsonl(first.jsonl, true, true);
    assert.deepEqual(shown(display), ['user: second prompt after giant compaction', 'assistant: second reply after giant compaction']);

    const skipPage = await backend.readOlderHistory(workspace, thread, first.olderCursor!, 3);
    assert.equal(skipPage.skippedHistoryRecords, 1);
    assert.equal(skipPage.olderCursor?.before, giantStart);
    const bridgeRec = JSON.parse(skipPage.jsonl.toString('utf8').trim()) as { uuid: string; parentUuid: string };
    assert.equal(bridgeRec.uuid, `${thread}:5`);
    assert.equal(bridgeRec.parentUuid, `${thread}:4`);

    const earlierPage = await backend.readOlderHistory(workspace, thread, skipPage.olderCursor!, 3);
    assert.equal(earlierPage.olderCursor, undefined);
    display.prependJsonl(skipPage.jsonl, true, true, false);
    display.prependJsonl(earlierPage.jsonl, false, true, false);
    assert.deepEqual(shown(display), [
      'user: first prompt before giant compaction',
      'assistant: first reply before giant compaction',
      'user: second prompt after giant compaction',
      'assistant: second reply after giant compaction',
    ]);

    // 2. End-to-end Controller.watchSession + Controller.loadEarlierMessages verification.
    backend.resetRead(workspace.id, thread);
    const snap1 = await controller.watchSession(workspace.id, thread);
    assert.equal(snap1.error, undefined);
    assert.equal(snap1.messages.length, 2);
    assert.equal(snap1.historyPage?.hasOlder, true);

    let snap = await controller.loadEarlierMessages(workspace.id, thread, snap1.historyPage!.cursor!);
    assert.equal(snap.error, undefined);
    assert.deepEqual(snap.messages.map(m => `${m.role}: ${m.text}`), [
      'user: first prompt before giant compaction',
      'assistant: first reply before giant compaction',
      'user: second prompt after giant compaction',
      'assistant: second reply after giant compaction',
    ]);
    // repairSlices may leave leading non-message lines (session_meta / task_started) for one final drain.
    if (snap.historyPage?.hasOlder) {
      snap = await controller.loadEarlierMessages(workspace.id, thread, snap.historyPage.cursor!);
      assert.equal(snap.error, undefined);
    }
    assert.equal(snap.historyPage?.hasOlder, false);
  } finally {
    await controller.dispose();
    await transport.dispose();
    if (saved === undefined) delete process.env.CODEX_HOME; else process.env.CODEX_HOME = saved;
    rmSync(root, { recursive: true, force: true });
  }
});

test('codex fillFirstScreen preserves parentUuid bridge when crossing a >16 MiB line in an ancestor segment', { skip: skipPosix, timeout: 60_000 }, async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'lectern-codex-fill-'));
  const work = path.join(root, 'work'), home = path.join(root, 'codex'), day = path.join(home, 'sessions/2027/01/01');
  mkdirSync(work, { recursive: true });
  mkdirSync(day, { recursive: true });
  const thread = '01a2cd2c-0000-7000-8000-000000000002';
  const rewindRollout = '01a2cd2c-0000-7000-8000-000000000003';
  const parentPath = path.join(day, `rollout-2027-01-01T01-00-00-${thread}.jsonl`);
  const childPath = path.join(day, `rollout-2027-01-01T02-00-00-${thread}_${rewindRollout}.jsonl`);

  const parentPrefix = [
    codexRow(0, 'session_meta', { id: thread, cwd: work }),
    ...codexTurn(1, 'turn-1', 'ancestor turn before giant', 'ancestor reply'),
  ].join('\n') + '\n';
  const giant = codexRow(5, 'compacted', { message: 'z'.repeat(17 * 1024 * 1024) }) + '\n';
  const parentBuf = Buffer.from(parentPrefix + giant);
  writeFileSync(parentPath, parentBuf);

  const childLines = [
    codexRow(6, 'session_meta', {
      id: thread,
      cwd: work,
      history_base: { thread_id: thread, end_ordinal_exclusive: 6, end_byte_offset: parentBuf.length },
    }),
    ...codexTurn(7, 'turn-2', 'child turn after rewind', 'child reply'),
  ];
  writeFileSync(childPath, childLines.join('\n') + '\n');

  const saved = process.env.CODEX_HOME;
  process.env.CODEX_HOME = home;
  const transport = new Transport(undefined, {});
  const workspace: Workspace = { id: 'codex-fill', name: 'work', kind: 'local', cwd: work, agent: 'codex' };
  const backend = new CodexBackend(transport, (...args) => ['tmux', '-L', `lcx-fill-${process.pid}`, ...args].map(q).join(' '), 'codex');
  try {
    const first = await backend.readSession(workspace, thread);
    assert.ok((first.skippedHistoryRecords ?? 0) >= 1, 'propagates skipped oversized record count from fillFirstScreen');
    const display = new MessageDisplay(thread);
    display.ingestJsonl(first.jsonl, true, !!first.olderCursor);
    assert.deepEqual(shown(display), [
      'user: ancestor turn before giant',
      'assistant: ancestor reply',
      'user: child turn after rewind',
      'assistant: child reply',
    ]);
  } finally {
    await transport.dispose();
    if (saved === undefined) delete process.env.CODEX_HOME; else process.env.CODEX_HOME = saved;
    rmSync(root, { recursive: true, force: true });
  }
});

test('liveLines emits oversizedHeads (single-chunk and multi-chunk) so Codex parentUuid chain stays unbroken', () => {
  const rollout = '01a2cd2c-0000-7000-8000-000000000004';
  const line0 = codexRow(0, 'session_meta', { id: rollout, cwd: '/tmp' }) + '\n';
  const line1 = codexRow(1, 'compacted', { message: 'a'.repeat(300) }) + '\n';
  const line2 = codexRow(2, 'compacted', { message: 'b'.repeat(320) }) + '\n';
  const line3 = codexRow(3, 'event_msg', { type: 'task_started', turn_id: 't1' }) + '\n';
  const buf = Buffer.from(line0 + line1 + line2 + line3);

  // Split right inside line2 so line1 is single-chunk oversized and line2 spans 3 polls.
  const splitA = Buffer.byteLength(line0) + Buffer.byteLength(line1) + 90;
  const splitB = splitA + 150;
  const r1 = liveLines(buf.subarray(0, splitA), 0, true, emptyLine, 200);
  const r2 = liveLines(buf.subarray(splitA, splitB), splitA, true, r1.pending, 200);
  const r3 = liveLines(buf.subarray(splitB), splitB, true, r2.pending, 200);

  assert.equal(r1.oversized + r2.oversized + r3.oversized, 2);
  const allHeads = [...r1.oversizedHeads, ...r2.oversizedHeads, ...r3.oversizedHeads];
  assert.equal(allHeads.length, 2);
  assert.equal(allHeads[0].offset, Buffer.byteLength(line0));
  assert.equal(allHeads[1].offset, Buffer.byteLength(line0) + Buffer.byteLength(line1));

  const merged = [...r1.lines, ...r2.lines, ...r3.lines, ...allHeads].sort((a, b) => a.offset - b.offset);
  const records = translateLines(merged, { rollout, sessionId: rollout });
  assert.deepEqual(
    records.map(r => [r.uuid, r.parentUuid]),
    [
      [`${rollout}:0`, null],
      [`${rollout}:1`, `${rollout}:0`],
      [`${rollout}:2`, `${rollout}:1`],
      [`${rollout}:3`, `${rollout}:2`],
    ],
  );
});

test('codexGoalBeforeScript grep prefilter detects active, tool-output, and cleared goals past huge non-goal lines', { skip: skipPosix }, () => {
  const root = mkdtempSync(path.join(tmpdir(), 'lectern-codex-goal-pre-'));
  const file = path.join(root, 'rollout.jsonl');
  try {
    const bigNoise = codexRow(0, 'compacted', { message: '汉'.repeat(200_000) }) + '\n';
    const setGoal = codexRow(1, 'event_msg', { type: 'thread_goal_updated', goal: { status: 'active', objective: 'ship v0.6.3' } }) + '\n';
    const toolGoal = codexRow(2, 'response_item', { type: 'function_call_output', call_id: 'c1', output: JSON.stringify({ goal: { status: 'paused', objective: 'verify release' } }) }) + '\n';
    const clearGoal = codexRow(3, 'response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text: '<codex_internal_context source="user_goal">User cleared the goal.</codex_internal_context>' }] }) + '\n';
    writeFileSync(file, bigNoise + setGoal + toolGoal + clearGoal);

    const inode = String(statSync(file).ino);
    const runAt = (before: number) => {
      const out = execFileSync('sh', ['-c', codexGoalBeforeScript(file, inode, before)]).toString('utf8');
      assert.ok(out.startsWith('ok\n'));
      return parseCodexGoalBefore(out.slice(3));
    };

    const offAfterSet = Buffer.byteLength(bigNoise + setGoal);
    const offAfterTool = offAfterSet + Buffer.byteLength(toolGoal);
    const offAfterClear = offAfterTool + Buffer.byteLength(clearGoal);

    assert.equal(runAt(Buffer.byteLength(bigNoise)), undefined);
    assert.deepEqual(runAt(offAfterSet), { kind: 'goal', status: 'active', objective: 'ship v0.6.3' });
    assert.deepEqual(runAt(offAfterTool), { kind: 'goal', status: 'paused', objective: 'verify release' });
    assert.deepEqual(runAt(offAfterClear), { kind: 'cleared' });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('agy older pages: skips a >16 MiB single line with an agy_line parentUuid bridge so earlier turns stay connected', { skip: skipPosix, timeout: 60_000 }, async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'lectern-agy-big-'));
  const conversation = '7c1e2b3a-0000-4000-8000-000000000099';
  const logs = path.join(root, '.gemini', 'antigravity-cli', 'brain', conversation, '.system_generated', 'logs');
  mkdirSync(logs, { recursive: true });
  const transcript = path.join(logs, 'transcript.jsonl');

  const step0 = JSON.stringify({ step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', created_at: '2027-01-01T01:00:00Z', content: '<USER_REQUEST>\nagy prompt 1\n</USER_REQUEST>' });
  const step1 = JSON.stringify({ step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2027-01-01T01:00:01Z', content: 'agy reply 1' });
  // 17 MiB single line (> MAX_OLDER_PAGE = 16 MiB)
  const step2 = JSON.stringify({ step_index: 2, source: 'SYSTEM', type: 'GENERIC', status: 'DONE', created_at: '2027-01-01T01:00:02Z', content: '汉'.repeat(200_000) + 'q'.repeat(17 * 1024 * 1024 - 600_000) });
  const step3 = JSON.stringify({ step_index: 3, source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', created_at: '2027-01-01T01:00:03Z', content: '<USER_REQUEST>\nagy prompt 2\n</USER_REQUEST>' });
  const step4 = JSON.stringify({ step_index: 4, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2027-01-01T01:00:04Z', content: 'agy reply 2' });

  const prefix = `${step0}\n${step1}\n`;
  const step1Offset = Buffer.byteLength(`${step0}\n`);
  const step2Offset = Buffer.byteLength(prefix);
  const full = Buffer.from(`${prefix}${step2}\n${step3}\n${step4}\n`);
  writeFileSync(transcript, full);

  const saved = process.env.HOME;
  process.env.HOME = root;
  const transport = new Transport(undefined, {});
  const workspace: Workspace = { id: 'agy-big', name: 'w', kind: 'local', cwd: root, agent: 'agy' };
  const backend = new AgyBackend(transport, (...args) => ['tmux', '-L', `lagy-big-${process.pid}`, ...args].map(q).join(' '));
  try {
    const first = await backend.readSession(workspace, conversation);
    assert.ok(first.olderCursor && first.olderCursor.before > step2Offset);
    const display = new MessageDisplay(conversation);
    display.ingestJsonl(first.jsonl, true, true);
    assert.deepEqual(shown(display), ['user: agy prompt 2', 'assistant: agy reply 2']);

    const skipPage = await backend.readOlderHistory(workspace, conversation, first.olderCursor!, 16);
    assert.equal(skipPage.skippedHistoryRecords, 1);
    assert.equal(skipPage.olderCursor?.before, step2Offset);
    const bridge = JSON.parse(skipPage.jsonl.toString('utf8').trim()) as { subtype: string; uuid: string; parentUuid: string };
    assert.equal(bridge.subtype, 'agy_line');
    assert.equal(bridge.uuid, lineId(conversation, step2Offset));
    assert.equal(bridge.parentUuid, lineId(conversation, step1Offset));

    const earlier = await backend.readOlderHistory(workspace, conversation, skipPage.olderCursor!, 16);
    assert.equal(earlier.olderCursor, undefined);
    display.prependJsonl(skipPage.jsonl, true, true, false);
    display.prependJsonl(earlier.jsonl, false, true, false);
    assert.deepEqual(shown(display), [
      'user: agy prompt 1',
      'assistant: agy reply 1',
      'user: agy prompt 2',
      'assistant: agy reply 2',
    ]);
  } finally {
    await transport.dispose();
    process.env.HOME = saved;
    rmSync(root, { recursive: true, force: true });
  }
});
