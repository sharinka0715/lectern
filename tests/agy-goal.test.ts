import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { MessageDisplay } from '../src/core/message-display';
import { AgyTopology, goalContinuation, goalSet, translateLines, type TranscriptLine } from '../src/agy/transcript';

// Recorded with agy 1.5.26 and the fake gateway: "/goal GOALX finish" (two continuations, then a reply with
// <!-- GOAL_COMPLETE -->); "/goal GOALSTOP x" stopped with Esc; "plain hello", after which agy's stop hook
// goes on with the paused goal.
const conversation = '0087414f-ed60-49bc-b0cd-ac7516585eea';
function fileLines(): TranscriptLine[] {
  const lines: TranscriptLine[] = [];
  let offset = 0;
  for (const text of readFileSync(new URL('./fixtures/agy/goal.transcript.jsonl', import.meta.url), 'utf8').split('\n')) {
    if (text) lines.push({ text, offset });
    offset += Buffer.byteLength(text) + 1;
  }
  return lines;
}
const jsonl = (records: object[]) => records.map(record => JSON.stringify(record)).join('\n') + '\n';
/** The display after the first `count` lines, read in one go or line by line (the live reads). */
function displayOf(count: number, oneByOne = false) {
  const display = new MessageDisplay(conversation), lines = fileLines().slice(0, count), topology = new AgyTopology(conversation);
  if (!oneByOne) display.ingestJsonl(jsonl(translateLines(lines, { conversation }, topology)), true, false);
  else lines.forEach((line, index) => display.ingestJsonl(jsonl(translateLines([line], { conversation }, topology)), index === 0, index === 0 ? false : undefined));
  return display;
}

test('agy goal: /goal sets it, each continuation is a check that was not met, the marked reply meets it', () => {
  const set = displayOf(2).goal?.current;
  assert.equal(set?.status, 'active');
  assert.equal(set?.condition, 'GOALX finish');
  const checked = displayOf(5).goal?.current;
  assert.equal(checked?.status, 'active');
  assert.equal(checked?.phase, 'not-met');
  assert.equal(checked?.checks, 2);
  for (const oneByOne of [false, true]) {
    const display = displayOf(6, oneByOne);
    assert.equal(display.goal?.current?.status, 'met', `read one by one: ${oneByOne}`);
    // The marker is for agy; the reply shows without it.
    const replies = display.getMessages().filter(m => m.role === 'assistant').map(m => m.text);
    assert.equal(replies.at(-1), 'working on it\n\nstill going\n\nall done');
  }
});

test('agy goal: Esc pauses it and the next message goes on with it', () => {
  const paused = displayOf(8).goal?.current;
  assert.equal(paused?.status, 'active');
  assert.equal(paused?.condition, 'GOALSTOP x');
  assert.equal(paused?.phase, 'paused');
  const resumed = displayOf(11).goal?.current;
  assert.equal(resumed?.status, 'active');
  assert.equal(resumed?.phase, 'not-met');
  const prompts = displayOf(16).getMessages().filter(m => m.role === 'user').map(m => m.text);
  assert.deepEqual(prompts, ['/goal GOALX finish', '/goal GOALSTOP x', 'plain hello']);
});

test('agy goal: a read that starts after /goal learns the goal from the next continuation', () => {
  const display = new MessageDisplay(conversation), topology = new AgyTopology(conversation);
  const lines = fileLines();
  // The index of the earlier lines places them, but carries no text (backend's reset read).
  translateLines(lines.slice(0, 2), { conversation }, topology);
  topology.goal = undefined;
  display.ingestJsonl(jsonl(translateLines(lines.slice(2, 6), { conversation }, topology)), true, true);
  assert.equal(display.goal?.current?.status, 'met');
  assert.equal(display.goal?.current?.condition, 'GOALX finish');
});

test('agy goal: parsing', () => {
  assert.equal(goalSet('/goal ship it'), 'ship it');
  assert.equal(goalSet('/goal'), undefined);
  assert.equal(goalSet('please /goal x'), undefined);
  const message = '<SYSTEM_MESSAGE>\nStop hook blocked termination: You are still working toward the user\'s goal. Do not stop.\n\nContinuation: #3\n\nOriginal request: two\nlines\n</SYSTEM_MESSAGE>';
  assert.deepEqual(goalContinuation(message), { condition: 'two\nlines', continuation: 3 });
  assert.equal(goalContinuation('<SYSTEM_MESSAGE>\n[Message] timestamp=x sender=system priority=y content=z\n</SYSTEM_MESSAGE>'), undefined);
});
