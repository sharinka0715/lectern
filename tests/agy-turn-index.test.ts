// The turn rail's scan of an Antigravity CLI transcript (src/agy/turn-index.ts): the turns it lists before the loaded
// part are the prompts the conversation shows once all of it is read, back to the nearest compaction, for every place
// the loaded part can start. Fixture: a real agy 1.5.27 run against the fake gateway (scripts/agy-matrix): prompts,
// a refused and an interrupted tool, questions, queued messages sent as one, a resume note, /compact, automatic
// compactions and a rewind past them (the abandoned branch stays in the file), a prompt longer than the scan's head.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { quoteShell as q } from '../src/backend/transport';
import { completeLines } from '../src/agy/read';
import { AgyTopology, boundaryId, lineId, lineMeta, lineOffset, translateLines, type AgyStep, type TranscriptLine } from '../src/agy/transcript';
import { agyTurnIndexScript, parseAgyTurnIndex } from '../src/agy/turn-index';
import { MessageDisplay } from '../src/core/message-display';
import { railTurns } from '../src/renderer/turn-rail';
import type { TurnScan } from '../src/shared/types';

const conversation = '882ccff4-1487-42c5-b3e9-ae949a6e2774';
const context = { conversation, sessionId: conversation };
const fixture = fileURLToPath(new URL('./fixtures/agy/turns.transcript.jsonl', import.meta.url));
const linesOf = (path: string) => completeLines(readFileSync(path), true, 0).lines;
const step = (line: TranscriptLine) => JSON.parse(line.text) as AgyStep;

/** The scan of `path` before `before`, from the line at `tip` (as AgyBackend.turnIndex runs it on the target). */
function scan(path: string, before: number, tip: number): TurnScan {
  const out = execFileSync('sh', ['-c', agyTurnIndexScript(q(path), { before, inode: String(statSync(path).ino) }, tip)]).toString('utf8');
  assert.ok(out.startsWith('ok\n'));
  return parseAgyTurnIndex(out.slice(3), context);
}

/** What the rail shows with the transcript loaded from `before` on (the controller's first read or older pages):
 * the loaded turns, and before them the scan from the parent the oldest loaded record names. */
function loadedRail(path: string, lines: TranscriptLine[], before: number) {
  const topology = new AgyTopology(conversation);
  for (const line of lines) if (line.offset < before) topology.advance(lineMeta(line, step(line)));
  const records = translateLines(lines.filter(line => line.offset >= before), context, topology);
  const display = new MessageDisplay(conversation);
  display.ingestJsonl(records.map(record => JSON.stringify(record) + '\n').join(''), true, before > 0);
  const tip = display.unreadAncestor(), offset = tip === undefined ? undefined : lineOffset(conversation, tip);
  const scanned = offset === undefined || offset >= before ? { entries: [] } : scan(path, before, offset);
  return { scanned, rail: railTurns(display.getMessages(), scanned) };
}

/** The whole conversation as the rail shows it once all of it is read: its turns, each compaction's line (with where
 * its CHECKPOINT is), and the lines of the selected branch (the parent of each: the latest earlier line one step before). */
function wholeRail(lines: TranscriptLine[]) {
  const display = new MessageDisplay(conversation);
  display.ingestJsonl(translateLines(lines, context).map(record => JSON.stringify(record) + '\n').join(''), true, false);
  const rail = railTurns(display.getMessages(), { entries: [] });
  const checkpoints = new Map(lines.filter(line => step(line).type === 'CHECKPOINT').map(line => ['compact:' + boundaryId(conversation, line.offset), line.offset]));
  const compactions = rail.compactions.map(item => ({ key: item.key, before: item.before, offset: checkpoints.get(item.key)! }));
  assert.ok(compactions.every(item => item.offset !== undefined));
  const latest = new Map<number, number>(), parent = new Map<number, number | undefined>();
  for (const line of lines) {
    const index = step(line).step_index;
    let before = index - 1;
    while (before >= 0 && !latest.has(before)) before--;
    parent.set(line.offset, latest.get(before));
    latest.set(index, line.offset);
  }
  const branch: number[] = [];
  for (let at: number | undefined = lines.at(-1)!.offset; at !== undefined; at = parent.get(at)) branch.unshift(at);
  return { turns: rail.turns.map(turn => turn.uuid!), compactions, branch, messages: display.getMessages() };
}

