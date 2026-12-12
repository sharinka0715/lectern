// A real Codex CLI 0.177.3 (sandbox CODEX_HOME, loopback fake, private tmux) in code mode with subagents and background
// terminals, driven by CodexBackend: the subagent listing and its states (running, done, stopped by interrupt_agent,
// interrupted when the session closed), a subagent's own conversation, a background terminal after the reply (the
// "shell" state, the screen's count, its last lines from /ps, its whole output once it ended), a command running in
// front (a live card), `!` commands, clock.sleep, and closing: --no-daemon ends the background terminals. With every
// target command 250 ms late (as over SSH) the /ps read and a `!` command still go once. Skipped without codex.
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { Transport, quoteShell as q } from '../src/backend/transport';
import { CodexBackend } from '../src/codex/backend';
import { codexRead } from '../src/codex/adapter';
import { cliScreen } from '../src/backend/cli-screen';
import { MessageDisplay } from '../src/core/message-display';
import { mergeSubagents } from '../src/core/subagent-status';
import { liveShells } from '../src/shared/activity';
import type { ReadResult } from '../src/backend';
import type { Workspace } from '../src/shared/types';
import { MODELS, CODE_MODEL } from '../scripts/codex-matrix/fake-codex.mjs';
import { codexWorld, skipWithoutCodex, until } from './helpers/codex-sandbox';

const js = (input: string) => ({ custom: 'exec', input });
const spawn = (task: string, message: string) => ({ namespace: 'collaboration', name: 'spawn_agent', args: { task_name: task, message, fork_turns: 'none' } });
const plans = {
  bgagent: [{ text: 'Spawning.', phase: 'commentary' as const, calls: [spawn('helper', 'Slow task. cx:slowchild')] }, { text: 'Spawned it.', phase: 'final_answer' as const }],
  slowchild: [{ text: 'Child working.', phase: 'commentary' as const, calls: [js('const r = await tools.exec_command({cmd: "echo child-cmd", yield_time_ms: 5000});\ntext(r.output);')] },
    { gate: 'child', text: 'Child result text.', phase: 'final_answer' as const }],
  interrupt: [{ calls: [spawn('victim', 'Hang. cx:hangchild')] }, { calls: [{ namespace: 'collaboration', name: 'interrupt_agent', args: { target: '/root/victim' } }] },
    { text: 'Interrupted it.', phase: 'final_answer' as const }],
  hangchild: [{ gate: 'never', text: 'never' }],
  orphan: [{ calls: [spawn('orphan', 'Hang. cx:orphanchild')] }, { text: 'Left the orphan.', phase: 'final_answer' as const }],
  orphanchild: [{ gate: 'never2', text: 'never' }],
  bg: [{ text: 'Starting it.', phase: 'commentary' as const, calls: [js('const r = await tools.exec_command({cmd: "for i in 1 2 3 4 5 6; do echo tick-$i; sleep 1; done", yield_time_ms: 600});\ntext(JSON.stringify(r));')] },
    { text: 'Left running.', phase: 'final_answer' as const }],
  front: [{ calls: [js('const r = await tools.exec_command({cmd: "sleep 3; echo front-done", yield_time_ms: 10000});\ntext(r.output);')] }, { text: 'Front done.', phase: 'final_answer' as const }],
  nap: [{ calls: [{ namespace: 'clock', name: 'sleep', args: { duration_ms: 3000 } }] }, { text: 'Napped.', phase: 'final_answer' as const }],
  long: [{ calls: [js('const r = await tools.exec_command({cmd: "sleep 120; echo never", yield_time_ms: 300});\ntext(JSON.stringify(r));')] }, { text: 'Long left.', phase: 'final_answer' as const }],
};
const models = MODELS.map(model => model.slug === CODE_MODEL ? { ...model, experimental_supported_tools: ['clock'] } : model);

