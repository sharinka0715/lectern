import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import {
  conversationPanelsKey, desktopPreferencesKey, desktopState, initWindowBootstrap, keepChatTab, legacyArtifactWidthKey, loadDesktopState, normalizedSide, openChat, setDesktop, sidePanel,
  updateSidePanel, type SidePanel, type SideTab,
} from '../src/renderer/desktop-state';

// UI v3 T01, T04: tabs saved before preview tabs, preview tabs across restarts, the setting, and the side panel's state.
const stored = (value: unknown, extra: Record<string, string> = {}) =>
  loadDesktopState({ getItem: key => key === desktopPreferencesKey ? JSON.stringify(value) : extra[key] ?? null });
const chat = (id: string, more = {}) => ({ workspaceId: 'w', sessionId: id, title: id, ...more });

function fakeStorage(t: TestContext, writes: string[] = []) {
  const rows = new Map<string, string>();
  const localStorage = { getItem: (key: string) => rows.get(key) ?? null, setItem: (key: string, value: string) => { writes.push(key); rows.set(key, value); }, removeItem() {} };
  for (const [name, value] of Object.entries({ localStorage, window: { localStorage } })) {
    const original = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    t.after(() => original ? Object.defineProperty(globalThis, name, original) : Reflect.deleteProperty(globalThis, name));
  }
  return () => JSON.parse(rows.get(desktopPreferencesKey) ?? '{}');
}

test('tabs saved before preview tabs are all kept; a saved preview tab is one again after a restart', () => {
  const old = stored({ panes: { primary: chat('a') }, tabs: { primary: [chat('a'), chat('b')], secondary: [] } });
  assert.deepEqual(old.tabs.primary.map(tab => tab.preview), [undefined, undefined]);
  const since = stored({ panes: { primary: chat('a') }, tabs: { primary: [chat('a'), chat('b', { preview: true })], secondary: [] } });
  assert.deepEqual(since.tabs.primary.map(tab => !!tab.preview), [false, true]);
  assert.equal(stored({ panes: { primary: chat('a') }, tabs: { primary: [chat('a', { preview: 'yes' })], secondary: [] } }).tabs.primary[0].preview, undefined);
});

test('the side panel: closed and empty by default; the old preview width carried over; anything malformed dropped', () => {
  assert.deepEqual(stored({}).side, { open: false, groups: [{ tabs: [], shown: null }], active: 0, direction: 'rows', ratio: 0.5 });
  assert.equal(stored({}, { [legacyArtifactWidthKey]: '520' }).side.width, 520);
  assert.equal(stored({ side: { open: true } }, { [legacyArtifactWidthKey]: '520' }).side.width, undefined, 'stored since: the old key is not read');
  const file: SideTab = { key: 'file:local:/a.ts', kind: 'file', title: 'a.ts', path: '/a.ts', lines: [3, 9], preview: true };
  const side = stored({ panes: { primary: chat('a') }, tabs: { primary: [chat('a')], secondary: [] }, side: { open: true, active: 1, direction: 'columns', ratio: 9,
    groups: [{ tabs: [file, { key: 'x', kind: 'nope', title: 'x' }], shown: 'gone' }, { tabs: [], shown: null }] } }).side;
  assert.deepEqual(side, { open: true, groups: [{ tabs: [file], shown: file.key }], active: 0, direction: 'columns', ratio: 0.8 });
});