/** Loaded from `before`: the rail is the whole conversation's from the last compaction at or before the first loaded
 * line of the branch (none: from the start), with the same compaction lines. */
function checkCut(path: string, lines: TranscriptLine[], whole: ReturnType<typeof wholeRail>, before: number) {
  const first = whole.branch.find(offset => offset >= before) ?? Infinity;
  const from = Math.max(0, ...whole.compactions.filter(item => item.offset <= first).map(item => item.before));
  const { rail, scanned } = loadedRail(path, lines, before);
  assert.deepEqual(rail.turns.map(turn => turn.uuid), whole.turns.slice(from), `turns, loaded from ${before}`);
  assert.deepEqual(rail.compactions.map(item => [item.before, item.key]),
    whole.compactions.filter(item => item.before >= from).map(item => [item.before - from, item.key]), `compaction lines, loaded from ${before}`);
  return scanned;
}

test('agy turn index: from the last line back to /compact, then from before it to the start; prompts, replies and times as shown', { skip: process.platform === 'win32' }, () => {
  const lines = linesOf(fixture), size = statSync(fixture).size;
  const offsetOf = (text: string) => lines.find(line => step(line).type === 'USER_INPUT' && step(line).content?.includes(`<USER_REQUEST>\n${text}`))!.offset;
  const recent = scan(fixture, size, lines.at(-1)!.offset);
  assert.deepEqual(recent.entries.map(entry => entry.prompt.replace(/^(长提示词开头).*/su, '$1')), ['after rewind', '长提示词开头', 'ASKREC please', 'TOOLSLOW decline'],
    'not the rewound branch (with its automatic compactions), nor /compact');
  const compact = lines.find(line => step(line).type === 'CHECKPOINT')!;
  assert.deepEqual(recent.compaction, { uuid: boundaryId(conversation, compact.offset), offset: compact.offset, timestamp: step(compact).created_at });
  const long = recent.entries[1];
  assert.equal(long.offset, offsetOf('长提示词开头'));
  assert.ok(Buffer.byteLength(lines.find(line => line.offset === long.offset)!.text) > 4096, 'a prompt longer than the head: read from its opening');
  assert.match(long.reply ?? '', /^REPLY to: 长提示词开头/);
  assert.deepEqual(recent.entries.map(entry => entry.uuid), recent.entries.map(entry => lineId(conversation, entry.offset)));
  assert.equal(recent.entries[2].reply, 'Got the tea.');
  assert.equal(recent.entries[3].reply, 'Running it.', 'the first reply text, before the tool call');
  // Before the compaction: from the /compact line (the boundary's parent), which is no turn.
  const earlier = scan(fixture, compact.offset, lines.find(line => line.offset < compact.offset && step(line).step_index === step(compact).step_index - 1)!.offset);
  assert.equal(earlier.compaction, undefined, 'back to the start');
  assert.deepEqual(earlier.entries.map(entry => entry.prompt), ['SLOWX please', 'HOLDX now', 'HOLDTOOL now', 'ASKONE now', 'ASKMULTI now', 'ASKTWO now',
    'ASKSKIP now', 'ASKTWO again', 'ASKONE cancel test', 'SLOWX queued test', 'first queued second queued']);
  assert.equal(earlier.entries[0].timestamp, '2026-12-09T10:09:21Z');
  assert.equal(earlier.entries[8].reply, undefined, 'a question left open: no reply text');
  assert.equal(earlier.entries[9].reply, 'part one. part two. part three.', 'the resume note between is no turn');
  // An offset that names no line, or one past the cursor, lists nothing.
  assert.deepEqual(scan(fixture, size, 7).entries, []);
  assert.deepEqual(scan(fixture, 100, lines.at(-1)!.offset).entries, []);
});

