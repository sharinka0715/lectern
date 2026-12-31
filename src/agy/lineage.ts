import { quoteShell as q } from '../backend/transport';
import { agySqliteScript, agyTranscriptPath } from './discovery';
import { byteRange, decodeWindow, linesBefore, type AgyStateRow, type TranscriptWindow } from './read';
import { agyDatabasePath, perlOr, protobufFields, stepEndsScript, type StepTime } from './step-times';
import { AgyTopology, lineOffset, primeTopology, type LineMeta } from './transcript';

/**
 * Antigravity CLI's `/fork` copies `conversations/<orig>.db` (its `steps` table, and records the ancestor chain in
 * `parent_references`) into `conversations/<fork>.db`, but does NOT copy `brain/<orig>/.system_generated/logs/transcript.jsonl`:
 * the fork's own JSONL is missing until a message is sent in the fork, and then starts at `parent_step_index + 1`.
 *
 * Each row of `parent_references` (ordered by `idx ASC`, protobuf field 5 = 2 for fork) names an ancestor conversation
 * (field 6, UUID) and the inclusive `step_index` where the fork branched off (field 2). Because a parent conversation
 * may keep chatting or even rewind after the fork, we pin each ancestor to the exact byte prefix `[0, endByte)` ending
 * at the step matching `<fork>.db`'s copied `steps` creation timestamp (±1 s). That yields an immutable ordered chain
 * of segments `[ancestor_0, ..., ancestor_k, current]` with logical byte offsets across segments.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FORK_REF_TYPE = 2;
/** How many steps at and below each parent's `endStep` to read from `<fork>.db` as timestamp anchors (in case `endStep` itself was omitted from the parent's JSONL). */
const ANCHOR_STEPS = 4;

/** One ancestor reference from `conversations/<id>.db`'s `parent_references` table. */
export interface AgyForkParent {
  conversation: string;
  /** Inclusive `step_index` in `conversation` where the fork branched off. */
  endStep: number;
}

/** One segment of an agy conversation's lineage (oldest first; the last is the conversation itself). */
export interface AgySegment {
  conversation: string;
  /** Byte prefix `[0, endByte)` of an ancestor's transcript.jsonl belonging to the fork (undefined for the current segment). */
  endByte?: number;
  /** Inode of an ancestor's transcript.jsonl at resolution time. */
  inode?: string;
  /** Inclusive max `step_index` of an ancestor segment. */
  endStep?: number;
  /** Where byte 0 of this segment starts in the combined logical byte stream. */
  logicalStart: number;
  /** Line index of `[0, endByte)` of an ancestor segment (used to prime AgyTopology and cross-segment turnIndex). */
  index?: LineMeta[];
  /** State rows (goal, task names, last step) of `[0, endByte)` of an ancestor segment. */
  state?: AgyStateRow[];
}

export interface AgyLineage {
  segments: AgySegment[];
}

/** A single-segment lineage for a non-fork conversation. */
export const singleAgyLineage = (conversation: string): AgyLineage => ({
  segments: [{ conversation: conversation.toLowerCase(), logicalStart: 0 }],
});

/** SQLite query reading `parent_references` from `conversations/<conversation>.db`. Prints `none` when the DB does not
 * exist yet so a freshly forked conversation is never permanently cached as a non-fork before its DB flushes. */
export function agyParentRefsScript(conversation: string): string {
  const db = agyDatabasePath(conversation);
  return `if [ ! -f ${db} ]; then printf 'none'; else\n${agySqliteScript(db, q('select idx, hex(data) as d from parent_references order by idx'))}\nfi`;
}

