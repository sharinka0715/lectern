import { fixtureClaudeConfig } from './helpers/claude-config';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { appendFile, mkdir, mkdtemp, realpath, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { Backend, projectSlug } from '../src/backend';
import { applySubagentShells, subagentShellScript, subagentShellState } from '../src/backend/subagent-shells';
import { backgroundCounts } from '../src/core/background-work';
import type { JsonRecord } from '../src/core/jsonl';
import { SessionActivityStore } from '../src/core/session-activity';
import { mergeSubagentShells, SubagentShellSamples, type SubagentShellContext } from '../src/core/subagent-shells';
import type { SessionActivity } from '../src/shared/activity';
import type { Workspace } from '../src/shared/types';
import { taskEntries } from '../src/renderer/task-entries';

// tests/fixtures/subagent-shells-<version>: the cc-matrix sandbox (scripts/cc-matrix/probe-subagent-shells.mjs,
// fake API) with Claude Code 2.1.300 and 2.1.340, trimmed to the records about tasks. A background subagent
// starts four background commands: a long one (still running after the subagent reported), two short ones
// ending together while it waits for the model (one joined notice, after a preamble) and one it stops itself
// with TaskStop (no notice). The main transcript has the subagent's launch and its notices, and queues the
// notices of the subagent's shells too (enqueue, then remove when the subagent takes them).
const versions = ['2.1.300', '2.1.340'] as const;
function load(version: string) {
  const dir = new URL(`./fixtures/subagent-shells-${version}/`, import.meta.url);
  const name = readdirSync(dir).find(entry => /^agent-.*\.jsonl$/.test(entry))!;
  const lines = readFileSync(new URL(name, dir), 'utf8').split('\n').filter(Boolean);
  const main = readFileSync(new URL('session.jsonl', dir), 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line) as JsonRecord);
  const agentId = name.slice(6, -6), sid = String(JSON.parse(lines[0]).sessionId);
  return { lines, main, agentId, sid };
}
const byTitle = (shells: readonly SessionActivity[]) => Object.fromEntries(shells.map(shell => [shell.title, shell.status]));
const posix = { skip: process.platform === 'win32' ? 'Local POSIX fixture; Windows runs no local commands' : false };

async function backendFixture(t: TestContext, sid: string) {
  const cwd = await realpath(await mkdtemp(join(tmpdir(), 'lectern-subagent-shells-')));
  const workspace: Workspace = { id: 'subagent-shells', name: 'Subagent shells', kind: 'local', cwd };
  fixtureClaudeConfig(join(cwd, 'config'));
  const project = join(cwd, 'config', 'projects', projectSlug(cwd)), folder = join(project, sid, 'subagents');
  await mkdir(folder, { recursive: true });
  await writeFile(join(project, sid + '.jsonl'), [{ type: 'user', uuid: 'u', sessionId: sid, cwd, version: '2.1.340', message: { content: 'Start' } },
    { type: 'assistant', uuid: 'a', parentUuid: 'u', sessionId: sid, cwd, version: '2.1.340', message: { id: 'm', content: [{ type: 'text', text: 'Started.' }], stop_reason: 'end_turn' } }]
    .map(row => JSON.stringify(row)).join('\n') + '\n');
  const backend = new Backend({ tmuxSocket: 'subagent-shells-' + sid.slice(0, 8), claudeCommand: 'false' });
  t.after(async () => { await backend.dispose(); await rm(cwd, { recursive: true, force: true }); });
  return { workspace, folder, backend };
}

