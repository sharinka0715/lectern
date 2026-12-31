import type { SubagentFile } from '../shared/types';
import { quoteShell as q } from '../backend/transport';
import { CODEX_HOME, CODEX_STATE_DB, UUID } from './discovery';

/**
 * A Codex CLI conversation's subagents (0.177.3; sandbox probes scratch/codex/impl/activity-probe). Each subagent is a
 * thread of its own with its own rollout: state_5.sqlite's `thread_spawn_edges` links it to the thread that spawned it
 * (a subagent can spawn its own), `threads` has its path (/root/<task_name>, multi-agent v2), nickname, role, model and
 * rollout file. The edge's status stays "open" whatever the subagent does, so its state is its own rollout's last turn
 * event: task_started without an end runs, task_complete is done, turn_aborted was stopped (interrupt_agent) or cut when
 * the session's process ended (Lectern runs Codex with --no-daemon: quitting aborts every subagent's turn); Esc in the
 * parent leaves them running. A later task_started (followup_task, send_input) is a resumed run. Without the database
 * (or neither sqlite3 nor Python), the rollouts' first lines name their parent (session_meta parent_thread_id).
 */

const SEP = '\x1f';
/** How much of a subagent's rollout end is read for its last turn event (none there: a turn still writing much). */
const TAIL = 64 * 1024;
/** The newest subagents listed (each poll reads their rollouts' ends). */
const LISTED = 64;
/** The deepest subagent of a subagent listed. */
const DEPTH = 4;

/** A subagent as listed: who spawned it (`parent`; `root` the conversation listed), what Codex calls it, its rollout,
 * and its rollout's last turn event (`last`) and last turn start (`started`). Times are ISO strings. */
export interface CodexSubagentRow {
  root: string; parent: string; id: string; path?: string; nickname?: string; role?: string; model?: string; effort?: string;
  createdAt?: string; file?: string;
  last?: { kind: 'started' | 'complete' | 'aborted'; at: string }; started?: string;
}

const sql = (value: string) => `'${value.replace(/'/g, "''")}'`;
/** The subagents of `roots` and theirs (to DEPTH), newest first, one line each (SEP between fields). */
export function codexSubagentsQuery(roots: readonly string[]): string {
  return `with recursive tree(id, parent, root, depth) as (
  select child_thread_id, parent_thread_id, parent_thread_id, 1 from thread_spawn_edges where parent_thread_id in (${roots.map(sql).join(', ')})
  union all select e.child_thread_id, e.parent_thread_id, tree.root, tree.depth + 1 from thread_spawn_edges e join tree on e.parent_thread_id = tree.id where tree.depth < ${DEPTH})
select 'C', tree.root, tree.parent, tree.id, coalesce(t.agent_path, ''), coalesce(t.agent_nickname, ''), coalesce(t.agent_role, ''), coalesce(t.model, ''),
  coalesce(t.reasoning_effort, ''), coalesce(t.created_at_ms, ''), coalesce(t.rollout_path, '')
from tree left join threads t on t.id = tree.id order by coalesce(t.created_at_ms, 0) desc limit ${LISTED}`;
}

/** The last turn event (and the last turn start) of a rollout's end: the first 160 bytes of each line (its envelope). */
const STATE_AWK = `index($0, "\\"type\\":\\"event_msg\\",\\"payload\\":{\\"type\\":\\"task_started\\"") { last = substr($0, 1, 160); started = last; next }
index($0, "\\"type\\":\\"event_msg\\",\\"payload\\":{\\"type\\":\\"task_complete\\"") || index($0, "\\"type\\":\\"event_msg\\",\\"payload\\":{\\"type\\":\\"turn_aborted\\"") { last = substr($0, 1, 160) }
END { printf "%s\\037%s\\n", last, started }`;

