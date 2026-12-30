// The merged sidebar (renderer/sidebar-merge.ts): one tree of every CLI's machines and folders, a folder row per
// machine and path, the conversations of its CLIs together; and the layout preference that turns it on.
import assert from 'node:assert/strict';
import test from 'node:test';
import { newestSession, draftMember, editMember, folderGroupKey, folderGroups, groupListed, groupOf, groupOpen, groupSessions, mergedConnections, movedGroupOrder } from '../src/renderer/sidebar-merge';
import { desktopState, loadDesktopState, moveMachine, moveProject, orderMachines, orderProjects, reorderedWithin, setDesktop, type ConnectionProfile } from '../src/renderer/desktop-state';
import { workspaceMachines } from '../src/renderer/workspace-machines';
import type { SessionInfo, Workspace } from '../src/shared/types';

const folder = (id: string, cwd: string, extra: Partial<Workspace> = {}): Workspace => ({ id, name: id, kind: 'local', cwd, ...extra });
const cc = folder('cc', '/sample/app'), ag = folder('ag', '/sample/app/', { agent: 'agy', name: 'app (agy)' }), cx = folder('cx', '/sample/app', { agent: 'codex' });
const other = folder('other', '/sample/other', { agent: 'codex' });
const remote = folder('remote', '/sample/app', { kind: 'ssh', host: 'gpu' }), remotePort = folder('remote-2222', '/sample/app', { kind: 'ssh', host: 'gpu', port: 2222, agent: 'agy' });
const chat = (id: string, updatedAt?: string): SessionInfo => ({ id, title: id, mapping: 'unbound', status: 'history', ...(updatedAt && { updatedAt }) });

test('a folder row per machine and path: trailing slashes aside, the CLIs in order, the first one naming it', () => {
  const groups = folderGroups([ag, other, cx, remote, cc, remotePort]);
  assert.deepEqual(groups.map(group => group.members.map(member => member.id)), [['cc', 'ag', 'cx'], ['other'], ['remote'], ['remote-2222']]);
  assert.equal(groups[0].lead.id, 'cc', 'Claude Code first, then Antigravity, then Codex');
  assert.equal(folderGroupKey(ag), folderGroupKey(cc));
  assert.notEqual(folderGroupKey(folder('x', '/sample/App')), folderGroupKey(cc), 'paths compared as written');
  assert.notEqual(folderGroupKey(remote), folderGroupKey(cc), 'another machine');
  assert.notEqual(folderGroupKey(remote), folderGroupKey(remotePort), 'another port is another machine');
  assert.equal(folderGroupKey(folder('root', '/')), folderGroupKey(folder('root2', '//')));
  // The order of the rows: where each group's earliest folder stands in the project order.
  assert.deepEqual(folderGroups(orderProjects([cc, ag, cx, other], ['other', 'cx'])).map(group => group.lead.id), ['other', 'cc']);
  assert.deepEqual(groupOf([cc, ag, cx, other], ag).members.map(member => member.id), ['cc', 'ag', 'cx']);
  assert.deepEqual(groupOf([cc], ag).members.map(member => member.id), ['ag'], 'not in the list: itself');
});

test('one machine per address, named as the first CLI names it, where the list first has it', () => {
  const profiles: ConnectionProfile[] = [
    { id: '1', name: 'gpu (Codex)', host: 'gpu', agent: 'codex' }, { id: '2', name: 'box', host: 'box' },
    { id: '3', name: 'gpu (agy)', host: 'gpu', agent: 'agy' }, { id: '4', name: 'GPU', host: 'gpu' }, { id: '5', name: 'gpu:2222', host: 'gpu', port: 2222 },
  ];
  assert.deepEqual(mergedConnections(profiles).map(profile => [profile.host, profile.port ?? null, profile.name]),
    [['gpu', null, 'GPU'], ['box', null, 'box'], ['gpu', 2222, 'gpu:2222']]);
  const machines = workspaceMachines('linux', mergedConnections(profiles), [cc, ag, remote, remotePort]);
  assert.deepEqual(machines.map(machine => [machine.name, machine.folders.map(item => item.id)]),
    [['本地', ['cc', 'ag']], ['GPU', ['remote']], ['box', []], ['gpu:2222', ['remote-2222']]]);
});

