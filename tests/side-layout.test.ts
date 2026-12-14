import assert from 'node:assert/strict';
import test from 'node:test';
import {
  closedSide, keptSide, mergedSide, movedSide, normalizedSide, openedSide, ownerClosed, ownersShown, restoredSide, shownDirection,
  sideShows, splitSide, steppedSide, toggledList,
} from '../src/renderer/tabs/side-layout';
import type { SidePanel, SideTab } from '../src/renderer/desktop-state';

const a = { workspaceId: 'w', sessionId: 'a' }, b = { workspaceId: 'w', sessionId: 'b' };
const file = (name: string): SideTab => ({ key: `file:w:${name}`, kind: 'file', title: name, path: name });
const agent = (id: string, owner = a): SideTab => ({ key: `agent:w:${owner.sessionId}:${id}`, kind: 'agent', title: id, owner });
const list = (kind: 'activity' | 'files', owner = a): SideTab => ({ key: `${kind}:w:${owner.sessionId}`, kind, title: kind, owner });
const empty: SidePanel = { open: false, groups: [{ tabs: [], shown: null }], active: 0, direction: 'rows', ratio: .5 };
const keys = (panel: SidePanel, group = 0) => panel.groups[group].tabs.map(tab => (tab.preview ? '~' : '') + tab.title);

test('a click opens a preview tab, the next one replaces it; keep opens a tab to stay', () => {
  let panel = openedSide(empty, file('a.ts'));
  assert.equal(panel.open, true);
  assert.deepEqual(keys(panel), ['~a.ts']);
  panel = openedSide(panel, file('b.ts'));
  assert.deepEqual(keys(panel), ['~b.ts']);
  panel = openedSide(panel, file('c.ts'), { keep: true });
  assert.deepEqual(keys(panel), ['~b.ts', 'c.ts']);
  // The preview tab goes, the new one comes right of the shown tab.
  panel = openedSide(panel, file('d.ts'));
  assert.deepEqual(keys(panel), ['c.ts', '~d.ts']);
  assert.equal(panel.groups[0].shown, 'file:w:d.ts');
  // Open already: shown, kept only when asked.
  panel = openedSide(panel, file('c.ts'));
  assert.deepEqual(keys(panel), ['c.ts', '~d.ts']);
  panel = openedSide(panel, file('d.ts'), { keep: true });
  assert.deepEqual(keys(panel), ['c.ts', 'd.ts']);
});

test('lists are never previews; a double click or the menu keeps a preview tab', () => {
  let panel = openedSide(empty, list('activity'));
  assert.deepEqual(keys(panel), ['activity']);
  panel = openedSide(panel, agent('x'));
  panel = keptSide(panel, agent('x').key);
  assert.deepEqual(keys(panel), ['activity', 'x']);
});

test('a link from a preview tab keeps it first, when the new tab would take its place', () => {
  let panel = openedSide(empty, file('a.md'));
  panel = openedSide(panel, file('b.ts'), { from: file('a.md').key });
  assert.deepEqual(keys(panel), ['a.md', '~b.ts']);
});

test('closing shows the right neighbour, an emptied group goes, an empty panel closes', () => {
  let panel = openedSide(empty, file('a'), { keep: true });
  panel = openedSide(panel, file('b'), { keep: true });
  panel = openedSide(panel, file('c'), { keep: true });
  panel = openedSide(panel, file('b'));
  panel = closedSide(panel, file('b').key);
  assert.equal(panel.groups[0].shown, file('c').key);
  panel = splitSide(panel, file('c').key);
  assert.equal(panel.groups.length, 2);
  assert.equal(panel.active, 1);
  panel = closedSide(panel, file('c').key);
  assert.equal(panel.groups.length, 1);
  assert.equal(panel.active, 0);
  panel = closedSide(panel, file('a').key);
  assert.equal(panel.open, false);
  assert.deepEqual(panel.groups, [{ tabs: [], shown: null }]);
});

test('a key is in one group only: opening it again shows it where it is', () => {
  let panel = openedSide(empty, file('a'), { keep: true });
  panel = openedSide(panel, file('b'), { keep: true, beside: true });
  assert.deepEqual([keys(panel, 0), keys(panel, 1)], [['a'], ['b']]);
  assert.equal(panel.active, 1);
  panel = openedSide(panel, file('a'));
  assert.equal(panel.active, 0);
  assert.equal(panel.groups.length, 2);
  // Each group has its own preview place.
  panel = openedSide(panel, file('c'));
  panel = openedSide(panel, file('d'), { beside: true });
  assert.deepEqual([keys(panel, 0), keys(panel, 1)], [['a', '~c'], ['b', '~d']]);
});