test('agy turn index: loaded from any line, the rail is the whole conversation\'s back to the nearest compaction (prompts shown once all of it is read)', { skip: process.platform === 'win32' }, () => {
  const lines = linesOf(fixture), whole = wholeRail(lines);
  assert.equal(whole.turns.length, 15);
  assert.equal(whole.compactions.length, 1);
  for (const line of lines) checkCut(fixture, lines, whole, line.offset);
});

test('agy turn index: a step agy left out (a failed model call it only shows) does not cut the conversation', { skip: process.platform === 'win32' }, () => {
  // Recorded with agy 1.5.28 (scripts/agy-matrix/probe-answer-start.mjs): ERRTURN's error is step 23, not written.
  const path = fileURLToPath(new URL('./fixtures/agy/process.transcript.jsonl', import.meta.url)), lines = linesOf(path);
  assert.deepEqual(lines.map(line => step(line).step_index).filter((index, at, all) => at && index !== all[at - 1] + 1), [24]);
  const whole = wholeRail(lines);
  assert.deepEqual(whole.messages.filter(message => message.role === 'user').map(message => message.text),
    ['TOOLTURN please', 'TWOCALLS please', 'PLAIN please', '/goal GOALTOOL finish', 'ERRTURN please', 'CANCEL please']);
  assert.deepEqual(scan(path, statSync(path).size, lines.at(-1)!.offset).entries.map(entry => entry.prompt),
    ['TOOLTURN please', 'TWOCALLS please', 'PLAIN please', '/goal GOALTOOL finish', 'ERRTURN please', 'CANCEL please']);
  for (const line of lines) checkCut(path, lines, whole, line.offset);
});

test('agy turn index: a reply opens with its answer, the work before it folded, as the loaded rail does', { skip: process.platform === 'win32' }, () => {
  const path = fileURLToPath(new URL('./fixtures/agy/process.transcript.jsonl', import.meta.url)), lines = linesOf(path);
  const replies = scan(path, statSync(path).size, lines.at(-1)!.offset).entries.map(entry => entry.reply);
  assert.deepEqual(replies.map(reply => reply?.slice(0, 12)), ['ANSWER-0 这是第', 'FINAL-0 这是第 ', 'PLAIN-0 这是第 ', 'Not there ye', 'About to fai', 'Starting a l'],
    'no answer (an error, Esc): the first reply text');
  // Loaded, the opening goes on into the next answer of a /goal turn (the scan reads one step's text).
  const loaded = railTurns(wholeRail(lines).messages, { entries: [] }).turns.map(turn => turn.reply);
  replies.forEach((reply, index) => assert.ok(reply && loaded[index]?.startsWith(reply), `${loaded[index]} | ${reply}`));
});

/** `turns` turns written as agy writes them (the fixture's line shapes): some with a tool call and a large result, a
 * long or multi-line prompt now and then, interruptions, /goal, resume notes, /compact and automatic compactions, and
 * rewinds (agy appends the new branch with the step indices again; the abandoned lines stay). */