test('the session poll follows the background shells a subagent starts, from its own transcript (2.1.300, 2.1.340)', posix, async t => {
  for (const version of versions) {
    const { lines, agentId, sid } = load(version);
    const { workspace, folder, backend } = await backendFixture(t, sid);
    const file = join(folder, `agent-${agentId}.jsonl`);
    const poll = async () => (await backend.readSession(workspace, sid, false, [], true, false, true, false, false, true)).subagentShells!;
    // Up to the long command's notice (the record that delivers it, not 2.1.340's copy of the model request).
    const cut = lines.findIndex(line => line.includes('<task-notification>') && line.includes('Long helper command') && JSON.parse(line).type === 'user');
    assert.ok(cut > 0, version);
    await writeFile(file, lines.slice(0, cut).join('\n') + '\n');
    const running = await poll();
    assert.deepEqual(byTitle(running.shells), { 'Long helper command': 'running', 'Short helper command A': 'completed',
      'Short helper command B': 'completed', 'Stopped helper command': 'stopped' }, `${version}: the joined notice ends both short ones, TaskStop the stopped one`);
    for (const shell of running.shells) {
      assert.deepEqual([shell.kind, shell.background, shell.subagent], ['shell', true, { id: agentId }], version);
      assert.ok(shell.taskId && shell.command && shell.cwd === '/tmp/ccm-sandbox/work' && shell.startedAt, version);
    }
    assert.equal(running.shells.find(shell => shell.title === 'Short helper command A')!.exitCode, 0);
    // Nothing new: the same listing.
    assert.equal((await poll()).revision, running.revision, version);
    await appendFile(file, lines.slice(cut).join('\n') + '\n');
    const ended = await poll();
    assert.ok(ended.revision > running.revision, version);
    const long = ended.shells.find(shell => shell.title === 'Long helper command')!;
    assert.deepEqual([long.status, long.exitCode], ['completed', 0], version);
    assert.match(long.command!, /until test -f release-long/);
    // A transcript gone takes its shells along.
    await unlink(file);
    assert.equal((await poll()).shells.length, 0, version);
  }
});

/** The poll's section alone, on a folder of this machine: what it sent back, and what it made of it. */
async function scanner(t: TestContext, sid: string) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'lectern-subagent-scan-')));
  const project = join(root, 'project'), folder = join(project, sid, 'subagents');
  await mkdir(folder, { recursive: true });
  t.after(() => rm(root, { recursive: true, force: true }));
  const state = subagentShellState();
  const poll = () => {
    const frame = execFileSync('/bin/sh', ['-c', subagentShellScript([project], sid, state, process.platform === 'darwin')]);
    applySubagentShells(frame, state, sid);
    return frame.toString('utf8');
  };
  return { root, folder, state, poll };
}
const sent = (frame: string) => frame.split('\n').filter(line => line.startsWith('+'));

