import type { HistoryProject, HistoryScan } from '../shared/types';
import { quoteShell as q } from '../backend/transport';
import { isEffortLevel, isModelValue, type EffortLevel } from '../shared/model-catalog';

/** agy's own directory on the target: conversations, transcripts and the summaries index. */
export const AGY_DIR = '"$HOME/.gemini/antigravity-cli"';
/** tmux sessions Lectern starts for agy; the Claude Code side never lists them. */
export const AGY_SESSION_PREFIX = 'lectern-agy-';
const SEP = '|~lectern~|';
/** Pane options: the session id Lectern shows (a new chat's own id until agy names the conversation),
 * the conversation agy reports, and the folder it was started in. */
export const PANE_SESSION = '@lectern_agy_session';
export const PANE_CONVERSATION = '@lectern_agy_conversation';
export const PANE_CWD = '@lectern_agy_cwd';
/** How Lectern started agy in the pane: `--model`, `--effort`, `--dangerously-skip-permissions` ("1"), and "1" when the
 * pane's own environment names an enterprise model gateway (the launch shell sets it from AGY_LLM_GATEWAY_URL, which
 * is all agy goes by: no .env file, no settings key, the API key optional). */
export const PANE_MODEL = '@lectern_agy_model';
export const PANE_EFFORT = '@lectern_agy_effort';
export const PANE_BYPASS = '@lectern_agy_bypass';
export const PANE_GATEWAY = '@lectern_agy_gateway';
const PANE_FORMAT = ['#{pane_id}', '#{pane_pid}', '#{pane_current_path}', '#{session_name}', '#{pane_current_command}', '#{pane_dead}',
  `#{${PANE_SESSION}}`, `#{${PANE_CONVERSATION}}`, `#{${PANE_CWD}}`, '#{pane_width}', '#{pane_height}', '#{cursor_x}', '#{cursor_y}', '#{cursor_flag}',
  `#{${PANE_MODEL}}`, `#{${PANE_EFFORT}}`, `#{${PANE_BYPASS}}`, `#{${PANE_GATEWAY}}`].join(SEP);
/** The pane's launch as its options record it (panes started before these options: nothing known). */
export interface AgyLaunch { model?: string; effort?: EffortLevel; bypass: boolean; gateway: boolean }

export interface AgyPane {
  id: string; pid: number; cwd: string; sessionName: string; command: string; dead: boolean;
  /** The id Lectern lists the pane's conversation under. */
  sessionId?: string;
  conversationId?: string;
  boundCwd?: string;
  width: number; height: number; cursorX: number; cursorY: number; cursorVisible: boolean;
  launch: AgyLaunch;
}

