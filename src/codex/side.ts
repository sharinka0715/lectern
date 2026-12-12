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
import type { CodexScreen } from './screen';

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
  const question = rows.findIndex(row => /Archive “.*”\?\s*$/u.test(row) || /This will remove it from Side chats\./u.test(row));
  if (question >= 0) {
    const choices = rows.findIndex((row, index) => index > question && /\bCancel {2,}Archive\b/u.test(row));
    if (choices >= 0) {
      const styled = styledRows(capture)[choices], at = styled?.text.lastIndexOf('Archive') ?? -1;
      view.archive = { top: question, bottom: Math.min(rows.length - 1, choices + 2), focused: at >= 0 && !!styled?.cells[at]?.inverse };
    }
  }
  view.open = view.box !== undefined || !!view.archive || rows.some(row => /Side from main thread/u.test(row) || /│.* × .*\+ {2}›\s*$/u.test(row));
  return view;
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