test('the scan reads each transcript once, then only complete lines appended since, and sends only lines about background shells', posix, async t => {
  const { lines, agentId, sid } = load('2.1.340');
  const { root, folder, state, poll } = await scanner(t, sid);
  const file = join(folder, `agent-${agentId}.jsonl`), text = lines.join('\n') + '\n';
  // Ends within a record still being written: that record is read once it is whole.
  const call = lines.findIndex(line => line.includes('"run_in_background":true') && line.includes('Long helper command'));
  const before = lines.slice(0, call).join('\n') + '\n', half = lines[call].slice(0, 200);
  await writeFile(file, before + half);
  const first = poll();
  assert.deepEqual(state.files.get(agentId)?.offset, Buffer.byteLength(before), 'up to the last complete line');
  assert.equal(state.shells.length, 0);
  assert.ok(!first.includes(half), 'a cut line is not sent');
  await writeFile(file, text);
  const second = poll();
  assert.equal(state.files.get(agentId)?.offset, Buffer.byteLength(text));
  assert.ok(sent(second).every(line => Number(line.split(' ')[1]) >= Buffer.byteLength(before)), 'only what was appended');
  assert.ok(sent(second).every(line => !/"type":"(?:api-request-blob|attachment)"/.test(line) && !line.includes('"name":"ToolSearch"')), 'nothing but the lines about shells');
  assert.equal(sent(second).length, 4 + 4 + 2 + 2, 'four calls, four results, TaskStop and its result, two notice records');
  assert.equal(state.shells.length, 4);
  // Nothing appended: only the names' checksum and nothing read.
  assert.match(poll(), /^#[^\n]*\n$/);
  // Symlinked transcripts are followed; broken links and invalid names are ignored.
  await writeFile(join(root, 'other.jsonl'), text.replaceAll(agentId, 'alink'));
  await symlink(join(root, 'other.jsonl'), join(folder, 'agent-alink.jsonl'));
  await symlink(join(root, 'missing.jsonl'), join(folder, 'agent-abroken.jsonl'));
  await writeFile(join(folder, 'agent-bad name.jsonl'), text);
  const linked = poll();
  assert.ok(linked.includes('+alink') && !linked.includes('+abroken') && !linked.includes('bad name'), linked.slice(0, 400));
  assert.deepEqual([...new Set(state.shells.map(shell => shell.subagent!.id))].sort(), [agentId, 'alink'].sort());
});

test('a foreground command the subagent\'s Claude Code moved to the background: its call is sent with its result, or looked up later', posix, async t => {
  const sid = '00000000-0000-4011-8011-0000000000e2', cwd = '/work';
  const { folder, state, poll } = await scanner(t, sid);
  // The shapes of the fixtures' records, the call without run_in_background (synthetic).
  const record = (agentId: string, fields: JsonRecord) => JSON.stringify({ parentUuid: null, isSidechain: true, agentId, sessionId: sid, cwd, ...fields }) + '\n';
  const call = (agentId: string, id: string, command: string, minute: number) => record(agentId, { type: 'assistant', uuid: id + '-c', timestamp: `2026-01-01T05:0${minute}:00.000Z`,
    message: { id: 'msg_' + id, type: 'message', role: 'assistant', content: [{ type: 'tool_use', id, name: 'Bash', input: { command, description: 'Build ' + id } }] } });
  const result = (agentId: string, id: string, task: string, minute: number) => record(agentId, { type: 'user', uuid: id + '-r', timestamp: `2026-01-01T05:0${minute}:00.000Z`,
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: `Command was manually backgrounded by user with ID: ${task}.` }] },
    toolUseResult: { stdout: '', stderr: '', interrupted: false, backgroundTaskId: task } });
  const filler = (agentId: string) => record(agentId, { type: 'assistant', uuid: 'x', message: { content: [{ type: 'text', text: 'Working.' }] } });
  // Moved to the background between two polls: the call was read as a foreground one, not sent.
  await writeFile(join(folder, 'agent-aslow.jsonl'), call('aslow', 'toolu_slow', 'make all', 1) + filler('aslow'));
  poll();
  assert.equal(state.shells.length, 0);
  await appendFile(join(folder, 'agent-aslow.jsonl'), result('aslow', 'toolu_slow', 'bslow0001', 3));
  poll();
  assert.deepEqual([...state.lookups], [['toolu_slow', 'aslow']], 'its result names a call not read');
  const found = poll();
  assert.match(found, /^\?aslow toolu_slow\n\d+:\{/m);
  assert.deepEqual(state.shells.map(shell => [shell.title, shell.status, shell.command, shell.taskId, shell.background, shell.startedAt]),
    [['Build toolu_slow', 'running', 'make all', 'bslow0001', true, '2026-01-01T05:01:00.000Z']]);
  assert.deepEqual([...state.lookups], []);
  assert.ok(!poll().includes('?aslow'), 'looked up once');
  // Both in one read: the call goes with its result.
  await writeFile(join(folder, 'agent-aboth.jsonl'), call('aboth', 'toolu_both', 'npm test', 2) + filler('aboth') + result('aboth', 'toolu_both', 'bboth0001', 4));
  poll();
  assert.deepEqual(byTitle(state.shells), { 'Build toolu_slow': 'running', 'Build toolu_both': 'running' });
  assert.deepEqual([...state.lookups], []);
});

test('the main transcript queues the notices of a subagent\'s shells: kept as notices for tasks it did not start', () => {
  for (const version of versions) {
    const { main, lines, sid } = load(version);
    const store = new SessionActivityStore(sid);
    store.ingest(main);
    const results = lines.map(line => JSON.parse(line) as JsonRecord).filter(r => r.type === 'user' && typeof (r.toolUseResult as JsonRecord | undefined)?.backgroundTaskId === 'string');
    const task = (description: string) => {
      const call = lines.map(line => JSON.parse(line) as JsonRecord).flatMap(r => r.type === 'assistant' ? (r.message as { content: JsonRecord[] }).content : [])
        .find(b => b.type === 'tool_use' && (b.input as JsonRecord).description === description)!;
      return String((results.find(r => JSON.stringify(r.message).includes(String(call.id)))!.toolUseResult as JsonRecord).backgroundTaskId);
    };
    const long = store.unclaimedNotice(task('Long helper command'))!;
    assert.deepEqual([long.status, long.exitCode], ['completed', 0], version);
    assert.match(long.summary!, /Long helper command/);
    // Its enqueue time: when it ended, though the subagent took the notice later.
    const enqueued = main.find(r => r.type === 'queue-operation' && r.operation === 'enqueue' && String(r.content).includes(task('Long helper command')))!;
    assert.equal(long.at, enqueued.timestamp, version);
    assert.equal(store.unclaimedNotice(task('Short helper command A'))?.status, 'completed', version);
    assert.equal(store.unclaimedNotice(task('Stopped helper command')), undefined, `${version}: TaskStop sends no notice`);
    // The subagent's own notices are its launch's, not unclaimed.
    const agent = store.snapshot(true).find(item => item.kind === 'agent')!;
    assert.equal(store.unclaimedNotice(agent.taskId!), undefined, version);
  }
});

