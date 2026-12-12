// Codex CLI's dialogs as Lectern's cards (codex-cli 0.177.3 sandbox captures, tests/fixtures/codex/screens/dlg-*): which
// card each dialog gets, the permission card's write-in and notes, the question card (request_user_input pages, its
// unanswered confirmation, MCP forms) and what Lectern remembers of a question set.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseCodexScreen } from '../src/codex/screen';
import { codexDialogCard, codexPermissionScreen, isMcpApproval } from '../src/codex/dialogs';
import { codexQuestionScreen, rememberAnswer, rememberQuestions, type CodexQuestionMemo } from '../src/codex/questions';
import { codexScreenAdapter, type CodexRead } from '../src/codex/adapter';

const capture = (name: string, styled = true) => readFileSync(new URL(`./fixtures/codex/screens/${name}.${styled ? 'ansi' : 'txt'}`, import.meta.url), 'utf8');
const dialog = (name: string, styled = true) => parseCodexScreen(capture(name, styled)).dialog!;
const read = (name: string, questions?: CodexQuestionMemo): CodexRead => ({ screen: parseCodexScreen(capture(name)), ...(questions && { questions }) });

test('codex dialogs: which card each dialog gets', () => {
  const cards = Object.fromEntries(['approval-exec', 'approval-patch', 'dlg-permissions', 'network-approval', 'dlg-mcp-approval', 'mcp-approval', 'dlg-mcp-form-select',
    'dlg-mcp-form-text', 'dlg-ask3-q1', 'dlg-ask3-unanswered', 'trust', 'hooks-review', 'model-migration', 'dlg-plan-implement', 'daemon-task-running',
    'model-panel-scrolled'].map(name => [name, codexDialogCard(dialog(name, !['network-approval', 'mcp-approval'].includes(name)))]));
  assert.deepEqual(cards, {
    'approval-exec': 'permission', 'approval-patch': 'permission', 'dlg-permissions': 'permission', 'network-approval': 'permission',
    'dlg-mcp-approval': 'permission', 'mcp-approval': 'permission', 'dlg-mcp-form-select': 'question', 'dlg-mcp-form-text': 'question',
    'dlg-ask3-q1': 'question', 'dlg-ask3-unanswered': 'question', trust: 'permission', 'hooks-review': 'permission', 'model-migration': 'permission',
    'dlg-plan-implement': 'permission', 'daemon-task-running': 'permission', 'model-panel-scrolled': undefined,
  });
  assert.ok(isMcpApproval(dialog('dlg-mcp-approval')));
  // The adapter offers each to its own card only.
  assert.ok(codexScreenAdapter.question!(read('dlg-ask3-q1')) && !codexScreenAdapter.dialog(read('dlg-ask3-q1')));
  assert.ok(codexScreenAdapter.dialog(read('approval-exec')) && !codexScreenAdapter.question!(read('approval-exec')));
});

test('codex dialogs: the update offer and the working-folder prompt are read; the first is no card', () => {
  const update = parseCodexScreen(['', '  Update available · 0.177.3 → 0.178.0', '  Release notes: https://github.com/openai/codex/releases/latest', '',
    '› 1. Update now (runs `npm install -g @openai/codex`)', '  2. Skip', '  3. Skip until next version', '', '  enter continue · esc skip', ''].join('\n')).dialog!;
  assert.deepEqual([update.kind, update.asks, codexDialogCard(update), update.options.length], ['update', false, undefined, 3]);
  const cwd = parseCodexScreen(['', '  Working directory · resume', '  Session = latest cwd recorded in the resumed session', '  Current = your current working directory', '',
    '› 1. Use session directory (/home/user/project)', '  2. Use current directory (/home/user)', '  3. Always use session directory', '  4. Always use current directory', '',
    '  enter continue · esc use session · ⌃c quit', ''].join('\n')).dialog!;
  assert.deepEqual([cwd.kind, cwd.asks, codexDialogCard(cwd)], ['cwd', true, 'permission']);
  assert.equal(codexPermissionScreen(cwd).kind, 'native-dialog');
});

