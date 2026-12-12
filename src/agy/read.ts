import { parseStepTimes, stepEndsScript, type StepTime } from './step-times';
/**
 * Reading an agy transcript by byte position, like Claude Code's JSONL: the live read goes on from
 * the last complete line; the first read takes the file's end (whole lines), older pages the bytes
 * before it. Lines are translated (transcript.ts) only once complete.
 */
export const TAIL_BYTES = 2 * 1024 * 1024;
export const LIVE_BYTES = 1024 * 1024;

export interface AgyCursor { inode: string; offset: number }

/** Prints "inode size start count\n", `count` bytes from start (at most `max`; a first read, with no cursor or a
 * stale one, the whole of the last `tail` bytes: up to the file's end, so that it shows the newest turns at once) and, with `index`, one
 * "offset step type calls" row for each line before start (AGY_INDEX_AWK) and their state (linesBefore); or "missing\n". A
 * first read always has them: a stale cursor (another file under the path, or one shorter than the cursor) too, which used
 * to read the tail without them (its lines then had no parents and its tool results no calls). With `ends`: then a line
 * "@ends" and when the replies that end a turn in those bytes ended (step-times.ts), from the line that starts at
 * `ends.from` when the read goes on from the cursor (the line it had read part of), and of the steps `ends.steps` (read
 * before when their end was not known yet). */
export function transcriptWindowScript(path: string, cursor: AgyCursor | undefined, max = LIVE_BYTES, tail = TAIL_BYTES, index = !cursor,
  ends?: { conversation: string; from?: number; steps?: readonly number[] }): string {
  const inode = cursor ? cursor.inode.replace(/[^0-9]/g, '') : '';
  const from = cursor && ends?.from !== undefined && ends.from <= cursor.offset ? Math.max(0, Math.floor(ends.from)) : undefined;
  return `f=${path}
if [ -f "$f" ]; then
  ino=$(ls -di "$f" 2>/dev/null | awk '{print $1}')
  size=$(wc -c < "$f" | tr -d ' ')
  start=${cursor ? cursor.offset : -1}; limit=${max}; first=${index ? 1 : 0}
  if [ "$ino" != ${inode ? `'${inode}'` : "''"} ] || [ "$start" -lt 0 ] || [ "$start" -gt "$size" ]; then
    start=$(( size > ${tail} ? size - ${tail} : 0 )); limit=${Math.max(max, tail)}; first=1
  fi
  count=$(( size - start )); [ "$count" -gt "$limit" ] && count=$limit
  printf '%s %s %s %s\n' "$ino" "$size" "$start" "$count"
  if [ "$count" -gt 0 ]; then tail -c +$((start + 1)) "$f" | head -c "$count"; fi
  if [ "$first" = 1 ]; then ${linesBefore('$start')}; fi
  ${ends ? `printf '\\n@ends\\n'; efrom=$start
  ${from !== undefined ? `[ "$start" = '${cursor!.offset}' ] && efrom=${from}` : ':'}
  ${stepEndsScript(ends.conversation, 'tail -c +$((efrom + 1)) "$f" | head -c $((start + count - efrom))', ends.steps)}` : ':'}
else printf 'missing\n'; fi`;
}
const shellQuote = (text: string) => `'${text.replace(/'/g, `'"'"'`)}'`;
/**
 * What the lines of "$f" before byte `start` (a shell expression) leave to the lines after it, printed after a window:
 * their index rows (AGY_INDEX_AWK), then "@state" and their state rows (AGY_STATE_AWK). The line `start` falls in is
 * read to its end: agy writes a step's tool calls last, after its content and thinking, where a long line is long (cut
 * before its calls, the index counted none, and their results after the cut answered nothing).
 */
/** `start`: a number or an unquoted variable (dash takes no quotes inside $((…))). */
export function linesBefore(start: string): string {
  const lines = `{ head -c ${start} "$f"; tail -c +$((${start} + 1)) "$f" | head -n 1; }`;
  return `if [ ${start} -gt 0 ]; then ${lines} | LC_ALL=C awk -v limit=${start} ${shellQuote(`${AGY_INDEX_AWK}\n${AGY_STATE_AWK}`)}; fi`;
}
/** One row per line: its byte offset, step_index, type and the number of tool calls (top-level keys come
 * before the content, tool_calls last; escaped JSON in arguments never matches). */
export const AGY_INDEX_AWK = `BEGIN { o = 0 }
{ s = ""; t = ""; n = 0
  if (match($0, /"step_index":[0-9]+/)) s = substr($0, RSTART + 13, RLENGTH - 13)
  if (match($0, /"type":"[A-Z_]+"/)) t = substr($0, RSTART + 8, RLENGTH - 9)
  i = index($0, "\\"tool_calls\\":[")
  if (i > 0) { rest = substr($0, i); n = gsub(/[{]"name":"/, "", rest) }
  if (s != "" && (limit == "" || o < limit + 0)) print o, s, t, n
  o += length($0) + 1 }`;

/** The lines before a window whose effect outlives them (before `limit` when given), each as a step of their own
 * (translated by transcript.ts primeTopology): the last 4 that set, name again or end a goal ("G": the step's index,
 * type, status and source, then its content onwards, at most 16 KB), and the last 32 replies calling run_command or
 * schedule ("T": the index, then the calls onwards, at most 4 KB), whose tasks a later notice names by number only, and
 * the last step ("L": its index and whether it is a typed /compact, which makes a checkpoint right after it the user's).
 * Printed at the end, after "@state", it runs after AGY_INDEX_AWK in the same awk (linesBefore). */