export function agyPaneProbe(tmux: (...args: string[]) => string): string {
  return `{ ${tmux('list-panes', '-a', '-F', PANE_FORMAT)} 2>/dev/null || true; } | awk -F '[|]~lectern~[|]' '$4 ~ /^${AGY_SESSION_PREFIX}/'`;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function parseAgyPanes(text: string): AgyPane[] {
  return text.split('\n').flatMap(line => {
    const parts = line.split(SEP);
    if (parts.length < 14 || !/^%\d+$/.test(parts[0])) return [];
    const [id, pid, cwd, sessionName, command, dead, session, conversation, boundCwd, width, height, cursorX, cursorY, cursorFlag, model = '', effort = '', bypass, gateway] = parts;
    const launch: AgyLaunch = { ...(isModelValue(model) && { model }), ...(isEffortLevel(effort) && { effort }), bypass: bypass === '1', gateway: gateway === '1' };
    return [{ id, pid: +pid, cwd, sessionName, command, dead: dead === '1',
      ...(UUID.test(session) && { sessionId: session.toLowerCase() }), ...(UUID.test(conversation) && { conversationId: conversation.toLowerCase() }),
      ...(boundCwd && { boundCwd }), width: +width, height: +height, cursorX: +cursorX, cursorY: +cursorY, cursorVisible: cursorFlag === '1', launch }];
  });
}
/** agy runs as the pane's own process (the launch shell execs it). */
export const agyAlive = (pane: AgyPane) => !pane.dead && /(^|\/)agy$/.test(pane.command);
/** In the poll (`$p` the pane, `$lectern_panes` agyPaneProbe's rows): the target's clock and how long the pane's agy
 * has run (`ps -o etime=`, "[[dd-]hh:]mm:ss" on Linux and macOS). agy ends its background commands when it exits and
 * writes no end for them: one started before the current process died with an earlier one (agyProcessStart). */
export const AGY_PROCESS_AGE = `if [ -n "$p" ]; then
  pp=$(printf '%s\\n' "$lectern_panes" | awk -F '[|]~lectern~[|]' -v p="$p" '$1 == p {print $2; exit}')
  case "$pp" in (''|*[!0-9]*) ;; (*) printf '%s %s' "$(date +%s)" "$(ps -o etime= -p "$pp" 2>/dev/null)" ;; esac
fi`;
/** AGY_CLI_AUTO_COMPACT_OVERRIDE in the environment agy started with (after AGY_PROCESS_AGE, which finds its pid
 * `pp`): /proc on Linux, `ps -E` (the command, then its environment) on macOS. Lectern checks the value
 * (compact-threshold.ts); one with a space is none agy takes. */
export const AGY_COMPACT_OVERRIDE = `case "\${pp:-}" in (''|*[!0-9]*) ;; (*)
  if [ -r "/proc/$pp/environ" ]; then tr '\\000' '\\n' < "/proc/$pp/environ"
  else ps -E -ww -o command= -p "$pp" 2>/dev/null | tr ' ' '\\n'; fi | sed -n 's/^AGY_CLI_AUTO_COMPACT_OVERRIDE=//p' | head -n 1 | head -c 64 ;;
esac`;
/** When the pane's agy started (ms since the epoch, the target's clock, to the second), from AGY_PROCESS_AGE. */
export function agyProcessStart(text: string): number | undefined {
  const match = /^(\d+) +(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/.exec(text.trim());
  if (!match) return;
  const [, now, days = '0', hours = '0', minutes, seconds] = match;
  return (Number(now) - ((Number(days) * 24 + Number(hours)) * 60 + Number(minutes)) * 60 - Number(seconds)) * 1000;
}

export interface AgyConversation {
  id: string;
  title: string;
  preview: string;
  steps: number;
  updatedAt?: string;
  /** Folders the conversation works in (agy's workspace URIs as paths). */
  folders: string[];
  status: string;
}
const COLUMNS = 'conversation_id, title, preview, step_count, last_modified_time, workspace_uris, status';
const QUERY = `select ${COLUMNS} from conversation_summaries where nesting_depth = 0 and coalesce(parent_conversation_id, '') = '' order by last_modified_time desc limit 2000`;
/** The summaries index as JSON rows. sqlite3 (macOS always has it; -json from 3.33) first, then Python;
 * neither: "none", and only conversations Lectern started or sees running are listed. */
export function agyConversationsScript(query = QUERY): string {
  return agySqliteScript(`${AGY_DIR}/conversation_summaries.db`, q(query));
}
/** The rows of the SQL `sql` (a shell word; given on stdin, so of any length) from the SQLite file `db` (a shell word)
 * as JSON, the way the summaries index is read: sqlite3 first, then Python (not macOS's stub), each waiting up to 2 s
 * while agy holds the database busy; "[]" without the file, "none" when neither can read it. */
export function agySqliteScript(db: string, sql: string): string {
  const python = `import json, sqlite3, sys
c = sqlite3.connect('file:' + sys.argv[1] + '?mode=ro', uri=True, timeout=2)
cur = c.execute(sys.stdin.read())
names = [d[0] for d in cur.description]
print(json.dumps([dict(zip(names, row)) for row in cur]))`;
  return `db=${db}
if [ ! -f "$db" ]; then printf '[]'
elif command -v sqlite3 >/dev/null 2>&1 && printf '%s;\\n' ${sql} | sqlite3 -json -cmd '.timeout 2000' "$db" 2>/dev/null; then :
elif command -v python3 >/dev/null 2>&1 && [ "$(uname -s)" != Darwin ] && printf '%s;\\n' ${sql} | python3 -c ${q(python)} "$db" 2>/dev/null; then :
else printf 'none'; fi`;
}

/** The index's times ("2026-12-08 18:02:11.750734516+00:00") as ISO strings. */
function summaryTime(value: unknown): string | undefined {
  if (typeof value !== 'string') return;
  const time = Date.parse(value.replace(' ', 'T').replace(/(\.\d{3})\d+/, '$1').replace(/\+00:00$/, 'Z'));
  return Number.isFinite(time) ? new Date(time).toISOString() : undefined;
}

/** A subagent of a conversation as the summaries index lists it (its own conversation, `parent_conversation_id` set). */
export interface AgySubagent { id: string; agentName: string; status: string; killed: boolean; updatedAt?: string; steps: number }
/** The subagents a conversation launched (invoke_subagent), newest first. */
export function agySubagentsScript(conversation: string): string {
  if (!UUID.test(conversation)) throw new Error('Invalid agy conversation id');
  return agyConversationsScript(`select conversation_id, agent_name, status, killed, last_modified_time, step_count from conversation_summaries
where parent_conversation_id = '${conversation.toLowerCase()}' order by last_modified_time desc limit 200`);
}
export function parseAgySubagents(text: string): AgySubagent[] | undefined {
  const trimmed = text.trim();
  if (trimmed === 'none') return undefined;
  let rows: unknown;
  try { rows = JSON.parse(trimmed || '[]'); } catch { return undefined; }
  if (!Array.isArray(rows)) return undefined;
  return rows.flatMap(row => {
    const item = row && typeof row === 'object' ? row as Record<string, unknown> : {};
    if (typeof item.conversation_id !== 'string' || !UUID.test(item.conversation_id)) return [];
    const updatedAt = summaryTime(item.last_modified_time);
    return [{ id: item.conversation_id.toLowerCase(), agentName: String(item.agent_name ?? '').slice(0, 160), status: String(item.status ?? ''),
      killed: item.killed === 1 || item.killed === true || item.killed === '1', steps: Number(item.step_count) || 0, ...(updatedAt && { updatedAt }) }];
  });
}

function folderOf(uri: unknown): string | undefined {
  if (typeof uri !== 'string' || !uri.startsWith('file://')) return;
  try { return decodeURIComponent(uri.slice(7)).replace(/\/+$/, '') || '/'; } catch { return; }
}
export function parseAgyConversations(text: string): AgyConversation[] | undefined {
  const trimmed = text.trim();
  if (trimmed === 'none') return undefined;
  let rows: unknown;
  try { rows = JSON.parse(trimmed || '[]'); } catch { return undefined; }
  if (!Array.isArray(rows)) return undefined;
  return rows.flatMap(row => {
    const item = row && typeof row === 'object' ? row as Record<string, unknown> : {};
    if (typeof item.conversation_id !== 'string' || !UUID.test(item.conversation_id)) return [];
    let uris: unknown = [];
    try { uris = JSON.parse(String(item.workspace_uris ?? '[]')); } catch { /* no folders */ }
    const updatedAt = summaryTime(item.last_modified_time);
    return [{ id: item.conversation_id.toLowerCase(), title: String(item.title ?? '').trim(), preview: String(item.preview ?? '').trim(),
      steps: Number(item.step_count) || 0, ...(updatedAt && { updatedAt }),
      folders: Array.isArray(uris) ? uris.flatMap(uri => folderOf(uri) ?? []) : [], status: String(item.status ?? '') }];
  });
}

/** The transcript of a conversation, as a shell word ("$HOME/…"). */
export function agyTranscriptPath(conversationId: string): string {
  if (!UUID.test(conversationId)) throw new Error('Invalid agy conversation id');
  return `${AGY_DIR}/brain/${conversationId.toLowerCase()}/.system_generated/logs/transcript.jsonl`;
}
/** The untruncated sibling transcript agy writes alongside transcript.jsonl. */
export function agyFullTranscriptPath(conversationId: string): string {
  if (!UUID.test(conversationId)) throw new Error('Invalid agy conversation id');
  return `${AGY_DIR}/brain/${conversationId.toLowerCase()}/.system_generated/logs/transcript_full.jsonl`;
}

/** Where agy's transcripts stand, for the sidebar's unread markers (sidebar-receipts.ts): each one's inode and
 * size and, read from `after` (a line end the user has seen), where the newest finished reply ends (a done
 * PLANNER_RESPONSE line without tool calls). One "<id> <inode> <size> <completed or ->" row per transcript. */
export function agyReplyProgressScript(entries: { conversation: string; after?: number }[]): string {
  const rows = entries.filter(entry => UUID.test(entry.conversation)).map(({ conversation, after }) => {
    const from = after !== undefined && Number.isSafeInteger(after) && after >= 0 ? after : -1;
    return `lectern_progress ${conversation.toLowerCase()} ${from}`;
  });
  if (!rows.length) return ':';
  return `lectern_progress() {
  f=${AGY_DIR}/brain/$1/.system_generated/logs/transcript.jsonl
  [ -f "$f" ] || return 0
  set -- "$1" "$2" "$(ls -diL "$f" 2>/dev/null | awk '{print $1}')" "$(wc -c < "$f" | tr -d ' ')"
  done=-
  if [ "$2" -ge 0 ] && [ "$2" -lt "$4" ]; then
    if [ "$2" -gt 0 ]; then s=$(($2 - 1)); else s=0; fi
    done=$(tail -c +$((s + 1)) "$f" | LC_ALL=C awk -v o="$s" -v skip="$([ "$2" -gt 0 ] && echo 1 || echo 0)" ${q(REPLY_AWK)})
  fi
  printf '%s %s %s %s\\n' "$1" "$3" "$4" "$done"
}
${rows.join('\n')}`;
}
const REPLY_AWK = `NR == 1 && skip { o += length($0) + 1; next }
{ e = o + length($0) + 1
  if (index($0, "\\"type\\":\\"PLANNER_RESPONSE\\"") && index($0, "\\"status\\":\\"DONE\\"") && !index($0, "\\"tool_calls\\":[")) last = e
  o = e }
END { if (last) print last; else print "-" }`;
export interface AgyReplyProgress { inode: string; size: number; completedThrough?: number }
export function parseAgyReplyProgress(text: string): Map<string, AgyReplyProgress> {
  const out = new Map<string, AgyReplyProgress>();
  for (const line of text.split('\n')) {
    const [id, inode, size, done] = line.trim().split(' ');
    if (!id || !UUID.test(id) || !/^\d+$/.test(inode ?? '') || !/^\d+$/.test(size ?? '')) continue;
    out.set(id, { inode: inode!, size: +size!, ...(/^\d+$/.test(done ?? '') && { completedThrough: Math.min(+done!, +size!) }) });
  }
  return out;
}

/** "发现会话" for Antigravity CLI: the folders agy's conversations worked in, from its summaries index (top-level
 * conversations only, newest 2000), with how many and the latest time each. `exists`: the folders still there. */
export function agyHistoryProjects(conversations: AgyConversation[], exists: (folder: string) => boolean): HistoryScan {
  const projects = new Map<string, HistoryProject>();
  for (const conversation of conversations) {
    for (const cwd of new Set(conversation.folders)) {
      const project = projects.get(cwd) ?? { cwd, sessionCount: 0, exists: exists(cwd) };
      project.sessionCount++;
      if (conversation.updatedAt && (!project.latestAt || conversation.updatedAt > project.latestAt)) project.latestAt = conversation.updatedAt;
      projects.set(cwd, project);
    }
  }
  return { projects: [...projects.values()].sort((a, b) => (b.latestAt ?? '').localeCompare(a.latestAt ?? '') || a.cwd.localeCompare(b.cwd)),
    scannedFiles: conversations.length, skippedFiles: conversations.filter(conversation => !conversation.folders.length).length,
    truncated: conversations.length >= 2000, claudeDir: '~/.gemini/antigravity-cli' };
}
/** Prints one 1/0 per folder (a directory there or not), in order. */
export function foldersExistScript(folders: string[]): string {
  return folders.map(folder => `if [ -d ${q(folder)} ]; then printf 1; else printf 0; fi`).join('\n') || ':';
}
