import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { agyActivityScript, agyStepOutputScript, agyTaskOutputScript, commandOutput, foregroundSamples, outputLines, parseStepPayloads } from '../src/agy/tasks';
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
