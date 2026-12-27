import { useSyncExternalStore } from "react";

export const SIDEBAR_STORAGE_KEY = "lectern.sidebar.width";
export const SIDEBAR_DEFAULT_WIDTH = 304;
export const SIDEBAR_MIN_WIDTH = 208;
export const SIDEBAR_MAX_WIDTH = 480;
export const SIDEBAR_MIN_CHAT_WIDTH = 500;
/** Dedicated far-left quiet rail holding the collapsed expand handle so it never overlaps .turn-rail or .settings-toc. */
export const NAV_HANDLE_RAIL_WIDTH = 18;

export interface SidebarWidthState {
  preferred: number;
  draft: number | null;
}

export function clampSidebarWidth(value: number, limit = SIDEBAR_MAX_WIDTH): number {
  const max = Math.max(SIDEBAR_MIN_WIDTH, Math.min(SIDEBAR_MAX_WIDTH, Math.round(limit)));
  return Math.max(SIDEBAR_MIN_WIDTH, Math.min(max, Math.round(value)));
}

export function loadSidebarWidth(storage?: Pick<Storage, "getItem">): number {
  try {
    const store = storage ?? (typeof localStorage !== "undefined" ? localStorage : undefined);
    const saved = Number(store?.getItem(SIDEBAR_STORAGE_KEY));
    if (Number.isInteger(saved) && saved >= SIDEBAR_MIN_WIDTH && saved <= SIDEBAR_MAX_WIDTH) return saved;
  } catch { /* A read-only profile can still resize for this window. */ }
  return SIDEBAR_DEFAULT_WIDTH;
}

let state: SidebarWidthState = { preferred: loadSidebarWidth(), draft: null };
const listeners = new Set<() => void>();

function emit() {
  for (const fn of listeners) fn();
}

export function sidebarWidthState(): SidebarWidthState {
  return state;
}

export function setSidebarDraftWidth(draft: number | null) {
  const next = draft === null ? null : clampSidebarWidth(draft);
  if (state.draft === next) return;
  state = { ...state, draft: next };
  emit();
}

export function commitSidebarWidth(value: number, storage?: Pick<Storage, "setItem">) {
  const next = clampSidebarWidth(value);
  state = { preferred: next, draft: null };
  try {
    const store = storage ?? (typeof localStorage !== "undefined" ? localStorage : undefined);
    store?.setItem(SIDEBAR_STORAGE_KEY, String(next));
  } catch { /* Keep the in-memory preference. */ }
  emit();
}

export function reloadSidebarWidth(storage?: Pick<Storage, "getItem">) {
  const preferred = loadSidebarWidth(storage);
  if (state.preferred === preferred && state.draft === null) return;
  state = { preferred, draft: null };
  emit();
}

let listeningStorage = false;
function ensureStorageListener() {
  if (listeningStorage || typeof window === "undefined") return;
  listeningStorage = true;
  window.addEventListener("storage", event => {
    if (event.key === SIDEBAR_STORAGE_KEY) reloadSidebarWidth();
  });
}

export function subscribeSidebarWidth(fn: () => void) {
  ensureStorageListener();
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

export function useSharedSidebarWidth(): SidebarWidthState {
  return useSyncExternalStore(subscribeSidebarWidth, sidebarWidthState);
}
