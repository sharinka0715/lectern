import { zstdDecompressSync } from 'node:zlib';
import { quoteShell as q } from '../backend/transport';
import { CODEX_TURN_STARTS_AWK } from './transcript';
import { CODEX_FIND_ROLLOUT, CODEX_FIND_SEGMENT } from './discovery';

/**
 * Reading a Codex rollout by byte position (research/storage.md §2, §6.4): a first read takes the file's end from a
 * turn's start (the translation keeps only the current turn, transcript.ts CodexTopology), growing the window until one
 * starts in it; live reads go on from the last complete line. A cold file Codex compressed (`.jsonl.zst`) is read
 * whole: decompressed on the target when it has zstd, else sent compressed and decompressed here. The file is found by
 * the thread's id (CODEX_FIND_ROLLOUT): again when the one read last is gone or stopped growing (a rewind writes a new
 * file and leaves the old one as it was).
 */
export const TAIL_BYTES = 2 * 1024 * 1024;
export const LIVE_BYTES = 1024 * 1024;
/** The largest first window, or older page, read to find a turn's start (past it a read starts mid-turn). */
export const MAX_WINDOW = 16 * 1024 * 1024;
/** How much of a rollout's first line (session_meta, with Codex's base instructions) is sent. */
export const META_BYTES = 1024 * 1024;

export interface CodexCursor { file: string; inode: string; offset: number }

/** `$src` (the readable bytes of `$f`: a decompressed copy of a `.zst`), `$size` known: the first turn start at or after
 * `$s` (that offset), searching windows of `$t` bytes from the end and growing them 4x to MAX_WINDOW; `$s` 0 is one.
 * Sets `start` and `aligned` (0 when no turn starts in the largest window: the read then starts at its first line). */
const ALIGN = `lectern_align() {
  start=0; aligned=1; t=$1
  while [ "$size" -gt "$t" ]; do
    s=$((size - t))
    a=$(tail -c +$((s + 1)) "$src" | LC_ALL=C awk ${q(CODEX_TURN_STARTS_AWK)} | awk -v end=$t 'NR > 1 && $1 < end { print; exit }')
    if [ -n "$a" ]; then start=$((s + a)); return 0; fi
    if [ "$t" -ge ${MAX_WINDOW} ]; then start=$s; aligned=0; return 0; fi
    t=$((t * 4)); [ "$t" -gt ${MAX_WINDOW} ] && t=${MAX_WINDOW}
  done
}`;

/** One read of a thread's current rollout. Prints "missing\n"; or "same <inode>\n" (a `.zst` read before: it does not
 * change); or "zst <inode> <bytes>\n<path>\n" and the compressed file (no zstd on the target); or
 * "ok <inode> <size> <start> <count> <aligned> <meta>\n<path>\n", then `meta` bytes of the first line (a first read
 * only) and `count` bytes from `start`. `cursor`: where the last read of `file` ended (a first read without). */
export function codexWindowScript(thread: string, cursor: CodexCursor | undefined, max = LIVE_BYTES, tail = TAIL_BYTES): string {
  const inode = cursor ? cursor.inode.replace(/[^0-9]/g, '') : '';
  return `${CODEX_FIND_ROLLOUT}
${ALIGN}
f=${cursor ? q(cursor.file) : "''"}; from=${cursor ? Math.max(0, Math.floor(cursor.offset)) : -1}
case "$f" in (*.zst) f= ;; esac
if [ -z "$f" ] || [ ! -f "$f" ] || [ "$(wc -c < "$f" | tr -d ' ')" -le "$from" ]; then
  found=$(lectern_rollout ${q(thread)}); [ -n "$found" ] && f=$found
fi
[ -n "$f" ] && [ -f "$f" ] || { printf 'missing\\n'; exit 0; }
ino=$(ls -diL "$f" 2>/dev/null | awk '{print $1}'); src=$f; tmp=
case "$f" in (*.zst)
  [ "$ino" = '${inode}' ] && { printf 'same %s\\n' "$ino"; exit 0; }
  if command -v zstd >/dev/null 2>&1 && tmp=$(mktemp "\${TMPDIR:-/tmp}/lectern-codex.XXXXXX") && zstd -dcq "$f" > "$tmp"; then src=$tmp
  else [ -n "$tmp" ] && rm -f "$tmp"; printf 'zst %s %s\\n%s\\n' "$ino" "$(wc -c < "$f" | tr -d ' ')" "$f"; cat "$f"; exit 0; fi ;;
esac
size=$(wc -c < "$src" | tr -d ' ')
if [ "$ino" = '${inode}' ] && [ "$from" -ge 0 ] && [ "$from" -le "$size" ]; then start=$from; aligned=1; limit=${max}; meta=0
else lectern_align ${tail}; limit=${MAX_WINDOW}; meta=$(head -n 1 "$src" | head -c ${META_BYTES} | wc -c | tr -d ' '); fi
count=$((size - start)); [ "$count" -gt "$limit" ] && count=$limit
printf 'ok %s %s %s %s %s %s\\n%s\\n' "$ino" "$size" "$start" "$count" "$aligned" "$meta" "$f"
[ "$meta" -gt 0 ] && head -n 1 "$src" | head -c "$meta"
[ "$count" -gt 0 ] && tail -c +$((start + 1)) "$src" | head -c "$count"
[ -n "$tmp" ] && rm -f "$tmp"
exit 0`;
}

