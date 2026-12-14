// A real Codex CLI's non-blocking questions (request_user_input_async, offered by default now) answered from Lectern's
// cards through CodexBackend (sandbox, loopback fake, private tmux): while the turn runs, keys in Codex's async question
// view (a written answer to the second question, a suggested one to the first, the third skipped; the view closed
// again each time), the answers waiting as steers and then in the rollout exactly as Codex's own envelope, and what the
// model got; after the turn (Codex drops them), each answer a message of its own; one handled in the terminal first
// (skipped there: Lectern finds it gone; answered there: its answer waits; the last skipped: Codex holds none, gone).
// Skipped where codex is not installed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { codexRead } from '../src/codex/adapter';
import { MessageDisplay } from '../src/core/message-display';
import { asyncQuestionKey } from '../src/shared/codex-async';
import { showsQuestion } from '../src/codex/async-answer';
import { asyncQuestionState, asyncRecords } from '../src/renderer/codex-async-scope';
import { skipWithoutCodex, until } from './helpers/codex-sandbox';
import { dialogWorld } from './helpers/codex-dialogs';
import { answer, answerAfterTurn, answerWhileRunning, assertBoxBack, asyncTargets, newestCard, recordedAnswers, reply, rolloutReplies } from './helpers/codex-async';

type World = Awaited<ReturnType<typeof dialogWorld>>;

/** Handled in the terminal while the turn runs: the first skipped there (Lectern then finds it gone, no answer sent), the
 * second answered there (its answer waits, the card shows it), the last skipped there (Codex holds none: gone). */
async function handledInTerminal(w: World, id: string, pane: string) {
  const keys = (...args: string[]) => execFileSync('tmux', ['-L', 'cxasync', 'send-keys', '-t', pane, ...args]);
  const screen = async () => codexRead(await w.read(id))!.screen;
  const shows = (what: string, test: (now: Awaited<ReturnType<typeof screen>>) => boolean) => until(async () => test(await screen()) || undefined, what, w.timeout);
  await w.backend.sendMessage(w.workspace, id, 'ask in the terminal cx:aqterm');
  const { card } = await newestCard(w, id, 4, 4, asyncTargets(w).map(asked => asked[0].call));
  const [color, notes, size, shape] = card;
  keys('S-Left'); await shows('the view open', now => now.asyncView?.progress?.index === 1);
  keys('C-]'); await shows('the first skipped', now => now.asyncView?.progress?.total === 3);
  keys('S-Right'); await shows('the box back', now => !!now.composer);
  const sent = rolloutReplies(w).length;
  assert.deepEqual(await answer(w, id, color, { kind: 'option', label: 'red' }), { state: 'gone' });
  await assertBoxBack(w, id);
  keys('S-Left'); await shows('the second', now => showsQuestion(now.asyncView, notes));
  keys('-l', 'typed in the terminal'); await shows('typed', now => now.asyncView?.field?.text === 'typed in the terminal');
  await new Promise(resolve => setTimeout(resolve, 400));
  keys('Enter'); await shows('the third', now => now.asyncView?.title === 'Pick a size?' && now.asyncView.progress?.total === 2);
  keys('C-]'); await shows('the last one alone', now => now.asyncView?.title === 'Pick a shape?' && !now.asyncView.progress);
  keys('C-]'); await shows('the box back', now => !!now.composer);
  // Codex holds none while its turn runs (two reads): the skipped one is gone; the answer typed there waits.
  const live = await until(async () => { const read = codexRead(await w.read(id))?.async; return read?.settled[asyncQuestionKey(size)]?.state === 'gone' ? read : undefined; }, 'gone', w.timeout);
  const scope = { ...asyncRecords(w.display.getMessages()), live, usable: true, running: true, busy: false, answer: async () => {} };
  assert.deepEqual(card.map(asked => asyncQuestionState(scope, asked.call, { question: asked.title, index: asked.index })),
    [{ state: 'handled' }, { state: 'answered', answer: 'typed in the terminal', waiting: true }, { state: 'handled' }, { state: 'handled' }]);
  assert.equal(live.settled[asyncQuestionKey(shape)]?.state, 'gone');
  w.world.fake.release('aqterm');
  await reply(w, id, '[1,"typed in the terminal"]]');
  assert.equal(rolloutReplies(w).length, sent + 1, 'only the answer typed there');
  assert.equal(recordedAnswers(w)[asyncQuestionKey(notes)], 'typed in the terminal');
  await w.idle(id);
}

test('codex async questions: answered while the turn runs (keys in Codex) and after it (messages); handled in the terminal', { skip: skipWithoutCodex, timeout: 600_000 }, async () => {
  const w = await dialogWorld('cxasync');
  try {
    const { id } = await w.backend.createSession(w.workspace);
    w.display = new MessageDisplay(id);
    const ready = await w.idle(id);
    // Offered by default, with blocking questions in Default mode too.
    await answerWhileRunning(w, id);
    const offered = w.world.fake.requests.find(request => request.kind === 'main' && request.plan === 'aqrun')!;
    assert.deepEqual(offered.tools.filter(tool => /request_user_input|send_user_message/u.test(tool)).sort(), ['message_user.request_user_input', 'request_user_input_async']);
    await answerAfterTurn(w, id);
    // A skip after the turn: nothing to send.
    await w.backend.sendMessage(w.workspace, id, 'ask and end again cx:aqskip');
    const { card: later } = await newestCard(w, id, 2, 0, asyncTargets(w).map(card => card[0].call));
    await w.idle(id);
    const before = rolloutReplies(w).length;
    assert.deepEqual(await answer(w, id, later[1], { kind: 'skip' }), { state: 'skipped' });
    assert.equal(rolloutReplies(w).length, before);
    await handledInTerminal(w, id, ready.session.paneId!);
  } finally {
    assert.deepEqual(await w.close(), []);
  }
});