test('splitting, moving and merging keep the tabs moved', () => {
  let panel = openedSide(empty, file('a'), { keep: true });
  assert.equal(splitSide(panel, file('a').key), panel, 'a group\'s only tab does not split off');
  panel = openedSide(panel, file('b'));
  panel = splitSide(panel, file('b').key, 'columns');
  assert.equal(panel.direction, 'columns');
  assert.deepEqual([keys(panel, 0), keys(panel, 1)], [['a'], ['b']]);
  panel = openedSide(panel, file('c'));
  panel = movedSide(panel, file('c').key, 0, 0);
  assert.deepEqual([keys(panel, 0), keys(panel, 1)], [['c', 'a'], ['b']]);
  panel = openedSide({ ...panel, active: 0 }, file('d'));
  panel = mergedSide({ ...panel, groups: [panel.groups[0], { tabs: [...panel.groups[1]!.tabs, { ...file('e'), preview: true }], shown: 'file:w:e' }] });
  assert.deepEqual(keys(panel), ['c', '~d', 'a', 'b', 'e']);
  // Moving the last tab of a group out takes the group away.
  panel = splitSide(panel, file('e').key);
  panel = movedSide(panel, file('e').key, 0);
  assert.equal(panel.groups.length, 1);
  assert.equal(panel.groups[0].shown, file('e').key);
});

test('a screen\'s list button opens its list at the end, shows it, or closes it when shown', () => {
  let panel = openedSide(empty, file('a'));
  panel = toggledList(panel, list('files'));
  assert.deepEqual(keys(panel), ['~a', 'files']);
  assert.equal(sideShows(panel, list('files').key), true);
  panel = openedSide(panel, file('a'));
  assert.equal(sideShows(panel, list('files').key), false);
  panel = toggledList(panel, list('files'));
  assert.equal(sideShows(panel, list('files').key), true);
  panel = toggledList(panel, list('files'));
  assert.deepEqual(keys(panel), ['~a']);
  // Hidden with the panel: shown again, the panel opening.
  panel = toggledList({ ...toggledList(panel, list('activity')), open: false }, list('activity'));
  assert.equal(panel.open, true);
  assert.equal(sideShows(panel, list('activity').key), true);
});

test('tabs name their conversation only with more than one; a closed conversation takes its tabs', () => {
  let panel = openedSide(empty, list('activity', a));
  panel = openedSide(panel, file('x'), { keep: true });
  assert.equal(ownersShown(panel), false);
  panel = openedSide(panel, agent('y', b), { beside: true });
  assert.equal(ownersShown(panel), true);
  panel = ownerClosed(panel, b);
  assert.equal(panel.groups.length, 1);
  assert.equal(ownersShown(panel), false);
  panel = ownerClosed(panel, a);
  assert.deepEqual(keys(panel), ['x']);
  assert.equal(panel.groups[0].shown, file('x').key);
});

test('a stored panel is made whole; restoring drops what no longer applies', () => {
  const stored: SidePanel = { open: true, active: 1, direction: 'columns', ratio: 3, groups: [
    { tabs: [{ ...file('a'), preview: true }, { ...file('b'), preview: true }, { ...list('files'), preview: true }], shown: 'gone' },
    { tabs: [file('a')], shown: file('a').key }] };
  const panel = normalizedSide(stored);
  assert.deepEqual(keys(panel), ['~a', 'b', 'files']);
  assert.equal(panel.groups.length, 1);
  assert.equal(panel.groups[0].shown, file('a').key);
  assert.equal(panel.ratio, .8);
  assert.equal(panel.active, 0);
  assert.equal(normalizedSide(panel), panel);
  const restored = restoredSide(panel, tab => tab.kind !== 'files');
  assert.deepEqual(keys(restored), ['~a', 'b']);
  assert.equal(restoredSide(restored, () => true), restored);
});

test('side by side only where both groups get 320; stepping goes round the active group', () => {
  const two = splitSide(openedSide(openedSide(empty, file('a'), { keep: true }), file('b'), { keep: true }), file('b').key, 'columns');
  assert.equal(shownDirection(two, 641), 'columns');
  assert.equal(shownDirection(two, 640), 'rows');
  assert.equal(shownDirection({ ...two, direction: 'rows' }, 900), 'rows');
  let panel = openedSide(openedSide(openedSide(empty, file('a'), { keep: true }), file('b'), { keep: true }), file('c'), { keep: true });
  panel = steppedSide(panel, 1);
  assert.equal(panel.groups[0].shown, file('a').key);
  panel = steppedSide(panel, -1);
  assert.equal(panel.groups[0].shown, file('c').key);
});