/** What codexWindowScript read. `same`: the `.zst` the cursor read, unchanged. `meta`: the file's first line (a first read). */
export interface CodexWindow { missing: boolean; same?: boolean; file: string; inode: string; size: number; start: number; data: Buffer;
  aligned: boolean; meta?: string;
  /** A first read: whether the file's first line was whole (its newline read, or META_BYTES of it); false while Codex is
   * still writing it (a new rollout's session_meta, with its history_base, is some 20 KB). */
  firstLineDone?: boolean }
const MISSING: CodexWindow = { missing: true, file: '', inode: '', size: 0, start: 0, data: Buffer.alloc(0), aligned: true };

/** Where the lines after each turn's end start in `data` (CODEX_TURN_STARTS_AWK, here), with 0 first. */
export function turnStarts(data: Buffer): number[] {
  const starts = [0], marks = ['"type":"event_msg","payload":{"type":"task_complete"', '"type":"event_msg","payload":{"type":"turn_aborted"'].map(mark => Buffer.from(mark));
  for (let from = 0; from < data.length;) {
    const end = data.indexOf(10, from);
    const line = data.subarray(from, end < 0 ? data.length : end);
    if (end >= 0 && marks.some(mark => line.includes(mark))) starts.push(end + 1);
    if (end < 0) break;
    from = end + 1;
  }
  return starts;
}
/** A whole decompressed rollout as a first read of it would take it (codexWindowScript's lectern_align). */
export function windowOf(whole: Buffer, tail = TAIL_BYTES): { start: number; aligned: boolean } {
  const starts = turnStarts(whole);
  for (let t = Math.min(tail, MAX_WINDOW); whole.length > t;) {
    const s = whole.length - t, found = starts.find(start => start > s && start < whole.length);
    if (found !== undefined) return { start: found, aligned: true };
    if (t >= MAX_WINDOW) return { start: s, aligned: false };
    t = Math.min(MAX_WINDOW, t * 4);
  }
  return { start: 0, aligned: true };
}
export function decodeCodexWindow(output: Buffer): CodexWindow {
  const newline = output.indexOf(10);
  const header = output.subarray(0, newline < 0 ? output.length : newline).toString('ascii').trim().split(' ');
  if (header[0] === 'missing' || newline < 0) return MISSING;
  if (header[0] === 'same') return { ...MISSING, missing: false, same: true, inode: header[1] ?? '' };
  const pathEnd = output.indexOf(10, newline + 1);
  if (pathEnd < 0) throw new Error('Unreadable Codex CLI rollout window');
  const file = output.subarray(newline + 1, pathEnd).toString('utf8'), body = output.subarray(pathEnd + 1);
  if (header[0] === 'zst') {
    if (!/^\d+$/.test(header[1] ?? '') || body.length !== Number(header[2])) throw new Error('Incomplete Codex CLI rollout');
    const whole = zstdDecompressSync(body), { start, aligned } = windowOf(whole), first = whole.indexOf(10);
    return { missing: false, file, inode: header[1], size: whole.length, start, aligned, data: whole.subarray(start),
      meta: whole.subarray(0, first < 0 ? whole.length : first).toString('utf8') };
  }
  const [, inode, size, start, count, aligned, meta] = header;
  if (header[0] !== 'ok' || ![inode, size, start, count, meta].every(value => /^\d+$/.test(value ?? ''))) throw new Error('Unreadable Codex CLI rollout window');
  if (body.length < +meta + +count) throw new Error('Incomplete Codex CLI rollout window');
  return { missing: false, file, inode, size: +size, start: +start, aligned: aligned !== '0', data: body.subarray(+meta, +meta + +count),
    ...(+meta > 0 && { meta: body.subarray(0, +meta).toString('utf8').replace(/\n$/, '') }),
    // `meta` is sent on a first read only (0 too when the file is empty: its first line not written yet).
    ...(+meta === 0 && +start === 0 && +size === 0 || +meta > 0 ? { firstLineDone: +meta >= META_BYTES || body[+meta - 1] === 10 } : {}) };
}

