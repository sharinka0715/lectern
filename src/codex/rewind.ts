// Codex CLI's rewind (0.177.3, sandbox-probed 2026-12-12; tui/src/app_backtrack.rs): in an empty idle box, Esc once
// ("esc again to edit previous message" on the hint row; no time limit, any other key cancels it), Esc again browses
// the transcript ("Browsing transcript · ↑↓/jk scroll · ←→/hl prompts · ^t details · ↵ rewind · esc back"), the last
// prompt selected: its rows shown reversed (SGR 7, the text only, not the "› " glyph). ← goes to an earlier prompt, →
// to a later one, both stopping at the ends; Esc leaves without rewinding. Enter rewinds: "• Conversation reverted to
// this point. File changes are unchanged.", the prompt back in the box (all its lines), the thread the same, a new
// rollout file whose history_base names the part kept (none when rewound to the first prompt). Prompts are the
// conversation's user messages: not `!` commands, slash commands or Codex's own context; a steer is listed but Codex
// refuses to rewind to it ("■ Failed to edit the selected prompt: the selected prompt is a steer …").
import { stripTerminalEscapes } from '../core/screen';
import { styledRows } from '../core/screen-styles';
import { codexCommandPolicy } from '../shared/codex-commands';
import type { CodexScreen } from './screen';

const flat = (text: string) => text.replace(/\s+/gu, '');
/** The prompts Codex lists, of Lectern's (`prompts`: the target first, then those after it): slash commands left out. */
export const codexRewindable = (prompts: readonly string[]) => prompts.filter(text => codexCommandPolicy(text).kind === 'text');

/** The prompt the transcript browser selects: its reversed rows above the box, the "› " glyph and the two-column indent
 * of further rows taken off (`top`: its first row is the screen's first, so its start may be cut). */
export function selectedPrompt(capture: string, screen: CodexScreen): { text: string; top: boolean } | undefined {
  const rows = styledRows(capture), end = screen.composer?.span.top ?? screen.conversationEnd;
  const picked: number[] = [];
  for (let index = 0; index < Math.min(end, rows.length); index++) {
    const row = rows[index], at = row.text.search(/\S/u);
    if (at >= 0 && row.cells.slice(at).some(cell => cell.inverse)) picked.push(index);
  }
  if (!picked.length) return undefined;
  // One block of rows: the last run of consecutive reversed rows.
  let first = picked.length - 1;
  while (first > 0 && picked[first - 1] === picked[first] - 1) first--;
  const lines = picked.slice(first).map(index => rows[index].text.replace(/^› /u, '').replace(/^ {2}/u, '').trimEnd());
  return { text: lines.join('\n'), top: picked[first] === 0 };
}
/** Whether the selection is `prompt` (a cut start: its end is). */
export function selectionIs(selected: { text: string; top: boolean } | undefined, prompt: string): boolean {
  if (!selected) return false;
  const shown = flat(selected.text), whole = flat(prompt);
  return shown.length > 0 && (selected.top ? whole.endsWith(shown) : shown === whole);
}
/** Codex refused the rewind: the prompt chosen was a steer (it put its text into the box). */
export const steerRefused = (capture: string) => /^■ Failed to edit the selected prompt\b/mu.test(stripTerminalEscapes(capture));
/** The box holds the prompt the rewind put back (Codex wraps long rows; a long paste shows folded). */
export function promptRestored(screen: CodexScreen, prompt: string): boolean {
  const box = screen.composer;
  if (!box || box.empty) return false;
  return box.folded ? /^\[Pasted Content \d+ chars\]/u.test(box.text.trim()) || flat(prompt).endsWith(flat(box.text)) : flat(box.text) === flat(prompt);
}
