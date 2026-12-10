// Claude Code 2.1.341 writes the keys' names in its dialogs' key hints in lower case ("enter to confirm · esc to
// cancel", "↑/↓ to navigate · enter to select · esc to cancel", "c to copy · f to fork · esc to close", "shift+tab to …").
// Samples: screens of the compatibility matrix's runs (.failure.json, sandbox paths replaced) and of
// scripts/cc-matrix/probe-dialog-keys.mjs (sandbox, fake API); the /btw panel's are in btw.test.ts.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { hasAnyHint, hasHints, hintKey, keyHints, mentionsHint, onlyHints } from '../src/core/key-hints';
import { parseBypassConsent, parseDirectoryTrust } from '../src/core/trust-screen';
import { readRewind } from '../src/core/turn-controls';
import { parsePermissionScreen } from '../src/core/permission-screen';
import { readHookQuestion } from '../src/core/question-hook';
import { parseQuestionScreen } from '../src/core/question-screen';
import { parseModelSwitchConfirmation, parseSettingScreen } from '../src/core/settings-screen';
import { parseGoalPanelLines } from '../src/core/goal-screen';
import { classifySessionScreen } from '../src/core/screen';
import { t } from '../src/shared/i18n';

const sample = (name: string) => readFileSync(new URL(`./fixtures/dialogs-2.1.341/${name}`, import.meta.url), 'utf8');
const question = (name: string) => parseQuestionScreen(sample(`${name}.ansi`), { pendingToolUse: true });

test('key hints: the key\'s name in any case, what it does as written', () => {
  assert.equal(hasHints('↑/↓ to navigate · enter to select · esc to cancel', 'Enter to select', 'Esc to cancel'), true);
  assert.equal(hasHints('↑/↓ to navigate · Enter to select · Esc to cancel', 'enter to select', 'esc to cancel'), true);
  assert.equal(onlyHints('enter to confirm · esc to cancel', 'Enter to confirm', 'Esc to cancel'), true);
  assert.equal(onlyHints('enter to confirm · esc to cancel · tab to amend', 'Enter to confirm', 'Esc to cancel'), false, 'exactly these');
  assert.equal(hasHints('Esc to Cancel', 'Esc to cancel'), false, 'what the key does keeps its case');
  assert.equal(hasAnyHint('space to toggle · esc to cancel', 'Enter to select', 'Space to toggle'), true);
  assert.equal(hintKey('shift+tab to leave for accept edits mode and stop'), 'shift+tab');
  assert.equal(hintKey('↑/↓ to navigate'), '↑/↓');
  assert.equal(keyHints('Do you want to proceed?'), undefined);
  assert.equal(keyHints('enter to confirm · Do you want to proceed?'), undefined);
  // In other text, or a row a narrow pane wrapped: the whole hint, with its key in any case.
  assert.equal(mentionsHint('stop · esc to cancel', 'Esc to cancel'), true);
  assert.equal(mentionsHint('  enter to stay in auto mode · shift+tab to leave', 'Enter to stay in auto mode'), true);
  assert.equal(mentionsHint('press escape to cancel', 'Esc to cancel'), false);
  assert.equal(mentionsHint('Esc to cancelled', 'Esc to cancel'), false);
  assert.equal(mentionsHint('Esc to Cancel', 'Esc to cancel'), false);
});

test('2.1.341 folder trust and full-access consent read as before', () => {
  const trust = parseDirectoryTrust(sample('trust.txt'))!;
  assert.deepEqual([trust.cwd, trust.focused, trust.acceptLabel, trust.cancelLabel], ['/tmp/ccm-sandbox/fresh-work', 'exit', 'Yes, I trust this folder', 'No, exit']);
  assert.deepEqual(classifySessionScreen(sample('trust.txt')), { status: 'waiting', detail: t('core.waitingTrust') });
  const consent = parseBypassConsent(sample('bypass-consent.txt'))!;
  assert.deepEqual([consent.kind, consent.focused, consent.acceptLabel], ['bypass', 'exit', 'Yes, I accept']);
  assert.deepEqual(classifySessionScreen(sample('bypass-consent.txt')), { status: 'waiting', detail: t('core.waitingBypass') });
});

test('2.1.341 "Switch model?" confirmation, with its key hints', () => {
  const confirm = parseModelSwitchConfirmation(sample('model-switch.txt'))!;
  assert.deepEqual([confirm.kind, confirm.targetLabel, confirm.focused, confirm.footerObserved], ['model', 'Sonnet 5.5', 'confirm', true]);
  assert.deepEqual(classifySessionScreen(sample('model-switch.txt')), { status: 'waiting', detail: t('core.waitingModelCache') });
});

test('2.1.341 /rewind list', () => {
  const list = readRewind(sample('rewind-list.txt'))!;
  assert.equal(list.stage, 'checkpoint');
  assert.deepEqual(list.rows.map(row => row.label), ['First fixture prompt ccm:rewind-compact-early', 'Second fixture prompt ccm:rewind-compact-before',
    '/compact', 'Third fixture prompt ccm:rewind-compact-after', '(current)']);
  assert.equal(list.focused, 4);
  assert.deepEqual(classifySessionScreen(sample('rewind-list.txt')), { status: 'waiting', detail: t('core.waitingTerminalNotice') });
});

