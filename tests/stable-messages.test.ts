import assert from 'node:assert/strict';
import test from 'node:test';
import { reuseMessages, sameValue } from '../src/renderer/stable-messages';
import type { ChatMessage } from '../src/shared/types';

const message = (id: string, text: string, extra: Partial<ChatMessage> = {}): ChatMessage =>
  ({ id, role: 'assistant', text, tools: [], source: 'jsonl', status: 'complete', ...extra });

test('values are compared by structure, as IPC carries them', () => {
  assert.equal(sameValue({ a: [1, { b: 'x' }], c: null }, { a: [1, { b: 'x' }], c: null }), true);
  assert.equal(sameValue({ a: [1, 2] }, { a: [1, 2, 3] }), false);
  assert.equal(sameValue({ a: undefined }, {}), false, 'a key that is there is not one that is not');
  assert.equal(sameValue([1], { 0: 1 }), false);
  assert.equal(sameValue('x', 'x'), true);
  assert.equal(sameValue(null, {}), false);
});

test('a snapshot keeps the objects of the messages that did not change', () => {
  const tool = { id: 't', name: 'Bash', input: { command: 'ls' }, result: 'a\nb', isError: false };
  const first = [message('u', 'question', { role: 'user' }), message('a', 'answer', { tools: [tool] as never })];
  const same = structuredClone(first);
  const kept = reuseMessages(first, same)!;
  assert.notEqual(kept, first, 'a new array for each snapshot: the conversation anchors the line being read on each');
  assert.deepEqual(kept.map((item, index) => item === first[index]), [true, true], 'nothing changed: the same objects');
  const streamed = structuredClone(first);
  streamed[1] = { ...streamed[1], text: 'answer, and more', status: 'streaming' };
  const next = reuseMessages(first, streamed)!;
  assert.notEqual(next, first);
  assert.equal(next[0], first[0], 'the prompt keeps its object');
  assert.equal(next[1], streamed[1], 'the reply that grew is the new one');
  const added = reuseMessages(next, [...structuredClone(next), message('u2', 'another', { role: 'user' })])!;
  assert.deepEqual([added[0] === next[0], added[1] === next[1], added.length], [true, true, 3]);
  assert.equal(reuseMessages(undefined, same), same);
  assert.equal(reuseMessages(first, undefined), undefined);
});