/** Where a listing goes on reading the conversation's rollout for the subagents interrupt_agent stopped (stopsScript). */
export interface StopScan { file: string; inode?: string; from: number }
/** The conversation's rollout `scan.file` from `scan.from` (all of it when it is not the file `scan.inode` names): "Z" and
 * its inode and size, then an "I" line (the agent, the time) for each subagent Codex wrote it stopped (SubAgentActivity
 * `interrupted`, interrupt_agent's: a subagent's own rollout says only `turn_aborted` "interrupted", as when the session's
 * process ends). Only the bytes added since the last listing are read. */
function stopsScript(scan: StopScan): string {
  const inode = (scan.inode ?? '').replace(/[^0-9]/g, '');
  return `lectern_pf=${q(scan.file)}
if [ -f "$lectern_pf" ]; then
  lectern_pi=$(ls -diL "$lectern_pf" 2>/dev/null | awk '{print $1}'); lectern_ps=$(wc -c < "$lectern_pf" | tr -d ' '); lectern_from=${Math.max(0, Math.floor(scan.from))}
  [ "$lectern_pi" = '${inode}' ] && [ "$lectern_ps" -ge "$lectern_from" ] || lectern_from=0
  printf 'Z%s%s%s%s%s%s\\n' "$lectern_sep" "$lectern_pi" "$lectern_sep" "$lectern_ps" "$lectern_sep" "$lectern_from"
  tail -c +$((lectern_from + 1)) "$lectern_pf" | head -c $((lectern_ps - lectern_from)) | LC_ALL=C grep -F '"type":"SubAgentActivity"' | LC_ALL=C grep -F '"kind":"interrupted"' |
    LC_ALL=C sed -n 's/^{"timestamp":"\\([^"]*\\)".*"agent_thread_id":"\\([0-9a-f-]*\\)".*/I \\2 \\1/p'
fi`;
}
/** What stopsScript read: the file's inode and size (the next listing reads on from there) and the stops, oldest first. */
export function parseCodexStops(text: string): { inode: string; size: number; from: number; stops: { agent: string; at: string }[] } | undefined {
  const head = /^Z\x1f(\d+)\x1f(\d+)\x1f(\d+)$/m.exec(text);
  if (!head) return;
  const stops = [...text.matchAll(/^I ([0-9a-f-]{36}) ([0-9T:.Z-]+)$/gm)].map(match => ({ agent: match[1].toLowerCase(), at: match[2] }));
  return { inode: head[1], size: Number(head[2]), from: Number(head[3]), stops };
}

/** One command: the rows (the database's, or the rollouts' first lines without it), then each subagent's last turn
 * event ("E" lines), then (`stops`) the subagents interrupt_agent stopped (stopsScript). `rolloutOf` (`after`): the
 * conversation's rollout name, the scan's start (children are named later). */
