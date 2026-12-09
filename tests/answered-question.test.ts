import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { questionAnswers as fromRecord } from '../src/core/transcript-store';
import { questionAnswers } from '../src/renderer/answered-question';
import type { ToolBlock } from '../src/shared/types';

// Claude Code 2.1.326's tool results for its question dialogs: the text and the record (`toolUseResult`).
const scenarios = JSON.parse(readFileSync(new URL('./fixtures/native-contracts/question-2.1.326.json', import.meta.url), 'utf8')).scenarios as
  Record<string, { outcome: { content?: string; nativeResult?: { questions: unknown[]; answers: object; annotations: object } }[] }>;
const outcome = (name: string) => scenarios[name].outcome[0];
const tool = (name: string, extra: Partial<ToolBlock> = {}): ToolBlock => {
  const { content, nativeResult } = outcome(name);
  return { id: name, name: 'AskUserQuestion', input: JSON.stringify({ questions: nativeResult!.questions }), result: content, ...extra };
};

test("the record's answers, in the questions' order, with the notes typed on one; a question not answered has none", () => {
  assert.deepEqual(fromRecord(outcome('mixed').nativeResult as Record<string, unknown>), [
    { question: 'Which drink should we serve?', header: 'Drink', answer: 'Tea' }, { question: 'Which snacks should we pack?', header: 'Snacks', answer: 'Fruit' }]);
  assert.deepEqual(fromRecord(outcome('preview').nativeResult as Record<string, unknown>), [
    { question: '接待区的设计方案，你更喜欢哪一种？', header: '会场 布置', answer: '点心 区', notes: '少糖 不加冰' }]);
  assert.deepEqual(fromRecord(outcome('skipAll').nativeResult as Record<string, unknown>)?.map(row => row.answer), [undefined, undefined]);
  assert.equal(fromRecord({ stdout: 'x' }), undefined, 'not a question');
});

test('without the record, the answers are read from the result text', () => {
  for (const name of ['single', 'other', 'multi', 'mixed', 'incompleteSubmit', 'preview', 'notesWithoutPreview', 'multiOtherOnly', 'skipAll']) {
    const expected = fromRecord(outcome(name).nativeResult as Record<string, unknown>);
    assert.deepEqual(questionAnswers(tool(name)), expected, name);
    assert.deepEqual(questionAnswers(tool(name, { answers: expected })), expected, `${name}: the record when there is one`);
  }
  // Cancelled: the questions alone.
  assert.deepEqual(questionAnswers(tool('single', { isError: true, result: "The user doesn't want to proceed with this tool use." })),
    [{ question: 'Which drink should we serve?', header: 'Drink' }]);
});
