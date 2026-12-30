import { isDeepStrictEqual } from 'node:util';
import { LIVE_USAGE_MS } from '../shared/accounts';

// Persist/broadcast a changed quota or source immediately. Identical samples still advance
// the in-memory timestamp on every poll, with a heartbeat well before the live badge expires.
const announced = new WeakMap<object, number>();
export function announceUsage<T extends { at: number }>(previous: T | undefined, next: T): boolean {
  const last = previous && announced.get(previous);
  if (previous && last !== undefined && next.at >= last && next.at - last < LIVE_USAGE_MS / 4 &&
    isDeepStrictEqual({ ...previous, at: next.at }, next)) {
    announced.set(next, last);
    return false;
  }
  announced.set(next, next.at);
  return true;
}

/** Retire expired sessions even when closing the tab delivered no final observation. */
export function touchSession(running: Map<string, number>, session: string, now: number): boolean {
  for (const [key, at] of running) {
    if (now >= at && now - at < LIVE_USAGE_MS) break;
    running.delete(key);
  }
  const known = running.delete(session);
  running.set(session, now);
  return !known;
}
