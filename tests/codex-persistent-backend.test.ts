// A Persistent turn with a real Codex CLI (sandbox, loopback fake, private tmux) driven by CodexBackend: the level chosen
// at launch, work, an answer sampled again, clock.sleep, an async message and a long sleep; the turn at work throughout
// (no busy row after an answer: Lectern's status line says so), a message sent meanwhile queued, sent now as a steer
// (the sleep ends early), stopped during the next sleep; unread from its answers; then the rewind list Lectern offers
// against Codex's own transcript browsing, the steer listed and refused.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { Transport, quoteShell as q } from '../src/backend/transport';
import { CodexBackend } from '../src/codex/backend';
import { codexRead } from '../src/codex/adapter';
import { parseCodexScreen } from '../src/codex/screen';
import { selectedPrompt } from '../src/codex/rewind';
import { MessageDisplay } from '../src/core/message-display';
import type { ReadResult } from '../src/backend';
import type { Workspace } from '../src/shared/types';
import { setLocale } from '../src/shared/i18n';
import { DEMO_PLANS } from '../scripts/codex-matrix/plans.mjs';
import { PERSISTENT_MODEL, PERSISTENT_PLANS } from '../scripts/codex-matrix/persistent.mjs';
import { MODELS } from '../scripts/codex-matrix/fake-codex.mjs';
import { codexWorld, skipWithoutCodex, until } from './helpers/codex-sandbox';

setLocale('zh-CN');
const LABEL = 'cxpersist';
const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

