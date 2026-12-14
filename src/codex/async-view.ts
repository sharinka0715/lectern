import type { ScreenRows } from './screen';
import type { StyledRow } from '../core/screen-styles';
export { asyncWords } from '../shared/codex-async';
/**
 * Codex CLI's async question view (request_user_input_async; tui/src/bottom_pane/async_questions/, 0.177.4 sandbox
 * captures in tests/fixtures/codex/async/). While a turn runs, the questions it asked wait above the box, collapsed:
 *   "  ? 3 questions" (" · 20s" while its 30 s countdown shows, which ends with nothing done), "    shift+← to answer".
 * Shift+← (or Alt+↑) expands them in place of the box, status line and hint row:
 *   "  1 of 3" (only with more than one), the question (accent colour), the suggested answers "  › 1. red" ("›" the
 *   focus) with Codex's own "Other" last (the field: a draft shows in its place, a long paste as "[Pasted Content N
 *   chars]"; "Other (write an answer)" when an answer is called Other), or for a question without them a field ("Type
 *   your answer" when empty), then the hints "enter submit   ^] skip   shift+→ main prompt   shift+← next question"
 *   (shift+→ is "prev question" past the first, shift+← missing on the last) or a flash in their place.
 * ↑/↓ move the focus (wrapping round), Enter sends the focused answer (or the field's) as a steer and the next question
 * takes its place, ^] drops the question (nothing recorded), shift+← / shift+→ go to the next / previous one and back to
 * the box from the first; Esc interrupts the turn. The last question answered or skipped, the box is back.
 */
export interface CodexAsyncSummary { count: number; countdown?: number;
  /** The key its hint names ("shift+←": Codex's chat.edit_queued_message); none without the hint row. */
  key?: string; span: { top: number; bottom: number } }
export interface CodexAsyncOption { number: number; label: string; focused: boolean; dim: boolean }
export interface CodexAsyncView {
  /** "k of N": this question's place among those Codex holds; absent when it holds one. */
  progress?: { index: number; total: number };
  /** The question as shown (Markdown rendered, wrapped rows joined with newlines). */
  title: string;
  /** Numbered rows, Codex's "Other" last when there are suggested answers. */
  options: CodexAsyncOption[];
  /** A question without suggested answers: its field (`placeholder`: empty, its grey text shown). */
  field?: { text: string; placeholder: boolean };
  /** The hints ("enter submit", "^] skip", "shift+→ main prompt", …) or a flash in their place. */
  hints: string[];
  flash?: string;
  /** From the question's first row (its progress row) to the hints. */
  span: { top: number; bottom: number };
}

export const ASYNC_SUMMARY = /^ {2}\? (\d+) questions?(?: · (\d+)s)?$/u;
export const ASYNC_SUMMARY_HINT = /^ {4}(\S+) to answer$/u;
const PROGRESS = /^ {2}(\d+) of (\d+)$/u;
const OPTION = /^ {2}([› ]) (\d+)\. (.*)$/u;
const TIP = /^(?:\S+) (?:submit|skip|main prompt|prev question|next question|queued messages)$|^option \d+\/\d+$/u;
const FLASHES = /^(?:Scroll to read the entire option|Answer too long; shorten it before sending)$/u;
/** Codex's placeholder in an empty answer field. */
export const ASYNC_FIELD_PLACEHOLDER = 'Type your answer';
/** Codex's "Other" row while its field is empty. */
export const ASYNC_OTHER_LABELS = ['Other', 'Other (write an answer)'];

/** The collapsed questions ending at row `bottom` (its hint row, or the count row when Codex shows no hint). */
export function readAsyncSummary(lines: string[], bottom: number): CodexAsyncSummary | undefined {
  const hint = ASYNC_SUMMARY_HINT.exec(lines[bottom] ?? '');
  const count = ASYNC_SUMMARY.exec(lines[hint ? bottom - 1 : bottom] ?? '');
  if (!count) return undefined;
  return { count: Number(count[1]), ...(count[2] && { countdown: Number(count[2]) }), ...(hint && { key: hint[1] }), span: { top: hint ? bottom - 1 : bottom, bottom } };
}

const tipsOf = (line: string) => /^ {2}\S/u.test(line) ? line.trim().split(/ {3,}/u) : [];
/** The first visible character of the row is in a colour of its own, not dim: the question's accent. */
const accented = (row: StyledRow | undefined) => {
  const at = row?.text.search(/\S/u) ?? -1, cell = at >= 0 ? row!.cells[at] : undefined;
  return !!cell?.fg && !cell.dim;
};
const dimAt = (row: StyledRow | undefined, column: number) => !!row?.cells[column]?.dim;

