// Standalone Node benchmark. Count UTF-16 code units passed to setItem, not disk writes.
import assert from 'node:assert/strict';
import { defaultSidePanel, desktopPreferencesKey, desktopState, openChat, reloadDesktopThemePreferences,
  setDesktop, updateSidePanel, type SidePanel } from '../src/renderer/desktop-state';
import { keepReading, peekReading } from '../src/renderer/reading-position';
import { onReceiptChange, syncTreeReceiptsFromStorage, workspaceReceipts } from '../src/renderer/sidebar-receipts';
import type { SessionInfo, Workspace } from '../src/shared/types';
import { sessionScopeKey } from '../src/renderer/tabs/session-layout';

const writes = new Map<string, { calls: number; chars: number }>();
const rows = new Map<string, string>();
const store = {
  getItem: (key: string) => rows.get(key) ?? null,
  removeItem: (key: string) => rows.delete(key),
  setItem(key: string, text: string) {
    rows.set(key, text);
    const entry = writes.get(key) ?? { calls: 0, chars: 0 };
    entry.calls++;
    entry.chars += text.length;
    writes.set(key, entry);
  },
};
Object.defineProperty(globalThis, 'localStorage', { value: store });
Object.defineProperty(globalThis, 'window', { value: { localStorage: store } });

function exercise(tabs: number, action: string, apply: (i: number) => void) {
  const loops = 60;
  for (let i = 0; i < 5; i++) apply(i);
  writes.clear();
  const start = process.cpuUsage(), begin = performance.now();
  for (let i = 0; i < loops; i++) apply(i);
  const used = process.cpuUsage(start);
  console.log(JSON.stringify({ tabs, action, loops, elapsedMs: +(performance.now() - begin).toFixed(2),
    cpuMs: (used.user + used.system) / 1000, writes: Object.fromEntries(writes) }));
}

for (const count of [10, 200]) {
  const list = Array.from({ length: count }, (_, i) => ({
    workspaceId: 'work-' + i % 3, sessionId: 'session-' + i, title: 'Conversation ' + i,
  }));
  const sidePanels: Record<string, SidePanel> = {};
  for (const chat of list) {
    sidePanels[sessionScopeKey(chat)!] = {
      ...defaultSidePanel, open: true, groups: [{ shown: 'tab0', tabs: Array.from({ length: 6 }, (_, j) => ({
        key: 'tab' + j, kind: 'file', title: 'file-' + j, path: 'reports/result-' + j + '.md',
      })) }],
    };
  }
  setDesktop({ tabs: { primary: list, secondary: [] }, panes: { primary: list[0], secondary: null }, sidePanels });
  for (const chat of list) keepReading(chat, { message: 'msg', after: 0, offset: -33 });
  exercise(count, 'tab', i => openChat('primary', list[i % count]));
  exercise(count, 'panel', i => updateSidePanel(panel => ({ ...panel, width: 400 + i })));
  exercise(count, 'sidebar', i => setDesktop({ sidebarOpen: !!(i % 2) }));
  // Replay a sibling window changing only its own layout.
  const a = rows.get(desktopPreferencesKey)!;
  const b = JSON.stringify({ ...JSON.parse(a), sidebarOpen: !desktopState().sidebarOpen });
  exercise(count, 'otherWindow', i => {
    const [oldValue, newValue] = i % 2 ? [b, a] : [a, b];
    rows.set(desktopPreferencesKey, newValue);
    reloadDesktopThemePreferences({ key: desktopPreferencesKey, oldValue, newValue } as StorageEvent);
  });
  assert.equal(desktopState().side.width, 459);
  assert.ok(list.every(chat => peekReading(chat)?.offset === -33));
}

// One folder refresh, then a sibling window streaming positions but no new marks.
for (const folders of [1, 40]) {
  const count = 2500;
  const data = Array.from({ length: folders }, (_, f) => {
    const sessions: SessionInfo[] = Array.from({ length: count }, (_, i) => ({ id: 's' + i, title: 'Chat ' + i, mapping: 'unbound' }));
    const saved = JSON.stringify(sessions.map((s, i) =>
      [s.id, { inode: 'a' + i, offset: 10, seen: 10 }, ...(i % 20 ? [] : [true])]));
    const ws: Workspace = { id: folders + '-' + f, name: 'Fixture', kind: 'ssh', host: 'h-' + (f % 4), cwd: '/tmp/' + f };
    const key = 'lectern.sidebar-receipts.v2:' + JSON.stringify([ws.id, ws.kind, ws.host, ws.port, ws.cwd, null]);
    rows.set(key, saved);
    workspaceReceipts(ws);
    return { ws, key, sessions };
  });
  function project() {
    let marked = 0;
    for (const { ws, sessions } of data) marked += workspaceReceipts(ws).receipts.unreadFor(sessions).size;
    assert.equal(marked, folders * 125);
  }
  const refresh = (i: number) => {
    const folder = data[i % folders];
    folder.sessions = folder.sessions.slice();
    project();
  };
  for (let i = 0; i < 5; i++) refresh(i);
  function sample(action: string, run: (i: number) => void) {
    const t = performance.now(), c = process.cpuUsage();
    for (let i = 0; i < 60; i++) run(i);
    const cpu = process.cpuUsage(c);
    console.log(JSON.stringify({ folders, count, action, loops: 60, elapsedMs: +(performance.now() - t).toFixed(1),
      cpuMs: (cpu.user + cpu.system) / 1000 }));
  }
  sample('one-folder', refresh);
  const { key } = data[0], saved = JSON.parse(rows.get(key)!);
  let changes = 0;
  const off = onReceiptChange(() => { changes++; project(); });
  const positions = Array.from({ length: 60 }, (_, i) => { saved[1][1].seen = 11 + i; return JSON.stringify(saved); });
  sample('other-window', i => { rows.set(key, positions[i]); syncTreeReceiptsFromStorage(key); });
  assert.equal(workspaceReceipts(data[0].ws).receipts.baselines().s1.offset, 70);
  assert.equal(changes, 0);
  off();
}
