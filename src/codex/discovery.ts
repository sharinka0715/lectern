import type { HistoryProject, HistoryScan } from '../shared/types';
import { quoteShell as q } from '../backend/transport';
import { CLI_INFO } from '../shared/cli-kinds';
import { agySqliteScript } from '../agy/discovery';

/**
 * Where Codex CLI (0.177.3) keeps its conversations on the target, and the tmux panes Lectern runs it in
 * (research/storage.md §1, §3, §4). A thread's rollouts are `sessions/YYYY/MM/DD/rollout-<local time>-<thread>.jsonl`
 * (a rewind adds `…-<thread>_<rollout>.jsonl`, whose name's time is later; a file idle for a week may be `.jsonl.zst`);
 * the threads list is state_5.sqlite's `threads` (what `codex resume` lists), with session_index.jsonl's names as a
 * fallback. Lectern starts Codex with `--no-daemon`, so the process in the pane is the one writing its rollout.
 */

/** Codex's home on the target, as a shell word. */
export const CODEX_HOME = '"${CODEX_HOME:-$HOME/.codex}"';
/** Its state database (CODEX_SQLITE_HOME moves it; the config's sqlite_home is not read). */
export const CODEX_STATE_DB = '"${CODEX_SQLITE_HOME:-${CODEX_HOME:-$HOME/.codex}}/state_5.sqlite"';
export const CODEX_SESSION_PREFIX = CLI_INFO.codex.sessionPrefix!;
const SEP = '|~lectern~|';
/** Pane options: the id Lectern shows the conversation under (a new chat's own id), the thread Codex runs there (its
 * status line names it), the folder it started in, and whether it runs with full access. */
export const PANE_SESSION = '@lectern_codex_session';
export const PANE_THREAD = '@lectern_codex_thread';
export const PANE_CWD = '@lectern_codex_cwd';
export const PANE_BYPASS = '@lectern_codex_bypass';
/** Custom model_auto_compact_token_limit Lectern passed with `-c` when starting this pane. */
export const PANE_COMPACT = '@lectern_codex_compact';
// The title last: Codex sets it (its activity, the thread's name), which may hold anything.
const PANE_FORMAT = ['#{pane_id}', '#{pane_pid}', '#{pane_current_path}', '#{session_name}', '#{pane_current_command}', '#{pane_dead}',
  `#{${PANE_SESSION}}`, `#{${PANE_THREAD}}`, `#{${PANE_CWD}}`, '#{pane_width}', '#{pane_height}', '#{cursor_x}', '#{cursor_y}', '#{cursor_flag}',
  `#{${PANE_BYPASS}}`, `#{${PANE_COMPACT}}`, '#{pane_title}'].join(SEP);

export interface CodexPane {
  id: string; pid: number; cwd: string; sessionName: string; command: string; dead: boolean;
  /** The id Lectern lists the pane's conversation under. */
  sessionId?: string;
  /** The Codex thread in the pane, once known. */
  threadId?: string;
  boundCwd?: string;
  width: number; height: number; cursorX: number; cursorY: number; cursorVisible: boolean;
  /** Started with --dangerously-bypass-approvals-and-sandbox. */
  bypass: boolean;
  /** Started with -c model_auto_compact_token_limit=<tokens> from Settings → Session. */
  compactLimit?: number;
  /** The terminal title Codex sets (a spinner while it works, "[ ! ] Action Required" while it waits). */
  title: string;
}

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function codexPaneProbe(tmux: (...args: string[]) => string): string {
  return `{ ${tmux('list-panes', '-a', '-F', PANE_FORMAT)} 2>/dev/null || true; } | awk -F '[|]~lectern~[|]' '$4 ~ /^${CODEX_SESSION_PREFIX}/'`;
}
export function parseCodexPanes(text: string): CodexPane[] {
  return text.split('\n').flatMap(line => {
    const parts = line.split(SEP);
    if (parts.length < 17 || !/^%\d+$/.test(parts[0])) return [];
    const [id, pid, cwd, sessionName, command, dead, session, thread, boundCwd, width, height, cursorX, cursorY, cursorFlag, bypass, compact] = parts;
    const compactLimit = /^\d+$/.test(compact) && +compact > 0 ? +compact : undefined;
    return [{ id, pid: +pid, cwd, sessionName, command, dead: dead === '1',
      ...(UUID.test(session) && { sessionId: session.toLowerCase() }), ...(UUID.test(thread) && { threadId: thread.toLowerCase() }),
      ...(boundCwd && { boundCwd }), width: +width, height: +height, cursorX: +cursorX, cursorY: +cursorY, cursorVisible: cursorFlag === '1',
      bypass: bypass === '1', ...(compactLimit && { compactLimit }), title: parts.slice(16).join(SEP) }];
  });
}
/** Codex runs as the pane's process (the launch shell execs it; npm's launcher execs the native binary where Node can,
 * else runs it as its child, the pane's command then being node). */
