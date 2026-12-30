// One live card spans the real timer. Answer the first question during the
// countdown and its sibling after expiry. The latency suite separately covers
// two quick answers and two late answers over a slow link.
import test from 'node:test';
import assert from 'node:assert/strict';
import { MessageDisplay } from '../src/core/message-display';
import { skipWithoutCodex } from './helpers/codex-sandbox';
import { dialogWorld } from './helpers/codex-dialogs';
import { answerAfterWaiting, unansweredThroughTurn } from './helpers/codex-async';

test('codex async questions over time: a partial answer across expiry and a turn that never waits for answers', { skip: skipWithoutCodex, timeout: 600_000 }, async () => {
  const w = await dialogWorld('cxasynctime');
  try {
    const { id } = await w.backend.createSession(w.workspace);
    w.display = new MessageDisplay(id);
    await w.idle(id);
    await answerAfterWaiting(w, id, 'aqcount', 'split');
    await unansweredThroughTurn(w, id, 'aqwork');
  } finally {
    assert.deepEqual(await w.close(), []);
  }
});
