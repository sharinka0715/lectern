// Codex CLI's commands and turn operations through CodexBackend against a real Codex CLI (sandbox CODEX_HOME, loopback
// fake service, private tmux): /compact, /goal, /rename (running and saved), skills, /review, /side, rewind, /fork,
// /clear, the queue taken back, sent now as a steer, and put back by a stop. Skipped where codex is not installed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Transport } from '../src/backend/transport';
import { closeDiagnostics, configureDiagnostics, flushDiagnostics } from '../src/diagnostics';
import { codexRead } from '../src/codex/adapter';
import { codexGoalIndicator } from '../src/codex/goal';
import { codexWorld, skipWithoutCodex, until } from './helpers/codex-sandbox';
import { commandPlans, harness, started } from './helpers/codex-commands';

test('codex commands backend: /compact, /goal to its end, /rename running and saved, skills, /review', { skip: skipWithoutCodex, timeout: 300_000 }, async () => {
  const world = await codexWorld({ tmux: 'cxcmd1', fake: { plans: commandPlans } });
  const h = harness(world, new Transport(undefined, {}), 'cxcmd1');
  try {
    const { id } = await started(h, 'some context cx:ctx');
    // /compact typed as it is (not a prompt): its boundary with what Codex recorded (manual, the context before and after).
    await h.backend.sendMessage(h.workspace, id, '/compact');
    const boundary = await until(async () => (await h.read(id), h.display().activity.lastCompact), 'the compaction');
    assert.equal(boundary.trigger, 'manual');
    assert.equal(boundary.preTokens, 50300);
    assert.ok((boundary.postTokens ?? 0) > 0 && boundary.postTokens! < 50300, JSON.stringify(boundary));
    assert.ok(!h.users().includes('/compact'));
    await h.idle(id, 'idle after /compact');
    // /goal: set, worked toward (a continuation turn the model ends with update_goal), the hint row's indicator.
    await h.backend.sendMessage(h.workspace, id, '/goal write the tests cx:gp');
    const met = await until(async () => { await h.read(id); const goal = h.display().goal?.current; return goal?.status === 'met' ? goal : undefined; }, 'the goal met');
    assert.equal(met.condition, 'write the tests cx:gp');
    await h.idle(id, 'idle after the goal');
    const indicator = await until(async () => {
      const read = await h.read(id);
      const result = codexGoalIndicator(codexRead(read)!.screen);
      return result.shown && !result.indicator ? result : undefined;
    }, 'the goal indicator clears');
    assert.deepEqual(indicator, { shown: true });
    assert.ok(!h.users().some(text => text.startsWith('/goal') && text !== '/goal write the tests cx:gp'));
    // /rename in the running pane: the list's title.
    const renamed = await h.backend.renameSession(h.workspace, id, 'Renamed Live');
    assert.equal(renamed.title, 'Renamed Live');
    await until(async () => (await h.backend.discover(h.workspace)).sessions.find(session => session.id === id && session.title === 'Renamed Live'), 'the new title');
    // Skills, from codex debug prompt-input: Codex's own.
    const skills = await h.backend.skillCatalog(h.workspace);
    assert.ok(skills.some(skill => skill.value === 'skill-creator' && skill.source === 'builtin' && skill.kind === 'skill'), JSON.stringify(skills));
    // /review with instructions: Lectern's review card, its verdict, the findings as the reply.
    await h.backend.sendMessage(h.workspace, id, '/review check the change cx:rv');
    const card = await until(async () => { await h.read(id); return h.display().getMessages().flatMap(message => message.tools).find(tool => tool.name === 'CodexReview' && tool.result); }, 'the review card');
    assert.deepEqual(JSON.parse(card.result!), { findings: 1, priorities: [2], correctness: 'patch is incorrect', confidence: 0.6 });
    // The findings come as the reply a moment after the card's verdict (another line of the rollout; a slow runner read
    // the card first).
    await until(async () => { await h.read(id); return h.replies().some(text => /Missing newline/.test(text)) || undefined; }, 'the findings as the reply');
    assert.ok(!h.users().some(text => /check the change/.test(text)), 'the reviewer\'s prompt is no prompt of the user\'s');
    // Closed, then renamed as saved: no session, the title kept.
    const pane = await h.idle(id, 'idle before closing');
    await h.backend.closeSession(h.workspace, id, pane.session.paneId!, pane.panePid!);
    const saved = await h.backend.renameSession(h.workspace, id, 'Renamed Saved');
    assert.equal(saved.title, 'Renamed Saved');
    const listed = await h.backend.discover(h.workspace);
    assert.equal(listed.sessions.find(session => session.id === id)?.title, 'Renamed Saved');
    assert.equal(listed.sessions.find(session => session.id === id)?.status, 'history');
  } finally {
    assert.deepEqual(await world.cleanup(), []);
  }
});

