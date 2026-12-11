import { terminalCells } from './screen';

/**
 * Claude Code's queued messages as its transcript keeps them (queue-operation records, 2.1.332–2.1.345).
 * A paste it folded into "[Pasted text #1 +11 lines]" is kept whole, inside
 * `<pasted_content id="7205">\n…\n</pasted_content id="7205">`; `queuedText` is the text as typed and pasted.
 */
const pastedContent = /<pasted_content id="([^"\n]*)">\n([\s\S]*?)\n<\/pasted_content id="\1">/gu;
export function queuedText(content: string) { return content.replace(pastedContent, '$2'); }

/** A task notification Claude Code queues for the model (never shown or taken back as a message). */
export const queuedNotice = (content: string) => content.trimStart().startsWith('<task-notification>');

// The input box shows a folded paste as its placeholder; compare both sides with one token for it.
const placeholder = /\[Pasted text #\d+(?: \+\d+ lines?)?\]/gu;
const FOLDED = '\u0001';
const visible = (text: string) => text.replace(/\s+/gu, '');

/**
 * The queued messages the native Up just put into the input box (`box`: its text as read, `partial` when it shows only
 * the end of a tall draft), out of `queued` (the transcript's pending queue, oldest first, records as written): the
 * newest of them that, one per line, read the same, folded pastes as placeholders and soft wraps aside. Earlier
 * entries Lectern still counts as queued but Claude Code no longer does are left out. Undefined when none fits.
 */
export function takenBack(box: { text: string; partial?: boolean }, queued: readonly string[]): string[] | undefined {
  const shown = visible(box.text.replace(placeholder, FOLDED));
  if (!shown) return;
  // A box showing only its end cannot tell where the taken-back text starts: then the whole pending queue.
  for (let start = 0; start < (box.partial ? Math.min(1, queued.length) : queued.length); start++) {
    const candidate = queued.slice(start);
    const expected = visible(candidate.map(content => content.replace(pastedContent, FOLDED)).join('\n'));
    if (box.partial ? expected.endsWith(shown) && expected.length > shown.length : expected === shown) return candidate;
  }
}

/**
 * The box's text read off the screen, when that is the text itself: no folded paste, the whole draft in view, and
 * every row break a line break. Claude Code wraps by words: a break is surely the text's own when the next row's
 * first word would have fitted after the row (`width`: the pane's columns, two of them the "❯ " or indent).
 */
export function screenText(box: { text: string; partial?: boolean }, width: number) {
  if (box.partial || /\[Pasted text #\d+/u.test(box.text) || !box.text.trim()) return;
  const rows = box.text.split('\n'), room = width - 3;
  for (let i = 0; i + 1 < rows.length; i++) {
    const next = /^\S*/u.exec(rows[i + 1])![0];
    if (next && terminalCells(rows[i]) + 1 + terminalCells(next) > room) return;
    if (terminalCells(rows[i]) > room) return;
  }
  return terminalCells(rows.at(-1)!) > room ? undefined : box.text;
}
