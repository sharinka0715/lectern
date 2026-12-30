// A real agy (sandbox HOME, loopback fake gateway, private tmux) driven by AgyBackend: a background command after the
// reply is agy's "shell" state (the conversation idle, the command listed under its box), the sidebar's discovery
// and the quit dialog's list say so too, and one that agy ended when it exited counts no more once it runs again. Skipped where agy is not installed.
import test from 'node:test';
import { agyRead } from '../src/agy/adapter';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isolateTmux } from './helpers/private-tmux';
import { Transport, quoteShell as q } from '../src/backend/transport';
import { AgyBackend } from '../src/agy/backend';
import { agyPermissionScreen } from '../src/agy/screen';
import { MessageDisplay } from '../src/core/message-display';
import { backgroundCounts, endedWithEarlierProcess } from '../src/core/background-work';
import type { Workspace } from '../src/shared/types';
import { startGateway } from '../scripts/agy-matrix/fake-gateway.mjs';
import { agySandbox, findAgy, stopAgyServer } from '../scripts/agy-matrix/sandbox.mjs';

const agy = findAgy();
const command = (line: string, summary: string) => ({ name: 'run_command', args: { CommandLine: line, toolSummary: summary, WaitMsBeforeAsync: 500 } });
// A loop no other test runs, to see whether it outlives agy. (agy runs commands it deems safe, a bare sleep, in its own
// sandbox without asking; loops it asks for, and runs them outside.)
const LONG = 'for i in $(seq 1 293); do sleep 1; done; echo lectern-agy-bg-test';
// Keep the command alive through the sidebar and quit checks, even on
// slow CI. A bounded loop also exits if the test runner is interrupted.
const release = '.finish-short';
const SHORT = `for i in $(seq 1 60); do test -f ${release} && break; echo short $i; sleep 1; done; test -f ${release}`;
const plans = {
  SHORTBG: [{ text: 'Starting it.', calls: [command(SHORT, 'Short sleeper')] }, { text: 'It runs.' }],
  LONGBG: [{ text: 'Starting the long one.', calls: [command(LONG, 'Long sleeper')] }, { text: 'Long one runs.' }],
};
const until = async <T>(read: () => Promise<T | undefined>, what: string, timeoutMs = 30000): Promise<T> => {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (value !== undefined) return value;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await new Promise(resolve => setTimeout(resolve, 250));
  }
};
// The long command's processes under agy (its pid), and which of them still run: only the test's own are touched.
const longUnder = (agyPid: number) => {
  const rows = execFileSync('ps', ['-eo', 'pid=,ppid=,args=']).toString().trim().split('\n').map(line => /^\s*(\d+)\s+(\d+)\s(.*)$/.exec(line))
    .flatMap(match => match ? [{ pid: Number(match[1]), ppid: Number(match[2]), args: match[3] }] : []);
  const under = new Set([agyPid]);
  for (let grew = true; grew;) { grew = false; for (const row of rows) if (under.has(row.ppid) && !under.has(row.pid)) { under.add(row.pid); grew = true; } }
  return rows.filter(row => under.has(row.pid) && row.args.includes('lectern-agy-bg-test')).map(row => row.pid);
};
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

