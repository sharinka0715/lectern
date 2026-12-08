import assert from 'node:assert/strict';
import test from 'node:test';
import { MessageDisplay } from '../src/core/message-display';
import { railTurns, sameTurns } from '../src/renderer/turn-rail';
import type { TurnIndexEntry } from '../src/shared/types';
import { turnOpening } from '../src/shared/turn-opening';

// The turn rail (TurnRail.tsx) lists the turns since the last compaction: the loaded ones from the messages,
// whose last message before a compaction carries beforeCompact, and the older ones from the turn index.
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
function shown(records: Row[]) {
  const display = new MessageDisplay(S);
  display.ingestJsonl(jsonl(records), true);
  return display.getMessages();
}

test('the rail starts after the last compaction between turns', () => {
  const messages = shown([
    user('u1', null, 'first'), reply('a1', 'u1', text('one')), user('u2', 'a1', 'second'), reply('a2', 'u2', text('two')),
    boundary('b1', 'a2'), summary('s1', 'b1'),
    user('u3', 's1', 'third'), reply('a3', 'u3', text('three')), user('u4', 'a3', 'fourth'), reply('a4', 'u4', text('four')),
    boundary('b2', 'a4'), summary('s2', 'b2'),
    user('u5', 's2', 'fifth'), reply('a5', 'u5', text('five')), user('u6', 'a5', 'sixth'), reply('a6', 'u6', text('six')),
  ]);
  const marked = messages.filter(message => message.beforeCompact).map(message => message.text);
  assert.deepEqual(marked, ['two', 'four'], 'the last message before each compaction');
  const older: TurnIndexEntry[] = [{ uuid: 'gone', offset: 0, prompt: 'from the index' }];
  assert.deepEqual(railTurns(messages, older).map(turn => [turn.prompt, turn.reply]), [['fifth', 'five'], ['sixth', 'six']],
    'neither the turns before it nor the index once a compaction is loaded');
});

test('an automatic compaction inside a reply leaves that turn before it', () => {
  const messages = shown([
    user('u1', null, 'first'), reply('a1', 'u1', text('one')),
    user('u2', 'a1', 'a long task'), reply('t2', 'u2', { type: 'tool_use', id: 'tool', name: 'Bash', input: { command: 'true' } }, false),
    user('r2', 't2', [{ type: 'tool_result', tool_use_id: 'tool', content: 'ok' }]),
    boundary('b1', 'r2', 'auto'), summary('s1', 'b1'), reply('a2', 's1', text('done after the compaction')),
    user('u3', 'a2', 'next'), reply('a3', 'u3', text('three')), user('u4', 'a3', 'last'), reply('a4', 'u4', text('four')),
  ]);
  assert.deepEqual(railTurns(messages, []).map(turn => turn.prompt), ['next', 'last']);
});

test('a compaction with no turn after it yet leaves the rail empty', () => {
  const messages = shown([user('u1', null, 'first'), reply('a1', 'u1', text('one')), user('u2', 'a1', 'second'), reply('a2', 'u2', text('two')),
    boundary('b1', 'a2'), summary('s1', 'b1')]);
  assert.deepEqual(railTurns(messages, []), []);
});

test('without a loaded compaction the index comes first, a loaded turn replacing its entry', () => {
  const messages = shown([user('u2', 'a1', 'second'), reply('a2', 'u2', text('two')), user('u3', 'a2', 'third'), reply('a3', 'u3', text('three'))]);
  const older: TurnIndexEntry[] = [{ uuid: 'u1', offset: 0, prompt: 'first', reply: 'one' }, { uuid: 'u2', offset: 90, prompt: 'second' }];
  assert.deepEqual(railTurns(messages, older).map(turn => [turn.prompt, !!turn.messageId]), [['first', false], ['second', true], ['third', true]]);
});

test('a new snapshot of the same messages keeps the same turns', () => {
  const messages = shown([user('u1', null, 'first'), reply('a1', 'u1', text('one')), user('u2', 'a1', 'second'), reply('a2', 'u2', text('two'))]);
  const before = railTurns(messages, []);
  assert.equal(sameTurns(before, railTurns(structuredClone(messages), [])), true, 'IPC brings new objects with the same content');
  const streamed = structuredClone(messages);
  streamed[3] = { ...streamed[3], text: 'two, and more' };
  assert.equal(sameTurns(before, railTurns(streamed, [])), false, 'a reply opening that grew');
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
