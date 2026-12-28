import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeMenu, type MenuAction, type MenuEntry } from '../src/renderer/ContextMenu';
import { folderMenu, machineMenu, revealLabel, sessionMenu, type SidebarMenuActions } from '../src/renderer/sidebar-menus';
import { fileTreeMenu } from '../src/renderer/file-tree-menu';
import { fileEntries, toolCommand, toolMenu } from '../src/renderer/message-menus';
import { editMenuItems } from '../src/main/edit-menu';
import { archiveKey, archiveSession, desktopState, forgetProject, loadDesktopState, restoreSessions } from '../src/renderer/desktop-state';
import type { SessionInfo, Workspace } from '../src/shared/types';
import type { WorkspaceMachine } from '../src/renderer/workspace-machines';

const labels = (entries: MenuEntry[]) => normalizeMenu(entries).map(entry => entry === 'separator' ? '—' : entry.label);
const item = (entries: MenuEntry[], label: string) => entries.find((entry): entry is MenuAction => entry !== 'separator' && entry.label === label)!;
const noop = () => {};
const actions = (patch: Partial<SidebarMenuActions> = {}): SidebarMenuActions => ({
  platform: 'darwin', demo: false, busy: false, connections: [], agent: 'claude', addFolder: noop, login: noop, editConnections: noop, importHistory: noop,
  newSession: noop, refresh: noop, scanHistory: noop, editWorkspace: noop, saveWorkspace: async () => {}, removeWorkspace: async () => {},
  open: noop, openBeside: noop, reload: noop, archiveSession: noop, editConversationSettings: noop, ...patch,
});

test('menus drop empty entries and leading, doubled or trailing separators', () => {
  const a = { label: 'A', onSelect: noop }, b = { label: 'B', onSelect: noop };
  assert.deepEqual(normalizeMenu(['separator', a, false, 'separator', null, 'separator', b, undefined, 'separator']), [a, 'separator', b]);
  assert.deepEqual(normalizeMenu(['separator', false]), []);
});

test('machine menus offer disconnect and reconnect according to the SSH master state', () => {
  const ssh: WorkspaceMachine = { key: 'k', name: 'gpu-box', endpoint: { kind: 'ssh', host: 'gpu-box' }, folders: [] };
  assert.deepEqual(labels(machineMenu(ssh, actions(), 'private')), ['添加项目文件夹', '登录这台机器', '断开 SSH 连接', '发现这台机器上的会话', '—', '重命名…', '复制主机地址', '编辑 SSH 连接…', '—', '移除这台机器…']);
  assert.equal(item(machineMenu(ssh, actions(), 'private'), '断开 SSH 连接').disabled, false);
  assert.equal(item(machineMenu(ssh, actions(), 'user'), '断开 SSH 连接').disabled, true);
  assert.match(item(machineMenu(ssh, actions(), 'user'), '断开 SSH 连接').hint!, /自己的 SSH 连接/);
  assert.equal(item(machineMenu(ssh, actions(), 'none'), '断开 SSH 连接').disabled, true);
  assert.ok(labels(machineMenu(ssh, actions(), 'disconnected')).includes('连接'));
  const local: WorkspaceMachine = { key: 'local', name: '本地', endpoint: { kind: 'local' }, folders: [] };
  assert.deepEqual(labels(machineMenu(local, actions())), ['添加项目文件夹', '发现这台机器上的会话']);
  assert.equal(item(machineMenu(ssh, actions({ demo: true })), '移除这台机器…').disabled, true);
});

test('folder menus offer scanning only for unscanned folders and reveal only local folders', () => {
  const local: Workspace = { id: 'w', name: 'proj', kind: 'local', cwd: '/Users/me/proj' };
  const remote: Workspace = { id: 'r', name: 'remote', kind: 'ssh', host: 'box', cwd: '/srv/x', historyScan: false };
  const localLabels = labels(folderMenu(local, true, { ...actions(), toggle: noop }));
  assert.ok(localLabels.includes('在访达中显示') && !localLabels.includes('扫描所有对话') && localLabels.includes('收起'));
  const remoteLabels = labels(folderMenu(remote, false, { ...actions({ platform: 'linux' }), toggle: noop }));
  assert.ok(remoteLabels.includes('扫描所有对话') && remoteLabels.includes('复制主机与路径') && remoteLabels.includes('展开'));
  assert.ok(!remoteLabels.some(label => label.includes('显示')));
  assert.equal(revealLabel('win32'), '在资源管理器中显示');
  assert.equal(item(folderMenu(local, true, { ...actions({ busy: true }), toggle: noop }), '新建对话').disabled, true);
});

