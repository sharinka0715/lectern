import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseCodexScreen } from '../src/codex/screen';
import { codexOption, codexPermissionScreen, sameCodexDialog } from '../src/codex/dialogs';
import { codexHints, offersKey } from '../src/codex/hints';

// codex-cli 0.177.3 captures; network-approval, permissions-request and mcp-* are plain text set from Codex's own render
// snapshots (bottom_pane/snapshots), which the sandbox cannot bring up.
const capture = (name: string, styled = true) => readFileSync(new URL(`./fixtures/codex/screens/${name}.${styled ? 'ansi' : 'txt'}`, import.meta.url), 'utf8');
const dialog = (name: string, styled = true) => parseCodexScreen(capture(name, styled)).dialog!;
const labels = (name: string, styled = true) => dialog(name, styled).options.map(option => `${option.focused ? '>' : ''}${option.label}`);

test('codex dialogs: command approval, title, content, choices with keys, rows for the guard', () => {
  for (const styled of [true, false]) {
    const exec = dialog('approval-exec', styled);
    assert.deepEqual([exec.kind, exec.asks, exec.title], ['exec', true, 'Would you like to run the following command?']);
    assert.deepEqual(exec.content, ['Environment: local', 'Reason: Do you allow the fake to touch a file outside the workspace?', '$ touch /tmp/cx-escalated-probe']);
    assert.deepEqual(exec.options.map(option => [option.number, option.key, option.focused]), [[1, 'y', true], [2, 'p', false], [3, 'esc', false]]);
    assert.equal(exec.footer, 'Press enter to confirm or esc to cancel');
    const lines = capture('approval-exec', styled).replace(/\x1b\[[0-9;:]*m/gu, '').split('\n');
    assert.match(lines[exec.span.top], /Would you like to run/u);
    assert.match(lines[exec.span.footer], /Press enter to confirm/u);
  }
  // Choices by their words, not their number (the server decides which it offers).
  assert.equal(codexOption(dialog('approval-exec'), 'No, and tell Codex')?.number, 3);
  assert.equal(codexOption(dialog('approval-exec'), 'Yes, and don\'t ask again')?.label,
    'Yes, and don\'t ask again for commands that start with `touch /tmp/cx-escalated-probe` (p)');
  // 60 columns: the label wraps onto a row of its own.
  const narrow = dialog('approval-exec-60');
  assert.equal(narrow.options[1].label, 'Yes, and don\'t ask again for commands that start with `touch /tmp/cx-escalated-probe` (p)');
  assert.deepEqual(narrow.content.slice(1, 3), ['Reason: Do you allow the fake to touch a file outside', 'the workspace?']);
  assert.equal(parseCodexScreen(capture('approval-exec')).composer, undefined);
});

test('codex dialogs: patch, network and permission approvals', () => {
  const patch = dialog('approval-patch');
  assert.deepEqual([patch.kind, patch.content], ['patch', ['Description: Apply proposed file edits', 'Destination: /home/user/project/hello.txt']]);
  assert.deepEqual(patch.options.map(option => option.key), ['y', 'a', 'esc']);
  const network = dialog('network-approval', false);
  assert.deepEqual([network.kind, network.title, network.content], ['network', 'Do you want to approve network access to "example.com"?', ['Reason: network request blocked']]);
  assert.deepEqual(network.options.map(option => option.key), ['y', 'a', 'p', 'esc']);
  const grant = dialog('permissions-request', false);
  assert.deepEqual([grant.kind, grant.options.map(option => option.key)], ['permissions', ['y', 'r', 'a', 'd']]);
  assert.match(grant.content[1], /^Permission rule: network; read/u);
});

test('codex dialogs: request_user_input, several questions, notes, the unanswered check', () => {
  const first = dialog('ask2-q1');
  assert.deepEqual([first.kind, first.asks, first.question], ['question', true, { index: 1, total: 2, unanswered: 2, text: 'Which color do you prefer?' }]);
  assert.deepEqual(first.options.map(option => [option.label, option.description]), [['Red (Recommended)', 'A warm color.'], ['Blue', 'A cool color.'],
    ['None of the above', 'Optionally, add details in notes (tab)']]);
  assert.ok(offersKey(first.hints, '←', 'navigate questions'));
  assert.ok(offersKey(first.hints, 'tab', 'add notes') && offersKey(first.hints, 'enter', 'submit answer') && offersKey(first.hints, 'esc', 'interrupt'));
  // The last question submits all; after answering the first, one is left.
  assert.ok(offersKey(dialog('ask2-q2').hints, 'enter', 'submit all'));
  assert.deepEqual(dialog('ask2-q2-after-q1').question, { index: 2, total: 2, unanswered: 1, text: 'Which size should the widget be?' });
  // Notes typed under the choices, and the empty field's grey placeholder.
  assert.deepEqual(dialog('ask2-notes').input, { text: 'my note here', placeholder: false });
  assert.deepEqual(labels('ask2-notes'), ['Red (Recommended)', 'Blue', '>None of the above']);
  assert.deepEqual(dialog('ask2-notes-empty').input, { text: '', placeholder: true });
  const unanswered = dialog('ask2-unanswered');
  assert.deepEqual([unanswered.kind, unanswered.content, labels('ask2-unanswered')], ['unanswered', ['1 unanswered question'], ['>Proceed', 'Go back']]);
  // MCP elicitations (snapshots): a boolean field, a tool call approval.
  const field = dialog('mcp-boolean', false);
  assert.deepEqual([field.kind, field.title, labels('mcp-boolean', false)], ['mcp', 'Field 1/1 (1 required unanswered)', ['>True', 'False']]);
  assert.ok(offersKey(field.hints, 'f6', 'decline'));
  assert.deepEqual(labels('mcp-approval', false), ['>Allow', 'Allow for this session', 'Always allow', 'Cancel']);
});

test('codex dialogs: trust, hooks review, model migration, Task is still running, plan', () => {
  const trust = dialog('trust');
  assert.deepEqual([trust.kind, trust.asks, trust.content[0], labels('trust')], ['trust', true, '/home/user/project', ['>Trust and continue', 'Back to Agent Command Center']]);
  assert.ok(offersKey(trust.hints, '^c', 'quit'));
  assert.deepEqual([dialog('hooks-review').kind, labels('hooks-review')], ['hooks', ['>Review hooks', 'Trust all and continue', 'Continue without trusting (hooks won\'t run)']]);
  const migration = dialog('model-migration');
  assert.deepEqual([migration.kind, migration.title, migration.asks], ['model-migration', 'Meet GPT-6 Sol', true]);
  assert.ok(offersKey(migration.hints, 'enter', 'confirm') && offersKey(migration.hints, 'esc', 'confirm'));
  const running = dialog('daemon-task-running');
  assert.deepEqual([running.kind, running.options.map(option => option.description)], ['task-running',
    ['Stop the current task and stay in Codex', 'Exit Codex and leave the task running', 'Stop the current task and exit Codex']]);
  assert.deepEqual([dialog('plan-implement').kind, labels('plan-implement')[0]], ['plan', '>Yes, implement this plan']);
});

test('codex dialogs: list panels the user opens do not ask; a scrolled list; /status is a panel', () => {
  const permissions = dialog('permissions-panel');
  assert.deepEqual([permissions.kind, permissions.asks, permissions.title], ['list', false, 'Update Model Permissions']);
  assert.equal(permissions.options[0].description, 'Read and edit workspace files and run commands, with approval required for internet access or edits outside the workspace');
  assert.equal(permissions.options[0].current, true);
  const models = dialog('model-panel-scrolled');
  assert.deepEqual(models.more, { above: true, below: false });
  assert.deepEqual(models.options.map(option => option.number ?? null), [5, 6, 7, 8, 9, null, null, null]);
  assert.deepEqual(models.options.at(-1), { label: 'GPT-5.5 (current)', description: 'Legacy coding model.', focused: true, current: true });
  assert.deepEqual(labels('real-model-efforts').slice(3), ['>Extra high (current)', 'Persistent', 'More reasoning…']);
  assert.equal(dialog('real-model').more?.below, true);
  assert.deepEqual(labels('subagents-panel')[0], '>• Main [default] (current)');
  const status = parseCodexScreen(capture('real-status'));
  assert.deepEqual([status.dialog, status.panel?.title], [undefined, '>_ Session status']);
  assert.ok(offersKey(status.panel!.hints, 'esc', 'close'));
});

test('codex dialogs: key hint rows in every form Codex writes', () => {
  assert.deepEqual(codexHints('  enter select · esc back'), [{ key: 'enter', action: 'select' }, { key: 'esc', action: 'back' }]);
  assert.deepEqual(codexHints('Press enter to confirm or esc to cancel'), [{ key: 'enter', action: 'confirm' }, { key: 'esc', action: 'cancel' }]);
  assert.deepEqual(codexHints('tab or esc to clear notes | enter to submit answer'),
    [{ key: 'tab', action: 'clear notes' }, { key: 'esc', action: 'clear notes' }, { key: 'enter', action: 'submit answer' }]);
  assert.deepEqual(codexHints('enter to submit all | ⌃p / ⌃n change question'), [{ key: 'enter', action: 'submit all' }, { key: '⌃p / ⌃n', action: 'change question' }]);
  assert.deepEqual(codexHints('enter default · s session · esc back')?.map(hint => hint.key), ['enter', 's', 'esc']);
  assert.ok(offersKey(codexHints('enter/esc confirm · ^c quit'), 'esc', 'confirm'));
  // Sentences and titles are no hints.
  for (const row of ['Would you like to run the following command?', 'Browsing transcript · ↑↓/jk scroll', '  Fake Model · medium · Ready']) assert.equal(codexHints(row), undefined, row);
  // The main screen's own hint rows never make a dialog.
  for (const name of ['esc-primed', 'scrolled-up', 'shortcuts-overlay', 'streaming']) assert.equal(parseCodexScreen(capture(name, false)).dialog, undefined, name);
});

test('codex dialogs: as Lectern\'s permission card, and the same dialog again', () => {
  const exec = dialog('approval-exec');
  const card = codexPermissionScreen(exec);
  assert.equal(card.kind, undefined);
  assert.deepEqual(card.options.map(option => [option.number, option.focused]), [[1, true], [2, false], [3, false]]);
  assert.equal(card.escape, 'cancel');
  assert.equal(codexPermissionScreen(dialog('trust')).kind, 'native-dialog');
  assert.equal(codexPermissionScreen(dialog('ask2-q1')).question, 'Which color do you prefer?');
  // Unnumbered choices get their place in the list.
  assert.equal(codexPermissionScreen(dialog('model-panel-scrolled')).options.at(-1)?.number, 8);
  assert.ok(sameCodexDialog(exec, dialog('approval-exec', false)));
  assert.ok(!sameCodexDialog(exec, dialog('approval-patch')));
  assert.ok(!sameCodexDialog(dialog('ask2-q1'), dialog('ask2-q2')));
});
