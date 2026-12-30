import assert from 'node:assert/strict';
import test from 'node:test';
import { MessageDisplay } from '../src/core/message-display';
import { nearestTurn, railBands, railLayout, railTurns, sameRailLayout, FILL, SPACING } from '../src/renderer/turn-rail';
import type { TurnScan } from '../src/shared/types';
import { turnOpening } from '../src/shared/turn-opening';

// The turn rail (TurnRail.tsx) lists every loaded turn, the older ones back to the nearest compaction from the
// turn index, and a line at each compaction (the message before it carries compactAfter, or the first message
// afterCompact when the loaded history starts at one).
const S = 'S';
let clock = 0;
const stamp = () => new Date(Date.UTC(2026, 11, 8, 10, 0, clock++)).toISOString();
type Row = Record<string, unknown>;
const user = (uuid: string, parentUuid: string | null, content: unknown, extra: Row = {}): Row =>
  ({ type: 'user', uuid, parentUuid, sessionId: S, timestamp: stamp(), ...extra, message: { role: 'user', content } });
const reply = (uuid: string, parentUuid: string, block: Row, end = true): Row =>
  ({ type: 'assistant', uuid, parentUuid, sessionId: S, timestamp: stamp(), message: { id: 'm-' + uuid, role: 'assistant', content: [block], ...(end && { stop_reason: 'end_turn' }) } });
const text = (value: string) => ({ type: 'text', text: value });
const boundary = (uuid: string, logicalParentUuid: string, trigger = 'manual'): Row =>
  ({ type: 'system', subtype: 'compact_boundary', uuid, parentUuid: null, logicalParentUuid, sessionId: S, timestamp: stamp(), compactMetadata: { trigger } });
const summary = (uuid: string, parent: string) => user(uuid, parent, 'Summary of the earlier conversation', { isCompactSummary: true, isVisibleInTranscriptOnly: true });
const jsonl = (records: Row[]) => records.map(record => JSON.stringify(record)).join('\n') + '\n';
const NONE: TurnScan = { entries: [] };
function shown(records: Row[]) {
  const display = new MessageDisplay(S);
  display.ingestJsonl(jsonl(records), true);
  return display.getMessages();
}

test('every loaded turn, a line at each compaction between them', () => {
  const messages = shown([
    user('u1', null, 'first'), reply('a1', 'u1', text('one')), user('u2', 'a1', 'second'), reply('a2', 'u2', text('two')),
    boundary('b1', 'a2'), summary('s1', 'b1'),
    user('u3', 's1', 'third'), reply('a3', 'u3', text('three')), user('u4', 'a3', 'fourth'), reply('a4', 'u4', text('four')),
    boundary('b2', 'a4'), summary('s2', 'b2'),
    user('u5', 's2', 'fifth'), reply('a5', 'u5', text('five')), user('u6', 'a5', 'sixth'), reply('a6', 'u6', text('six')),
  ]);
  const marked = messages.filter(message => message.beforeCompact).map(message => message.text);
  assert.deepEqual(marked, ['two', 'four'], 'the last message before each compaction');
  const rail = railTurns(messages, NONE);
  assert.deepEqual(rail.turns.map(turn => [turn.prompt, turn.reply]), [['first', 'one'], ['second', 'two'], ['third', 'three'], ['fourth', 'four'], ['fifth', 'five'], ['sixth', 'six']]);
  assert.deepEqual(rail.compactions.map(item => [item.key, item.before, typeof item.at]), [['compact:b1', 2, 'string'], ['compact:b2', 4, 'string']]);
});

test('an automatic compaction inside a reply leaves that turn before it', () => {
  const messages = shown([
    user('u1', null, 'first'), reply('a1', 'u1', text('one')),
    user('u2', 'a1', 'a long task'), reply('t2', 'u2', { type: 'tool_use', id: 'tool', name: 'Bash', input: { command: 'true' } }, false),
    user('r2', 't2', [{ type: 'tool_result', tool_use_id: 'tool', content: 'ok' }]),
    boundary('b1', 'r2', 'auto'), summary('s1', 'b1'), reply('a2', 's1', text('done after the compaction')),
    user('u3', 'a2', 'next'), reply('a3', 'u3', text('three')), user('u4', 'a3', 'last'), reply('a4', 'u4', text('four')),
  ]);
  const rail = railTurns(messages, NONE);
  assert.deepEqual(rail.turns.map(turn => turn.prompt), ['first', 'a long task', 'next', 'last']);
  assert.deepEqual(rail.compactions.map(item => item.before), [2], 'after the turn it cut into');
});

