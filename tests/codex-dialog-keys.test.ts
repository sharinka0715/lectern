// The keys Lectern sends for Codex CLI's cards, against a scripted pane (codex-cli 0.177.3 frames,
// tests/fixtures/codex/screens/dlg-*): which keys, in which order, one guarded command each, checked on the screen
// after each; a refused key read again and sent once more; a key with no effect left unconfirmed, never resent.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseCodexScreen } from '../src/codex/screen';
import { codexPermissionScreen } from '../src/codex/dialogs';
import { codexQuestionScreen, rememberAnswer, rememberQuestions, type CodexQuestionMemo } from '../src/codex/questions';
import { answerCodexQuestion } from '../src/codex/question-keys';
import { CodexKeyNotSent, answerCodexDialog, sendGuidance } from '../src/codex/dialog-keys';
import { setCodexPlanMode } from '../src/codex/plan-mode';
import { CodexNotices } from '../src/codex/notices';
import { QuestionInputUnconfirmed } from '../src/backend/native-question-actions';

const frame = (name: string) => readFileSync(new URL(`./fixtures/codex/screens/${name}.txt`, import.meta.url), 'utf8');
const BOX = frame('dlg-exec-after-tell');
/** `screen` with the choice numbered `n` focused (plain text: "› " before the number, two spaces elsewhere). */
function focus(screen: string, n: number): string {
  return screen.split('\n').map(line => {
    const row = /^( *)(› |  )(\d+)\. /u.exec(line);
    if (!row || !/\d+\. \S/u.test(line)) return line;
    return `${row[1]}${Number(row[3]) === n ? '› ' : '  '}${line.slice(row[0].length - `${row[3]}. `.length)}`;
  }).join('\n');
}
interface Step { keys?: string[]; text?: string; then: string; refuse?: boolean }
/** A pane that answers each key with the next step's screen, checking the keys are the step's. */
function scripted(start: string, steps: Step[], memos = new Map<string, CodexQuestionMemo>()) {
  let current = start;
  const sent: string[] = [];
  const next = (what: string, got: string[] | string) => {
    const step = steps.shift();
    assert.ok(step, `no step left for ${what} ${JSON.stringify(got)}`);
    assert.deepEqual(typeof got === 'string' ? step.text : step.keys, got, `step ${sent.length + 1}`);
    if (step.refuse) throw new CodexKeyNotSent();
    sent.push(typeof got === 'string' ? `paste:${got}` : got.join('+'));
    current = step.then;
    return current;
  };
  return {
    sent, steps, memos,
    driver: {
      observe: async () => current, capture: async () => current,
      key: async (_frame: string, _span: unknown, keys: string[]) => next('keys', keys),
      paste: async (_frame: string, _span: unknown, text: string) => next('paste', text),
      memo: () => memos.get('%1'), remember: (index: number, value: { answer: string; notes?: string } | undefined) => rememberAnswer(memos, '%1', index, value),
    },
  };
}
const card = (screen: string, memo?: CodexQuestionMemo) => codexQuestionScreen(parseCodexScreen(screen).dialog!, memo)!;

