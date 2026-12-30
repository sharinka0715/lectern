import assert from 'node:assert/strict';
import test from 'node:test';
import type { SessionSnapshot } from '../src/shared/types';
import { quietPolls, sessionPollMs } from '../src/main/session-poll';

const idle: SessionSnapshot = { workspaceId: 'work', sessionId: 'session', paneId: '%3', panePid: 4,
  nativeInputReady: true, screen: '', viewport: 'ready', status: 'idle', messages: [] };

test('idle backoff requires stable consecutive reads of the same ready pane and recovers on change', () => {
  let streak = 0;
  for (let i = 0; i < 10000; i++) streak = quietPolls(streak, idle, idle, false);
  assert.equal(streak, 10);
  assert.equal(sessionPollMs(idle, streak, false, false, false), 2500);
  assert.equal(sessionPollMs(idle, streak, true, false, false), 10000);
  assert.equal(sessionPollMs(idle, streak, false, true, false), 1000);
  const control = { ...idle, terminalControl: { token: 'test', paneId: '%3' } };
  assert.equal(sessionPollMs(control, 0, false, true, false, true), 1000);
  assert.equal(sessionPollMs(control, 0, false, true, false, false), 250);
  assert.equal(sessionPollMs({ ...control, status: 'working' }, 0, false, true, false, true), 250);
  assert.equal(sessionPollMs(idle, streak, false, false, true), 180);
  assert.equal(quietPolls(streak, idle, idle, true), 0, 'fresh viewport or new transcript bytes');
  for (const change of [{ panePid: 8 }, { paneId: '%42' }, { viewport: 'choice' }, { messages: [] },
    { nativeInputReady: false }, { settingBusy: true }, { background: 'shell' }, { trustBusy: true },
    { codexAsync: { held: 1, settled: {}, waiting: [] } }]) {
    assert.equal(quietPolls(streak, idle, { ...idle, ...change }, false), 0, JSON.stringify(change));
  }
});

test('a long timed wait still observes wake-up and never throttles active generation or terminal control', () => {
  const sleep = { ...idle, sleeping: true, status: 'working' as const };
  assert.equal(quietPolls(3, sleep, { ...sleep, viewport: 'countdown' }, false), 4);
  assert.equal(sessionPollMs(sleep, 4, false, false, true), 1500);
  assert.equal(sessionPollMs(sleep, 4, true, false, true), 5000);
  assert.equal(sessionPollMs(sleep, 4, false, true, false), 250);
  const awake = { ...sleep, sleeping: false };
  assert.equal(quietPolls(4, sleep, awake, false), 0);
  assert.equal(sessionPollMs(awake, 4, false, false, false), 250);
});
