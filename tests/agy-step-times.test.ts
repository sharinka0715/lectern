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
  if (python) execFileSync('python3', ['-c', 'import sqlite3, sys\nc = sqlite3.connect(sys.argv[1]); c.executescript(sys.stdin.read()); c.commit()', db], { input: sql });
  else execFileSync('sqlite3', [db], { input: sql });
  return { root, transcript: join(logs, 'transcript.jsonl'), db };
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
    assert.deepEqual(durations.map(record => record.timestamp), ['2026-12-09T11:02:11.122Z', '2026-12-09T11:02:38.034Z', '2026-12-09T11:02:48.040Z', '2026-12-09T11:03:42.419Z'],
      'the rewound "after compact" reply (step 15 then) has none: the row at 15 is another step now');
  } finally {
    await transport.dispose();
    process.env.HOME = saved;
    rmSync(root, { recursive: true, force: true });
  }
});
