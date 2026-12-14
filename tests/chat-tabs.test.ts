import assert from 'node:assert/strict';
import test from 'node:test';
import {
  closedOtherTabs, closedTab, keptTab, mixedAgents, normalizedTabs, openedTab, placedTab, replacedTab, retitledTabs, splitLayout, tabLabel, tabStep, tabTitle,
  type PaneLayout,
} from '../src/renderer/chat-tabs';
import type { ChatTarget } from '../src/renderer/desktop-state';

const chat = (id: string, title = id): ChatTarget => ({ workspaceId: 'w', sessionId: id, title });
const [a, b, c, d] = ['a', 'b', 'c', 'd'].map(id => chat(id));
const ids = (tabs: ChatTarget[] | undefined) => (tabs ?? []).map(tab => tab.sessionId || (tab.draft ? 'draft' : 'folder')).join(' ');
const one = (tabs: ChatTarget[], shown: ChatTarget | null = tabs[0] ?? null): PaneLayout =>
  ({ split: false, active: 'primary', panes: { primary: shown, secondary: null }, tabs: { primary: tabs, secondary: [] } });
const two = (left: ChatTarget[], right: ChatTarget[], active: 'primary' | 'secondary' = 'primary'): PaneLayout =>
  ({ split: true, active, panes: { primary: left[0] ?? null, secondary: right[0] ?? null }, tabs: { primary: left, secondary: right } });
const apply = (layout: PaneLayout, patch: Partial<PaneLayout>): PaneLayout => ({ ...layout, ...patch });

test('a conversation opens in a new tab right of the shown one, or shows its tab', () => {
  const layout = one([a, b, c], b);
  const opened = apply(layout, openedTab(layout, 'primary', d));
  assert.equal(ids(opened.tabs.primary), 'a b d c');
  assert.equal(opened.panes.primary?.sessionId, 'd');
  const again = apply(opened, openedTab(opened, 'primary', chat('a', '')));
  assert.equal(ids(again.tabs.primary), 'a b d c', 'no second tab');
  assert.deepEqual(again.panes.primary, a, 'shown, keeping the title it had');
  const empty = one([], null);
  assert.equal(ids(apply(empty, openedTab(empty, 'primary', a)).tabs.primary), 'a');
});

test('a pane following its conversation changes its shown tab in place', () => {
  const draft: ChatTarget = { workspaceId: 'w', sessionId: '', title: '', draft: true };
  const layout = one([a, draft, c], draft);
  const started = apply(layout, replacedTab(layout, 'primary', d));
  assert.equal(ids(started.tabs.primary), 'a d c', 'the draft tab became the started conversation');
  assert.equal(started.panes.primary?.sessionId, 'd');
  const existing = apply(started, replacedTab(started, 'primary', a));
  assert.equal(ids(existing.tabs.primary), 'a c', 'a conversation with a tab already: that tab shows and the replaced one goes');
  assert.equal(existing.panes.primary?.sessionId, 'a');
  const none = apply(existing, replacedTab(existing, 'primary', null));
  assert.equal(ids(none.tabs.primary), 'c');
  assert.equal(none.panes.primary?.sessionId, 'c');
  const nothing = one([], null);
  assert.equal(ids(apply(nothing, replacedTab(nothing, 'primary', b)).tabs.primary), 'b', 'an empty pane gets a tab');
});

test('closing the shown tab shows its right neighbour, else the left one; the last tab of a split pane closes it', () => {
  const layout = one([a, b, c], b);
  const closed = apply(layout, closedTab(layout, 'primary', b));
  assert.deepEqual([ids(closed.tabs.primary), closed.panes.primary?.sessionId], ['a c', 'c']);
  const last = apply(closed, closedTab(closed, 'primary', c));
  assert.deepEqual([ids(last.tabs.primary), last.panes.primary?.sessionId], ['a', 'a']);
  const hidden = apply(layout, closedTab(layout, 'primary', a));
  assert.deepEqual([ids(hidden.tabs.primary), hidden.panes.primary?.sessionId], ['b c', 'b'], 'a tab not shown just goes');
  const alone = apply(last, closedTab(last, 'primary', a));
  assert.deepEqual([ids(alone.tabs.primary), alone.panes.primary, alone.split], ['', null, false], 'one pane: it stays, empty');
  const pair = two([a, b], [c], 'secondary');
  const merged = apply(pair, closedTab(pair, 'secondary', c));
  assert.deepEqual([merged.split, merged.active, ids(merged.tabs.primary), ids(merged.tabs.secondary)], [false, 'primary', 'a b', '']);
  const left = apply(pair, closedTab(apply(pair, closedTab(pair, 'primary', a)), 'primary', b));
  assert.deepEqual([left.split, ids(left.tabs.primary), left.panes.primary?.sessionId], [false, 'c', 'c'], 'the right pane moves left');
});

