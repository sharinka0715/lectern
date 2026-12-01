import assert from 'node:assert/strict';
import test from 'node:test';
import { defaultPetPreferences, type PetEvent, type PetSessionItem } from '../src/shared/pet';
import { advanceBubbles, bubbleText, createBubbles, dismissBubble, hoverBubble, receiveBubbles } from '../src/renderer/pet/bubbles';

const event = (id: number, kind: PetEvent['kind'], sessionId = String(id)): PetEvent => ({
  id, kind, sessionId, workspaceId: 'ws', title: 'Test chat', machine: 'Machine', folder: 'Folder', at: 0,
});
const item = (event: PetEvent): PetSessionItem => ({ ...event, since: 0, kind: event.kind === 'done' ? 'unread' : event.kind });
const policy = { prefs: defaultPetPreferences, dnd: false, mainFocused: false };

test('policy disables new bubbles and consumes their ids', () => {
  const waiting = event(1, 'waiting'), error = event(2, 'error'), done = event(3, 'done');
  const events = [waiting, error, done], items = events.map(item);
  for (const disabled of [
    { ...policy, dnd: true }, { ...policy, mainFocused: true },
    { ...policy, prefs: { ...policy.prefs, notifyWaiting: false, notifyError: false, notifyDone: false } },
  ]) {
    const received = receiveBubbles(createBubbles(), events, items, disabled, 0);
    assert.equal(received.state.current, undefined);
    assert.deepEqual(received.fresh, events);
    const repeated = receiveBubbles(received.state, events, items, policy, 1);
    assert.equal(repeated.state.current, undefined);
    assert.deepEqual(repeated.fresh, []);
  }
  const foreground = receiveBubbles(createBubbles(), [waiting], items,
    { ...policy, mainFocused: true, prefs: { ...policy.prefs, quietWhenFocused: false } }, 0);
  assert.equal(foreground.state.current?.event, waiting);
});

test('higher or equal priorities replace, lower priorities queue and update matching sessions', () => {
  const waiting = event(1, 'waiting'), first = event(2, 'done'), second = event(3, 'error'), third = event(4, 'done');
  const dropped = event(5, 'done'), replacement = event(6, 'error', first.sessionId), equal = event(7, 'waiting');
  const items = [waiting, first, second, third, dropped, equal].map(item);
  let state = receiveBubbles(createBubbles(), [waiting, first, second, third, dropped], items, policy, 0).state;
  assert.equal(state.current?.event, waiting);
  assert.deepEqual(state.queue, [first, second, third]);
  state = receiveBubbles(state, [replacement, equal], items.map(row => row.sessionId === first.sessionId ? item(replacement) : row), policy, 1).state;
  assert.equal(state.current?.event, equal);
  assert.deepEqual(state.queue, [replacement, second, third]);
  const after = dismissBubble(state, 2);
  assert.equal(after.current?.event, replacement);
  assert.deepEqual(after.queue, [second, third]);
  assert.equal(receiveBubbles(after, [event(8, 'waiting', waiting.sessionId)], items, policy, 3).state.current?.event.kind, 'waiting');
});

test('a lower event replaces the same queued session in place', () => {
  const waiting = event(1, 'waiting'), first = event(2, 'done'), second = event(3, 'done');
  const items = [waiting, first, second].map(item);
  const state = receiveBubbles(createBubbles(), [waiting, first, second], items, policy, 0).state;
  const updated = { ...first, id: 4, title: 'Updated title' };
  assert.deepEqual(receiveBubbles(state, [updated], items, policy, 1).state.queue, [updated, second]);
});

test('eight seconds exclude hover time, and each queued bubble receives eight seconds', () => {
  const waiting = event(1, 'waiting'), done = event(2, 'done');
  let state = receiveBubbles(createBubbles(), [waiting, done], [waiting, done].map(item), policy, 0).state;
  state = hoverBubble(state, true, 2000);
  assert.equal(state.current?.remaining, 6000);
  state = hoverBubble(advanceBubbles(state, 11000), false, 12000);
  assert.equal(advanceBubbles(state, 17999).current?.event, waiting);
  state = advanceBubbles(state, 18000);
  assert.equal(state.current?.event, done);
  assert.equal(state.current?.remaining, 8000);
  assert.equal(advanceBubbles(state, 26000).current, undefined);
});

test('handled items are removed and private text omits both title and location', () => {
  const waiting = event(1, 'waiting'), done = event(2, 'done'), error = event(3, 'error');
  const state = receiveBubbles(createBubbles(), [waiting, done, error], [waiting, done, error].map(item), policy, 0).state;
  const next = receiveBubbles(state, [], [item(error)], policy, 1).state;
  assert.equal(next.current?.event, error);
  assert.deepEqual(next.queue, []);
  assert.deepEqual(bubbleText(waiting, true), { title: 'Test chat 等你确认', location: 'Machine · Folder' });
  assert.deepEqual(bubbleText(waiting, false), { title: '有对话等你确认', location: undefined });
  assert.equal(bubbleText(done, false).title, '有对话回复完成');
  assert.equal(bubbleText(error, false).title, '有对话出错了');
});