test('codex commands backend: rewind (to a later prompt, a multi-line one, the first) and send in its place, /side, /fork, /clear', { skip: skipWithoutCodex, timeout: 300_000 }, async () => {
  const world = await codexWorld({ tmux: 'cxcmd2', fake: { plans: commandPlans } });
  const h = harness(world, new Transport(undefined, {}), 'cxcmd2');
  try {
    const { id } = await started(h, 'first prompt');
    const prompts = ['first prompt', 'second line one\nsecond line two', 'third prompt'];
    for (const text of prompts.slice(1)) {
      await h.backend.sendMessage(h.workspace, id, text);
      await until(async () => (await h.read(id), h.replied(text) || undefined), `the reply to ${text}`);
      await h.idle(id, 'idle');
    }
    const thread = h.backend.threadOf(id)!;
    // Back to the multi-line prompt: Codex puts it into its box; Lectern's replaces it and goes on from there.
    let pane = await h.idle(id, 'idle before the rewind');
    const back = await h.backend.rewindTo(h.workspace, id, pane.session.paneId!, pane.panePid!, prompts.slice(1));
    assert.equal(back.restoredDraft, prompts[1]);
    assert.equal(codexRead(await h.read(id))?.screen.composer?.text, prompts[1]);
    await h.backend.turnAction(h.workspace, id, pane.session.paneId!, pane.panePid!, { kind: 'sendRestored', text: 'second rewritten', original: prompts[1] });
    h.reset(id);
    await until(async () => (await h.read(id), h.replied('second rewritten') || undefined), 'the rewritten prompt answered');
    assert.deepEqual(await h.whole(id), ['first prompt', 'second rewritten'], 'the history after the rewind: its new file and the part before it');
    assert.equal(h.backend.threadOf(id), thread, 'the same thread');
    // Back to the first prompt (Codex starts the rollout over, the same thread).
    pane = await h.idle(id, 'idle before the second rewind');
    assert.equal((await h.backend.rewindTo(h.workspace, id, pane.session.paneId!, pane.panePid!, ['first prompt', 'second rewritten'])).restoredDraft, 'first prompt');
    await h.backend.turnAction(h.workspace, id, pane.session.paneId!, pane.panePid!, { kind: 'sendRestored', text: 'first rewritten', original: 'first prompt' });
    h.reset(id);
    await until(async () => (await h.read(id), h.replied('first rewritten') || undefined), 'the first prompt rewritten');
    assert.deepEqual(await h.whole(id), ['first rewritten']);
    // /side: the answer from the side's rollout, the side closed (archived), the pane still the main thread's.
    pane = await h.idle(id, 'idle before /side');
    assert.deepEqual(await h.backend.askBtw(h.workspace, id, pane.session.paneId!, pane.panePid!, 'what is this cx:side'), ['side answer line 1', 'side answer line 2', 'side answer line 3']);
    pane = await h.idle(id, 'the main box back after /side');
    assert.equal(codexRead(pane)?.screen.composer?.placeholder, 'Ask Codex to do anything');
    assert.equal(h.backend.threadOf(id), thread);
    assert.ok(!(await h.backend.discover(h.workspace)).sessions.some(session => session.title.includes('what is this')), 'no side chat listed');
    // /fork: the pane goes on with the new thread (the worktree choice answered: the sandbox folder is a repository).
    const forked = await h.backend.forkSession(h.workspace, id, pane.session.paneId!, pane.panePid!);
    assert.notEqual(forked.fork.id, id);
    assert.deepEqual([forked.fork.paneId, forked.original.status, forked.original.path], [pane.session.paneId, 'history', `codex:${thread}`]);
    h.reset(forked.fork.id);
    await h.idle(forked.fork.id, 'the fork idle');
    assert.deepEqual(await h.whole(forked.fork.id), ['first rewritten'], 'the fork shows pre-fork history before sending a new message');
    await h.backend.sendMessage(h.workspace, forked.fork.id, 'in the fork');
    await until(async () => (await h.read(forked.fork.id), h.replied('in the fork') || undefined), 'the fork answered');
    assert.deepEqual(await h.whole(forked.fork.id), ['first rewritten', 'in the fork'], 'the fork reads the history it was forked from');
    // /clear: the pane follows the new thread; the fork stays as history.
    await h.backend.sendMessage(h.workspace, forked.fork.id, '/clear');
    const cleared = await until(async () => (await h.backend.discover(h.workspace)).sessions.find(session => session.paneId === pane.session.paneId && session.id !== forked.fork.id), 'the new thread');
    assert.ok(cleared.id);
    assert.equal((await h.read(forked.fork.id)).session.status, 'history');
  } finally {
    assert.deepEqual(await world.cleanup(), []);
  }
});

