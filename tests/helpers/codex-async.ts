// Non-blocking questions of a real Codex CLI answered through CodexBackend (codex-async-answer-backend and its
// latency version): the cards' questions as the transcript gives them, Lectern's answers while the turn runs (keys in
// Codex's async question view) and after it (a message), and what the model got.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setTimeout as pause } from 'node:timers/promises';
import { codexRead } from '../../src/codex/adapter';
import { asyncAsked, asyncQuestionState, asyncRecords } from '../../src/renderer/codex-async-scope';
import { asyncQuestionKey, asyncReplyEnvelope, type AsyncQuestionAction, type AsyncQuestionTarget } from '../../src/shared/codex-async';
import { asyncReplies } from '../../scripts/codex-matrix/dialog-plans.mjs';
import { until } from './codex-sandbox';
import type { dialogWorld } from './codex-dialogs';

type World = Awaited<ReturnType<typeof dialogWorld>>;
/** The cards' questions (the newest call last), as AsyncQuestionCard reads them. */
export function asyncTargets(w: World): AsyncQuestionTarget[][] {
  return w.tools().filter(tool => tool.name === 'AskUserQuestion').flatMap(tool => {
    const asked = asyncAsked(tool);
    return asked ? [asked.map(question => ({ call: tool.id, index: question.index, title: question.question, options: question.options }))] : [];
  });
}
/** Until the newest card (another call than `seen` ones) has `count` questions and Codex's view holds `held` (undefined: any). */
export async function newestCard(w: World, id: string, count: number, held?: number, seen: string[] = []) {
  return until(async () => {
    const result = await w.read(id), async = codexRead(result)?.async;
    const card = asyncTargets(w).at(-1);
    return card?.length === count && !seen.includes(card[0].call) && (held === undefined || async?.held === held) ? { card, result } : undefined;
  }, `a card of ${count} questions${held === undefined ? '' : `, ${held} held`}`, w.timeout);
}
/** One click on a card's question, on the pane read last. */
export async function answer(w: World, id: string, target: AsyncQuestionTarget, action: AsyncQuestionAction) {
  const result = await w.read(id);
  return w.backend.answerAsyncQuestion(w.workspace, id, result.session.paneId!, result.panePid!, target, action);
}
/** The answers the records hold (the cards' answered state), by question key. */
export const recordedAnswers = (w: World) => Object.fromEntries(asyncRecords(w.display.getMessages()).answers);
/** The model's requests for plan `plan`, each with the answers its reply envelopes carried (`fresh`: after its own prompt only). */
export const modelGot = (w: World, plan: string, fresh = false) => w.world.fake.requests.filter(request => request.kind === 'main' && request.plan === plan)
  .map(request => asyncReplies(request.body, fresh));
/** The rollout's reply prompts, as Codex wrote them. */
export function rolloutReplies(w: World): string[] {
  const file = w.world.sandbox.rollouts().at(-1)!;
  return readFileSync(file, 'utf8').split('\n').filter(Boolean).flatMap(line => {
    const record = JSON.parse(line) as { type?: string; payload?: { type?: string; item?: { type?: string; content?: { text?: string }[] } } };
    const item = record.type === 'event_msg' && record.payload?.type === 'item_completed' ? record.payload.item : undefined;
    const text = item?.type === 'UserMessage' ? item.content?.map(part => part.text ?? '').join('') : undefined;
    return text?.includes('<send_user_message_question_reply>') ? [text] : [];
  });
}
/** Where the rollout's last final answer (an AgentMessage's item_completed, phase final_answer) ends: a reply done. */
export function finalAnswerEnd(w: World): number | undefined {
  let at = 0, end: number | undefined;
  for (const line of readFileSync(w.world.sandbox.rollouts().at(-1)!, 'utf8').split('\n')) {
    const next = at + Buffer.byteLength(line) + 1;
    if (line.includes('"type":"item_completed"') && line.includes('"type":"AgentMessage"') && line.includes('"phase":"final_answer"')) end = next;
    at = next;
  }
  return end;
}
/** The envelope of one answer, as Codex's view writes it. */
export const envelope = (target: AsyncQuestionTarget, text: string) => asyncReplyEnvelope([{ ...target, question: target.title, answer: text }]);
export const assertBoxBack = async (w: World, id: string) => {
  const screen = codexRead(await w.read(id))?.screen;
  assert.ok(screen?.composer && !screen.asyncView, 'the box is back');
};
export const reply = (w: World, id: string, text: string) => until(async () => { await w.read(id); return w.display.getMessages().some(message => message.role === 'assistant' && message.text.includes(text)) || undefined; }, text, w.timeout);

/** Four questions while the turn waits, answered from the cards (keys in Codex's view): written into the field of one
 * without suggested answers, a suggested one, written in Codex's Other row, skipped; then what the model got. */
