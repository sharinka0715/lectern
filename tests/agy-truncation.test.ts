// Long fields agy cut short in its transcript ("\n<truncated N bytes>\n", the line's truncated_fields) read back from its
// conversation database (src/agy/truncation.ts). The sample is a real agy 1.5.27 turn against the fake gateway
// (scripts/agy-matrix/probe-truncated.mjs): its thinking, a write_file argument, a command's output and the reply text
// are all cut; the reply's middle holds MIDDLE-SENTINEL-REPLY, which the transcript leaves out.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AgyBackend } from '../src/agy/backend';
import { protobufFields } from '../src/agy/step-times';
import { translateLines, type TranscriptLine } from '../src/agy/transcript';
import { applyRestores, findTruncations, parseRestoreRows, restorable, restoreOutputBytes, restoreScripts } from '../src/agy/truncation';
import { Transport } from '../src/backend/transport';
import { MessageDisplay } from '../src/core/message-display';
import type { Workspace } from '../src/shared/types';

const conversation = 'd1806e77-480e-4f85-bc39-c89a3da8d742';
const fixture = (name: string) => readFileSync(new URL(`./fixtures/agy/${name}`, import.meta.url));
const has = (tool: string) => spawnSync('sh', ['-c', `command -v ${tool}`]).status === 0;
const python = has('python3') && spawnSync('python3', ['-c', 'import sqlite3']).status === 0 && process.platform !== 'darwin';
const skip = process.platform === 'win32' ? 'POSIX shell' : !python && !has('sqlite3') ? 'neither sqlite3 nor Python' : false;
const rows = JSON.parse(fixture('truncated.steps.json').toString('utf8')) as { idx: number; m: string; p: string }[];

/** A HOME with the sample's transcript and database (`edit`: changes to the rows first). */
function home(edit: (row: { idx: number; m: string; p: string }) => { idx: number; m: string; p: string } = row => row) {
  const root = mkdtempSync(join(tmpdir(), 'lectern-agy-cut-')), state = join(root, '.gemini', 'antigravity-cli');
  const logs = join(state, 'brain', conversation, '.system_generated', 'logs');
  mkdirSync(logs, { recursive: true });
  mkdirSync(join(state, 'conversations'));
  writeFileSync(join(logs, 'transcript.jsonl'), fixture('truncated.transcript.jsonl'));
  const sql = ['create table steps (idx integer, step_type integer not null default 0, status integer not null default 0, metadata blob, step_payload blob, primary key (idx));',
    ...rows.map(edit).map(row => `insert into steps (idx, metadata, step_payload) values (${row.idx}, x'${row.m}', ${row.p ? `x'${row.p}'` : 'null'});`)].join('\n');
  const db = join(state, 'conversations', `${conversation}.db`);
  if (python) execFileSync('python3', ['-c', 'import sqlite3, sys\nc = sqlite3.connect(sys.argv[1]); c.executescript(sys.stdin.read()); c.commit()', db], { input: sql });
  else execFileSync('sqlite3', [db], { input: sql });
  return { root, transcript: join(logs, 'transcript.jsonl') };
}
function lines(): TranscriptLine[] {
  const out: TranscriptLine[] = [];
  let offset = 0;
  for (const text of fixture('truncated.transcript.jsonl').toString('utf8').split('\n')) { if (text) out.push({ text, offset }); offset += Buffer.byteLength(text) + 1; }
  return out;
}
/** The cuts read back with the scripts run in `env` (HOME the sample's), and the lines' steps afterwards by index. */
function restore(env: NodeJS.ProcessEnv) {
  const source = lines(), found = findTruncations(source), cuts = restorable(found);
  const output = restoreScripts(conversation, cuts).map(script => execFileSync('/bin/sh', ['-c', script], { env: { ...process.env, ...env }, maxBuffer: restoreOutputBytes(cuts) }).toString('utf8')).join('');
  const result = applyRestores(source, found, cuts, parseRestoreRows(output));
  return { found, cuts, result, steps: new Map(result.lines.map(line => { const step = JSON.parse(line.text); return [step.step_index as number, step]; })) };
}
/** A field of a step's whole row (field 20, the reply: 1 its text, 3 its thinking, 7 its tool calls). */
function whole(idx: number, field: number): Uint8Array[] {
  const reply = protobufFields(Buffer.from(rows.find(row => row.idx === idx)!.p, 'hex')).find(([number]) => number === 20)![1] as Uint8Array;
  return protobufFields(reply).filter(([number]) => number === field).map(([, value]) => value as Uint8Array);
}
const text = (bytes: Uint8Array) => Buffer.from(bytes).toString('utf8');