/** The expanded view at the bottom of the screen (in place of the box); undefined when it is not there. */
export function readAsyncView(screen: ScreenRows): CodexAsyncView | undefined {
  const { lines, rows, styled } = screen;
  let bottom = lines.length - 1;
  while (bottom >= 0 && !lines[bottom]) bottom--;
  if (bottom < 0) return undefined;
  // The hints (wrapping onto more rows in a narrow pane), or a flash in their place.
  let top = bottom, hints: string[] = [], flash: string | undefined;
  if (FLASHES.test(lines[bottom].trim())) flash = lines[bottom].trim();
  else {
    while (top >= 0 && tipsOf(lines[top]).length && tipsOf(lines[top]).every(tip => TIP.test(tip))) { hints = [...tipsOf(lines[top]), ...hints]; top--; }
    top++;
    if (top > bottom || !hints.some(tip => / (?:submit|skip)$/u.test(tip))) return undefined;
  }
  let row = top - 1;
  while (row >= 0 && !lines[row]) row--;
  // The suggested answers, bottom up (a long one wraps onto rows indented past its number), or the field.
  const options: CodexAsyncOption[] = [], start = row;
  let wrapped: string[] = [];
  while (row >= 0 && lines[row]) {
    const option = OPTION.exec(lines[row]);
    if (option) {
      options.unshift({ number: Number(option[2]), label: [option[3], ...wrapped].join('\n'), focused: option[1] === '›', dim: dimAt(rows[row], 7) });
      wrapped = []; row--; continue;
    }
    if (!/^ {5,}\S/u.test(lines[row])) break;
    wrapped.unshift(lines[row].trim()); row--;
  }
  if (options.length && (wrapped.length || options.some((option, index) => option.number !== index + 1))) return undefined;
  let field: CodexAsyncView['field'];
  if (!options.length) {
    row = start;
    const end = row;
    while (row >= 0 && lines[row] && !(styled && accented(rows[row]))) row--;
    if (end === row || !/^ {2}\S/u.test(lines[row + 1])) return undefined;
    const text = lines.slice(row + 1, end + 1).map(line => line.slice(2)).join('\n');
    field = { text, placeholder: styled ? dimAt(rows[row + 1], 2) : text === ASYNC_FIELD_PLACEHOLDER };
    if (field.placeholder) field.text = '';
  }
  // The question: rows up to its progress row, the pending header ("• Queued follow-up inputs"), a queued row, or two
  // blank rows (a paragraph break inside it is one); with styles, only rows in its accent colour.
  while (row >= 0 && !lines[row]) row--;
  const end = row;
  while (row >= 0) {
    const line = lines[row];
    if (!line) { if (!lines[row - 1]) break; row--; continue; }
    if (PROGRESS.test(line) || !/^ {2}\S/u.test(line) || /^ {2}↳ /u.test(line) || styled && !accented(rows[row])) break;
    row--;
  }
  let first = row + 1;
  while (first <= end && !lines[first]) first++;
  if (first > end) return undefined;
  const title = lines.slice(first, end + 1).map(line => line.slice(2)).join('\n');
  let above = first - 1;
  while (above >= 0 && !lines[above]) above--;
  const progress = PROGRESS.exec(lines[above] ?? '');
  return { ...(progress && { progress: { index: Number(progress[1]), total: Number(progress[2]) } }), title, options, ...(field && { field }), hints,
    ...(flash && { flash }), span: { top: progress ? above : first, bottom } };
}
/** Answers to async questions waiting on screen to go in (Codex shows each as "> question", a blank row, the answer,
 * cut to three rows), from the steers waiting for a tool call or for the turn's end. */
export function asyncWaiting(pending: { steer: { text: string }[]; endOfTurn: { text: string }[] } | undefined): { question: string; answer: string }[] {
  return [...pending?.steer ?? [], ...pending?.endOfTurn ?? []].flatMap(item => {
    const reply = /^> ([^\n]*(?:\n(?!\n)[^\n]*)*)\n\n([\s\S]+)$/u.exec(item.text);
    return reply ? [{ question: reply[1].replace(/\n/gu, ' '), answer: reply[2].replace(/\n?…$/u, '') }] : [];
  });
}
