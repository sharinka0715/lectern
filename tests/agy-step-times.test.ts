// When an Antigravity CLI reply ended, read from agy's conversation database in the same command as the transcript
// (src/agy/step-times.ts): sqlite3 or Python, the rows of the replies in the bytes read, and none when neither can read
// it. The database and transcript are a real agy 1.5.27 run against the fake gateway (tests/fixtures/agy/timed.*).
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AgyBackend } from '../src/agy/backend';
import { agyTranscriptPath } from '../src/agy/discovery';
import { decodeWindow, transcriptWindowScript } from '../src/agy/read';
import { Transport } from '../src/backend/transport';
import { MessageDisplay } from '../src/core/message-display';
import type { Workspace } from '../src/shared/types';

const conversation = 'be0097dd-15d3-4e39-8787-397334240bcb';
const fixture = (name: string) => readFileSync(new URL(`./fixtures/agy/${name}`, import.meta.url));
const has = (tool: string) => spawnSync('sh', ['-c', `command -v ${tool}`]).status === 0;
const python = has('python3') && spawnSync('python3', ['-c', 'import sqlite3']).status === 0 && process.platform !== 'darwin';
const skip = process.platform === 'win32' ? 'POSIX shell' : !python && !has('sqlite3') ? 'neither sqlite3 nor Python' : false;

/** A HOME with agy's transcript and database of the sample conversation (the steps table as agy's has it). */
function home() {
  const root = mkdtempSync(join(tmpdir(), 'lectern-agy-times-')), state = join(root, '.gemini', 'antigravity-cli');
  const logs = join(state, 'brain', conversation, '.system_generated', 'logs');
  mkdirSync(logs, { recursive: true });
  mkdirSync(join(state, 'conversations'));
  writeFileSync(join(logs, 'transcript.jsonl'), fixture('timed.transcript.jsonl'));
  const rows = JSON.parse(fixture('timed.steps.json').toString('utf8')) as { idx: number; m: string }[];
  const sql = ['create table steps (idx integer, step_type integer not null default 0, status integer not null default 0, metadata blob, primary key (idx));',
    ...rows.map(row => `insert into steps (idx, metadata) values (${row.idx}, x'${row.m}');`)].join('\n');
  const db = join(state, 'conversations', `${conversation}.db`);
  execSql(db, sql);
  return { root, transcript: join(logs, 'transcript.jsonl'), db };
}
/** Runs SQL on a database file (Python's sqlite3, else the sqlite3 command). */
function execSql(db: string, sql: string) {
  if (python) execFileSync('python3', ['-c', 'import sqlite3, sys\nc = sqlite3.connect(sys.argv[1]); c.executescript(sys.stdin.read()); c.commit()', db], { input: sql });
  else execFileSync('sqlite3', [db], { input: sql });
}
const run = (script: string, env: NodeJS.ProcessEnv) => decodeWindow(execFileSync('/bin/sh', ['-c', script], { env: { ...process.env, ...env } }));
const ended = (times: Map<number, { ended?: number }> | undefined) => [...times ?? []].map(([index, time]) => [index, time.ended && new Date(time.ended).toISOString()]);