test('codex dialogs: approvals take the guidance on "No, and tell Codex…", say Esc ends the turn; an MCP tool approval', () => {
  const exec = codexPermissionScreen(dialog('dlg-exec-tell-focus'));
  assert.equal(exec.kind, undefined);
  assert.deepEqual(exec.options.map(option => [option.number, !!option.writeIn, option.focused]), [[1, false, false], [2, false, false], [3, true, true]]);
  assert.equal(exec.notice?.length, 1);
  assert.equal(codexPermissionScreen(dialog('approval-patch')).options.find(option => option.writeIn)?.label, 'No, and tell Codex what to do differently (esc)');
  // Request permissions: Esc denies this request only, the turn goes on.
  const permissions = codexPermissionScreen(dialog('dlg-permissions'));
  assert.deepEqual([permissions.title, permissions.notice, permissions.options.some(option => option.writeIn)], ['Would you like to grant these permissions?', undefined, false]);
  assert.deepEqual(dialog('dlg-permissions').content, ['Environment: local', 'Reason: Need the network', 'Permission rule: network']);
  const mcp = codexPermissionScreen(dialog('dlg-mcp-approval'));
  assert.deepEqual([mcp.kind, mcp.title, mcp.content], [undefined, 'Allow the fake MCP server to run tool "echo"?', ['text: hi']]);
  assert.deepEqual(mcp.options.map(option => option.label), ['Allow', 'Allow for this session', 'Always allow', 'Cancel']);
  // An approval that came up while a draft was in the box (Codex holds it until typing pauses for a second).
  assert.equal(dialog('dlg-exec-late').title, 'Would you like to run the following command?');
  assert.equal(parseCodexScreen(capture('dlg-exec-late-after')).composer?.text, 'xxxxxxxxxxxx');
});

test('codex questions: a page of several, its choices, notes and the submit row', () => {
  const memo = rememberQuestions(undefined, dialog('dlg-ask3-q1'))!;
  const q1 = codexQuestionScreen(dialog('dlg-ask3-q1'), memo)!;
  assert.deepEqual([q1.kind, q1.activeTab, q1.question, q1.multiSelect, q1.canAmend, q1.notesOnly, q1.cancelEndsTurn], ['question', 0, 'Which color do you prefer?', false, true, true, true]);
  assert.deepEqual(q1.tabs, [{ label: '1', answered: false }, { label: '2', answered: false }, { label: '3', answered: false }]);
  assert.deepEqual(q1.options.map(option => [option.number, option.label, option.kind, option.focused, option.checked]),
    [[1, 'Red (Recommended)', 'choice', true, false], [2, 'Blue', 'choice', false, false], [3, 'None of the above', 'other', false, false], [4, 'Submit', 'submit', false, undefined]]);
  assert.equal(q1.input, undefined);
  // Tab on Blue: its notes, being edited (no ←/→ hint then).
  const open = codexQuestionScreen(dialog('dlg-ask3-notes-open'), memo)!;
  assert.deepEqual(open.input, { kind: 'notes', number: 2, value: '', focused: true });
  assert.deepEqual(codexQuestionScreen(dialog('dlg-ask3-notes-typed'), memo)!.input, { kind: 'notes', number: 2, value: 'first note', focused: true });
  // Back on a question with notes while the choices have the focus.
  const back = codexQuestionScreen(dialog('dlg-ask3-q1-back'), memo)!;
  assert.deepEqual(back.input, { kind: 'notes', number: 2, value: 'my note', focused: false });
  // The last one answered (no count left): every tab answered, the choice checked, no submit row.
  const space = codexQuestionScreen(dialog('dlg-ask3-q3-space'), memo)!;
  assert.ok(space.tabs.every(tab => tab.answered));
  assert.deepEqual(space.options.map(option => [option.kind, !!option.checked]), [['choice', true], ['choice', false], ['other', false]]);
  // Backspace cleared the choice: nothing focused.
  assert.ok(!codexQuestionScreen(dialog('dlg-ask3-q3-cleared'), memo)!.options.some(option => option.focused));
  // Plain text reads the same.
  assert.deepEqual(codexQuestionScreen(dialog('dlg-ask3-q1', false), memo), q1);
});