export const codexAlive = (pane: CodexPane) => !pane.dead && /(?:^|\/)(?:codex|node)$/.test(pane.command);

/** A thread as the threads list gives it. `rollout`: its current file as recorded (it may exist only as `.zst`). */
export interface CodexThread {
  id: string; cwd: string; title: string; titleSource?: 'ai' | 'prompt'; updatedAt?: string; rollout?: string;
}
const COLUMNS = 'id, rollout_path, cwd, name, title, preview, first_user_message, updated_at_ms, recency_at_ms';
/** What `codex resume` lists (app-server thread/list: not archived, not an attached side chat, with a preview), but
 * every source (exec, the editor extension) and no subagent, automatic reviewer or side chat thread (user's choice,
 * 2026-12-12). `folders`: only those started there. */
export function codexThreadsQuery(folders?: readonly string[]): string {
  const sql = (value: string) => `'${value.replace(/'/g, "''")}'`;
  return `select ${COLUMNS} from threads where archived = 0 and attached_thread_parent_id is null
and coalesce(thread_source, '') not in ('subagent', 'guardian_review', 'tui_side_chat') and coalesce(source, '') not like '%subagent%'
and coalesce(preview, '') <> ''${folders ? ` and cwd in (${folders.map(sql).join(', ') || "''"})` : ''}
order by coalesce(recency_at_ms, updated_at_ms) desc limit 2000`;
}
/** The threads as JSON rows: sqlite3, then Python (agySqliteScript); without the database, or when neither reads it,
 * the rollouts' first lines and session_index.jsonl (FALLBACK_MARK, codexScanScript). */
export function codexThreadsScript(folders?: readonly string[]): string {
  return `if [ -f ${CODEX_STATE_DB} ]; then lectern_threads=$(${agySqliteScript(CODEX_STATE_DB, q(codexThreadsQuery(folders)))}); else lectern_threads=none; fi
case "$lectern_threads" in (none) ${codexScanScript()} ;; (*) printf '%s' "$lectern_threads" ;; esac`;
}
const FALLBACK_MARK = 'lectern-codex-scan 1';
/** Without the database: each rollout's path, mtime and the start of its first line (session_meta: id, cwd, source come
 * before the long instructions), then session_index.jsonl's end (names, the newest last). */
export function codexScanScript(): string {
  return `printf '%s\\n' ${q(FALLBACK_MARK)}
h=${CODEX_HOME}
find -L "$h/sessions" -maxdepth 6 -type f \\( -name 'rollout-*.jsonl' -o -name 'rollout-*.jsonl.zst' \\) 2>/dev/null | head -n 5000 | while IFS= read -r f; do
  m=$(stat -Lc %Y "$f" 2>/dev/null || stat -Lf %m "$f" 2>/dev/null)
  case "$f" in
    (*.zst) command -v zstd >/dev/null 2>&1 || continue; l=$(zstd -dcq "$f" 2>/dev/null | head -c 2048 | head -n 1) ;;
    (*) l=$(head -c 2048 "$f" | head -n 1) ;;
  esac
  printf 'F\\t%s\\t%s\\n%s\\n' "$f" "$m" "$l"
done
printf 'I\\n'
[ -f "$h/session_index.jsonl" ] && tail -c 2097152 "$h/session_index.jsonl"
:`;
}

const object = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const msTime = (value: unknown): string | undefined => {
  const ms = typeof value === 'number' ? value : typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : NaN;
  return Number.isFinite(ms) && ms > 0 ? new Date(ms).toISOString() : undefined;
};
const firstLine = (value: unknown) => typeof value === 'string' ? value.replace(/\s+/gu, ' ').trim() : '';
/** A JSON string field of a (possibly cut) JSON line. */
function field(line: string, key: string): string | undefined {
  const match = new RegExp(`"${key}":"((?:[^"\\\\]|\\\\.)*)"`).exec(line);
  if (!match) return;
  try { return JSON.parse(`"${match[1]}"`) as string; } catch { return; }
}