test('codex question keys: notes on a choice, written, then the answer; the next question; skip to the review and submit', async () => {
  const memos = new Map([['%1', rememberQuestions(undefined, parseCodexScreen(frame('dlg-ask3-q1')).dialog)!]]);
  // Notes on Blue: one arrow down (checked), Tab.
  let pane = scripted(frame('dlg-ask3-q1'), [{ keys: ['Down'], then: frame('dlg-ask3-q1-down') }, { keys: ['Tab'], then: frame('dlg-ask3-notes-open') }], memos);
  assert.deepEqual(await answerCodexQuestion(pane.driver, card(frame('dlg-ask3-q1'), memos.get('%1')), { kind: 'amend', number: 2 }, 300), { closed: false });
  assert.deepEqual(pane.sent, ['Down', 'Tab']);
  // Written into the notes: a paste, seen there.
  pane = scripted(frame('dlg-ask3-notes-open'), [{ text: 'first note', then: frame('dlg-ask3-notes-typed') }], memos);
  await answerCodexQuestion(pane.driver, card(frame('dlg-ask3-notes-open'), memos.get('%1')), { kind: 'text', text: 'first note' }, 300);
  // Written again: Ctrl+U empties them first.
  pane = scripted(frame('dlg-ask3-notes-typed'), [{ keys: ['C-u'], then: frame('dlg-ask3-notes-open') }, { text: 'first note', then: frame('dlg-ask3-notes-typed') }], memos);
  await answerCodexQuestion(pane.driver, card(frame('dlg-ask3-notes-typed'), memos.get('%1')), { kind: 'text', text: 'first note' }, 300);
  assert.deepEqual(pane.sent, ['C-u', 'paste:first note']);
  // "Use this option with notes": Enter; Lectern remembers the answer, and the next question is up.
  pane = scripted(frame('dlg-ask3-notes-typed'), [{ keys: ['Enter'], then: frame('dlg-ask3-q2') }], memos);
  assert.deepEqual(await answerCodexQuestion(pane.driver, card(frame('dlg-ask3-notes-typed'), memos.get('%1')), { kind: 'activate', number: 2 }, 300), { closed: false });
  assert.deepEqual(memos.get('%1')!.answers[0], { answer: 'Blue', notes: 'first note' });
  // The next question without answering this one: Ctrl+N.
  memos.set('%1', rememberQuestions(memos.get('%1'), parseCodexScreen(frame('dlg-ask3-q2-down')).dialog)!);
  pane = scripted(frame('dlg-ask3-q2-down'), [{ keys: ['C-n'], then: frame('dlg-ask3-q3') }], memos);
  await answerCodexQuestion(pane.driver, card(frame('dlg-ask3-q2-down'), memos.get('%1')), { kind: 'next' }, 300);
  // "Review answers" on the last, unanswered one: its preselected choice cleared, Enter: the confirmation.
  memos.set('%1', rememberQuestions(memos.get('%1'), parseCodexScreen(frame('dlg-ask3-q3')).dialog)!);
  const last = card(frame('dlg-ask3-q3'), memos.get('%1'));
  const submit = last.options.find(option => option.kind === 'submit')!;
  pane = scripted(frame('dlg-ask3-q3'), [{ keys: ['BSpace'], then: frame('dlg-ask3-q3-cleared') }, { keys: ['Enter'], then: frame('dlg-ask3-unanswered') }], memos);
  assert.deepEqual(await answerCodexQuestion(pane.driver, last, { kind: 'activate', number: submit.number }, 300), { closed: false });
  // Proceed (focused already): Enter, and the box is back.
  const review = card(frame('dlg-ask3-unanswered'), memos.get('%1'));
  pane = scripted(frame('dlg-ask3-unanswered'), [{ keys: ['Enter'], then: BOX }], memos);
  assert.deepEqual(await answerCodexQuestion(pane.driver, review, { kind: 'activate', number: 1 }, 300), { closed: true });
  // Go back from the review: Esc.
  pane = scripted(frame('dlg-ask3-unanswered'), [{ keys: ['Escape'], then: frame('dlg-ask3-q3-cleared') }], memos);
  assert.deepEqual(await answerCodexQuestion(pane.driver, review, { kind: 'previous' }, 300), { closed: false });
});