export function codexSubagentsScript(roots: readonly string[], after?: string, stops?: StopScan): string {
  const ids = roots.filter(root => UUID.test(root)).map(root => root.toLowerCase());
  if (!ids.length) return ':';
  const python = `import sqlite3, sys
c = sqlite3.connect('file:' + sys.argv[1] + '?mode=ro', uri=True, timeout=2)
for row in c.execute(sys.stdin.read()): print('\\x1f'.join('' if v is None else str(v) for v in row))`;
  const name = after && /^rollout-[\w.:-]+\.jsonl$/.test(after) ? after : '';
  return `lectern_home=${CODEX_HOME}; lectern_db=${CODEX_STATE_DB}; lectern_sep=$(printf '\\037')
lectern_rows=none
if [ -f "$lectern_db" ]; then
  if command -v sqlite3 >/dev/null 2>&1 && lectern_rows=$(printf '%s;\\n' ${q(codexSubagentsQuery(ids))} | sqlite3 -readonly -separator "$lectern_sep" -cmd '.timeout 2000' "$lectern_db" 2>/dev/null); then :
  elif command -v python3 >/dev/null 2>&1 && [ "$(uname -s)" != Darwin ] && lectern_rows=$(printf '%s;\\n' ${q(codexSubagentsQuery(ids))} | python3 -c ${q(python)} "$lectern_db" 2>/dev/null); then :
  else lectern_rows=none; fi
fi
if [ "$lectern_rows" = none ]; then
  lectern_rows=$(find -L "$lectern_home/sessions" -maxdepth 6 -type f -name 'rollout-*.jsonl' 2>/dev/null | awk -v a=${q(name)} '{ n = $0; sub(/^.*\\//, "", n); if (n > a) print n "\\t" $0 }' |
    LC_ALL=C sort | tail -n 400 | cut -f 2- | while IFS= read -r f; do
      l=$(head -c 4096 "$f" | head -n 1)
      case "$l" in (*'"parent_thread_id":"'*) printf 'S%s%s%s%s\\n' "$lectern_sep" "$f" "$lectern_sep" "$l" ;; esac
    done)
fi
printf '%s\\n' "$lectern_rows"
printf '%s\\n' "$lectern_rows" | while IFS="$lectern_sep" read -r k a b c d e; do
  case "$k" in (C) f=$(printf '%s\\n' "$e" | awk -F "$lectern_sep" '{ print $NF }'); i=$c ;; (S) f=$a; i=$(printf '%s' "$b" | sed -n 's/.*"payload":{[^}]*"id":"\\([0-9a-f-]*\\)".*/\\1/p') ;; (*) continue ;; esac
  [ -f "$f" ] || { [ -f "$f.zst" ] && f="$f.zst"; } || continue
  case "$f" in
    (*.zst) command -v zstd >/dev/null 2>&1 || continue; s=$(zstd -dcq "$f" 2>/dev/null | tail -c ${TAIL} | LC_ALL=C awk ${q(STATE_AWK)}) ;;
    (*) s=$(tail -c ${TAIL} "$f" 2>/dev/null | LC_ALL=C awk ${q(STATE_AWK)}) ;;
  esac
  printf 'E%s%s%s%s\\n' "$lectern_sep" "$i" "$lectern_sep" "$s"
done${stops && !stops.file.endsWith('.zst') ? `\n${stopsScript(stops)}` : ''}`;
}

