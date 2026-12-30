import type { SessionSnapshot } from '../shared/types';

/** Count consecutive quiet observations, never elapsed wall time across disconnects or suspend. */
export function quietPolls(count: number, before: SessionSnapshot, after: SessionSnapshot, reset: boolean): number {
  if (reset || !after.paneId || before.paneId !== after.paneId || before.panePid !== after.panePid
    || before.status !== after.status || before.messages !== after.messages || before.sleeping !== after.sleeping
    || after.permission || after.question || after.directoryTrust || after.settingBusy || after.trustBusy
    || after.error || after.terminalControl || after.background || after.codexAsync?.held || after.codexAsync?.waiting.length) return 0;
  // A timed wait changes the countdown text. It is not active generation.
  if (after.sleeping || after.status === 'idle' && after.nativeInputReady && before.viewport === after.viewport)
    return Math.min(10, count + 1);
  return 0;
}

/** Applied only after the controller has handled explicit requests, errors, and pending /btw. */
export function sessionPollMs(s: SessionSnapshot, quiet: number, background: boolean, terminal: boolean, activity: boolean, linked = false): number {
  const asleep = s.sleeping && quiet >= 4;
  if (background) {
    if (s.status === 'working') return asleep ? 5000 : 1500;
    return quiet >= 6 && !activity ? 10000 : 5000;
  }
  if (!s.paneId) return 5000;
  if (s.terminalControl) return linked && !activity && s.status === 'idle' ? 1000 : 250;
  if (!terminal && asleep) return 1500;
  if (activity) return 180;
  if (s.status === 'working') return 250;
  return !terminal && quiet >= 10 ? 2500 : 1000;
}