export async function answerWhileRunning(w: World, id: string) {
  await w.backend.sendMessage(w.workspace, id, 'ask while working cx:aqrun');
  const { card } = await newestCard(w, id, 4, 4);
  const [color, notes, size, shape] = card;
  assert.deepEqual(size.options, ['small', 'Other'], "an answer called Other (Codex's own row says \"Other (write an answer)\")");
  // The second one first: Codex's view opens on the first, Lectern moves to it; its field takes the text.
  assert.deepEqual(await answer(w, id, notes, { kind: 'other', text: 'A note from Lectern' }), { state: 'answered', answer: 'A note from Lectern' });
  await assertBoxBack(w, id);
  assert.equal(codexRead(await w.read(id))?.async?.held, 3);
  assert.deepEqual(await answer(w, id, color, { kind: 'option', label: 'blue' }), { state: 'answered', answer: 'blue' });
  assert.deepEqual(await answer(w, id, shape, { kind: 'other', text: 'Hexagonal, with round corners' }), { state: 'answered', answer: 'Hexagonal, with round corners' });
  assert.deepEqual(await answer(w, id, size, { kind: 'skip' }), { state: 'skipped' });
  await assertBoxBack(w, id);
  // Codex holds none; the two answers wait for a tool call as steers.
  const live = codexRead(await w.read(id))!.async!;
  assert.equal(live.held, 0);
  assert.deepEqual(live.waiting, [{ question: 'Any notes?', answer: 'A note from Lectern' }, { question: 'Pick a color?', answer: 'blue' },
    { question: 'Pick a shape?', answer: 'Hexagonal, with round corners' }]);
  assert.deepEqual(live.settled[asyncQuestionKey(size)], { state: 'skipped' });
  w.world.fake.release('aqrun');
  await reply(w, id, 'Replies:');
  assert.deepEqual(modelGot(w, 'aqrun').at(-1), [[1, 'A note from Lectern'], [0, 'blue'], [3, 'Hexagonal, with round corners']], 'the model got three, the skipped one not');
  assert.deepEqual(rolloutReplies(w).slice(-3), [envelope(notes, 'A note from Lectern'), envelope(color, 'blue'), envelope(shape, 'Hexagonal, with round corners')], "Codex's own envelopes");
  const recorded = recordedAnswers(w);
  assert.deepEqual(card.map(asked => recorded[asyncQuestionKey(asked)]), ['blue', 'A note from Lectern', undefined, 'Hexagonal, with round corners']);
  await w.idle(id);
}

/** Two questions the turn left unanswered (Codex dropped them as it ended): each answer a message, a turn of its own. */
export async function answerAfterTurn(w: World, id: string) {
  await w.backend.sendMessage(w.workspace, id, 'ask and end cx:aqend');
  await reply(w, id, 'Asked and done.');
  const { card } = await newestCard(w, id, 2, 0);
  await w.idle(id);
  const [color, notes] = card;
  assert.deepEqual(await answer(w, id, color, { kind: 'option', label: 'red' }), { state: 'answered', answer: 'red' });
  await reply(w, id, '[0,"red"]]');
  await w.idle(id);
  // A delayed click from another window must not start a second turn.
  const seen = rolloutReplies(w).length;
  await assert.rejects(answer(w, id, color, { kind: 'option', label: 'blue' }));
  assert.equal(rolloutReplies(w).length, seen);
  assert.deepEqual(await answer(w, id, notes, { kind: 'other', text: 'Written after the turn\non two lines' }), { state: 'answered', answer: 'Written after the turn\non two lines' });
  await reply(w, id, '[0,"red"],[1,"Written after the turn\\non two lines"]]');
  assert.deepEqual(rolloutReplies(w).slice(-2), [envelope(color, 'red'), envelope(notes, 'Written after the turn\non two lines')]);
  const recorded = recordedAnswers(w);
  assert.deepEqual([recorded[asyncQuestionKey(color)], recorded[asyncQuestionKey(notes)]], ['red', 'Written after the turn\non two lines']);
  // The replies are prompts (they show as Codex shows them), and answers to these questions.
  const prompts = w.display.getMessages().filter(message => message.role === 'user' && message.asyncReplies);
  assert.deepEqual(prompts.slice(-2).map(message => message.text), ['> Pick a color?\n\nred', '> Any notes?\n\nWritten after the turn\non two lines']);
  await w.idle(id);
}


/** Two questions left collapsed while the turn waits at the gate: answered in their countdown (Codex redraws "· Ns" every
 * second from 10 s after asking) or after it ran out (30 s: no countdown, the questions still there); keys in Codex's view. */
