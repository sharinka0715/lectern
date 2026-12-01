import assert from 'node:assert/strict';
import test from 'node:test';
import { defaultPetPreferences, type PetEvent, type PetSessionItem } from '../src/shared/pet';
import { bubbleText, clearBubbles, createBubbles, receiveBubbles, visibleBubbles } from '../src/renderer/pet/bubbles';

const event = (id: number, kind: PetEvent['kind'], sessionId = String(id)): PetEvent => ({
  id, kind, sessionId, workspaceId: 'ws', title: 'Test chat', machine: 'Machine', folder: 'Folder', at: 0,
});
const item = (event: PetEvent): PetSessionItem => ({ ...event, since: 0, group: 'open', kind: event.kind === 'done' ? 'unread' : event.kind });
const policy = { prefs: defaultPetPreferences, dnd: false, mainFocused: false };
const raised = (events: PetEvent[]) => receiveBubbles(createBubbles(), events, events.map(item), policy);

test('new reminders arriving during DND, in quiet foreground or with their switch off are discarded', () => {
  const waiting = event(1, 'waiting'), error = event(2, 'error'), done = event(3, 'done');
  const events = [waiting, error, done], items = events.map(item);
  for (const [disabled, expected] of [
    [{ ...policy, dnd: true }, []],
    [{ ...policy, mainFocused: true }, []],
    [{ ...policy, prefs: { ...policy.prefs, notifyWaiting: false } }, [error, done]],
    [{ ...policy, prefs: { ...policy.prefs, notifyError: false } }, [waiting, done]],
    [{ ...policy, prefs: { ...policy.prefs, notifyDone: false } }, [waiting, error]],
  ] as const) {
    const received = receiveBubbles(createBubbles(), events, items, disabled);
    assert.deepEqual(received.pending, expected);
    assert.deepEqual(receiveBubbles(received, events, items, policy).pending, expected);
  }
  const foreground = receiveBubbles(createBubbles(), events, items,
    { ...policy, mainFocused: true, prefs: { ...policy.prefs, quietWhenFocused: false } });
  assert.deepEqual(foreground.pending, events);
});

test('time does not remove reminders, but changed or absent conversations do', t => {
  t.mock.timers.enable({ apis: ['Date'], now: 0 });
  const waiting = event(1, 'waiting'), done = event(2, 'done'), error = event(3, 'error');
  const state = raised([waiting, done, error]);
  t.mock.timers.tick(60_000);
  assert.deepEqual(visibleBubbles(state, policy, false), [waiting, error, done]);
  const stillWaiting = receiveBubbles(state, [], [item(waiting), { ...item(done), kind: 'working' }], policy);
  assert.deepEqual(stillWaiting.pending, [waiting]);
  assert.deepEqual(receiveBubbles(stillWaiting, [], [{ ...item(waiting), kind: 'idle' }], policy).pending, []);
  assert.deepEqual(receiveBubbles(raised([done]), [], [{ ...item(done), kind: 'idle' }], policy).pending, []);
});

test('waiting comes before error and done, with earlier arrivals first within a kind', () => {
  const done = event(1, 'done'), firstError = event(2, 'error'), firstWaiting = event(3, 'waiting');
  const secondWaiting = event(4, 'waiting'), secondError = event(5, 'error'), secondDone = event(6, 'done');
  const state = raised([done, firstError, firstWaiting, secondWaiting, secondError, secondDone]);
  assert.deepEqual(visibleBubbles(state, policy, false), [firstWaiting, secondWaiting, firstError, secondError, done, secondDone]);
});

test('a replacement takes its new arrival position and only replaces the matching conversation', () => {
  const first = event(1, 'done'), second = event(2, 'done');
  const otherWorkspace = { ...event(3, 'done', first.sessionId), workspaceId: 'other' };
  const state = raised([first, second, otherWorkspace]);
  const updated = { ...first, id: 10, title: 'Updated title' };
  const refreshed = receiveBubbles(state, [updated], [updated, second, otherWorkspace].map(item), policy);
  assert.deepEqual(visibleBubbles(refreshed, policy, false), [second, otherWorkspace, updated]);
  const replacement = event(11, 'error', first.sessionId);
  const changed = receiveBubbles(refreshed, [replacement], [replacement, second, otherWorkspace].map(item), policy);
  assert.deepEqual(visibleBubbles(changed, policy, false), [replacement, second, otherWorkspace]);
});

test('only the latest twenty arrivals survive even if the oldest had highest priority', () => {
  const waiting = event(0, 'waiting');
  const done = Array.from({ length: 21 }, (_, i) => event(i + 1, 'done'));
  const state = raised([waiting, ...done]);
  assert.deepEqual(visibleBubbles(state, policy, false), done.slice(-20));
  assert.deepEqual(receiveBubbles(state, [waiting], [waiting, ...done].map(item), policy).pending, done.slice(-20));
});

test('quiet, DND and an open panel hide pending reminders until they can be shown again', () => {
  const waiting = event(1, 'waiting'), error = event(2, 'error');
  const state = raised([waiting, error]);
  assert.deepEqual(visibleBubbles(state, { ...policy, dnd: true }, false), []);
  assert.deepEqual(visibleBubbles(state, policy, true), []);
  const foreground = { ...policy, mainFocused: true };
  assert.deepEqual(visibleBubbles(state, foreground, false), []);
  assert.deepEqual(visibleBubbles(state, { ...foreground, prefs: { ...policy.prefs, quietWhenFocused: false } }, false), [waiting, error]);
  const handled = receiveBubbles(state, [], [item(error)], foreground);
  assert.deepEqual(visibleBubbles(handled, policy, false), [error]);
});

test('clear removes all pending reminders and later new events can appear', () => {
  const events = [event(1, 'waiting'), event(2, 'done')];
  const cleared = clearBubbles(raised(events));
  assert.deepEqual(visibleBubbles(cleared, policy, false), []);
  assert.deepEqual(receiveBubbles(cleared, events, events.map(item), policy).pending, []);
  const next = event(3, 'waiting', events[0].sessionId);
  assert.deepEqual(receiveBubbles(cleared, [next], [item(next)], policy).pending, [next]);
});

test('private reminder text omits conversation titles', () => {
  const waiting = event(1, 'waiting'), done = event(2, 'done'), error = event(3, 'error');
  assert.equal(bubbleText(waiting, true), 'Test chat 等你确认');
  assert.equal(bubbleText(waiting, false), '有对话等你确认');
  assert.equal(bubbleText(done, false), '有对话回复完成');
  assert.equal(bubbleText(error, false), '有对话出错了');
});
