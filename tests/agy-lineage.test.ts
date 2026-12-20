// Antigravity CLI /fork lineage (src/agy/lineage.ts): reading pre-fork context from parent transcript.jsonl files
// bounded by parent_references and copied step timestamps in conversations/<fork>.db, including chained forks
// (A -> B -> C), post-fork parent continuations/rewinds, missing-to-created fork JSONL transition, cross-segment
// older-history paging and cross-segment turn-index scanning.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AgyBackend } from '../src/agy/backend';
import {
  AGY_SEGMENT_END_AWK,
  AGY_SEGMENT_END_PERL,
  agyOlderTarget,
  agyParentRefsScript,
  parseAgyParentRefs,
  type AgyForkParent,
} from '../src/agy/lineage';
import { completeLines } from '../src/agy/read';
import { lineId } from '../src/agy/transcript';
import { repairSlices } from '../src/backend/transcript-pages';
import { Transport, quoteShell as q } from '../src/backend/transport';
import { MessageDisplay } from '../src/core/message-display';
import type { Workspace } from '../src/shared/types';

const skip = process.platform === 'win32' ? 'POSIX shell' : false;
const CONV_A = '11111111-1111-4111-8111-111111111111';
const CONV_B = '22222222-2222-4222-8222-222222222222';
const CONV_B0 = '33333333-3333-4333-8333-333333333333';
const CONV_C = '44444444-4444-4444-8444-444444444444';

function varint(value: number): number[] {
  const out: number[] = [];
  let v = value;
  while (v >= 0x80) { out.push((v & 0x7f) | 0x80); v = Math.floor(v / 128); }
  out.push(v);
  return out;
}
function pbVarint(field: number, value: number): Buffer {
  return Buffer.from([...varint(field * 8), ...varint(value)]);
}
function pbBytes(field: number, value: string | Buffer): Buffer {
  const bytes = typeof value === 'string' ? Buffer.from(value, 'utf8') : value;
  return Buffer.from([...varint(field * 8 + 2), ...varint(bytes.length), ...bytes]);
}
/** Encodes a `parent_references.data` protobuf matching agy's on-disk schema (field 2 = endStep, field 5 = refType, field 6 = parent UUID). */
function encodeParentRef(parentId: string, endStep: number, refType = 2): Buffer {
  return Buffer.concat([
    pbBytes(1, parentId),
    pbVarint(2, endStep),
    pbVarint(3, 4),
    pbVarint(4, 15),
    pbVarint(5, refType),
    pbBytes(6, parentId),
  ]);
}
/** Encodes a `steps.metadata` protobuf with field 1 = created Timestamp, field 7 = ended Timestamp. */
function encodeStepMeta(createdIso: string, endedIso?: string): Buffer {
  const ts = (iso: string) => pbVarint(1, Math.floor(Date.parse(iso) / 1000));
  return Buffer.concat([
    pbBytes(1, ts(createdIso)),
    ...(endedIso ? [pbBytes(7, ts(endedIso))] : []),
  ]);
}

function userLine(step: number, text: string, createdAt: string) {
  return JSON.stringify({
    step_index: step,
    source: 'USER_EXPLICIT',
    type: 'USER_INPUT',
    status: 'DONE',
    created_at: createdAt,
    content: `<USER_REQUEST>\n${text}\n</USER_REQUEST>`,
  });
}
function replyLine(step: number, text: string, createdAt: string) {
  return JSON.stringify({
    step_index: step,
    source: 'MODEL',
    type: 'PLANNER_RESPONSE',
    status: 'DONE',
    created_at: createdAt,
    content: text,
    model: 'gemini-test',
  });
}
function checkpointLine(step: number, summary: string, createdAt: string) {
  return JSON.stringify({
    step_index: step,
    source: 'SYSTEM',
    type: 'CHECKPOINT',
    status: 'DONE',
    created_at: createdAt,
    content: summary,
  });
}

function writeTranscript(home: string, conv: string, lines: string[]): string {
  const dir = join(home, '.gemini', 'antigravity-cli', 'brain', conv, '.system_generated', 'logs');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'transcript.jsonl');
  writeFileSync(file, lines.join('\n') + '\n');
  return file;
}

