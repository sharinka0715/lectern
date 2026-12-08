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
