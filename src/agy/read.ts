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
 * "offset step type calls" row for each line before start (AGY_INDEX_AWK); or "missing\n". With `ends`: then a line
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
  start=${cursor ? cursor.offset : -1}; limit=${max}
  if [ "$ino" != ${inode ? `'${inode}'` : "''"} ] || [ "$start" -lt 0 ] || [ "$start" -gt "$size" ]; then
    start=$(( size > ${tail} ? size - ${tail} : 0 )); limit=${Math.max(max, tail)}
  fi
  count=$(( size - start )); [ "$count" -gt "$limit" ] && count=$limit
  printf '%s %s %s %s\n' "$ino" "$size" "$start" "$count"
  if [ "$count" -gt 0 ]; then tail -c +$((start + 1)) "$f" | head -c "$count"; fi
  ${index ? `if [ "$start" -gt 0 ]; then head -c "$start" "$f" | LC_ALL=C awk ${shellQuote(AGY_INDEX_AWK)}; fi` : ':'}
  ${ends ? `printf '\\n@ends\\n'; efrom=$start
  ${from !== undefined ? `[ "$start" = '${cursor!.offset}' ] && efrom=${from}` : ':'}
  ${stepEndsScript(ends.conversation, 'tail -c +$((efrom + 1)) "$f" | head -c $((start + count - efrom))', ends.steps)}` : ':'}
else printf 'missing\n'; fi`;
}
const shellQuote = (text: string) => `'${text.replace(/'/g, `'"'"'`)}'`;
/** One row per line: its byte offset, step_index, type and the number of tool calls (top-level keys come
 * before the content, tool_calls last; escaped JSON in arguments never matches). */
export const AGY_INDEX_AWK = `BEGIN { o = 0 }
{ s = ""; t = ""; n = 0
  if (match($0, /"step_index":[0-9]+/)) s = substr($0, RSTART + 13, RLENGTH - 13)
  if (match($0, /"type":"[A-Z_]+"/)) t = substr($0, RSTART + 8, RLENGTH - 9)
  i = index($0, "\\"tool_calls\\":[")
  if (i > 0) { rest = substr($0, i); n = gsub(/[{]"name":"/, "", rest) }
  if (s != "") print o, s, t, n
  o += length($0) + 1 }`;

/** `times`: the end times read along (transcriptWindowScript's `ends`), unless the database could not be read. */
export interface TranscriptWindow { missing: boolean; inode: string; size: number; start: number; data: Buffer; index: { offset: number; step: number; type: string; calls: number }[];
  times?: Map<number, StepTime> }
export function decodeWindow(output: Buffer): TranscriptWindow {
  const newline = output.indexOf(10);
  const header = output.subarray(0, newline < 0 ? output.length : newline).toString('ascii').trim();
  if (header === 'missing' || newline < 0) return { missing: true, inode: '', size: 0, start: 0, data: Buffer.alloc(0), index: [] };
  const [inode, size, start, count] = header.split(' ');
  if (![inode, size, start, count].every(value => /^\d+$/.test(value ?? ''))) throw new Error('Unreadable agy transcript window');
  const data = output.subarray(newline + 1, newline + 1 + +count), rest = output.subarray(newline + 1 + +count);
  const marker = rest.indexOf('\n@ends\n'), times = marker < 0 ? undefined : parseStepTimes(rest.subarray(marker + 7).toString('utf8'));
  const index = (marker < 0 ? rest : rest.subarray(0, marker)).toString('ascii').split('\n').flatMap(row => {
    const [offset, step, type, calls] = row.trim().split(' ');
    return /^\d+$/.test(offset ?? '') && /^\d+$/.test(step ?? '') ? [{ offset: +offset, step: +step, type: type ?? '', calls: +(calls ?? 0) || 0 }] : [];
  });
  return { missing: false, inode, size: +size, start: +start, data, index, ...(times && { times }) };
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
