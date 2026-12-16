import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { agyActivityScript, agyStepOutputScript, agyTaskOutputScript, agyTaskStatesScript, commandOutput, foregroundSamples, outputLines, parseStepPayloads, parseTaskStates, taskStateSamples } from '../src/agy/tasks';
import { foregroundCommands } from '../src/agy/backend';
import { decodeActivityFiles } from '../src/backend/activity-files';
import { decodeTaskOutput } from '../src/backend/task-output-files';
import { SessionActivityStore } from '../src/core/session-activity';
import { liveShells } from '../src/shared/activity';

const fixture = (name: string) => readFile(new URL(`./fixtures/agy/${name}`, import.meta.url), 'utf8');
const command = 'for i in $(seq 1 6); do echo row $i; sleep 1; done';
const conversation = '9edf221d-0d5a-4981-a84e-341d846f32f3';
const posix = process.platform !== 'win32';

test('agy tasks: a foreground command\'s output so far, from its step in agy\'s database', async () => {
  // Payloads read from a real agy (1.5.27) while the command ran and after it ended.
  const running = parseStepPayloads(await fixture('command-payload-running.txt'));
  assert.equal(commandOutput(running.get(2)!.payload, command), 'row 1\r\nrow 2\r\nrow 3\r\nrow 4\r\n');
  const done = parseStepPayloads(await fixture('command-payload-done.txt'));
  assert.equal(commandOutput(done.get(2)!.payload, command), 'row 1\r\nrow 2\r\nrow 3\r\nrow 4\r\nrow 5\r\nrow 6\r\n');
  assert.deepEqual(foregroundSamples(running, [{ toolId: 'toolu_agy_0123456789abcdef_0', step: 2, command }]),
    [{ taskId: 'toolu_agy_0123456789abcdef_0', stamp: '0:734:0', tail: 'row 1\r\nrow 2\r\nrow 3\r\nrow 4\r\n', clipped: false, lines: 4 }]);
  // Another command, another step, or a payload cut short (larger than what was read): nothing.
  assert.equal(commandOutput(running.get(2)!.payload, 'echo other'), undefined);
  assert.deepEqual(foregroundSamples(running, [{ toolId: 't', step: 3, command }]), []);
  const cut = new Map([[2, { size: 734, payload: running.get(2)!.payload.subarray(0, 600) }]]);
  assert.deepEqual(foregroundSamples(cut, [{ toolId: 't', step: 2, command }]), []);
  assert.equal(outputLines(''), 0);
  assert.equal(outputLines('a\r\nb'), 2);
  assert.equal(outputLines('a\nb\n'), 2);
});

test('agy tasks: Bash calls run in the foreground until their result', () => {
  const call = (id: string, name = 'Bash') => ({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input: { command: `run ${id}` } }] } });
  const result = (id: string) => ({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] } });
  const running = foregroundCommands(new Map(), [call('a'), call('b'), call('c', 'Read'), result('a')]);
  assert.deepEqual([...running], [['b', 'run b']]);
  assert.deepEqual([...foregroundCommands(running, [result('b')])], []);
});

test('agy tasks: a foreground command\'s line count reaches its live card', () => {
  const store = new SessionActivityStore('s');
  store.ingest([{ type: 'assistant', sessionId: 's', timestamp: '2026-12-09T10:00:00Z', message: { content: [{ type: 'tool_use', id: 'toolu_agy_x_0', name: 'Bash', input: { command } }] } }]);
  store.samples([{ taskId: 'toolu_agy_x_0', stamp: '0:734:0', tail: 'row 1\r\nrow 2\r\n', clipped: false, lines: 2 }]);
  assert.equal(liveShells(store.snapshot(true)).get('toolu_agy_x_0')?.lines, 2);
  // A sample without a line count is a task's (by task id), never a foreground command's.
  store.samples([{ taskId: 'toolu_agy_x_0', stamp: '0:1:0', tail: 'x', clipped: false }]);
  assert.equal(store.snapshot(true)[0].output, 'row 1\nrow 2\n');
});

