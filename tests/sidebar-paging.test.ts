import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_SIDEBAR_INITIAL_COUNT, DEFAULT_SIDEBAR_MORE_COUNT,
  MAX_SIDEBAR_LIST_COUNT, MIN_SIDEBAR_LIST_COUNT,
  sidebarInitialCount, sidebarMoreCount,
} from '../src/shared/sidebar-paging';
import { desktopState, desktopPreferencesKey, loadDesktopState, setDesktop } from '../src/renderer/desktop-state';
import { isResumedSidebarSession, sessionSidebarState } from '../src/renderer/sidebar-status';

const storage = (entries: Record<string, string>) => ({ getItem: (key: string) => entries[key] ?? null });

function memoryStorage() {
  const store = new Map<string, string>();
  (globalThis as any).localStorage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => { store.set(key, value); },
    removeItem: (key: string) => { store.delete(key); },
  };
  return store;
}

test('sidebar paging counts validate integers within bounds and fall back to defaults', () => {
  assert.equal(sidebarInitialCount(undefined), DEFAULT_SIDEBAR_INITIAL_COUNT);
  assert.equal(sidebarMoreCount(undefined), DEFAULT_SIDEBAR_MORE_COUNT);
  assert.equal(sidebarInitialCount(MIN_SIDEBAR_LIST_COUNT), MIN_SIDEBAR_LIST_COUNT);
  assert.equal(sidebarInitialCount(MAX_SIDEBAR_LIST_COUNT), MAX_SIDEBAR_LIST_COUNT);
  assert.equal(sidebarMoreCount(15), 15);
  for (const bad of [0, -1, 1.5, 101, NaN, Infinity, '5', null]) {
    assert.equal(sidebarInitialCount(bad), DEFAULT_SIDEBAR_INITIAL_COUNT, `initial bad: ${String(bad)}`);
    assert.equal(sidebarMoreCount(bad), DEFAULT_SIDEBAR_MORE_COUNT, `more bad: ${String(bad)}`);
  }
});

test('sidebarResumedOnly and paging counts persist in desktop preferences', () => {
  const store = memoryStorage();
  assert.equal(loadDesktopState(storage({})).sidebarResumedOnly, false);
  assert.equal(loadDesktopState(storage({})).sidebarInitialCount, 5);
  assert.equal(loadDesktopState(storage({})).sidebarMoreCount, 10);

  setDesktop({ sidebarResumedOnly: true, sidebarInitialCount: 3, sidebarMoreCount: 4 });
  const reloaded = loadDesktopState(storage(Object.fromEntries(store)));
  assert.equal(reloaded.sidebarResumedOnly, true);
  assert.equal(reloaded.sidebarInitialCount, 3);
  assert.equal(reloaded.sidebarMoreCount, 4);
  assert.equal(desktopState().sidebarResumedOnly, true);

  // Malformed stored values fall back independently.
  const malformed = loadDesktopState(storage({
    [desktopPreferencesKey]: JSON.stringify({ sidebarResumedOnly: 'yes', sidebarInitialCount: 0, sidebarMoreCount: 999 }),
  }));
  assert.equal(malformed.sidebarResumedOnly, false);
  assert.equal(malformed.sidebarInitialCount, 5);
  assert.equal(malformed.sidebarMoreCount, 10);

  setDesktop({ sidebarResumedOnly: false, sidebarInitialCount: 5, sidebarMoreCount: 10 });
});

test('isResumedSidebarSession distinguishes live resumed panes from saved history', () => {
  const history = { id: 's1', title: 'history', path: '/tmp/s1.jsonl', mapping: 'unbound' as const, status: 'history' as const };
  const idle = { id: 's2', title: 'idle', path: '/tmp/s2.jsonl', mapping: 'exact' as const, paneId: '%2', status: 'idle' as const };
  const working = { id: 's3', title: 'working', path: '/tmp/s3.jsonl', mapping: 'exact' as const, paneId: '%3', status: 'working' as const };

  assert.equal(isResumedSidebarSession(history, sessionSidebarState(history)), false);
  assert.equal(isResumedSidebarSession(idle, sessionSidebarState(idle)), true);
  assert.equal(isResumedSidebarSession(working, sessionSidebarState(working)), true);

  // Snapshot closed pane immediately excludes it; snapshot opened pane immediately includes it.
  assert.equal(isResumedSidebarSession(idle, sessionSidebarState(idle, { snapshot: { status: 'idle' } })), false);
  assert.equal(isResumedSidebarSession(history, sessionSidebarState(history, { snapshot: { paneId: '%9', status: 'idle' } })), true);

  // Transient SSH scan error preserves known paneId without letting history slip through.
  assert.equal(isResumedSidebarSession(idle, sessionSidebarState(idle, { scanError: 'ssh timeout' })), true);
  assert.equal(isResumedSidebarSession(history, sessionSidebarState(history, { scanError: 'ssh timeout' })), false);
});
