/**
 * Reading an agy transcript by byte position, like Claude Code's JSONL: the live read goes on from
 * the last complete line; the first read takes the file's end (whole lines), older pages the bytes
 * before it. Lines are translated (transcript.ts) only once complete.
 */
export const TAIL_BYTES = 2 * 1024 * 1024;
export const LIVE_BYTES = 1024 * 1024;

export interface AgyCursor { inode: string; offset: number }

/** Prints "inode size start\n" and the bytes from start (at most `max`), or "missing\n". */
export function transcriptWindowScript(path: string, cursor: AgyCursor | undefined, max = LIVE_BYTES, tail = TAIL_BYTES): string {
  const inode = cursor ? cursor.inode.replace(/[^0-9]/g, '') : '';
  return `f=${path}
if [ -f "$f" ]; then
  ino=$(ls -di "$f" 2>/dev/null | awk '{print $1}')
  size=$(wc -c < "$f" | tr -d ' ')
  start=${cursor ? cursor.offset : -1}
  if [ "$ino" != ${inode ? `'${inode}'` : "''"} ] || [ "$start" -lt 0 ] || [ "$start" -gt "$size" ]; then
    start=$(( size > ${tail} ? size - ${tail} : 0 ))
  fi
  printf '%s %s %s\\n' "$ino" "$size" "$start"
  if [ "$start" -lt "$size" ]; then tail -c +$((start + 1)) "$f" | head -c ${max}; fi
else printf 'missing\\n'; fi`;
}

export interface TranscriptWindow { missing: boolean; inode: string; size: number; start: number; data: Buffer }
export function decodeWindow(output: Buffer): TranscriptWindow {
  const newline = output.indexOf(10);
  const header = output.subarray(0, newline < 0 ? output.length : newline).toString('ascii').trim();
  if (header === 'missing' || newline < 0) return { missing: true, inode: '', size: 0, start: 0, data: Buffer.alloc(0) };
  const [inode, size, start] = header.split(' ');
  if (!/^\d+$/.test(inode ?? '') || !/^\d+$/.test(size ?? '') || !/^\d+$/.test(start ?? '')) throw new Error('Unreadable agy transcript window');
  return { missing: false, inode, size: +size, start: +start, data: output.subarray(newline + 1) };
}

/** The complete lines of a chunk and where they end. A first read from the middle of the file drops
 * the partial line it starts in. */
export function completeLines(data: Buffer, fromLineStart: boolean): { lines: string[]; skipped: number; consumed: number } {
  let begin = 0;
  if (!fromLineStart) {
    const first = data.indexOf(10);
    if (first < 0) return { lines: [], skipped: data.length, consumed: data.length };
    begin = first + 1;
  }
  const last = data.lastIndexOf(10);
  if (last < begin) return { lines: [], skipped: begin, consumed: begin };
  return { lines: data.subarray(begin, last).toString('utf8').split('\n'), skipped: begin, consumed: last + 1 };
}
