import { classifySessionScreen, stripTerminalEscapes, terminalCells } from './screen';
import { styledRows, type CellStyle, type StyledRow } from './screen-styles';
import type { BtwLine, BtwRun } from '../shared/btw';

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

const hintNames: [RegExp, BtwHint][] = [[/^↑\/↓ to scroll$/u, 'scroll'], [/^⇧←\/→ to browse$/u, 'browse'], [/^(?:c to copy|Copied to clipboard)$/u, 'copy'],
  [/^f to fork$/u, 'fork'], [/^x to clear history$/u, 'clear'], [/^Esc to close$/u, 'close']];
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
  let footer = lines.length - 1;
  while (footer > 0 && !lines[footer]) footer--;
  const hintRow = /^( {2,4})(\S.*)$/u.exec(lines[footer] ?? '');
  if (!hintRow) return;
  const parts = hintRow[2].split(' · ');
  const hints = parts.map(part => hintNames.find(([pattern]) => pattern.test(part))?.[1]);
  if (hints.at(-1) !== 'close' || hints.some(hint => !hint)) return;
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
  if (indent === undefined || !questions.length || lines[at] !== '' || indent !== hintRow[1]) return;
  const answerIndent = indent.length + 2, width = terminalCells(lines[top]);
  const end = lines[footer - 1] === '' ? footer - 1 : footer;
  const styled = styledRows(view);
  let up = false, down = false;
  const rows: StyledRow[] = [];
  for (let row = at + 1; row < end; row++) {
    let text = lines[row];
    // A scroll arrow at the right edge, on the first or last row shown.
    const arrow = /^(.*?)\s*([↑↓])$/u.exec(text);
    if (arrow && terminalCells(text) >= width - 3 && (row === at + 1 || row === end - 1)) {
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
export function btwScrollShift(before: string[], after: string[], max: number): number {
  if (before.length === after.length && before.every((row, i) => row === after[i])) return 0;
  for (let shift = Math.min(max, before.length - 1); shift > 0; shift--) {
    const overlap = before.length - shift;
    if (overlap > after.length) continue;
    let same = true;
    for (let i = 0; i < overlap && same; i++) same = after[i] === before[i + shift];
    if (same) return shift;
  }
  return -1;
}

const basicTones: Record<string, BtwRun['tone']> = { 1: 'red', 2: 'green', 3: 'yellow', 4: 'blue', 5: 'magenta', 6: 'cyan' };
/** A colour family for an SGR foreground (named, 256-colour or RGB); none for greys, black and white. */
function toneOf(fg: string): BtwRun['tone'] {
  const parts = fg.split(';').map(Number);
  let rgb: number[] | undefined;
  if (parts[0] === 38 && parts[1] === 5) {
    const n = parts[2];
    if (n < 16) return basicTones[n % 8];
    if (n >= 232) return;
    rgb = [Math.floor((n - 16) / 36), Math.floor((n - 16) / 6) % 6, (n - 16) % 6].map(v => v * 51);
  } else if (parts[0] === 38 && parts[1] === 2) rgb = parts.slice(2, 5);
  else return basicTones[parts[0] % 10];
  const [r, g, b] = rgb, max = Math.max(r, g, b), min = Math.min(r, g, b);
  if (max - min < 48) return;
  const hue = (max === r ? (g - b) / (max - min) : max === g ? 2 + (b - r) / (max - min) : 4 + (r - g) / (max - min)) * 60;
  const h = (hue + 360) % 360;
  return h < 20 || h >= 330 ? 'red' : h < 70 ? 'yellow' : h < 160 ? 'green' : h < 200 ? 'cyan' : h < 260 ? 'blue' : 'magenta';
}
function runOf(text: string, cell: CellStyle | undefined): BtwRun {
  const run: BtwRun = { text };
  if (cell?.bold) run.bold = true;
  if (cell?.italic) run.italic = true;
  if (cell?.underline) run.underline = true;
  if (cell?.dim) run.dim = true;
  if (cell?.fg === '97' || cell?.fg === '38;5;15' || cell?.fg === '38;5;231' || cell?.fg === '38;2;255;255;255') run.code = true;
  else if (cell?.fg) { const tone = toneOf(cell.fg); if (tone) run.tone = tone; }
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