/** The page of `file` (a rollout of the thread's history) before its offset `before`: from the first turn start in the
 * last `bytes` before it (growing 4x to MAX_WINDOW; none: from that window's first line). Prints "changed\n" (not the
 * file the cursor read); "zst <inode> <bytes>\n" and the compressed file (no zstd on the target; with `known`, the
 * reader has it already from an earlier page, so only the line: a .zst never changes); or
 * "ok <inode> <start> <count> <aligned>\n" and the bytes [start, before). With zstd the file is decompressed once into a
 * private copy that its later pages read (ZST_COPY: each page decompressed it again up to `before` before); without a
 * usable copy, only up to `before`. A page is read from its start (tail seeks there), not through everything before it. */
export function codexOlderScript(file: string, inode: string, before: number, bytes: number, known = false): string {
  const end = Math.max(0, Math.floor(before));
  return `${ZST_COPY}
f=${q(file)}; before=${end}
ino=$(ls -diL "$f" 2>/dev/null | awk '{print $1}')
[ -n "$ino" ] && [ "$ino" = '${inode.replace(/[^0-9]/g, '')}' ] || { printf 'changed\\n'; exit 0; }
src=$f; tmp=; zcopy=
case "$f" in (*.zst)
  if lectern_zcopy "$f" "$ino"; then src=$zcopy
  elif command -v zstd >/dev/null 2>&1 && tmp=$(mktemp "\${TMPDIR:-/tmp}/lectern-codex.XXXXXX") && { zstd -dcq "$f" 2>/dev/null | head -c "$before" > "$tmp"; } && [ -s "$tmp" ]; then src=$tmp
  else [ -n "$tmp" ] && rm -f "$tmp"; printf 'zst %s %s\\n' "$ino" "$(wc -c < "$f" | tr -d ' ')"; ${known ? '' : 'cat "$f"; '}exit 0; fi ;;
esac
start=0; aligned=1; t=${Math.max(64 * 1024, Math.min(MAX_WINDOW, Math.floor(bytes)))}
while [ "$before" -gt "$t" ]; do
  s=$((before - t))
  a=$(tail -c +$((s + 1)) "$src" | head -c $((before - s)) | LC_ALL=C awk ${q(CODEX_TURN_STARTS_AWK)} | awk -v end=$t 'NR > 1 && $1 < end { print; exit }')
  if [ -n "$a" ]; then start=$((s + a)); break; fi
  if [ "$t" -ge ${MAX_WINDOW} ]; then start=$s; aligned=0; break; fi
  t=$((t * 4)); [ "$t" -gt ${MAX_WINDOW} ] && t=${MAX_WINDOW}
done
if [ "$aligned" -eq 0 ] && [ "$before" -gt $((start + 1)) ]; then
  nl=$(tail -c +$((start + 1)) "$src" | head -c $((before - start - 1)) | wc -l | tr -d ' ')
  if [ "\${nl:-0}" -eq 0 ]; then
    p=$start; b=1048576; ls_pos=0
    while [ "$p" -gt 0 ]; do
      q_pos=$((p - b)); [ "$q_pos" -ge 0 ] || q_pos=0
      len=$((p - q_pos))
      rem=$( { tail -c +$((q_pos + 1)) "$src" | head -c "$len"; printf .; } | LC_ALL=C tail -n 1 | wc -c | tr -d ' ')
      rem=$((rem - 1))
      if [ "$rem" -lt "$len" ]; then ls_pos=$((p - rem)); break; fi
      p=$q_pos
    done
    head=$(tail -c +$((ls_pos + 1)) "$src" | head -c 160 | LC_ALL=C tr '\\r\\n' '  ')
    printf 'skip %s %s 1\\n%s\\n' "$ino" "$ls_pos" "$head"
    [ -n "$tmp" ] && rm -f "$tmp"
    [ -n "$zcopy" ] && [ "$ls_pos" -eq 0 ] && { rm -f "$zcopy"; rmdir "\${zcopy%/*}" 2>/dev/null; }
    exit 0
  fi
fi
printf 'ok %s %s %s %s\\n' "$ino" "$start" "$((before - start))" "$aligned"
tail -c +$((start + 1)) "$src" | head -c $((before - start))
[ -n "$tmp" ] && rm -f "$tmp"
# Read back to the file's start: its pages are done, so is the copy (and its directory, when no other is left).
[ -n "$zcopy" ] && [ "$start" -eq 0 ] && { rm -f "$zcopy"; rmdir "\${zcopy%/*}" 2>/dev/null; }
exit 0`;
}
/** Where the target keeps decompressed copies of `.zst` rollouts for their older pages: a directory of the user's own
 * (0700, not a link) under $TMPDIR, nowhere the user looks. */