test('agy tasks: background task logs, read only from the conversation\'s own task folder', { skip: !posix }, async () => {
  const home = await mkdtemp(path.join(tmpdir(), 'lectern-agy-tasks-'));
  try {
    const tasks = path.join(home, '.gemini/antigravity-cli/brain', conversation, '.system_generated/tasks');
    await mkdir(tasks, { recursive: true });
    await writeFile(path.join(tasks, 'task-2.log'), 'line 1\r\nline 2\r\n');
    const run = (script: string) => execFileSync('sh', ['-c', script], { env: { ...process.env, HOME: home } });
    const read = decodeTaskOutput(run(agyTaskOutputScript(conversation, 'task-2', { limit: 4096 })));
    assert.ok(read.found && !read.unchanged && read.bytes.toString() === 'line 1\r\nline 2\r\n');
    assert.deepEqual(decodeTaskOutput(run(agyTaskOutputScript(conversation, 'task-3', { limit: 4096 }))), { found: false });
    const samples = decodeActivityFiles(run(agyActivityScript(conversation, [{ kind: 'shell', taskId: 'task-2' }, { kind: 'agent', taskId: conversation }])));
    assert.deepEqual(samples.map(sample => [sample.taskId, sample.tail]), [['task-2', 'line 1\r\nline 2\r\n']]);
    assert.throws(() => agyTaskOutputScript(conversation, '../task-2', { limit: 1 }));
    // A link in place of the task folder is not followed.
    const other = path.join(home, 'elsewhere');
    await mkdir(other);
    await writeFile(path.join(other, 'task-9.log'), 'secret');
    const linked = path.join(home, '.gemini/antigravity-cli/brain/aaaaaaaa-0d5a-4981-a84e-341d846f32f3/.system_generated');
    await mkdir(linked, { recursive: true });
    await symlink(other, path.join(linked, 'tasks'));
    assert.deepEqual(decodeTaskOutput(run(agyTaskOutputScript('aaaaaaaa-0d5a-4981-a84e-341d846f32f3', 'task-9', { limit: 4096 }))), { found: false });
  } finally { await rm(home, { recursive: true, force: true }); }
});

const hasPython = (() => { try { execFileSync('python3', ['-c', 'import sqlite3']); return true; } catch { return false; } })();
test('agy tasks: the step payloads come from agy\'s conversation database (agySqliteScript: sqlite3, else Python)', { skip: !posix || !hasPython }, async () => {
  const home = await mkdtemp(path.join(tmpdir(), 'lectern-agy-steps-'));
  try {
    const folder = path.join(home, '.gemini/antigravity-cli/conversations');
    await mkdir(folder, { recursive: true });
    const [{ p: hex }] = JSON.parse(await fixture('command-payload-running.txt')) as { p: string }[];
    execFileSync('python3', ['-c', `import sqlite3, sys
c = sqlite3.connect(sys.argv[1])
c.execute('pragma journal_mode=wal')
c.execute('create table steps (idx integer primary key, step_type integer, status integer, step_payload blob)')
c.execute('insert into steps values (1, 15, 3, ?)', (b'planner',))
c.execute('insert into steps values (2, 132, 2, ?)', (bytes.fromhex(sys.argv[2]),))
c.commit()`, path.join(folder, `${conversation}.db`), hex]);
    const rows = execFileSync('sh', ['-c', agyStepOutputScript(conversation, [2, 2, -1])], { env: { ...process.env, HOME: home } }).toString();
    const payloads = parseStepPayloads(rows);
    assert.deepEqual([...payloads.keys()], [2]);
    assert.equal(commandOutput(payloads.get(2)!.payload, command), 'row 1\r\nrow 2\r\nrow 3\r\nrow 4\r\n');
    assert.equal(agyStepOutputScript(conversation, []), '');
    // Neither sqlite3 nor Python, or no rows: nothing.
    assert.deepEqual([...parseStepPayloads('none').keys()], []);
    assert.deepEqual([...parseStepPayloads('[]').keys()], []);
  } finally { await rm(home, { recursive: true, force: true }); }
});

const varint = (n: number) => {
  const bytes: number[] = [];
  for (let v = BigInt(n) & 0xffffffffffffffffn; ; v >>= 7n) {
    const b = Number(v & 0x7fn);
    bytes.push(v > 0x7fn ? b | 0x80 : b);
    if (v <= 0x7fn) break;
  }
  return Buffer.from(bytes);
};
const pbVar = (field: number, value: number) => Buffer.concat([varint(field * 8), varint(value)]);
const pbBytes = (field: number, data: Buffer | string) => {
  const buf = typeof data === 'string' ? Buffer.from(data) : data;
  return Buffer.concat([varint(field * 8 + 2), varint(buf.length), buf]);
};
const pbTs = (sec: number) => pbVar(1, sec);
const pbGeneric = (status: number, text: string, typeUrl: string, detail: Buffer) => Buffer.concat([
  pbVar(4, status),
  pbBytes(140, pbBytes(2, Buffer.concat([pbBytes(1, text), pbBytes(6, Buffer.concat([pbBytes(1, typeUrl), pbBytes(2, detail)]))]))),
]);

