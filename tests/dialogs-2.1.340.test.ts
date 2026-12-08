// Claude Code 2.1.340 redrew its dialogs: key hints in another order ("Tab to amend · Esc to cancel"), and
// the AskUserQuestion dialog without divider or Chat row, under an "Ask" tab row (parseAskLayout).
// Samples: scripts/cc-matrix/probe-dialog-keys.mjs (sandbox, fake API).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseQuestionScreen } from '../src/core/question-screen';
import { parsePermissionScreen } from '../src/core/permission-screen';
import { hasHints, keyHints } from '../src/core/key-hints';

const sample = (name: string) => readFileSync(new URL(`./fixtures/dialogs-2.1.340/${name}`, import.meta.url), 'utf8');
const question = (name: string) => parseQuestionScreen(sample(`${name}.ansi`), { pendingToolUse: true });

test('2.1.340 key hints read in any order', () => {
  assert.deepEqual(keyHints('Tab to amend · Esc to cancel'), ['Tab to amend', 'Esc to cancel']);
  assert.equal(hasHints('↑/↓ to navigate · Enter to select · Esc to cancel', 'Esc to cancel', 'Enter to select'), true);
  assert.equal(hasHints('Enter to select · ↑/↓ to navigate · Esc to cancel', 'Enter to select', 'Esc to cancel'), true);
  assert.equal(keyHints('Do you want to proceed?'), undefined);
});

test('2.1.340 permission dialogs read as tool dialogs whatever is focused', () => {
  for (const name of ['write', 'bash']) {
    const screens = [0, 1, 2].map(i => parsePermissionScreen(sample(`${name}-permission-${i}.txt`)));
    for (const [i, screen] of screens.entries()) {
      assert.ok(screen, `${name} frame ${i}`);
      assert.equal(screen.kind, undefined, `${name} frame ${i} is a tool dialog, not a generic one`);
      assert.equal(screen.options.findIndex(option => option.focused), i);
    }
    assert.equal(screens[0]!.footer, 'Tab to amend · Esc to cancel');
    assert.deepEqual(screens[0]!.options.map(option => option.label).at(-1), 'No');
  }
});

test('2.1.340 question: one question, its options and the free-text row', () => {
  const screen = question('single')!;
  assert.equal(screen.kind, 'question');
  assert.deepEqual(screen.tabs, [{ label: 'Drink', answered: false }]);
  assert.equal(screen.question, 'Which drink should we serve?');
  assert.deepEqual(screen.options.map(o => [o.number, o.kind, o.label, o.focused]), [[1, 'choice', 'Tea', true], [2, 'choice', 'Juice', false], [3, 'other', 'Type something else', false]]);
  assert.deepEqual(screen.options.slice(0, 2).map(o => o.description), ['A warm infusion.', 'A cold drink.']);
  assert.deepEqual(screen.input, { kind: 'other', number: 3, value: '', focused: false });
  assert.equal(question('single-down')!.options[1].focused, true);
  assert.deepEqual(question('other-focused')!.input, { kind: 'other', number: 3, value: '', focused: true });
  assert.deepEqual(question('typed')!.input, { kind: 'other', number: 3, value: 'Lemonade please', focused: true });
});

test('2.1.340 question: multi-select checkboxes and Submit', () => {
  const screen = question('multi')!;
  assert.equal(screen.multiSelect, true);
  assert.deepEqual(screen.options.map(o => [o.number, o.kind, o.label, !!o.checked]),
    [[1, 'choice', 'Cheese', false], [2, 'choice', 'Olives', false], [3, 'choice', 'Basil', false], [4, 'other', 'Type something else', false], [5, 'submit', 'Submit', false]]);
  assert.deepEqual(question('multi-checked')!.options.map(o => !!o.checked), [true, true, false, false, false]);
  assert.equal(question('multi-other')!.input?.focused, true);
  assert.equal(question('multi-submit')!.options.find(o => o.kind === 'submit')?.focused, true);
});

test('2.1.340 question: several questions, the active tab from reverse video, and the review page', () => {
  const first = question('two-first')!;
  assert.deepEqual(first.tabs, [{ label: 'Drink', answered: false }, { label: 'Size', answered: false }]);
  assert.equal(first.activeTab, 0);
  const second = question('two-second')!;
  assert.equal(second.activeTab, 1);
  assert.equal(second.question, 'Which size?');
  assert.deepEqual(second.tabs.map(t => t.answered), [true, false]);
  const review = question('two-review')!;
  assert.equal(review.kind, 'review');
  assert.equal(review.activeTab, 2);
  assert.deepEqual(review.review, [{ question: 'Drink', answer: 'Tea' }, { question: 'Size', answer: 'Large' }]);
  assert.deepEqual(review.options.map(o => [o.kind, o.focused]), [['submit', true], ['cancel', false]]);
});

test('2.1.340 question: a long question in barred rows, unwrapped', () => {
  const screen = question('long')!;
  assert.equal(screen.question, 'We have two options for the deployment script, and each has trade-offs that matter for the team. The first keeps the old flags; the second is simpler but breaks scripts.\n\nWhich one should we use?');
  assert.equal(screen.options[1].description, 'Breaks old scripts that call it with the long flag names.');
});

test('2.1.340 question: a plain frame (no styles) leaves the current tab unknown, as before', () => {
  const plain = (name: string) => parseQuestionScreen(sample(`${name}.ansi`).replace(/\x1b\[[0-9;]*m/g, ''), { pendingToolUse: true });
  const first = plain('two-first')!;
  assert.equal(first.kind, 'question');
  assert.equal(first.activeTab, undefined);
  assert.equal(plain('two-review')!.kind, 'review');
});
