import type { JsonRecord } from '../core/jsonl';
import { activityTaskId, SessionActivityStore } from '../core/session-activity';
import { adoptSidechain } from '../core/subagent-records';
import type { SessionActivity } from '../shared/activity';
import type { SubagentShellListing } from '../shared/types';
import { SESSION_UUID } from './native-presence';
import { quoteShell as q } from './transport';

// The background shells a subagent starts are recorded only in its own transcript
// (<project>/<session>/subagents/agent-<id>.jsonl, Claude Code 2.1.300–2.1.340, the main
// transcript has at most their notices): its Bash call (run_in_background, or a foreground call
// moved to the background, without the flag), the result naming the task (`backgroundTaskId`),
// TaskStop calls on it and the notice that ends it, delivered to the subagent (a meta user record
// whose text puts a preamble before one or more <task-notification>s, or a queued_command
// attachment). They run on after the subagent's turn, so every transcript is followed, not only
// running subagents'. The poll scans each transcript once and then only the bytes appended since,
// up to its last complete line, on the target; only the lines about background shells come back.
// Their output goes where the session's own shells write theirs (task-output-files.ts).

const LIST_LIMIT = 400;
/** Most bytes scanned per poll (a session opened with many long transcripts is caught up over a
 * few polls), most bytes of lines sent back per poll, the longest line sent, the longest call kept
 * on the target to pair it with its result in the same read. */
const SCAN_BYTES = 32 * 1024 * 1024, SEND_BYTES = 1024 * 1024, LINE_BYTES = 512 * 1024, KEEP_BYTES = 64 * 1024;
/** Calls looked up per poll: a result moved a foreground call to the background, read before. */
const LOOKUPS = 8;
/** Records kept per subagent (its store is rebuilt from them when a call looked up comes in). */
const RECORDS = 1000;

interface AgentShells { records: { offset: number; record: JsonRecord }[]; store: SessionActivityStore; end: number }
/** What the poll keeps of a session's subagent transcripts to follow their background shells (Backend). */
export interface SubagentShellState {
  /** Each transcript's inode and how far its complete lines were scanned. */
  files: Map<string, { inode: string; offset: number }>;
  /** The checksum of the transcript names last listed: a transcript gone takes its shells along. */
  names?: string;
  agents: Map<string, AgentShells>;
  /** Calls to look up, by tool_use ID: a result named them, the scan never sent them. */
  lookups: Map<string, string>;
  /** Looked up once already (found or not). */
  looked: Set<string>;
  revision: number;
  shells: SessionActivity[];
}
export const subagentShellState = (): SubagentShellState =>
  ({ files: new Map(), agents: new Map(), lookups: new Map(), looked: new Set(), revision: 0, shells: [] });

/** Per transcript: "@<id> <inode> <start> <count>", <count> of its bytes from <start>, a newline. Prints
 * "+<id> <offset> <line>" for the lines about background shells (the call, its result, TaskStop, notices; not
 * the copies of model requests 2.1.340 writes)
 * and "=<id> <inode> <offset>": how far the complete lines were read. A line <count> cuts (still being
 * written, or past this poll's budget) is read next time, as is the rest once `send` bytes went out. A
 * foreground call is kept until the end of the read: sent before its result if that moved it to the background. */
