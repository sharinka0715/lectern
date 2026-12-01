import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import type { SessionInfo, Workspace } from '../src/shared/types';
import {
  archiveKey, archiveSession, collapseGroup, desktopState, forgetProject, isPinned, loadDesktopState,
  pinSession, restoreSessions, setDesktop, unpinSession, type PinnedSession,
} from '../src/renderer/desktop-state';
import { pinnedSidebarRows } from '../src/renderer/sidebar-pins';

const entry = (workspaceId: string, sessionId: string, title = sessionId) => ({ workspaceId, sessionId, title });
const pin = (workspaceId: string, sessionId: string, title = sessionId): PinnedSession => ({
  ...entry(workspaceId, sessionId, title), pinnedAt: '2026-01-01T00:00:00.000Z',
});
const alpha: Workspace = { id: 'alpha', kind: 'local', name: 'Notes', cwd: '/local/first' };
const beta: Workspace = { id: 'beta', kind: 'ssh', name: 'Design', cwd: '/remote/second', host: 'example.invalid' };
const session = (id: string, title: string): SessionInfo => ({ id, title, mapping: 'exact' });
const loaded = [
  { workspace: alpha, session: session('same', 'A current title'), machineName: 'This computer' },
  { workspace: alpha, session: session('other', 'An unpinned chat'), machineName: 'This computer' },
  { workspace: beta, session: session('same', 'A prototype'), machineName: 'Build server', machineHost: beta.host },
];
const read = (preferences: object) => loadDesktopState({ getItem: () => JSON.stringify(preferences) });
const pinned = () => desktopState().pinnedSessions;

function resetPins(t: TestContext) {
  const saved = desktopState();
  setDesktop({ pinnedSessions: [], archivedSessions: [] });
  t.after(() => setDesktop(saved));
}

test('resolves loaded rows by workspace and session in newest-pin-first order', () => {
  const pins = [pin('beta', 'same'), pin('gone', 'same'), pin('alpha', 'absent'), pin('alpha', 'same', 'Old title')];
  assert.deepEqual(pinnedSidebarRows(pins, loaded), [loaded[2], loaded[0]]);
  assert.deepEqual(pinnedSidebarRows(pins, []), []);
  assert.equal(pins.length, 4);
});

test('matches pin rows on machine name or host, folder name or path, and current conversation title', () => {
  const pins = [pin('beta', 'same'), pin('alpha', 'same', 'Previous title')];
  for (const query of ['build server', 'example.invalid', 'design', '/remote/second', 'prototype']) {
    assert.deepEqual(pinnedSidebarRows(pins, loaded, query), [loaded[2]], query);
  }
  assert.deepEqual(pinnedSidebarRows(pins, loaded, 'current title'), [loaded[0]]);
  assert.deepEqual(pinnedSidebarRows(pins, loaded, 'a '), [loaded[2], loaded[0]]);
  assert.deepEqual(pinnedSidebarRows(pins, loaded, 'previous title'), []);
  assert.deepEqual(pinnedSidebarRows(pins, loaded, 'unpinned'), []);
});

test('old preferences and non-array pins default to an empty list', () => {
  assert.deepEqual(read({}).pinnedSessions, []);
  for (const pinnedSessions of [null, 'not an array', { 0: pin('alpha', 'one') }]) {
    assert.deepEqual(read({ pinnedSessions }).pinnedSessions, []);
  }
});

test('loading skips malformed pins, keeps the first of each key, and caps valid pins at 50', () => {
  const first = pin('alpha', 'same'), second = pin('beta', 'same');
  const rest = Array.from({ length: 50 }, (_, index) => pin('alpha', `extra-${index}`));
  const pinnedSessions = [
    null, 42, { ...first, workspaceId: undefined }, { ...first, sessionId: 0 }, { ...first, title: null }, { ...first, pinnedAt: undefined },
    first, { ...first, title: 'Later duplicate' }, second, ...rest,
  ];
  assert.deepEqual(read({ pinnedSessions }).pinnedSessions, [first, second, ...rest.slice(0, 48)]);
});

test('pinning prepends a timestamped entry and repeated pinning preserves the original', t => {
  resetPins(t);
  assert.equal(pinSession(entry('alpha', 'one')), true);
  assert.equal(pinSession(entry('alpha', 'two')), true);
  const before = pinned();
  assert.deepEqual(before.map(item => item.sessionId), ['two', 'one']);
  for (const { pinnedAt } of before) assert.equal(new Date(pinnedAt).toISOString(), pinnedAt);
  assert.equal(pinSession(entry('alpha', 'one', 'Another title')), true);
  assert.equal(pinned(), before);
  assert.equal(isPinned(desktopState(), 'alpha', 'one'), true);
  assert.equal(isPinned(desktopState(), 'beta', 'one'), false);
});

test('pinning a 51st conversation fails without evicting an existing pin', t => {
  resetPins(t);
  for (let index = 0; index < 50; index++) assert.equal(pinSession(entry('alpha', String(index))), true);
  const before = pinned();
  assert.equal(pinSession(entry('beta', '0')), false);
  assert.equal(pinSession(entry('alpha', '0')), false);
  assert.equal(pinned(), before);
  unpinSession('alpha', '0');
  assert.equal(pinSession(entry('beta', '0')), true);
  assert.equal(pinned().length, 50);
  assert.equal(pinned()[0].workspaceId, 'beta');
});

test('unpinning removes only the requested workspace and session', t => {
  resetPins(t);
  pinSession(entry('alpha', 'same'));
  pinSession(entry('beta', 'same'));
  unpinSession('alpha', 'same');
  const before = pinned();
  assert.deepEqual(before.map(item => item.workspaceId), ['beta']);
  unpinSession('alpha', 'same');
  assert.equal(pinned(), before);
});

test('archiving removes the pin and restoring the conversation leaves it unpinned', t => {
  resetPins(t);
  const archived = entry('alpha', 'same');
  pinSession(archived);
  pinSession(entry('beta', 'same'));
  archiveSession(archived);
  assert.equal(desktopState().archivedSessions[0]?.sessionId, archived.sessionId);
  assert.deepEqual(pinned().map(item => item.workspaceId), ['beta']);
  restoreSessions([archiveKey(archived.workspaceId, archived.sessionId)]);
  assert.deepEqual(desktopState().archivedSessions, []);
  assert.deepEqual(pinned().map(item => item.workspaceId), ['beta']);
});

test('forgetting a project removes all its pins and keeps other projects in order', t => {
  resetPins(t);
  pinSession(entry('alpha', 'one'));
  pinSession(entry('beta', 'one'));
  pinSession(entry('alpha', 'two'));
  pinSession(entry('beta', 'two'));
  forgetProject('alpha');
  assert.deepEqual(pinned().map(({ workspaceId, sessionId }) => [workspaceId, sessionId]), [['beta', 'two'], ['beta', 'one']]);
});

test('the pinned group can be folded and its fold is read back from preferences', t => {
  const saved = desktopState();
  t.after(() => setDesktop(saved));
  collapseGroup('recent', true);
  collapseGroup('pinned', true);
  assert.deepEqual(read(desktopState()).sidebarFolds.collapsedGroups, ['pinned', 'recent']);
  collapseGroup('pinned', false);
  assert.deepEqual(read(desktopState()).sidebarFolds.collapsedGroups, ['recent']);
});
