// The command center's quick pick (src/renderer/command-center.ts): recent conversations, folders and actions.
import assert from 'node:assert/strict';
import test from 'node:test';
import { highlighted, pickGroups, type PickAction, type PickSources } from '../src/renderer/command-center';
import type { SessionInfo, Workspace } from '../src/shared/types';
import type { WorkspaceDiscoveryState } from '../src/renderer/workspace-discovery-cache';

const web: Workspace = { id: 'web', name: 'web-app', kind: 'local', cwd: '/srv/web-app' };
const lab: Workspace = { id: 'lab', name: 'agent-lab', kind: 'ssh', host: 'gpu', cwd: '/data/agent-lab', agent: 'agy' };
const chat = (id: string, title: string, minutesAgo: number, extra: Partial<SessionInfo> = {}): SessionInfo =>
  ({ id, title, mapping: 'exact', updatedAt: new Date(Date.UTC(2026, 11, 10, 12, 0) - minutesAgo * 60_000).toISOString(), ...extra });
const state = (workspace: Workspace, sessions: SessionInfo[]) => ({ data: { workspace, sessions, panes: [] } }) as unknown as WorkspaceDiscoveryState;
const ran: string[] = [];
const action = (key: string, label: string): PickAction => ({ kind: 'action', key, label, run: () => ran.push(key) });
const sources: PickSources = {
  workspaces: [web, lab],
  states: {
    web: state(web, [chat('w1', 'Fix the login timeout', 30), chat('w2', 'Archived idea', 5), chat('w3', 'Live but archived', 1, { paneId: '%3' })]),
    lab: state(lab, [chat('l1', 'Cache the image decoder', 10)]),
  },
  machine: workspace => workspace.kind === 'ssh' ? 'gpu' : 'Local',
  archived: (workspaceId, sessionId) => workspaceId === 'web' && sessionId !== 'w1',
  actions: [action('new-chat', 'New conversation'), action('settings', 'Settings')],
};
const keys = (query: string) => pickGroups(query, sources).map(group => [group.id, group.items.map(item => item.key)]);

test('with nothing typed: recent conversations first (archived ones only while they run), then folders and actions', () => {
  assert.deepEqual(keys(''), [
    ['chats', ['chat:web\nw3', 'chat:lab\nl1', 'chat:web\nw1']],
    ['folders', ['folder:web', 'folder:lab']],
    ['actions', ['new-chat', 'settings']],
  ]);
});

test('every typed word must match the title, folder, machine or CLI, in any case and order', () => {
  assert.deepEqual(keys('LOGIN fix'), [['chats', ['chat:web\nw1']]]);
  assert.deepEqual(keys('gpu cache'), [['chats', ['chat:lab\nl1']]]);
  assert.deepEqual(keys('antigravity'), [['chats', ['chat:lab\nl1']], ['folders', ['folder:lab']]]);
  assert.deepEqual(keys('/srv/web'), [['folders', ['folder:web']]]);
  assert.deepEqual(keys('nothing like this'), []);
});

test('a leading ">" lists the actions alone', () => {
  assert.deepEqual(keys('>'), [['actions', ['new-chat', 'settings']]]);
  assert.deepEqual(keys('> set'), [['actions', ['settings']]]);
  assert.deepEqual(keys('>lab'), []);
});

test('the typed words are marked in a label', () => {
  assert.deepEqual(highlighted('Fix the login timeout', 'LOG time'), [
    { text: 'Fix the ', hit: false }, { text: 'log', hit: true }, { text: 'in ', hit: false }, { text: 'time', hit: true }, { text: 'out', hit: false },
  ]);
  assert.deepEqual(highlighted('Settings', '>set'), [{ text: 'Set', hit: true }, { text: 'tings', hit: false }]);
  assert.deepEqual(highlighted('Settings', ''), [{ text: 'Settings', hit: false }]);
});
