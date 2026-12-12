import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { parseCodexScreen } from '../src/codex/screen';
import { CodexQueueMemory, CodexQueueStopped, holdsStoppedQueue, queuedOriginal, withdrawCodexQueue, withdrawnText } from '../src/codex/queue';
import { CodexKeyNotSent } from '../src/codex/dialog-keys';

const SCREENS = path.join(import.meta.dirname, 'fixtures/codex/screens');
const screen = (name: string) => readFileSync(path.join(SCREENS, `${name}.ansi`), 'utf8');
const QUEUED = ['q one', 'q two line a\nq two line b', 'q three'];

test('codex queue rows matched to what Lectern queued; the box after Alt+↑ and after a stop', () => {
  const rows = parseCodexScreen(screen('queue-three-queued')).pending!.queued;
  assert.deepEqual(rows.map(row => queuedOriginal(row, QUEUED)), [0, 1, 2]);
  const cut = { text: 'first\nsecond\nthird\n…', truncated: true };
  assert.equal(queuedOriginal(cut, ['other', 'first\nsecond\nthird\nfourth']), 1);
  assert.equal(queuedOriginal(cut, ['first']), undefined);
  // The newest unused one of two equal texts.
  assert.equal(queuedOriginal({ text: 'same', truncated: false }, ['same', 'same'], new Set([1])), 0);
  const box = parseCodexScreen(screen('queue-alt-up-2')).composer;
  assert.equal(withdrawnText(box, QUEUED[1]), QUEUED[1]);
  assert.equal(withdrawnText(box, undefined), 'q two line a\nq two line b');
  assert.equal(withdrawnText({ ...box!, text: '[Pasted Content 1200 chars]', folded: true }, 'x'.repeat(1200)), 'x'.repeat(1200));
  assert.equal(withdrawnText({ ...box!, text: '[Pasted Content 1200 chars]', folded: true }, undefined), undefined);
  assert.equal(holdsStoppedQueue({ ...box!, text: 'q one\nq two line a\nq two line b\nq three' }, QUEUED), true);
  assert.equal(holdsStoppedQueue({ ...box!, text: 'q one\nq three' }, QUEUED), false);
  const memory = new CodexQueueMemory();
  for (const text of QUEUED) memory.note('%1', 7, text);
  memory.forget('%1', 7, ['q three']);
  assert.deepEqual(memory.texts('%1', 7), QUEUED.slice(0, 2));
  assert.deepEqual(memory.texts('%1', 8), []);
});

/** `frame` with its box emptied (the empty box rows of another sample in place of its own). */
function emptied(frame: string): string {
  const empty = screen('queue-three-queued'), from = parseCodexScreen(empty).composer!.span, rows = frame.split('\n');
  const span = parseCodexScreen(frame).composer!.span;
  return [...rows.slice(0, span.top + 1), ...empty.split('\n').slice(from.top + 1, from.bottom), ...rows.slice(span.bottom)].join('\n');
}
/** A pane whose screens follow the keys: Alt+↑ moves to the next sample, emptying the box to the queue's one. */
function pane(frames: string[], afterErase: string[], options: { refuse?: number } = {}) {
  let at = 0, erased = 0, refuse = options.refuse ?? 0;
  const keys: string[][] = [], texts: string[] = [];
  return { keys, texts, deps: {
    capture: async () => frames[at],
    key: async (_frame: string, _span: unknown, sent: string[]) => { if (refuse-- > 0) throw new CodexKeyNotSent(); keys.push(sent); at++; return frames[at]; },
    erase: async (_frame: string, text: string) => { texts.push(text); frames[at] = afterErase[erased++]; return true; },
  } };
}

test('codex withdraw: Alt+↑ one at a time, the box emptied after each, the texts in queue order', async () => {
  const run = pane(['queue-three-queued', 'queue-alt-up-1', 'queue-alt-up-2', 'queue-alt-up-3'].map(screen),
    [emptied(screen('queue-alt-up-1')), emptied(screen('queue-alt-up-2')), screen('queue-alt-up-5-empty-box')]);
  const result = await withdrawCodexQueue(run.deps, QUEUED, parseCodexScreen);
  assert.deepEqual(result, { texts: QUEUED, sent: 0 });
  assert.deepEqual(run.keys, [['M-Up'], ['M-Up'], ['M-Up']]);
  assert.deepEqual(run.texts, ['q three', QUEUED[1], 'q one']);
});

test('codex withdraw: a refused key read again; the reply ending meanwhile; nothing queued; a text it cannot read', async () => {
  const refused = pane(['queue-three-queued', 'queue-alt-up-1', 'queue-alt-up-2', 'queue-alt-up-3'].map(screen),
    [emptied(screen('queue-alt-up-1')), emptied(screen('queue-alt-up-2')), screen('queue-alt-up-5-empty-box')], { refuse: 2 });
  assert.deepEqual((await withdrawCodexQueue(refused.deps, QUEUED, parseCodexScreen)).texts, QUEUED);
  // The reply ended as Alt+↑ went: nothing came back, nothing is queued: Codex sent all three as turns.
  const ended = pane([screen('queue-three-queued'), screen('queue-alt-up-5-empty-box')], []);
  assert.deepEqual(await withdrawCodexQueue(ended.deps, QUEUED, parseCodexScreen), { texts: [], sent: 3 });
  await assert.rejects(withdrawCodexQueue(pane([screen('queue-alt-up-5-empty-box')], []).deps, QUEUED, parseCodexScreen), (error: unknown) => error instanceof CodexQueueStopped && error.reason === 'screen');
  // Folded in the box and not Lectern's: left there, nothing taken.
  const folded = pane(['queue-three-queued', 'queue-alt-up-1'].map(screen), []);
  const fold = (frame: string) => frame.replace('q three', '[Pasted Content 1500 chars]');
  await assert.rejects(withdrawCodexQueue({ ...folded.deps, key: async (...args) => fold(await folded.deps.key(...args)), capture: async () => fold(await folded.deps.capture()) }, [], parseCodexScreen),
    (error: unknown) => error instanceof CodexQueueStopped && error.reason === 'unread');
});
