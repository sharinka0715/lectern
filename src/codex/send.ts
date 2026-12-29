import type { CodexComposer, CodexScreen } from './screen';
import { imagesAttached, withoutImages } from './attachments';

/**
 * What Lectern pastes into Codex CLI's box for a message, and how it knows the paste landed (research/tui.md §3, §5;
 * probed 2026-12-12 with 0.177.3). Only bracketed pastes: Codex reads characters typed fast as a paste burst and takes
 * an Enter within 120 ms of them as a newline. A message that starts with `!` is a shell command, as in Claude Code
 * (shared/shell-command.ts): pasted as it is, it switches the box to shell mode ("! cmd", Enter runs it here as a turn of
 * its own, not through the model; Codex records it as a `user_shell` CommandExecution). One starting with an unknown
 * `/name` is refused as an unknown command: a leading space keeps it a prompt (Codex trims it when it submits). A text
 * ending in `@word` or `$word` leaves the mention or
 * skill list open, where Enter picks an entry: a trailing space closes it. Over LARGE_PASTE characters Codex folds the
 * paste into "[Pasted Content N chars]" (N counts the paste's characters, the space included) and sends it whole.
 */
export const LARGE_PASTE = 1000;

/** The text pasted for a message (`command`: a slash command Lectern means Codex to run, sent as it is). */
export function codexPasteText(text: string, command = false): string {
  const body = text.replace(/\r\n?/g, '\n');
  const lead = !command && body.startsWith('/') ? ' ' : '';
  const trail = /(?:^|\s)[@$]\S*$/u.test(body) ? ' ' : '';
  return lead + body + trail;
}
const flat = (value: string) => value.replace(/\s+/gu, '');
/** The box holds `pasted` (codexPasteText's) and nothing else: whole; folded into its placeholder; or, a tall draft
 * scrolled in the box, its rows a tail of it (more than one row shown). */
export function codexPasteLanded(composer: CodexComposer | undefined, pasted: string): boolean {
  if (!composer || composer.empty) return false;
  // A shell command: the box in shell mode, its `!` the prompt.
  if (pasted.startsWith('!')) return composer.shell && codexPasteLanded({ ...composer, shell: false }, pasted.slice(1));
  // Images Lectern attached first show as "[Image #N] " before the text (attachments.ts).
  const text = withoutImages(composer.text);
  const chars = [...pasted].length;
  if (chars > LARGE_PASTE) return /^\[Pasted Content (\d+) chars\](?: #\d+)?$/u.exec(text.trim())?.[1] === String(chars);
  if (!composer.folded) return flat(text) === flat(pasted);
  const shown = flat(text);
  return text.includes('\n') && shown.length > 0 && flat(pasted).endsWith(shown);
}
/** What keeps Lectern from pasting a message into the box now: no box (a dialog, a panel, Codex starting or gone), a
 * draft there, a completion list open, the box in shell mode. `images`: the box holds the images Lectern just attached
 * for this message (attachments.ts) and nothing else, which is no draft. */
export function codexBoxRefusal(screen: CodexScreen, images = 0): 'no-box' | 'draft' | 'popup' | 'shell' | undefined {
  const box = screen.composer;
  if (!box || box.disabled || screen.dialog || screen.panel || screen.view) return 'no-box';
  if (box.shell) return 'shell';
  if (box.popup) return 'popup';
  if (!box.empty && !(images > 0 && imagesAttached(box, images) && (box.images ?? 0) === images)) return 'draft';
  return undefined;
}
/** A turn runs on screen: its busy row, or the hint row's "esc to interrupt" while text streams. */
export const codexTurnRuns = (screen: CodexScreen) => !!screen.busy;
