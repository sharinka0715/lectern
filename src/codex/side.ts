// Codex CLI's side conversation (/side, alias /btw; 0.177.3, sandbox-probed 2026-12-12; tui/src/app/side*.rs): a fork
// of the thread that answers from it while the main turn goes on. A pane 100 columns or wider splits: the main thread on
// the left, a "│", the side on the right (its tab strip on the first row, its box "› Ask a follow-up question" focused,
// its status line cut short: only the main thread's id shows whole). Narrower, the side takes the whole screen: its
// status line names the side thread with " · Agent", the hint row says "Side from main [thread] · ^/ to switch · ^c to
// archive". Lectern's panes are 120 wide. The answer is read from the side's own rollout (Attached: Codex's choice for
// a paginated thread with its workspace on; thread_source "tui_side_chat", forked_from_id the main thread): its
// task_complete's last_agent_message. Ctrl+C in the side's empty box asks to archive it: in 0.177.3–0.178.0 inline
// "Archive “<name>”?" (Cancel focused; → then Enter); from 0.179.0 a centered "Archive this session?" popup over the
// split (1. No, don't archive / 2. Yes, archive; ↓ then Enter). A Temporary side (not saved) closes at once.
import { quoteShell as q } from '../backend/transport';
import { stripTerminalEscapes } from '../core/screen';
import { styledRows } from '../core/screen-styles';
import { CODEX_HOME, UUID } from './discovery';
import { parseCodexScreen, type CodexScreen } from './screen';

