import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { appendFileSync, closeSync, fstatSync, mkdtempSync, openSync, realpathSync, rmSync, writeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decodeFileWindow, liveTranscriptScript } from '../src/backend/transcript-pages';
import { quoteShell as q } from '../src/backend/transport';
import { decodeWindow, liveLines, transcriptWindowScript } from '../src/agy/read';
import { codexWindowScript, decodeCodexWindow } from '../src/codex/read';
import { measureConversation } from '../scripts/bench-conversation';

test('a 5,000-turn controller watch with a full terminal never rebroadcasts the transcript or relogs it on append',
  { timeout: 45_000 }, async () => {
    const samples = await measureConversation(5000, 'raw', 5, 2000);
    assert.deepEqual(samples.map(s => s.phase), ['idle', 'append']);
    for (const sample of samples) {
      assert.ok(sample.firstPacketBytes > 5 * 1024 * 1024, 'fixture must carry a large initial transcript');
      assert.ok(sample.largestPacketBytes < 32 * 1024, sample.phase + ' packet ' + sample.largestPacketBytes);
      assert.ok(sample.logBytes > 0 && sample.logBytes < 64 * 1024, sample.phase + ' log ' + sample.logBytes);
      assert.equal(sample.droppedEvents, 0);
    }
  });

test('the very first follow-up to one large reply does not resend or recapture that reply', async () => {
  const [, append] = await measureConversation(1, 'raw', 5, 0, 950_000);
  assert.ok(append.firstPacketBytes > 1_800_000);
  assert.ok(append.largestPacketBytes < 16 * 1024, 'first follow-up packet ' + append.largestPacketBytes);
  assert.ok(append.logBytes < 32 * 1024, 'per follow-up ' + append.logBytes);
  assert.equal(append.droppedEvents, 0);
});

test('all three live readers can follow a sparse transcript across 4 GiB with a split emoji',
  { skip: process.platform === 'win32' }, t => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'lt-offset-')));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const file = join(dir, 'past 32 bits.jsonl'), thread = '01547568-0189-7466-8354-4dfe35739c81';
    const run = (script: string) => execFileSync('sh', ['-c', script], { cwd: dir, timeout: 15000,
      env: { PATH: process.env.PATH, HOME: dir, CODEX_HOME: dir } });
    const text = '{"text":"长对话 🐾"}', bytes = Buffer.from(text + '\n');
    const cut = bytes.indexOf('🐾') + 1, offset = 2 ** 32 - cut;
    const fd = openSync(file, 'wx');
    let inode: string;
    try {
      writeSync(fd, bytes, 0, cut, offset);
      inode = String(fstatSync(fd, { bigint: true }).ino);
    } finally { closeSync(fd); }
    const read = (at: number) => {
      const cursor = { offset: at, inode };
      const claude = decodeFileWindow(run(liveTranscriptScript([file], cursor, true)));
      const agy = decodeWindow(run(transcriptWindowScript(q(file), cursor)));
      const codex = decodeCodexWindow(run(codexWindowScript(thread, { ...cursor, file })));
      assert.equal(claude.reset, false);
      assert.deepEqual([claude.offset, agy.start, codex.start], [at, at, at]);
      assert.deepEqual(agy.data, claude.data);
      assert.deepEqual(codex.data, claude.data);
      return claude;
    };
    const first = read(offset);
    assert.deepEqual(first.data, bytes.subarray(0, cut));
    const partial = liveLines(first.data, offset, true);
    assert.equal(partial.lines.length, 0);
    appendFileSync(file, bytes.subarray(cut));
    const second = read(first.end);
    assert.equal(second.end, offset + bytes.length);
    assert.deepEqual(liveLines(second.data, first.end, true, partial.pending).lines, [{ text, offset }]);
  });