test('codex persistent: a long turn at work through its sleeps, a steer sent now, stopped; the rewind list as Codex browses it', { skip: skipWithoutCodex, timeout: 300_000 }, async () => {
  const world = await codexWorld({ tmux: LABEL, fake: { plans: { ...DEMO_PLANS, ...PERSISTENT_PLANS }, models: [PERSISTENT_MODEL, ...MODELS] } });
  const { sandbox, fake } = world;
  const transport = new Transport(undefined, {});
  const threads = new Map<string, string>();
  const backend = new CodexBackend(transport, (...args) => ['tmux', '-L', LABEL, ...args].map(q).join(' '), sandbox.binary, undefined,
    { codexConversations: () => threads, saveCodexConversation: async (session, thread) => { if (thread) threads.set(session, thread); else threads.delete(session); } });
  const workspace: Workspace = { id: 'codex-persistent', name: 'work', kind: 'local', cwd: sandbox.work, agent: 'codex' };
  let display = new MessageDisplay('');
  const read = async (id: string) => { const result = await backend.readSession(workspace, id); display.ingestJsonl(result.jsonl, result.reset, result.reset ? !!result.olderCursor : undefined); return result; };
  const said = (text: string) => display.getMessages().some(message => message.role === 'assistant' && message.text.includes(text));
  const asked = (text: string) => fake.requests.some(request => request.kind === 'main' && JSON.stringify(request.body?.input ?? '').includes(text));
  try {
    const created = await backend.createSession(workspace, undefined, { model: PERSISTENT_MODEL.slug, effort: 'persistent' });
    const id = created.id;
    display = new MessageDisplay(id); backend.resetRead(workspace.id, id);
    const idle = await until(async () => { const result = await read(id); return result.active && codexRead(result)?.screen.statusLine?.reasoning === 'persistent' ? result : undefined; }, 'Persistent at launch');
    const discovered = (await backend.discover(workspace)).sessions.find(session => session.id === id);
    await backend.sendMessage(workspace, id, 'go cx:persist');
    // Until the async message: the turn at work all along, with and without a busy row.
    const sources = new Set<string | undefined>();
    let during: ReadResult | undefined;
    for (const end = Date.now() + 30_000; !during && Date.now() < end; await delay(200)) {
      const result = await read(id);
      assert.notEqual(result.nativeStatus, 'idle', 'never idle while the Persistent turn runs');
      sources.add(codexRead(result)?.screen.busy?.source);
      if (said('Heads up: still watching.') && said('First result: all good.')) during = result;
    }
    assert.ok(during, 'the async message');
    assert.ok(fake.requests.every(request => request.kind !== 'main' || request.effort === 'disabled'), 'Persistent goes to the API as effort "disabled"');
    const sleeping = await until(async () => { const result = await read(id); return codexRead(result)?.screen.busy?.source === 'run-state' ? result : undefined; }, 'no busy row while it sleeps after the message');
    assert.deepEqual([sleeping.nativeStatus, sleeping.session.status, codexRead(sleeping)?.screen.statusLine?.runState], ['busy', 'working', 'Working']);
    assert.ok((sleeping.statusLine?.inputTokens ?? 0) > 0 && (sleeping.statusLine?.contextWindowSize ?? 0) > 0, `the context while it sleeps: ${JSON.stringify(sleeping.statusLine)}`);
    // Sent meanwhile: Codex 0.178+ Persistent turns steer at once (no queue); 0.177 queues (Tab) and "send now" steers.
    const steerOnly = !!codexRead(sleeping)?.screen.hints?.persistent;
    await backend.sendMessage(workspace, id, 'steer note');
    if (steerOnly) {
      assert.equal(codexRead(sleeping)?.screen.hints?.persistent, 'sleeping');
    } else {
      const queued = await until(async () => { const result = await read(id); return codexRead(result)?.screen.pending?.queued.some(item => item.text === 'steer note') ? result : undefined; }, 'the message queued');
      assert.ok(!asked('steer note'));
      await backend.turnAction(workspace, id, queued.session.paneId!, queued.panePid!, { kind: 'flushQueue' });
    }
    await until(() => asked('steer note') || undefined, 'the steer in the next request (its sleep ended early)', 15_000);
    await until(async () => (await read(id), said('Noted: steer seen.') || undefined), 'the answer to it');
    const steer = display.getMessages().find(message => message.role === 'user' && message.text === 'steer note');
    assert.equal(steer?.steer, true);
    // Stopped during the next sleep (no busy row: the run state lets the stop press Esc).
    const asleep = await until(async () => { const result = await read(id); return codexRead(result)?.screen.busy?.source === 'run-state' ? result : undefined; }, 'asleep again');
    await backend.turnAction(workspace, id, asleep.session.paneId!, asleep.panePid!, { kind: 'stop' });
    const stopped = await until(async () => { const result = await read(id); return result.nativeStatus === 'idle' && display.getMessages().at(-1)?.timing?.stopped ? result : undefined; }, 'stopped');
    assert.ok((display.getMessages().at(-1)?.timing?.wallMs ?? Infinity) < 30_000, 'its time since the steer');
    // Unread: its answers count though the turn never completed.
    const file = (await backend.discover(workspace)).sessions.find(session => session.id === id)?.replyProgress;
    assert.ok(file && discovered);
    const listed = (await backend.discover(workspace, { [id]: { inode: file.inode, offset: 1 } })).sessions.find(session => session.id === id);
    assert.ok(listed?.replyProgress?.completedThrough, JSON.stringify(listed?.replyProgress));

    // A plain turn after it and a `!` command, then the list: Lectern's prompts are the rows Codex browses.
    await backend.sendMessage(workspace, id, 'after cx:demo');
    await until(async () => { const result = await read(id); return result.nativeStatus === 'idle' && display.getMessages().filter(message => message.role === 'user').at(-1)?.text === 'after cx:demo' ? result : undefined; }, 'the plain turn');
    await backend.sendMessage(workspace, id, '!echo shell-ok');
    const last = await until(async () => { const result = await read(id); return result.nativeStatus === 'idle' && display.getMessages().some(message => message.shell) ? result : undefined; }, 'the ! command');
    const lectern = display.getMessages().filter(message => message.role === 'user' && message.source === 'jsonl' && !message.shell && message.rewindUuid).map(message => message.text);
    assert.deepEqual(lectern, ['go cx:persist', 'steer note', 'after cx:demo']);
    const tmux = (...args: string[]) => execFileSync('tmux', ['-L', LABEL, ...args]).toString();
    const pane = last.session.paneId!;
    const capture = () => { const raw = tmux('capture-pane', '-p', '-e', '-t', pane); const screen = parseCodexScreen(raw); return { screen, text: selectedPrompt(raw, screen)?.text }; };
    tmux('send-keys', '-t', pane, 'Escape');
    const firstEsc = await until(async () => { const c = capture(); return c.screen.hints?.backtrack ? c : undefined; }, 'backtrack primed or browsing', 10_000);
    if (firstEsc.screen.hints?.backtrack === 'primed') tmux('send-keys', '-t', pane, 'Escape');
    const opened = await until(async () => { const c = capture(); return c.screen.hints?.backtrack === 'browsing' && c.text ? c.text : undefined; }, 'backtrack browsing', 10_000);
    const browsed = [opened];
    for (let i = 0; i < 6; i++) {
      tmux('send-keys', '-t', pane, 'Left');
      const changed = await until(async () => { const c = capture(); return c.screen.hints?.backtrack === 'browsing' && c.text && c.text !== browsed.at(-1) ? c.text : undefined; }, 'previous prompt', 1500).catch(() => undefined);
      if (!changed) break;
      browsed.push(changed);
    }
    tmux('send-keys', '-t', pane, 'Escape');
    assert.deepEqual(browsed.reverse(), lectern, 'Codex browses the same prompts, the steer among them');
    // Lectern offers no rewind to the steer; Codex itself refuses one (and its box is left empty).
    const ready = await until(async () => { const result = await read(id); return codexRead(result)?.screen.composer?.empty && !codexRead(result)?.screen.hints?.backtrack ? result : undefined; }, 'browsing left');
    await assert.rejects(backend.rewindTo(workspace, id, pane, ready.panePid!, ['steer note', 'after cx:demo']), /Codex CLI 不能单独回退到它/);
    assert.ok(await until(async () => codexRead(await read(id))?.screen.composer?.empty || undefined, 'the box empty again'));
    assert.ok(stopped && idle);
  } finally {
    assert.deepEqual(await world.cleanup(), []);
  }
});

