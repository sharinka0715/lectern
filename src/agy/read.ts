import { MAX_RECORD_BYTES } from '../shared/history-paging';
import { parseStepTimes, perlOr, stepEndsScript, type StepTime } from './step-times';
/**
 * Reading an agy transcript by byte position, like Claude Code's JSONL: the live read goes on from
 * the last complete line; the first read takes the file's end (whole lines), older pages the bytes
 * before it. Lines are translated (transcript.ts) only once complete.
 */
export const TAIL_BYTES = 2 * 1024 * 1024;
export const LIVE_BYTES = 1024 * 1024;

export interface AgyCursor { inode: string; offset: number }
interface WindowEnds { conversation: string; from?: number; steps?: readonly number[] }

/** Prints "inode size start count\n", `count` bytes from start (at most `max`; a first read, with no cursor or a
 * stale one, the whole of the last `tail` bytes: up to the file's end, so that it shows the newest turns at once) and, with `index`, one
 * "offset step type calls" row for each line before start (AGY_INDEX_AWK) and their state (linesBefore); or "missing\n". A
 * first read always has them: a stale cursor (another file under the path, or one shorter than the cursor) too, which used
 * to read the tail without them (its lines then had no parents and its tool results no calls). With `ends`: then a line
 * "@ends" and when the replies that end a turn in those bytes ended (step-times.ts), from the line that starts at
 * `ends.from` when the read goes on from the cursor (the line it had read part of), and of the steps `ends.steps` (read
 * before when their end was not known yet). `perl`: the scans with Perl where the target has it (linesBefore; macOS targets). */
export function transcriptWindowScript(path: string, cursor: AgyCursor | undefined, max = LIVE_BYTES, tail = TAIL_BYTES, index = !cursor,
  ends?: WindowEnds, perl = false): string {
  const inode = cursor ? cursor.inode.replace(/[^0-9]/g, '') : '';
  return `f=${path}
if [ -f "$f" ]; then
  ino=$(ls -diL "$f" 2>/dev/null | awk '{print $1}')
  size=$(wc -c < "$f" | tr -d ' ')
  start=${cursor ? cursor.offset : -1}; limit=${max}; first=${index ? 1 : 0}
  if [ "$ino" != ${inode ? `'${inode}'` : "''"} ] || [ "$start" -lt 0 ] || [ "$start" -gt "$size" ]; then
    start=$(( size > ${tail} ? size - ${tail} : 0 )); limit=${Math.max(max, tail)}; first=1
  fi
  count=$(( size - start )); [ "$count" -gt "$limit" ] && count=$limit
  printf '%s %s %s %s\n' "$ino" "$size" "$start" "$count"
  if [ "$count" -gt 0 ]; then ${byteRange('start', 'count', perl)}; fi
  if [ "$first" = 1 ]; then ${linesBefore('$start', perl)}; fi
  ${ends ? windowStepEnds(ends, cursor, perl) : ':'}
else printf 'missing\n'; fi`;
}
// A partial record can grow for many polls. Scan back to its start only once
// the new bytes contain a newline. Previously unended steps still need a DB lookup.
function windowStepEnds({ conversation, from, steps }: WindowEnds, cursor: AgyCursor | undefined, perl: boolean) {
  const partial = cursor && from !== undefined && from >= 0 && from < cursor.offset && Number.isSafeInteger(from);
  const range = byteRange('efrom', 'ecount', perl);
  const input = steps?.length ? `if [ "$ecount" -gt 0 ]; then ${range}; fi` : range;
  const query = stepEndsScript(conversation, input, steps, perl ? 'ecount' : undefined);
  return `printf '\\n@ends\\n'; efrom=$start; ecount=$count
  ${partial ? `if [ "$first" = 0 ] && [ "$count" -gt 0 ]; then
    if [ $(${byteRange('start', 'count', perl)} | wc -l) -gt 0 ]; then
      efrom=${from}; ecount=$((start + count - efrom))
    else ecount=0; fi
  fi` : ':'}
  ${steps?.length ? query : `if [ "$ecount" -gt 0 ]; then
${query}
else printf '[]'; fi`}`;
}

const shellQuote = (text: string) => `'${text.replace(/'/g, `'"'"'`)}'`;
/**
 * What the lines of "$f" before byte `start` (a shell expression) leave to the lines after it, printed after a window:
 * their index rows (AGY_INDEX_AWK), then "@state" and their state rows (AGY_STATE_AWK). The line `start` falls in is
 * read to its end: agy writes a step's tool calls last, after its content and thinking, where a long line is long (cut
 * before its calls, the index counted none, and their results after the cut answered nothing).
 */