export const ZST_COPIES = '"${TMPDIR:-/tmp}/lectern-codex-$(id -u)"';
/** A copy not read for this many minutes goes (at the next read of any), and all but the newest two. */
export const ZST_COPY_MINUTES = 10;
const ZST_COPIES_KEPT = 2;
/** `lectern_zcopy <file> <inode>`: `$zcopy`, the decompressed copy of the `.zst` file, made once and touched as read
 * (named by its inode, mtime and size: a file Codex rewrote is another copy); status 1 when there is none and none can be
 * made (no zstd, no private directory, no room). The copy goes when a page reaches its file's start (codexOlderScript). */
export const ZST_COPY = `lectern_zcopy() {
  zcopy=
  command -v zstd >/dev/null 2>&1 || return 1
  case "$2" in (*[!0-9]*|'') return 1 ;; esac
  zd=${ZST_COPIES}
  [ -d "$zd" ] || (umask 077; mkdir "$zd") 2>/dev/null
  [ -d "$zd" ] && [ ! -L "$zd" ] && [ -O "$zd" ] || return 1
  chmod 700 "$zd" 2>/dev/null
  find "$zd" -type f -mmin +${ZST_COPY_MINUTES} -exec rm -f {} + 2>/dev/null
  case "$(uname -s)" in (Darwin|*BSD) zm=$(stat -Lf '%m-%z' "$1" 2>/dev/null) ;; (*) zm=$(stat -Lc '%Y-%s' "$1" 2>/dev/null) ;; esac
  case "$zm" in (*[!0-9-]*|'') return 1 ;; esac
  zf="$zd/$2-$zm.jsonl"
  if [ -f "$zf" ] && [ ! -L "$zf" ]; then touch "$zf"; zcopy=$zf; return 0; fi
  zt="$zd/.$2-$zm.$$"
  if (umask 077; zstd -dcq "$1" > "$zt") 2>/dev/null && mv -f "$zt" "$zf"; then
    ls -t "$zd" | grep '[.]jsonl$' | tail -n +${ZST_COPIES_KEPT + 1} | while IFS= read -r old; do rm -f "$zd/$old"; done
    zcopy=$zf; return 0
  fi
  rm -f "$zt"; return 1
}`;
/** Copies not read for ZST_COPY_MINUTES go, and the directory when it is empty: each poll of a conversation runs it
 * (nothing but a test when there is no directory). `all`: every copy (Lectern quitting). */
export function zstSweep(all = false): string {
  return `lectern_zd=${ZST_COPIES}
if [ -d "$lectern_zd" ] && [ ! -L "$lectern_zd" ] && [ -O "$lectern_zd" ]; then
  find "$lectern_zd" -type f${all ? '' : ` -mmin +${ZST_COPY_MINUTES}`} -exec rm -f {} + 2>/dev/null; rmdir "$lectern_zd" 2>/dev/null
fi
:`;
}
/** An older page as read: its bytes start at `start` of the file (a line start unless `aligned` is false). */
export interface CodexPageRead { changed: boolean; inode: string; start: number; data: Buffer; aligned: boolean; skipped?: number; skippedHead?: string }
/** `known`: the file's decompressed bytes from an earlier page (codexOlderScript's `known`); `keep` is given what a
 * compressed file sent whole decompresses to, for the next page. */
