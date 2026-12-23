import { classifySessionScreen, stripTerminalEscapes, terminalCells } from './screen';
import { styledRows, type CellStyle, type StyledRow } from './screen-styles';
import type { BtwLine, BtwRun } from '../shared/btw';
import { sgrTone } from '../shared/ansi-runs';
import { onlyHints } from './key-hints';

/**
 * Claude Code's /btw panel, which takes the place of the input box (2.1.300–2.1.332):
 *
 *   ▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔ (a notice may sit in it, then a blank row, up to 2.1.326)
 *     (+7 earlier /btw)
 *     /btw an earlier question
 *     /btw the question shown …            ← bold "/btw" (the others dimmed)
 *
 *       The answer, or "✻ Answering…"      ← scroll arrows ↑ ↓ at the right edge (2.1.326+)
 *
 *     ↑/↓ to scroll · ⇧←/→ to browse · c to copy · f to fork · x to clear history · Esc to close
 *     (2.1.341: ↑/↓ to scroll · tab to browse · c to copy · f to fork · x to clear history · esc to close)
 *
 * Questions are indented 4 (up to 2.1.321), 3 (2.1.326) or 2 (2.1.330+) cells, the answer two
 * more. The answer is complete when shown (it never streams) and is rendered Markdown.
 */
export type BtwHint = 'scroll' | 'browse' | 'copy' | 'fork' | 'clear' | 'close';
export interface BtwPanel {
  /** Rows of the top border and of the key hints in the viewport. */
  top: number;
  footer: number;
  /** Pane columns (the border's width); the questions' indent (2–4 cells, see above). */
  width: number;
  indent: number;
  /** The questions listed, oldest first, as shown (a long one cut with "…"); `earlier` more above. */
  questions: string[];
  earlier: number;
  /** The question whose answer is shown (the last one unless browsed, or without styles). */
  selected: number;
  answering: boolean;
  /** The answer rows shown, without the answer's indent and the scroll arrows. */
  rows: StyledRow[];
  up: boolean;
  down: boolean;
  hints: BtwHint[];
}

// The keys' names in any case (2.1.341: "tab to browse · c to copy · f to fork · esc to close", key-hints.ts; ⇧←/→
// still browse there); "c to copy" turns into "Copied to clipboard" for a moment once pressed.
const hintNames: [string, BtwHint][] = [['↑/↓ to scroll', 'scroll'], ['⇧←/→ to browse', 'browse'], ['Tab to browse', 'browse'],
  ['c to copy', 'copy'], ['f to fork', 'fork'], ['x to clear history', 'clear'], ['Esc to close', 'close']];
const hintOf = (part: string) => part === 'Copied to clipboard' ? 'copy' : hintNames.find(([hint]) => onlyHints(part, hint))?.[1];
const questionRow = /^( {2,4})(?:\/btw (.+)|\(\+(\d+) earlier \/btw\))$/u;
const answeringRow = /^\S\s+Answering…$/u;
const plainOf = (view: string) => stripTerminalEscapes(view).replace(/ /gu, ' ').split('\n').map(line => line.trimEnd());

/** The code points `from`–`to` of a styled row. */
function sliceRow(row: StyledRow, from: number, to?: number): StyledRow {
  const chars = Array.from(row.text);
  return { text: chars.slice(from, to).join('').replace(/\u00a0/gu, ' '), cells: row.cells.slice(from, to) };
}