/** `start`: a number or an unquoted variable (dash takes no quotes inside $((…))). `perl`: with Perl where the target has
 * it (AGY_LINES_BEFORE_PERL, reading "$f" itself up to the first line at or after `start`; macOS targets), whatever
 * `start`: awk's input is the line `start` falls in too, however long (only first reads and older pages come here). */
export function linesBefore(start: string, perl = false): string {
  const awk = `{ head -c ${start} "$f"; tail -c +$((${start} + 1)) "$f" | head -n 1; } | LC_ALL=C awk -v limit=${start} ${shellQuote(`${AGY_INDEX_AWK}\n${AGY_STATE_AWK}`)}`;
  return `if [ ${start} -gt 0 ]; then ${perl ? perlOr(`${shellQuote(AGY_LINES_BEFORE_PERL)} "$f" ${start}`, awk) : awk}; fi`;
}
/** `tail -c +$((start + 1)) "$f" | head -c count` in Perl: macOS's tail copies a byte at a time too (about 22 MB/s on
 * the GitHub macOS runner), its head and Perl read in blocks. */
export const AGY_BYTES_PERL = String.raw`my ($file, $start, $count) = @ARGV;
open(my $in, '<', $file) or exit 0;
binmode $in; binmode STDOUT;
seek($in, $start, 0) or exit 0;
while ($count > 0) { my $n = read($in, my $buf, $count < 65536 ? $count : 65536); last unless $n; print $buf; $count -= $n }`;
/** `count` bytes of "$f" from byte `start` (both shell arithmetic, without the $((…))); with `perl` (macOS targets)
 * more than PERL_FROM of them through Perl where the target has it (AGY_BYTES_PERL). */
export function byteRange(start: string, count: string, perl = false): string {
  const tail = `tail -c +$((${start} + 1)) "$f" | head -c $((${count}))`;
  return perl ? perlOr(`${shellQuote(AGY_BYTES_PERL)} "$f" $((${start})) $((${count}))`, tail, count) : tail;
}
/** One row per line: its byte offset, step_index, type and the number of tool calls (top-level keys come
 * before the content, tool_calls last; escaped JSON in arguments never matches). */
export const AGY_INDEX_AWK = `BEGIN { o = 0 }
{ s = ""; t = ""; n = 0
  if (match($0, /"step_index":[0-9]+/)) s = substr($0, RSTART + 13, RLENGTH - 13)
  if (match($0, /"type":"[A-Z_]+"/)) t = substr($0, RSTART + 8, RLENGTH - 9)
  i = index($0, "\\"tool_calls\\":[")
  if (i > 0) { rest = substr($0, i); n = gsub(/[{]"name":"/, "", rest) }
  if (s != "" && (limit == "" || o < limit + 0)) printf "%.0f %s %s %d\\n", o, s, t, n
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
    if (sx != "") {
      if (ty == "PLANNER_RESPONSE" && (index($0, "<!-- GOAL_COMPLETE -->") || index($0, "<!-- GOAL_CANCELLED -->"))) {
        mk = index($0, "<!-- GOAL_CANCELLED -->") > index($0, "<!-- GOAL_COMPLETE -->") ? "<!-- GOAL_CANCELLED -->" : "<!-- GOAL_COMPLETE -->"
        g[ng % 4] = "G {\"step_index\":" sx ",\"type\":\"" ty "\",\"status\":\"" key("status") "\",\"source\":\"" key("source") "\",\"content\":\"" mk "\"}"; ng++
      } else if (ty == "USER_INPUT" && (index($0, "\"content\":\"<USER_REQUEST>\\n/goal") || index($0, "/goal is a [Slash Command]:")) || ty == "SYSTEM_MESSAGE" && index($0, "Stop hook blocked termination")) {
        ix = index($0, "\"content\":"); rs = ix ? substr($0, ix) : ""
        if (rs != "" && length(rs) <= 65536) { g[ng % 4] = "G {\"step_index\":" sx ",\"type\":\"" ty "\",\"status\":\"" key("status") "\",\"source\":\"" key("source") "\"," rs; ng++ } } }
    if (sx != "" && ty == "PLANNER_RESPONSE") { ix = index($0, "\"tool_calls\":[")
      if (ix) { rs = substr($0, ix); if (length(rs) <= 4096 && (index(rs, "{\"name\":\"run_command\"") || index(rs, "{\"name\":\"schedule\""))) { c[nt % 32] = "T {\"step_index\":" sx "," rs; nt++ } } } }
  at += length($0) + 1 }
END { print ""; print "@state"; for (j = (ng > 4 ? ng - 4 : 0); j < ng; j++) print g[j % 4]; for (j = (nt > 32 ? nt - 32 : 0); j < nt; j++) print c[j % 32]
  if (ls != "") print "L {\"step_index\":" ls ",\"compact\":" (lc ? "true" : "false") "}" }`;