/** Parses `agyParentRefsScript`'s output into ordered fork ancestors; returns undefined when the DB could not be read. */
export function parseAgyParentRefs(text: string, selfConversation?: string): AgyForkParent[] | undefined {
  const trimmed = text.trim();
  if (trimmed === 'none') return undefined;
  let rows: unknown;
  try { rows = JSON.parse(trimmed || '[]'); } catch { return undefined; }
  if (!Array.isArray(rows)) return undefined;
  const ordered = rows
    .filter((row): row is Record<string, unknown> => !!row && typeof row === 'object')
    .sort((a, b) => (Number(a.idx) || 0) - (Number(b.idx) || 0));
  const self = selfConversation?.toLowerCase();
  const seen = new Set<string>();
  const out: AgyForkParent[] = [];
  for (const row of ordered) {
    if (typeof row.d !== 'string' || !/^(?:[0-9a-f]{2})+$/i.test(row.d)) continue;
    let fields: Map<number, number | Uint8Array>;
    try {
      fields = new Map<number, number | Uint8Array>();
      for (const [field, value] of protobufFields(Buffer.from(row.d, 'hex'))) if (!fields.has(field)) fields.set(field, value);
    } catch { continue; }
    if (fields.get(5) !== FORK_REF_TYPE) continue;
    const endStep = fields.get(2), rawConv = fields.get(6);
    if (typeof endStep !== 'number' || !Number.isSafeInteger(endStep) || endStep < 0 || !(rawConv instanceof Uint8Array)) continue;
    const conversation = Buffer.from(rawConv).toString('utf8').trim().toLowerCase();
    if (!UUID.test(conversation) || conversation === self) continue;
    // agy also records a fork-type row in parent_references on every in-conversation rewind, so an ancestor that
    // rewound before being forked appears consecutively (e.g. A@250, A@254, A@3190). Collapse consecutive rows for
    // the same ancestor to the last one (the actual branch point), while still skipping non-consecutive repeats
    // (A -> B -> A) as cycles.
    const prev = out.at(-1);
    if (prev?.conversation === conversation) {
      prev.endStep = endStep;
      continue;
    }
    if (seen.has(conversation)) continue;
    seen.add(conversation);
    out.push({ conversation, endStep });
  }
  return out;
}

/** Queries `<fork>.db`'s `steps` table for the creation timestamps of candidate anchor steps at/below each parent's `endStep`. */
export function agyStepAnchorScript(conversation: string, parents: readonly AgyForkParent[]): string {
  const steps = new Set<number>();
  for (const parent of parents) {
    for (let s = Math.max(0, parent.endStep - ANCHOR_STEPS + 1); s <= parent.endStep; s++) steps.add(s);
  }
  const list = [...steps].sort((a, b) => a - b);
  if (!list.length) return "printf '[]'";
  return agySqliteScript(agyDatabasePath(conversation), q(`select idx, hex(metadata) as m from steps where idx in (${list.join(',')})`));
}

/** Formats `<fork>.db` anchor timestamps for `AGY_SEGMENT_END_AWK` / `AGY_SEGMENT_END_PERL` (UTC second prefixes ±1 s). */
function segmentAnchors(endStep: number, times: ReadonlyMap<number, StepTime> | undefined): { targets: string; maxStamp: string } {
  if (!times?.size) return { targets: '', maxStamp: '' };
  const pairs: string[] = [];
  let maxSec = -1;
  for (let s = endStep; s >= Math.max(0, endStep - ANCHOR_STEPS + 1); s--) {
    const created = times.get(s)?.created;
    if (created === undefined || !Number.isFinite(created)) continue;
    const sec = Math.floor(created / 1000);
    if (sec > maxSec) maxSec = sec;
    const stamps = [sec - 1, sec, sec + 1].map(v => new Date(v * 1000).toISOString().slice(0, 19));
    pairs.push(`${s}:${stamps.join(',')}`);
  }
  return { targets: pairs.join(';'), maxStamp: maxSec >= 0 ? new Date((maxSec + 1) * 1000).toISOString().slice(0, 19) : '' };
}

/** Finds the exact byte end of an ancestor's prefix in its `transcript.jsonl` (POSIX awk). */
export const AGY_SEGMENT_END_AWK = `BEGIN {
  o = 0; best_step = -1; best_end = 0; fallback_end = 0
  n = split(TARGETS, pairs, ";")
  for (i = 1; i <= n; i++) {
    colon = index(pairs[i], ":")
    if (colon <= 1) continue
    st = substr(pairs[i], 1, colon - 1) + 0
    k = split(substr(pairs[i], colon + 1), stamps, ",")
    for (j = 1; j <= k; j++) if (stamps[j] != "") allow[st SUBSEP stamps[j]] = 1
  }
}
{
  len = length($0) + 1
  end = o + len
  if (match($0, /"step_index":[0-9]+/)) {
    s = substr($0, RSTART + 13, RLENGTH - 13) + 0
    c = index($0, "\\"tool_calls\\":[")
    top = c ? substr($0, 1, c - 1) : $0
    ca = ""
    if (match(top, /"created_at":"[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9]/)) {
      ca = substr(top, RSTART + 14, 19)
    }
    if (ca != "" && ((s SUBSEP ca) in allow) && s >= best_step) {
      best_step = s; best_end = end
    }
    if (s <= END_STEP && (MAX_STAMP == "" || ca == "" || ca <= MAX_STAMP)) {
      fallback_end = end
    }
  }
  o = end
}
END { printf "%d\\n", (best_end > 0 ? best_end : fallback_end) }`;