test('agy backend: background commands after the reply, in the sidebar, and across a restart', { skip: !agy && 'agy is not installed', timeout: 240000 }, async () => {
  const gateway = await startGateway({ plans });
  const sandbox = agySandbox({ gatewayPort: gateway.port });
  const saved = Object.fromEntries(Object.keys(sandbox.env).map(key => [key, process.env[key]]));
  Object.assign(process.env, sandbox.env);
  const tmux = isolateTmux('agybackground');
  const transport = new Transport(undefined, {});
  const backend = new AgyBackend(transport, (...args) => ['tmux', '-L', 'agybackground', ...args].map(q).join(' '), 'agybackground', agy!);
  const folder = sandbox.folder('project');
  sandbox.trust([folder.path]);
  const workspace: Workspace = { id: 'agy-background', name: 'project', kind: 'local', cwd: folder.path, agent: 'agy' };
  let display = new MessageDisplay('');
  const read = async (id: string) => {
    const result = await backend.readSession(workspace, id);
    display.ingestJsonl(result.jsonl, result.reset, result.reset ? !!result.olderCursor : undefined);
    return result;
  };
  type Read = Awaited<ReturnType<typeof read>>;
  const replied = (text: string) => display.getMessages().some(message => message.role === 'assistant' && message.text.includes(text));
  const shells = (status: string) => display.activity.snapshot(true).filter(item => item.kind === 'shell' && item.status === status);
  // As the controller counts them (activityOf, the poll's backgroundCounts).
  const counts = (r: Read) => backgroundCounts(endedWithEarlierProcess(display.activity.snapshot(true), r.nativeStartedAt), undefined,
    r.nativeStatus, r.nativeStartedAt, true, agyRead(r)?.screen.tasks ?? 0);
  // agy's auto mode may run the command without asking: allow it when it asks.
  const allow = async (id: string, reply: string) => {
    const dialog = await until(async () => { const r = await read(id); return agyRead(r)?.screen.dialog ?? (replied(reply) ? null : undefined); }, 'the permission dialog or the reply');
    if (!dialog) return;
    const frame = await read(id);
    await backend.answerPermission(workspace, id, frame.session.paneId!, frame.panePid!, agyPermissionScreen(dialog), { kind: 'choose', number: 1 });
  };
  const idleBox = (id: string, what: string) => until(async () => { const r = await read(id); return r.active && agyRead(r)?.screen.composer?.empty && !agyRead(r)!.screen.busy ? r : undefined; }, what);
  const longPids: number[] = [];
  try {
    // Full access (agy 1.5.29 runs commands it deems safe in a sandbox of its own, which this container may not have):
    // a first message names the conversation, then it resumes with --dangerously-skip-permissions.
    const id = (await backend.createSession(workspace)).id;
    display = new MessageDisplay(id);
    const first = await idleBox(id, 'an idle box');
    await backend.sendMessage(workspace, id, 'hello');
    await until(async () => (await read(id), replied('REPLY to: hello') || undefined), 'the first reply');
    await backend.closeSession(workspace, id, first.session.paneId!, first.panePid!);
    const before = Date.now();
    await backend.resumeSession(workspace, id, true);
    backend.resetRead(workspace.id, id);
    display = new MessageDisplay(id);
    const idle = await idleBox(id, 'the box with full access');
    // When the process started, to the second (this machine is the target).
    assert.ok(idle.nativeStartedAt !== undefined && idle.nativeStartedAt > before - 2000 && idle.nativeStartedAt <= Date.now(), `${idle.nativeStartedAt} vs ${before}`);
    assert.equal(idle.nativeStatus, 'idle');
    // Until named, the index's preview can advance from "hello" to the
    // next prompt between two reads. Give both consumers a stable title.
    const title = 'Background command';
    await backend.renameSession(workspace, id, title);
    await backend.sendMessage(workspace, id, 'SHORTBG now');
    await allow(id, 'It runs.');
    // The reply done, its command runs on: listed under the box, agy's "shell", the conversation idle, one shell running.
    const running = await until(async () => { const r = await read(id); return replied('It runs.') && !agyRead(r)?.screen.busy && agyRead(r)?.screen.tasks === 1 ? r : undefined; }, 'the reply with its command running');
    assert.deepEqual([running.nativeStatus, running.session.status, counts(running).shells], ['shell', 'idle', 1]);
    const listed = (await backend.discover(workspace)).sessions.find(session => session.id === id);
    assert.deepEqual([listed?.status, listed?.background], ['idle', '1 个终端仍在运行']);
    // Quitting lists it as the sidebar does (runningSessions): its title and the command running, so "close the idle
    // ones" leaves it; closing it as idle is refused.
    const quitting = (await backend.runningSessions(workspace)).find(session => session.id === id);
    assert.deepEqual([quitting?.title, quitting?.status, quitting?.background, quitting?.paneId, quitting?.panePid],
      [listed?.title, 'idle', '1 个终端仍在运行', running.session.paneId, running.panePid]);
    assert.equal(listed?.title, title);
    await assert.rejects(backend.closeSession(workspace, id, running.session.paneId!, running.panePid!, true));
    assert.equal((await read(id)).active, true);
    // Let it finish. agy reports it, then nothing runs.
    await writeFile(join(folder.path, release), '');
    const ended = await until(async () => { const r = await read(id); return !agyRead(r)?.screen.busy && !agyRead(r)?.screen.tasks && shells('completed').length ? r : undefined; }, 'the command\'s end');
    assert.deepEqual([ended.nativeStatus, counts(ended).shells], ['idle', 0]);
    assert.equal((await backend.discover(workspace)).sessions.find(session => session.id === id)?.background, undefined);
    // A restart: agy ends the command still running and writes no end for it.
    await backend.sendMessage(workspace, id, 'LONGBG now');
    await allow(id, 'Long one runs.');
    const long = await until(async () => { const r = await read(id); return replied('Long one runs.') && !agyRead(r)?.screen.busy && agyRead(r)?.screen.tasks === 1 ? r : undefined; }, 'the long command running');
    assert.equal(counts(long).shells, 1);
    longPids.push(...longUnder(long.panePid!));
    assert.ok(longPids.length > 0, 'the long command runs under agy');
    // A process start is known to the second (agyProcessStart): the restart comes a few seconds after the command began.
    await new Promise(resolve => setTimeout(resolve, 3000));
    await backend.closeSession(workspace, id, long.session.paneId!, long.panePid!);
    await until(async () => longPids.every(pid => !alive(pid)) || undefined, 'the long command ended with agy', 10000);
    await backend.resumeSession(workspace, id, true);
    backend.resetRead(workspace.id, id);
    display = new MessageDisplay(id);
    const again = await idleBox(id, 'the resumed box');
    // The transcript still has it running; it started before this process, so it is not.
    assert.equal(shells('running').length, 1);
    assert.ok(again.nativeStartedAt! > long.nativeStartedAt!);
    assert.deepEqual(endedWithEarlierProcess(shells('running'), again.nativeStartedAt).map(item => item.status), ['unobserved'],
      JSON.stringify({ since: again.nativeStartedAt, shell: shells('running').map(item => [item.startedAt, item.resumedAt]) }));
    assert.deepEqual([again.nativeStatus, counts(again).shells], ['idle', 0]);
  } finally {
    // Only the test's own command, should it have outlived agy.
    for (const pid of longPids) if (alive(pid)) try { process.kill(pid); } catch { /* gone */ }
    await transport.dispose();
    // agy writes its caches as it quits: the sandbox goes once it has.
    await stopAgyServer(tmux);
    tmux.cleanup();
    sandbox.remove();
    await gateway.close();
    for (const [key, value] of Object.entries(saved)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
});

test('agy backend: schedule TimerCondition early cancel, kill, one-shot fire, and live DB reconciliation match agy screen.tasks', { skip: !agy && 'agy is not installed', timeout: 120000 }, async () => {
  const schedPlans = {
    SCHEDMIX: [
      { text: 'Launch mixed schedules and cmd.', calls: [
        { name: 'schedule', args: { CronExpression: '* * * * *', MaxIterations: 3, Prompt: 'cron_alive' } },
        { name: 'schedule', args: { DurationSeconds: 600, TimerCondition: 'any', Prompt: 'timer_cond_any' } },
        { name: 'schedule', args: { DurationSeconds: 600, Prompt: 'timer_kill' } },
        { name: 'schedule', args: { DurationSeconds: 2, Prompt: 'timer_once' } },
        command('sleep 2 && echo DONE', 'Quick cmd'),
      ] },
      { text: 'Mixed started.' },
    ],
    KILLONE: [{ text: 'Kill timer_kill.', calls: [{ name: 'manage_task', args: { Action: 'kill', TaskId: 'task-4' } }] }, { text: 'Killed one.' }],
  };
  const gateway = await startGateway({ plans: schedPlans });
  const sandbox = agySandbox({ gatewayPort: gateway.port });
  const saved = Object.fromEntries(Object.keys(sandbox.env).map(key => [key, process.env[key]]));
  Object.assign(process.env, sandbox.env);
  const tmux = isolateTmux('agyschedlive');
  const transport = new Transport(undefined, {});
  const backend = new AgyBackend(transport, (...args) => ['tmux', '-L', 'agyschedlive', ...args].map(q).join(' '), 'agyschedlive', agy!);
  const folder = sandbox.folder('project');
  sandbox.trust([folder.path]);
  const workspace: Workspace = { id: 'agy-sched-live', name: 'project', kind: 'local', cwd: folder.path, agent: 'agy' };
  let display = new MessageDisplay('');
  const read = async (id: string) => {
    const r = await backend.readSession(workspace, id, true, false, display.activity.targets());
    display.ingestJsonl(r.jsonl, r.reset, r.reset ? !!r.olderCursor : undefined);
    display.activity.samples(r.activitySamples ?? []);
    return r;
  };
  try {
    const id = (await backend.createSession(workspace, undefined, {}, null, true)).id;
    display = new MessageDisplay(id);
    await until(async () => { const r = await read(id); return agyRead(r)?.screen.composer?.empty ? r : undefined; }, 'idle box');
    await backend.sendMessage(workspace, id, 'SCHEDMIX go');
    await until(async () => {
      const r = await read(id);
      return agyRead(r)?.screen.tasks === 2 && agyRead(r)?.screen.composer?.empty && !agyRead(r)?.screen.busy ? r : undefined;
    }, 'timer_once fired + cmd finished + timer_cond_any cancelled');
    await backend.sendMessage(workspace, id, 'KILLONE go');
    const final = await until(async () => {
      const r = await read(id);
      return display.getMessages().some(m => m.role === 'assistant' && m.text.includes('Killed one.'))
        && agyRead(r)?.screen.tasks === 1 && agyRead(r)?.screen.composer?.empty && !agyRead(r)?.screen.busy ? r : undefined;
    }, 'only cron_alive running');
    const byTitle = new Map(display.activity.snapshot(true).filter(i => i.kind === 'schedule').map(i => [i.title, i]));
    assert.deepEqual(
      [byTitle.get('cron_alive')?.status, byTitle.get('timer_cond_any')?.status, byTitle.get('timer_kill')?.status, byTitle.get('timer_once')?.status],
      ['running', 'stopped', 'stopped', 'completed']);
    assert.equal(agyRead(final)?.screen.tasks, 1);
    // Verify Layer 2 (DB reconciliation) independently catches cancelled_early + cancelled while keeping cron_alive running.
    const probe = await backend.readSession(workspace, id, true, false, [...byTitle.values()].map(item =>
      ({ kind: 'schedule' as const, taskId: item.taskId!, running: true, createdAt: item.startedAt })));
    const dbByTask = new Map((probe.activitySamples ?? []).map(s => [s.taskId, s.status]));
    assert.equal(dbByTask.has(byTitle.get('cron_alive')!.taskId!), false);
    assert.equal(dbByTask.get(byTitle.get('timer_cond_any')!.taskId!), 'stopped');
    assert.equal(dbByTask.get(byTitle.get('timer_kill')!.taskId!), 'stopped');
    assert.equal(dbByTask.get(byTitle.get('timer_once')!.taskId!), 'completed');
  } finally {
    await transport.dispose();
    await stopAgyServer(tmux);
    tmux.cleanup();
    sandbox.remove();
    await gateway.close();
    for (const [key, value] of Object.entries(saved)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
});