/**
 * AGY_INDEX_AWK and AGY_STATE_AWK as one Perl program, for macOS targets (linesBefore's `perl`): the same output, byte
 * for byte (tests/agy-scan-perl.test.ts). macOS's awk (BWK awk 20200816) reads its input a character at a time, about
 * 27 MB/s on the GitHub macOS runner, 15–40 times slower than mawk, gawk or Perl, and these scripts read everything
 * before a window: about 1 s for a 24 MiB conversation there (scripts/probe-agy-read-speed.ts). Bytes, never characters
 * (-C0 and an empty PERL5OPT: a PERL5OPT=-CSD would make lengths count characters). Its arguments: the file ("-": its
 * input) and the limit; it reads the file itself, to the first line at or after the limit.
 */
export const AGY_LINES_BEFORE_PERL = String.raw`my ($file, $limit) = @ARGV; $limit = '' unless defined $limit;
my $in;
if ($file eq '-') { $in = \*STDIN } else { open($in, '<', $file) or open($in, '<', '/dev/null') }
my ($o, $ng, $nt, $ls, $lc, @g, @c) = (0, 0, 0, '', 0);
my %re = map { $_ => qr/"$_":"([A-Z_]+)"/ } qw(type source status);
sub key { my ($line, $name) = @_; return $line =~ $re{$name} ? $1 : '' }
while (my $line = <$in>) {
  last if $limit ne '' && $o >= $limit;
  chomp $line;
  my ($s, $t, $n, $i) = ($line =~ /"step_index":([0-9]+)/ ? $1 : '', key($line, 'type'), 0, index($line, '"tool_calls":['));
  if ($i >= 0) { my $rest = substr($line, $i); $n = () = $rest =~ /\{"name":"/g }
  if ($limit eq '' || $o < $limit) {
    print "$o $s $t $n\n" if $s ne '';
    if ($s ne '') { $ls = $s; $lc = $t eq 'USER_INPUT' && key($line, 'source') eq 'USER_EXPLICIT' && $line =~ /"content":"<USER_REQUEST>\\n\/compact(?:\\[nrt]| |")/ ? 1 : 0 }
    if ($s ne '') {
      if ($t eq 'PLANNER_RESPONSE' && (index($line, '<!-- GOAL_COMPLETE -->') >= 0 || index($line, '<!-- GOAL_CANCELLED -->') >= 0)) {
        my $mk = index($line, '<!-- GOAL_CANCELLED -->') > index($line, '<!-- GOAL_COMPLETE -->') ? '<!-- GOAL_CANCELLED -->' : '<!-- GOAL_COMPLETE -->';
        $g[$ng % 4] = 'G {"step_index":' . $s . ',"type":"' . $t . '","status":"' . key($line, 'status') . '","source":"' . key($line, 'source') . '","content":"' . $mk . '"}'; $ng++
      } elsif ($t eq 'USER_INPUT' && (index($line, '"content":"<USER_REQUEST>\\n/goal') >= 0 || index($line, '/goal is a [Slash Command]:') >= 0) || $t eq 'SYSTEM_MESSAGE' && index($line, 'Stop hook blocked termination') >= 0) {
        my $at = index($line, '"content":');
        my $rs = $at >= 0 ? substr($line, $at) : '';
        if ($rs ne '' && length($rs) <= 65536) { $g[$ng % 4] = 'G {"step_index":' . $s . ',"type":"' . $t . '","status":"' . key($line, 'status') . '","source":"' . key($line, 'source') . '",' . $rs; $ng++ } } }
    if ($s ne '' && $t eq 'PLANNER_RESPONSE' && $i >= 0) {
      my $rs = substr($line, $i);
      if (length($rs) <= 4096 && (index($rs, '{"name":"run_command"') >= 0 || index($rs, '{"name":"schedule"') >= 0)) { $c[$nt % 32] = 'T {"step_index":' . $s . ',' . $rs; $nt++ } } }
  $o += length($line) + 1;
}
print "\n\@state\n";
for (my $j = $ng > 4 ? $ng - 4 : 0; $j < $ng; $j++) { print $g[$j % 4], "\n" }
for (my $j = $nt > 32 ? $nt - 32 : 0; $j < $nt; $j++) { print $c[$j % 32], "\n" }
print 'L {"step_index":' . $ls . ',"compact":' . ($lc ? 'true' : 'false') . "}\n" if $ls ne '';`;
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
  const { lines, skipped, consumed } = scanLines(data, fromLineStart, at, emptyLine, Infinity);
  return { lines, skipped, consumed };
}