const SCAN_AWK = String.raw`function flush() {
  # One record longer than a whole poll's budget is passed over (it is not about a shell's start or end).
  if (id != "" && long && count >= huge) done = count
  if (id != "") print "=" id " " inode " " (start + done); id = ""
}
function out(at, text) { sent += length(text) + 1; print "+" id " " (start + at) " " text }
substr($0, 1, 1) == "@" { flush(); split(substr($0, 2), h, " "); id = h[1]; inode = h[2]; start = h[3] + 0; count = h[4] + 0; pos = 0; done = 0; stop = 0; long = 0; nb = 0; next }
id == "" || pos >= count { next }
{
  n = length($0); at = pos; pos += n + 1
  if (stop || pos > count) { if (!stop && at == 0) long = 1; stop = 1; next }
  hit = 0; pair = 0
  # 2.1.340's copies of model requests repeat the notices they carried.
  if (index($0, "{\"type\":\"api-request") == 1) { done = pos; next }
  tool = index($0, "\"type\":\"tool_use\"")
  if (tool && (index($0, "\"name\":\"Bash\"") || index($0, "\"name\":\"PowerShell\""))) {
    if (index($0, "\"run_in_background\":true")) hit = 1
    else if (n <= keep && nb < 64) { nb++; calls[nb] = $0; callAt[nb] = at }
  } else if (tool && (index($0, "\"name\":\"TaskStop\"") || index($0, "\"name\":\"KillShell\"") || index($0, "\"name\":\"TaskOutput\""))) hit = 1
  else if (index($0, "\"backgroundTaskId\":\"")) {
    hit = 1
    if (nb && match($0, /"tool_use_id":"[A-Za-z0-9_-]+"/)) {
      key = "\"id\":" substr($0, RSTART + 14, RLENGTH - 14)
      for (i = 1; i <= nb; i++) if (calls[i] != "" && index(calls[i], key)) { pair = i; break }
    }
  } else if (index($0, "<task-notification>") || index($0, "\"task_type\":\"local_bash\"")) hit = 1
  if (!hit || n > line) { done = pos; next }
  if (sent + n + 1 + (pair ? length(calls[pair]) + 1 : 0) > send) { stop = 1; next }
  done = pos
  if (pair) { out(callAt[pair], calls[pair]); calls[pair] = "" }
  out(at, $0)
}
END { flush() }`;

/**
 * One section of the session poll. Lists the session's subagent transcripts (inode, size) with one
 * `stat` per folder, prints their names when they changed ("#<checksum>", "-<id>…"), scans the bytes
 * each gained since the last poll (up to SCAN_BYTES in all, SCAN_AWK) and looks up the calls asked
 * for ("?<id> <tool_use id>", then grep's "<offset>:<line>"). Only names built from the checked
 * session UUID are visited, and only regular files that are not symlinks are read.
 */
