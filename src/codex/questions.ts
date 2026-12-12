import type { NativeQuestionOption, NativeQuestionScreen } from '../shared/native-question';
import type { CodexDialog } from './dialogs';

/**
 * Codex CLI's questions as Lectern's question card shows them (QuestionCard.tsx, the same card as Claude Code's): a
 * request_user_input dialog (Plan mode; Default mode with `default_mode_request_user_input`), its "Submit with
 * unanswered questions?" confirmation, and an MCP server's form ("Field N/M"). The card is a projection of the live
 * dialog; each click is keys in Codex (question-keys.ts), checked on the screen. Codex 0.177.3, sandbox runs
 * (research in /root/work/scratch/codex/impl/dialogs-probe, bottom_pane/request_user_input/mod.rs):
 * - One page per question ("Question 2/3 (2 unanswered)"); single choice only (no multi-select in Codex), the focused
 *   row is also the selection ("› 2. Blue"), a question starts focused on its first choice but unanswered. Every
 *   question with choices gets "None of the above"; request_user_input refuses questions without choices.
 * - Enter answers with the focused choice and goes to the next question; on the last it submits, or asks "Submit with
 *   unanswered questions?" (Proceed / Go back) while some are unanswered. Ctrl+N / Ctrl+P move between questions
 *   without answering (wrapping round); Backspace clears the choice; Tab opens notes on the focused choice (Enter on
 *   "None of the above" too); in notes, Ctrl+U clears them, a paste lands there, Esc clears them and goes back to the
 *   choices. Esc on a question interrupts the turn; on the confirmation it goes back to the first unanswered question.
 * - The answers go back as {"answers":{<id>:{"answers":["Blue","user_note: …"]}}}: transcript.ts makes them the
 *   answered question card.
 * Which questions are answered shows only as the count in the title, so Lectern remembers what its own keys answered
 * (CodexQuestionMemo, per pane in CodexBackend).
 */

/** What Lectern knows of the question set on screen: each question's text as seen, and the answers its own keys gave. */
export interface CodexQuestionMemo {
  total: number;
  texts: (string | undefined)[];
  answers: ({ answer: string; notes?: string } | undefined)[];
}

/** Codex's own choice for "none of these": its notes are the answer (the card's custom answer). */
export const OTHER_LABEL = 'None of the above';
const FIELD = /^Field (\d+)\/(\d+)\b/u;

/** The page a question dialog is on: request_user_input's question or confirmation, or an MCP form's field. */
export function codexQuestionPage(dialog: CodexDialog): { index: number; total: number; form: boolean } | undefined {
  if (dialog.kind === 'question' && dialog.question) return { index: dialog.question.index - 1, total: dialog.question.total, form: false };
  const field = dialog.kind === 'mcp' ? FIELD.exec(dialog.title) : null;
  if (field) return { index: Number(field[1]) - 1, total: Number(field[2]), form: true };
  return undefined;
}

/** The memo after reading `dialog`: a new set (another count, or another text where one was seen) starts afresh. */
export function rememberQuestions(memo: CodexQuestionMemo | undefined, dialog: CodexDialog | undefined): CodexQuestionMemo | undefined {
  if (!dialog) return undefined;
  if (dialog.kind === 'unanswered') return memo;
  const page = codexQuestionPage(dialog);
  if (!page || page.form) return undefined;
  const text = dialog.question!.text;
  const known = memo?.total === page.total && (memo.texts[page.index] === undefined || memo.texts[page.index] === text) ? memo : undefined;
  const next: CodexQuestionMemo = known ? { ...known, texts: [...known.texts], answers: [...known.answers] }
    : { total: page.total, texts: Array(page.total).fill(undefined), answers: Array(page.total).fill(undefined) };
  next.texts[page.index] = text;
  // All answered, or none: the count says so whatever Lectern did.
  const unanswered = dialog.question!.unanswered ?? 0;
  if (unanswered === page.total) next.answers = Array(page.total).fill(undefined);
  return next;
}

/** Whether question `index` is answered: the title's count when it settles it, else what Lectern's keys did. */
function answered(memo: CodexQuestionMemo | undefined, index: number, total: number, unanswered: number | undefined): boolean {
  if (!unanswered) return true;
  if (unanswered >= total) return false;
  return !!memo?.answers[index];
}