function partialHead(partial: PartialLine, tail: Buffer): string {
  if (partial.head !== undefined) return partial.head;
  const chunks: Buffer[] = [];
  for (let node: PartialLine | undefined = partial; node; node = node.before) chunks.unshift(node.bytes);
  chunks.push(tail);
  let need = 160;
  const slices: Buffer[] = [];
  for (const chunk of chunks) {
    if (!chunk.length || need <= 0) continue;
    slices.push(chunk.length <= need ? chunk : chunk.subarray(0, need));
    need -= chunk.length;
  }
  return Buffer.concat(slices).toString('utf8').replace(/[\r\n]/g, ' ');
}

function scanLines(data: Buffer, fromLineStart: boolean, at: number, partial: PartialLine, maxBytes: number) {
  let begin = 0, oversized = 0;
  const oversizedHeads: { text: string; offset: number }[] = [];
  if (!fromLineStart) {
    const first = data.indexOf(10);
    if (first < 0) return { lines: [], skipped: data.length, consumed: data.length, oversized, oversizedHeads };
    if (partial.skipping && partial.head && partial.offset !== undefined) oversizedHeads.push({ text: partial.head, offset: partial.offset });
    begin = first + 1;
  }
  const lines: { text: string; offset: number }[] = [];
  let from = begin;
  for (let end = data.indexOf(10, from); end >= 0; from = end + 1, end = data.indexOf(10, from)) {
    const size = partial.length + end - from;
    if (size > maxBytes) {
      oversized++;
      const head = partial.length ? partialHead(partial, data.subarray(from, Math.min(end, from + 160))) : data.toString('utf8', from, Math.min(end, from + 160));
      oversizedHeads.push({ text: head, offset: at + from - partial.length });
    } else if (!partial.length) lines.push({ text: data.toString('utf8', from, end), offset: at + from });
    else {
      const record = Buffer.allocUnsafe(size);
      for (let node: PartialLine | undefined = partial; node; node = node.before) {
        node.bytes.copy(record, node.length - node.bytes.length);
      }
      data.copy(record, partial.length, from, end);
      lines.push({ text: record.toString('utf8'), offset: at + from - partial.length });
    }
    partial = emptyLine;
  }
  return { lines, skipped: begin, consumed: from, oversized, oversizedHeads };
}

// A live cursor must not keep an entire SSH response alive through a tiny (even empty)
// subarray. Keep owned fragments and assemble a long record only once, at its newline.
export interface PartialLine {
  readonly length: number;
  readonly bytes: Buffer;
  readonly before?: PartialLine;
  readonly skipping?: boolean;
  readonly head?: string;
  readonly offset?: number;
}

export const emptyLine: PartialLine = { length: 0, bytes: Buffer.alloc(0) };
const skippedPrefix: PartialLine = { ...emptyLine, skipping: true };

function fragment(data: Buffer, before?: PartialLine): PartialLine {
  if (!data.length) return before ?? emptyLine;
  // Tiny writes can otherwise cost hundreds of bytes of metadata per byte of
  // payload. Only merge when at least doubling the older fragment and cap copies
  // at 1 KiB. Never mutate an older cursor used for a retry.
  let size = data.length, keep = before;
  while (keep && keep.bytes.length <= size && size + keep.bytes.length <= 1024) {
    size += keep.bytes.length;
    keep = keep.before;
  }
  const bytes = Buffer.allocUnsafeSlow(size);
  let offset = size - data.length;
  data.copy(bytes, offset);
  for (let p = before; p && p !== keep; p = p.before) {
    offset -= p.bytes.length;
    p.bytes.copy(bytes, offset);
  }
  return { length: (keep?.length ?? 0) + size, bytes, before: keep };
}

export function liveLines(data: Buffer, at: number, aligned: boolean, partial = emptyLine, maxBytes = MAX_RECORD_BYTES) {
  const fromStart = !!partial.length || (aligned && !partial.skipping);
  const { lines, skipped, consumed, oversized, oversizedHeads } = scanLines(data, fromStart, at, partial, maxBytes);
  if (!fromStart && data[skipped - 1] !== 10) return { lines, skipped, pending: partial.skipping ? partial : skippedPrefix, oversized, oversizedHeads };

  // Count a bad record once and release all its fragments, even if its newline never arrives.
  const before = !consumed && partial.length ? partial : undefined;
  if ((before?.length ?? 0) + data.length - consumed > maxBytes) {
    const head = before ? partialHead(before, data.subarray(consumed, Math.min(data.length, consumed + 160))) : data.toString('utf8', consumed, Math.min(data.length, consumed + 160));
    const offset = at + consumed - (before?.length ?? 0);
    return { lines, skipped, pending: { ...skippedPrefix, head, offset }, oversized: oversized + 1, oversizedHeads };
  }
  return { lines, skipped, pending: fragment(data.subarray(consumed), before), oversized, oversizedHeads };
}
