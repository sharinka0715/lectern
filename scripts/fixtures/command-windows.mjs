import { open } from 'node:fs/promises';
import path from 'node:path';

// One reader per probe. Samples are disjoint and taken after the end of
// each window. Resume on the last complete line, even if events.000 was
// renamed during rotation. Open newest first so older files stop the scan.
export function commandWindows(directory) {
  let cursor;
  return async (from, to) => {
    const result = { ssh: 0, local: 0, tags: {} };
    const seen = new Set();
    let next;
    for (let index = 0; ; index++) {
      const name = `events.${String(index).padStart(3, '0')}.jsonl`;
      let file;
      try { file = await open(path.join(directory, name), 'r'); }
      catch (error) {
        if (error.code !== 'ENOENT') throw error;
        if (!index) continue; // briefly between files
        if (cursor) throw Error('Diagnostic rotation overtook the measurement');
        break;
      }
      try {
        const { dev, ino, size } = await file.stat(), id = `${dev}:${ino}`;
        if (seen.has(id)) continue;
        seen.add(id);
        const resume = id === cursor?.id;
        const start = resume ? cursor.offset : 0;
        const bytes = Buffer.allocUnsafe(size - start);
        for (let n = 0; n < bytes.length;) {
          const { bytesRead } = await file.read(bytes, n, bytes.length - n, start + n);
          if (!bytesRead) throw Error('Truncated diagnostic file');
          n += bytesRead;
        }
        const end = bytes.lastIndexOf(10) + 1;
        next ??= { id, offset: start + end };
        for (const line of bytes.toString('utf8', 0, end).split('\n')) {
          if (!line.includes('"transport.command.request"')) continue;
          const entry = JSON.parse(line), at = Date.parse(entry.timestamp);
          if (entry.event !== 'transport.command.request' || !(at >= from && at <= to)) continue;
          const kind = entry.context?.transport === 'ssh' ? 'ssh' : 'local';
          const tag = `${kind}:${entry.context?.commandTag ?? '?'}`;
          result[kind]++;
          result.tags[tag] = (result.tags[tag] ?? 0) + 1;
        }
        if (resume) break;
      } finally { await file.close(); }
    }
    cursor = next;
    return result;
  };
}