export function readBtw(view: string): BtwPanel | undefined {
  const lines = plainOf(view);
  let footerLast = lines.length - 1;
  while (footerLast > 0 && !lines[footerLast]) footerLast--;
  // On narrow panes (e.g. 80 cols with all 6 hints), the hint footer wraps onto 2–3 rows at the same indent.
  let footer = footerLast, hintIndent = '', hints: BtwHint[] | undefined;
  for (let span = Math.min(3, footerLast + 1); span >= 1; span--) {
    const first = footerLast - span + 1;
    const matched = lines.slice(first, footerLast + 1).map(row => /^( {2,4})(\S.*)$/u.exec(row));
    if (matched.some(m => !m) || matched.some(m => m![1] !== matched[0]![1])) continue;
    const parts = matched.map(m => m![2]).join(' ').replace(/\s*·\s*/gu, ' · ').trim().split(' · ');
    const parsed = parts.map(hintOf);
    if (parsed.at(-1) === 'close' && parsed.every(Boolean)) { footer = first; hintIndent = matched[0]![1]; hints = parsed as BtwHint[]; break; }
  }
  if (!hints) return;
  let top = footer - 1;
  while (top >= 0 && !/^▔{8,}/u.test(lines[top]) && footer - top < 400) top--;
  if (top < 0 || !/^▔{8,}/u.test(lines[top])) return;
  let at = top + 1;
  while (at < footer && !lines[at]) at++;
  const questions: string[] = [], questionAt: number[] = [];
  let earlier = 0, indent: string | undefined;
  for (; at < footer; at++) {
    const match = questionRow.exec(lines[at]);
    if (!match || indent !== undefined && match[1] !== indent) break;
    indent = match[1];
    if (match[3] !== undefined) { if (questions.length) return; earlier = Number(match[3]); continue; }
    questions.push(match[2]);
    questionAt.push(at);
  }
  if (indent === undefined || !questions.length || indent !== hintIndent) return;
  const answerIndent = indent.length + 2, width = terminalCells(lines[top]);
  // Tight panes omit the blank line between the question list and the answer body.
  const bodyStart = lines[at] === '' ? at + 1 : lines[at] && /^ */u.exec(lines[at])![0].length >= answerIndent ? at : -1;
  if (bodyStart < 0) return;
  const end = lines[footer - 1] === '' ? footer - 1 : footer;
  const styled = styledRows(view);
  let up = false, down = false;
  const rows: StyledRow[] = [];
  for (let row = bodyStart; row < end; row++) {
    let text = lines[row];
    // A scroll arrow at the right edge, on the first or last row shown.
    const arrow = /^(.*?)\s*([↑↓])$/u.exec(text);
    if (arrow && terminalCells(text) >= width - 3 && (row === bodyStart || row === end - 1)) {
      if (arrow[2] === '↑') up = true; else down = true;
      text = arrow[1];
    }
    const lead = /^ */u.exec(text)![0].length;
    if (text && lead < answerIndent) return;
    rows.push(sliceRow(styled[row] ?? { text, cells: [] }, Math.min(lead, answerIndent), Array.from(text).length));
  }
  // Without styles the newest question is taken as shown; with them, the one not dimmed.
  const plain = (row: number) => !(styled[row]?.cells[indent!.length]?.dim);
  const undimmed = questionAt.flatMap((row, i) => plain(row) ? [i] : []);
  const selected = undimmed.length === 1 ? undimmed[0] : questions.length - 1;
  const shown = rows.filter(row => row.text.trim());
  return { top, footer, width, indent: indent.length, questions, earlier, selected, answering: shown.length === 1 && answeringRow.test(shown[0].text.trim()) && !up && !down,
    rows, up, down, hints: hints as BtwHint[] };
}

/** Whether the panel lists `asked` as the question it shows (cut with "…" when long). */
export function showsQuestion(panel: BtwPanel, asked: string): boolean {
  const shown = panel.questions[panel.selected]?.replace(/\s+/gu, ' ').trim() ?? '';
  const want = asked.replace(/\s+/gu, ' ').trim();
  return shown === want || shown.endsWith('…') && shown.length > 1 && want.startsWith(shown.slice(0, -1).trimEnd());
}

/** The rows a key in the panel is bound to (from its top border down; only the hints while it answers). */
export function btwGuardLines(view: string, footerOnly = false): number | undefined {
  const panel = readBtw(view);
  if (!panel) return;
  return plainOf(view).length - (footerOnly ? panel.footer : panel.top) - 1;
}

/** Claude Code's reply runs on above the panel (its spinner shows there). */
export function btwMainWorking(view: string, panel = readBtw(view)): boolean {
  return !!panel && classifySessionScreen(plainOf(view).slice(0, panel.top).join('\n')).status === 'working';
}

/**
 * How far the answer scrolled between two reads of the panel (`max` rows at most): the largest
 * shift that lines the rows up, 0 when nothing moved, -1 when they do not line up at all.
 */