const plain = (capture: string) => stripTerminalEscapes(capture).split('\n');
const SIDE_BOX = /(?:^|│)[›»] Ask a follow-up question\s*$/u;
/** A multi-agent v2 subagent path on the status line ("`/root/worker`" or "/root/worker [explorer]"). */
const SUBAGENT_PATH = /^`?\/root\/[^`\s]+`?(?: \[[^\]]+\])?$/u;
/** The screen shows a thread other than the pane's own one, so its status line's id is not the pane's: a side
 * conversation (split or whole screen), or a subagent's view ("· Mencius", "· Robie [explorer]", "· `/root/builder`"). */
export function otherThreadView(capture: string, screen: CodexScreen): boolean {
  if (plain(capture).some(row => SIDE_BOX.test(row.trimEnd()))) return true;
  if (screen.hints?.text.includes('Side from main')) return true;
  if (screen.composer?.placeholder === 'Viewing sub-agent — direct input is disabled') return true;
  return (screen.statusLine?.unknown ?? []).some(item => item === 'Agent' || SUBAGENT_PATH.test(item)
    || /^[A-Z][a-z]+(?: \[[^\]]+\])?$/u.test(item) && !/^Main \[/u.test(item));
}
/** Where the side is on the screen: open (split or whole), its box empty and focused (`box`: that row), the archive
 * question (`archive`: its rows, whether Archive is focused, and `move`: 'Down' for 0.179.0's popup, else 'Right'). */
export interface CodexSideView { open: boolean; box?: number; archive?: { top: number; bottom: number; focused: boolean; move?: 'Down' } }
export function codexSideView(capture: string): CodexSideView {
  const rows = plain(capture), view: CodexSideView = { open: false };
  rows.forEach((row, index) => { if (SIDE_BOX.test(row.trimEnd())) view.box = index; });
  // The inline question (0.177.3–0.178.0, sidebar_close.rs): "This will <losses joined by “and”>." then "Archive “<name>”?"
  // wrapped to the side column (right of "│") over "Cancel  Archive", joined.
  const choices = rows.findIndex(row => /\bCancel {2,}Archive\b/u.test(row));
  const column = (row: string) => (row.includes('│') ? row.slice(row.lastIndexOf('│') + 1) : row).trim();
  let question = -1;
  for (let index = choices - 1; choices > 0 && index >= Math.max(0, choices - 10); index--) {
    const text = rows.slice(index, choices).map(column).filter(Boolean).join(' ');
    if (/^(?:This will |Archive “)/u.test(column(rows[index])) && (/Archive “.*”\?/u.test(text) || /\bSide chats\b/u.test(text))) question = index;
  }
  if (question >= 0) {
    const styled = styledRows(capture)[choices], at = styled?.text.lastIndexOf('Archive') ?? -1;
    view.archive = { top: question, bottom: Math.min(rows.length - 1, choices + 2), focused: at >= 0 && !!styled?.cells[at]?.inverse };
  } else {
    // 0.179.0+ centered composer popup (slash_dispatch.rs show_archive_confirmation, sidebar_close.rs confirm_archive):
    // require "Side chats" or "temporary chat" in its subtitle so a main-thread /archive popup is never answered.
    const noRow = rows.findIndex(row => /\b1\.\s*No,\s*don't archive\b/u.test(row));
    const yesRow = noRow >= 0 ? rows.findIndex((row, index) => index > noRow && index <= noRow + 4 && /\b2\.\s*Yes,\s*archive\b/u.test(row)) : -1;
    let titleRow = -1;
    for (let index = noRow - 1; yesRow > 0 && index >= Math.max(0, noRow - 10); index--) {
      if (/\bArchive this session\?/u.test(rows[index])) { titleRow = index; break; }
    }
    if (titleRow >= 0) {
      const col = Math.max(0, rows[titleRow].indexOf('Archive this session?') - 2);
      const subtitle = rows.slice(titleRow + 1, noRow).map(row => row.slice(col).trim()).filter(Boolean).join(' ');
      if (/\bThis will\b/u.test(subtitle) && /\b(?:Side chats|temporary chat)\b/u.test(subtitle) && !/\barchive the (?:current )?session\b/u.test(subtitle)) {
        const focused = /›\s*2\.\s*Yes,\s*archive\b/u.test(rows[yesRow]) && !/›\s*1\.\s*No,\s*don't archive\b/u.test(rows[noRow]);
        view.archive = { top: titleRow, bottom: Math.min(rows.length - 1, yesRow + 2), focused, move: 'Down' };
      }
    }
  }
  view.open = view.box !== undefined || !!view.archive || rows.some(row => /Side from main\b/u.test(row) || /│.* × .*\+ {2}›\s*$/u.test(row));
  return view;
}

export type SideKey = 'C-c' | 'Right' | 'Down' | 'Enter';
/** Keys to the pane for closeCodexSide (CodexBackend: capture, the guarded keyCommand, the clock). */
export interface SideCloseDriver {
  capture(): Promise<string>;
  /** `key` bound to rows `span` of `frame`; false when refused (nothing sent: those rows changed). */
  key(frame: string, span: { top: number; footer: number }, key: SideKey): Promise<boolean>;
  now(): number;
  sleep(ms: number): Promise<void>;
}
/** How long a key may take to show before it counts as lost; how long closing may take; at most this many keys. */
export const SIDE_KEY_MS = 2000, SIDE_CLOSE_MS = 12_000, SIDE_KEYS = 8;
/**
 * Close Codex's side conversation: Ctrl+C only in its empty, focused box (bound to its rows), then "Archive" in Codex's
 * question (→, checked focused, Enter). Done only once the main box is back whole (or a dialog of the main thread's). A
 * frame between two steps (the side's box gone and its question not drawn yet; the question answered and the main box
 * not back yet) is waited out, and so is a key until it shows: → toggles the focus between "Cancel" and "Archive", and
 * pressed again on a frame Codex had not redrawn yet it went back to "Cancel" (as a slow machine may: the question left
 * open hides the main box, and the next send or rename is refused). A side Lectern cannot close so stays for the user.
 */
export async function closeCodexSide(driver: SideCloseDriver) {
  const started = driver.now();
  let last: { key: SideKey; at: number; focused?: boolean } | undefined, keys = 0, refused = 0, seen = 'none';
  for (;; await driver.sleep(150)) {
    const frame = await driver.capture(), view = codexSideView(frame), now = driver.now();
    const main = !view.open ? parseCodexScreen(frame) : undefined;
    // The main box back (or a dialog of the main thread's in its place: an approval that came meanwhile).
    if (main?.composer || main?.dialog) return { closed: true, keys, refused };
    // What was on screen last (for the diagnostic of a side left open): `open` a side with nothing to press, `none` no side
    // and no main box (a frame in between).
    seen = view.archive ? `archive${view.archive.focused ? ':focused' : ''}` : view.box !== undefined ? 'box' : view.open ? 'open' : 'none';
    if (now - started > SIDE_CLOSE_MS || keys >= SIDE_KEYS) break;
    // Nothing of the side to act on, nothing pressed yet (its box not empty, not focused): the user's.
    if (!last && view.open && !view.archive && view.box === undefined && now - started > 3000) break;
    const fresh = !!last && now - last.at < SIDE_KEY_MS;
    let key: SideKey | undefined, span: { top: number; footer: number } | undefined;
    if (view.archive) {
      const move = view.archive.move ?? 'Right';
      span = { top: view.archive.top, footer: view.archive.bottom };
      const waiting = fresh && (last!.key === 'Enter' || last!.key === move && last!.focused === view.archive.focused);
      if (!waiting) key = view.archive.focused ? 'Enter' : move;
    } else if (view.box !== undefined && !(fresh && last!.key === 'C-c')) {
      span = { top: Math.max(0, view.box - 1), footer: view.box + 1 };
      key = 'C-c';
    }
    if (!key || !span) continue;
    if (await driver.key(frame, span, key)) { keys++; last = { key, at: driver.now(), focused: view.archive?.focused }; }
    else refused++;
  }
  return { closed: false, seen, keys, refused };
}
/** The target command, before the side opens: a marker file (its time is when Lectern asked). Prints its path. */
export const SIDE_MARK = `mktemp "\${TMPDIR:-/tmp}/lectern-codex-side.XXXXXX"`;
/** Create a marker file and record currently-recent rollout paths in it so same-second mtime never hides a new side rollout. */
export function sideMarkScript(): string {
  return `h=${CODEX_HOME}; m=$(${SIDE_MARK})