export async function answerAfterWaiting(w: World, id: string, plan: string, wait: 'countdown' | 'expired' | 'split') {
  await w.backend.sendMessage(w.workspace, id, `ask and wait cx:${plan}`);
  const { card } = await newestCard(w, id, 2, 2, asyncTargets(w).map(asked => asked[0].call));
  const asked = Date.now(), [color, notes] = card;
  const summary = async () => codexRead(await w.read(id))!.screen.asyncSummary;
  if (wait !== 'expired') {
    const counting = await until(async () => { const shown = await summary(); return shown?.countdown !== undefined ? shown : undefined; }, 'the countdown', 30_000 + w.timeout);
    assert.ok(counting.countdown! <= 20 && counting.count === 2, JSON.stringify(counting));
  }
  const expire = async (remaining: number) => {
    // Checking tmux before the real countdown ends cannot satisfy this assertion.
    await pause(Math.max(0, asked + 31_000 - Date.now()));
    await until(async () => {
      const shown = await summary();
      return shown?.count === remaining && shown.countdown === undefined ? shown : undefined;
    }, 'the countdown run out with ' + remaining + ' still held', 10_000 + w.timeout);
  };
  if (wait === 'expired') await expire(2);
  assert.deepEqual(await answer(w, id, color, { kind: 'option', label: 'red' }), { state: 'answered', answer: 'red' });
  if (wait === 'split') {
    await assertBoxBack(w, id);
    assert.equal(codexRead(await w.read(id))!.async!.held, 1);
    await expire(1);
  }
  const text = `Written ${Math.round((Date.now() - asked) / 1000)} s after`;
  assert.deepEqual(await answer(w, id, notes, { kind: 'other', text }), { state: 'answered', answer: text });
  await assertBoxBack(w, id);
  w.world.fake.release(plan);
  await reply(w, id, `Replies: [[0,"red"],[1,"${text}"]]`);
  assert.deepEqual(rolloutReplies(w).slice(-2), [envelope(color, 'red'), envelope(notes, text)]);
  assert.deepEqual(card.map(question => recordedAnswers(w)[asyncQuestionKey(question)]), ['red', text]);
  await w.idle(id);
}

/** Two questions the turn never waits for: it runs two commands that print, then ends. The sidebar's data meanwhile
 * (CodexBackend.discover against where it stood before): at work and no reply done while it runs (the questions are none),
 * idle with its reply done once it ends; the card open through it, then answered after it (a message) and skipped. */
export async function unansweredThroughTurn(w: World, id: string, plan: string) {
  const before = await w.read(id), baselines = { [id]: before.transcriptPosition! };
  await w.backend.sendMessage(w.workspace, id, `ask and keep working cx:${plan}`);
  const states: string[] = [], through: (number | undefined)[] = [];
  let held = 0;
  for (const end = Date.now() + 60_000 + w.timeout; ; await new Promise(resolve => setTimeout(resolve, 100))) {
    const session = (await w.backend.discover(w.workspace, baselines)).sessions.find(item => item.id === id);
    const done = session?.replyProgress?.completedThrough;
    const state = `${session?.status}${done !== undefined ? ' unread' : ''}`;
    if (states.at(-1) !== state) { states.push(state); through.push(done); }
    if (state === 'idle unread') break;
    if (state === 'working') held = Math.max(held, codexRead(await w.read(id))?.async?.held ?? 0);
    if (Date.now() > end) throw new Error(`the turn's end in the sidebar: ${states.join(' → ')}`);
  }
  // The turn's final answer (and, on a slow machine, its task_complete too) is written to the rollout before Codex clears
  // its spinner (CI, 2026-12-15 / macOS): "working unread" then, just before the end, at finalAt or the end-of-turn
  // offset. Never earlier: the questions are no reply.
  const early = states.indexOf('working unread'), finalAt = finalAnswerEnd(w), endAt = through[states.length - 1];
  assert.ok(states.includes('working') && states.indexOf('idle unread') === states.length - 1
    && (early < 0 || early === states.length - 2 && (through[early] === finalAt || through[early] === endAt)), JSON.stringify({ states, through, finalAt }));
  assert.equal(held, 2, 'Codex held both while it worked');
  await reply(w, id, 'Worked on without answers.');
  await w.idle(id);
  const card = asyncTargets(w).at(-1)!, [color, notes] = card;
  assert.equal(card[0].call, `cx_${plan}_0_0`);
  // Open after the turn: answered as a message (a turn of its own), the other skipped (nothing sent).
  const shown = async () => { const live = codexRead(await w.read(id))?.async;
    const scope = { ...asyncRecords(w.display.getMessages()), live, usable: true, running: false, busy: false, answer: async () => {} };
    return card.map(question => asyncQuestionState(scope, question.call, { question: question.title, index: question.index }).state); };
  assert.deepEqual(await shown(), ['open', 'open']);
  assert.deepEqual(await answer(w, id, color, { kind: 'option', label: 'blue' }), { state: 'answered', answer: 'blue' });
  await reply(w, id, 'Replies: [[0,"blue"]]');
  assert.deepEqual(modelGot(w, plan, true).at(-1), [[0, 'blue']], 'the model got the answer');
  assert.equal(rolloutReplies(w).at(-1), envelope(color, 'blue'));
  assert.deepEqual(await answer(w, id, notes, { kind: 'skip' }), { state: 'skipped' });
  assert.deepEqual(await shown(), ['answered', 'skipped'], 'answered from the records; skipped as Lectern remembers it');
  await w.idle(id);
}
