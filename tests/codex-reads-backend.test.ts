// A real Codex CLI 0.177.3 (sandbox CODEX_HOME, loopback fake, private tmux) through CodexBackend, code mode: after a
// rewind the chat reopened shows the turns before it in its first read (first-screen.ts); a background command whose
// cell did not print its session id has that id while it runs (Codex's command_sessions note), the task column's /ps
// lines with it; a subagent's answer in a later turn names its thread; a subagent interrupt_agent stopped stays stopped
// once the session closed. With every target command 250 ms late (as over SSH), the first read after the rewind takes
// one command more than the poll, the running command's /ps goes once. Skipped where codex is not installed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Transport } from '../src/backend/transport';
import { mergeSubagents } from '../src/core/subagent-status';
import { CODE_MODEL, MODELS } from '../scripts/codex-matrix/fake-codex.mjs';
import { codexWorld, skipWithoutCodex, until } from './helpers/codex-sandbox';
import { harness, started } from './helpers/codex-commands';

const js = (input: string) => ({ custom: 'exec', input });
const spawn = (task: string, message: string) => ({ namespace: 'collaboration', name: 'spawn_agent', args: { task_name: task, message, fork_turns: 'none' } });
const plans = {
  quiet: [{ text: 'Starting it.', phase: 'commentary' as const, calls: [js('await tools.exec_command({cmd: "for i in 1 2 3 4 5 6 7 8 9 10; do echo q-$i; sleep 1; done", yield_time_ms: 400});')] },
    { text: 'Quiet left.', phase: 'final_answer' as const }],
  bgagent: [{ text: 'Spawning.', phase: 'commentary' as const, calls: [spawn('helper', 'Slow task. cx:slowchild')] }, { text: 'Spawned it.', phase: 'final_answer' as const }],
  slowchild: [{ gate: 'child', text: 'Child result text.', phase: 'final_answer' as const }],
  interrupt: [{ calls: [spawn('victim', 'Hang. cx:hangchild')] }, { calls: [{ namespace: 'collaboration', name: 'interrupt_agent', args: { target: '/root/victim' } }] },
    { text: 'Interrupted it.', phase: 'final_answer' as const }],
  hangchild: [{ gate: 'never', text: 'never' }],
};
const world = (tmux: string) => codexWorld({ tmux, model: CODE_MODEL, fake: { plans, models: MODELS } });

test('codex reads backend: the first read after a rewind, a quiet background command named while it runs, a later answer, a stop kept', { skip: skipWithoutCodex, timeout: 300_000 }, async () => {
  const sandbox = await world('cxreads');
  const h = harness(sandbox, new Transport(undefined, {}), 'cxreads');
  try {
    const { id } = await started(h, 'first prompt');
    for (const text of ['second prompt', 'third prompt']) {
      await h.backend.sendMessage(h.workspace, id, text);
      await until(async () => (await h.read(id), h.replied(text) || undefined), `the reply to ${text}`);
      await h.idle(id, 'idle');
    }
    // Back to the third prompt, sent again changed: Codex goes on in a file of its own that holds only that turn.
    let pane = await h.idle(id, 'idle before the rewind');
    await h.backend.rewindTo(h.workspace, id, pane.session.paneId!, pane.panePid!, ['third prompt']);
    await h.backend.turnAction(h.workspace, id, pane.session.paneId!, pane.panePid!, { kind: 'sendRestored', text: 'third rewritten', original: 'third prompt' });
    await until(async () => (await h.read(id), h.replied('third rewritten') || undefined), 'the rewritten prompt answered');
    assert.ok(sandbox.sandbox.rollouts().some(file => /_[0-9a-f-]{36}\.jsonl$/.test(file)), "the rewind's own file");
    // Reopened: its first read alone shows the turns before the rewind's file, to the start (fewer than 24).
    h.reset(id);
    const first = await h.read(id);
    assert.deepEqual([h.users(), first.olderCursor], [['first prompt', 'second prompt', 'third rewritten'], undefined]);

    // A background command whose cell printed nothing: its session id while it runs, its last lines from /ps by it.
    await h.idle(id, 'idle before the quiet command');
    await h.backend.sendMessage(h.workspace, id, 'quiet cx:quiet');
    const quiet = await until(async () => { await h.read(id); return h.display().activity.snapshot(true).find(item => item.kind === 'shell' && item.background && item.status === 'running' && item.taskId); },
      'the quiet command named', 30_000);
    assert.match(quiet.taskId!, /^\d+$/);
    await h.idle(id, 'idle with the quiet command running');
    const lines = await until(async () => { const output = await h.backend.readTaskOutput(h.workspace, id, quiet.taskId!, { limit: 65536 });
      return output.found && 'bytes' in output && /q-\d/.test(output.bytes.toString()) ? output : undefined; }, 'its last lines from /ps', 20_000);
    assert.ok('bytes' in lines && lines.bytes.toString().split('\n').filter(Boolean).length <= 3);
    await until(async () => { await h.read(id); return h.display().activity.snapshot(true).find(item => item.id === quiet.id)?.status === 'completed' || undefined; }, 'its end', 30_000);
    const whole = await h.backend.readTaskOutput(h.workspace, id, quiet.taskId!, { limit: 65536 });
    assert.ok(whole.found && 'bytes' in whole && whole.bytes.toString().startsWith('q-1\nq-2'), 'its whole output by the same id');

    // A subagent that ends while the parent is idle: its answer comes with the next turn, as its own notice with its thread.
    await h.idle(id, 'idle before the subagent');
    await h.backend.sendMessage(h.workspace, id, 'go cx:bgagent');
    await until(async () => (await h.read(id), h.replies().some(text => text.includes('Spawned it.')) || undefined), 'the spawn reply');
    const helper = await until(async () => (await h.backend.listSubagents(h.workspace, id)).find(file => file.description === 'helper'), 'the helper listed');
    sandbox.fake.release('child');
    await until(async () => (await h.backend.listSubagents(h.workspace, id)).find(file => file.agentId === helper.agentId && file.finished), 'the helper done');
    await h.idle(id, 'idle after the helper');
    await h.backend.sendMessage(h.workspace, id, 'and now');
    // Codex writes the subagent's FINAL_ANSWER after the turn's AgentMessage and before task_complete: wait for the turn's end.
    await until(async () => (await h.read(id), h.replied('and now') && h.display().getMessages().at(-1)?.timing ? true : undefined), 'the next reply');
    const card = h.display().activity.snapshot(true).find(item => item.kind === 'agent' && item.taskId === helper.agentId)!;
    assert.deepEqual([card.status, card.summary], ['completed', 'Child result text.']);
    assert.ok(h.display().getMessages().some(message => message.taskNotifications?.some(entry => entry.text === 'Agent "/root/helper" finished\n\nChild result text.')));

    // interrupt_agent stops a subagent; closed, the session's listing keeps it stopped (its own file says "interrupted").
    await h.idle(id, 'idle before the interrupt');
    await h.backend.sendMessage(h.workspace, id, 'stop it cx:interrupt');
    await until(async () => (await h.read(id), h.replies().some(text => text.includes('Interrupted it.')) || undefined), 'the interrupt reply');
    pane = await h.idle(id, 'idle before closing');
    await h.backend.closeSession(h.workspace, id, pane.session.paneId!, pane.panePid!);
    const closed = await h.backend.readSession(h.workspace, id, true, true);
    assert.equal(closed.active, false);
    const victim = closed.subagents!.files.find(file => file.description === 'victim')!;
    assert.ok(victim.interruptedAt, JSON.stringify(victim));
    assert.equal(mergeSubagents(h.display().activity.snapshot(false), closed.subagents!.files, { live: 'gone' }).find(item => item.title === 'victim')?.status, 'stopped');
  } finally { assert.deepEqual(await sandbox.cleanup(), []); }
});

