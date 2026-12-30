import assert from 'node:assert/strict';
import test from 'node:test';
import { emptyPetSummary, type PetMood, type PetSummary } from '../src/shared/pet';
import { advanceAnimation, animationDrag, animationMood, animationPointerEnter, animationPointerLeave, animationReduced, animationWave, createAnimation, nextFrameMs, type PetAnimation } from '../src/renderer/pet/animation';

const withMood = (state: PetAnimation, mood: PetMood) => animationMood(state, { mood });

const rows = [
  [createAnimation(), [280, 110, 110, 140, 140, 320]],
  [animationDrag(createAnimation(), 'start'), [120, 120, 120, 120, 120, 120, 120, 220]],
  [animationDrag(animationDrag(createAnimation(), 'start'), -1), [120, 120, 120, 120, 120, 120, 120, 220]],
  [animationWave(createAnimation()), [140, 140, 140, 280]],
  [animationPointerEnter(createAnimation()), [140, 140, 140, 140, 280]],
  [withMood(createAnimation(), 'failed'), [140, 140, 140, 140, 140, 140, 140, 240]],
  [withMood(createAnimation(), 'waiting'), [150, 150, 150, 150, 150, 260]],
  [withMood(createAnimation(), 'working'), [120, 120, 120, 120, 120, 220]],
  [withMood(createAnimation(), 'review'), [150, 150, 150, 150, 150, 280]],
] as const;

test('all nine rows use the Codex frame sequence and durations', () => {
  for (const [row, [initial, durations]] of rows.entries()) {
    assert.equal(initial.row, row);
    let state = initial;
    for (const [frame, duration] of durations.entries()) {
      assert.equal(nextFrameMs(state), duration);
      state = advanceAnimation(state, duration - 1);
      assert.equal(nextFrameMs(state), 1);
      assert.deepEqual([state.row, state.frame], [row, frame]);
      state = advanceAnimation(state, 1);
    }
    // A wave returns to the mood; a jump repeats while the pointer stays over the pet.
    assert.deepEqual([state.row, state.frame], [row === 3 ? 0 : row, 0]);
  }
});

test('click starts waving and returns to the latest mood after the wave', () => {
  let state = withMood(advanceAnimation(createAnimation(), 400), 'review');
  assert.deepEqual([state.row, state.frame, state.elapsed], [8, 0, 0]);
  state = animationWave(state);
  assert.equal(state.row, 3);
  state = withMood(state, 'working');
  assert.equal(state.row, 3);
  assert.deepEqual([advanceAnimation(state, 700).row, advanceAnimation(state, 700).frame], [7, 0]);
});

test('the pet keeps jumping while the pointer is over it, and finishes the jump when it leaves', () => {
  let state = animationPointerEnter(withMood(createAnimation(), 'working'));
  assert.equal(state.row, 4);
  assert.equal(animationPointerEnter(state), state);
  state = advanceAnimation(state, 840);
  assert.deepEqual([state.row, state.frame], [4, 0]);
  state = advanceAnimation(state, 3_600_000 + 100);
  assert.equal(state.row, 4);
  state = animationPointerLeave(state);
  assert.equal(state.row, 4);
  // An hour and 100 ms of jumping ends 700 ms into a 840 ms jump: 140 ms remain.
  assert.equal(advanceAnimation(state, 139).row, 4);
  assert.deepEqual([advanceAnimation(state, 140).row, advanceAnimation(state, 140).frame], [7, 0]);
});

test('a done event only updates the summary mood and starts no action', () => {
  const summary: PetSummary = { ...emptyPetSummary, mood: 'review', events: [{
    id: 1, kind: 'done', at: 0, sessionId: 'chat', workspaceId: 'demo', title: 'Chat', machine: 'Machine', folder: 'Folder',
  }] };
  const state = animationMood(createAnimation(), summary);
  assert.equal(state.action, undefined);
  assert.equal(advanceAnimation(state, 840).row, 8);
  assert.equal(animationMood(state, summary), state);
});

test('a wave in progress finishes before jumping, and clicks while jumping wave in between', () => {
  let state = animationPointerEnter(animationWave(createAnimation()));
  assert.equal(state.row, 3);
  state = advanceAnimation(state, 700);
  assert.equal(state.row, 4);
  for (let i = 0; i < 3; i++) state = animationWave(state);
  assert.equal(state.queuedWaves, 2);
  state = advanceAnimation(state, 840);
  assert.equal(state.row, 3);
  state = advanceAnimation(state, 700);
  assert.equal(state.row, 3);
  assert.equal(advanceAnimation(state, 700).row, 4);
  assert.equal(advanceAnimation(animationPointerLeave(state), 700).row, 0);
});

test('drag overrides actions and only significant horizontal movement changes direction', () => {
  let state = animationDrag(animationWave(createAnimation()), 'start');
  assert.equal(state.row, 1);
  state = animationDrag(state, -0.9);
  assert.equal(state.row, 1);
  state = animationDrag(withMood(state, 'waiting'), -1);
  assert.equal(state.row, 2);
  assert.equal(animationWave(state), state);
  assert.equal(animationPointerEnter(state).row, 2);
  state = animationDrag(state, 19);
  assert.equal(state.row, 1);
  assert.equal(animationDrag(state, 'end').row, 6);
  assert.equal(animationPointerEnter(animationDrag(state, 'end')).row, 4);
  // Dropped with the pointer still over it: it jumps.
  assert.equal(animationDrag(animationPointerEnter(state), 'end').row, 4);
});

test('reduced motion shows only the current base or drag first frame', () => {
  let state = withMood(createAnimation(true), 'working');
  assert.deepEqual([animationPointerEnter(state).row, animationPointerEnter(state).frame], [7, 0]);
  assert.equal(advanceAnimation(animationPointerEnter(state), 1000).row, 7);
  assert.equal(animationWave(state), state);
  assert.equal(advanceAnimation(state, 1000), state);
  state = animationDrag(animationReduced(advanceAnimation(animationReduced(state, false), 150), true), 'start');
  assert.deepEqual([state.row, state.frame], [1, 0]);
  assert.deepEqual([advanceAnimation(state, 1000).row, advanceAnimation(state, 1000).frame], [1, 0]);
  assert.equal(animationDrag(state, 'end').row, 7);
});