test('dragging a row moves its whole group; each group\'s folders end up together', () => {
  const ordered = ['cc', 'other', 'ag', 'remote', 'cx'];
  const groups = folderGroups(orderProjects([cc, ag, cx, other, remote], ordered));
  assert.deepEqual(groups.map(group => group.lead.id), ['cc', 'other', 'remote']);
  const [app, others, far] = groups.map(group => group.key);
  assert.deepEqual(movedGroupOrder(ordered, groups, app, others), ['other', 'cc', 'ag', 'cx', 'remote'], 'down: after the target');
  assert.deepEqual(movedGroupOrder(ordered, groups, far, app), ['remote', 'cc', 'ag', 'cx', 'other'], 'up: before the target');
  // Explicit drop edge matches visual insertion line whether dragging up or down.
  assert.deepEqual(movedGroupOrder(ordered, groups, far, others, 'after'), ['cc', 'ag', 'cx', 'other', 'remote'], 'up onto bottom half: below target');
  assert.deepEqual(movedGroupOrder(ordered, groups, far, others, 'before'), ['cc', 'ag', 'cx', 'remote', 'other'], 'up onto top half: above target');
  assert.deepEqual(movedGroupOrder(ordered, groups, app, others, 'before'), ['cc', 'ag', 'cx', 'other', 'remote'], 'down onto top half: above target');
  assert.deepEqual(movedGroupOrder(ordered, groups, app, others, 'after'), ['other', 'cc', 'ag', 'cx', 'remote'], 'down onto bottom half: below target');
  assert.equal(movedGroupOrder(ordered, groups, app, app), undefined);
  assert.equal(movedGroupOrder(ordered, groups, app, 'missing'), undefined);
});

test('explicit before/after drop edges place folders and machines exactly where the indicator line sits', () => {
  setDesktop({ projectOrder: ['a', 'b', 'c', 'd'], machineOrder: ['m1', 'm2', 'm3'] });
  // Dragging d (below) onto bottom half of b places d right AFTER b, not above b.
  moveProject(['a', 'b', 'c', 'd'], 'd', 'b', 'after');
  assert.deepEqual(desktopState().projectOrder, ['a', 'b', 'd', 'c']);
  // Dragging d onto top half of b places d right BEFORE b.
  moveProject(['a', 'b', 'd', 'c'], 'd', 'b', 'before');
  assert.deepEqual(desktopState().projectOrder, ['a', 'd', 'b', 'c']);
  // Dragging a (above) onto top half of c places a BEFORE c; bottom half places a AFTER c.
  moveProject(['a', 'd', 'b', 'c'], 'a', 'c', 'before');
  assert.deepEqual(desktopState().projectOrder, ['d', 'b', 'a', 'c']);
  moveProject(['d', 'b', 'a', 'c'], 'd', 'c', 'after');
  assert.deepEqual(desktopState().projectOrder, ['b', 'a', 'c', 'd']);
  // Machines obey the exact same edge placement and persistence.
  moveMachine(['m1', 'm2', 'm3'], 'm3', 'm1', 'after');
  assert.deepEqual(desktopState().machineOrder, ['m1', 'm3', 'm2']);
  assert.deepEqual(orderMachines([{ key: 'm1' }, { key: 'm2' }, { key: 'm3' }], desktopState().machineOrder).map(m => m.key), ['m1', 'm3', 'm2']);
  assert.deepEqual(loadDesktopState({ getItem: () => JSON.stringify({ machineOrder: ['m3', 'm1'] }) }).machineOrder, ['m3', 'm1']);
});