test('each conversation owns its own side panel; switching tabs swaps panels and dead owners prune cleanly', t => {
  fakeStorage(t);
  setDesktop({ split: false, panes: { primary: chat('a'), secondary: null }, tabs: { primary: [chat('a'), chat('b')], secondary: [] }, previewTabs: true, sidePanels: {} });
  const owned = (id: string): SideTab => ({ key: `agent:w\n${id}:1`, kind: 'agent', title: id, owner: { workspaceId: 'w', sessionId: id } });
  const file: SideTab = { key: 'file:local:/a.ts', kind: 'file', title: 'a.ts', path: '/a.ts' };
  updateSidePanel(panel => ({ ...panel, open: true, groups: [{ tabs: [owned('a'), owned('b'), file], shown: owned('b').key }] }));
  assert.deepEqual(sidePanel().groups[0].tabs.map(tab => tab.key), [owned('a').key, owned('b').key, file.key]);
  // Closing b's tab prunes b's owner tab from a's panel while keeping a's own tabs.
  setDesktop({ tabs: { primary: [chat('a')], secondary: [] } });
  assert.deepEqual([sidePanel().groups[0].tabs.map(tab => tab.title), sidePanel().groups[0].shown], [['a', 'a.ts'], file.key]);
  // Switching to conversation c switches the side panel to c's own (empty/closed) panel.
  setDesktop({ panes: { primary: chat('c'), secondary: null }, tabs: { primary: [chat('a'), chat('c')], secondary: [] } });
  assert.deepEqual([sidePanel().groups[0].tabs.map(tab => tab.title), sidePanel().open], [[], false]);
  // Switching back to conversation a restores a's open file and activity tabs intact.
  setDesktop({ panes: { primary: chat('a'), secondary: null } });
  assert.deepEqual([sidePanel().groups[0].tabs.map(tab => tab.title), sidePanel().open], [['a', 'a.ts'], true]);
});

test('normalizedSide: one preview tab per group, a key once, an empty second group gone, closed with no tab', () => {
  const tab = (key: string, preview = false): SideTab => ({ key, kind: 'file', title: key, ...preview && { preview: true as const } });
  const panel: SidePanel = { open: true, active: 1, direction: 'rows', ratio: 0.5,
    groups: [{ tabs: [tab('a', true), tab('b', true)], shown: 'b' }, { tabs: [tab('a'), tab('c', true)], shown: 'a' }] };
  const fixed = normalizedSide(panel);
  assert.deepEqual(fixed.groups.map(group => [group.tabs.map(item => item.key + (item.preview ? '*' : '')).join(' '), group.shown]), [['a* b', 'b'], ['c*', 'c']]);
  assert.equal(normalizedSide(fixed), fixed, 'whole already: the same object');
  const emptied = normalizedSide({ ...fixed, groups: [fixed.groups[0], { tabs: [], shown: null }] });
  assert.deepEqual([emptied.groups.length, emptied.active], [1, 0]);
  assert.equal(normalizedSide({ ...emptied, groups: [{ tabs: [], shown: null }] }).open, false);
});

test('preview tabs turned off: every open keeps, and the preview tabs there are kept at once (both panes and the side panel)', t => {
  const saved = fakeStorage(t);
  setDesktop({ split: true, previewTabs: true, panes: { primary: chat('a'), secondary: chat('c') }, tabs: { primary: [chat('a')], secondary: [chat('c')] } });
  openChat('primary', chat('b'), { keep: false });
  openChat('secondary', chat('d'), { keep: false });
  updateSidePanel(panel => ({ ...panel, open: true, groups: [{ tabs: [{ key: 'file:x', kind: 'file', title: 'x', preview: true }], shown: 'file:x' }] }));
  assert.deepEqual([desktopState().tabs.primary.map(tab => !!tab.preview), desktopState().tabs.secondary.map(tab => !!tab.preview)], [[false, true], [false, true]]);
  setDesktop({ previewTabs: false });
  assert.deepEqual([...desktopState().tabs.primary, ...desktopState().tabs.secondary].map(tab => !!tab.preview), [false, false, false, false]);
  assert.equal(sidePanel().groups[0].tabs[0].preview, undefined);
  assert.equal(saved().tabs.primary[1].preview, undefined, 'saved so');
  openChat('primary', chat('e'), { keep: false });
  assert.equal(desktopState().tabs.primary.at(-1)?.preview, undefined, 'a single click now opens to keep');
  setDesktop({ previewTabs: true });
  openChat('primary', chat('f'), { keep: false });
  keepChatTab('primary', chat('f'));
  assert.equal(desktopState().tabs.primary.some(tab => tab.preview), false, 'double-clicked: kept');
});