export function btwScrollShift(before: string[], after: string[], max: number, preferSmallest = false): number {
  if (before.length === after.length && before.every((row, i) => row === after[i])) return 0;
  const hi = Math.min(max, before.length - 1);
  const matches = (shift: number) => {
    const overlap = before.length - shift;
    if (overlap > after.length) return false;
    for (let i = 0; i < overlap; i++) if (after[i] !== before[i + shift]) return false;
    return true;
  };
  if (preferSmallest) {
    for (let shift = 1; shift <= hi; shift++) if (matches(shift)) return shift;
    return -1;
  }
  for (let shift = hi; shift > 0; shift--) if (matches(shift)) return shift;
  return -1;
}

function runOf(text: string, cell: CellStyle | undefined): BtwRun {
  const run: BtwRun = { text };
  if (cell?.bold) run.bold = true;
  if (cell?.italic) run.italic = true;
  if (cell?.underline) run.underline = true;
  if (cell?.dim) run.dim = true;
  if (cell?.fg === '97' || cell?.fg === '38;5;15' || cell?.fg === '38;5;231' || cell?.fg === '38;2;255;255;255') run.code = true;
  else if (cell?.fg) { const tone = sgrTone(cell.fg); if (tone) run.tone = tone; }
  return run;
}
const sameLook = (a: BtwRun, b: BtwRun) => a.bold === b.bold && a.italic === b.italic && a.underline === b.underline && a.dim === b.dim && a.code === b.code && a.tone === b.tone;
function runsOf(row: StyledRow): BtwRun[] {
  const runs: BtwRun[] = [];
  Array.from(row.text).forEach((char, i) => {
    const run = runOf(char, row.cells[i]), last = runs.at(-1);
    if (last && sameLook(last, run)) last.text += char; else runs.push(run);
  });
  return runs;
}
const wide = (char: string | undefined) => !!char && terminalCells(char) === 2;
const listMarker = /^(?:[-*•+]|\d{1,3}[.)]) /u;
const boxDrawing = /[│┌┐└┘├┤┬┴┼─╭╮╯╰]/u;

/**
 * The answer rows as lines: Claude Code wraps at the panel's width (`width` pane columns; the text
 * gets 9 fewer), indenting what continues a list item. A row that the next one's first word (or
 * wide character) would not have fit after continues on it; tables and new list items never do.
 */
export function btwLines(rows: StyledRow[], width: number): BtwLine[] {
  const limit = width - 9, lines: BtwLine[] = [];
  let open: { line: BtwLine; cells: number; last?: string; continues: number; table: boolean } | undefined;
  for (const row of rows) {
    const chars = Array.from(row.text.trimEnd());
    const lead = chars.findIndex(char => char !== ' ');
    if (lead < 0) { lines.push({ indent: 0, runs: [] }); open = undefined; continue; }
    const content = sliceRow(row, lead, chars.length), text = content.text, first = Array.from(text)[0];
    const word = wide(first) ? first : text.split(' ')[0];
    const table = boxDrawing.test(text);
    if (open && !open.table && !table && lead === open.continues && !listMarker.test(text)
      && open.cells + (wide(first) && wide(open.last) ? 0 : 1) + terminalCells(word) > limit) {
      const runs = open.line.runs;
      if (!(wide(first) && wide(open.last))) runs.push({ text: ' ' });
      runs.push(...runsOf(content));
      open.cells = lead + terminalCells(text);
      open.last = Array.from(text).at(-1);
      continue;
    }
    const marker = listMarker.exec(text)?.[0].length;
    const line: BtwLine = { indent: lead, ...(marker && { hang: marker }), runs: runsOf(content) };
    lines.push(line);
    open = { line, cells: lead + terminalCells(text), last: Array.from(text).at(-1), continues: lead + (marker ?? 0), table };
  }
  for (const line of lines) {
    const merged: BtwRun[] = [];
    for (const run of line.runs) { const last = merged.at(-1); if (last && sameLook(last, run)) last.text += run.text; else merged.push({ ...run }); }
    line.runs = merged;
  }
  while (lines.length && !lines.at(-1)!.runs.length) lines.pop();
  return lines;
}
