// Typing a Codex CLI built-in Lectern sends (shared/codex-commands.ts) into Codex's box: pasted as it is (a prompt that
// starts with `/` gets a leading space instead, send.ts), and entered once the box holds it. A bare name leaves
// Codex's `/` list open over the box with the matching command focused ("› /compact  summarize conversation…"):
// Enter then runs that command, so it is pressed only while the focused row is the one typed.
import { codexCommandPolicy } from '../shared/codex-commands';
import { slashCommandName } from '../shared/native-commands';
import type { CodexScreen } from './screen';
import { LARGE_PASTE, codexPasteLanded } from './send';

/** A built-in Lectern types for Codex to run (not a prompt). */
export const codexSendsCommand = (text: string) => codexCommandPolicy(text).kind === 'send';

// eslint-disable-next-line no-control-regex
const SGR = /\x1b\[[0-9;:]*m/g;
/** The `/` list's focused row right above the box: its command's name (undefined: no list, or none focused). */
export function slashPopupFocus(capture: string, screen: CodexScreen): string | undefined {
  const box = screen.composer;
  if (!box || box.popup !== 'slash') return undefined;
  const lines = capture.replace(SGR, '').split('\n');
  for (let row = box.span.top - 1; row >= Math.max(0, box.span.top - 10); row--) {
    const match = /^› \/([\w-]+)(?:\s{2,}\S.*)?\s*$/u.exec(lines[row]?.trimEnd() ?? '');
    if (match) return match[1];
    if (!/^ {2}\/[\w-]+/u.test(lines[row] ?? '')) return undefined;
  }
  return undefined;
}
/** The box holds the command and Enter runs it: no `/` list open, or the list's focus on the same name. Read as a message's
 * paste is (send.ts codexPasteLanded): a long one (a /goal of a paragraph) is wrapped over the box's rows, or scrolled in
 * it; checked whole to the character before, every wrapped one was taken for a paste that did not land. */
export function commandReady(capture: string, screen: CodexScreen, text: string): boolean {
  const box = screen.composer;
  if (!box || box.empty || !codexPasteLanded(box, text)) return false;
  // Its name first, unless scrolled out of the box (the rows shown are then the end of this text, checked above).
  const name = text.trim().split(/\s/u, 1)[0], shown = box.text.trim();
  if (!box.folded && !(shown.startsWith(name) && (shown.length === name.length || /\s/u.test(shown[name.length])))) return false;
  if (!box.popup) return true;
  return box.popup === 'slash' && slashPopupFocus(capture, screen) === slashCommandName(text);
}
/** Codex's screen for a thread another Codex process holds open ("🔒  This conversation is open in another app",
 * "r retry   f fork   ←/esc command center   ^c/q exit"): it holds the thread's writer lock until it exits. */
export const threadLocked = (capture: string) => /This conversation is open in another app/u.test(capture);
/** A command's pastes: one, or (over LARGE_PASTE characters: a long /goal) its name with a space, then the rest, which
 * Codex folds into "[Pasted Content N chars]" after the name and expands when it runs the command. */
export function longCommandParts(pasted: string, command: boolean): string[] {
  const space = pasted.indexOf(' ');
  return command && [...pasted].length > LARGE_PASTE && space > 0 ? [pasted.slice(0, space + 1), pasted.slice(space + 1)] : [pasted];
}
/** The box holds a long command as two pastes leave it: "/goal [Pasted Content N chars]" (N: the rest's characters). */
export function longCommandLanded(screen: CodexScreen, parts: string[]): boolean {
  const box = screen.composer;
  return parts.length === 2 && !!box && !box.popup && box.text.trim() === `${parts[0].trim()} [Pasted Content ${[...parts[1]].length} chars]`;
}