test('notices joined in one record, or after a preamble, all apply; a queued prompt that only quotes one does not', () => {
  const sid = '00000000-0000-4011-8011-0000000000e3', at = (s: number) => `2026-01-01T05:00:${String(s).padStart(2, '0')}.000Z`;
  const notice = (task: string, tool: string, status = 'completed') => `<task-notification>\n<task-id>${task}</task-id>\n<tool-use-id>${tool}</tool-use-id>\n<status>${status}</status>\n<summary>Background command "${task}" ${status} (exit code 3)</summary>\n</task-notification>`;
  const call = (id: string) => ({ type: 'tool_use', id, name: 'Bash', input: { command: 'sleep 9', description: id, run_in_background: true } });
  const result = (id: string, task: string) => ({ type: 'user', sessionId: sid, timestamp: at(2), message: { content: [{ type: 'tool_result', tool_use_id: id, content: 'started' }] },
    toolUseResult: { backgroundTaskId: task } });
  const store = new SessionActivityStore(sid);
  store.ingest([{ type: 'assistant', sessionId: sid, timestamp: at(1), message: { content: [call('toolu_a'), call('toolu_b'), call('toolu_c')] } },
    result('toolu_a', 'btaska'), result('toolu_b', 'btaskb'), result('toolu_c', 'btaskc'),
    { type: 'queue-operation', operation: 'enqueue', sessionId: sid, timestamp: at(3), content: 'Look at this: ' + notice('btaskc', 'toolu_c') },
    { type: 'user', isMeta: true, sessionId: sid, timestamp: at(4), origin: { kind: 'task-notification', producer: 'session-task' },
      message: { role: 'user', content: '[SYSTEM NOTIFICATION - NOT USER INPUT]\nThis is an automated background-task event.\n\n' + notice('btaska', 'toolu_a') + '\n\n' + notice('btaskb', 'toolu_b', 'failed') } }]);
  const items = Object.fromEntries(store.snapshot(true).map(item => [item.id, [item.status, item.exitCode]]));
  assert.deepEqual(items, { toolu_a: ['completed', 3], toolu_b: ['failed', 3], toolu_c: ['running', undefined] });
});

