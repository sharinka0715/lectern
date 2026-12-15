// Codex CLI's async question view (request_user_input_async) read off real Codex 0.177.4 screens (Lectern's launch,
// sandbox; tests/fixtures/codex/async/): collapsed with its count (and countdown), expanded on a question (k of N, the
// focus, Codex's Other empty, typed, a long paste folded, a field), answers waiting to go in, the box back after the last.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseCodexScreen } from '../src/codex/screen';
import { asyncWaiting } from '../src/codex/async-view';
import { TMUX_KEYS, answerCodexAsync, emptyDraft, hintKey, pasteShown, showsQuestion } from '../src/codex/async-answer';
import { codexScreenStatus } from '../src/codex/screen';

const screen = (name: string, styled = true) => parseCodexScreen(readFileSync(new URL(`./fixtures/codex/async/${name}.${styled ? 'ansi' : 'txt'}`, import.meta.url), 'utf8'));
const color = { call: 'cx_aq3_0_0', index: 0, title: 'Pick a color?', options: ['red', 'blue'] };
const notes = { call: 'cx_aq3_0_0', index: 1, title: 'Any notes?', options: [] };
const view = (name: string, styled = true) => screen(name, styled).asyncView!;
const focus = (name: string) => view(name).options.map(option => `${option.focused ? '›' : ''}${option.label}${option.dim ? ' (dim)' : ''}`);

test('codex async view: collapsed above the box, its count and countdown; the busy row and box read as before', () => {
  for (const styled of [true, false]) {
    const collapsed = screen('collapsed-3', styled);
    assert.deepEqual([collapsed.asyncSummary?.count, collapsed.asyncSummary?.key, collapsed.asyncSummary?.countdown], [3, 'shift+←', undefined]);
    assert.ok(collapsed.composer?.empty && !collapsed.asyncView && !collapsed.dialog);
    assert.equal(collapsed.busy?.source, 'status', 'the busy row above the questions');
    assert.equal(collapsed.conversationEnd, collapsed.busy?.row);
  }
  assert.deepEqual([screen('collapsed-countdown').asyncSummary?.count, screen('collapsed-countdown').asyncSummary?.countdown], [1, 20]);
  const ended = screen('turn-ended');
  assert.ok(!ended.asyncSummary && !ended.asyncView && !ended.busy && ended.composer?.empty, 'the turn ended: Codex dropped them');
});

test('codex async view: expanded on a question, its place, answers and focus, the hints; no dialog, still at work', () => {
  for (const styled of [true, false]) {
    const first = screen('q1-of-3', styled);
    assert.ok(first.asyncView && !first.composer && !first.dialog && !first.asyncSummary);
    assert.equal(codexScreenStatus(first), 'working', 'the busy row above the view');
    assert.deepEqual(first.asyncView.progress, { index: 1, total: 3 });
    assert.equal(first.asyncView.title, 'Pick a color?');
    assert.deepEqual(first.asyncView.options.map(option => [option.number, option.label, option.focused]), [[1, 'red', true], [2, 'blue', false], [3, 'Other', false]]);
    assert.deepEqual(first.asyncView.hints, ['enter submit', '^] skip', 'shift+→ main prompt', 'shift+← next question']);
    assert.ok(showsQuestion(first.asyncView, color) && !showsQuestion(first.asyncView, notes));
  }
  const hints = view('q1-of-3').hints;
  assert.deepEqual([hintKey(hints, 'skip'), hintKey(hints, 'main prompt'), hintKey(hints, 'next question'), hintKey(hints, 'prev question')], ['C-]', 'S-Right', 'S-Left', undefined]);
  assert.deepEqual(focus('q1-down'), ['red', '›blue', 'Other']);
  // The last of three: back, no next.
  const third = view('two-calls-q1');
  assert.deepEqual([third.progress, third.title], [{ index: 1, total: 3 }, 'First call?']);
});

test("codex async view: Codex's Other, empty, typed, left with a draft, a long paste folded; a question with a field", () => {
  assert.deepEqual(focus('q1-other-empty'), ['red', 'blue', '›Other (dim)']);
  assert.ok(emptyDraft(view('q1-other-empty')));
  assert.deepEqual(focus('q1-other-typed'), ['red', 'blue', '›purple haze']);
  assert.ok(!emptyDraft(view('q1-other-typed')) && pasteShown(view('q1-other-typed'), 'purple haze') && !pasteShown(view('q1-other-typed'), 'purple'));
  // Focus back on an answer: the Other row shows the draft, which is still there.
  assert.deepEqual(focus('q1-other-left'), ['red', '›blue', 'purple haze']);
  assert.ok(!emptyDraft(view('q1-other-left')) && !pasteShown(view('q1-other-left'), 'purple haze'), 'the field is not focused');
  // An answer called Other: Codex's own row says so.
  const named = { call: 'cx_aqtwo_1_0', index: 1, title: 'Second call B?', options: ['x', 'Other'] };
  assert.deepEqual(focus('other-named-other'), ['›x', 'Other', 'Other (write an answer)']);
  assert.ok(showsQuestion(view('other-named-other'), named) && emptyDraft(view('other-named-other-focused')));
  const long = 'L'.repeat(700) + ' middle ' + 'M'.repeat(700);
  assert.equal(view('other-long-paste').options.at(-1)?.label, '[Pasted Content 1408 chars]');
  assert.ok(pasteShown(view('other-long-paste'), long) && !pasteShown(view('other-long-paste'), long + 'x'));
  for (const styled of [true, false]) {
    const empty = view('q2-field-empty', styled);
    assert.deepEqual([empty.progress, empty.title, empty.options, empty.field], [{ index: 2, total: 3 }, 'Any notes?', [], { text: '', placeholder: true }]);
    assert.ok(showsQuestion(empty, notes) && !showsQuestion(empty, color) && emptyDraft(empty));
    assert.deepEqual(view('q2-field-typed', styled).field, { text: 'a note', placeholder: false });
    assert.deepEqual(view('q2-field-empty', styled).hints.slice(2), ['shift+→ prev question', 'shift+← next question']);
  }
  assert.ok(pasteShown(view('q2-field-typed'), 'a note'));
});

