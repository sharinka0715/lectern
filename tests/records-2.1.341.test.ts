// What Claude Code 2.1.341 writes to a session's transcript (scripts/cc-matrix/probe-transcript-records.mjs, sandbox and
// fake API; long texts trimmed): a tool call stopped with Esc in a fresh configuration, under auto mode's
// once-per-configuration notices, then a plain reply and a tool that runs; with every API request recorded (api-request,
// api-request-blob, api-request-route, api-request-shape, tools-used: no uuid).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { MessageDisplay } from '../src/core/message-display';
import { TranscriptStore } from '../src/core/transcript-store';
import { JsonlDecoder, type JsonRecord } from '../src/core/jsonl';
import { missingCwdReason } from '../src/backend/history';
import { TranscriptPages } from '../src/backend/transcript-pages';
import { Transport } from '../src/backend/transport';
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const lines = readFileSync(new URL('./fixtures/records-2.1.341/session.jsonl', import.meta.url), 'utf8').split('\n').filter(Boolean);
const records = lines.map(line => JSON.parse(line) as JsonRecord);
const sid = records.find(record => typeof record.sessionId === 'string')!.sessionId as string;
const encode = (part: string[]) => Buffer.from(part.map(line => line + '\n').join(''));
/** Up to the interruption: the last-prompt record naming it may come only with the next prompt (it did in the matrix's run). */
const stopped = lines.slice(0, lines.findIndex(line => line.includes('[Request interrupted by user for tool use]')) + 1);
const shown = (display: MessageDisplay) => display.getMessages().map(m => ({ role: m.role, source: m.source, text: m.text, interrupted: !!m.interrupted }));

/** Opens at line `cut` and loads older pages of `size` lines, as Controller does. */
function paged(part: string[], cut: number, size: number) {
  const display = new MessageDisplay(sid);
  display.ingestJsonl(encode(part.slice(cut)), true, cut > 0);
  for (let end = cut; end > 0;) {
    const start = Math.max(0, end - size);
    display.prependJsonl(encode(part.slice(start, end)), start > 0, true, true);
    end = start;
  }
  return display;
}

test('2.1.340+: a tool call stopped under auto mode\'s notice stays interrupted, however the transcript is read', () => {
  // The notice (system/informational) is the call's child, written before the call's result: it took the branch's
  // leaf, and the result and the interruption (not new turns) could not take it back until the next prompt.
  const store = new TranscriptStore(sid);
  store.append(records.slice(0, stopped.length));
  assert.equal(store.leafUuid, records[stopped.length - 1].uuid, 'the interruption, not the notice');
  const whole = new MessageDisplay(sid);
  whole.ingestJsonl(encode(stopped), true, false);
  const expected = shown(whole);
  assert.deepEqual(expected.map(m => [m.role, m.interrupted]), [['user', false], ['assistant', true]]);
  const live = new MessageDisplay(sid);
  live.ingestJsonl(Buffer.alloc(0), true, false);
  for (const line of stopped) live.ingestJsonl(encode([line]));
  assert.deepEqual(shown(live), expected, 'read one record at a time');
  for (const size of [1, 3, 8]) for (let cut = 1; cut < stopped.length; cut++) {
    assert.deepEqual(shown(paged(stopped, cut, size)), expected, `opened at line ${cut}, pages of ${size}`);
  }
  // The whole sample: the next prompt and the turns after it.
  assert.deepEqual(shown(paged(lines, 30, 5)), shown((() => { const d = new MessageDisplay(sid); d.ingestJsonl(encode(lines), true, false); return d; })()));
});

test('2.1.341 request records are passed over unread; one too long to read is no record missing', () => {
  const decoder = new JsonlDecoder();
  const read = decoder.push(encode(lines));
  const requests = lines.filter(line => line.startsWith('{"type":"api-request')).length;
  assert.ok(requests >= 5);
  assert.deepEqual([read.length, decoder.requestLines, decoder.invalidLines], [lines.length - requests, requests, 0]);
  // A request message as large as what it holds (a merged turn with a big tool result, say), whole or arriving in parts.
  const blob = JSON.stringify({ type: 'api-request-blob', sessionId: sid, hash: 'h', message: { role: 'user', content: 'x'.repeat(5000) } });
  const other = JSON.stringify({ type: 'user', sessionId: sid, uuid: 'u', parentUuid: null, message: { role: 'user', content: 'y'.repeat(5000) } });
  const small = new JsonlDecoder(1000);
  small.push(blob + '\n' + other + '\n');
  assert.deepEqual([small.requestLines, small.oversizedLines], [1, 1], 'only the record Lectern reads is missing');
  const parts = new JsonlDecoder(1000);
  parts.push(blob.slice(0, 2000));
  parts.push(blob.slice(2000) + '\n');
  assert.equal(parts.oversizedLines, 0);
  const display = new MessageDisplay(sid);
  display.ingestJsonl(encode(lines), true, false);
  assert.equal(display.notice, undefined);
});

test('2.1.341 discovery: a file of bookkeeping records alone (no uuid) holds no conversation', () => {
  const text = encode(lines.filter(line => !line.startsWith('{"parentUuid"'))).toString();
  assert.equal(missingCwdReason({ path: `/p/${sid}.jsonl`, head: text, tail: text }, Buffer.byteLength(text)), 'metadata');
});

test('2.1.341 the turn index on the target passes over request records', { skip: process.platform === 'win32' }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'lectern-records-'));
  const file = join(dir, sid + '.jsonl'), transport = new Transport();
  try {
    await writeFile(file, encode(lines));
    const { ino, size } = await stat(file);
    const tip = records.filter(record => typeof record.uuid === 'string').at(-1)!.uuid as string;
    const scan = await new TranscriptPages(transport, { id: 'w', name: 'w', kind: 'local', cwd: dir }, sid, [file]).turnIndex({ before: size, size, inode: String(ino) }, tip);
    const prompts = records.filter(record => record.type === 'user' && typeof (record.message as { content?: unknown }).content === 'string');
    assert.deepEqual(scan.entries.map(entry => entry.uuid), prompts.map(record => record.uuid));
    assert.deepEqual(prompts.map(record => (record.message as { content: string }).content), ['Tool stop ccm:rec-tool', 'Plain reply ccm:rec-text', 'Run a tool ccm:rec-run']);
  } finally {
    await transport.dispose();
    await rm(dir, { recursive: true, force: true });
  }
});
