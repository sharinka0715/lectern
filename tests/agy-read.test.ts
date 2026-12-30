import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { quoteShell as q } from '../src/backend/transport';
import { completeLines, liveLines, emptyLine, decodeWindow, transcriptWindowScript } from '../src/agy/read';
import { AgyTopology, translateLines } from '../src/agy/transcript';

const run = (script: string) => execFileSync('sh', ['-c', script]);
const conversation = 'b1b30285-7984-486f-92b4-e42bb7abdb24';

for (const name of ['basic.transcript.jsonl', 'rewind.transcript.jsonl']) {
  test(`agy read: a tail window plus the index of the lines before it reads like the whole file (${name})`, () => {
    const path = fileURLToPath(new URL(`./fixtures/agy/${name}`, import.meta.url));
    const whole = decodeWindow(run(transcriptWindowScript(q(path), undefined, 1 << 20, 1 << 20)));
    assert.equal(whole.start, 0);
    const all = translateLines(completeLines(whole.data, true, 0).lines, { conversation });
    // The first read of a large file: the last ~1 KB, the index of everything before it, then older pages.
    const tail = decodeWindow(run(transcriptWindowScript(q(path), undefined, 1 << 20, 1000)));
    assert.ok(tail.start > 0 && tail.index.length > 0);
    const topology = new AgyTopology(conversation);
    for (const meta of tail.index) topology.advance(meta);
    const { lines, skipped } = completeLines(tail.data, false, tail.start);
    const end = translateLines(lines, { conversation }, topology);
    assert.deepEqual(end, all.slice(all.length - end.length));
    // The page before: its lines placed by the index entries before it.
    const before = tail.start + skipped, start = Math.max(0, before - 1500);
    const older = decodeWindow(run(`printf '%s %s %s %s\\n' 1 1 ${start} ${before - start}; tail -c +${start + 1} ${q(path)} | head -c ${before - start}`));
    const pageTopology = new AgyTopology(conversation);
    for (const meta of tail.index.filter(meta => meta.offset < start)) pageTopology.advance(meta);
    const page = translateLines(completeLines(Buffer.concat([older.data, Buffer.from('\n')]), start === 0, start).lines, { conversation }, pageTopology);
    const at = all.findIndex(record => record.uuid === page[0].uuid);
    assert.ok(at >= 0);
    assert.deepEqual(page, all.slice(at, at + page.length));
  });
}

// The first read of a file longer than one live read (1 MiB) took `max` bytes from `tail` before the end: the middle
// of a long conversation, its newest turns only on the next polls (seen first: older turns, then a jump).
test('agy read: a first read takes the whole tail, up to the file\'s end; later reads at most `max`', () => {
  const path = fileURLToPath(new URL('./fixtures/agy/basic.transcript.jsonl', import.meta.url));
  const size = Number(run(`wc -c < ${q(path)}`).toString().trim());
  const first = decodeWindow(run(transcriptWindowScript(q(path), undefined, 500, 2000)));
  assert.equal(first.start, size - 2000);
  assert.equal(first.start + first.data.length, size, 'the first read ends at the end of the file');
  const stale = decodeWindow(run(transcriptWindowScript(q(path), { inode: '1', offset: 10 }, 500, 2000)));
  assert.equal(stale.start + stale.data.length, size, 'another file under the path reads like a first read');
  // With the index and state of the lines before it, as a first read: they place its lines (it used to come without).
  assert.ok(first.index.length > 0);
  assert.deepEqual([stale.start, stale.index, stale.state], [first.start, first.index, first.state]);
  const past = decodeWindow(run(transcriptWindowScript(q(path), { inode: run(`ls -di ${q(path)} | awk '{print $1}'`).toString().trim(), offset: size + 10 }, 500, 2000)));
  assert.deepEqual([past.start, past.index], [first.start, first.index], 'a cursor past the end (a shorter file, the same inode): the same');
  const ino = run(`ls -di ${q(path)} | awk '{print $1}'`).toString().trim();
  const next = decodeWindow(run(transcriptWindowScript(q(path), { inode: ino, offset: 100 }, 500, 2000)));
  assert.equal(next.start, 100);
  assert.equal(next.data.length, 500, 'a live read goes on in steps of `max`');
});