/** Perl equivalent of `AGY_SEGMENT_END_AWK` for macOS targets where BWK awk is slow. */
export const AGY_SEGMENT_END_PERL = String.raw`my ($file, $end_step, $targets, $max_stamp) = @ARGV;
$targets = '' unless defined $targets; $max_stamp = '' unless defined $max_stamp;
my %allow;
for my $pair (split /;/, $targets) {
  my $colon = index($pair, ':');
  next if $colon <= 0;
  my $st = substr($pair, 0, $colon) + 0;
  for my $stamp (split /,/, substr($pair, $colon + 1)) { $allow{"$st\0$stamp"} = 1 if $stamp ne '' }
}
open(my $in, '<', $file) or do { print "0\n"; exit 0 };
binmode $in;
my ($o, $best_step, $best_end, $fallback_end) = (0, -1, 0, 0);
while (my $line = <$in>) {
  my $end = $o + length($line);
  if ($line =~ /"step_index":([0-9]+)/) {
    my $s = $1 + 0;
    my $c = index($line, '"tool_calls":[');
    my $top = $c >= 0 ? substr($line, 0, $c) : $line;
    my $ca = $top =~ /"created_at":"([0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2})/ ? $1 : '';
    if ($ca ne '' && $allow{"$s\0$ca"} && $s >= $best_step) { $best_step = $s; $best_end = $end }
    if ($s <= $end_step && ($max_stamp eq '' || $ca eq '' || $ca le $max_stamp)) { $fallback_end = $end }
  }
  $o = $end;
}
printf "%d\n", ($best_end > 0 ? $best_end : $fallback_end);`;

/** One command resolving every ancestor's inode, exact `endByte`, line index, and `@state` before `endByte`. */
export function agyResolveSegmentsScript(parents: readonly AgyForkParent[], stepTimes: ReadonlyMap<number, StepTime> | undefined, separator: string, perl = false): string {
  return parents.map(parent => {
    const { targets, maxStamp } = segmentAnchors(parent.endStep, stepTimes);
    const awk = `LC_ALL=C awk -v END_STEP=${parent.endStep} -v TARGETS=${q(targets)} -v MAX_STAMP=${q(maxStamp)} ${q(AGY_SEGMENT_END_AWK)} "$f"`;
    const scan = perl ? perlOr(`${q(AGY_SEGMENT_END_PERL)} "$f" ${parent.endStep} ${q(targets)} ${q(maxStamp)}`, awk, '$size') : awk;
    return `f=${agyTranscriptPath(parent.conversation)}
if [ -f "$f" ]; then
  ino=$(ls -diL "$f" 2>/dev/null | awk '{print $1}')
  size=$(wc -c < "$f" | tr -d ' ')
  end=$(${scan})
  case "$end" in (''|*[!0-9]*) end=0 ;; esac
  [ "$end" -gt "$size" ] && end=$size
  printf 'ok %s %s %s\\n' "$ino" "$size" "$end"
  if [ "$end" -gt 0 ]; then ${linesBefore('$end', perl)}; fi
else
  printf 'missing\\n'
fi
printf '%s' ${q(separator)}`;
  }).join('\n');
}

/** Splits `buffer` on occurrences of `separator` without UTF-8 round-tripping. */
export function splitBuffer(buffer: Buffer, separator: string): Buffer[] {
  const needle = Buffer.from(separator, 'utf8'), out: Buffer[] = [];
  for (let from = 0; ;) {
    const at = buffer.indexOf(needle, from);
    if (at < 0) { out.push(buffer.subarray(from)); break; }
    out.push(buffer.subarray(from, at));
    from = at + needle.length;
  }
  return out;
}

/** Parses `agyResolveSegmentsScript`'s output into a resolved `AgyLineage` ending with `conversation`. */
export function parseResolvedSegments(output: Buffer, conversation: string, parents: readonly AgyForkParent[], separator: string): AgyLineage {
  const parts = splitBuffer(output, separator);
  const segments: AgySegment[] = [];
  let logicalStart = 0;
  for (let i = 0; i < parents.length; i++) {
    const part = parts[i];
    if (!part) continue;
    const newline = part.indexOf(10);
    const header = part.subarray(0, newline < 0 ? part.length : newline).toString('ascii').trim().split(' ');
    if (header[0] !== 'ok') continue;
    const [, ino, size, endStr] = header;
    if (!/^\d+$/.test(ino ?? '') || !/^\d+$/.test(size ?? '') || !/^\d+$/.test(endStr ?? '')) continue;
    const endByte = +endStr;
    if (endByte <= 0) continue;
    const decoded = decodeWindow(Buffer.concat([Buffer.from(`${ino} ${size} 0 0\n`), newline < 0 ? Buffer.alloc(0) : part.subarray(newline + 1)]));
    segments.push({ conversation: parents[i].conversation, endByte, inode: ino, endStep: parents[i].endStep, logicalStart,
      index: decoded.index, state: decoded.state });
    logicalStart += endByte;
  }
  segments.push({ conversation: conversation.toLowerCase(), logicalStart });
  return { segments };
}

