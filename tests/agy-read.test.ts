import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { quoteShell as q } from '../src/backend/transport';
import { completeLines, decodeWindow, transcriptWindowScript } from '../src/agy/read';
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