const ms = (value: string | undefined) => value && /^\d+$/.test(value) ? new Date(Number(value)).toISOString() : undefined;
/** A JSON string field of a line's start. */
function field(line: string, key: string): string | undefined {
  const match = new RegExp(`"${key}":"((?:[^"\\\\]|\\\\.)*)"`).exec(line);
  if (!match) return;
  try { return JSON.parse(`"${match[1]}"`) as string; } catch { return; }
}
/** A turn event's envelope ('{"timestamp":"…","ordinal":N,"type":"event_msg","payload":{"type":"task_…"'). */
function event(head: string): CodexSubagentRow['last'] {
  const at = field(head, 'timestamp'), type = /"payload":\{"type":"(task_started|task_complete|turn_aborted)"/.exec(head)?.[1];
  if (!at || !type) return;
  return { kind: type === 'task_started' ? 'started' : type === 'task_complete' ? 'complete' : 'aborted', at };
}

/** codexSubagentsScript's answer (`roots` as asked: the scan's rows are walked down from them). */
export function parseCodexSubagents(text: string, roots: readonly string[]): CodexSubagentRow[] {
  const rows = new Map<string, CodexSubagentRow>(), scanned: CodexSubagentRow[] = [], events = new Map<string, string[]>();
  for (const line of text.split('\n')) {
    const parts = line.split(SEP);
    if (parts[0] === 'C' && parts.length >= 11 && UUID.test(parts[3])) {
      const [, root, parent, id, path, nickname, role, model, effort, created, ...file] = parts;
      rows.set(id.toLowerCase(), { root: root.toLowerCase(), parent: parent.toLowerCase(), id: id.toLowerCase(), ...(path && { path }), ...(nickname && { nickname }),
        ...(role && { role }), ...(model && { model }), ...(effort && { effort }), ...(ms(created) && { createdAt: ms(created) }), ...(file.join(SEP).startsWith('/') && { file: file.join(SEP) }) });
    } else if (parts[0] === 'S' && parts.length >= 3) {
      const head = parts.slice(2).join(SEP), id = field(head, 'id'), parent = field(head, 'parent_thread_id');
      if (!id || !parent || !UUID.test(id) || !UUID.test(parent)) continue;
      scanned.push({ root: '', parent: parent.toLowerCase(), id: id.toLowerCase(), file: parts[1], ...(field(head, 'agent_path') && { path: field(head, 'agent_path') }),
        ...(field(head, 'agent_nickname') && { nickname: field(head, 'agent_nickname') }), ...(field(head, 'agent_role') && { role: field(head, 'agent_role') }),
        ...(field(head, 'timestamp') && { createdAt: field(head, 'timestamp') }) });
    } else if (parts[0] === 'E' && parts.length >= 2 && UUID.test(parts[1])) events.set(parts[1].toLowerCase(), parts.slice(2));
  }
  // The scan: the roots' children, and theirs.
  const wanted = new Set(roots.map(root => root.toLowerCase())), rootOf = new Map([...wanted].map(root => [root, root]));
  for (let depth = 0, grew = true; grew && depth < DEPTH; depth++) {
    grew = false;
    for (const row of scanned) if (!rows.has(row.id) && rootOf.has(row.parent)) { rows.set(row.id, { ...row, root: rootOf.get(row.parent)! }); rootOf.set(row.id, rootOf.get(row.parent)!); grew = true; }
  }
  return [...rows.values()].map(row => {
    const [last = '', started = ''] = events.get(row.id) ?? [];
    const end = event(last), start = event(started);
    return { ...row, ...(end && { last: end }), ...(start && { started: start.at }) };
  }).sort((a, b) => (b.createdAt ?? '').localeCompare(a.createdAt ?? ''));
}

/** A subagent as Lectern's subagent listing has it (core/subagent-status.ts metaState decides its state): done when its
 * last turn completed; stopped when it was aborted while the session's current process ran (`processStart`, ms;
 * `live`), or when the conversation's rollout says interrupt_agent stopped it then (`stops`: those times, stopsScript;
 * after the session closed too); interrupted when the process it ran in is gone (an abort before the current process,
 * or a turn that never ended); running otherwise. A turn started well after it was spawned is a resumed run (`revivedAt`). */
export function codexSubagentFile(row: CodexSubagentRow, context: { live: boolean; processStart?: number; stops?: readonly string[] }): SubagentFile {
  const created = row.createdAt ? Date.parse(row.createdAt) : NaN, started = row.started ? Date.parse(row.started) : NaN;
  const revived = Number.isFinite(started) && Number.isFinite(created) && started > created + 3000 ? row.started : undefined;
  const aborted = row.last?.kind === 'aborted' ? Date.parse(row.last.at) : NaN;
  // Its last run's abort came with an interrupt_agent of it (within its run; the abort follows in milliseconds).
  const since = Number.isFinite(started) ? started : created;
  const asked = Number.isFinite(aborted) && (context.stops ?? []).some(at => { const time = Date.parse(at); return time >= (Number.isFinite(since) ? since : 0) - 1000 && time <= aborted + 10_000; });
  const stopped = asked || Number.isFinite(aborted) && context.live && context.processStart !== undefined && aborted >= context.processStart - 1000;
  const name = row.path?.replace(/^.*\//, '') || row.nickname;
  return { agentId: row.id, ...(row.role && { agentType: row.role }), ...(name && { description: name }), isBuiltIn: false,
    finished: row.last?.kind === 'complete', ...(stopped && { interruptedAt: row.last!.at }), ...(revived && { revivedAt: revived }),
    ...(row.last?.at ?? row.createdAt ? { metaModifiedAt: row.last?.at ?? row.createdAt } : {}), ...(row.createdAt && { startedAt: row.createdAt }),
    ...(row.model && { model: row.model }), ...(row.parent !== row.root && { parentAgentId: row.parent }) };
}