const tabsOf = (total: number, memo: CodexQuestionMemo | undefined, unanswered: number | undefined) =>
  Array.from({ length: total }, (_, index) => ({ label: String(index + 1), answered: answered(memo, index, total, unanswered) }));

/** The card for a question dialog on screen; undefined for any other dialog. */
export function codexQuestionScreen(dialog: CodexDialog, memo?: CodexQuestionMemo): NativeQuestionScreen | undefined {
  if (dialog.kind === 'unanswered') {
    // Proceed submits; Go back is the card's "previous page" (Esc, as the hints offer).
    const total = memo?.total ?? 0;
    const review = memo ? memo.answers.flatMap((value, index) => value && memo.texts[index]
      ? [{ question: memo.texts[index]!, answer: value.notes ? `${value.answer} · ${value.notes}` : value.answer }] : []) : [];
    const proceed = dialog.options.find(option => /^Proceed\b/u.test(option.label));
    if (!proceed) return undefined;
    return { kind: 'review', tabs: total > 1 ? tabsOf(total, memo, Number(/^(\d+) unanswered/u.exec(dialog.content[0] ?? '')?.[1] ?? total)) : [],
      activeTab: total > 1 ? total : undefined, options: [{ number: proceed.number ?? 1, label: proceed.label, kind: 'submit', focused: proceed.focused }],
      review, footer: dialog.footer, cancelEndsTurn: true };
  }
  const page = codexQuestionPage(dialog);
  if (!page) return undefined;
  const unanswered = page.form ? undefined : dialog.question!.unanswered;
  const current = !page.form && answered(memo, page.index, page.total, unanswered);
  const many = page.total > 1;
  const options: NativeQuestionOption[] = dialog.options.map((option, index) => ({ number: option.number ?? index + 1, label: option.label,
    kind: !page.form && option.label === OTHER_LABEL ? 'other' as const : 'choice' as const, focused: option.focused,
    ...(many && !page.form && { checked: option.focused && current }), ...(option.description && { description: option.description }) }));
  let input: NativeQuestionScreen['input'];
  if (page.form && !options.length && dialog.input) {
    // A form's text field: the card's custom answer, always the one being edited.
    options.push({ number: 1, label: dialog.input.placeholder ? 'Type your answer' : dialog.input.text, kind: 'other', focused: true });
    input = { kind: 'other', number: 1, value: dialog.input.text, focused: true };
  } else if (dialog.input) {
    // Notes show under the focused choice. With several questions Codex offers ←/→ only while the choices have the focus.
    const focused = options.find(option => option.focused);
    const notesFocused = !many || !dialog.hints.some(hint => hint.key === '←/→');
    if (focused) input = { kind: focused.kind === 'other' ? 'other' : 'notes', number: focused.number, value: dialog.input.text, focused: notesFocused };
  }
  // Several questions with some unanswered: "Review answers" goes to the last one and asks to submit as it is.
  if (many && !page.form && (unanswered ?? 0) > 0) options.push({ number: options.length + 1, label: 'Submit', kind: 'submit', focused: false });
  const text = page.form ? dialog.content.filter(line => !/^Server: /u.test(line)).join('\n') : dialog.question!.text;
  return { kind: 'question', tabs: many ? page.form ? Array.from({ length: page.total }, (_, index) => ({ label: String(index + 1), answered: false })) : tabsOf(page.total, memo, unanswered) : [],
    ...(many && { activeTab: page.index }), question: text, multiSelect: false, options, ...(input && { input }),
    ...(dialog.options.length > 0 && !page.form && { canAmend: true, notesOnly: true }), footer: dialog.footer, cancelEndsTurn: !page.form };
}

/** The same card's dialog: kind, page, text, choices (labels, focus, checks) and the field as the card showed them. */
export function sameQuestionScreen(screen: NativeQuestionScreen | undefined, card: NativeQuestionScreen): boolean {
  return !!screen && JSON.stringify(screen) === JSON.stringify(card);
}

/** What Lectern's keys answered on question `index` of the pane's set (undefined: its choice cleared). */
export function rememberAnswer(memos: Map<string, CodexQuestionMemo>, pane: string, index: number, value: { answer: string; notes?: string } | undefined) {
  const memo = memos.get(pane);
  if (!memo || index < 0 || index >= memo.total) return;
  const answers = [...memo.answers];
  answers[index] = value;
  memos.set(pane, { ...memo, answers });
}