test('codex commands backend: the queue taken back, sent now as a steer, put back by a stop; /goal mid-reply; a long /goal', { skip: skipWithoutCodex, timeout: 300_000 }, async () => {
  const world = await codexWorld({ tmux: 'cxcmd3', fake: { plans: commandPlans } });
  const h = harness(world, new Transport(undefined, {}), 'cxcmd3');
  const queued = (result: Awaited<ReturnType<typeof h.read>>) => codexRead(result)?.screen.pending?.queued.length ?? 0;
  try {
    const { id } = await started(h);
    await h.backend.sendMessage(h.workspace, id, 'hold me cx:hold');
    let pane = await h.busy(id, 'the held reply');
    const action = (kind: 'queue' | 'steer' | 'command', text: string) => h.backend.turnAction(h.workspace, id, pane.session.paneId!, pane.panePid!, { kind, text });
    await action('queue', 'q one');
    await action('queue', 'q two a\nq two b');
    await until(async () => queued(await h.read(id)) === 2 || undefined, 'two queued');
    // Back to the box: both, in queue order, Codex's box empty again, the reply going on.
    const back = await h.backend.turnAction(h.workspace, id, pane.session.paneId!, pane.panePid!, { kind: 'withdrawQueue' });
    assert.deepEqual(back, { withdrawn: 'q one\nq two a\nq two b' });
    pane = await h.read(id);
    assert.deepEqual([queued(pane), codexRead(pane)?.screen.composer?.empty, !!codexRead(pane)?.screen.busy], [0, true, true]);
    // A /goal during the reply goes in at once (Enter): the hint row says it is pursued.
    await action('command', '/goal finish the held work cx:gp');
    await until(async () => codexRead(await h.read(id))?.screen.hints?.goal?.startsWith('Pursuing goal') || h.display().goal?.current?.condition === 'finish the held work cx:gp' || undefined, 'the goal set mid-reply');
    await h.backend.turnAction(h.workspace, id, pane.session.paneId!, pane.panePid!, { kind: 'command', text: '/goal clear' });
    await until(async () => (await h.read(id), h.display().goal?.current?.status === 'cleared') || undefined, 'the goal cleared');
    // "Send now": the queued message taken back and sent with Enter, a steer into the running turn.
    await action('queue', 'steer me now');
    await until(async () => queued(await h.read(id)) === 1 || undefined, 'one queued');
    const from = world.fake.requests.length;
    await h.backend.turnAction(h.workspace, id, pane.session.paneId!, pane.panePid!, { kind: 'flushQueue' });
    // Before the model's output starts, Codex holds a steer for the next step ("Messages to be submitted after next tool
    // call"); released, it goes into the same turn's next request.
    pane = await until(async () => { const result = await h.read(id); return codexRead(result)?.screen.pending?.steer.some(item => item.text === 'steer me now') ? result : undefined; }, 'the steer pending');
    assert.equal(queued(pane), 0);
    world.fake.release('hold');
    await world.fake.waitFor((request: { body?: unknown }) => JSON.stringify(request.body ?? '').includes('steer me now'), { from });
    await h.idle(id, 'idle after the steer');
    // A stop with messages queued: Codex puts them into its box; Lectern takes them for its own.
    await h.backend.sendMessage(h.workspace, id, 'hold again cx:hold2');
    pane = await h.busy(id, 'the second held reply');
    await action('queue', 'q a');
    await action('queue', 'q b');
    await until(async () => queued(await h.read(id)) === 2 || undefined, 'two queued again');
    const stopped = await h.backend.turnAction(h.workspace, id, pane.session.paneId!, pane.panePid!, { kind: 'stop' });
    assert.deepEqual(stopped, { withdrawn: 'q a\nq b' });
    pane = await h.idle(id, 'idle and empty after the stop');
    world.fake.release('hold2');
    // A /goal of a paragraph, under 1000 characters: wrapped over the box's rows, it was refused as not landed.
    const paragraph = `${'请把偶发失败逐个找出来定位根因并修复，修完后跑一遍完整测试，'.repeat(6)}cx:gp`;
    await h.backend.sendMessage(h.workspace, id, `/goal ${paragraph}`);
    await until(async () => { await h.read(id); const current = h.display().goal?.current; return current?.condition === paragraph && current.status === 'met' || undefined; }, 'the wrapped goal met');
    pane = await h.idle(id, 'idle after the wrapped goal');
    // A /goal over 1000 characters: set as a goal (two pastes), not sent as a folded prompt. (Codex leaves an objective
    // this long out of what it tells the model, so the fake cannot end it: cleared here.)
    const objective = `${'long goal text '.repeat(80).trim()} cx:gp2`;
    await h.backend.sendMessage(h.workspace, id, `/goal ${objective}`);
    await until(async () => { await h.read(id); const current = h.display().goal?.current; return current?.status === 'active' && current.condition === objective || undefined; }, 'the long goal set');
    assert.ok(!h.users().some(text => text.includes('long goal text') && !text.startsWith('/goal')), 'no prompt of it');
    pane = await h.read(id);
    await h.backend.turnAction(h.workspace, id, pane.session.paneId!, pane.panePid!, { kind: 'command', text: '/goal clear' });
    await until(async () => (await h.read(id), h.display().goal?.current?.status === 'cleared') || undefined, 'the long goal cleared');
  } finally {
    world.fake.release('hold'); world.fake.release('hold2');
    assert.deepEqual(await world.cleanup(), []);
  }
});