test('agy tasks: database task state reconciliation covers schedules and commands while ignoring running or rewound steps', { skip: !posix || !hasPython }, async () => {
  const home = await mkdtemp(path.join(tmpdir(), 'lectern-agy-tstates-'));
  try {
    const folder = path.join(home, '.gemini/antigravity-cli/conversations');
    await mkdir(folder, { recursive: true });
    const t0 = 1797400000, t1 = t0 + 10;
    const metaRun = pbBytes(1, pbTs(t0)), metaEnd = Buffer.concat([pbBytes(1, pbTs(t0)), pbBytes(8, pbTs(t1))]), metaRewound = Buffer.concat([pbBytes(1, pbTs(t0 + 60)), pbBytes(8, pbTs(t0 + 70))]);
    const schedType = 'type.googleapis.com/exa.cortex.core.tools.Schedule', cmdType = 'type.googleapis.com/exa.cortex.core.tools.RunCommand';
    const rowsData: [number, number, Buffer, Buffer][] = [
      [2, 2, metaRun, pbVar(4, 2)], // still running cron
      [3, 3, metaEnd, pbGeneric(3, 'Duration: 2s\nTimer cancelled early: met.', schedType, Buffer.concat([pbBytes(1, 'timer'), pbBytes(2, 'cancelled_early')]))],
      [4, 3, metaEnd, pbGeneric(3, 'Duration: 2s', schedType, Buffer.concat([pbBytes(1, 'timer'), pbBytes(2, 'fired')]))],
      [5, 6, metaEnd, pbGeneric(6, 'Command was terminated.', cmdType, pbVar(1, -1))],
      [6, 3, metaEnd, pbGeneric(3, 'Duration: 2s\nCommand exited with code 3.', cmdType, pbVar(1, 3))],
      [7, 3, metaEnd, pbGeneric(3, 'Duration: 1s', cmdType, Buffer.alloc(0))], // proto3 omits exit_code = 0
      [8, 3, metaRewound, pbGeneric(3, 'Duration: 1s', schedType, Buffer.concat([pbBytes(1, 'timer'), pbBytes(2, 'cancelled')]))],
    ];
    execFileSync('python3', ['-u', '-c', `import json, sqlite3, sys
c = sqlite3.connect(sys.argv[1])
c.execute('create table steps (idx integer primary key, step_type integer, status integer, metadata blob, step_payload blob)')
for idx, st, m, p in json.loads(sys.argv[2]):
    c.execute('insert into steps values (?, 132, ?, ?, ?)', (idx, st, bytes.fromhex(m), bytes.fromhex(p)))
c.commit()`, path.join(folder, `${conversation}.db`), JSON.stringify(rowsData.map(([i, s, m, p]) => [i, s, m.toString('hex'), p.toString('hex')]))]);
    const createdAt = new Date(t0 * 1000).toISOString();
    const targets = [
      ...[2, 3, 4, 8].map(n => ({ kind: 'schedule' as const, taskId: `task-${n}`, running: true, createdAt })),
      ...[5, 6, 7].map(n => ({ kind: 'shell' as const, taskId: `task-${n}`, running: true, createdAt })),
    ];
    assert.equal(agyTaskStatesScript(conversation, [{ kind: 'schedule', taskId: 'task-2', running: false }]), '');
    const raw = execFileSync('sh', ['-c', agyTaskStatesScript(conversation, targets)], { env: { ...process.env, HOME: home } }).toString();
    const samples = taskStateSamples(parseTaskStates(raw), targets, (t1 + 10) * 1000);
    const byTask = new Map(samples.map(s => [s.taskId, s]));
    assert.equal(byTask.has('task-2'), false, 'running cron stays running');
    assert.equal(byTask.has('task-8'), false, 'rewound step with mismatched created time is ignored');
    assert.deepEqual([byTask.get('task-3')?.status, byTask.get('task-3')?.summary], ['stopped', 'Timer cancelled early: met.']);
    assert.equal(byTask.get('task-4')?.status, 'completed');
    assert.equal(byTask.get('task-5')?.status, 'stopped');
    assert.deepEqual([byTask.get('task-6')?.status, byTask.get('task-6')?.exitCode], ['failed', 3]);
    assert.deepEqual([byTask.get('task-7')?.status, byTask.get('task-7')?.exitCode], ['completed', 0]);
  } finally { await rm(home, { recursive: true, force: true }); }
});