test('codex reads backend over a slow link: the first read after a rewind one command more; the quiet command\'s /ps once', { skip: skipWithoutCodex, timeout: 300_000 }, async () => {
  const sandbox = await world('cxreadsslow');
  const transport = new Transport(undefined, {});
  const h = harness(sandbox, transport, 'cxreadsslow', 250);
  const tags: string[] = [], run = transport.run.bind(transport);
  transport.run = async (workspace, script, options = {}) => { tags.push(options.tag ?? ''); return run(workspace, script, options); };
  try {
    const { id } = await started(h, 'first prompt');
    await h.backend.sendMessage(h.workspace, id, 'second prompt');
    await until(async () => (await h.read(id), h.replied('second prompt') || undefined), 'the second reply', 60_000);
    const pane = await h.idle(id, 'idle before the rewind');
    await h.backend.rewindTo(h.workspace, id, pane.session.paneId!, pane.panePid!, ['second prompt']);
    await h.backend.turnAction(h.workspace, id, pane.session.paneId!, pane.panePid!, { kind: 'sendRestored', text: 'second rewritten', original: 'second prompt' });
    await until(async () => (await h.read(id), h.replied('second rewritten') || undefined), 'the rewritten prompt answered', 60_000);
    // Reopened (the files before known): the poll and one older page.
    h.reset(id);
    tags.length = 0;
    await h.read(id);
    assert.deepEqual([h.users(), tags.filter(tag => tag !== 'codex.segment')], [['first prompt', 'second rewritten'], ['codex.poll', 'codex.older']]);
    await h.idle(id, 'idle before the quiet command');
    await h.backend.sendMessage(h.workspace, id, 'quiet cx:quiet');
    const quiet = await until(async () => { await h.read(id); return h.display().activity.snapshot(true).find(item => item.kind === 'shell' && item.background && item.taskId); }, 'the quiet command named', 60_000);
    await h.idle(id, 'idle with it running');
    const read = await h.backend.readTaskOutput(h.workspace, id, quiet.taskId!, { limit: 65536 });
    const again = await h.backend.readTaskOutput(h.workspace, id, quiet.taskId!, { limit: 65536 });
    assert.ok(read.found && again.found, 'read from /ps');
    const screen = (await h.read(id)).cli;
    assert.equal(screen?.kind === 'codex' ? screen.read.display?.split('\n').filter(row => row.trim() === '/ps').length : -1, 1, 'one /ps');
  } finally { assert.deepEqual(await sandbox.cleanup(), []); }
});