test('a subagent\'s shell runs under the rules of the session\'s own: its notice, the process, Claude Code\'s state', () => {
  const at = (minute: number) => `2026-01-01T05:${String(minute).padStart(2, '0')}:00.000Z`, ms = (minute: number) => Date.parse(at(minute));
  const shell = (id: string, minute: number, fields: Partial<SessionActivity> = {}): SessionActivity => ({ id, kind: 'shell', status: 'running', title: 'Run ' + id,
    taskId: 'b' + id, background: true, startedAt: at(minute), subagent: { id: 'ahelper' }, events: [], ...fields });
  const agent: SessionActivity = { id: 'toolu_agent', kind: 'agent', status: 'completed', title: 'Helper', taskId: 'ahelper', background: true, startedAt: at(1), events: [] };
  const states = (context: SubagentShellContext, shells: SessionActivity[] = [shell('one', 10)]) =>
    Object.fromEntries(mergeSubagentShells([agent], shells, context).filter(item => item.kind === 'shell').map(item => [item.id, item.status]));
  assert.deepEqual(states({ live: 'alive', since: ms(5), native: 'shell' }), { one: 'running' });
  assert.deepEqual(states({ live: 'gone' }), { one: 'unobserved' }, 'its process is gone');
  assert.deepEqual(states({ live: 'unknown' }), { one: 'unobserved' }, 'the machine could not be read');
  assert.deepEqual(states({ live: 'alive', native: 'idle' }), { one: 'unobserved' }, 'Claude Code says no shell runs');
  assert.deepEqual(states({ live: 'alive', since: ms(20) }), { one: 'unobserved' }, 'an earlier process ran it');
  // The main transcript's queue has its notice before the subagent takes it.
  const notice = (minute: number) => (task: string) => task === 'bone' ? { status: 'failed' as const, at: at(minute), exitCode: 2, summary: 'Background command failed' } : undefined;
  const ended = mergeSubagentShells([agent], [shell('one', 10)], { live: 'alive', notice: notice(12) }).at(-1)!;
  assert.deepEqual([ended.status, ended.endedAt, ended.exitCode, ended.summary], ['failed', at(12), 2, 'Background command failed']);
  assert.deepEqual(states({ live: 'alive', notice: notice(8) }), { one: 'running' }, 'a notice from before it started is about another run');
  // Ended in its own transcript: so it stays, whatever the process.
  assert.deepEqual(states({ live: 'gone' }, [shell('two', 10, { status: 'completed', endedAt: at(11) })]), { two: 'completed' });
  // Named by the subagent that started it: its launch, else its meta file; one the main transcript has is left out.
  const merged = mergeSubagentShells([agent, shell('dup', 3, { subagent: undefined })], [shell('one', 10), shell('dup', 3), shell('three', 4, { subagent: { id: 'aother' } })],
    { live: 'alive', files: [{ agentId: 'aother', description: 'Other helper' }] });
  assert.deepEqual(merged.map(item => [item.id, item.subagent?.title]), [['toolu_agent', undefined], ['dup', undefined], ['one', 'Helper'], ['three', 'Other helper']]);
  // Counted as the session's background shells: not "shells the transcript has no record of".
  const counted = backgroundCounts(merged, undefined, 'shell', ms(2));
  assert.deepEqual([counted.shells, counted.unknownShells], [3, undefined]);
  assert.deepEqual(backgroundCounts(mergeSubagentShells([agent], [shell('one', 10)], { live: 'alive', native: 'idle' }), undefined, 'idle').shells, 0);
  // The task column lists them with the session's own shells.
  assert.deepEqual(taskEntries(merged, []).shell.map(entry => entry.key), ['one', 'three', 'dup']);
});

test('the activity card\'s recent output of a subagent\'s shells: sampled in the room the session\'s own leave, once more after it ended', () => {
  const shell = (id: string, status: SessionActivity['status']): SessionActivity => ({ id, kind: 'shell', status, title: id, taskId: 'b' + id, background: true, subagent: { id: 'ahelper' }, events: [] });
  const samples = new SubagentShellSamples();
  const running = [shell('one', 'running'), shell('two', 'running'), shell('three', 'running')];
  assert.deepEqual(samples.targets(running, 0), [], 'no room left');
  assert.deepEqual(samples.targets(running, 2).map(target => target.taskId), ['bone', 'btwo']);
  assert.deepEqual(samples.targets(running, 2).map(target => target.taskId), ['bthree', 'bone'], 'in turn');
  samples.apply([{ taskId: 'bone', stamp: '1:20:5', tail: '\x1b[1mbuilt\x1b[0m\n', clipped: true }], running);
  assert.equal(samples.output('bone'), '…\nbuilt\n');
  const merged = mergeSubagentShells([], running, { live: 'alive', output: task => samples.output(task) });
  assert.equal(merged.find(item => item.id === 'one')!.output, '…\nbuilt\n');
  // Unchanged since: no bytes, the stamp sent along; ended: read once more, then no longer.
  const ended = [shell('one', 'completed'), shell('two', 'running'), shell('three', 'running')];
  assert.deepEqual(samples.targets(ended, 8).map(target => [target.taskId, target.stamp]), [['btwo', undefined], ['bthree', undefined], ['bone', '1:20:5']]);
  samples.apply([{ taskId: 'bone', stamp: '1:30:6', tail: 'built\ndone\n', clipped: false }], ended);
  assert.equal(samples.output('bone'), 'built\ndone\n');
  assert.ok(!samples.targets(ended, 8).some(target => target.taskId === 'bone'));
});