test('2.1.341 "Auto mode can\'t check actions": a card with both ways out', () => {
  const dialog = parsePermissionScreen(sample('auto-mode-unavailable.txt'))!;
  assert.equal(dialog.kind, 'auto-mode-unavailable');
  assert.equal(dialog.footer, 'enter to stay in auto mode · shift+tab to leave for accept edits mode and stop · esc to cancel');
  assert.deepEqual(dialog.options.map(option => [option.key, !!option.unavailable]), [['Enter', false], ['BTab', false]]);
  const short = sample('auto-mode-unavailable.txt').replace('and stop · esc', 'and stop (needs a taller window) · esc');
  assert.equal(parsePermissionScreen(short)!.options[1].unavailable, true);
  assert.deepEqual(classifySessionScreen(sample('auto-mode-unavailable.txt')), { status: 'waiting', detail: t('core.waitingAutoModeUnavailable') });
});

test('2.1.341 question taller than the pane, read with its call\'s input (hooks)', () => {
  const items = Array.from({ length: 30 }, (_, i) => `- Step ${i + 1}: one more row that makes this dialog taller than the pane.`);
  const asked = [{ header: 'Plan', multiSelect: false, question: ['Which plan should run tonight?', '', ...items].join('\n'), options: [
    { label: 'Plan A', description: 'Run the full suite on every target, then publish the report.' },
    { label: 'Plan B', description: 'Run only the quick checks this time.' },
    { label: 'Plan C', description: 'Do nothing tonight and ask again tomorrow.' }] }];
  const screen = readHookQuestion(sample('question-tall.txt'), asked)!;
  assert.equal(screen.question, asked[0].question);
  assert.deepEqual(screen.options.map(option => [option.label, option.focused]).slice(0, 3), [['Plan A', true], ['Plan B', false], ['Plan C', false]]);
});

test('2.1.341 permission dialogs read as tool dialogs whatever is focused', () => {
  for (const name of ['write', 'bash']) {
    const screens = [0, 1, 2].map(i => parsePermissionScreen(sample(`${name}-permission-${i}.txt`)));
    for (const [i, screen] of screens.entries()) {
      assert.ok(screen, `${name} frame ${i}`);
      assert.equal(screen.kind, undefined, `${name} frame ${i} is a tool dialog, not a generic one`);
      assert.equal(screen.options.findIndex(option => option.focused), i);
    }
    assert.equal(screens[0]!.footer, 'tab to amend · esc to cancel');
    assert.equal(screens[1]!.footer, 'esc to cancel');
    assert.equal(screens[0]!.options.at(-1)!.label, 'No');
  }
});

test('2.1.341 questions: one, multi-select, several with their review, a long one', () => {
  const single = question('single')!;
  assert.deepEqual(single.options.map(o => [o.number, o.kind, o.label, o.focused]), [[1, 'choice', 'Tea', true], [2, 'choice', 'Juice', false], [3, 'other', 'Type something else', false]]);
  assert.equal(question('single-down')!.options[1].focused, true);
  assert.deepEqual(question('other-focused')!.input, { kind: 'other', number: 3, value: '', focused: true });
  assert.deepEqual(question('typed')!.input, { kind: 'other', number: 3, value: 'Lemonade please', focused: true });
  assert.equal(question('multi')!.multiSelect, true);
  assert.deepEqual(question('multi-checked')!.options.map(o => !!o.checked), [true, true, false, false, false]);
  assert.equal(question('multi-other')!.input?.focused, true);
  assert.equal(question('multi-submit')!.options.find(o => o.kind === 'submit')?.focused, true);
  assert.deepEqual([question('two-first')!.activeTab, question('two-second')!.activeTab, question('two-second')!.question], [0, 1, 'Which size?']);
  const review = question('two-review')!;
  assert.deepEqual([review.kind, review.review], ['review', [{ question: 'Drink', answer: 'Tea' }, { question: 'Size', answer: 'Large' }]]);
  assert.equal(question('long')!.question, 'We have two options for the deployment script, and each has trade-offs that matter for the team. The first keeps the old flags; the second is simpler but breaks scripts.\n\nWhich one should we use?');
});

test('2.1.341 rewind confirmation, the bare /goal panel and the effort slider', () => {
  const confirm = readRewind(sample('rewind-confirm.txt'))!;
  assert.deepEqual([confirm.stage, confirm.message, confirm.rows.map(row => row.label), confirm.focused],
    ['confirm', '/effort', ['Restore conversation', 'Summarize from here', 'Summarize up to here', 'Never mind'], 0]);
  assert.deepEqual(parseGoalPanelLines(sample('goal-panel.txt').split('\n')), { title: 'Goal', lines: ['No goal set', '/goal <condition> to set one'], dismiss: 'close' });
  assert.deepEqual(parsePermissionScreen(sample('goal-panel.txt'), { generic: true })?.escape, 'close');
  // What the driver reads once the transcript above the menu is set aside (native-settings.ts newSettingViewport).
  const rows = sample('effort.ansi').split('\n');
  const effort = parseSettingScreen(rows.slice(rows.findIndex(row => row.includes('▔▔▔▔'))).join('\n'), 'effort');
  assert.equal(effort.state, 'menu');
  assert.deepEqual(effort.state === 'menu' && [effort.options.find(option => option.focused)?.label, effort.ultracode, effort.sessionOnlyKey, effort.cancelKey], ['medium', 'off', 's', 'Escape']);
});