test('agy truncation: the reply text, its thinking, a tool argument and a command output come back whole from the database', { skip }, () => {
  const { root } = home();
  try {
    const { found, cuts, result, steps } = restore({ HOME: root });
    assert.deepEqual(found.cuts.map(cut => [cut.step, cut.kind, cut.path.join('.')]),
      [[1, 'span', 'thinking'], [1, 'call', 'tool_calls.0.args.Content'], [3, 'span', 'content'], [4, 'span', 'content']]);
    assert.equal(cuts.length, 4);
    assert.deepEqual([result.restored, result.left], [4, 0]);
    assert.ok(!result.lines.some(line => /\\n<truncated \d+ bytes>(?:\\n|")/.test(line.text)), 'no marker of the transcript\'s left');
    assert.equal(steps.get(4).content, text(whole(4, 1)[0]), 'the reply as the database has it');
    assert.match(steps.get(4).content, /MIDDLE-SENTINEL-REPLY/);
    assert.equal(steps.get(1).thinking, text(whole(1, 3)[0]));
    assert.match(steps.get(1).thinking, /MIDDLE-SENTINEL-THOUGHT/);
    const call = protobufFields(whole(1, 7)[0]).find(([number]) => number === 3)![1] as Uint8Array;
    assert.equal(JSON.parse(steps.get(1).tool_calls[0].args.Content), JSON.parse(text(call)).Content);
    assert.match(JSON.parse(steps.get(1).tool_calls[0].args.Content), /MIDDLE-SENTINEL-FILE/);
    // The command's result as the model had it: agy itself left the middle of a long output out there (the whole output is
    // in the file the result names), and says so in its own words.
    assert.match(steps.get(3).content, /^Created At: [\s\S]*\r\n1001\r\n<truncated 3476 of 13362 bytes from the middle of the output>\n577\r\n1578\r\n[\s\S]*\r\n2400\r\n$/);
    // As shown: the reply's middle is there, and the write's content.
    const display = new MessageDisplay(conversation);
    display.ingestJsonl(translateLines(result.lines, { conversation, cwd: '/w' }).map(record => JSON.stringify(record)).join('\n') + '\n', true, false);
    const replies = display.getMessages().filter(message => message.role === 'assistant');
    assert.match(replies.at(-1)!.text, /第 A\.29 段[\s\S]*MIDDLE-SENTINEL-REPLY[\s\S]*第 B\.0 段/);
    assert.match(replies.at(-1)!.tools.find(tool => tool.name === 'Write')!.input, /MIDDLE-SENTINEL-FILE/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('agy truncation: with no sqlite3 or Python, or a row that is another step now, the place says what was left out', { skip }, () => {
  // Step 4's row: created an hour before the line says (its metadata field 1, a Timestamp { 1: seconds }).
  const varint = (value: number) => { const out: number[] = []; for (; value >= 128; value = Math.floor(value / 128)) out.push(value % 128 | 128); return [...out, value]; };
  const seconds = varint(Date.parse(JSON.parse(lines()[4].text).created_at) / 1000 - 3600), earlier = Buffer.from([0x0a, seconds.length + 1, 0x08, ...seconds]).toString('hex');
  const { root } = home(row => row.idx === 4 ? { ...row, m: earlier } : row);
  try {
    // A rewind gave step 4's index to another step: its reply keeps the cut.
    const rewound = restore({ HOME: root });
    assert.deepEqual([rewound.result.restored, rewound.result.left], [3, 1]);
    assert.doesNotMatch(rewound.steps.get(4).content, /MIDDLE-SENTINEL-REPLY|<truncated/);
    assert.match(rewound.steps.get(4).content, /\n\[Antigravity CLI's transcript leaves \d+ bytes out here, and Lectern couldn't read them back from its database\]\n|\n〔Antigravity CLI 的会话记录在这里省去了 \d+ 字节，Lectern 没能从它的数据库读回〕\n/);
    // Neither tool: nothing read back; the text fields say so, a tool argument (JSON) keeps agy's marker.
    const bin = join(root, 'bin');
    mkdirSync(bin);
    for (const tool of ['uname', 'printf', 'cat']) if (has(tool)) symlinkSync(execFileSync('sh', ['-c', `command -v ${tool}`]).toString().trim(), join(bin, tool));
    const none = restore({ HOME: root, PATH: bin });
    assert.deepEqual([none.result.restored, none.result.left], [0, 4]);
    assert.doesNotMatch(none.steps.get(1).thinking + none.steps.get(3).content + none.steps.get(4).content, /<truncated \d+ bytes>/);
    assert.match(none.steps.get(1).tool_calls[0].args.Content, /\n<truncated \d+ bytes>$/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('agy truncation: a cut whose last 256 bytes before it are not together in the row is found by the last 64', { skip }, () => {
  // A byte changed 100 bytes before the reply's cut, in each copy of the reply in its row (as a compaction summary whose
  // text crosses a field boundary there): the long anchor is not in the row, the short one is, and the check still holds.
  const cut = findTruncations(lines()).cuts.find(item => item.step === 4 && item.kind === 'span')!;
  if (cut.kind !== 'span') throw new Error('span');
  const before = cut.head.subarray(-256).toString('hex'), changed = cut.head.subarray(-256).toString('hex').replace(/^(.{312})../, '$1ff');
  const { root } = home(row => row.idx === 4 ? { ...row, p: row.p.split(before).join(changed) } : row);
  try {
    assert.ok(rows.find(row => row.idx === 4)!.p.includes(before));
    const { result, steps } = restore({ HOME: root });
    assert.equal(result.restored, 4);
    assert.match(steps.get(4).content, /MIDDLE-SENTINEL-REPLY/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('agy truncation: many cuts make several commands, each one argument of sh -c under the 128 KiB limit', () => {
  const head = 'x'.repeat(2048), tail = 'y'.repeat(2048);
  const many: TranscriptLine[] = Array.from({ length: 300 }, (_, index) => ({ offset: index * 5000, text: JSON.stringify({ step_index: index, type: 'GENERIC', status: 'DONE',
    created_at: '2026-12-10T08:41:05Z', content: `${head}${index}\n<truncated ${1000 + index} bytes>\n${tail}`, truncated_fields: ['content'] }) }));
  const cuts = restorable(findTruncations(many)), scripts = restoreScripts(conversation, cuts);
  assert.equal(cuts.length, 300);
  assert.ok(scripts.length > 1 && scripts.every(script => Buffer.byteLength(script) < 64 * 1024), scripts.map(script => script.length).join(' '));
  assert.equal(scripts.join('\n').match(/select \d+ as k, m, p/g)?.length, 600, 'each cut asked once (each query is there for sqlite3 and for Python)');
});

test('agy truncation: the session\'s reads and its older pages bring the whole reply (AgyBackend)', { skip }, async () => {
  const { root, transcript } = home(), saved = process.env.HOME;
  process.env.HOME = root;
  const transport = new Transport(undefined, {});
  try {
    // No pane here (no tmux): the transcript is read all the same.
    const backend = new AgyBackend(transport, () => 'true');
    const workspace: Workspace = { id: 'w', name: 'w', kind: 'local', cwd: root, agent: 'agy' };
    const reply = (jsonl: Buffer) => jsonl.toString('utf8').trim().split('\n').map(line => JSON.parse(line))
      .filter(record => record.type === 'assistant').flatMap(record => record.message.content).filter(block => block.type === 'text').map(block => block.text).join('\n');
    const read = await backend.readSession(workspace, conversation);
    assert.match(reply(read.jsonl), /第 A\.29 段[\s\S]*MIDDLE-SENTINEL-REPLY[\s\S]*第 B\.0 段/);
    assert.doesNotMatch(read.jsonl.toString('utf8'), /\\n<truncated \d+ bytes>/);
    const { size, ino } = statSync(transcript);
    const page = await backend.readOlderHistory(workspace, conversation, { before: size, inode: String(ino), size }, 1);
    assert.match(reply(page.jsonl), /MIDDLE-SENTINEL-REPLY/);
  } finally {
    await transport.dispose();
    process.env.HOME = saved;
    rmSync(root, { recursive: true, force: true });
  }
});