test('closing the other tabs, or those to the right', () => {
  const layout = one([a, b, c, d], d);
  const others = apply(layout, closedOtherTabs(layout, 'primary', b, 'others'));
  assert.deepEqual([ids(others.tabs.primary), others.panes.primary?.sessionId], ['b', 'b']);
  const right = apply(layout, closedOtherTabs(layout, 'primary', b, 'right'));
  assert.deepEqual([ids(right.tabs.primary), right.panes.primary?.sessionId], ['a b', 'b'], 'the shown tab closed: the kept one shows');
  const kept = one([a, b, c, d], a);
  assert.equal(apply(kept, closedOtherTabs(kept, 'primary', b, 'right')).panes.primary?.sessionId, 'a');
});

test('dragging a tab reorders it, moves it to the other pane, and a pane left without tabs closes', () => {
  const layout = two([a, b, c], [d]);
  const reordered = apply(layout, placedTab(layout, a, 'primary', 3));
  assert.deepEqual([ids(reordered.tabs.primary), reordered.panes.primary?.sessionId], ['b c a', 'a']);
  const first = apply(layout, placedTab(layout, c, 'primary', 0));
  assert.equal(ids(first.tabs.primary), 'c a b');
  const moved = apply(layout, placedTab(layout, a, 'secondary', 0));
  assert.deepEqual([ids(moved.tabs.primary), moved.panes.primary?.sessionId, ids(moved.tabs.secondary), moved.active],
    ['b c', 'b', 'a d', 'secondary']);
  const emptied = apply(layout, placedTab(layout, d, 'primary', 1));
  assert.deepEqual([emptied.split, ids(emptied.tabs.primary), emptied.panes.primary?.sessionId, ids(emptied.tabs.secondary)],
    [false, 'a d b c', 'd', '']);
  const fresh = apply(layout, placedTab(layout, chat('e'), 'secondary'));
  assert.deepEqual([ids(fresh.tabs.secondary), fresh.panes.secondary?.sessionId], ['d e', 'e'], 'from the sidebar: right of the shown tab');
  const shown = apply(layout, placedTab(layout, c, 'primary'));
  assert.deepEqual([ids(shown.tabs.primary), shown.panes.primary?.sessionId], ['a b c', 'c'], 'no position: its tab just shows');
});

test('opening beside: a tab moves into a new pane; while split, it opens in the pane at that edge', () => {
  const layout = one([a, b, c], b);
  const split = apply(layout, splitLayout(layout, b, 'right'));
  assert.deepEqual([split.split, split.active, ids(split.tabs.primary), split.panes.primary?.sessionId, ids(split.tabs.secondary)],
    [true, 'secondary', 'a c', 'c', 'b']);
  const left = apply(layout, splitLayout(layout, a, 'left'));
  assert.deepEqual([ids(left.tabs.primary), ids(left.tabs.secondary), left.panes.secondary?.sessionId, left.active],
    ['a', 'b c', 'b', 'primary'], 'a tab not shown moves; the shown one stays');
  const only = one([a]);
  assert.deepEqual(splitLayout(only, a, 'right'), { active: 'primary' }, 'the only tab cannot split off a copy of itself');
  const empty = apply(only, splitLayout(only, null, 'right'));
  assert.deepEqual([empty.split, ids(empty.tabs.secondary), empty.panes.secondary], [true, '', null], 'an empty pane to pick a conversation in');
  const pair = two([a], [b]);
  assert.deepEqual(splitLayout(pair, b, 'left'), { active: 'secondary' }, 'shown in a pane: the focus goes there');
  const opened = apply(pair, splitLayout(pair, c, 'right'));
  assert.deepEqual([ids(opened.tabs.secondary), opened.panes.secondary?.sessionId], ['b c', 'c']);
});

test('tabs follow the shown conversations: stored before the tabs, doubled, or of a pane closed since', () => {
  const old: PaneLayout = { split: true, active: 'primary', panes: { primary: a, secondary: b }, tabs: { primary: [], secondary: [] } };
  assert.deepEqual(normalizedTabs(old), { primary: [a], secondary: [b] });
  const doubled: PaneLayout = { ...old, tabs: { primary: [a, c, a, b], secondary: [c, b] } };
  assert.deepEqual(normalizedTabs(doubled), { primary: [a, c], secondary: [b] }, 'once per pane, never the other pane\'s shown one');
  const closedSplit: PaneLayout = { ...old, split: false, tabs: { primary: [a], secondary: [b] } };
  assert.deepEqual(normalizedTabs(closedSplit), { primary: [a], secondary: [] });
  const fine: PaneLayout = { ...old, tabs: { primary: [c, a], secondary: [b] } };
  assert.equal(normalizedTabs(fine), fine.tabs, 'unchanged tabs are the same object');
  const retitled: PaneLayout = { ...fine, panes: { primary: chat('a', 'new'), secondary: b } };
  assert.equal(normalizedTabs(retitled).primary[1].title, 'new');
});

