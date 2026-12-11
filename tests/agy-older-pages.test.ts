// Antigravity's older pages are records translated from its transcript, not the file's bytes: a page names where each
// source line's records start (lineStarts), and the opening repair read cuts it only there (repairSlices). It used to
// cut by byte counts, which put the next page's end mid-line (records lost or read twice) or at or before byte 0
// ("The history cursor did not move back").
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AgyBackend } from '../src/agy/backend';
import { repairSlices, type HistoryPage } from '../src/backend/transcript-pages';
import { Transport } from '../src/backend/transport';
import type { Workspace } from '../src/shared/types';

const conversation = '7c1e2b3a-0000-4000-8000-000000000001';
const skip = process.platform === 'win32' ? 'POSIX shell' : false;
const uuids = (jsonl: Buffer) => jsonl.toString('utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line).uuid as string);

test('agy older pages: a repair read cuts at a prompt line, and the page before it joins it exactly (AgyBackend)', { skip }, async () => {
  const sample = readFileSync(new URL('./fixtures/agy/turns.transcript.jsonl', import.meta.url));
  const root = mkdtempSync(join(tmpdir(), 'lectern-agy-older-')), saved = process.env.HOME;
  const logs = join(root, '.gemini', 'antigravity-cli', 'brain', conversation, '.system_generated', 'logs');
  mkdirSync(logs, { recursive: true });
  const transcript = join(logs, 'transcript.jsonl');
  writeFileSync(transcript, sample);
  // Where each prompt (USER_INPUT) line starts in the file.
  const prompts: number[] = [];
  for (let at = 0; at < sample.length;) {
    const end = sample.indexOf(10, at);
    const line = sample.subarray(at, end < 0 ? sample.length : end).toString('utf8');
    if (line.trim() && JSON.parse(line).type === 'USER_INPUT') prompts.push(at);
    at = end < 0 ? sample.length : end + 1;
  }
  process.env.HOME = root;
  const transport = new Transport(undefined, {});
  try {
    const backend = new AgyBackend(transport, (...args) => ['tmux', ...args].join(' '));
    const workspace: Workspace = { id: 'w', name: 'w', kind: 'local', cwd: root, agent: 'agy' };
    const { size, ino } = statSync(transcript);
    for (const before of [size, prompts[7], prompts[3]]) {
      const cursor = { before, inode: String(ino), size };
      const page: HistoryPage = await backend.readOlderHistory(workspace, conversation, cursor, 1);
      assert.ok(page.jsonl.length > before, 'translated records are longer than the file bytes they come from');
      assert.ok(page.lineStarts?.length && page.lineStarts.every(line => line.offset === 0 || sample[line.offset - 1] === 10), 'each a line start');
      const [cut, rest] = [...repairSlices(page, cursor, conversation)];
      const last = prompts.filter(offset => offset > 0 && offset < before).at(-1)!;
      assert.equal(cut.olderCursor?.before, last, `cut at the last prompt before ${before}`);
      assert.equal(JSON.parse(cut.jsonl.toString('utf8').split('\n')[0]).type, 'user');
      assert.deepEqual(uuids(Buffer.concat([rest.jsonl, cut.jsonl])), uuids(page.jsonl));
      // The next page up ends where the cut begins: together they are the whole page, nothing lost or read twice.
      const earlier = await backend.readOlderHistory(workspace, conversation, cut.olderCursor!, 1);
      assert.deepEqual([...uuids(earlier.jsonl), ...uuids(cut.jsonl)], uuids(page.jsonl));
    }
  } finally {
    await transport.dispose();
    process.env.HOME = saved;
    rmSync(root, { recursive: true, force: true });
  }
});

test('agy older pages: a line longer than the page is read whole, not left with a cursor that does not move', { skip }, async () => {
  const sample = readFileSync(new URL('./fixtures/agy/turns.transcript.jsonl', import.meta.url)).toString('utf8').split('\n');
  // The fourth line, padded with a key agy does not have to 600 KiB: longer than a 256 KiB repair read.
  const long = JSON.stringify({ ...JSON.parse(sample[3]), padding: 'x'.repeat(600 * 1024) });
  const text = Buffer.from([...sample.slice(0, 3), long, ...sample.slice(4)].join('\n'));
  const root = mkdtempSync(join(tmpdir(), 'lectern-agy-older-')), saved = process.env.HOME;
  const logs = join(root, '.gemini', 'antigravity-cli', 'brain', conversation, '.system_generated', 'logs');
  mkdirSync(logs, { recursive: true });
  const transcript = join(logs, 'transcript.jsonl');
  writeFileSync(transcript, text);
  const after = Buffer.byteLength([...sample.slice(0, 3), long].join('\n')) + 1;
  process.env.HOME = root;
  const transport = new Transport(undefined, {});
  try {
    const backend = new AgyBackend(transport, (...args) => ['tmux', ...args].join(' '));
    const workspace: Workspace = { id: 'w', name: 'w', kind: 'local', cwd: root, agent: 'agy' };
    const { size, ino } = statSync(transcript);
    const page = await backend.readOlderHistory(workspace, conversation, { before: after, inode: String(ino), size }, 0.25);
    assert.equal(page.olderCursor, undefined, 'read back to the start');
    assert.equal(uuids(page.jsonl).length, (await backend.readOlderHistory(workspace, conversation, { before: after, inode: String(ino), size }, 16)).jsonl.toString('utf8').trim().split('\n').length);
    assert.ok(page.lineStarts?.some(line => line.offset === Buffer.byteLength(sample.slice(0, 3).join('\n')) + 1), 'the long line is in the page');
  } finally {
    await transport.dispose();
    process.env.HOME = saved;
    rmSync(root, { recursive: true, force: true });
  }
});
