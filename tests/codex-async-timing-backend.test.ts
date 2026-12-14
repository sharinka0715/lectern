// A real Codex CLI's non-blocking questions over time (sandbox, loopback fake, private tmux), at their real lengths:
// answered while Codex counts down to their end (10–30 s after asking: "· Ns" redrawn every second), answered after the
// countdown ran out (they stay), and never answered while the turn runs two commands and ends: the sidebar's data at work
// and then idle with its reply done (the questions mark nothing), the card answered after the turn. Skipped where codex
// is not installed. tests/codex-async-answer-latency.test.ts runs the same over a slow link.
import test from 'node:test';
import assert from 'node:assert/strict';
import { MessageDisplay } from '../src/core/message-display';
import { skipWithoutCodex } from './helpers/codex-sandbox';
import { dialogWorld } from './helpers/codex-dialogs';
import { answerAfterWaiting, unansweredThroughTurn } from './helpers/codex-async';

test('codex async questions over time: in the countdown, after it, and through a turn that never waits for them', { skip: skipWithoutCodex, timeout: 600_000 }, async () => {
  const w = await dialogWorld('cxasynctime');
  try {
    const { id } = await w.backend.createSession(w.workspace);
    w.display = new MessageDisplay(id);
    await w.idle(id);
    await answerAfterWaiting(w, id, 'aqcount', 'countdown');
    await answerAfterWaiting(w, id, 'aqexpire', 'expired');
    await unansweredThroughTurn(w, id, 'aqwork');
  } finally {
    assert.deepEqual(await w.close(), []);
  }
});
