import assert from 'node:assert/strict';
import test from 'node:test';
import { reuseMessages, sameValue } from '../src/renderer/stable-messages';
import type { ChatMessage } from '../src/shared/types';
import { GROUP_SIZE, groupOrigin, messageEdge } from '../src/renderer/transcript-groups';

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
  const patch = [streamed[0], { ...streamed[1], text: 'complete' }];
  const live = reuseMessages(next, patch, streamed)!;
  assert.equal(live[0], first[0], 'the same wire prefix retains the original direct-response object');
  assert.equal(live[1], patch[1]);
  const added = reuseMessages(next, [...structuredClone(next), message('u2', 'another', { role: 'user' })])!;
  assert.deepEqual([added[0] === next[0], added[1] === next[1], added.length], [true, true, 3]);
  assert.equal(reuseMessages(undefined, same), same);
  assert.equal(reuseMessages(first, undefined), undefined);
});

test('detached views share a DOM budget, charging rich replies and skipping oversized trees', async () => {
  const { parkedKeys, MAX_PARKED, MAX_PARKED_ELEMENTS } = await import('../src/renderer/TranscriptSlots');
  const tab = (key: string, length: number) => [key, { elements: { length } }] as const;
  const small = Array.from({ length: 100 }, (_, n) => tab('s' + n, 10));
  assert.deepEqual(parkedKeys(small), small.slice(0, MAX_PARKED).map(([name]) => name));
  const huge = tab('too large', MAX_PARKED_ELEMENTS + 1);
  assert.deepEqual(parkedKeys([huge, tab('recent', MAX_PARKED_ELEMENTS - 12), tab('older', 150), ...small]),
    ['recent', 's0']);
  const heavy = tab('rich', MAX_PARKED_ELEMENTS - 1);
  assert.deepEqual(parkedKeys([tab('plain', 6002 * 7), heavy, tab('other', 800)]), ['plain', 'other']);
  assert.deepEqual(parkedKeys([heavy, tab('fits', 1), ...small]), ['rich', 'fits']);
  assert.deepEqual(parkedKeys([tab('limit', MAX_PARKED_ELEMENTS), ...small]), ['limit']);
});


test('message groups keep existing parents through uneven prepends, a repaired head and a growing tail', () => {
  const all = Array.from({ length: 301 }, (_, i) => ({ id: String(i) }));
  let origin: ReturnType<typeof groupOrigin>;
  const groups = (rows: typeof all) => {
    origin = groupOrigin(rows, origin);
    return rows.map((_, i) => Math.floor((origin!.start + i) / GROUP_SIZE));
  };
  const first = groups(all.slice(212, 259));
  const longer = groups(all.slice(207));
  assert.deepEqual(longer.slice(5, 52), first);
  const older = groups([{ id: 'repaired' }, ...all.slice(208)]);
  assert.deepEqual(older, longer);
  assert.deepEqual(groups(all).slice(207), longer);
  assert.equal(groups([]).length, 0);
  assert.deepEqual(groups(all.slice(-1)), [0]);
});

test('rail and reading anchors reject offscreen groups before asking the browser for row layout', () => {
  const parent = { style: { contentVisibility: 'auto' }, getBoundingClientRect: () => ({ top: 10, bottom: 500 }) };
  let layouts = 0;
  const row = { parentElement: parent, getBoundingClientRect() { layouts++; return { top: 20, bottom: 35 }; } } as unknown as Element;
  assert.ok(messageEdge(row, 'top', 5) > 5);
  assert.ok(messageEdge(row, 'bottom', 510) < 510);
  assert.equal(layouts, 0);
  assert.equal(messageEdge(row, 'top', 19), 20);
  parent.style.contentVisibility = '';
  assert.equal(messageEdge(row, 'bottom', 501), 35);
  assert.equal(layouts, 2);
});