function synthetic(turns: number) {
  const lines: string[] = [], promptSteps: number[] = [];
  let index = 0;
  const time = () => new Date(Date.UTC(2026, 11, 9, 2, 0, 0) + lines.length * 7000).toISOString().replace('.000Z', 'Z');
  const push = (fields: Record<string, unknown>) => lines.push(JSON.stringify({ step_index: index++, ...fields.head as object, created_at: time(), ...fields.body as object }));
  const model = { model: 'gemini-fake', input_tokens: 12000, cache_read_tokens: 0, output_tokens: 5 };
  const prompt = (text: string) => { promptSteps.push(index); push({ head: { source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE' },
    body: { content: `<USER_REQUEST>\n${text}\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nThe current local time is: ${time()}.\n</ADDITIONAL_METADATA>` } }); };
  const reply = (content: string, status = 'DONE', calls?: unknown[]) => push({ head: { source: 'MODEL', type: 'PLANNER_RESPONSE', status },
    body: { ...model, ...(content && { content }), ...(calls && { tool_calls: calls }) } });
  const result = (body: string) => push({ head: { source: 'MODEL', type: 'GENERIC', status: 'DONE' },
    body: { content: `Created At: 2026-12-09T10:00:00+08:00\nCompleted At: 2026-12-09T10:00:03+08:00\n${body}` } });
  const checkpoint = () => push({ head: { source: 'SYSTEM', type: 'CHECKPOINT', status: 'DONE' }, body: { ...model, content: '# Resuming from a compaction\n\nSummary.' } });
  const note = () => push({ head: { source: 'SYSTEM', type: 'SYSTEM_MESSAGE', status: 'DONE' }, body: { content:
    '<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-09T10:00:00Z sender=system priority=MESSAGE_PRIORITY_LOW content=[Notice] All your subagents and background tasks have been stopped due to server restart.\n</SYSTEM_MESSAGE>' } });
  for (let i = 0; i < turns; i++) {
    // A rewind to three prompts back: the next prompt takes that prompt's step index.
    if (i % 61 === 40) index = promptSteps.at(-3)!;
    prompt(i % 23 === 7 ? `长问题 ${i}：` + '很长的粘贴内容。'.repeat(400) : i % 11 === 3 ? `问题 ${i}\n第二行\n\n第四行` : i % 47 === 30 ? `/goal 目标 ${i}` : `问题 ${i}`);
    if (i % 31 === 20) note();
    if (i % 4 === 0) { reply(`先看一下 ${i}`, 'DONE', [{ name: 'run_command', args: { CommandLine: '"cat big.log"' } }]); result('Command exited with code 0.\n\n' + '日志行\\n'.repeat(400)); }
    if (i % 29 === 13) { reply(`写到一半 ${i}`, 'CANCELED'); continue; }
    reply(i % 37 === 5 ? '' : `回复 ${i}：普通的回复文字。${i % 47 === 30 ? ' <!-- GOAL_COMPLETE -->' : ''}`, 'DONE');
    if (i % 90 === 70) { prompt('/compact'); checkpoint(); }
    if (i % 90 === 25) { prompt(`触发自动压缩 ${i}`); checkpoint(); reply(`压缩后的回复 ${i}`); }
  }
  return lines.join('\n') + '\n';
}

test('agy turn index: a few hundred turns with compactions and rewinds, loaded from many places', { skip: process.platform === 'win32', timeout: 120000 }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'lectern-agy-turns-'));
  try {
    const path = join(dir, 'transcript.jsonl');
    writeFileSync(path, synthetic(400));
    const lines = linesOf(path), whole = wholeRail(lines);
    assert.ok(whole.turns.length > 300 && whole.compactions.length >= 6, `${whole.turns.length} turns, ${whole.compactions.length} compactions`);
    const started = Date.now();
    const all = scan(path, statSync(path).size, lines.at(-1)!.offset);
    assert.ok(Date.now() - started < 5000, 'one pass on the target');
    assert.ok(all.entries.length > 0 && all.compaction);
    // Every 7th line, and each line around a compaction or a rewind.
    const near = new Set<number>();
    lines.forEach((line, k) => { const type = step(line).type; if (type === 'CHECKPOINT' || k > 0 && step(line).step_index <= step(lines[k - 1]).step_index) for (const d of [-2, -1, 0, 1, 2]) near.add(k + d); });
    let scanned = 0;
    lines.forEach((line, k) => { if (k % 7 === 0 || near.has(k)) scanned += checkCut(path, lines, whole, line.offset).entries.length; });
    assert.ok(scanned > 1000, `${scanned} turns scanned`);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