test('a compaction with no turn after it yet: its line below the last turn', () => {
  const messages = shown([user('u1', null, 'first'), reply('a1', 'u1', text('one')), user('u2', 'a1', 'second'), reply('a2', 'u2', text('two')),
    boundary('b1', 'a2'), summary('s1', 'b1')]);
  assert.deepEqual(railTurns(messages, NONE).compactions.map(item => item.before), [2]);
});

test('without a loaded compaction the index comes first, a loaded turn replacing its entry', () => {
  const messages = shown([user('u2', 'a1', 'second'), reply('a2', 'u2', text('two')), user('u3', 'a2', 'third'), reply('a3', 'u3', text('three'))]);
  const older: TurnScan = { entries: [{ uuid: 'u1', offset: 0, prompt: 'first', reply: 'one' }, { uuid: 'u2', offset: 90, prompt: 'second' }] };
  assert.deepEqual(railTurns(messages, older).turns.map(turn => [turn.prompt, !!turn.messageId]), [['first', false], ['second', true], ['third', true]]);
});

test('a new snapshot of the same messages keeps the same turns', () => {
  const messages = shown([user('u1', null, 'first'), reply('a1', 'u1', text('one')), user('u2', 'a1', 'second'), reply('a2', 'u2', text('two'))]);
  const before = railTurns(messages, NONE);
  assert.equal(sameRailLayout(before, railTurns(structuredClone(messages), NONE)), true, 'IPC brings new objects with the same content');
  const streamed = structuredClone(messages);
  streamed[3] = { ...streamed[3], text: 'two, and more' };
  const after = railTurns(streamed, NONE);
  assert.notDeepEqual(before.turns, after.turns, 'a reply opening that grew');
  assert.equal(sameRailLayout(before, after), true, 'updated card content can reuse the prompt index');
  assert.equal(sameRailLayout(before, { ...after, turns: after.turns.map(item => ({ ...item, messageId: undefined })) }), false);
  assert.equal(sameRailLayout(before, railTurns(messages, { entries: [], compaction: { uuid: 'b0', offset: 0 } })), false, 'a line more');
});

test('the scan back to a compaction: its line above the older turns; once that compaction is loaded, the scan is stale', () => {
  // Loaded: the third turn on. The scan found the second, then stopped at the compaction b1 before it.
  const messages = shown([user('u3', 'a2', 'third'), reply('a3', 'u3', text('three')), user('u4', 'a3', 'fourth'), reply('a4', 'u4', text('four'))]);
  const scan: TurnScan = { entries: [{ uuid: 'u2', offset: 50, prompt: 'second' }], compaction: { uuid: 'b1', offset: 40, timestamp: '2026-12-08T10:00:00.000Z' } };
  const rail = railTurns(messages, scan);
  assert.deepEqual(rail.turns.map(turn => turn.prompt), ['second', 'third', 'fourth']);
  assert.deepEqual(rail.compactions, [{ key: 'compact:b1', before: 0, at: '2026-12-08T10:00:00.000Z' }]);
  // Older pages read since: b1 and the first turn are loaded, the next scan is not in yet.
  const further = shown([user('u1', null, 'first'), reply('a1', 'u1', text('one')), boundary('b1', 'a1'), summary('s1', 'b1'),
    user('u2', 's1', 'second'), reply('a2', 'u2', text('two')), user('u3', 'a2', 'third'), reply('a3', 'u3', text('three'))]);
  const later = railTurns(further, scan);
  assert.deepEqual(later.turns.map(turn => [turn.prompt, !!turn.messageId]), [['first', true], ['second', true], ['third', true]]);
  assert.deepEqual(later.compactions.map(item => [item.key, item.before]), [['compact:b1', 1]], 'one line, where it is');
});