test('session menus: a stopped conversation can be archived; a running one cannot', async () => {
  const workspace: Workspace = { id: 'w', name: 'proj', kind: 'ssh', host: 'box', cwd: "/srv/my proj's" };
  const saved: SessionInfo = { id: '11111111-2222-4333-8444-555555555555', title: '修复登录', path: '/h/.claude/projects/x/1.jsonl', mapping: 'exact' };
  let renamed = false;
  const menu = sessionMenu(workspace, saved, { ...actions(), rename: () => { renamed = true; } });
  assert.deepEqual(labels(menu), ['打开', '重新加载对话', '标记为未读', '置顶对话', '—', '重命名…', '自定义配置文件…', '复制标题', '复制会话 ID', '复制续接命令', '—', '归档对话']);
  const withWindow = sessionMenu(workspace, saved, { ...actions({ openInNewWindow: noop }), rename: noop });
  assert.ok(labels(withWindow).includes('在新窗口打开'));
  item(menu, '重命名…').onSelect();
  assert.equal(renamed, true);
  let archived = '';
  const archiving = sessionMenu(workspace, saved, { ...actions({ archiveSession: (_w, chat) => { archived = chat.id; } }), rename: noop });
  assert.equal(item(archiving, '归档对话').disabled, false);
  item(archiving, '归档对话').onSelect();
  assert.equal(archived, saved.id, 'archiving needs no confirmation: it is restorable');
  const running = sessionMenu(workspace, { ...saved, paneId: '%3' }, { ...actions(), rename: noop }, true);
  assert.ok(labels(running).includes('标记为已读'));
  // Reloading reads it afresh, running or not, for Claude Code and Antigravity CLI alike.
  for (const agent of [undefined, 'agy'] as const) {
    const reloaded: string[] = [];
    const reloading = sessionMenu({ ...workspace, ...(agent && { agent }) }, { ...saved, paneId: '%3' }, { ...actions({ reload: (w, id) => { reloaded.push(`${w.id}/${id}`); } }), rename: noop });
    assert.equal(item(reloading, '重新加载对话').disabled, undefined);
    item(reloading, '重新加载对话').onSelect();
    assert.deepEqual(reloaded, [`w/${saved.id}`]);
  }
  assert.equal(item(running, '归档对话').disabled, true);
  assert.equal(item(running, '归档对话').hint, '运行中');
});

test('tool menus copy the Bash command separately from the full input and output', () => {
  const tool = { id: 't', name: 'Bash', input: JSON.stringify({ command: 'ls -la', description: 'list' }), result: 'total 0' };
  assert.equal(toolCommand(tool), 'ls -la');
  assert.equal(toolCommand({ ...tool, input: 'not json' }), undefined);
  const element = { contains: () => false } as unknown as Element;
  const entries = toolMenu({ currentTarget: element, target: null }, tool, { open: false, toggle: noop, onOpenPath: noop });
  assert.deepEqual(labels(entries), ['展开详情', '—', '复制命令', '复制完整输入', '复制输出']);
  assert.deepEqual(labels(fileEntries('/a/b.ts', noop, 'w')), ['预览文件', '复制文件路径', '下载并打开', '另存为…']);
  assert.deepEqual(labels(fileEntries(undefined, noop)), []);
});