test('codex questions: what Lectern answered shows in the tabs and on the unanswered confirmation', () => {
  const memos = new Map<string, CodexQuestionMemo>();
  memos.set('%1', rememberQuestions(undefined, dialog('dlg-ask3-q1'))!);
  rememberAnswer(memos, '%1', 0, { answer: 'Blue', notes: 'my note' });
  memos.set('%1', rememberQuestions(memos.get('%1'), dialog('dlg-ask3-q2'))!);
  rememberAnswer(memos, '%1', 1, { answer: 'Gadget' });
  memos.set('%1', rememberQuestions(memos.get('%1'), dialog('dlg-ask3-q3'))!);
  const memo = memos.get('%1')!;
  assert.deepEqual(memo.texts, ['Which color do you prefer?', 'What should the widget be called?', 'Which size should the widget be?']);
  assert.deepEqual(codexQuestionScreen(dialog('dlg-ask3-q3'), memo)!.tabs.map(tab => tab.answered), [true, true, false]);
  const review = codexQuestionScreen(dialog('dlg-ask3-unanswered'), memo)!;
  assert.deepEqual([review.kind, review.activeTab, review.cancelEndsTurn], ['review', 3, true]);
  assert.deepEqual(review.options, [{ number: 1, label: 'Proceed', kind: 'submit', focused: true }]);
  assert.deepEqual(review.review, [{ question: 'Which color do you prefer?', answer: 'Blue · my note' }, { question: 'What should the widget be called?', answer: 'Gadget' }]);
  assert.deepEqual(review.tabs.map(tab => tab.answered), [true, true, false]);
  // The confirmation keeps the memo; another set (another count or text) starts afresh; no dialog forgets it.
  assert.equal(rememberQuestions(memo, dialog('dlg-ask3-unanswered')), memo);
  assert.deepEqual(rememberQuestions(memo, dialog('ask2-q1'))!.answers, [undefined, undefined]);
  assert.equal(rememberQuestions(memo, undefined), undefined);
});

test('codex questions: MCP forms are pages of fields; a text field is the custom answer being edited', () => {
  const select = codexQuestionScreen(dialog('dlg-mcp-form-select'))!;
  assert.deepEqual([select.kind, select.activeTab, select.tabs.length, select.cancelEndsTurn, select.canAmend], ['question', 0, 3, false, undefined]);
  assert.equal(select.question, 'Please fill in the form.\nConfirm\nGo ahead?');
  assert.deepEqual(select.options.map(option => [option.label, option.kind, option.focused]), [['True', 'choice', true], ['False', 'choice', false]]);
  const text = codexQuestionScreen(dialog('dlg-mcp-form-text'))!;
  assert.deepEqual([text.activeTab, text.question], [1, 'Please fill in the form.\nName\nWhat to call it.']);
  assert.deepEqual(text.options, [{ number: 1, label: 'Type your answer', kind: 'other', focused: true }]);
  assert.deepEqual(text.input, { kind: 'other', number: 1, value: '', focused: true });
  assert.deepEqual(dialog('dlg-mcp-form-text', false).input, { text: '', placeholder: true });
  // With rules round the field (Lectern starts Codex with truecolor), and with what is typed in it.
  const rule = `  ${'─'.repeat(116)}`;
  const ruled = capture('dlg-mcp-form-text', false).replace('  › Type your answer\n', `${rule}\n  › Gizmo\n${rule}\n`);
  const typed = parseCodexScreen(ruled).dialog!;
  assert.deepEqual([typed.kind, typed.input], ['mcp', { text: 'Gizmo', placeholder: false }]);
  assert.deepEqual(codexQuestionScreen(typed)!.input, { kind: 'other', number: 1, value: 'Gizmo', focused: true });
});

test('codex dialogs: Plan mode in the hint row; the implement offer is a card; an async question leaves the box as it is', () => {
  assert.ok(parseCodexScreen(capture('dlg-plan-mode-on')).hints?.planMode);
  assert.equal(codexScreenAdapter.executionMode(read('dlg-plan-mode-on'))?.mode, 'plan');
  const implement = codexPermissionScreen(dialog('dlg-plan-implement'));
  assert.deepEqual([implement.kind, implement.title, implement.escape], ['native-dialog', 'Implement this plan?', 'back']);
  assert.deepEqual(implement.options.map(option => option.label), ['Yes, implement this plan', 'Yes, clear context and implement', 'No, stay in Plan mode']);
  const asked = parseCodexScreen(capture('dlg-async-question'));
  assert.ok(asked.composer?.empty && !asked.dialog);
});
