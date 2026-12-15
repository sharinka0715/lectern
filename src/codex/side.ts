// Codex CLI's side conversation (/side, alias /btw; 0.177.3, sandbox-probed 2026-12-12; tui/src/app/side*.rs): a fork
// of the thread that answers from it while the main turn goes on. A pane 100 columns or wider splits: the main thread on
// the left, a "│", the side on the right (its tab strip on the first row, its box "› Ask a follow-up question" focused,
// its status line cut short: only the main thread's id shows whole). Narrower, the side takes the whole screen: its
// status line names the side thread with " · Agent", the hint row says "Side from main thread · ^/ to switch · ^c to
// archive". Lectern's panes are 120 wide. The answer is read from the side's own rollout (Attached: Codex's choice for
// a paginated thread with its workspace on; thread_source "tui_side_chat", forked_from_id the main thread): its
// task_complete's last_agent_message. Ctrl+C in the side's empty box asks "Archive “<name>”?" (Cancel focused; → then
// Enter archives it and closes the side); a Temporary side (not saved) closes at once.
import { quoteShell as q } from '../backend/transport';
import { styledRows } from '../core/screen-styles';
import { CODEX_HOME, UUID } from './discovery';
import { parseCodexScreen, type CodexScreen } from './screen';

// eslint-disable-next-line no-control-regex
const plain = (capture: string) => capture.replace(/\x1b\[[0-9;:]*m/g, '').split('\n');
const SIDE_BOX = /(?:^|│)› Ask a follow-up question\s*$/u;
/** The screen shows a thread other than the pane's own one, so its status line's id is not the pane's: a side
 * conversation (split or whole screen), or a subagent's view ("· Mencius", "· Robie [explorer]"). */
export function otherThreadView(capture: string, screen: CodexScreen): boolean {
  if (plain(capture).some(row => SIDE_BOX.test(row.trimEnd()))) return true;
  if (screen.hints?.text.includes('Side from main thread')) return true;
  return (screen.statusLine?.unknown ?? []).some(item => item === 'Agent' || /^[A-Z][a-z]+(?: \[[^\]]+\])?$/u.test(item) && !/^Main \[/u.test(item));
}
/** Where the side is on the screen: open (split or whole), its box empty and focused (`box`: that row), the archive
 * question (`archive`: its rows, and whether "Archive" is the focused choice). */
export interface CodexSideView { open: boolean; box?: number; archive?: { top: number; bottom: number; focused: boolean } }
export function codexSideView(capture: string): CodexSideView {
  const rows = plain(capture), view: CodexSideView = { open: false };
  rows.forEach((row, index) => { if (SIDE_BOX.test(row.trimEnd())) view.box = index; });
  // The question (sidebar_close.rs): "This will <losses joined by “and”>." then "Archive “<name>”?", wrapped to the side's
  // width: "This will remove it from Side chats." over "Archive “…”?"; with the side's turn still running in Codex (its
  // rollout already ended: a slow machine), "This will stop the running turn and" / "remove it from Side chats. Archive" /
  // "“…”?" (macOS CI). Read as the side column's text (right of "│") over the "Cancel  Archive" row, joined.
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
  }
  view.open = view.box !== undefined || !!view.archive || rows.some(row => /Side from main thread/u.test(row) || /│.* × .*\+ {2}›\s*$/u.test(row));
  return view;
}

export type SideKey = 'C-c' | 'Right' | 'Enter';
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
      span = { top: view.archive.top, footer: view.archive.bottom };
      const waiting = fresh && (last!.key === 'Enter' || last!.key === 'Right' && last!.focused === view.archive.focused);
      if (!waiting) key = view.archive.focused ? 'Enter' : 'Right';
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
/** The side's rollout and answer: the rollout files newer than `mark` forked from `main` as side chats; the newest one's
 * path, then its last task_complete line (or nothing yet). */
export function sideAnswerScript(main: string, mark: string): string {
  if (!UUID.test(main)) throw new Error('Invalid Codex CLI thread id');
  return `h=${CODEX_HOME}; m=${q(mark)}
[ -f "$m" ] || exit 0
f=$(find "$h/sessions" -type f -name 'rollout-*.jsonl' -newer "$m" 2>/dev/null | while IFS= read -r x; do
  l=$(head -c 16384 "$x" | head -n 1)
  case "$l" in (*'"thread_source":"tui_side_chat"'*) case "$l" in (*${q(`"forked_from_id":"${main.toLowerCase()}"`)}*) printf '%s\\n' "$x" ;; esac ;; esac
done | LC_ALL=C sort | tail -n 1)
[ -n "$f" ] || exit 0
printf '%s\\n' "$f"
grep -F '"type":"event_msg","payload":{"type":"task_complete"' "$f" | tail -n 1`;
}
/** The answer sideAnswerScript found: the side's rollout, and its answer once its turn ended (null: ended with none). */
export function parseSideAnswer(output: string): { file?: string; answer?: string | null } {
  const [file = '', line = ''] = output.split('\n');
  if (!file.startsWith('/')) return {};
  try { const done = JSON.parse(line) as { payload?: { last_agent_message?: unknown } }; const said = done.payload?.last_agent_message;
    return { file, answer: typeof said === 'string' ? said : null }; } catch { return { file }; }
}