function createAgyDb(home: string, conv: string, steps: { idx: number; created: string; ended?: string }[], refs: AgyForkParent[]) {
  const dir = join(home, '.gemini', 'antigravity-cli', 'conversations');
  mkdirSync(dir, { recursive: true });
  const dbPath = join(dir, `${conv}.db`);
  const sql = [
    'CREATE TABLE IF NOT EXISTS parent_references (idx INTEGER PRIMARY KEY, data BLOB);',
    'CREATE TABLE IF NOT EXISTS steps (idx INTEGER PRIMARY KEY, metadata BLOB, step_payload BLOB);',
    ...refs.map((ref, idx) => `INSERT INTO parent_references(idx, data) VALUES(${idx}, X'${encodeParentRef(ref.conversation, ref.endStep).toString('hex')}');`),
    ...steps.map(step => `INSERT INTO steps(idx, metadata, step_payload) VALUES(${step.idx}, X'${encodeStepMeta(step.created, step.ended).toString('hex')}', X'');`),
  ].join('\n');
  execFileSync('sh', ['-c', `
if command -v sqlite3 >/dev/null 2>&1; then
  sqlite3 "$1"
elif command -v python3 >/dev/null 2>&1; then
  python3 -u -c 'import sqlite3, sys; c = sqlite3.connect(sys.argv[1]); c.executescript(sys.stdin.read()); c.commit()' "$1"
else
  exit 1
fi`, 'sh', dbPath], { input: sql });
}

test('parseAgyParentRefs: decodes single, chained, non-fork, non-fork ref types, and guards cycles', () => {
  assert.equal(parseAgyParentRefs('none', CONV_B), undefined);
  assert.deepEqual(parseAgyParentRefs('[]', CONV_A), []);
  const rows = JSON.stringify([
    { idx: 1, d: encodeParentRef(CONV_B, 5, 2).toString('hex') },
    { idx: 0, d: encodeParentRef(CONV_A, 3, 2).toString('hex') },
    { idx: 2, d: encodeParentRef(CONV_C, 7, 2).toString('hex') }, // self: skipped
    { idx: 3, d: encodeParentRef(CONV_B0, 9, 1).toString('hex') }, // refType !== 2: skipped
    { idx: 4, d: encodeParentRef(CONV_A, 11, 2).toString('hex') }, // non-consecutive cycle: skipped
  ]);
  assert.deepEqual(parseAgyParentRefs(rows, CONV_C), [
    { conversation: CONV_A, endStep: 3 },
    { conversation: CONV_B, endStep: 5 },
  ]);

  // Consecutive rows for the same ancestor come from in-conversation rewinds before the fork (e.g. A@250, A@254,
  // A@3190); keep the last consecutive entry so the fork loads through the actual branch point.
  const rewoundRows = JSON.stringify([
    { idx: 0, d: encodeParentRef(CONV_A, 250, 2).toString('hex') },
    { idx: 1, d: encodeParentRef(CONV_A, 254, 2).toString('hex') },
    { idx: 2, d: encodeParentRef(CONV_A, 3190, 2).toString('hex') },
  ]);
  assert.deepEqual(parseAgyParentRefs(rewoundRows, CONV_B), [
    { conversation: CONV_A, endStep: 3190 },
  ]);

  // Chained fork where both A and B rewound before being forked, plus a rewind inside self C.
  const chainedRewound = JSON.stringify([
    { idx: 0, d: encodeParentRef(CONV_A, 50, 2).toString('hex') },
    { idx: 1, d: encodeParentRef(CONV_A, 100, 2).toString('hex') },
    { idx: 2, d: encodeParentRef(CONV_B, 120, 2).toString('hex') },
    { idx: 3, d: encodeParentRef(CONV_B, 200, 2).toString('hex') },
    { idx: 4, d: encodeParentRef(CONV_C, 210, 2).toString('hex') },
  ]);
  assert.deepEqual(parseAgyParentRefs(chainedRewound, CONV_C), [
    { conversation: CONV_A, endStep: 100 },
    { conversation: CONV_B, endStep: 200 },
  ]);
});