export function decodeCodexOlder(output: Buffer, before: number, bytes: number, known?: Buffer, keep?: (whole: Buffer) => void): CodexPageRead {
  const newline = output.indexOf(10);
  const header = output.subarray(0, newline < 0 ? output.length : newline).toString('ascii').trim().split(' ');
  if (header[0] === 'changed' || newline < 0) return { changed: true, inode: '', start: 0, data: Buffer.alloc(0), aligned: true };
  const body = output.subarray(newline + 1);
  if (header[0] === 'skip') {
    const [, inode, start, skipped] = header;
    if (![inode, start, skipped].every(value => /^\d+$/.test(value ?? ''))) throw new Error('Incomplete Codex CLI rollout page');
    const end = body.indexOf(10);
    const skippedHead = (end < 0 ? body : body.subarray(0, end)).toString('utf8');
    return { changed: false, inode, start: +start, data: Buffer.alloc(0), aligned: true, skipped: +skipped, ...(skippedHead && { skippedHead }) };
  }
  if (header[0] === 'zst') {
    let decompressed = known;
    if (!decompressed || body.length) {
      if (body.length !== Number(header[2])) throw new Error('Incomplete Codex CLI rollout');
      decompressed = zstdDecompressSync(body);
      keep?.(decompressed);
    }
    const whole = decompressed.subarray(0, before), { start, aligned } = windowOf(whole, Math.max(64 * 1024, Math.min(MAX_WINDOW, bytes)));
    if (!aligned && start > 0 && whole.length > start + 1) {
      const lf = whole.indexOf(10, start);
      if (lf < 0 || lf >= whole.length - 1) {
        const prev = whole.lastIndexOf(10, start - 1);
        const lsPos = prev < 0 ? 0 : prev + 1;
        const skippedHead = whole.subarray(lsPos, Math.min(whole.length, lsPos + 160)).toString('utf8').replace(/[\r\n]/g, ' ');
        return { changed: false, inode: header[1], start: lsPos, data: Buffer.alloc(0), aligned: true, skipped: 1, ...(skippedHead && { skippedHead }) };
      }
    }
    return { changed: false, inode: header[1], start, data: whole.subarray(start), aligned };
  }
  const [, inode, start, count, aligned] = header;
  if (header[0] !== 'ok' || ![inode, start, count].every(value => /^\d+$/.test(value ?? '')) || body.length < +count) throw new Error('Incomplete Codex CLI rollout page');
  return { changed: false, inode, start: +start, data: body.subarray(0, +count), aligned: aligned !== '0' };
}

/** The file of a thread (`thread`: CODEX_FIND_ROLLOUT, its current one) or of a rollout of its history (`segment`:
 * CODEX_FIND_SEGMENT) with its first line: "missing\n"; "head <inode>\n<path>\n" and the line; or, a `.zst` with no
 * zstd on the target, "zst <inode> <bytes>\n<path>\n" and the compressed file. */
export function codexHeadScript(kind: 'thread' | 'segment', id: string): string {
  return `${CODEX_FIND_ROLLOUT}
${CODEX_FIND_SEGMENT}
f=$(${kind === 'thread' ? 'lectern_rollout' : 'lectern_segment'} ${q(id)})
[ -n "$f" ] && [ -f "$f" ] || { printf 'missing\\n'; exit 0; }
ino=$(ls -diL "$f" 2>/dev/null | awk '{print $1}')
case "$f" in
  (*.zst) if command -v zstd >/dev/null 2>&1; then printf 'head %s\\n%s\\n' "$ino" "$f"; zstd -dcq "$f" | head -n 1 | head -c ${META_BYTES}
    else printf 'zst %s %s\\n%s\\n' "$ino" "$(wc -c < "$f" | tr -d ' ')" "$f"; cat "$f"; fi ;;
  (*) printf 'head %s\\n%s\\n' "$ino" "$f"; head -n 1 "$f" | head -c ${META_BYTES} ;;
esac
exit 0`;
}
export function decodeCodexHead(output: Buffer): { file: string; inode: string; line: string } | undefined {
  const newline = output.indexOf(10), header = output.subarray(0, newline < 0 ? output.length : newline).toString('ascii').trim().split(' ');
  const pathEnd = newline < 0 ? -1 : output.indexOf(10, newline + 1);
  if ((header[0] !== 'head' && header[0] !== 'zst') || pathEnd < 0 || !/^\d+$/.test(header[1] ?? '')) return undefined;
  const file = output.subarray(newline + 1, pathEnd).toString('utf8');
  let body = output.subarray(pathEnd + 1);
  if (header[0] === 'zst') {
    if (body.length !== Number(header[2])) throw new Error('Incomplete Codex CLI rollout');
    body = zstdDecompressSync(body);
  }
  const end = body.indexOf(10);
  return { file, inode: header[1], line: body.subarray(0, end < 0 ? body.length : end).toString('utf8') };
}

