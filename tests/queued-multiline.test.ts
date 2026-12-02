import assert from 'node:assert/strict';
import test from 'node:test';
import { turnComposer } from '../src/core/turn-controls';
import { MessageDisplay } from '../src/core/message-display';

// The rows above the input box while a reply runs, as Claude Code 2.1.300–2.1.334 draw two queued
// prompts in a 120-column pane: each starts at ❯, its other lines (and wrapped rows) are indented two
// spaces, a blank line in a prompt is a blank row, and a blank row separates the prompts. 2.1.326+ mark
// the last with "⎿  Queued · ctrl+x ctrl+s to send now", earlier releases with the bare hint.
const rule = '─'.repeat(120);
const long = '第四项：' + '持续观察各项指标的变化是否符合预期，'.repeat(4);
const queued = ['Short one first', `请参考下面这段说明：\n\n/goal 今晚的长期目标\n1. 完成评测。\n${long}`];
const screen = (marker: string) => [
  '❯ A held reply', '', '● Working on it.', '',
  '❯ Short one first', '',
  '❯ 请参考下面这段说明：', '', '  /goal 今晚的长期目标', '  1. 完成评测。',
  // The long line wraps at the pane's width (two columns per CJK character).
  `  ${long.slice(0, 58)}`, `  ${long.slice(58)}`,
  marker, '',
  '✽ Sketching…', '', rule, '❯ Press up to edit queued messages', rule,
  '  ⏵⏵ auto mode on (shift+tab to cycle) · esc to interrupt', '',
].join('\n');

test('a queued prompt with a blank line is read whole, wrapped rows and all, after the one before it', () => {
  for (const marker of ['  ⎿  Queued · ctrl+x ctrl+s to send now', '  ctrl+x ctrl+s to send now']) {
    const editor = turnComposer(screen(marker));
    assert.equal(editor?.running, true);
    const read = editor!.queued;
    // The sent prompt above is read too; only enqueued prompts are shown (nativeQueue).
    assert.deepEqual(read.slice(-2).map(text => text.replace(/\s+/gu, '')), queued.map(text => text.replace(/\s+/gu, '')), marker);
    assert.match(read.at(-1)!, /说明：\n\n\/goal/u, 'the blank line stays');
  }
});

test('queued prompts show as they were sent, though the screen wraps them', () => {
  const display = new MessageDisplay('S');
  const enqueue = (text: string) => JSON.stringify({ sessionId: 'S', type: 'queue-operation', operation: 'enqueue', content: text }) + '\n';
  display.ingestJsonl(enqueue(queued[0]) + enqueue(queued[1]));
  const read = turnComposer(screen('  ⎿  Queued · ctrl+x ctrl+s to send now'))!.queued;
  assert.deepEqual(display.nativeQueue(read), queued);
});