test('AGY_SEGMENT_END_AWK and AGY_SEGMENT_END_PERL agree on continuations, pre-fork rewinds, post-fork rewinds, and omitted endStep', { skip }, () => {
  const root = mkdtempSync(join(tmpdir(), 'lectern-agy-segend-'));
  try {
    const file = join(root, 'transcript.jsonl');
    const lines = [
      userLine(0, 'turn 1', '2026-12-16T10:00:00Z'),
      replyLine(1, 'reply 1', '2026-12-16T10:00:05Z'),
      userLine(2, 'rewound away', '2026-12-16T10:00:10Z'),
      replyLine(3, 'rewound reply', '2026-12-16T10:00:15Z'),
      userLine(2, 'kept turn 2', '2026-12-16T10:01:00Z'),
      replyLine(3, 'kept reply 2', '2026-12-16T10:01:05Z'), // <-- fork point (line index 5)
      userLine(4, 'parent continued after fork', '2026-12-16T10:02:00Z'),
      replyLine(5, 'parent post-fork reply', '2026-12-16T10:02:05Z'),
      userLine(2, 'parent rewound after fork', '2026-12-16T10:03:00Z'),
      replyLine(3, 'parent post-fork rewind reply', '2026-12-16T10:03:05Z'),
    ];
    writeFileSync(file, lines.join('\n') + '\n');
    const parsed = completeLines(Buffer.from(lines.join('\n') + '\n'), true, 0).lines;
    const expectedForkEnd = parsed[6].offset; // byte right after line index 5

    const runBoth = (endStep: number, targets: string, maxStamp: string) => {
      const awkOut = execFileSync('awk', ['-v', `END_STEP=${endStep}`, '-v', `TARGETS=${targets}`, '-v', `MAX_STAMP=${maxStamp}`, AGY_SEGMENT_END_AWK, file], { encoding: 'utf8' }).trim();
      const perlOut = execFileSync('perl', ['-C0', '-e', AGY_SEGMENT_END_PERL, file, String(endStep), targets, maxStamp], { encoding: 'utf8' }).trim();
      assert.equal(perlOut, awkOut, 'awk and perl must match byte-for-byte');
      return Number(awkOut);
    };

    // Exact match on kept step 3 (skips pre-fork rewind at 10:00:15 AND post-fork rewind at 10:03:05).
    const targets = '3:2026-12-16T10:01:04,2026-12-16T10:01:05,2026-12-16T10:01:06;2:2026-12-16T10:00:59,2026-12-16T10:01:00,2026-12-16T10:01:01';
    assert.equal(runBoth(3, targets, '2026-12-16T10:01:06'), expectedForkEnd);

    // Omitted endStep (endStep=4 missing from anchors match, falls back to step 3 anchor).
    assert.equal(runBoth(4, '4:2026-12-16T10:01:20;' + targets, '2026-12-16T10:01:21'), expectedForkEnd);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('AgyBackend: forked conversation shows pre-fork context before first message, excludes parent post-fork turns/rewinds, and appends cleanly', { skip }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'lectern-agy-lineage-'));
  const savedHome = process.env.HOME;
  process.env.HOME = root;
  const transport = new Transport(undefined, {});
  try {
    // Parent A: 2 turns before fork (with a pre-fork rewind on turn 2), then continued AND rewound AFTER fork.
    const aLines = [
      userLine(0, 'A turn 1', '2026-12-16T10:00:00Z'),
      replyLine(1, 'A reply 1', '2026-12-16T10:00:05Z'),
      userLine(2, 'A abandoned turn 2', '2026-12-16T10:00:10Z'),
      replyLine(3, 'A abandoned reply 2', '2026-12-16T10:00:15Z'),
      userLine(2, 'A kept turn 2', '2026-12-16T10:01:00Z'),
      replyLine(3, 'A kept reply 2', '2026-12-16T10:01:05Z'),
      userLine(4, 'A post-fork turn 3', '2026-12-16T10:02:00Z'),
      replyLine(5, 'A post-fork reply 3', '2026-12-16T10:02:05Z'),
      userLine(2, 'A post-fork rewind turn 2', '2026-12-16T10:03:00Z'),
      replyLine(3, 'A post-fork rewind reply 2', '2026-12-16T10:03:05Z'),
    ];
    writeTranscript(root, CONV_A, aLines);
    const aParsed = completeLines(Buffer.from(aLines.join('\n') + '\n'), true, 0).lines;

    // Fork B: copied steps 0..3 into B.db, parent_references -> A@3, NO brain/B/.../transcript.jsonl yet.
    createAgyDb(root, CONV_B, [
      { idx: 0, created: '2026-12-16T10:00:00Z' },
      { idx: 1, created: '2026-12-16T10:00:05Z', ended: '2026-12-16T10:00:07Z' },
      { idx: 2, created: '2026-12-16T10:01:00Z' },
      { idx: 3, created: '2026-12-16T10:01:05Z', ended: '2026-12-16T10:01:08Z' },
    ], [{ conversation: CONV_A, endStep: 3 }]);

    const backend = new AgyBackend(transport, (...args) => ['tmux', ...args.map(q)].join(' '));
    const workspace: Workspace = { id: 'w1', name: 'w1', kind: 'local', cwd: root, agent: 'agy' };
    const display = new MessageDisplay(CONV_B);

    // 1. Right after /fork (B's transcript.jsonl does not exist yet): pre-fork context loads immediately!
    const first = await backend.readSession(workspace, CONV_B);
    assert.equal(first.reset, true);
    display.ingestJsonl(first.jsonl, first.reset, !!first.olderCursor);
    const texts1 = display.getMessages().map(m => `${m.role}:${m.text}`);
    assert.deepEqual(texts1, [
      'user:A turn 1',
      'assistant:A reply 1',
      'user:A kept turn 2',
      'assistant:A kept reply 2',
    ], 'pre-fork context shows immediately and excludes abandoned/post-fork turns and post-fork rewinds');
    assert.equal(display.getMessages()[3].timing?.at, '2026-12-16T10:01:08.000Z', 'reply end time comes from fork db');

    // 2. Next poll while B's transcript.jsonl is still missing: incremental no-op (no reset/flicker).
    const second = await backend.readSession(workspace, CONV_B);
    assert.equal(second.reset, false);
    assert.equal(second.jsonl.length, 0);

    // 3. First message written in B (starts at step 4): incremental append with parent = A's kept step 3!
    writeTranscript(root, CONV_B, [
      userLine(4, 'B turn 3', '2026-12-16T10:05:00Z'),
      replyLine(5, 'B reply 3', '2026-12-16T10:05:05Z'),
    ]);
    const third = await backend.readSession(workspace, CONV_B);
    assert.equal(third.reset, false, 'creating fork jsonl appends cleanly without resetting');
    const thirdRecords = third.jsonl.toString('utf8').trim().split('\n').map(l => JSON.parse(l));
    assert.equal(thirdRecords[0].parentUuid, lineId(CONV_A, aParsed[5].offset), 'B step 4 links to A kept step 3');
    display.ingestJsonl(third.jsonl, third.reset);
    assert.deepEqual(display.getMessages().map(m => `${m.role}:${m.text}`), [
      'user:A turn 1',
      'assistant:A reply 1',
      'user:A kept turn 2',
      'assistant:A kept reply 2',
      'user:B turn 3',
      'assistant:B reply 3',
    ]);
  } finally {
    await transport.dispose();
    process.env.HOME = savedHome;
    rmSync(root, { recursive: true, force: true });
  }
});

