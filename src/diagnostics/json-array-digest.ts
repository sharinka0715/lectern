import { createHash } from 'node:crypto';

type Digest = { sha256: string; bytes: number };
type Checkpoint = { hash: ReturnType<typeof createHash>; count: number; bytes: number };

/** Hash in blocks to avoid serializing an entire loaded history into a second large string. */
function extend(start: Checkpoint, rows: readonly object[], stop: number): Checkpoint {
  if (start.count === stop) return start;
  const hash = start.hash.copy();
  let bytes = start.bytes;
  // Group by serialized length, not row count. Even a few adjacent tool results
  // can exceed V8's maximum string length. Never join two such results.
  const maxUnits = 64 * 1024;
  let chunk = '';
  function flush() {
    hash.update(chunk);
    bytes += Buffer.byteLength(chunk);
    chunk = '';
  }
  for (let i = start.count; i < stop; i++) {
    const row = JSON.stringify(rows[i]) ?? 'null';
    if (i) chunk += ',';
    if (chunk && chunk.length + row.length > maxUnits) flush();
    chunk += row;
    if (chunk.length >= maxUnits) flush();
  }
  if (chunk) flush();
  return { hash, bytes, count: stop };
}

/** Byte-identical to hashing prefix + JSON.stringify(rows) + suffix for plain JSON data.
 * Projected rows and arrays
 * are immutable. One checkpoint before the live pair handles streaming edits. One at
 * the end handles appends and status-only changes. Neither keeps serialized text. */
export class JsonArrayDigest {
  private previous?: { rows: readonly object[]; suffix: string; digest: Digest; before: Checkpoint; end: Checkpoint };

  constructor(private readonly prefix = '') {}

  measure(rows: readonly object[], suffix = ''): Digest {
    const previous = this.previous;
    if (previous?.rows === rows && suffix === previous.suffix) return previous.digest;
    const stop = Math.max(0, rows.length - 2);
    let shared = 0;
    if (previous) {
      if (previous.rows === rows) shared = rows.length;
      else while (shared < rows.length && shared < previous.rows.length && rows[shared] === previous.rows[shared]) shared++;
    }
    const same = previous && shared === rows.length && shared === previous.rows.length;
    const fits = (point: Checkpoint) => point.count <= shared && point.count <= stop;
    let before: Checkpoint;
    if (previous && fits(previous.end)) before = previous.end;
    else if (previous && fits(previous.before)) before = previous.before;
    else {
      const start = this.prefix + '[';
      before = { hash: createHash('sha256').update(start), count: 0, bytes: Buffer.byteLength(start) };
    }
    before = extend(before, rows, stop);
    const end = same ? previous.end : extend(before, rows, rows.length);
    const tail = ']' + suffix;
    const sha256 = end.hash.copy().update(tail).digest('hex');
    const digest = { sha256, bytes: end.bytes + Buffer.byteLength(tail) };
    this.previous = { rows, suffix, digest, before, end };
    return digest;
  }
}