/** The threads script's reply: the database's rows, or the scan's (undefined: neither could be read). */
export function parseCodexThreads(text: string): CodexThread[] | undefined {
  const trimmed = text.trim();
  if (trimmed.startsWith(FALLBACK_MARK)) return parseCodexScan(trimmed.slice(FALLBACK_MARK.length));
  let rows: unknown;
  try { rows = JSON.parse(trimmed || '[]'); } catch { return undefined; }
  if (!Array.isArray(rows)) return undefined;
  return rows.flatMap(row => {
    const item = object(row), id = typeof item.id === 'string' ? item.id : '';
    if (!UUID.test(id) || typeof item.cwd !== 'string') return [];
    const name = firstLine(item.name), said = firstLine(item.title) || firstLine(item.preview) || firstLine(item.first_user_message);
    const updatedAt = msTime(item.recency_at_ms) ?? msTime(item.updated_at_ms);
    return [{ id: id.toLowerCase(), cwd: item.cwd.replace(/\/+$/, '') || '/', title: name || said, ...(name ? { titleSource: 'ai' as const } : said ? { titleSource: 'prompt' as const } : {}),
      ...(updatedAt && { updatedAt }), ...(typeof item.rollout_path === 'string' && item.rollout_path.startsWith('/') && { rollout: item.rollout_path }) }];
  });
}
/** The fallback: one thread per id (its newest file), named from session_index.jsonl. */
function parseCodexScan(text: string): CodexThread[] {
  const [files = '', index = ''] = text.split(/\nI\n/u);
  const names = new Map<string, string>();
  for (const line of index.split('\n')) {
    try { const entry = object(JSON.parse(line)); if (typeof entry.id === 'string' && typeof entry.thread_name === 'string') names.set(entry.id.toLowerCase(), firstLine(entry.thread_name)); }
    catch { /* a cut first line */ }
  }
  const threads = new Map<string, CodexThread & { name: string }>();
  const rows = files.split('\n');
  for (let i = 0; i < rows.length; i++) {
    const match = /^F\t(\/.*)\t(\d*)$/.exec(rows[i]);
    if (!match) continue;
    const head = rows[i + 1] ?? '';
    i++;
    if (!head.includes('"type":"session_meta"')) continue;
    const id = field(head, 'id'), cwd = field(head, 'cwd'), kind = field(head, 'thread_source') ?? '';
    if (!id || !UUID.test(id) || !cwd || /"source":\{"subagent"/.test(head) || ['subagent', 'guardian_review', 'tui_side_chat'].includes(kind)) continue;
    const updatedAt = match[2] ? new Date(Number(match[2]) * 1000).toISOString() : undefined;
    const name = match[1].replace(/^.*\//, '').replace(/\.zst$/, '');
    const known = threads.get(id.toLowerCase());
    // The newest file of the thread (a rewind's is named later) is its current one.
    if (known && known.name > name) continue;
    const title = names.get(id.toLowerCase()) ?? '';
    threads.set(id.toLowerCase(), { id: id.toLowerCase(), cwd: cwd.replace(/\/+$/, '') || '/', title, ...(title && { titleSource: 'ai' as const }),
      ...(updatedAt && { updatedAt }), rollout: match[1], name });
  }
  return [...threads.values()].map(({ name: _name, ...thread }) => thread).sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''));
}

/** The newest file of a thread (shell word `$1` the id) under sessions/ and archived_sessions/: the plain `.jsonl` over
 * the same name's `.zst`. Prints its path, or nothing. */