/** Scans [0, before) of one Codex rollout file for goal state lines (thread_goal_updated, user_goal clear, create/update_goal). */
export function codexGoalBeforeScript(file: string, inode: string, before: number): string {
  const end = Math.max(0, Math.floor(before));
  const prefilter = String.raw`{ LC_ALL=C grep -a -F -e '"thread_goal_updated"' -e 'User cleared the goal.' -e '\"objective\":' -e '"objective":' || [ "$?" = 1 ]; }`;
  const filter = String.raw`index($0, "\"thread_goal_updated\"") || index($0, "User cleared the goal.") || (index($0, "_call_output\"") && (index($0, "\"objective\":") || index($0, "\\\"objective\\\":")))`;
  return `f=${q(file)}; before=${end}
ino=$(ls -diL "$f" 2>/dev/null | awk '{print $1}')
[ -n "$ino" ] && [ "$ino" = '${inode.replace(/[^0-9]/g, '')}' ] || { printf 'changed\\n'; exit 0; }
case "$f" in
  (*.zst) command -v zstd >/dev/null 2>&1 || { printf 'nozstd\\n'; exit 0; }
    printf 'ok\\n'; zstd -dcq "$f" 2>/dev/null | head -c "$before" | ${prefilter} | LC_ALL=C awk '${filter}' ;;
  (*) printf 'ok\\n'; head -c "$before" "$f" | ${prefilter} | LC_ALL=C awk '${filter}' ;;
esac
exit 0`;
}

export type CodexGoalScan = { kind: 'goal'; objective: string; status: string } | { kind: 'cleared' };
/** Chronologically last goal event in codexGoalBeforeScript's filtered lines, or undefined if none appeared. */
export function parseCodexGoalBefore(output: string): CodexGoalScan | undefined {
  let latest: CodexGoalScan | undefined;
  for (const raw of output.split('\n')) {
    if (!raw.trim()) continue;
    let line: { type?: unknown; payload?: Record<string, unknown> };
    try { line = JSON.parse(raw); } catch { continue; }
    const p = line?.payload;
    if (!p || typeof p !== 'object') continue;
    if (line.type === 'event_msg' && p.type === 'thread_goal_updated') {
      const g = p.goal && typeof p.goal === 'object' ? p.goal as Record<string, unknown> : undefined;
      if (typeof g?.objective === 'string' && g.objective && typeof g.status === 'string') latest = { kind: 'goal', objective: g.objective, status: g.status };
    } else if (line.type === 'response_item' && p.type === 'message' && p.role === 'user' && Array.isArray(p.content)) {
      const cleared = p.content.some(part => part && typeof part === 'object' && typeof (part as { text?: unknown }).text === 'string'
        && /^<codex_internal_context source="user_goal">\s*User cleared the goal\./u.test((part as { text: string }).text));
      if (cleared) latest = { kind: 'cleared' };
    } else if (line.type === 'response_item' && (p.type === 'function_call_output' || p.type === 'custom_tool_call_output') && typeof p.output === 'string') {
      try {
        const g = (JSON.parse(p.output) as { goal?: Record<string, unknown> })?.goal;
        if (typeof g?.objective === 'string' && g.objective && typeof g.status === 'string') latest = { kind: 'goal', objective: g.objective, status: g.status };
      } catch { /* non-JSON output */ }
    }
  }
  return latest;
}