async function setup(label: string, delay = 0) {
  const world = await codexWorld({ tmux: label, model: CODE_MODEL, fake: { plans, models } });
  const transport = new Transport(undefined, {});
  const link = delay ? new Proxy(transport, { get: (target, key) => key === 'run'
    ? async (...args: Parameters<Transport['run']>) => { await new Promise(resolve => setTimeout(resolve, delay)); return target.run(...args); }
    : Reflect.get(target, key) }) : transport;
  const backend = new CodexBackend(link, (...args) => ['tmux', '-L', label, ...args].map(q).join(' '), world.sandbox.binary);
  const workspace: Workspace = { id: `codex-${label}`, name: 'work', kind: 'local', cwd: world.sandbox.work, agent: 'codex' };
  let display = new MessageDisplay('');
  const read = async (id: string, listing = false): Promise<ReadResult> => {
    const result = await backend.readSession(workspace, id, true, listing);
    display.ingestJsonl(result.jsonl, result.reset, result.reset ? !!result.olderCursor : undefined);
    return result;
  };
  const idle = (id: string) => until(async () => { const result = await read(id); return codexRead(result)?.screen.composer?.empty && !codexRead(result)?.screen.busy ? result : undefined; }, 'an idle box', 60_000);
  const start = async () => { const { id } = await backend.createSession(workspace); display = new MessageDisplay(id); await idle(id); return id; };
  return { world, backend, workspace, read, idle, start, display: () => display };
}

/** For a CI log: the processes of `sleep 120; echo never` with their parents and groups, and what `sleeping` sees. */
const sleepers = (when: string) => {
  let table = '';
  try { table = execFileSync('ps', ['-eo', 'pid=,ppid=,pgid=,etime=,args=']).toString().split('\n').filter(line => /sleep 120/.test(line) && !/ps -eo/.test(line)).map(line => line.slice(0, 160)).join('\n'); } catch { /* no ps */ }
  console.error(`[sleepers ${when}] sleeping()=${process.platform === 'linux' ? sleeping() : 'n/a'}\n${table}`);
};
/** Linux: whether the background command `sleep 120; echo never` still runs, under any parent: every process's command
 * line (readable for all; Codex's sandbox helper hides its environment, so CODEX_HOME can't find it, and where it runs
 * without bubblewrap the command outlives Codex under init). Only this file runs it. */
const sleeping = () => readdirSync('/proc').some(name => {
  if (!/^\d+$/.test(name)) return false;
  try { return /sleep 120/.test(readFileSync(`/proc/${name}/cmdline`, 'utf8').replace(/\0/g, ' ')); } catch { return false; }
});