export const CODEX_FIND_ROLLOUT = `lectern_rollout() {
  find -L "$lectern_home/sessions" "$lectern_home/archived_sessions" -maxdepth 6 -type f \\( -name "rollout-*-$1.jsonl" -o -name "rollout-*-$1.jsonl.zst" -o -name "rollout-*-$1_*.jsonl" -o -name "rollout-*-$1_*.jsonl.zst" \\) 2>/dev/null |
    awk '{ n = $0; sub(/^.*\\//, "", n); z = sub(/\\.zst$/, "", n); print n "\\t" (z ? 0 : 1) "\\t" $0 }' | LC_ALL=C sort | tail -n 1 | cut -f 3-
}
lectern_home=${CODEX_HOME}`;
/** A rollout file by its rollout id (an earlier segment of a thread's history: history_base names it). */
export const CODEX_FIND_SEGMENT = `lectern_segment() {
  find -L "$lectern_home/sessions" "$lectern_home/archived_sessions" -maxdepth 6 -type f \\( -name "rollout-*-$1.jsonl" -o -name "rollout-*_$1.jsonl" -o -name "rollout-*-$1.jsonl.zst" -o -name "rollout-*_$1.jsonl.zst" \\) 2>/dev/null |
    awk '{ z = ($0 ~ /\\.zst$/); print (z ? 0 : 1) "\\t" $0 }' | LC_ALL=C sort | tail -n 1 | cut -f 2-
}`;

/** "发现会话" for Codex CLI: the folders its threads started in, with how many and the latest time each. */
export function codexHistoryProjects(threads: CodexThread[], exists: (folder: string) => boolean, scanned: number): HistoryScan {
  const projects = new Map<string, HistoryProject>();
  for (const thread of threads) {
    const project = projects.get(thread.cwd) ?? { cwd: thread.cwd, sessionCount: 0, exists: exists(thread.cwd) };
    project.sessionCount++;
    if (thread.updatedAt && (!project.latestAt || thread.updatedAt > project.latestAt)) project.latestAt = thread.updatedAt;
    projects.set(thread.cwd, project);
  }
  return { projects: [...projects.values()].sort((a, b) => (b.latestAt ?? '').localeCompare(a.latestAt ?? '') || a.cwd.localeCompare(b.cwd)),
    scannedFiles: scanned, skippedFiles: 0, truncated: threads.length >= 2000, claudeDir: '~/.codex' };
}

/** The rollout files a pane's Codex process (its pid and every process under it: npm's launcher runs the native binary
 * as its child) holds open, one path a line. Codex keeps its thread's rollout open to append to it, so this names the
 * pane's own thread even when the status line cut its id short (a narrow pane, an older status line order). Linux reads
 * /proc, macOS lsof. */
export function codexOpenRolloutsScript(pid: number): string {
  if (!Number.isInteger(pid) || pid <= 0) return ':';
  return `lectern_pids=$(ps -A -o pid= -o ppid= 2>/dev/null | awk -v root=${pid} '{ parent[$1] = $2 }
  END { keep[root] = 1; more = 1; while (more) { more = 0; for (c in parent) if (!(c in keep) && (parent[c] in keep)) { keep[c] = 1; more = 1 } } for (p in keep) print p }')
[ -n "$lectern_pids" ] || lectern_pids=${pid}
for lectern_pid in $lectern_pids; do
  if [ -d "/proc/$lectern_pid/fd" ]; then
    for lectern_fd in /proc/"$lectern_pid"/fd/*; do readlink "$lectern_fd" 2>/dev/null; done
  elif command -v lsof >/dev/null 2>&1; then
    lsof -nP -a -p "$lectern_pid" -Fn 2>/dev/null | sed -n 's/^n//p'
  fi
done | grep '/rollout-[^/]*\\.jsonl$' | LC_ALL=C sort -u
:`;
}
const OPEN_ROLLOUT = /\/rollout-[^/]*-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:_[0-9a-f-]{36})?\.jsonl$/iu;
/** The threads of the open rollout files (codexOpenRolloutsScript), each once. */
export function parseOpenRollouts(text: string): string[] {
  return [...new Set(text.split('\n').flatMap(line => { const match = OPEN_ROLLOUT.exec(line.trim()); return match ? [match[1].toLowerCase()] : []; }))];
}
/** The pane's thread among the threads its process holds open: the one the status line's cut id starts (`prefix`), or
 * with no id on screen the only one. Never a guess: two candidates (a subagent's rollout, two ids with the same start)
 * name none. */
export function pickOpenThread(threads: readonly string[], prefix?: string): string | undefined {
  const start = prefix?.toLowerCase();
  const candidates = start ? threads.filter(thread => thread.startsWith(start)) : threads;
  return candidates.length === 1 ? candidates[0] : undefined;
}