test('codex question keys: a choice answered with arrows and Enter; cancel in the notes and on the question; refusals', async () => {
  const memos = new Map([['%1', rememberQuestions(undefined, parseCodexScreen(frame('dlg-ask3-q1')).dialog)!]]);
  let pane = scripted(frame('dlg-ask3-q1'), [{ keys: ['Down'], then: frame('dlg-ask3-q1-down') }, { keys: ['Enter'], then: frame('dlg-ask3-q2') }], memos);
  await answerCodexQuestion(pane.driver, card(frame('dlg-ask3-q1'), memos.get('%1')), { kind: 'activate', number: 2 }, 300);
  assert.deepEqual(memos.get('%1')!.answers[0], { answer: 'Blue' });
  // Esc in the notes clears them (the choices again); on the question it interrupts the turn (the box is back).
  pane = scripted(frame('dlg-ask3-notes-typed'), [{ keys: ['Escape'], then: frame('dlg-ask3-q1-down') }], memos);
  assert.deepEqual(await answerCodexQuestion(pane.driver, card(frame('dlg-ask3-notes-typed'), memos.get('%1')), { kind: 'cancel' }, 300), { closed: false });
  pane = scripted(frame('dlg-ask3-q1'), [{ keys: ['Escape'], then: BOX }], memos);
  assert.deepEqual(await answerCodexQuestion(pane.driver, card(frame('dlg-ask3-q1'), memos.get('%1')), { kind: 'cancel' }, 300), { closed: true });
  // A refused key (the rows changed under it, nothing sent): read again, the same focus takes it.
  pane = scripted(frame('dlg-ask3-q1'), [{ keys: ['Down'], refuse: true, then: '' }, { keys: ['Down'], then: frame('dlg-ask3-q1-down') }, { keys: ['Enter'], then: frame('dlg-ask3-q2') }], memos);
  await answerCodexQuestion(pane.driver, card(frame('dlg-ask3-q1'), memos.get('%1')), { kind: 'activate', number: 2 }, 300);
  assert.deepEqual(pane.sent, ['Down', 'Enter']);
  // Enter that changes nothing: unconfirmed, not pressed again.
  pane = scripted(frame('dlg-ask3-q1'), [{ keys: ['Enter'], then: frame('dlg-ask3-q1') }], memos);
  await assert.rejects(answerCodexQuestion(pane.driver, card(frame('dlg-ask3-q1'), memos.get('%1')), { kind: 'activate', number: 1 }, 300), QuestionInputUnconfirmed);
  assert.equal(pane.steps.length, 0);
  // Notes shown but the choices have the focus (back on a question with notes): Tab takes the keys into them.
  const back = frame('dlg-ask3-q1-back'), into = back.replace(' | ←/→ to navigate questions', '');
  pane = scripted(back, [{ keys: ['Tab'], then: into }], memos);
  assert.deepEqual(await answerCodexQuestion(pane.driver, card(back, memos.get('%1')), { kind: 'amend', number: 2 }, 300), { closed: false });
  assert.deepEqual(card(into, memos.get('%1')).input, { kind: 'notes', number: 2, value: 'my note', focused: true });
  // A card from another frame: nothing sent.
  pane = scripted(frame('dlg-ask3-q2'), [], memos);
  await assert.rejects(answerCodexQuestion(pane.driver, card(frame('dlg-ask3-q1'), memos.get('%1')), { kind: 'activate', number: 1 }, 300), /dialog changed|对话框已经变了/u);
});

test('codex dialog keys: "No, and tell Codex what to do differently" with guidance; the guidance waits for the box', async () => {
  const start = frame('dlg-exec-late'), screen = codexPermissionScreen(parseCodexScreen(start).dialog!);
  const pane = scripted(start, [{ keys: ['Down'], then: focus(start, 2) }, { keys: ['Down'], then: focus(start, 3) }, { keys: ['Enter'], then: BOX }]);
  const answer = await answerCodexDialog(pane.driver, screen, { kind: 'write', number: 3, text: 'Do it in the workspace' }, 300);
  assert.deepEqual(answer, { closed: true, kind: 'exec', choice: 'No, and tell Codex what to do differently (esc)', guidance: 'Do it in the workspace' });
  await assert.rejects(answerCodexDialog(scripted(start, []).driver, screen, { kind: 'write', number: 1, text: 'x' }, 300));
  await assert.rejects(answerCodexDialog(scripted(start, []).driver, screen, { kind: 'write', number: 3, text: ' ' }, 300));
  // Sent once the box is back and idle.
  const frames = [start, BOX];
  let sent = 0;
  await sendGuidance(async () => { sent++; }, async () => frames.length > 1 ? frames.shift()! : frames[0], 'Do it in the workspace', 2000);
  assert.equal(sent, 1);
  await assert.rejects(sendGuidance(async () => { throw new Error('box busy'); }, async () => BOX, 'Do it in the workspace', 500), /box busy.*Do it in the workspace/su);
});

