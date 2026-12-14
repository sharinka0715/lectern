import assert from 'node:assert/strict';
import test from 'node:test';
import { codexQuestionsRevision, loadDesktopState } from '../src/renderer/desktop-state';

// Settings › Session › "Codex: allow non-blocking questions" (codexAsyncQuestions): on by default since 2026-12-14.
// 0.5.0-beta.1 and beta.2 saved every preference with the old default (off), which nobody chose: preferences saved
// before the new default (no codexQuestionsRev) take it; after it, only an explicit false turns it off.
const read = (json: string | null) => loadDesktopState({ getItem: () => json });

test('codex non-blocking questions: on by default, for preferences saved under the old default too; off only when chosen', () => {
  assert.equal(read(null).codexAsyncQuestions, true);
  assert.equal(read('{}').codexAsyncQuestions, true);
  assert.equal(read('not json').codexAsyncQuestions, true);
  assert.equal(read('{"codexAsyncQuestions":false}').codexAsyncQuestions, true, 'saved by beta.2 with its default');
  assert.equal(read('{"codexAsyncQuestions":true}').codexAsyncQuestions, true);
  assert.equal(read(`{"codexAsyncQuestions":false,"codexQuestionsRev":${codexQuestionsRevision}}`).codexAsyncQuestions, false, 'turned off');
  for (const value of ['0', '"false"', 'null'])
    assert.equal(read(`{"codexAsyncQuestions":${value},"codexQuestionsRev":${codexQuestionsRevision}}`).codexAsyncQuestions, true, value);
  assert.equal(read('{}').codexQuestionsRev, codexQuestionsRevision, 'saved from now on under the new default');
});