test('AgyBackend: chained forks (A -> B -> C and A -> empty B0 -> C), cross-segment older history, and cross-segment turn index', { skip }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'lectern-agy-chain-'));
  const savedHome = process.env.HOME;
  process.env.HOME = root;
  const transport = new Transport(undefined, {});
  try {
    const aLines = [
      userLine(0, 'A prompt 1', '2026-12-16T11:00:00Z'),
      replyLine(1, 'A reply 1', '2026-12-16T11:00:05Z'),
      userLine(2, 'A prompt 2', '2026-12-16T11:00:10Z'),
      replyLine(3, 'A reply 2', '2026-12-16T11:00:15Z'),
      userLine(4, 'A later after B forked', '2026-12-16T11:05:00Z'),
      replyLine(5, 'A later reply', '2026-12-16T11:05:05Z'),
    ];
    const bLines = [
      userLine(4, 'B prompt 3', '2026-12-16T11:01:00Z'),
      replyLine(5, 'B reply 3', '2026-12-16T11:01:05Z'),
      userLine(6, 'B later after C forked', '2026-12-16T11:06:00Z'),
      replyLine(7, 'B later reply', '2026-12-16T11:06:05Z'),
    ];
    const cLines = [
      userLine(6, 'C prompt 4', '2026-12-16T11:02:00Z'),
      replyLine(7, 'C reply 4', '2026-12-16T11:02:05Z'),
    ];
    writeTranscript(root, CONV_A, aLines);
    writeTranscript(root, CONV_B, bLines);
    const cFile = writeTranscript(root, CONV_C, cLines);

    createAgyDb(root, CONV_C, [
      { idx: 0, created: '2026-12-16T11:00:00Z' },
      { idx: 1, created: '2026-12-16T11:00:05Z' },
      { idx: 2, created: '2026-12-16T11:00:10Z' },
      { idx: 3, created: '2026-12-16T11:00:15Z' },
      { idx: 4, created: '2026-12-16T11:01:00Z' },
      { idx: 5, created: '2026-12-16T11:01:05Z' },
      { idx: 6, created: '2026-12-16T11:02:00Z' },
      { idx: 7, created: '2026-12-16T11:02:05Z' },
    ], [
      { conversation: CONV_A, endStep: 3 },
      { conversation: CONV_B, endStep: 5 },
    ]);

    // Also test a zero-message intermediate fork A -> B0 -> C0 (B0 has no transcript.jsonl).
    const CONV_C0 = '55555555-5555-4555-8555-555555555555';
    createAgyDb(root, CONV_C0, [
      { idx: 0, created: '2026-12-16T11:00:00Z' },
      { idx: 1, created: '2026-12-16T11:00:05Z' },
      { idx: 2, created: '2026-12-16T11:00:10Z' },
      { idx: 3, created: '2026-12-16T11:00:15Z' },
    ], [
      { conversation: CONV_A, endStep: 3 },
      { conversation: CONV_B0, endStep: 3 },
    ]);

    const backend = new AgyBackend(transport, (...args) => ['tmux', ...args.map(q)].join(' '));
    const workspace: Workspace = { id: 'w2', name: 'w2', kind: 'local', cwd: root, agent: 'agy' };

    // 1. Full chained fork A -> B -> C read from start.
    const whole = await backend.readSession(workspace, CONV_C);
    const wholeDisplay = new MessageDisplay(CONV_C);
    wholeDisplay.ingestJsonl(whole.jsonl, true, false);
    assert.deepEqual(wholeDisplay.getMessages().map(m => `${m.role}:${m.text}`), [
      'user:A prompt 1', 'assistant:A reply 1',
      'user:A prompt 2', 'assistant:A reply 2',
      'user:B prompt 3', 'assistant:B reply 3',
      'user:C prompt 4', 'assistant:C reply 4',
    ]);

    // 2. Zero-message middle fork A -> B0 -> C0 still loads A's pre-fork history.
    const skippedMid = await backend.readSession(workspace, CONV_C0);
    const midDisplay = new MessageDisplay(CONV_C0);
    midDisplay.ingestJsonl(skippedMid.jsonl, true, false);
    assert.deepEqual(midDisplay.getMessages().map(m => `${m.role}:${m.text}`), [
      'user:A prompt 1', 'assistant:A reply 1',
      'user:A prompt 2', 'assistant:A reply 2',
    ]);

    // 3. Cross-segment readOlderHistory + repairSlices stepping back C -> B -> A.
    const aEnd = completeLines(Buffer.from(aLines.join('\n') + '\n'), true, 0).lines[4].offset;
    const bEnd = completeLines(Buffer.from(bLines.join('\n') + '\n'), true, 0).lines[2].offset;
    const cStat = statSync(cFile);
    const totalSize = aEnd + bEnd + cStat.size;
    let cursor: { before: number; inode: string; size: number } | undefined = { before: totalSize, inode: String(cStat.ino), size: totalSize };
    const pages: Buffer[] = [];
    const seenCursors: number[] = [];
    while (cursor) {
      seenCursors.push(cursor.before);
      const page = await backend.readOlderHistory(workspace, CONV_C, cursor, 1);
      // Verify repairSlices works with logical offsets across segment boundaries.
      const sliced = [...repairSlices(page, cursor, CONV_C)];
      assert.ok(sliced.length >= 1);
      pages.unshift(page.jsonl);
      if (page.olderCursor) assert.ok(page.olderCursor.before < cursor.before, 'cursor must strictly decrease across segments');
      cursor = page.olderCursor;
    }
    assert.deepEqual(seenCursors, [totalSize, aEnd + bEnd, aEnd], 'steps across C -> B -> A');
    const pagedDisplay = new MessageDisplay(CONV_C);
    pagedDisplay.ingestJsonl(Buffer.concat(pages), true, false);
    assert.deepEqual(pagedDisplay.getMessages().map(m => `${m.role}:${m.text}`), wholeDisplay.getMessages().map(m => `${m.role}:${m.text}`));

    // 4. Cross-segment turnIndex: from C's last line back through B and A.
    const cParsed = completeLines(Buffer.from(cLines.join('\n') + '\n'), true, 0).lines;
    const tipInC = lineId(CONV_C, cParsed[1].offset);
    const scan = await backend.turnIndex(workspace, CONV_C, { before: totalSize, inode: String(cStat.ino), size: totalSize }, tipInC);
    assert.deepEqual(scan.entries.map(e => e.prompt), ['A prompt 1', 'A prompt 2', 'B prompt 3', 'C prompt 4']);
    assert.ok(scan.entries.every((e, i, arr) => i === 0 || e.offset > arr[i - 1].offset), 'logical offsets are strictly increasing across A -> B -> C');

    // 5. Cross-segment turnIndex stops at CHECKPOINT in middle segment B (does not leak A turns before compaction).
    const CONV_B_COMPACT = '66666666-6666-4666-8666-666666666666';
    const CONV_C_COMPACT = '77777777-7777-4777-8777-777777777777';
    writeTranscript(root, CONV_B_COMPACT, [
      checkpointLine(4, 'Compacted summary', '2026-12-16T11:01:00Z'),
      userLine(5, 'After compact in B', '2026-12-16T11:01:10Z'),
      replyLine(6, 'Reply after compact in B', '2026-12-16T11:01:15Z'),
    ]);
    const c2File = writeTranscript(root, CONV_C_COMPACT, [
      userLine(7, 'Prompt in C2', '2026-12-16T11:02:00Z'),
      replyLine(8, 'Reply in C2', '2026-12-16T11:02:05Z'),
    ]);
    createAgyDb(root, CONV_C_COMPACT, [
      { idx: 3, created: '2026-12-16T11:00:15Z' },
      { idx: 4, created: '2026-12-16T11:01:00Z' },
      { idx: 5, created: '2026-12-16T11:01:10Z' },
      { idx: 6, created: '2026-12-16T11:01:15Z' },
      { idx: 7, created: '2026-12-16T11:02:00Z' },
      { idx: 8, created: '2026-12-16T11:02:05Z' },
    ], [
      { conversation: CONV_A, endStep: 3 },
      { conversation: CONV_B_COMPACT, endStep: 6 },
    ]);
    const b2Size = statSync(join(root, '.gemini', 'antigravity-cli', 'brain', CONV_B_COMPACT, '.system_generated', 'logs', 'transcript.jsonl')).size;
    const c2Stat = statSync(c2File);
    const c2Parsed = completeLines(Buffer.from([userLine(7, 'Prompt in C2', '2026-12-16T11:02:00Z'), replyLine(8, 'Reply in C2', '2026-12-16T11:02:05Z')].join('\n') + '\n'), true, 0).lines;
    const compactScan = await backend.turnIndex(workspace, CONV_C_COMPACT,
      { before: aEnd + b2Size + c2Stat.size, inode: String(c2Stat.ino), size: aEnd + b2Size + c2Stat.size },
      lineId(CONV_C_COMPACT, c2Parsed[1].offset));
    assert.deepEqual(compactScan.entries.map(e => e.prompt), ['After compact in B', 'Prompt in C2']);
    assert.equal(compactScan.compaction?.offset, aEnd, 'compaction stops at checkpoint in B with logical offset');
  } finally {
    await transport.dispose();
    process.env.HOME = savedHome;
    rmSync(root, { recursive: true, force: true });
  }
});