test('codex dialog keys: folder trust declined, by its second choice or Esc, closes into the Agent Command Center', async () => {
  const start = frame('trust'), screen = codexPermissionScreen(parseCodexScreen(start).dialog!), center = frame('agents-center');
  assert.equal(parseCodexScreen(center).view, 'agents-center');
  let pane = scripted(start, [{ keys: ['Down'], then: focus(start, 2) }, { keys: ['Enter'], then: center }]);
  assert.deepEqual(await answerCodexDialog(pane.driver, screen, { kind: 'choose', number: 2 }, 300), { closed: true, kind: 'trust', choice: 'Back to Agent Command Center' });
  pane = scripted(start, [{ keys: ['Escape'], then: center }]);
  assert.deepEqual(await answerCodexDialog(pane.driver, screen, { kind: 'cancel' }, 300), { closed: true, kind: 'trust' });
  pane = scripted(start, [{ keys: ['Enter'], then: BOX }]);
  assert.deepEqual(await answerCodexDialog(pane.driver, screen, { kind: 'choose', number: 1 }, 300), { closed: true, kind: 'trust', choice: 'Trust and continue' });
});

test('codex plan mode: Shift+Tab in the idle box, confirmed by the hint row; refused while busy; nothing when already so', async () => {
  const keys: string[][] = [];
  let screen = BOX;
  const driver = { capture: async () => screen, key: async (_frame: string, _span: unknown, sent: string[]) => { keys.push(sent); screen = frame('dlg-plan-mode-on'); return screen; } };
  await setCodexPlanMode(driver, true, 300);
  assert.deepEqual(keys, [['BTab']]);
  await setCodexPlanMode(driver, true, 300);
  assert.equal(keys.length, 1);
  screen = frame('busy-working');
  await assert.rejects(setCodexPlanMode(driver, false, 300, 300), /Plan mode|计划模式/u);
  // The turn Lectern read as ended still on screen for a few reads (a loaded machine): waited for, then switched.
  let reads = 0;
  const lagging = { capture: async () => ++reads < 4 ? frame('busy-working') : BOX,
    key: async (_frame: string, _span: unknown, sent: string[]) => { keys.push(sent); return frame('dlg-plan-mode-on'); } };
  await setCodexPlanMode(lagging, true, 300, 3000);
  assert.deepEqual(keys.at(-1), ['BTab']);
});

test('codex notices: the update offer is skipped with Esc once, bound to its rows; another dialog is left alone', async () => {
  const offer = ['', '  Update available · 0.177.3 → 0.178.0', '  Release notes: https://github.com/openai/codex/releases/latest', '',
    '› 1. Update now (runs `npm install -g @openai/codex`)', '  2. Skip', '  3. Skip until next version', '', '  enter continue · esc skip', ''].join('\n');
  const notices = new CodexNotices();
  let pane = scripted(offer, [{ keys: ['Escape'], then: BOX }]);
  assert.equal(await notices.skip('%1', pane.driver), true);
  // Still there right after: not pressed again so soon.
  pane = scripted(offer, [{ keys: ['Escape'], then: offer }]);
  assert.equal(await notices.skip('%2', pane.driver), false);
  assert.equal(await notices.skip('%2', scripted(offer, []).driver), false);
  assert.equal(await notices.skip('%3', scripted(frame('dlg-exec-late'), []).driver), false);
});
