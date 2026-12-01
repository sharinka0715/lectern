import assert from 'node:assert/strict';
import test from 'node:test';
import { advanceAnimation, animationAction, animationDrag, animationMood, animationReduced, createAnimation } from '../src/renderer/pet/animation';

const rows = [
  [createAnimation(), [280, 110, 110, 140, 140, 320]],
  [animationDrag(createAnimation(), 'start'), [120, 120, 120, 120, 120, 120, 120, 220]],
  [animationDrag(animationDrag(createAnimation(), 'start'), -1), [120, 120, 120, 120, 120, 120, 120, 220]],
  [animationAction(createAnimation(), 'wave'), [140, 140, 140, 280]],
  [animationAction(createAnimation(), 'done'), [140, 140, 140, 140, 280]],
  [animationMood(createAnimation(), 'failed'), [140, 140, 140, 140, 140, 140, 140, 240]],
  [animationMood(createAnimation(), 'waiting'), [150, 150, 150, 150, 150, 260]],
  [animationMood(createAnimation(), 'working'), [120, 120, 120, 120, 120, 220]],
  [animationMood(createAnimation(), 'review'), [150, 150, 150, 150, 150, 280]],
] as const;

test('all nine rows use the Codex frame sequence and durations', () => {
  for (const [row, [initial, durations]] of rows.entries()) {
    assert.equal(initial.row, row);
    let state = initial;
    for (const [frame, duration] of durations.entries()) {
      state = advanceAnimation(state, duration - 1);
      assert.deepEqual([state.row, state.frame], [row, frame]);
      state = advanceAnimation(state, 1);
    }
    assert.deepEqual([state.row, state.frame], [row === 3 || row === 4 ? 0 : row, 0]);
  }
});

test('mood changes reset frames and once-only actions return to the loop', () => {
  let state = animationMood(advanceAnimation(createAnimation(), 400), 'review');
  assert.deepEqual([state.row, state.frame, state.elapsed], [8, 0, 0]);
  state = animationAction(state, 'wave');
  assert.equal(advanceAnimation(state, 700).row, 8);
  state = animationAction(animationMood(state, 'working'), 'done');
  assert.equal(state.row, 4);
  assert.deepEqual([advanceAnimation(state, 840).row, advanceAnimation(state, 840).frame], [7, 0]);
});

test('at most two actions wait in FIFO order', () => {
  let state = animationAction(createAnimation(), 'wave');
  for (const action of ['done', 'wave', 'done'] as const) state = animationAction(state, action);
  assert.deepEqual(state.queue, ['done', 'wave']);
  state = advanceAnimation(state, 700);
  assert.equal(state.row, 4);
  state = advanceAnimation(state, 840);
  assert.equal(state.row, 3);
  assert.equal(advanceAnimation(state, 700).row, 0);
});

test('drag overrides actions and only significant horizontal movement changes direction', () => {
  let state = animationDrag(animationAction(createAnimation(), 'done'), 'start');
  assert.equal(state.row, 1);
  state = animationDrag(state, -0.9);
  assert.equal(state.row, 1);
  state = animationDrag(animationMood(state, 'waiting'), -1);
  assert.equal(state.row, 2);
  assert.equal(animationAction(state, 'wave'), state);
  state = animationDrag(state, 19);
  assert.equal(state.row, 1);
  assert.equal(animationDrag(state, 'end').row, 6);
});

test('reduced motion shows only the current base or drag first frame', () => {
  let state = animationMood(createAnimation(true), 'working');
  assert.equal(animationAction(state, 'done'), state);
  assert.equal(advanceAnimation(state, 1000), state);
  state = animationDrag(animationReduced(advanceAnimation(animationReduced(state, false), 150), true), 'start');
  assert.deepEqual([state.row, state.frame], [1, 0]);
  assert.deepEqual([advanceAnimation(state, 1000).row, advanceAnimation(state, 1000).frame], [1, 0]);
  assert.equal(animationDrag(state, 'end').row, 7);
});