test('agyOlderTarget: handles exact segment boundaries', () => {
  const lineage = {
    segments: [
      { conversation: CONV_A, endByte: 100, inode: '1', logicalStart: 0 },
      { conversation: CONV_B, endByte: 50, inode: '2', logicalStart: 100 },
      { conversation: CONV_C, logicalStart: 150 },
    ],
  };
  assert.equal(agyOlderTarget(lineage, 0), undefined);
  assert.deepEqual(agyOlderTarget(lineage, 210), { segmentIndex: 2, segment: lineage.segments[2], before: 60 });
  assert.deepEqual(agyOlderTarget(lineage, 150), { segmentIndex: 1, segment: lineage.segments[1], before: 50 });
  assert.deepEqual(agyOlderTarget(lineage, 100), { segmentIndex: 0, segment: lineage.segments[0], before: 100 });
  assert.deepEqual(agyOlderTarget(lineage, 40), { segmentIndex: 0, segment: lineage.segments[0], before: 40 });
});

test('AgyBackend: fork of a parent with earlier rewind parent_references loads through the latest fork step, not the earlier rewind', { skip }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'lectern-agy-rewind-fork-'));
  const savedHome = process.env.HOME;
  process.env.HOME = root;
  const transport = new Transport(undefined, {});
  try {
    const aLines = [
      userLine(0, 'A turn 1', '2026-12-18T10:00:00Z'),
      replyLine(1, 'A reply 1', '2026-12-18T10:00:05Z'),
      userLine(2, 'A abandoned turn 2', '2026-12-18T10:01:00Z'),
      replyLine(3, 'A abandoned reply 2', '2026-12-18T10:01:05Z'),
      userLine(2, 'A kept turn 2', '2026-12-18T11:00:00Z'),
      replyLine(3, 'A kept reply 2', '2026-12-18T11:00:05Z'),
      userLine(4, 'A late turn 3 right before fork', '2026-12-20T12:00:00Z'),
      replyLine(5, 'A late reply 3 right before fork', '2026-12-20T12:00:05Z'),
    ];
    writeTranscript(root, CONV_A, aLines);
    // Parent A had rewound at step 1 before continuing to step 5 and being forked into B.
    createAgyDb(root, CONV_B, [
      { idx: 0, created: '2026-12-18T10:00:00Z' },
      { idx: 1, created: '2026-12-18T10:00:05Z' },
      { idx: 2, created: '2026-12-18T11:00:00Z' },
      { idx: 3, created: '2026-12-18T11:00:05Z' },
      { idx: 4, created: '2026-12-20T12:00:00Z' },
      { idx: 5, created: '2026-12-20T12:00:05Z' },
    ], [
      { conversation: CONV_A, endStep: 1 },
      { conversation: CONV_A, endStep: 5 },
    ]);
    const backend = new AgyBackend(transport, (...args) => ['tmux', ...args.map(q)].join(' '));
    const workspace: Workspace = { id: 'w-rf', name: 'w-rf', kind: 'local', cwd: root, agent: 'agy' };
    const first = await backend.readSession(workspace, CONV_B);
    const display = new MessageDisplay(CONV_B);
    display.ingestJsonl(first.jsonl, first.reset, !!first.olderCursor);
    assert.deepEqual(display.getMessages().map(m => `${m.role}:${m.text}`), [
      'user:A turn 1',
      'assistant:A reply 1',
      'user:A kept turn 2',
      'assistant:A kept reply 2',
      'user:A late turn 3 right before fork',
      'assistant:A late reply 3 right before fork',
    ]);
  } finally {
    await transport.dispose();
    process.env.HOME = savedHome;
    rmSync(root, { recursive: true, force: true });
  }
});

test('agyParentRefsScript: missing DB prints none so lineageOf does not permanently cache non-fork', { skip }, () => {
  const root = mkdtempSync(join(tmpdir(), 'lectern-agy-missing-db-'));
  try {
    const out = execFileSync('sh', ['-c', agyParentRefsScript(CONV_B)], { env: { ...process.env, HOME: root }, encoding: 'utf8' });
    assert.equal(out.trim(), 'none');
    assert.equal(parseAgyParentRefs(out, CONV_B), undefined);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