test('history loaded from a compaction on: its line above the first turn', () => {
  const messages = shown([boundary('b1', 'a0'), summary('s1', 'b1'), user('u1', 's1', 'first'), reply('a1', 'u1', text('one')),
    user('u2', 'a1', 'second'), reply('a2', 'u2', text('two'))]);
  assert.equal(messages[0].afterCompact?.uuid, 'b1');
  const rail = railTurns(messages, NONE);
  assert.deepEqual([rail.turns.length, rail.compactions.map(item => [item.key, item.before])], [2, [['compact:b1', 0]]]);
});

test('hundreds of turns: ticks in order, each compaction in a gap of its own between its two turns, within the height', () => {
  const count = 600, before = [0, 150, 300, 450, 600], space = 700;
  const layout = railLayout(count, before, space);
  assert.equal(layout.ticks, true);
  assert.ok(layout.height <= space * FILL + 0.001, `fits: ${layout.height}`);
  for (let i = 1; i < count; i++) assert.ok(layout.turns[i] > layout.turns[i - 1], 'in order');
  assert.ok(layout.lines[0] < layout.turns[0] && layout.lines[4] > layout.turns[count - 1]);
  for (const [k, at] of [[1, 150], [2, 300], [3, 450]]) {
    const gap = layout.turns[at] - layout.turns[at - 1];
    assert.ok(gap >= 6 + layout.step - 0.001, `a visible gap at ${at}: ${gap}`);
    assert.ok(Math.abs(layout.lines[k] - (layout.turns[at] + layout.turns[at - 1]) / 2) < 0.001, 'the line in its middle');
  }
  assert.equal(nearestTurn(layout.turns, layout.turns[300] + layout.step * 0.4), 300);
  assert.equal(nearestTurn(layout.turns, -50), 0);
  assert.equal(nearestTurn(layout.turns, 10_000), count - 1);
  const few = railLayout(5, [2], space);
  assert.equal(few.ticks, false);
  assert.equal(few.turns[1] - few.turns[0], SPACING, 'dots at their usual spacing when there is room');
});

test('an opening reads only the start of a long text', () => {
  const long = '**Start** ' + '这是很长的回复。'.repeat(200_000);
  const begin = performance.now();
  for (let i = 0; i < 200; i++) turnOpening(long);
  assert.ok(performance.now() - begin < 200, '200 openings of a 1.6 M character reply are quick');
  const opening = turnOpening(long);
  assert.equal(Array.from(opening).length, 241);
  assert.ok(opening.startsWith('Start 这是很长的回复。') && opening.endsWith('…'));
  assert.equal(turnOpening('😀'.repeat(2047) + 'x'.repeat(10)).endsWith('…'), true, 'cut on a character boundary');
  assert.equal(turnOpening('short **one**'), 'short one');
});

test('an opening drops HTML line breaks, comments and formatting tags', () => {
  assert.equal(turnOpening('第一行<br>第二行<BR/>第三行'), '第一行 第二行 第三行');
  assert.equal(turnOpening('H<sub>2</sub>O 与 <b>粗体</b><!-- GOAL_COMPLETE -->'), 'H2O 与 粗体');
  assert.equal(turnOpening('Vec<String> 与 <details>'), 'Vec<String> 与 <details>', 'other tags stay as written');
});

test('overlapping ticks form separate bands across gaps and loaded boundaries, with exact hit positions', () => {
  const turns = Array.from({ length: 2000 }, (_, i) => ({ messageId: i < 1600 ? undefined : 'p' + i }));
  const layout = railLayout(turns.length, [0, 600, 1400, 1601, 2000], 600);
  const bands = railBands(turns, layout)!;
  assert.deepEqual(bands.map(({ from, to, unloaded }) => [from, to, unloaded]), [
    [0, 599, true], [600, 1399, true], [1400, 1599, true], [1600, 1600, false], [1601, 1999, false],
  ]);
  for (const band of bands) {
    const { from, to } = band;
    assert.equal(nearestTurn(layout.turns, layout.turns[from]), from);
    assert.equal(nearestTurn(layout.turns, layout.turns[to]), to);
    assert.ok(layout.lines.every(at => at < layout.turns[from] || at > layout.turns[to]));
  }
  assert.equal(railBands(turns, railLayout(turns.length, [], 4000)), undefined);
  assert.equal(railBands([], railLayout(0, [], 0)), undefined);
});
