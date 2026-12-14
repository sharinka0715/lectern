// Codex CLI's non-blocking questions answered from Lectern's cards with every target command 250 ms late (as over SSH):
// each key waits for its effect on the screen before the next, so the answers while the turn runs (a written one, a
// suggested one, a skip, Codex's view moved through and closed each time) and after it come out as without the delay.
// Skipped where codex is not installed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { MessageDisplay } from '../src/core/message-display';
import { skipWithoutCodex } from './helpers/codex-sandbox';
import { dialogWorld } from './helpers/codex-dialogs';
import { answerAfterTurn, answerAfterWaiting, answerWhileRunning, unansweredThroughTurn } from './helpers/codex-async';

test('codex async questions over a slow link: answered while the turn runs and after it', { skip: skipWithoutCodex, timeout: 900_000 }, async () => {
  const w = await dialogWorld('cxasynclat', 250);
  try {
    const { id } = await w.backend.createSession(w.workspace);
    w.display = new MessageDisplay(id);
    await w.idle(id);
    const keysBefore = w.runs.filter(tag => tag === 'codex.keys').length;
    await answerWhileRunning(w, id);
    // Each key one target command (open, moves, Enter or skip, close): no key sent twice for want of a screen.
    const keys = w.runs.filter(tag => tag === 'codex.keys').length - keysBefore;
    assert.ok(keys >= 14 && keys <= 24, `${keys} key commands`);
    await answerAfterTurn(w, id);
  } finally {
    assert.deepEqual(await w.close(), []);
  }
});

test('codex async questions over a slow link and over time: in the countdown, after it, through a turn', { skip: skipWithoutCodex, timeout: 900_000 }, async () => {
  const w = await dialogWorld('cxasynclat2', 250);
  try {
    const { id } = await w.backend.createSession(w.workspace);
    w.display = new MessageDisplay(id);
    await w.idle(id);
    await answerAfterWaiting(w, id, 'aqcountlat', 'countdown');
    await answerAfterWaiting(w, id, 'aqexpirelat', 'expired');
    await unansweredThroughTurn(w, id, 'aqwork2');
  } finally {
    assert.deepEqual(await w.close(), []);
  }
});