test('tab names and the keys stepping through tabs', () => {
  const folder = { id: 'w', name: 'notes' } as never;
  assert.equal(tabLabel(chat('a', 'Plan'), folder, undefined), 'Plan');
  assert.equal(tabLabel(chat('a', 'Plan'), folder, { id: 'a', title: 'Renamed' } as never), 'Renamed');
  assert.equal(tabLabel({ workspaceId: 'w', sessionId: '', title: '', draft: true }, folder, undefined), '新对话 · notes');
  assert.equal(tabLabel({ workspaceId: 'w', sessionId: '', title: '', draft: true }, undefined, undefined), '新对话');
  assert.equal(tabLabel({ workspaceId: 'w', sessionId: '', title: '' }, folder, undefined), 'notes');
  const key = (init: Partial<KeyboardEvent>) => ({ key: '', code: '', ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, target: null, ...init });
  assert.equal(tabStep(key({ key: 'Tab', ctrlKey: true }), false), 1);
  assert.equal(tabStep(key({ key: 'Tab', ctrlKey: true, shiftKey: true }), true), -1);
  assert.equal(tabStep(key({ key: 'PageUp', ctrlKey: true }), false), -1);
  assert.equal(tabStep(key({ key: '}', code: 'BracketRight', metaKey: true, shiftKey: true }), true), 1);
  assert.equal(tabStep(key({ key: '}', code: 'BracketRight', metaKey: true, shiftKey: true }), false), 0, '⌘ only on macOS');
  assert.equal(tabStep(key({ key: 'Tab' }), false), 0);
  assert.equal(tabStep(key({ key: 'Tab', ctrlKey: true, altKey: true }), false), 0);
});

test('tabs keep the titles their folders list, which name them before the folders are read again', () => {
  const draft: ChatTarget = { workspaceId: 'w', sessionId: '', title: '', draft: true };
  const layout = two([chat('a', ''), b], [chat('c', 'Old'), draft]);
  const listed: Record<string, string> = { a: 'Renamed', b: 'b', c: 'New' };
  const patch = retitledTabs(layout, tab => listed[tab.sessionId]);
  const renamed = apply(layout, patch!);
  assert.deepEqual([...renamed.tabs.primary, ...renamed.tabs.secondary].map(tab => tab.title), ['Renamed', 'b', 'New', '']);
  assert.deepEqual([renamed.panes.primary?.title, renamed.panes.secondary?.title], ['Renamed', 'New']);
  assert.equal(renamed.tabs.primary[1], b, 'an unchanged tab stays as it was');
  assert.equal(retitledTabs(renamed, tab => listed[tab.sessionId]), undefined, 'nothing to change');
  assert.equal(retitledTabs(renamed, () => undefined), undefined, 'not listed (its folder not read yet): the name stays');
  // A restart: the folder not read yet, the tab still names the conversation (the sidebar would say nothing).
  const restarted = normalizedTabs({ ...renamed, panes: { primary: chat('a', ''), secondary: chat('c', '') } });
  assert.equal(tabTitle({ tabs: restarted }, chat('a', '')), 'Renamed');
  assert.equal(tabLabel(restarted.primary[0], { id: 'w', name: 'notes' } as never, undefined), 'Renamed');
  assert.equal(tabTitle({ tabs: restarted }, chat('x', '')), '');
});

test('tabs name their CLI only while the window has tabs of both', () => {
  const kinds: Record<string, 'claude' | 'agy'> = { w: 'claude', g: 'agy' };
  const agentOf = (tab: ChatTarget) => kinds[tab.workspaceId];
  const gemini: ChatTarget = { workspaceId: 'g', sessionId: 'x', title: 'x' }, draft: ChatTarget = { workspaceId: 'g', sessionId: '', title: '', draft: true };
  assert.equal(mixedAgents(one([a, b]), agentOf), false, 'all Claude Code');
  assert.equal(mixedAgents(one([gemini]), agentOf), false, 'all Antigravity');
  assert.equal(mixedAgents(one([a, draft]), agentOf), true, 'a new chat counts');
  assert.equal(mixedAgents(two([a], [gemini]), agentOf), true, 'across both panes');
  assert.equal(mixedAgents({ split: false, tabs: { primary: [a], secondary: [gemini] } }, agentOf), false, 'a closed pane\'s tabs are gone');
  assert.equal(mixedAgents(one([a, { workspaceId: 'unlisted', sessionId: 'y', title: 'y' }]), agentOf), false, 'a folder this window does not list');
});