/** Primes `topology` with an entire ancestor segment's indexed lines and state rows. */
export function primeSegment(topology: AgyTopology, segment: AgySegment) {
  for (const meta of segment.index ?? []) topology.advance(meta, segment.conversation);
  if (segment.state?.length) primeTopology(topology, segment.state);
}

export interface AncestorSlice {
  segmentIndex: number;
  segment: AgySegment;
  start: number;
  end: number;
}

/** Selects which ancestor byte slices to load in the initial read (newest to oldest up to `budget` bytes; returned oldest first). */
export function planAncestorTail(lineage: AgyLineage, budget: number): AncestorSlice[] {
  if (budget <= 0 || lineage.segments.length <= 1) return [];
  const slices: AncestorSlice[] = [];
  let left = budget;
  for (let i = lineage.segments.length - 2; i >= 0 && left > 0; i--) {
    const segment = lineage.segments[i];
    const end = segment.endByte ?? 0;
    if (end <= 0) continue;
    const take = Math.min(end, left);
    slices.unshift({ segmentIndex: i, segment, start: end - take, end });
    left -= take;
  }
  return slices;
}

/** One command reading the planned ancestor slices, their `linesBefore(start)` (when `start > 0`), and reply end times from `<fork>.db`. */
export function agyAncestorTailScript(forkConversation: string, slices: readonly AncestorSlice[], separator: string, perl = false): string {
  return slices.map(({ segment, start, end }) => {
    const count = end - start;
    return `f=${agyTranscriptPath(segment.conversation)}
if [ -f "$f" ]; then
  ino=$(ls -diL "$f" 2>/dev/null | awk '{print $1}')
  size=$(wc -c < "$f" | tr -d ' ')
  if [ "$size" -ge ${end} ]; then
    printf '%s %s %s %s\\n' "$ino" "$size" ${start} ${count}
    ${byteRange(String(start), String(count), perl)}
    ${start > 0 ? linesBefore(String(start), perl) : ':'}
    printf '\\n@ends\\n'
    ${stepEndsScript(forkConversation, byteRange(String(start), String(count), perl), [], perl ? String(count) : undefined)}
  else printf 'missing\\n'; fi
else printf 'missing\\n'; fi
printf '%s' ${q(separator)}`;
  }).join('\n');
}

/** Decodes `agyAncestorTailScript`'s output into one `TranscriptWindow` per slice. */
export function parseAncestorTail(output: Buffer, count: number, separator: string): TranscriptWindow[] {
  const parts = splitBuffer(output, separator);
  return Array.from({ length: count }, (_, i) => decodeWindow(parts[i] ?? Buffer.from('missing\n')));
}

/** Finds the segment and file-local byte position immediately before `logicalBefore` for paging older history. */
export function agyOlderTarget(lineage: AgyLineage, logicalBefore: number): { segmentIndex: number; segment: AgySegment; before: number } | undefined {
  if (logicalBefore <= 0) return;
  for (let i = lineage.segments.length - 1; i >= 0; i--) {
    const segment = lineage.segments[i];
    if (logicalBefore > segment.logicalStart) {
      const local = logicalBefore - segment.logicalStart;
      const before = segment.endByte === undefined ? local : Math.min(local, segment.endByte);
      if (before > 0) return { segmentIndex: i, segment, before };
    }
  }
}

/** Identifies which segment in `lineage` produced record `id` (via `lineId(conversation, offset)`), and its file offset. */
export function findLineInLineage(lineage: AgyLineage, id: string): { segmentIndex: number; conversation: string; offset: number } | undefined {
  for (let i = lineage.segments.length - 1; i >= 0; i--) {
    const conversation = lineage.segments[i].conversation;
    const offset = lineOffset(conversation, id);
    if (offset !== undefined) return { segmentIndex: i, conversation, offset };
  }
}

/** Finds the latest ancestor line before `segmentIndex` whose `step_index < step` (matching `AgyTopology`'s parent rule). */
export function ancestorTipBefore(lineage: AgyLineage, segmentIndex: number, step: number): { segmentIndex: number; offset: number } | undefined {
  if (segmentIndex <= 0 || step <= 0) return;
  const latest = new Map<number, { segmentIndex: number; offset: number }>();
  for (let i = 0; i < segmentIndex; i++) {
    for (const meta of lineage.segments[i].index ?? []) latest.set(meta.step, { segmentIndex: i, offset: meta.offset });
  }
  for (let s = step - 1; s >= 0; s--) {
    const hit = latest.get(s);
    if (hit) return hit;
  }
}
