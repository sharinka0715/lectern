import { quoteShell as q } from '../backend/transport';
import { AGY_DIR, agySqliteScript } from './discovery';
import type { AgyStep } from './transcript';

/**
 * When agy's steps ended. The transcript has only when each step started (`created_at`, whole seconds); agy's own
 * database of the conversation (`conversations/<id>.db`, SQLite, table `steps`, one row per step index of the current
 * branch: a rewind replaces the rows from there) keeps each step's metadata as protobuf, where field 1 is when the step
 * was created and field 7 when it completed (8: when it last changed, the same for a reply), each a Timestamp
 * { 1: seconds, 2: nanos }. agy 1.5.27 writes them before the transcript line.
 *
 * The query rides along each transcript read (read.ts): the replies in the lines read that end a turn (no tool call
 * left) or were interrupted, by step index; a row counts only when its creation is the line's `created_at` (a rewound
 * line's index names another step now). Without sqlite3 or Python, or an unreadable file: no end times.
 */
export interface StepTime { created: number; ended?: number }

function varint(bytes: Uint8Array, at: number): [number, number] {
  let value = 0, scale = 1;
  for (;;) {
    if (at >= bytes.length) throw new Error('truncated varint');
    const byte = bytes[at++];
    value += (byte & 0x7f) * scale;
    if (byte < 0x80) return [value, at];
    scale *= 128;
    if (scale > 2 ** 63) throw new Error('varint too long');
  }
}
/** The top-level fields of a protobuf message in order, repeated ones each: varints as numbers, length-delimited ones as bytes. */
export function protobufFields(bytes: Uint8Array): [number, number | Uint8Array][] {
  const out: [number, number | Uint8Array][] = [];
  for (let at = 0; at < bytes.length;) {
    const [key, next] = varint(bytes, at);
    const field = Math.floor(key / 8), wire = key % 8;
    let value: number | Uint8Array;
    at = next;
    if (wire === 0) [value, at] = varint(bytes, at);
    else if (wire === 1 || wire === 5) { value = bytes.subarray(at, at + (wire === 1 ? 8 : 4)); at += wire === 1 ? 8 : 4; }
    else if (wire === 2) { const [length, start] = varint(bytes, at); value = bytes.subarray(start, start + length); at = start + length; }
    else throw new Error(`protobuf wire type ${wire}`);
    if (at > bytes.length) throw new Error('truncated field');
    out.push([field, value]);
  }
  return out;
}
/** The top-level fields of a protobuf message, the first of each. */
function fields(bytes: Uint8Array): Map<number, number | Uint8Array> {
  const out = new Map<number, number | Uint8Array>();
  for (const [field, value] of protobufFields(bytes)) if (!out.has(field)) out.set(field, value);
  return out;
}
/** A Timestamp field as milliseconds since the epoch. */
function timestamp(value: number | Uint8Array | undefined): number | undefined {
  if (!(value instanceof Uint8Array)) return;
  const parts = fields(value), seconds = parts.get(1), nanos = parts.get(2) ?? 0;
  return typeof seconds === 'number' && typeof nanos === 'number' && seconds > 0 ? seconds * 1000 + Math.floor(nanos / 1e6) : undefined;
}

/** A step's times from its metadata (hex, as SQLite's hex() prints it): created, and ended once it completed. */
export function stepTime(hex: string): StepTime | undefined {
  if (!/^(?:[0-9a-f]{2})+$/i.test(hex)) return;
  try {
    const meta = fields(Buffer.from(hex, 'hex'));
    const created = timestamp(meta.get(1)), ended = timestamp(meta.get(7)) ?? timestamp(meta.get(8));
    return created === undefined ? undefined : { created, ...(ended !== undefined && ended >= created && { ended }) };
  } catch { return; }
}

/** A background step's creation and final update times (hex metadata): field 7 is when it went into the background,
 * while field 8 is written only once the task finishes or is cancelled. */
export function stepUpdated(hex: string): { created: number; updated?: number } | undefined {
  if (!/^(?:[0-9a-f]{2})+$/i.test(hex)) return;
  try {
    const meta = fields(Buffer.from(hex, 'hex'));
    const created = timestamp(meta.get(1)), updated = timestamp(meta.get(8));
    return created === undefined ? undefined : { created, ...(updated !== undefined && updated >= created && { updated }) };
  } catch { return; }
}

/** The query's JSON rows ({ idx, m: hex(metadata) }) by step index; undefined when the database could not be read
 * ("none": neither sqlite3 nor Python; or output that is no such rows). */
export function parseStepTimes(text: string): Map<number, StepTime> | undefined {
  const trimmed = text.trim();
  if (trimmed === 'none') return;
  let rows: unknown;
  try { rows = JSON.parse(trimmed || '[]'); } catch { return; }
  if (!Array.isArray(rows)) return;
  const times = new Map<number, StepTime>();
  for (const row of rows) {
    const item = row && typeof row === 'object' ? row as Record<string, unknown> : {};
    const index = Number(item.idx), time = typeof item.m === 'string' ? stepTime(item.m) : undefined;
    if (Number.isSafeInteger(index) && index >= 0 && time) times.set(index, time);
  }
  return times;
}

/** When the step of this transcript line ended (ISO), if the database row at its index is this step: created when the
 * line says, to the second (a rewind reuses indices; the database keeps only the current branch, and a step that took
 * an index over was created well after: a rewind takes the menu and a new prompt). A second either way, in case the
 * two times are read apart across a second's turn. */
