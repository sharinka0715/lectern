import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseCodexScreen } from '../src/codex/screen';
import { codexLastTurn, codexPreview } from '../src/codex/preview';

const capture = (name: string, styled = true) => readFileSync(new URL(`./fixtures/codex/screens/${name}.${styled ? 'ansi' : 'txt'}`, import.meta.url), 'utf8');
const streamed = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => `Streamed line ${String(from + i).padStart(2, '0')} of the reply.`).join('\n');
const preview = (name: string, userText: string, known = '') => {
  const screen = parseCodexScreen(capture(name));
  return codexPreview(screen, codexLastTurn(capture(name), screen), userText, known);
};

test('codex preview: the streaming reply under the prompt it was sent with', () => {
  const turn = codexLastTurn(capture('streaming'))!;
  assert.deepEqual(turn, { prompt: 'stream please cx:streaming', pinned: false, text: streamed(1, 4), afterTool: false });
  assert.deepEqual(preview('streaming', 'stream please cx:streaming'), { text: streamed(1, 4), anchored: true, status: 'working', reason: 'prompt-anchor' });
  // Another prompt's text is never taken for this turn's.
  assert.deepEqual(preview('streaming', 'something else'), { text: '', anchored: false, status: 'working', reason: 'missing-anchor-and-overlap' });
  // Stopped: the text so far, then the notice (no more text after it).
  const stopped = codexLastTurn(capture('interrupted-with-draft'))!;
  assert.deepEqual([stopped.text, stopped.afterTool], [streamed(1, 6), true]);
  // A finished turn: its answer, "Worked for" closes it.
  assert.deepEqual(codexLastTurn(capture('idle-after-reply')), { prompt: 'hello cx:demo', pinned: false, text: 'Hello from the fake model.', afterTool: true });
});

test('codex preview: a reply taller than the pane scrolls under the pinned prompt: only as a continuation', () => {
  const turn = codexLastTurn(capture('streaming-tall'))!;
  assert.deepEqual([turn.prompt, turn.pinned, turn.text], ['stream tall cx:tall', true, streamed(11, 40)]);
  assert.equal(preview('streaming-tall', 'stream tall cx:tall').reason, 'missing-anchor-and-overlap');
  const merged = preview('streaming-tall', 'stream tall cx:tall', streamed(1, 15));
  assert.deepEqual(merged, { text: streamed(1, 40), anchored: true, status: 'working', reason: 'known-overlap' });
  // What was read before must end where the screen starts.
  assert.equal(preview('streaming-tall', 'stream tall cx:tall', streamed(1, 9)).anchored, false);
  assert.equal(preview('streaming-tall', 'another prompt', streamed(1, 15)).anchored, false);
});

test('codex preview: tools, notices and dialogs are no reply text; no styles, no preview', () => {
  // A tool's rows (bold "• Added …", "▸ Running …") and Codex's notices are left out.
  assert.deepEqual(codexLastTurn(capture('approval-patch')), { prompt: 'patch it cx:patch', pinned: false, text: '', afterTool: true });
  assert.equal(codexLastTurn(capture('plan-mode'))?.text, '');
  assert.equal(codexLastTurn(capture('plan-implement'))?.text, '');
  assert.equal(preview('approval-exec', 'escalate cx:escalate').status, 'waiting');
  // Without styles the rows cannot be told apart; a completion list covers the conversation.
  assert.equal(codexLastTurn(capture('streaming', false)), undefined);
  assert.equal(codexLastTurn(capture('mention-popup')), undefined);
  assert.equal(codexPreview(parseCodexScreen(capture('streaming')), undefined, 'stream please cx:streaming').anchored, false);
});