test('codex async view: after an answer the next question takes its place and the answer waits; the last one alone', () => {
  const after = screen('answered-one-waiting');
  assert.deepEqual([after.asyncView?.progress, after.asyncView?.title], [{ index: 1, total: 2 }, 'Pick a color?']);
  assert.deepEqual(focus('answered-one-waiting'), ['red', '›blue', 'purple haze'], 'its draft kept');
  assert.deepEqual(asyncWaiting(after.pending), [{ question: 'Pick a size?', answer: 'large' }]);
  const last = view('last-question');
  assert.deepEqual([last.progress, last.title, last.field, last.hints], [undefined, 'Any notes?', { text: 'a note', placeholder: false }, ['enter submit', '^] skip', 'shift+→ main prompt']]);
  const back = screen('skipped-last');
  assert.ok(back.composer?.empty && !back.asyncView && !back.asyncSummary && back.busy);
  assert.deepEqual(asyncWaiting(back.pending), [{ question: 'Pick a size?', answer: 'large' }, { question: 'Pick a color?', answer: 'blue' }]);
  assert.deepEqual(back.pending?.queued, []);
  const long = asyncWaiting(screen('long-answer-waiting').pending);
  assert.equal(long[0].question, 'Second call B?');
  assert.match(long[0].answer, /^L{100,}$/u, 'cut to its rows');
});

// Codex names modifier keys by its platform (tui/src/key_hint.rs): a Codex on a Mac says "⇧← to answer", "⌃] skip"
// (0.5.0's macOS CI: Lectern knew only Linux's names, found no key to open the view and answered nothing).
const mac = (name: string) => parseCodexScreen(readFileSync(new URL(`./fixtures/codex/async/${name}.ansi`, import.meta.url), 'utf8')
  .replaceAll('shift+', '⇧').replaceAll('^]', '⌃]'));
test("codex async view: a Mac's key names (⇧←, ⌃]) open, move, skip and close as Linux's do", () => {
  const collapsed = mac('collapsed-3');
  assert.equal(collapsed.asyncSummary?.key, '⇧←');
  assert.equal(TMUX_KEYS[collapsed.asyncSummary!.key!.toLowerCase()], 'S-Left');
  const first = mac('q1-of-3').asyncView!;
  assert.deepEqual(first.hints, ['enter submit', '⌃] skip', '⇧→ main prompt', '⇧← next question']);
  assert.deepEqual([hintKey(first.hints, 'skip'), hintKey(first.hints, 'main prompt'), hintKey(first.hints, 'next question')], ['C-]', 'S-Right', 'S-Left']);
  assert.equal(hintKey(mac('q2-field-empty').asyncView!.hints, 'prev question'), 'S-Right');
  // Alt and ctrl+ as other platforms name them.
  assert.deepEqual(['⌥↑', 'alt+↑', '⌥↓', 'ctrl+]'].map(key => TMUX_KEYS[key]), ['M-Up', 'M-Up', 'M-Down', 'C-]']);
});

test('codex async answer: a question not on screen yet while the turn runs is waited for, not taken as gone', async () => {
  // The rollout has a question before Codex's screen on a loaded machine (macOS CI): a card answered then read no
  // question on a screen at work, said "gone" and pressed nothing. Here the screen shows the turn at work for a few
  // reads, then the turn's end (Codex dropped the questions): the answer goes as a message.
  const busy = readFileSync(new URL('./fixtures/codex/screens/busy-working.ansi', import.meta.url), 'utf8');
  const ended = readFileSync(new URL('./fixtures/codex/async/turn-ended.ansi', import.meta.url), 'utf8');
  assert.ok(parseCodexScreen(busy).busy && !parseCodexScreen(busy).asyncSummary && !parseCodexScreen(ended).busy && !parseCodexScreen(ended).asyncSummary);
  let reads = 0;
  const sent: string[] = [];
  const driver = { observe: async () => (reads++, busy), capture: async () => ++reads < 5 ? busy : ended,
    key: async () => { throw new Error('no key'); }, paste: async () => { throw new Error('no paste'); }, send: async (text: string) => { sent.push(text); } };
  const result = await answerCodexAsync(driver, notes, { kind: 'other', text: 'my notes' }, { inTurn: true, expected: 2 }, 300, 3000);
  assert.deepEqual([result.settled, result.via], [{ state: 'answered', answer: 'my notes' }, 'message']);
  assert.equal(sent.length, 1);
  // Still nothing on screen when the wait is over: gone, as before.
  reads = -1000;
  assert.deepEqual((await answerCodexAsync(driver, notes, { kind: 'other', text: 'x' }, { inTurn: true }, 300, 300)).settled, { state: 'gone' });
});