export function subagentShellScript(projectDirs: string[], sessionId: string, state: SubagentShellState, bsd: boolean): string {
  if (!SESSION_UUID.test(sessionId)) throw new Error('Invalid subagent session');
  const dirs = [...new Set(projectDirs)].slice(0, 4).map(dir => `${dir}/${sessionId}/subagents`);
  const known = ' ' + [...state.files].map(([id, file]) => `${id}:${file.inode}:${file.offset}`).join(' ') + ' ';
  const lookups = [...state.lookups].slice(0, LOOKUPS).filter(([tool, agent]) => activityTaskId(tool) && activityTaskId(agent));
  const list = (i: number) => `lectern_l${i}=$(cd "$lectern_sd" 2>/dev/null || exit 0
  set -- agent-*.jsonl; [ -e "$1" ] || [ -L "$1" ] || exit 0; [ $# -le ${LIST_LIMIT} ] || shift $(($# - ${LIST_LIMIT}))
  ${bsd ? `stat -f '%N %i %z'` : `stat -c '%n %i %s'`} -- "$@" 2>/dev/null)`;
  const visit = (body: (i: number) => string) => dirs.map((dir, i) => `lectern_sd=${q(dir)}
if [ -d "$lectern_sd" ] && [ ! -L "$lectern_sd" ] && [ ! -L "\${lectern_sd%/*}" ]; then
${body(i)}
fi`).join('\n');
  return `(
lectern_known=${q(known)}; lectern_left=${SCAN_BYTES}; lectern_seen=' '
${dirs.map((_, i) => `lectern_l${i}=`).join('; ')}
${visit(list)}
lectern_names=$(printf '%s\\n' ${dirs.map((_, i) => `"$lectern_l${i}"`).join(' ')} | while read -r lectern_n lectern_rest; do printf '%s\\n' "$lectern_n"; done)
lectern_sum=$(printf '%s' "$lectern_names" | cksum)
printf '#%s\\n' "$lectern_sum"
if [ "$lectern_sum" != ${q(state.names ?? '')} ]; then printf '%s\\n' "$lectern_names" | while read -r lectern_n; do
  lectern_id=\${lectern_n#agent-}; lectern_id=\${lectern_id%.jsonl}; case "$lectern_id" in (''|*[!A-Za-z0-9_-]*) ;; (*) printf '%s\\n' "-$lectern_id";; esac
done; fi
{
${visit(i => `while read -r lectern_n lectern_i lectern_z; do
  lectern_id=\${lectern_n#agent-}; lectern_id=\${lectern_id%.jsonl}; lectern_f="$lectern_sd/$lectern_n"
  case "$lectern_n:$lectern_id" in (agent-*.jsonl:*) ;; (*) continue;; esac
  case "$lectern_id" in (''|*[!A-Za-z0-9_-]*) continue;; esac
  case "$lectern_i:$lectern_z" in (*[!0-9:]*|:*|*:) continue;; esac
  case "$lectern_seen" in (*" $lectern_id "*) continue;; esac
  lectern_seen="$lectern_seen$lectern_id "; lectern_s=0
  case "$lectern_known" in (*" $lectern_id:$lectern_i:"*) lectern_s=\${lectern_known#*" $lectern_id:$lectern_i:"}; lectern_s=\${lectern_s%% *};; esac
  case "$lectern_s" in (''|*[!0-9]*) lectern_s=0;; esac
  [ "$lectern_s" -le "$lectern_z" ] || lectern_s=0
  lectern_c=$((lectern_z - lectern_s)); [ "$lectern_c" -le "$lectern_left" ] || lectern_c=$lectern_left
  [ "$lectern_c" -gt 0 ] && [ -f "$lectern_f" ] && [ ! -L "$lectern_f" ] || continue
  lectern_left=$((lectern_left - lectern_c))
  printf '@%s %s %s %s\\n' "$lectern_id" "$lectern_i" "$lectern_s" "$lectern_c"
  if [ "$lectern_s" -eq 0 ]; then head -c "$lectern_c" "$lectern_f" 2>/dev/null; else tail -c +$((lectern_s + 1)) "$lectern_f" 2>/dev/null | head -c "$lectern_c"; fi
  printf '\\n'
done <<LECTERN_SHELLS
$lectern_l${i}
LECTERN_SHELLS`)}
} | LC_ALL=C awk -v send=${SEND_BYTES} -v line=${LINE_BYTES} -v keep=${KEEP_BYTES} -v huge=${SCAN_BYTES} ${q(SCAN_AWK)}
${lookups.map(([tool, agent]) => `printf '?%s %s\\n' ${q(agent)} ${q(tool)}
${visit(() => `lectern_f="$lectern_sd/agent-"${q(agent + '.jsonl')}
if [ -f "$lectern_f" ] && [ ! -L "$lectern_f" ]; then LC_ALL=C grep -a -b -F -m 1 -e ${q(`"id":"${tool}"`)} "$lectern_f" 2>/dev/null | head -c ${LINE_BYTES + 32}; printf '\\n'; fi`)}`).join('\n')}
)`;
}

const object = (value: unknown): JsonRecord => value && typeof value === 'object' && !Array.isArray(value) ? value as JsonRecord : {};
const blocks = (record: JsonRecord) => { const content = object(record.message).content; return Array.isArray(content) ? content.map(object) : []; };
/** The tool calls a record makes. */
const callIds = (record: JsonRecord) => record.type === 'assistant'
  ? blocks(record).flatMap(b => b.type === 'tool_use' && typeof b.id === 'string' ? [b.id] : []) : [];
/** The calls a result record moved to the background (it names their task). */
const backgroundResults = (record: JsonRecord) => record.type === 'user' && activityTaskId(object(record.toolUseResult).backgroundTaskId)
  ? blocks(record).flatMap(b => b.type === 'tool_result' && activityTaskId(b.tool_use_id) ? [b.tool_use_id] : []) : [];
/** Ended shells kept in the list, newest first (all running ones are). */
const ENDED_SHELLS = 128;

/**
 * Applies one answer of subagentShellScript to `state`: true when the shells changed (`state.shells` and
 * `state.revision` are new). Each subagent's records go through its own SessionActivityStore, in file
 * order: a call looked up later, being older than records already read, rebuilds that store.
 */
export function applySubagentShells(frame: Buffer, state: SubagentShellState, sessionId: string): boolean {
  const added = new Map<string, { offset: number; record: JsonRecord }[]>(), restarted = new Set<string>();
  let names: Set<string> | undefined, lookup: { agent: string; tool: string } | undefined;
  const take = (agent: string, offset: number, json: string) => {
    let record: unknown;
    try { record = JSON.parse(json); } catch { return; }
    const adopted = record && typeof record === 'object' && !Array.isArray(record) ? adoptSidechain(record as JsonRecord, agent) : undefined;
    if (adopted) added.set(agent, [...added.get(agent) ?? [], { offset, record: adopted }]);
  };
  for (const line of frame.toString('utf8').split('\n')) {
    const head = line[0], match = head === '+' ? /^\+([A-Za-z0-9_-]{1,100}) (\d+) (\{.*)$/.exec(line) : undefined;
    if (head === '#') { if (line.slice(1) !== state.names) { state.names = line.slice(1); names = new Set(); } }
    else if (head === '-') { if (names && activityTaskId(line.slice(1))) names.add(line.slice(1)); }
    else if (head === '=') {
      const [id, inode, offset] = line.slice(1).split(' '), previous = state.files.get(id);
      if (!activityTaskId(id) || !/^\d+$/.test(inode ?? '') || !/^\d+$/.test(offset ?? '')) continue;
      // Replaced or cut short: read again from its start, without what was read of it before.
      if (previous && (previous.inode !== inode || Number(offset) < previous.offset)) restarted.add(id);
      state.files.set(id, { inode, offset: Number(offset) });
    } else if (match) take(match[1], Number(match[2]), match[3]);
    else if (head === '?') {
      const [agent, tool] = line.slice(1).split(' ');
      lookup = activityTaskId(agent) && activityTaskId(tool) ? { agent, tool } : undefined;
      if (lookup) { state.lookups.delete(tool); state.looked.add(tool); }
    } else if (lookup && line) {
      const found = /^(\d+):(\{.*)$/.exec(line);
      if (found) { take(lookup.agent, Number(found[1]), found[2]); lookup = undefined; }
    }
  }
  while (state.looked.size > 1024) state.looked.delete(state.looked.values().next().value!);
  let changed = false;
  // A transcript gone takes its shells along.
  if (names) for (const id of new Set([...state.files.keys(), ...state.agents.keys()])) {
    if (names.has(id)) continue;
    state.files.delete(id);
    changed = state.agents.delete(id) || changed;
  }
  for (const id of restarted) changed = state.agents.delete(id) || changed;
  for (const [agent, records] of added) {
    let entry = state.agents.get(agent);
    if (!entry) state.agents.set(agent, entry = { records: [], store: new SessionActivityStore(sessionId), end: -1 });
    const seen = new Set(entry.records.map(item => item.offset));
    const fresh = records.filter(item => !seen.has(item.offset) && seen.add(item.offset)).sort((a, b) => a.offset - b.offset);
    if (!fresh.length) continue;
    changed = true;
    entry.records.push(...fresh);
    if (fresh[0].offset > entry.end) entry.store.ingest(fresh.map(item => item.record));
    else {
      // A call looked up: older than records already read. Again in file order.
      entry.records.sort((a, b) => a.offset - b.offset);
      entry.store = new SessionActivityStore(sessionId);
      entry.store.ingest(entry.records.map(item => item.record));
    }
    entry.end = Math.max(entry.end, fresh.at(-1)!.offset);
    if (entry.records.length > RECORDS) entry.records.splice(0, entry.records.length - RECORDS);
    const calls = new Set(entry.records.flatMap(item => callIds(item.record)));
    for (const { record } of fresh) for (const tool of backgroundResults(record)) {
      if (!calls.has(tool) && !state.looked.has(tool)) state.lookups.set(tool, agent);
    }
  }
  if (!changed) return false;
  const all = [...state.agents].flatMap(([agent, { store }]) => store.snapshot(true)
    .filter(item => item.kind === 'shell' && item.background === true).map(item => ({ ...item, subagent: { id: agent } })));
  const ended = all.filter(item => item.status !== 'running').sort((a, b) => (b.startedAt ?? '').localeCompare(a.startedAt ?? '')).slice(0, ENDED_SHELLS);
  const shells = [...all.filter(item => item.status === 'running'), ...ended];
  if (JSON.stringify(shells) === JSON.stringify(state.shells)) return false;
  state.shells = shells;
  state.revision++;
  return true;
}

/** What the poll returns of `state`. */
export const subagentShellListing = (state: SubagentShellState): SubagentShellListing => ({ revision: state.revision, shells: state.shells });
