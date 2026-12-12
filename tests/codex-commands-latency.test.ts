// Codex CLI's commands and turn operations with a network round trip on every target command (250 ms first, as over
// SSH): a rewind's Esc Esc and arrow keys, the rewritten prompt, the queue taken back one Alt+Up at a time, a stop that
// puts the queue back, /side closed, /fork's worktree choice, a /goal mid-reply. Each lands once. Skipped without codex.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Transport } from '../src/backend/transport';
import { codexRead } from '../src/codex/adapter';
import { codexWorld, skipWithoutCodex, until } from './helpers/codex-sandbox';
import { commandPlans, harness, started } from './helpers/codex-commands';

test('codex commands over a slow link: rewind, the queue back and on a stop, /side, /fork, /goal mid-reply', { skip: skipWithoutCodex, timeout: 500_000 }, async () => {
  const world = await codexWorld({ tmux: 'cxcmdslow', fake: { plans: commandPlans } });
  const h = harness(world, new Transport(undefined, {}), 'cxcmdslow', 250);
  const queued = (result: Awaited<ReturnType<typeof h.read>>) => codexRead(result)?.screen.pending?.queued.length ?? 0;
  try {
    const { id } = await started(h, 'first slow prompt');
    await h.backend.sendMessage(h.workspace, id, 'second slow\nprompt');
    await until(async () => (await h.read(id), h.replied('second slow\nprompt') || undefined), 'the second reply', 60_000);
    let pane = await h.idle(id, 'idle before the rewind');
    assert.equal((await h.backend.rewindTo(h.workspace, id, pane.session.paneId!, pane.panePid!, ['second slow\nprompt'])).restoredDraft, 'second slow\nprompt');
    await h.backend.turnAction(h.workspace, id, pane.session.paneId!, pane.panePid!, { kind: 'sendRestored', text: 'second rewritten slowly', original: 'second slow\nprompt' });
    await until(async () => (await h.read(id), h.replied('second rewritten slowly') || undefined), 'the rewritten reply', 60_000);
    assert.deepEqual(await h.whole(id), ['first slow prompt', 'second rewritten slowly']);
    // The queue: taken back, then put back by a stop; each prompt sent once.
    await h.idle(id, 'idle before holding');
    await h.backend.sendMessage(h.workspace, id, 'hold slowly cx:hold');
    pane = await h.busy(id, 'the held reply');
    const action = (kind: 'queue' | 'command', text: string) => h.backend.turnAction(h.workspace, id, pane.session.paneId!, pane.panePid!, { kind, text });
    await action('queue', 'slow one');
    await action('queue', 'slow two');
    await until(async () => queued(await h.read(id)) === 2 || undefined, 'two queued', 60_000);
    assert.deepEqual(await h.backend.turnAction(h.workspace, id, pane.session.paneId!, pane.panePid!, { kind: 'withdrawQueue' }), { withdrawn: 'slow one\nslow two' });
    await action('command', '/goal slow goal cx:gp');
    await until(async () => (await h.read(id), h.display().goal?.current?.condition === 'slow goal cx:gp') || undefined, 'the goal set mid-reply', 60_000);
    await action('command', '/goal clear');
    await action('queue', 'slow three');
    await until(async () => queued(await h.read(id)) === 1 || undefined, 'one queued', 60_000);
    assert.deepEqual(await h.backend.turnAction(h.workspace, id, pane.session.paneId!, pane.panePid!, { kind: 'stop' }), { withdrawn: 'slow three' });
    world.fake.release('hold');
    pane = await h.idle(id, 'idle after the stop');
    // /side closed again; /fork with its worktree choice.
    assert.deepEqual(await h.backend.askBtw(h.workspace, id, pane.session.paneId!, pane.panePid!, 'slow side cx:side'), ['side answer line 1', 'side answer line 2', 'side answer line 3']);
    pane = await h.idle(id, 'the main box after /side');
    const forked = await h.backend.forkSession(h.workspace, id, pane.session.paneId!, pane.panePid!);
    assert.equal(forked.fork.paneId, pane.session.paneId);
    const counts = new Map<string, number>();
    for (const text of await h.whole(id)) counts.set(text, (counts.get(text) ?? 0) + 1);
    assert.ok([...counts.values()].every(count => count === 1), JSON.stringify([...counts]));
    assert.ok(!counts.has('slow one') && !counts.has('slow two') && !counts.has('slow three'), 'nothing taken back was sent');
  } finally {
    world.fake.release('hold');
    assert.deepEqual(await world.cleanup(), []);
  }
});
