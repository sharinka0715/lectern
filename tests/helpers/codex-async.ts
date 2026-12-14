// Non-blocking questions of a real Codex CLI answered through CodexBackend (codex-async-answer-backend and its
// latency version): the cards' questions as the transcript gives them, Lectern's answers while the turn runs (keys in
// Codex's async question view) and after it (a message), and what the model got.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { codexRead } from '../../src/codex/adapter';
import { asyncAsked, asyncRecords } from '../../src/renderer/codex-async-scope';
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
/** The model's requests for plan `plan`, each with the answers its reply envelopes carried. */
export const modelGot = (w: World, plan: string) => w.world.fake.requests.filter(request => request.kind === 'main' && request.plan === plan).map(request => asyncReplies(request.body));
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

