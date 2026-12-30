import { useEffect, useState } from 'react';

type Tick = (now: number) => void;
interface Group { ms: number; due: number; listeners: Set<Tick>; timer?: number; frame?: number; once?: symbol }
const groups = new Map<number | symbol, Group>();

/** For displayed times and panels only. A hidden Electron window may still
 * report document.hidden === false. Wait for an actual frame before rearming,
 * and read the wall clock on resume instead of replaying missed ticks. */
export function onDisplayTick(ms: number, callback: Tick) {
  const group: Group = groups.get(ms) ?? { ms, due: Date.now() + ms, listeners: new Set() };
  // Register each subscription independently, even for the same callback.
  const tick: Tick = now => callback(now);
  group.listeners.add(tick);
  if (!groups.has(ms)) {
    groups.set(ms, group);
    if (shown) schedule(group);
  }
  return () => {
    if (!group.listeners.delete(tick) || group.listeners.size) return;
    cancel(group);
    groups.delete(ms);
  };
}

/** A one-off refresh has its own deadline. If the window is hidden,
 * keep the latest request until a frame can actually be shown. */
export function afterDisplayDelay(ms: number, callback: () => void) {
  const once = Symbol();
  const group: Group = { once, ms, due: Date.now() + ms, listeners: new Set([callback]) };
  groups.set(once, group);
  if (shown) schedule(group);
  return () => {
    if (!groups.delete(once)) return;
    cancel(group);
  };
}

function cancel(group: Group) {
  if (group.timer !== undefined) window.clearTimeout(group.timer);
  if (group.frame !== undefined) window.cancelAnimationFrame(group.frame);
  group.timer = group.frame = undefined;
}

function schedule(group: Group) {
  group.timer = window.setTimeout(() => {
    group.timer = undefined;
    group.frame = window.requestAnimationFrame(() => {
      group.frame = undefined;
      const now = Date.now();
      if (group.once) groups.delete(group.once);
      else {
        group.due = now + group.ms;
        schedule(group);
      }
      for (const listener of [...group.listeners]) if (group.listeners.has(listener)) listener(now);
    });
  }, Math.min(group.ms, Math.max(0, group.due - Date.now())));
}

// The native window also covers minimization and tray hides while a driver
// keeps the page visible to Chromium. On return, run each overdue group once.
let shown = true;
export function setDisplayVisible(visible: boolean) {
  if (visible === shown) return;
  shown = visible;
  for (const group of groups.values()) {
    if (visible) schedule(group);
    else cancel(group);
  }
}

export function useDisplayTime(active: boolean) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (active) return onDisplayTick(1000, setNow);
  }, [active]);
  return now;
}
