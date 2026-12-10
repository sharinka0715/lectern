// The sidebar's Claude Code and Antigravity tabs keep their own folders, machines and discovery (agents.ts).
import assert from 'node:assert/strict';
import test from 'node:test';
import { agentConnections, agentField, agentLabel, agentWorkspaces, workspaceAgent } from '../src/renderer/agents';
import { loadDesktopState, type ConnectionProfile } from '../src/renderer/desktop-state';
import { findImportedWorkspace, sameHistoryTarget } from '../src/renderer/history-import';
import { importSshConnections, sshImportRows } from '../src/renderer/ssh-config-import';
import { workspaceMachines } from '../src/renderer/workspace-machines';
import { agyHistoryProjects } from '../src/agy/discovery';
import type { Workspace } from '../src/shared/types';

const claude: Workspace = { id: 'cc', name: 'shared', kind: 'local', cwd: '/sample/shared' };
const antigravity: Workspace = { ...claude, id: 'ag', agent: 'agy' };
const machines: ConnectionProfile[] = [{ id: '1', name: 'gpu', host: 'gpu' }, { id: '2', name: 'gpu (Antigravity)', host: 'gpu', agent: 'agy' }];

test('one directory on both tabs: two folders, each listed on its own tab; machines likewise', () => {
  assert.deepEqual(agentWorkspaces([claude, antigravity], 'claude').map(w => w.id), ['cc']);
  assert.deepEqual(agentWorkspaces([claude, antigravity], 'agy').map(w => w.id), ['ag']);
  assert.equal(workspaceAgent(antigravity), 'agy');
  assert.deepEqual(agentField('agy'), { agent: 'agy' });
  assert.deepEqual(agentField('claude'), {});
  assert.equal(agentLabel('agy'), 'Antigravity');
  const agyMachines = workspaceMachines('linux', agentConnections(machines, 'agy'), agentWorkspaces([claude, antigravity], 'agy'));
  assert.deepEqual(agyMachines.map(machine => machine.name), ['本地', 'gpu (Antigravity)']);
  assert.deepEqual(agyMachines[0].folders.map(folder => folder.id), ['ag']);
});

test('discovery and import tell the two CLIs apart, even for one directory', () => {
  assert.equal(sameHistoryTarget(claude, { kind: 'local' }), true);
  assert.equal(sameHistoryTarget(claude, { kind: 'local', agent: 'agy' }), false);
  assert.equal(sameHistoryTarget(antigravity, { kind: 'local', agent: 'agy' }), true);
  assert.equal(findImportedWorkspace([claude], { kind: 'local', agent: 'agy' }, '/sample/shared'), undefined);
  assert.equal(findImportedWorkspace([claude, antigravity], { kind: 'local', agent: 'agy' }, '/sample/shared/')?.id, 'ag');
});

test('~/.ssh/config hosts import into the tab: one saved on the other tab is still offered', () => {
  const hosts = [{ alias: 'gpu', source: '~/.ssh/config', line: 1 }];
  assert.equal(sshImportRows(hosts, machines.slice(0, 1), 'claude')[0].status, 'saved');
  assert.equal(sshImportRows(hosts, machines.slice(0, 1), 'agy')[0].status, 'available');
  const rows = sshImportRows(hosts, machines.slice(0, 1), 'agy');
  const next = importSshConnections(['gpu'], rows, machines.slice(0, 1), () => 'new', 'agy');
  assert.deepEqual(next.at(-1), { id: 'new', name: 'gpu', host: 'gpu', agent: 'agy' });
});

test('saved preferences keep the tab and each machine\'s tab', () => {
  const stored = JSON.stringify({ sidebarAgent: 'agy', connections: [...machines, { id: '3', name: 'x', host: 'x', agent: 'other' }] });
  const state = loadDesktopState({ getItem: () => stored });
  assert.equal(state.sidebarAgent, 'agy');
  assert.deepEqual(state.connections.map(c => c.agent ?? 'claude'), ['claude', 'agy']);
  assert.equal(loadDesktopState({ getItem: () => JSON.stringify({ sidebarAgent: 'gemini' }) }).sidebarAgent, 'claude');
});

test('Antigravity\'s discovery: the folders its conversations worked in, counted, newest first', () => {
  const scan = agyHistoryProjects([
    { id: 'a', title: '', preview: '', steps: 3, updatedAt: '2026-12-08T10:00:00.000Z', folders: ['/sample/one'], status: '' },
    { id: 'b', title: '', preview: '', steps: 3, updatedAt: '2026-12-09T10:00:00.000Z', folders: ['/sample/two', '/sample/one'], status: '' },
    { id: 'c', title: '', preview: '', steps: 1, folders: [], status: '' },
  ], folder => folder !== '/sample/two');
  assert.deepEqual(scan.projects, [
    { cwd: '/sample/one', sessionCount: 2, exists: true, latestAt: '2026-12-09T10:00:00.000Z' },
    { cwd: '/sample/two', sessionCount: 1, exists: false, latestAt: '2026-12-09T10:00:00.000Z' },
  ]);
  assert.equal(scan.scannedFiles, 3);
  assert.equal(scan.skippedFiles, 1);
  assert.equal(scan.claudeDir, '~/.gemini/antigravity-cli');
});