export function stepEnd(times: ReadonlyMap<number, StepTime> | undefined, step: Pick<AgyStep, 'step_index' | 'created_at'>): string | undefined {
  const time = times?.get(step.step_index), created = Date.parse(step.created_at ?? '');
  if (!time?.ended || !Number.isFinite(created) || Math.abs(Math.floor(time.created / 1000) * 1000 - created) > 1000) return;
  return new Date(time.ended).toISOString();
}

/** agy's database of a conversation, as a shell word. */
export function agyDatabasePath(conversation: string): string {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(conversation)) throw new Error('Invalid agy conversation id');
  return `${AGY_DIR}/conversations/${conversation.toLowerCase()}.db`;
}

/** Over transcript lines: the query for the rows of the replies that end a turn (DONE without a tool call) or were
 * interrupted (CANCELED) and of the compactions (CHECKPOINT: how long they took), by step index, and the steps in EXTRA ("3,7": read before with no end yet); nothing without
 * one. Many of them (an old page of a long conversation): the range from the first to the last instead of a list.
 * Top-level keys come before the content (as AGY_INDEX_AWK). */
export const STEP_ENDS_AWK = `
function add(s) {
  if (s in seen) return
  seen[s] = 1; list = list (n++ ? "," : "") s
  if (n == 1 || s < lo) lo = s
  if (n == 1 || s > hi) hi = s
}
{
  if (!match($0, /"type":"[A-Z_]+"/)) next
  t = substr($0, RSTART + 8, RLENGTH - 9)
  if (t != "PLANNER_RESPONSE" && t != "CHECKPOINT") next
  if (!match($0, /"step_index":[0-9]+/)) next
  s = substr($0, RSTART + 13, RLENGTH - 13) + 0
  if (t == "CHECKPOINT") { add(s); next }
  st = match($0, /"status":"[A-Z_]+"/) ? substr($0, RSTART + 10, RLENGTH - 11) : ""
  if (st != "CANCELED" && (st != "DONE" || index($0, "\\"tool_calls\\":[{"))) next
  add(s)
}
END {
  k = split(EXTRA, more, ",")
  for (j = 1; j <= k; j++) if (more[j] ~ /^[0-9]+$/) add(more[j] + 0)
  if (n) printf "select idx, hex(metadata) as m from steps where %s", (n > 4000 ? "idx between " lo " and " hi : "idx in (" list ")") }`;

/** STEP_ENDS_AWK in Perl (EXTRA its argument), for macOS targets: the same output (read.ts AGY_LINES_BEFORE_PERL). */
export const STEP_ENDS_PERL = String.raw`my $extra = shift @ARGV; $extra = '' unless defined $extra;
my (%seen, @list, $lo, $hi); my $n = 0;
sub add { my $s = shift; return if $seen{$s}++; push @list, $s; $n++; $lo = $s if $n == 1 || $s < $lo; $hi = $s if $n == 1 || $s > $hi }
while (my $line = <STDIN>) {
  chomp $line;
  next unless $line =~ /"type":"([A-Z_]+)"/;
  my $t = $1;
  next if $t ne 'PLANNER_RESPONSE' && $t ne 'CHECKPOINT';
  next unless $line =~ /"step_index":([0-9]+)/;
  my $s = $1 + 0;
  if ($t eq 'CHECKPOINT') { add($s); next }
  my $st = $line =~ /"status":"([A-Z_]+)"/ ? $1 : '';
  next if $st ne 'CANCELED' && ($st ne 'DONE' || index($line, '"tool_calls":[{') >= 0);
  add($s);
}
for my $more (split /,/, $extra) { add($more + 0) if $more =~ /^[0-9]+$/ }
printf 'select idx, hex(metadata) as m from steps where %s', $n > 4000 ? "idx between $lo and $hi" : 'idx in (' . join(',', @list) . ')' if $n;`;

/** From how many bytes a macOS target reads with Perl: below it, Perl's start (about 10 ms there) costs more than awk
 * and tail take (about 40 ns a byte; scripts/probe-agy-read-speed.ts). */
export const PERL_FROM = 256 * 1024;
/** `perl` (a quoted program and its arguments) where the target has Perl and the read is `bytes` (shell arithmetic, if
 * given) over PERL_FROM, else `awk` (a command): the scans of a whole window or everything before it
 * (AGY_LINES_BEFORE_PERL, STEP_ENDS_PERL) on macOS targets, whose awk is slow. Bytes, whatever PERL_UNICODE or PERL5OPT say. */
export function perlOr(perl: string, awk: string, bytes?: string): string {
  const large = bytes === undefined ? '' : `[ $((${bytes})) -gt ${PERL_FROM} ] && `;
  return `if ${large}command -v perl >/dev/null 2>&1; then PERL5OPT= LC_ALL=C perl -C0 -e ${perl}; else ${awk}; fi`;
}

/** The rows (JSON, or "none") of the steps that end a turn in the transcript lines `lines` (a shell command printing
 * them), and of the steps `extra`, from the conversation's database: one sqlite3 (or Python) call in the same command
 * as the read. `perl`: the size of the lines (shell arithmetic), scanned with Perl past PERL_FROM (macOS targets). */
export function stepEndsScript(conversation: string, lines: string, extra: readonly number[] = [], perl?: string): string {
  const more = extra.filter(step => Number.isSafeInteger(step) && step >= 0).join(',');
  const awk = `LC_ALL=C awk -v EXTRA=${q(more)} ${q(STEP_ENDS_AWK)}`;
  return `lectern_ends=$(${lines} | ${perl ? perlOr(`${q(STEP_ENDS_PERL)} ${q(more)}`, awk, perl) : awk})
if [ -n "$lectern_ends" ]; then
${agySqliteScript(agyDatabasePath(conversation), '"$lectern_ends"')}
else printf '[]'; fi`;
}
