import type { AgyComposer } from './screen';

/**
 * "Back to the box" for Antigravity CLI (AgyBackend.withdrawQueue). agy 1.5.29's queue rows show a message's first line
 * only, with "..." after it when there is more (more lines, or a line wider than the pane), and a long paste expanded;
 * once Up took them back its box shows them joined by newlines, a tall one scrolled to its end ("↑ N more lines"). So
 * the text that goes to Lectern's box is what Lectern itself queued, matched to the rows; the screen only checks it.
 */
const spaces = (text: string) => text.replace(/\s+/gu, ' ').trim();
const squash = (text: string) => text.replace(/\s+/gu, '');
const ELLIPSIS = /(?:\.\.\.|…)$/u;

/** Whether a queue row ("▸ " and the alt+m hint taken off, as AgyScreen.queued has it) shows `text`. */
export function queueRowShows(row: string, text: string): boolean {
  const shown = spaces(row), lines = text.replace(/\r\n?/gu, '\n').split('\n');
  const first = spaces(lines.find(line => line.trim()) ?? '');
  if (!shown) return false;
  if (!ELLIPSIS.test(shown)) return lines.filter(line => line.trim()).length === 1 && first === shown;
  // Cut short: the first line starts with what shows (or the row is the whole first line, itself ending in "...").
  const head = shown.replace(ELLIPSIS, '').trimEnd();
  return first.startsWith(head) || first === shown;
}

/** Which of `sent` (texts Lectern queued, oldest first) each queue row (in queue order) shows: the newest that fits,
 * keeping their order; undefined for a row none fits (a message typed in the terminal). */
export function matchQueued(rows: readonly string[], sent: readonly string[]): (string | undefined)[] {
  const matched: (string | undefined)[] = rows.map(() => undefined);
  let before = sent.length;
  for (let row = rows.length - 1; row >= 0; row--) {
    for (let index = before - 1; index >= 0; index--) {
      if (!queueRowShows(rows[row], sent[index])) continue;
      matched[row] = sent[index];
      before = index;
      break;
    }
  }
  return matched;
}

/** Whether agy's box, after Up, holds `expected` (the queued texts joined by newlines): all of it when it shows all,
 * else the part it shows (a scrolled box). Whitespace aside: the box wraps long lines. */
export function withdrawnInBox(expected: string, box: AgyComposer | undefined): boolean {
  if (!box || box.empty) return false;
  const want = squash(expected), seen = squash(box.text);
  return box.folded ? seen.length > 0 && want.includes(seen) : want === seen;
}
