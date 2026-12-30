import assert from 'node:assert/strict';
import test from 'node:test';
import { afterDisplayDelay, onDisplayTick, setDisplayVisible } from '../src/renderer/display-clock';

test('visible panels share timers, a suspended window queues one frame, and resume uses wall time', t => {
  const old = Object.getOwnPropertyDescriptor(globalThis, 'window');
  t.after(() => {
    if (old) Object.defineProperty(globalThis, 'window', old);
    else Reflect.deleteProperty(globalThis, 'window');
  });
  let id = 0, now = 500;
  t.mock.method(Date, 'now', () => now);
  const timers = new Map<number, () => void>(), frames = new Map<number, () => void>();
  const add = (map: typeof timers) => (fn: () => void) => { map.set(++id, fn); return id; };
  const drain = (map: typeof timers) => {
    for (const [key, fn] of [...map]) if (map.delete(key)) fn();
  };
  Object.defineProperty(globalThis, 'window', { configurable: true, value: {
    setTimeout: add(timers), clearTimeout: (n: number) => timers.delete(n),
    requestAnimationFrame: add(frames), cancelAnimationFrame: (n: number) => frames.delete(n),
  } });
  const seen: number[] = [];
  const listener = (at: number) => seen.push(at);
  setDisplayVisible(false);
  t.after(() => setDisplayVisible(true));
  const a = onDisplayTick(1000, listener), b = onDisplayTick(1000, listener);
  assert.equal(timers.size, 0, 'panel mounted in a hidden window');
  setDisplayVisible(true);
  setDisplayVisible(true);
  const slow = onDisplayTick(3000, listener);
  assert.equal(timers.size, 2);
  slow();
  drain(timers);
  assert.equal(frames.size, 1);
  assert.equal(timers.size, 0);
  assert.deepEqual(seen, []);
  now += 3600_000;
  drain(frames);
  assert.deepEqual(seen, [now, now]);
  assert.equal(timers.size, 1);
  setDisplayVisible(false);
  assert.equal(timers.size, 0, 'native hide cancels the next tick');
  setDisplayVisible(true);
  drain(timers);
  setDisplayVisible(false);
  assert.equal(frames.size, 0, 'native hide while awaiting a frame');
  now += 60_000;
  setDisplayVisible(true);
  drain(timers);
  drain(frames);
  assert.deepEqual(seen.slice(2), [now, now]);
  a(); a();
  drain(timers);
  b();
  assert.equal(frames.size, 0);
  assert.equal(timers.size, 0);

  const loads: number[] = [];
  const cancel = afterDisplayDelay(600, () => loads.push(1));
  drain(timers);
  setDisplayVisible(false);
  assert.equal(frames.size, 0);
  cancel();
  afterDisplayDelay(600, () => loads.push(2));
  const superseded = afterDisplayDelay(600, () => loads.push(3));
  assert.equal(timers.size, 0);
  now += 60_000;
  setDisplayVisible(true);
  assert.equal(timers.size, 2, 'each one-off has a separate deadline');
  superseded();
  drain(timers);
  drain(frames);
  setDisplayVisible(false);
  setDisplayVisible(true);
  assert.deepEqual(loads, [2]);
  assert.equal(frames.size, 0);
  assert.equal(timers.size, 0);
});