test('persist a migrated panel once and keep transient window layout out of shared storage', t => {
  const writes: string[] = [], saved = fakeStorage(t, writes);
  const initial = desktopState();
  const file = { key: 'file:w:a.ts', kind: 'file', title: 'a.ts', path: 'a.ts' };
  const legacy = stored({ panes: { primary: chat('a') },
    side: { open: true, groups: [{ tabs: [file], shown: file.key }] } });
  try {
    setDesktop(legacy);
    assert.equal(saved().sidePanels, undefined);
    const read = () => loadDesktopState(window.localStorage);
    assert.equal(read().side.groups[0].shown, file.key, 'legacy file restored');
    writes.length = 0;
    updateSidePanel(panel => ({ ...panel, width: 600 }));
    assert.deepEqual(writes, [conversationPanelsKey]);
    assert.equal(read().side.width, 600);
    writes.length = 0;
    openChat('primary', chat('b'));
    assert.deepEqual(writes, [desktopPreferencesKey]);
    assert.equal(read().panes.primary?.sessionId, 'b');
    writes.length = 0;
    initWindowBootstrap({ windowId: 'child', primary: false, initialTab: chat('c') });
    openChat('primary', chat('d'));
    assert.deepEqual(writes, [], 'secondary layout is not restored after restart');
    localStorage.setItem(desktopPreferencesKey, JSON.stringify({ ...saved(), sidebarInitialCount: 29 }));
    writes.length = 0;
    setDesktop({ completionSound: true });
    assert.deepEqual(writes, [desktopPreferencesKey]);
    assert.equal(read().panes.primary?.sessionId, 'b', 'main layout retained');
    assert.equal(read().completionSound, true);
    assert.equal(saved().sidebarInitialCount, 29, 'a concurrent change to another preference survives');
  } finally {
    initWindowBootstrap({ windowId: 'main', primary: true });
    setDesktop(initial);
  }
});

test('a panel saved before the first layout survives overlapping writes from another window', t => {
  fakeStorage(t);
  const initial = desktopState();
  const a = '["w","a"]', b = '["w","b"]';
  const put = (widthColumns: number) => localStorage.setItem(conversationPanelsKey, JSON.stringify({ [b]: { widthColumns } }));
  put(500);
  const read = () => loadDesktopState(localStorage).sidePanels;
  assert.equal(read()[b].widthColumns, 500);
  try {
    setDesktop({ ...loadDesktopState(localStorage), panes: { primary: chat('a'), secondary: null } });
    updateSidePanel(panel => ({ ...panel, width: 420 }));
    put(720); // The other window has committed, its storage event has not arrived.
    updateSidePanel(panel => ({ ...panel, width: 640 }));
    assert.equal(read()[a].width, 640);
    assert.equal(read()[b].widthColumns, 720);
    const write = localStorage.setItem;
    localStorage.setItem = () => { throw new Error('quota'); };
    updateSidePanel(panel => ({ ...panel, width: 780 }));
    assert.equal(desktopState().side.width, 780);
    assert.equal(read()[a].width, 640);
    localStorage.setItem = write;
    openChat('primary', chat('b'));
    assert.equal(read()[a].width, 780, 'next action retries the pending panel');
    assert.equal(read()[b].widthColumns, 720);
  } finally {
    setDesktop(initial);
  }
});

test('panel storage retains the 200 most recently changed scopes without evicting live tabs', t => {
  fakeStorage(t);
  const initial = desktopState();
  const key = (i: number) => JSON.stringify(['w', String(i)]);
  const scopes = Array.from({ length: 201 }, (_, i) => [key(i), { ...initial.side, width: 300 + i }]);
  try {
    setDesktop({ panes: { primary: chat('0'), secondary: null }, split: false, sidePanels: Object.fromEntries(scopes) });
    const read = () => JSON.parse(localStorage.getItem(conversationPanelsKey)!);
    assert.equal(Object.keys(read()).length, 200);
    assert.equal(read()[key(0)], undefined);
    assert.equal(desktopState().side.width, 300);
    updateSidePanel(panel => ({ ...panel, width: 680 }));
    const saved = read();
    assert.equal(Object.keys(saved).length, 200);
    assert.equal(saved[key(0)].width, 680);
    assert.equal(saved[key(1)], undefined);
    assert.equal(desktopState().sidePanels[key(1)].width, 301);
    assert.equal(loadDesktopState(localStorage).side.width, 680);
  } finally {
    setDesktop(initial);
  }
});