test('codex backend activity: subagents listed with their states, a subagent read, background terminals and their output', { skip: skipWithoutCodex, timeout: 300_000 }, async () => {
  const { world, backend, workspace, read, idle, start, display } = await setup('cxactivity');
  try {
    const id = await start();
    // A command in front: a live card with its command while it runs; a wait shows as one.
    await backend.sendMessage(workspace, id, 'front cx:front');
    const running = await until(async () => { await read(id); return liveShells(display().activity.snapshot(true)).size ? display().activity.snapshot(true) : undefined; }, 'the running command');
    assert.equal([...liveShells(running).values()][0].command, 'sleep 3; echo front-done');
    await until(async () => { await read(id); return display().getMessages().some(message => message.text === 'Front done.') || undefined; }, 'the front reply');
    await idle(id);
    await backend.sendMessage(workspace, id, 'rest cx:nap');
    await until(async () => { const result = await read(id); return result.nativeStatus === 'busy' && display().getMessages().flatMap(message => message.tools).some(tool => tool.name === 'Sleep' && tool.result === undefined) || undefined; }, 'the wait, still running');
    await idle(id);

    // A background subagent: running after the reply, listed with the transcript's card; its own conversation reads.
    await backend.sendMessage(workspace, id, 'go cx:bgagent');
    await until(async () => { await read(id); return display().getMessages().some(message => message.text.includes('Spawned it.')) || undefined; }, 'the spawn reply');
    const listed = await until(async () => { const result = await read(id, true); return result.subagents?.files.length ? result : undefined; }, 'the listing');
    assert.ok(listed.nativeStartedAt && listed.nativeStartedAt <= Date.now(), 'the process start');
    const [helper] = listed.subagents!.files;
    assert.deepEqual([helper.description, helper.finished, helper.interruptedAt], ['helper', false, undefined]);
    const merged = mergeSubagents(display().activity.snapshot(true), listed.subagents!.files, { live: 'alive', since: listed.nativeStartedAt });
    assert.deepEqual(merged.filter(item => item.kind === 'agent').map(item => [item.title, item.status, item.taskId]), [['helper', 'running', helper.agentId]]);
    const child = await backend.readSubagent(workspace, id, helper.agentId);
    const view = new MessageDisplay(id, helper.agentId);
    view.ingestJsonl(child.jsonl, child.reset, false);
    assert.equal(view.getMessages()[0].text, 'Slow task. cx:slowchild');
    await until(async () => { const more = await backend.readSubagent(workspace, id, helper.agentId, child.cursor); view.ingestJsonl(more.jsonl, more.reset, false);
      return view.getMessages().flatMap(message => message.tools).some(tool => tool.result === 'child-cmd\n') || undefined; }, "the subagent's command");
    world.fake.release('child');
    const done = await until(async () => { const result = await read(id, true); return result.subagents?.files.find(file => file.agentId === helper.agentId)?.finished ? result : undefined; }, 'the subagent done');
    assert.ok(done.subagents);
    await until(async () => { await read(id); return display().activity.snapshot(true).some(item => item.kind === 'agent' && item.status === 'completed') || undefined; }, 'its end in the transcript');

    // interrupt_agent: stopped (aborted while this process runs).
    await idle(id);
    await backend.sendMessage(workspace, id, 'stop it cx:interrupt');
    const stopped = await until(async () => { const result = await read(id, true); return result.subagents?.files.find(file => file.description === 'victim' && file.interruptedAt) ? result : undefined; }, 'the stopped subagent');
    assert.equal(mergeSubagents(display().activity.snapshot(true), stopped.subagents!.files, { live: 'alive', since: stopped.nativeStartedAt }).find(item => item.title === 'victim')?.status, 'stopped');

    // A background terminal: Codex idle with it ("shell"), the screen's count, its last lines (/ps), its whole output after.
    await idle(id);
    await backend.sendMessage(workspace, id, 'back cx:bg');
    const shell = await until(async () => { const result = await read(id); return result.nativeStatus === 'shell' ? result : undefined; }, 'the background terminal');
    assert.equal(cliScreen(shell.cli)!.tasks(), 1);
    const terminal = display().activity.snapshot(true).find(item => item.kind === 'shell' && item.background)!;
    assert.deepEqual([terminal.status, terminal.command], ['running', 'for i in 1 2 3 4 5 6; do echo tick-$i; sleep 1; done']);
    assert.match(terminal.taskId ?? '', /^\d+$/);
    const tail = await until(async () => { const output = await backend.readTaskOutput(workspace, id, terminal.taskId!, { limit: 65536 });
      return output.found && 'bytes' in output && /tick-\d/.test(output.bytes.toString()) ? output : undefined; }, 'its last lines from /ps', 20_000);
    assert.ok('bytes' in tail && tail.bytes.toString().split('\n').filter(Boolean).length <= 3);
    assert.ok(!display().getMessages().some(message => message.role === 'user' && message.text.includes('/ps')), '/ps is no prompt');
    await until(async () => { await read(id); return display().activity.snapshot(true).find(item => item.id === terminal.id)?.status === 'completed' || undefined; }, 'its end', 30_000);
    const whole = await backend.readTaskOutput(workspace, id, terminal.taskId!, { limit: 65536 });
    assert.ok(whole.found && 'bytes' in whole && whole.bytes.toString() === 'tick-1\ntick-2\ntick-3\ntick-4\ntick-5\ntick-6', JSON.stringify(whole));

    // `!` from Lectern: Codex's shell mode, a shell turn of its own.
    await idle(id);
    await backend.sendMessage(workspace, id, '!printf "a\\nb\\n"');
    await until(async () => { await read(id); return display().getMessages().some(message => message.shell?.stdout === 'a\nb\n') || undefined; }, 'the shell turn');

    // Closing (--no-daemon) with a background terminal and a subagent running: both end with it.
    await idle(id);
    await backend.sendMessage(workspace, id, 'orphan cx:orphan');
    await until(async () => { await read(id); return display().getMessages().some(message => message.text.includes('Left the orphan.')) || undefined; }, 'the orphan reply');
    await idle(id);
    await backend.sendMessage(workspace, id, 'long cx:long');
    const last = await until(async () => { const result = await read(id); return result.nativeStatus === 'shell' ? result : undefined; }, 'the long background terminal');
    const sleeper = sleeping;
    if (process.platform === 'linux') assert.ok(sleeper(), 'the background command runs');
    sleepers(`before the close (${codexRead(last)?.screen.backgroundTerminals ?? 0} background terminals on the screen)`);
    await backend.closeSession(workspace, id, last.session.paneId!, last.panePid!);
    sleepers('right after the close');
    if (process.platform === 'linux') await until(async () => !sleeper() || undefined, 'the background command ended with Codex');
    sleepers('once it looked ended');
    const after = await read(id, true);
    assert.equal(after.active, false);
    const files = after.subagents?.files ?? await backend.listSubagents(workspace, id);
    const orphan = files.find(file => file.description === 'orphan')!;
    assert.ok(orphan && !orphan.finished && !orphan.interruptedAt, JSON.stringify(orphan));
    assert.equal(mergeSubagents(display().activity.snapshot(false), files, { live: 'gone' }).find(item => item.title === 'orphan')?.status, 'interrupted');
  } finally { assert.deepEqual(await world.cleanup(), []); }
});

