// Codex CLI's non-blocking questions in the records and on their cards: the reply envelope exactly as Codex 0.177.4 wrote
// it (sandbox rollout), read back to the question it answers; what each question of a card shows (answered from the
// records, waiting, skipped, handled in the terminal, superseded by another prompt, open).
import test from 'node:test';
import assert from 'node:assert/strict';
import { asyncQuestionKey, asyncReplyEnvelope, asyncReplyText, isAsyncAnswerText, parseAsyncReplies } from '../src/shared/codex-async';
import { asyncQuestionState, asyncRecords, type CodexAsyncScope } from '../src/renderer/codex-async-scope';
import type { ChatMessage } from '../src/shared/types';

const WRITTEN = '<send_user_message_question_reply>\n[{"answer":"large","question":"Pick a size?","questionItemId":"[\\"request_user_input_async\\",\\"cx_aq3_0_0\\",2]"}]\n</send_user_message_question_reply>';

test('codex async records: the envelope as Codex writes it, read back; a long question cut as Codex cuts it', () => {
  assert.equal(asyncReplyEnvelope([{ call: 'cx_aq3_0_0', index: 2, question: 'Pick a size?', answer: 'large' }]), WRITTEN);
  assert.deepEqual(parseAsyncReplies(WRITTEN), [{ call: 'cx_aq3_0_0', index: 2, question: 'Pick a size?', answer: 'large' }]);
  assert.equal(asyncReplyText(WRITTEN), '> Pick a size?\n\nlarge');
  assert.deepEqual(parseAsyncReplies(`# Context from my IDE setup:\nx\n## My request for Codex:\n${WRITTEN}`)?.[0].index, 2);
  assert.equal(parseAsyncReplies(WRITTEN.slice(0, -10)), undefined, 'cut short');
  assert.equal(parseAsyncReplies('> Pick a size?\n\nlarge'), undefined);
  const long = `${'é'.repeat(300)}\nend`;
  const [cut] = JSON.parse(asyncReplyEnvelope([{ call: 'c', index: 0, question: long, answer: 'a\nb' }]).split('\n')[1]);
  assert.equal(cut.question, 'é'.repeat(256), '512 bytes at a character');
  assert.equal(cut.answer, 'a\nb');
  assert.ok(isAsyncAnswerText('two\nlines') && !isAsyncAnswerText('  ') && !isAsyncAnswerText('tab\there') && !isAsyncAnswerText('x'.repeat(4097)));
});

const card = (id: string): ChatMessage => ({ id: `m-${id}`, role: 'assistant', text: '', source: 'jsonl', status: 'complete',
  tools: [{ id, name: 'AskUserQuestion', input: JSON.stringify({ async: true, questions: [{ question: 'Pick?', index: 0, options: [{ label: 'a' }] }, { question: 'Notes?', index: 1, options: [] }] }) }] });
const prompt = (text: string, replies?: ChatMessage['asyncReplies']): ChatMessage => ({ id: `u-${text}`, role: 'user', text, source: 'jsonl', status: 'complete', tools: [], ...(replies && { asyncReplies: replies }) });

test('codex async records: each question of a card, from the records, Lectern and the screen', () => {
  const messages = [card('one'), prompt('> Pick?\n\na', [{ call: 'one', index: 0, answer: 'a' }]), card('two'), prompt('another request'), card('three')];
  const records = asyncRecords(messages);
  assert.deepEqual([...records.answers], [[asyncQuestionKey({ call: 'one', index: 0 }), 'a']]);
  assert.deepEqual([...records.superseded], ['one', 'two'], 'a prompt that answers nothing drops the cards before it');
  const scope: CodexAsyncScope = { ...records, usable: true, running: true, busy: false, answer: async () => {},
    live: { held: 1, waiting: [{ question: 'Notes?', answer: 'typed there' }], settled: { [asyncQuestionKey({ call: 'three', index: 0 })]: { state: 'skipped' } } } };
  const shown = (call: string, index: number, question: string) => asyncQuestionState(scope, call, { question, index });
  assert.deepEqual(shown('one', 0, 'Pick?'), { state: 'answered', answer: 'a' });
  assert.deepEqual(shown('one', 1, 'Notes?'), { state: 'unanswered' }, 'superseded: no answer waiting is its');
  assert.deepEqual(shown('three', 0, 'Pick?'), { state: 'skipped' });
  assert.deepEqual(shown('three', 1, 'Notes?'), { state: 'answered', answer: 'typed there', waiting: true });
  scope.live!.settled[asyncQuestionKey({ call: 'three', index: 1 })] = { state: 'gone' };
  scope.live!.waiting = [];
  assert.deepEqual(shown('three', 1, 'Notes?'), { state: 'handled' });
  assert.deepEqual(asyncQuestionState({ ...scope, live: undefined }, 'three', { question: 'Notes?', index: 1 }), { state: 'open' });
  assert.deepEqual(asyncQuestionState({ ...scope, usable: false, live: undefined }, 'three', { question: 'Notes?', index: 1 }), { state: 'unanswered' });
});
