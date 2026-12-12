import type { Transport } from '../../src/backend/transport';

/** The time a command waits before it runs, as one network round trip over SSH (docs: every key-sending operation
 * gets a test with it; what goes wrong over SSH often does not on this machine). */
export const ROUND_TRIP_MS = 250;

/** `transport` with `ms` before every command it runs, as over SSH; itself when `ms` is 0. */
export function slowLink(transport: Transport, ms = ROUND_TRIP_MS): Transport {
  if (!ms) return transport;
  return new Proxy(transport, { get: (target, key) => key === 'run'
    ? async (...args: Parameters<Transport['run']>) => { await new Promise(resolve => setTimeout(resolve, ms)); return target.run(...args); }
    : Reflect.get(target, key) });
}