// UI v3 T02: VS Code's preview tab, one per pane (tabs/preview-rule.ts for the places).
const marks = (tabs: ChatTarget[]) => tabs.map(tab => tab.sessionId + (tab.preview ? '*' : '')).join(' ');
const pv = (tab: ChatTarget): ChatTarget => ({ ...tab, preview: true });

test('a single click opens the pane\'s preview tab, which the next one replaces; to keep, it opens beside it', () => {
  const layout = one([a, b], b);
  const first = apply(layout, openedTab(layout, 'primary', c, { keep: false }));
  assert.deepEqual([marks(first.tabs.primary), first.panes.primary?.sessionId], ['a b c*', 'c']);
  const second = apply(first, openedTab(first, 'primary', d, { keep: false }));
  assert.deepEqual([marks(second.tabs.primary), second.panes.primary?.sessionId], ['a b d*', 'd'], 'in its very place');
  const fromKept = apply({ ...second, panes: { primary: a, secondary: null } }, openedTab({ ...second, panes: { primary: a, secondary: null } }, 'primary', c, { keep: false }));
  assert.equal(marks(fromKept.tabs.primary), 'a c* b', 'right of the shown kept tab; the old preview gone');
  const kept = apply(second, openedTab(second, 'primary', c));
  assert.equal(marks(kept.tabs.primary), 'a b d* c', 'opened to keep: the preview tab stays');
});

test('opening a tab already open shows it; to keep, a preview tab stays; double-clicked or worked in, it is kept', () => {
  const layout = one([a, pv(b)], a);
  const shown = apply(layout, openedTab(layout, 'primary', b, { keep: false }));
  assert.deepEqual([marks(shown.tabs.primary), shown.panes.primary?.sessionId], ['a b*', 'b']);
  assert.equal(marks(apply(layout, openedTab(layout, 'primary', b)).tabs.primary), 'a b');
  const kept = apply(shown, keptTab(shown, 'primary', b)!);
  assert.deepEqual([marks(kept.tabs.primary), kept.panes.primary?.sessionId], ['a b', 'b']);
  assert.equal(keptTab(kept, 'primary', b), undefined, 'a kept tab: nothing to do');
  assert.equal(keptTab(kept, 'primary', c), undefined, 'no tab of it');
});

test('a moved tab is kept: dragged, to the other pane, split off; in place it stays as it was', () => {
  const layout = two([a, pv(b)], [c]);
  assert.equal(marks(apply(layout, placedTab(layout, b, 'primary', 0)).tabs.primary), 'b a', 'reordered');
  assert.equal(marks(apply(layout, placedTab(layout, b, 'secondary')).tabs.secondary), 'c b', 'to the other pane');
  assert.equal(marks(apply(layout, placedTab(layout, pv(d), 'secondary', 0)).tabs.secondary), 'd c', 'dropped from the sidebar');
  const single = one([a, pv(b)], b);
  assert.equal(marks(apply(single, splitLayout(single, b, 'right')).tabs.secondary), 'b', 'split off');
  const inPlace = apply(single, replacedTab(single, 'primary', d));
  assert.equal(marks(inPlace.tabs.primary), 'a d*', 'a new id in place: still the preview tab');
  const draft: ChatTarget = { workspaceId: 'w', sessionId: '', title: '', draft: true };
  const started = one([a, draft], draft);
  assert.equal(marks(apply(started, replacedTab(started, 'primary', d)).tabs.primary), 'a d');
});

test('one preview tab per pane, and the shown conversation does not make a tab preview or kept', () => {
  const doubled: PaneLayout = { split: true, active: 'primary', panes: { primary: a, secondary: c }, tabs: { primary: [pv(a), pv(b)], secondary: [pv(c), pv(d)] } };
  assert.deepEqual([marks(normalizedTabs(doubled).primary), marks(normalizedTabs(doubled).secondary)], ['a* b', 'c* d']);
  const stale: PaneLayout = { ...doubled, panes: { primary: pv(chat('a', 'new')), secondary: c }, tabs: { primary: [a, b], secondary: [c] } };
  assert.deepEqual([marks(normalizedTabs(stale).primary), normalizedTabs(stale).primary[0].title], ['a b', 'new']);
});