test('codex commands backend: a rewind asked while the screen still shows the turn at work waits for its end', { skip: skipWithoutCodex, timeout: 180_000 }, async () => {
  // On a loaded machine the turn's end reaches the rollout (Lectern idle) before Codex's screen (macOS CI): a rewind asked
  // right then was refused at once ("the box is not empty"). Here the reply is held on screen and released 1.5 s after.
  const world = await codexWorld({ tmux: 'cxcmd4', fake: { plans: commandPlans } });
  const h = harness(world, new Transport(undefined, {}), 'cxcmd4');
  try {
    const { id } = await started(h, 'first prompt');
    await h.backend.sendMessage(h.workspace, id, 'hold me cx:hold');
    const pane = await until(async () => { const read = await h.read(id); return codexRead(read)?.screen.busy ? read : undefined; }, 'the held turn on screen');
    const release = setTimeout(() => world.fake.release('hold'), 1500);
    try {
      const back = await h.backend.rewindTo(h.workspace, id, pane.session.paneId!, pane.panePid!, ['hold me cx:hold']);
      assert.equal(back.restoredDraft, 'hold me cx:hold');
    } finally { clearTimeout(release); world.fake.release('hold'); }
  } finally {
    assert.deepEqual(await world.cleanup(), []);
  }
});

test('codex commands backend: a command sent as idle while the screen still shows the turn waits for it, then Enter', { skip: skipWithoutCodex, timeout: 180_000 }, async () => {
  // Lectern reads a turn's end in the rollout before Codex's screen shows it on a loaded machine (macOS CI): /compact
  // sent then went with Tab (a reply running), which reached Codex after the turn had ended and only completed the
  // command in its list; /compact stayed in the box. Here the turn is held on screen and released 1.5 s after.
  const diagnostics = mkdtempSync(path.join(os.tmpdir(), 'lcx-diag-'));
  configureDiagnostics({ directory: diagnostics, captureContent: false });
  const world = await codexWorld({ tmux: 'cxcmd5', fake: { plans: commandPlans } });
  const h = harness(world, new Transport(undefined, {}), 'cxcmd5');
  try {
    const { id } = await started(h, 'some context cx:ctx');
    await h.backend.sendMessage(h.workspace, id, 'hold me cx:hold');
    await until(async () => codexRead(await h.read(id))?.screen.busy || undefined, 'the held turn on screen');
    const release = setTimeout(() => world.fake.release('hold'), 1500);
    try { await h.backend.sendMessage(h.workspace, id, '/compact', 'send'); } finally { clearTimeout(release); world.fake.release('hold'); }
    await until(async () => (await h.read(id), h.display().activity.lastCompact), 'the compaction');
    await flushDiagnostics();
    const sent = readdirSync(diagnostics).flatMap(name => readFileSync(path.join(diagnostics, name), 'utf8').split('\n')).filter(Boolean)
      .map(line => JSON.parse(line) as { event: string; data?: { key?: string; length?: number } }).filter(event => event.event === 'codex.sent');
    assert.equal(sent.at(-1)?.data?.key, 'Enter', 'sent with Enter once the turn ended on screen, not queued with Tab');
  } finally {
    assert.deepEqual(await world.cleanup(), []);
    await closeDiagnostics(); configureDiagnostics();
    rmSync(diagnostics, { recursive: true, force: true });
  }
});