test('codex persistent over a slow link (250 ms a command): queued during a sleep, sent now, stopped; each once', { skip: skipWithoutCodex, timeout: 300_000 }, async () => {
  const label = 'cxpersistslow';
  const world = await codexWorld({ tmux: label, fake: { plans: { ...DEMO_PLANS, ...PERSISTENT_PLANS }, models: [PERSISTENT_MODEL, ...MODELS] } });
  const { sandbox, fake } = world;
  const transport = new Transport(undefined, {});
  const slow = new Proxy(transport, { get: (target, key) => key === 'run'
    ? async (...args: Parameters<Transport['run']>) => { await delay(250); return target.run(...args); } : Reflect.get(target, key) });
  const backend = new CodexBackend(slow, (...args) => ['tmux', '-L', label, ...args].map(q).join(' '), sandbox.binary);
  const workspace: Workspace = { id: 'codex-persistent-slow', name: 'work', kind: 'local', cwd: sandbox.work, agent: 'codex' };
  const sent = (text: string) => fake.requests.filter(request => request.kind === 'main' && JSON.stringify(request.body?.input ?? '').includes(`"${text}"`)).length;
  try {
    const { id } = await backend.createSession(workspace, undefined, { model: PERSISTENT_MODEL.slug, effort: 'persistent' });
    await until(async () => { const result = await backend.readSession(workspace, id); return codexRead(result)?.screen.statusLine?.reasoning === 'persistent' || undefined; }, 'Persistent', 60_000);
    await backend.sendMessage(workspace, id, 'go cx:persist');
    // The request answered with the async message and the long sleep.
    await until(() => fake.requests.some(request => request.plan === 'persist' && request.step === 2) || undefined, 'the long sleep', 60_000);
    const sleeping = await until(async () => { const result = await backend.readSession(workspace, id); return codexRead(result)?.screen.busy?.source === 'run-state' ? result : undefined; }, 'asleep', 60_000);
    const steerOnly = !!codexRead(sleeping)?.screen.hints?.persistent;
    await backend.sendMessage(workspace, id, 'steer note');
    if (!steerOnly) {
      await until(async () => codexRead(await backend.readSession(workspace, id))?.screen.pending?.queued.some(item => item.text === 'steer note') || undefined, 'queued', 60_000);
      await backend.turnAction(workspace, id, sleeping.session.paneId!, sleeping.panePid!, { kind: 'flushQueue' });
    }
    await until(() => fake.requests.filter(request => request.plan === 'persist' && request.step === 3).length >= 2 || undefined, 'its answer, then the next sleep', 60_000);
    await until(async () => codexRead(await backend.readSession(workspace, id))?.screen.busy?.source === 'run-state' || undefined, 'asleep again', 60_000);
    await backend.turnAction(workspace, id, sleeping.session.paneId!, sleeping.panePid!, { kind: 'stop' });
    await until(async () => (await backend.readSession(workspace, id)).nativeStatus === 'idle' || undefined, 'stopped', 60_000);
    // The prompt went in once, the steer once (every request after it carries it once, as history).
    assert.equal(fake.requests.filter(request => request.kind === 'main' && JSON.stringify(request.body?.input ?? '').split('go cx:persist').length > 2).length, 0);
    assert.ok(sent('steer note') >= 1);
    assert.equal(fake.requests.filter(request => request.kind === 'main' && JSON.stringify(request.body?.input ?? '').split('steer note').length > 2).length, 0);
  } finally {
    assert.deepEqual(await world.cleanup(), []);
  }
});