test('a new chat starts in the current CLI\'s folder, else the one with the newest conversation, else the first', () => {
  const group = groupOf([cc, ag, cx], cc);
  const sessions: Record<string, SessionInfo[]> = { cc: [chat('a', '2026-12-01T00:00:00.000Z')], ag: [chat('b', '2026-12-03T00:00:00.000Z')], cx: [] };
  const newest = (member: Workspace) => newestSession(sessions[member.id]);
  const pending = chat('pending');
  const source = Object.freeze([sessions.cc[0], sessions.ag[0], chat('another', sessions.ag[0].updatedAt)]);
  assert.equal(newestSession(source), sessions.ag[0], 'the first among equally recent conversations');
  assert.equal(newestSession([...source, pending]), pending, 'pending comes first');
  assert.equal(newestSession(undefined), undefined);
  assert.equal(draftMember(group, 'codex', newest).id, 'cx');
  assert.equal(draftMember(groupOf([cc, ag], cc), 'codex', newest).id, 'ag', 'no Codex folder: the newest conversation\'s');
  assert.equal(draftMember(groupOf([cc, ag], cc), 'codex', () => undefined).id, 'cc', 'no conversations: the first');
  assert.equal(draftMember(groupOf([cc, ag], cc), 'codex', member => member.id === 'cc' ? chat('new') : newest(member)).id, 'cc',
    'a new chat not written yet counts as the newest');
  assert.equal(editMember(group, 'agy').id, 'ag');
  assert.equal(editMember(groupOf([cc, cx], cc), 'agy').id, 'cc');
});

test('the group lists its members\' conversations together, newest first, paged and opened as one', () => {
  const rows = groupSessions([cc, ag, cx], member => ({ cc: [chat('c1', '2026-12-01T00:00:00.000Z'), chat('c2', '2026-12-04T00:00:00.000Z')],
    ag: [chat('a1', '2026-12-03T00:00:00.000Z')], cx: [chat('x1', '2026-12-02T00:00:00.000Z')] } as Record<string, SessionInfo[]>)[member.id]);
  assert.deepEqual(rows.map(row => `${row.workspace.id}:${row.session.id}`), ['cc:c2', 'ag:a1', 'cx:x1', 'cc:c1']);
  assert.equal(groupListed([cc, ag], {}, 5), 5);
  assert.equal(groupListed([cc, ag], { ag: 15 }, 5), 15);
  assert.equal(groupOpen([cc, ag], new Set(['ag'])), true);
  assert.equal(groupOpen([cc, ag], new Set()), false);
});

test('the layout: none until chosen (a new profile and one from before the choice), then kept', () => {
  assert.equal(loadDesktopState({ getItem: () => null }).sidebarLayout, undefined);
  assert.equal(loadDesktopState({ getItem: () => JSON.stringify({ sidebarAgent: 'agy', theme: 'dark' }) }).sidebarLayout, undefined);
  assert.equal(loadDesktopState({ getItem: () => JSON.stringify({ sidebarLayout: 'merged' }) }).sidebarLayout, 'merged');
  assert.equal(loadDesktopState({ getItem: () => JSON.stringify({ sidebarLayout: 'separate' }) }).sidebarLayout, 'separate');
  assert.equal(loadDesktopState({ getItem: () => JSON.stringify({ sidebarLayout: 'tabs' }) }).sidebarLayout, undefined);
});

test('reordering one CLI\'s folders keeps the others\' places in the project order', () => {
  assert.deepEqual(reorderedWithin(['cc', 'ag', 'cc2', 'cx'], ['cc', 'cc2'], ['cc2', 'cc']), ['cc2', 'ag', 'cc', 'cx']);
  assert.deepEqual(reorderedWithin(['ag'], ['cc', 'cc2'], ['cc2', 'cc']), ['ag', 'cc2', 'cc'], 'unranked ones after');
});