test('file tree menus reveal local files and folders in the system file manager and download remote files', () => {
  const file = { kind: 'file' as const, name: 'app.ts', path: 'src/app.ts' };
  const dir = { kind: 'directory' as const, name: 'src', path: 'src' };
  const revealed: string[] = [], downloaded: string[] = [], openedExt: string[] = [];
  const base = {
    workspaceId: 'w', open: false, onToggle: noop, onOpen: noop, onCopy: noop,
    onReveal: (id: string, p: string) => { revealed.push(`${id}:${p}`); },
    onOpenExternal: (id: string, p: string) => { openedExt.push(`${id}:${p}`); },
    onDownload: (id: string, p: string, mode?: string) => { downloaded.push(`${id}:${p}:${mode ?? 'open'}`); },
  };
  const macFile = fileTreeMenu(file, { ...base, local: true, platform: 'darwin' });
  assert.deepEqual(labels(macFile), ['预览', '保持打开', '在另一组打开', '—', '复制路径', '复制名称', '用默认应用打开', '在访达中显示']);
  item(macFile, '用默认应用打开').onSelect();
  item(macFile, '在访达中显示').onSelect();
  const winDir = fileTreeMenu(dir, { ...base, local: true, platform: 'win32' });
  assert.deepEqual(labels(winDir), ['展开', '—', '复制路径', '复制名称', '在资源管理器中显示']);
  item(winDir, '在资源管理器中显示').onSelect();
  const linuxFile = fileTreeMenu(file, { ...base, local: true, platform: 'linux', demo: true });
  assert.ok(labels(linuxFile).includes('在文件管理器中显示') && !labels(linuxFile).includes('下载并打开'));
  assert.equal(item(linuxFile, '在文件管理器中显示').disabled, true);
  assert.deepEqual(revealed, ['w:src/app.ts', 'w:src']);
  assert.deepEqual(openedExt, ['w:src/app.ts']);
  const sshFile = fileTreeMenu(file, { ...base, local: false, platform: 'darwin' });
  assert.deepEqual(labels(sshFile), ['预览', '保持打开', '在另一组打开', '—', '复制路径', '复制名称', '下载并打开', '另存为…']);
  item(sshFile, '下载并打开').onSelect();
  item(sshFile, '另存为…').onSelect();
  assert.deepEqual(downloaded, ['w:src/app.ts:open', 'w:src/app.ts:saveAs']);
  const sshDir = fileTreeMenu(dir, { ...base, local: false, platform: 'darwin' });
  assert.deepEqual(labels(sshDir), ['展开', '—', '复制路径', '复制名称']);
  const openedVsCode: string[] = [];
  const vsBase = { ...base, vscode: true, onOpenInVsCode: (id: string, p: string, k: string) => { openedVsCode.push(`${id}:${k}:${p}`); } };
  const sshDirVs = fileTreeMenu(dir, { ...vsBase, local: false, platform: 'darwin' });
  assert.deepEqual(labels(sshDirVs), ['展开', '—', '复制路径', '复制名称', '在 VS Code 中打开']);
  item(sshDirVs, '在 VS Code 中打开').onSelect();
  const localFileVs = fileTreeMenu(file, { ...vsBase, local: true, platform: 'linux' });
  assert.ok(labels(localFileVs).includes('在 VS Code 中打开'));
  item(localFileVs, '在 VS Code 中打开').onSelect();
  assert.deepEqual(openedVsCode, ['w:directory:src', 'w:file:src/app.ts']);
});

test('text fields get the native edit menu; selected text gets copy; elsewhere nothing', () => {
  const flags = { canUndo: true, canRedo: false, canCut: true, canCopy: true, canPaste: true, canSelectAll: true, canDelete: true, canEditRichly: false };
  const roles = (items: ReturnType<typeof editMenuItems>) => items.map(entry => entry.type === 'separator' ? '—' : entry.role);
  assert.deepEqual(roles(editMenuItems({ isEditable: true, selectionText: '', editFlags: flags })), ['undo', 'redo', '—', 'cut', 'copy', 'paste', '—', 'selectAll']);
  assert.equal(editMenuItems({ isEditable: true, selectionText: '', editFlags: flags })[1].enabled, false);
  assert.deepEqual(roles(editMenuItems({ isEditable: false, selectionText: ' hi ', editFlags: flags })), ['copy', '—', 'selectAll']);
  assert.deepEqual(editMenuItems({ isEditable: false, selectionText: '  ', editFlags: flags }), []);
});

test('archiving keeps one entry per conversation, restores by key and is dropped with its folder', () => {
  const store = new Map<string, string>();
  (globalThis as any).localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); } };
  const state = () => desktopState().archivedSessions.map(a => `${a.workspaceId}/${a.sessionId}/${a.title}`);
  archiveSession({ workspaceId: 'w1', sessionId: 's1', title: 'A' });
  archiveSession({ workspaceId: 'w1', sessionId: 's1', title: 'A renamed' });
  archiveSession({ workspaceId: 'w2', sessionId: 's2', title: 'B' });
  assert.deepEqual(state(), ['w1/s1/A renamed', 'w2/s2/B']);
  assert.deepEqual(loadDesktopState({ getItem: key => store.get(key) ?? null }).archivedSessions.map(a => a.sessionId), ['s1', 's2'], 'persisted');
  restoreSessions([archiveKey('w1', 's1')]);
  assert.deepEqual(state(), ['w2/s2/B']);
  forgetProject('w2');
  assert.deepEqual(state(), []);
  assert.deepEqual(loadDesktopState({ getItem: () => JSON.stringify({ archivedSessions: [{ workspaceId: 1 }, null, { workspaceId: 'w', sessionId: 's', title: 't', archivedAt: 'x' }] }) }).archivedSessions.length, 1);
});