[ -f "$m" ] || exit 1
find -L "$h/sessions" -maxdepth 6 -type f -name 'rollout-*.jsonl' -mmin -10 2>/dev/null > "$m"
printf '%s\\n' "$m"`;
}
/** Detect an interactive approval or question dialog inside an open Codex side pane (returns its row span for Esc). */
export function codexSideDialog(capture: string): { top: number; bottom: number } | undefined {
  const view = codexSideView(capture);
  if (!view.open || view.archive || view.box !== undefined) return undefined;
  const rows = plain(capture), split = rows.some(row => row.includes('│'));
  const col = rows.map(row => split ? (row.includes('│') ? row.slice(row.lastIndexOf('│') + 1) : '') : row);
  const direct = parseCodexScreen(col.join('\n')).dialog;
  if (direct?.asks) return { top: direct.span.top, bottom: direct.span.footer };
  const joined = col.map(row => row.trim()).filter(Boolean).join(' ');
  const hasPrompt = /\b(?:Would you like to (?:run the following|make the following|grant these|approve)|Question \d+\/\d+)\b/u.test(joined);
  const hasFooter = /\b(?:Press enter to confirm or esc to cancel|enter to (?:submit|confirm).*esc to (?:cancel|dismiss))\b/iu.test(joined);
  const hasChoice = col.some(row => /^\s*›\s*\d+\.\s+\S/u.test(row));
  if (!hasPrompt && !(hasFooter && hasChoice)) return undefined;
  let bottom = col.length - 1;
  while (bottom > 0 && !col[bottom].trim()) bottom--;
  let top = Math.max(0, bottom - 20);
  for (let i = bottom; i >= top; i--) if (/Would you like to|Question \d+\/\d+/u.test(col[i])) { top = i; break; }
  return { top, bottom };
}
/** The side's rollout and answer: the newest rollout forked from `main` as a side chat not present before `mark`;
 * prints its path, its last task_complete/turn_aborted line, and (when last_agent_message is null) its last AgentMessage. */
export function sideAnswerScript(main: string, mark: string): string {
  if (!UUID.test(main)) throw new Error('Invalid Codex CLI thread id');
  return `h=${CODEX_HOME}; m=${q(mark)}
[ -f "$m" ] || exit 0
f=$(find -L "$h/sessions" -maxdepth 6 -type f -name 'rollout-*.jsonl' \\( -newer "$m" -o -mmin -2 \\) 2>/dev/null | while IFS= read -r x; do
  grep -Fxq "$x" "$m" 2>/dev/null && continue
  l=$(head -c 262144 "$x" | head -n 1)
  case "$l" in (*'"thread_source":"tui_side_chat"'*) case "$l" in (*${q(`"forked_from_id":"${main.toLowerCase()}"`)}*) printf '%s\\n' "$x" ;; esac ;; esac
done | LC_ALL=C sort | tail -n 1)
[ -n "$f" ] || exit 0
printf '%s\\n' "$f"
awk '
  index($0, "\\"type\\":\\"event_msg\\",\\"payload\\":{\\"type\\":\\"task_started\\"") { s=1; d=""; m=""; next }
  s && (index($0, "\\"type\\":\\"event_msg\\",\\"payload\\":{\\"type\\":\\"task_complete\\"") || index($0, "\\"type\\":\\"event_msg\\",\\"payload\\":{\\"type\\":\\"turn_aborted\\"")) { d=$0 }
  s && index($0, "\\"type\\":\\"item_completed\\"") && index($0, "\\"type\\":\\"AgentMessage\\"") { m=$0 }
  END { if (d != "") { print d; if (index(d, "\\"last_agent_message\\":null") && m != "") print m } }
' "$f"`;
}
/** The answer sideAnswerScript found: the side's rollout, its answer once done (null: ended empty), its API error, or aborted. */
export function parseSideAnswer(output: string): { file?: string; answer?: string | null; error?: string; aborted?: boolean } {
  const [file = '', line = '', fallback = ''] = output.split('\n');
  if (!file.startsWith('/')) return {};
  try {
    const done = JSON.parse(line) as { payload?: { type?: unknown; last_agent_message?: unknown; error?: { message?: unknown } } };
    if (done.payload?.type === 'turn_aborted') return { file, aborted: true };
    const err = typeof done.payload?.error?.message === 'string' && done.payload.error.message.trim() ? done.payload.error.message.trim() : undefined;
    if (err) return { file, error: err };
    if (typeof done.payload?.last_agent_message === 'string') return { file, answer: done.payload.last_agent_message };
    if (fallback) {
      const msg = JSON.parse(fallback) as { payload?: { item?: { content?: { text?: unknown }[] } } };
      const text = (msg.payload?.item?.content ?? []).map(p => typeof p.text === 'string' ? p.text : '').join('\n').trim();
      if (text) return { file, answer: text };
    }
    return { file, answer: null };
  } catch { return { file }; }
}