test('agy step times: the replies that end a turn in the bytes read, from the database, in the same command', { skip }, () => {
  const { root, transcript, db } = home();
  try {
    const path = agyTranscriptPath(conversation), env = { HOME: root };
    const whole = run(transcriptWindowScript(path, undefined, 1 << 20, 1 << 20, undefined, { conversation }), env);
    assert.equal(whole.start, 0);
    // Replies that end a turn or were stopped (5 and 9 call tools; 13 and 15 as the database has them now: after the rewind).
    assert.deepEqual(ended(whole.times).sort((a, b) => +a[0]! - +b[0]!), [[1, '2026-12-09T11:02:11.122Z'], [3, '2026-12-09T11:02:27.049Z'],
      [7, '2026-12-09T11:02:38.034Z'], [11, '2026-12-09T11:02:48.040Z'], [13, '2026-12-09T11:03:42.419Z'], [15, '2026-12-09T11:04:36.936Z']]);
    // A live read that goes on in the middle of a line: from that line's start (the part read before has its index).
    const text = readFileSync(transcript), lineStart = text.lastIndexOf('{"step_index":13,');
    const cursor = { inode: String(statSync(transcript).ino), offset: lineStart + 20 };
    const goingOn = run(transcriptWindowScript(path, cursor, 1 << 20, 1 << 20, false, { conversation, from: lineStart }), env);
    assert.equal(goingOn.start, cursor.offset);
    assert.deepEqual(ended(goingOn.times), [[13, '2026-12-09T11:03:42.419Z']]);
    assert.deepEqual(ended(run(transcriptWindowScript(path, cursor, 1 << 20, 1 << 20, false, { conversation }), env).times), [], 'from the cursor only: no reply starts there');
    // No sqlite3 and no Python: not read (no end times at all); no database file: none either.
    const bin = join(root, 'bin');
    mkdirSync(bin);
    for (const tool of ['ls', 'awk', 'wc', 'tr', 'tail', 'head', 'uname', 'cat']) symlinkSync(execFileSync('sh', ['-c', `command -v ${tool}`]).toString().trim(), join(bin, tool));
    assert.equal(run(transcriptWindowScript(path, undefined, 1 << 20, 1 << 20, undefined, { conversation }), { ...env, PATH: bin }).times, undefined);
    rmSync(db);
    assert.deepEqual(ended(run(transcriptWindowScript(path, undefined, 1 << 20, 1 << 20, undefined, { conversation }), env).times), []);
    assert.equal(run(transcriptWindowScript(path, undefined), env).times, undefined, 'not asked for');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
test('agy step times: an incomplete live line waits for LF but previous steps still resolve on idle polls', { skip }, () => {
  const { root, transcript } = home();
  try {
    const path = agyTranscriptPath(conversation);
    const head = '{"step_index":1,"type":"PLANNER_RESPONSE","status":"DONE","content":"growing';
    writeFileSync(transcript, head);
    const inode = String(statSync(transcript).ino);
    for (const perl of [false, true]) {
      const read = (offset: number, steps?: number[]) => run(transcriptWindowScript(path, { inode, offset },
        undefined, undefined, false, { conversation, from: 0, steps }, perl), { HOME: root });
      writeFileSync(transcript, head);
      assert.deepEqual(ended(read(head.length).times), []);
      assert.deepEqual(ended(read(head.length, [3]).times), [[3, '2026-12-09T11:02:27.049Z']]);
      writeFileSync(transcript, head + '...');
      assert.deepEqual(ended(read(head.length).times), []);
      writeFileSync(transcript, head + '..."}\n');
      const complete = read(head.length + 3);
      assert.equal(complete.data.toString(), '"}\n');
      assert.deepEqual(ended(complete.times), [[1, '2026-12-09T11:02:11.122Z']]);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});


test('agy step times: an older page brings its replies\' end times (AgyBackend.readOlderHistory)', { skip }, async () => {
  const { root, transcript } = home(), saved = process.env.HOME;
  process.env.HOME = root;
  const transport = new Transport(undefined, {});
  try {
    const backend = new AgyBackend(transport, (...args) => ['tmux', ...args].join(' '));
    const workspace: Workspace = { id: 'w', name: 'w', kind: 'local', cwd: root, agent: 'agy' };
    const { size, ino } = statSync(transcript);
    const page = await backend.readOlderHistory(workspace, conversation, { before: size, inode: String(ino), size }, 1);
    const durations = page.jsonl.toString('utf8').trim().split('\n').map(line => JSON.parse(line)).filter(record => record.subtype === 'turn_duration');
    assert.deepEqual(durations.map(record => record.timestamp), ['2026-12-09T11:02:11.122Z', '2026-12-09T11:02:38.034Z', '2026-12-09T11:02:48.040Z', undefined, '2026-12-09T11:03:42.419Z'],
      'the rewound "after compact" reply (step 15 then) ends its turn with no time: the row at 15 is another step now');
  } finally {
    await transport.dispose();
    process.env.HOME = saved;
    rmSync(root, { recursive: true, force: true });
  }
});

test('agy step times: a reply read before the database has its end gets it on a later poll; the turn is over meanwhile', { skip }, async t => {
  const { root, transcript, db } = home(), saved = process.env.HOME;
  const lines = fixture('timed.transcript.jsonl').toString('utf8').split('\n');
  const rows = new Map((JSON.parse(fixture('timed.steps.json').toString('utf8')) as { idx: number; m: string }[]).map(row => [row.idx, row.m]));
  // The prompt only; its reply's row is there but not completed yet (field 7 unset: here, the prompt's own metadata).
  writeFileSync(transcript, lines[0] + '\n');
  execSql(db, `delete from steps where idx > 0; insert into steps (idx, metadata) values (1, x'${rows.get(0)}');`);
  process.env.HOME = root;
  const transport = new Transport(undefined, {});
  try {
    // No pane here (no tmux): the transcript is read all the same.
    const backend = new AgyBackend(transport, () => 'true');
    const workspace: Workspace = { id: 'w', name: 'w', kind: 'local', cwd: root, agent: 'agy' };
    const display = new MessageDisplay(conversation);
    const read = async () => {
      const result = await backend.readSession(workspace, conversation);
      display.ingestJsonl(result.jsonl, result.reset, result.reset ? !!result.olderCursor : undefined);
      return result;
    };
    const reply = () => display.getMessages().find(message => message.role === 'assistant');
    assert.equal((await read()).reset, true);
    writeFileSync(transcript, lines.slice(0, 2).join('\n') + '\n');
    await read();
    assert.equal(reply()?.text, 'part one. part two. part three.');
    assert.equal(reply()?.timing, undefined, 'no end known yet: no time made up');
    assert.equal(display.status, 'idle', 'the turn is over all the same');
    // A screen still painting the reply cannot reopen it (the turn has its end record).
    display.ingestPreview(() => ({ status: 'working', text: 'part one. part two. part three. and more', anchored: true, reason: 'prompt-anchor' }));
    display.ingestPreview(() => ({ status: 'idle', text: '', anchored: false, reason: 'empty' }));
    assert.equal(display.status, 'idle');
    // Still no end in the next poll; then agy completes the row: the poll after that brings the time, no new line read.
    await read();
    assert.equal(reply()?.timing, undefined);
    execSql(db, `update steps set metadata = x'${rows.get(1)}' where idx = 1;`);
    const settled = await read();
    assert.ok(settled.jsonl.length > 0 && !settled.reset);
    assert.deepEqual(reply()?.timing, { at: '2026-12-09T11:02:11.122Z', wallMs: 7122 });
    // Asked for no longer once known; a reply whose end never comes is let go after a minute.
    writeFileSync(transcript, lines.slice(0, 4).join('\n') + '\n');
    execSql(db, `insert into steps (idx, metadata) values (3, x'${rows.get(2)}');`);
    await read();
    const stopped = () => display.getMessages().filter(message => message.role === 'assistant')[1];
    assert.equal(stopped()?.interrupted, true);
    assert.equal(stopped()?.timing, undefined);
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 61_000 });
    await read();
    execSql(db, `update steps set metadata = x'${rows.get(3)}' where idx = 3;`);
    assert.equal((await read()).jsonl.length, 0, 'given up: not asked for again');
    assert.equal(stopped()?.timing, undefined);
  } finally {
    await transport.dispose();
    process.env.HOME = saved;
    rmSync(root, { recursive: true, force: true });
  }
});