test('codex backend activity over a slow link: /ps for a running terminal and a `!` command, each once', { skip: skipWithoutCodex, timeout: 300_000 }, async () => {
  const { world, backend, workspace, read, idle, start, display } = await setup('cxactivityslow', 250);
  try {
    const id = await start();
    await backend.sendMessage(workspace, id, 'long cx:long');
    await until(async () => { const result = await read(id); return result.nativeStatus === 'shell' || undefined; }, 'the background terminal', 60_000);
    const terminal = display().activity.snapshot(true).find(item => item.kind === 'shell' && item.background)!;
    const output = await backend.readTaskOutput(workspace, id, terminal.taskId!, { limit: 65536 });
    assert.ok(output.found, 'read from /ps');
    // At most once per 4 s: a read right after sends nothing.
    const again = await backend.readTaskOutput(workspace, id, terminal.taskId!, { limit: 65536 });
    assert.ok(again.found);
    const screen = codexRead(await read(id))!;
    assert.equal(screen.display?.split('\n').filter(row => row.trim() === '/ps').length, 1, 'one /ps');
    await idle(id);
    await backend.sendMessage(workspace, id, '!echo over-a-slow-link');
    await until(async () => { await read(id); return display().getMessages().some(message => message.shell?.stdout === 'over-a-slow-link\n') || undefined; }, 'the shell turn', 60_000);
    assert.equal(display().getMessages().filter(message => message.shell?.command === 'echo over-a-slow-link' && message.role === 'assistant').length, 1);
    // Closed as from the app, over the slow link too: its background command ends with it (/stop, then /quit).
    await idle(id);
    const last = await read(id);
    sleepers(`slow link, before the close (${codexRead(last)?.screen.backgroundTerminals ?? 0} background terminals on the screen)`);
    await backend.closeSession(workspace, id, last.session.paneId!, last.panePid!);
    sleepers('slow link, right after the close');
    if (process.platform === 'linux') await until(async () => !sleeping() || undefined, 'the background command ended with Codex', 20_000);
  } finally { assert.deepEqual(await world.cleanup(), []); }
});