test('live transcript cursor: arbitrary UTF-8 boundaries and empty polls preserve absolute byte offsets', () => {
  const bytes = Buffer.from('{"a":"中文🐟"}\n\n{"b":"🏠"}\r\n{"c":3}\n');
  const at = 3 * 1024 ** 3 + 123;
  const expected = completeLines(bytes, true, at).lines;
  for (let width = 1; width <= bytes.length; width++) {
    let pending = emptyLine;
    const found = [];
    for (let i = 0; i < bytes.length; i += width) {
      const chunk = bytes.subarray(i, i + width);
      const result = liveLines(chunk, at + i, true, pending);
      found.push(...result.lines);
      pending = result.pending;
      assert.equal(liveLines(Buffer.alloc(0), at + i + chunk.length, true, pending).pending, pending);
    }
    assert.deepEqual(found, expected);
    assert.equal(pending, emptyLine);
  }
});

test('live transcript cursor: initial mid-line window skips through the first LF even across polls', () => {
  const first = liveLines(Buffer.from('bad'), 12, false);
  const next = liveLines(Buffer.from('abc'), 15, true, first.pending);
  const last = liveLines(Buffer.from('xyz\nok\n'), 18, true, next.pending);
  assert.equal(first.skipped + next.skipped + last.skipped, 10);
  assert.deepEqual(last.lines, [{ text: 'ok', offset: 22 }]);
  assert.equal(last.pending, emptyLine);
});

test('live transcript cursor: retaining a partial record releases the original large page', () => {
  const page = Buffer.alloc(2 ** 21, 120);
  page[page.length - 4] = 10;
  const { pending } = liveLines(page, 0, true);
  assert.equal(pending.bytes.buffer.byteLength, 3);
  page.fill(0);
  const last = liveLines(Buffer.from('!\n'), page.length, true, pending);
  assert.deepEqual(last.lines, [{ text: 'xxx!', offset: page.length - 3 }]);
  assert.equal(last.pending.bytes.buffer.byteLength, 0);
});

test('live record limit is in bytes, frees fragments before LF and resumes at the exact file offset', () => {
  const at = 2 ** 32, exact = Buffer.from('a中🙂\n');
  const head = liveLines(exact.subarray(0, 5), at, true, emptyLine, 8);
  const full = liveLines(exact.subarray(5), at + 5, true, head.pending, 8);
  assert.deepEqual(full.lines, [{ text: 'a中🙂', offset: at }]);
  assert.equal(full.oversized, 0);
  const next = liveLines(Buffer.from('12345678'), at + 9, true, full.pending, 8);
  assert.equal(next.pending.length, 8);
  const oversized = liveLines(Buffer.from('9'), at + 17, true, next.pending, 8);
  assert.equal(oversized.oversized, 1);
  assert.equal(oversized.pending.bytes.buffer.byteLength, 0);
  assert.equal(oversized.pending.before, undefined);
  const idle = liveLines(Buffer.alloc(0), at + 18, true, oversized.pending, 8);
  const more = liveLines(Buffer.from('more data'), at + 18, true, idle.pending, 8);
  const recovered = liveLines(Buffer.from('end\nok\n'), at + 27, true, more.pending, 8);
  assert.equal(idle.oversized + more.oversized + recovered.oversized, 0);
  assert.deepEqual(recovered.lines, [{ text: 'ok', offset: at + 31 }]);
  assert.equal(recovered.pending, emptyLine);
});

test('live records over the limit are counted individually even when the newline arrives in the same poll', () => {
  const initial = liveLines(Buffer.from('x'), 0, true, emptyLine, 3);
  const batch = liveLines(Buffer.from('中\nab\n🙂\nz\n1234'), 1, true, initial.pending, 3);
  assert.equal(batch.oversized, 3);
  assert.deepEqual(batch.lines, [{ text: 'ab', offset: 5 }, { text: 'z', offset: 13 }]);
  assert.equal(batch.pending.bytes.length, 0);
});

test('tiny SSH writes use bounded fragments without mutating a cursor kept for retry', () => {
  const text = '到🙂\r'.repeat(1280);
  const data = Buffer.from(text);
  let pending = emptyLine, saved = emptyLine;
  for (let i = 0; i < data.length; i++) {
    pending = liveLines(data.subarray(i, i + 1), 123 + i, true, pending).pending;
    if (i === 4) saved = pending;
  }
  let count = 0;
  for (let p: typeof pending | undefined = pending; p; p = p.before) count++;
  assert.ok(count <= 12, '10 KiB split into ' + count + ' fragments');
  assert.deepEqual(liveLines(Buffer.from('\n'), 123 + data.length, true, pending).lines, [{ text, offset: 123 }]);
  assert.deepEqual(liveLines(Buffer.concat([data.subarray(5, 7), Buffer.from('retry\n')]), 128, true, saved).lines,
    [{ text: '到🙂retry', offset: 123 }]);
});