export const AGY_STATE_AWK = String.raw`function key(name,   v) {
  v = ""; if (match($0, "\"" name "\":\"[A-Z_]+\"")) v = substr($0, RSTART + length(name) + 4, RLENGTH - length(name) - 5); return v }
BEGIN { at = 0; ng = 0; nt = 0; ls = "" }
{ if (limit == "" || at < limit + 0) {
    sx = ""; if (match($0, /"step_index":[0-9]+/)) sx = substr($0, RSTART + 13, RLENGTH - 13)
    ty = key("type")
    if (sx != "") { ls = sx; lc = ty == "USER_INPUT" && key("source") == "USER_EXPLICIT" && match($0, /"content":"<USER_REQUEST>\\n\/compact(\\[nrt]| |")/) }
    if (sx != "" && (ty == "USER_INPUT" && index($0, "\"content\":\"<USER_REQUEST>\\n/goal") || ty == "SYSTEM_MESSAGE" && index($0, "Stop hook blocked termination") || ty == "PLANNER_RESPONSE" && index($0, "<!-- GOAL_"))) {
      ix = index($0, "\"content\":"); rs = ix ? substr($0, ix) : ""
      if (rs != "" && length(rs) <= 16384) { g[ng % 4] = "G {\"step_index\":" sx ",\"type\":\"" ty "\",\"status\":\"" key("status") "\",\"source\":\"" key("source") "\"," rs; ng++ } }
    if (sx != "" && ty == "PLANNER_RESPONSE") { ix = index($0, "\"tool_calls\":[")
      if (ix) { rs = substr($0, ix); if (length(rs) <= 4096 && (index(rs, "{\"name\":\"run_command\"") || index(rs, "{\"name\":\"schedule\""))) { c[nt % 32] = "T {\"step_index\":" sx "," rs; nt++ } } } }
  at += length($0) + 1 }
END { print ""; print "@state"; for (j = (ng > 4 ? ng - 4 : 0); j < ng; j++) print g[j % 4]; for (j = (nt > 32 ? nt - 32 : 0); j < nt; j++) print c[j % 32]
  if (ls != "") print "L {\"step_index\":" ls ",\"compact\":" (lc ? "true" : "false") "}" }`;
/** One of AGY_STATE_AWK's rows: a step (as JSON) of the lines before a window that sets the goal or names tasks, or the
 * last one (`{ step_index, compact }`). */
export interface AgyStateRow { kind: 'goal' | 'tasks' | 'last'; json: string }

/** `times`: the end times read along (transcriptWindowScript's `ends`), unless the database could not be read. */
export interface TranscriptWindow { missing: boolean; inode: string; size: number; start: number; data: Buffer; index: { offset: number; step: number; type: string; calls: number }[];
  state: AgyStateRow[]; times?: Map<number, StepTime> }
export function decodeWindow(output: Buffer): TranscriptWindow {
  const newline = output.indexOf(10);
  const header = output.subarray(0, newline < 0 ? output.length : newline).toString('ascii').trim();
  if (header === 'missing' || newline < 0) return { missing: true, inode: '', size: 0, start: 0, data: Buffer.alloc(0), index: [], state: [] };
  const [inode, size, start, count] = header.split(' ');
  if (![inode, size, start, count].every(value => /^\d+$/.test(value ?? ''))) throw new Error('Unreadable agy transcript window');
  const data = output.subarray(newline + 1, newline + 1 + +count), rest = output.subarray(newline + 1 + +count);
  const marker = rest.indexOf('\n@ends\n'), times = marker < 0 ? undefined : parseStepTimes(rest.subarray(marker + 7).toString('utf8'));
  const before = marker < 0 ? rest : rest.subarray(0, marker), at = before.indexOf('\n@state\n');
  const state = at < 0 ? [] : before.subarray(at + 8).toString('utf8').split('\n').flatMap((row): AgyStateRow[] =>
    /^[GTL] \{/.test(row) ? [{ kind: row[0] === 'G' ? 'goal' : row[0] === 'T' ? 'tasks' : 'last', json: row.slice(2) }] : []);
  const index = (at < 0 ? before : before.subarray(0, at)).toString('ascii').split('\n').flatMap(row => {
    const [offset, step, type, calls] = row.trim().split(' ');
    return /^\d+$/.test(offset ?? '') && /^\d+$/.test(step ?? '') ? [{ offset: +offset, step: +step, type: type ?? '', calls: +(calls ?? 0) || 0 }] : [];
  });
  return { missing: false, inode, size: +size, start: +start, data, index, state, ...(times && { times }) };
}

/** The complete lines of a chunk that starts at file offset `at`, each with its own offset. A first read from
 * the middle of the file drops the partial line it starts in. */
export function completeLines(data: Buffer, fromLineStart: boolean, at = 0): { lines: { text: string; offset: number }[]; skipped: number; consumed: number } {
  let begin = 0;
  if (!fromLineStart) {
    const first = data.indexOf(10);
    if (first < 0) return { lines: [], skipped: data.length, consumed: data.length };
    begin = first + 1;
  }
  const lines: { text: string; offset: number }[] = [];
  let from = begin;
  for (let end = data.indexOf(10, from); end >= 0; from = end + 1, end = data.indexOf(10, from)) lines.push({ text: data.subarray(from, end).toString('utf8'), offset: at + from });
  return { lines, skipped: begin, consumed: from };
}
