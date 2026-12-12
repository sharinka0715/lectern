import type { ScreenPreview } from '../core/screen';
import type { CellStyle } from '../core/screen-styles';
import { codexScreenStatus, parseCodexScreen, screenRows, type CodexScreen } from './screen';
/**
 * The reply Codex CLI is writing, read off its screen while it streams (the rollout gets the message only once it is
 * whole). Read only with styles, only below the prompt the turn was sent with, and only Codex's own text blocks: a
 * "• " block whose bullet is dim and whose first word is not bold (a tool's header, "• Added hello.txt", "• Proposed
 * Plan", is bold), with its further rows two columns in. Tool rows ("    ▸ Running …"), notices ("■ …", "✗ …"), tips
 * ("  └ Tip: …") and the turn's end ("  Worked for 3s") end a stretch of text. Codex wraps long lines itself, so the
 * text keeps its rows as lines (Markdown reads a single newline as a space).
 *
 * A reply taller than the pane scrolls under a pinned copy of its prompt (transcript_view/prompt_header.rs): the top
 * row then shows the prompt on one row, whitespace collapsed and maybe cut with "…", and the reply's start is off the
 * screen (`pinned`). Such text is only taken when it continues what was read before (codexPreview's `known`).
 */
export interface CodexTurnOnScreen {
  /** The last prompt on screen, as drawn (its rows joined with newlines). */
  prompt: string;
  /** The prompt is Codex's pinned header: one row, and the reply's first rows are above the screen. */
  pinned: boolean;
  /** The reply's text rows, stretches between tools joined by a blank line. */
  text: string;
  /** A tool or notice row came after the last text: the text shown may be all there is so far. */
  afterTool: boolean;
}

const dimOnly = (cell: CellStyle | undefined) => !!cell?.dim && !cell.bold && !cell.inverse;
/** The history's prompt rows: "› " bold and dim (the box's own glyph is bold only, a dialog's focus reversed). */
const promptGlyph = (cell: CellStyle | undefined) => !!cell?.bold && !!cell.dim && !cell.inverse;
const TEXT_START = /^• \S/u;
/** Codex's own notices look like text blocks ("• Model changed to …"): none is reply text. */
const NOTICE = /^• (?:Permission selection requested:|Model changed to |Conversation reverted to this point\b|Stopping all background terminals\b|Unrecognized command\b|Context compacted\b|Goal (?:active|paused|cleared|complete)\b|You ran )/u;
const NOT_TEXT = /^ {2}(?:└ |Worked for\b)/u;

/** The last turn above the busy row, pending inputs and box; undefined without styles, with a completion list open
 * over it, or with no prompt on screen. */
export function codexLastTurn(capture: string, parsed: CodexScreen = parseCodexScreen(capture)): CodexTurnOnScreen | undefined {
  const screen = screenRows(capture);
  if (!screen.styled || parsed.composer?.popup || parsed.view) return undefined;
  const { lines, rows } = screen;
  const end = parsed.conversationEnd;
  let start = -1;
  for (let row = end - 1; row >= 0 && start < 0; row--) if (/^› \S/u.test(lines[row]) && promptGlyph(rows[row].cells[0])) start = row;
  if (start < 0) return undefined;
  // A prompt cell has a padding row under it; the pinned header sits right on the reply's rows. A prompt's own further
  // rows share its background.
  const background = rows[start].cells[2]?.bg;
  const pinned = start === 0 && !!lines[1] && !(background && rows[1]?.cells[2]?.bg === background);
  let promptEnd = start + 1;
  if (!pinned) while (promptEnd < end && lines[promptEnd]) promptEnd++;
  const prompt = lines.slice(start, promptEnd).map((line, index) => index === 0 ? line.slice(2) : line.replace(/^ {2}/u, '')).join('\n');
  const segments: string[][] = [[]];
  let inText = pinned, afterTool = false;
  for (let row = promptEnd; row < end; row++) {
    const line = lines[row], cells = rows[row].cells;
    const current = segments[segments.length - 1];
    if (!line) { if (inText && current.length) current.push(''); continue; }
    if (TEXT_START.test(line) && dimOnly(cells[0]) && !cells[2]?.bold && !NOTICE.test(line)) {
      if (current.length) segments.push([]);
      segments[segments.length - 1].push(line.slice(2));
      inText = true; afterTool = false;
      continue;
    }
    if (inText && line.startsWith('  ') && !NOT_TEXT.test(line) && !/^ {4}▸ /u.test(line)) { current.push(line.slice(2)); continue; }
    // Anything else (a tool's rows, a notice, a tip, the turn's end) is no reply text.
    if (inText) segments.push([]);
    inText = false; afterTool = true;
  }
  const text = segments.map(segment => segment.join('\n').trim()).filter(Boolean).join('\n\n');
  return { prompt, pinned, text, afterTool };
}

const flat = (text: string) => text.replace(/\s+/gu, '');
/** `shown` continues `known`: the end of what was read before is the start of what is shown now (whole rows, at least
 * one with text). The merged text, or undefined. */
function continuing(known: string, shown: string): string | undefined {
  const before = known.split('\n'), now = shown.split('\n');
  for (let at = Math.max(0, before.length - now.length); at < before.length; at++) {
    const tail = before.slice(at);
    if (!tail.some(line => line.trim()) || !tail.every((line, index) => line === now[index])) continue;
    return [...before.slice(0, at), ...now].join('\n');
  }
  return undefined;
}
/** What the screen shows of the current turn's reply (MessageDisplay.ingestPreview): only under the prompt the turn
 * was sent with (`userText`), so another turn's text is never taken for it; under a pinned prompt only when it
 * continues `known` (the preview read before). */
export function codexPreview(screen: CodexScreen, turn: CodexTurnOnScreen | undefined, userText: string, known = '', title?: string): ScreenPreview {
  const state = codexScreenStatus(screen, title);
  const status = state === 'unknown' ? 'idle' : state;
  const missing: ScreenPreview = { text: '', anchored: false, status, reason: 'missing-anchor-and-overlap' };
  if (!turn || !userText.trim()) return missing;
  if (!turn.pinned) return flat(turn.prompt) === flat(userText) ? { text: turn.text, anchored: true, status, reason: 'prompt-anchor' } : missing;
  // The pinned header: the prompt on one row, cut with "…" when it does not fit.
  const header = flat(turn.prompt.replace(/…$/u, ''));
  if (!header || !flat(userText).startsWith(header) || turn.prompt.endsWith('…') === (flat(userText) === header)) return missing;
  const text = known && continuing(known, turn.text);
  return text ? { text, anchored: true, status, reason: 'known-overlap' } : missing;
}
