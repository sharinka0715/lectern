// Renderer-only SSH contract test. All history/discovery/session IPC uses local
// synthetic records. No SSH process, remote input, or model request is allowed.
import assert from 'node:assert/strict';
import { _electron } from './fixtures/electron.mjs';
import { waitUntil } from './fixtures/loopback-ssh.mjs';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { closePane, openBeside } from './fixtures/split.mjs';

const root = await mkdtemp(path.join(tmpdir(), 'lectern-ssh-ui-'));
const resultDirectory = path.resolve('test-results', `ssh-ui-${Date.now()}`);
const diagnostics = path.join(resultDirectory, 'diagnostics');
await mkdir(resultDirectory, { recursive: true });
const env = { ...process.env, LECTERN_LOCALE: 'zh-CN', LECTERN_USER_DATA: path.join(root, 'profile'), LECTERN_LOG_DIR: diagnostics,
  LECTERN_TEST_SSH_CONTROL_ROOT: root };
delete env.ELECTRON_RUN_AS_NODE; delete env.LECTERN_DEV_URL;
const host = 'synthetic-ssh-alias';
const port = 2244;
const paths = ['/srv/projects/中文 team', '/srv/projects/service-b', '/srv/deleted-project'];
const ids = paths.map(() => randomUUID());
/** A folder of the SSH machine's history that only "Discover conversations" adds. */
const discovered = '/srv/projects/新发现的项目';
let app;
try {
  const executablePath = process.argv[2];
  app = await _electron.launch({ args: executablePath ? [] : ['.'], ...(executablePath && {executablePath:path.resolve(executablePath)}), env });
  const page = await app.firstWindow();
  page.setDefaultTimeout(20000);
  await page.getByRole('button', { name: '更多操作', exact: true }).waitFor();
  // Folders are added on a machine in the sidebar; the sidebar heading has no generic entry.
  assert.equal(await page.locator('.hs-head').getByRole('button', { name: '添加工作目录', exact: true }).count(), 0);
  await app.evaluate(({ ipcMain, BrowserWindow }, { paths, ids, host, port, discovered }) => {
    const fixture = globalThis.__sshUI = { paths, ids, discovered, scans: [], calls: [], scanFail: false, watchFail: false, failCwd: '', live: {}, current: undefined };
    const workspaces = event => event.sender.executeJavaScript('window.desktop.listWorkspaces()');
    const session = workspace => ({ id: fixture.ids[Math.max(0, fixture.paths.indexOf(workspace.cwd))], title: `远程历史 · ${workspace.name}`, path: `/home/remote/.claude/projects/synthetic/${workspace.id}.jsonl`,
      updatedAt: '2026-01-02T10:00:00Z', mapping: 'exact', status: fixture.live[workspace.id] ? 'idle' : 'history', paneId: fixture.live[workspace.id] ? '%42' : undefined });
    const snapshot = (workspace, sessionId) => ({ workspaceId: workspace.id, sessionId, paneId: fixture.live[workspace.id] ? '%42' : undefined,
      status: 'idle', navigationStatus: fixture.live[workspace.id] ? 'idle' : 'history', screen: 'Synthetic SSH Claude Code\n❯ ', viewport: 'Synthetic SSH Claude Code\n❯ ',
      messages: [{ id: `${sessionId}-assistant`, role: 'assistant', text: `远程历史正文：${workspace.cwd} · 中文 🧭`, tools: [], source: 'jsonl', status: 'complete' }] });
    const replace = (method, handler) => { ipcMain.removeHandler(`lectern:${method}`); ipcMain.handle(`lectern:${method}`, handler); };
    fixture.browses = [];
    replace('listWorkspaceDirectories', async (_event, target, requested, offset) => {
      fixture.browses.push({target, requested, offset});
      if (target.kind !== 'ssh' || target.host !== host || target.port !== port) throw new Error('浏览目标错误');
      if (requested === '~') return {path:'/srv', directories:['projects']};
      if (requested === '/srv/projects') return offset ? {path:requested, directories:['service-b']} : {path:requested, directories:['中文 team'], nextOffset:1};
      if (fixture.paths.includes(requested)) return {path:requested, directories:[]};
      throw new Error('这个目录不可访问');
    });
    fixture.creates = [];
    const creation = new Promise(resolve => { fixture.finishCreate = resolve; });
    replace('createWorkspaceDirectory', async (_event, target, parent, name) => {
      fixture.creates.push({target, parent, name});
      if (target.kind !== 'ssh' || target.host !== host || target.port !== port || parent !== '/srv/projects') throw new Error('创建目标错误');
      if (name === '中文 team') throw new Error('此名称已存在');
      await creation;
      return `${parent}/${name}`;
    });
    replace('resolveArtifactReferences', async () => []);
    // The startup connection check stays inside the fixture too.
    fixture.checks = [];
    replace('checkSshConnection', async (_event, target) => { fixture.checks.push(target); return { ok: true }; });
    fixture.master = 'none';
    fixture.connectionActions = [];
    replace('sshMasterState', async () => fixture.master);
    const publish = snapshot => BrowserWindow.getAllWindows()[0].webContents.send('lectern:snapshot', snapshot);
    replace('disconnectSsh', async (_event, target, confirmed) => {
      fixture.connectionActions.push({ target, confirmed });
      if (fixture.current?.terminalControl && !confirmed) return { terminal: true, input: false };
      fixture.master = 'disconnected';
      publish({ ...fixture.current, terminalControl: undefined, nativeInputReady: false, status: 'offline' });
      return fixture.master;
    });
    replace('connectSsh', async () => { fixture.master = 'private'; publish(fixture.current); return { ok: true }; });
    replace('setTerminalControl', async (_event, _id, _sid, enabled) => {
      const control = enabled ? { token: 'synthetic-terminal-control', paneId: '%42' } : undefined;
      fixture.current = { ...fixture.current, terminalControl: control };
      publish(fixture.current);
      return control;
    });
    // The machine's tmux / Claude Code check stays inside the fixture too: both are there.
    replace('checkHost', async () => ({ ok: true, tools: { system: 'Linux', distro: ['ubuntu'], managers: ['apt-get'], root: false,
      tmux: { path: '/usr/bin/tmux', version: 'tmux 3.4' }, claude: { path: '/home/dev/.local/bin/claude', version: '2.1.337 (Claude Code)' } } }));
    // New chats read the machine's model list; keep that inside the fixture too.
    replace('modelCatalog', async () => ({ status: 'failed', error: 'synthetic: no model list' }));
    // These are already-configured sessions on the synthetic target.
    replace('getConversationSettings', async () => ({ settingsFile: null }));
    replace('inspectConversationSettings', async () => ({ settingsFile: null, overrides: [] }));
    // The activity card reads the folder's git changes; the synthetic folder is no repository.
    fixture.gitReads = 0;
    replace('gitChanges', async () => { fixture.gitReads++; return { kind: 'none' }; });
    // Showing a conversation indexes its folder for @ completion; record it instead of scanning.
    fixture.prefetches = [];
    replace('prefetchFileIndex', async (_event, workspaceId) => { fixture.prefetches.push(workspaceId); });
    // Hovering a sidebar session starts its own reader in the main process.
    fixture.sessionPrefetches = [];
    replace('prefetchSession', async (_event, workspaceId, sessionId) => { fixture.sessionPrefetches.push({ workspaceId, sessionId }); });
    // Open tabs keep readers in the main process: none against the synthetic machines.
    replace('setOpenChats', async () => {});
    replace('discoverHistoryProjects', async (_event, target) => {
      fixture.scans.push(target);
      if (fixture.scanFail) throw new Error('Synthetic SSH: Permission denied (publickey).');
      // The SSH machine's history: the folders of this test, and one more found only by discovery.
      const found = [...fixture.paths.map((cwd, index) => ({ cwd, sessionCount: index === 0 ? 2 : 1, exists: index < 2, latestAt: '2026-01-02T10:00:00Z' })),
        { cwd: fixture.discovered, sessionCount: 3, exists: true, latestAt: '2026-01-03T10:00:00Z' }];
      return { projects: target.kind === 'ssh' ? found : [],
        scannedFiles: target.kind === 'ssh' ? 4 : 0, skippedFiles: 0, truncated: false, claudeDir: '/home/remote/.claude' };
    });
    replace('discover', async (event, workspaceId) => {
      const workspace = (await workspaces(event)).find(item => item.id === workspaceId);
      fixture.calls.push({ method: 'discover', workspaceId });
      if (workspace.cwd === fixture.failCwd) throw new Error('Synthetic SSH: Permission denied (publickey).');
      return { workspace, sessions: workspace.kind === 'ssh' ? [session(workspace)] : [], panes: [] };
    });
    replace('watchSession', async (event, workspaceId, sessionId) => {
      fixture.calls.push({ method: 'watch', workspaceId, sessionId });
      if (fixture.watchFail) throw new Error('Synthetic SSH: connection reset while reading history');
      const workspace = (await workspaces(event)).find(item => item.id === workspaceId);
      const next = snapshot(workspace, sessionId);
      fixture.current = next;
      return next;
    });
    fixture.resumeGates = new Map();
    replace('resumeSession', async (event, workspaceId, sessionId) => {
      fixture.calls.push({ method: 'resume', workspaceId });
      const gate = fixture.resumeGates.get(workspaceId);
      if (gate) {
        const error = await gate.promise;
        fixture.resumeGates.delete(workspaceId);
        if (error) throw new Error(error);
      }
      fixture.live[workspaceId] = true;
      const workspace = (await workspaces(event)).find(item => item.id === workspaceId);
      // Like the main process: the reader already showing it reads once more and pushes the live pane.
      fixture.current = snapshot(workspace, sessionId);
      event.sender.send('lectern:snapshot', fixture.current);
      return session(workspace);
    });
    for (const method of ['createSession', 'sendKey', 'getSessionSetting', 'setSessionSetting', 'respondDirectoryTrust'])
      replace(method, async () => { fixture.calls.push({ method }); throw new Error(`Unexpected synthetic test action: ${method}`); });
    fixture.sends = [];
    replace('sendMessage', async (_event, workspaceId, sessionId, text) => {
      if (fixture.master !== 'private' || text !== '测试断开后发送') throw new Error('Unexpected synthetic send');
      fixture.sends.push({ workspaceId, sessionId, text });
    });
    fixture.disconnect = () => BrowserWindow.getAllWindows()[0].webContents.send('lectern:snapshot', { ...fixture.current, status: 'offline', navigationStatus: 'unknown', error: 'Synthetic SSH: connection lost' });
  }, { paths, ids, host, port, discovered });

  const composer = page.getByRole('textbox', { name: '发送给 Claude 的消息', exact: true });
  await page.getByRole('button', { name: '更多操作', exact: true }).click();
  await page.getByRole('menuitem', { name: '添加 SSH 机器', exact: true }).click();
  const settings = page.getByRole('region', { name: '设置', exact: true });
  await settings.getByLabel('连接名称').fill('示例 SSH 机器');
  await settings.getByLabel('SSH 主机', { exact: true }).fill(host);
  await settings.getByLabel('端口', { exact: true }).fill('70000');
  await settings.getByRole('button', { name: '保存连接' }).click();
  assert.match(await settings.getByRole('alert').innerText(), /1–65535/);
  await settings.getByLabel('端口', { exact: true }).fill(String(port));
  await settings.getByRole('button', { name: '保存连接' }).click();
  const machine = page.getByRole('region', { name: '示例 SSH 机器', exact: true });
  await page.reload();
  await machine.getByText('尚未添加项目文件夹').waitFor();
  await machine.getByRole('button', { name: '收起机器 示例 SSH 机器' }).click();
  await machine.getByRole('button', { name: '展开机器 示例 SSH 机器' }).click();
  assert.deepEqual(await page.evaluate(() => window.desktop.listWorkspaces()), []);
  assert.deepEqual(await app.evaluate(() => [globalThis.__sshUI.scans, globalThis.__sshUI.calls]), [[], []], 'Saving, restoring and expanding a machine performs no discovery');
  assert.deepEqual(await app.evaluate(() => globalThis.__sshUI.browses), []);
  const addFolder = async (cwd, browse = false) => {
    await machine.getByRole('button', { name: '在 示例 SSH 机器 添加项目文件夹' }).click();
    const folder = page.getByRole('dialog', { name: '添加项目文件夹' });
    assert.equal(await folder.getByRole('button', { name: '发现此主机的会话' }).count(), 0);
    const input = folder.getByLabel('工作目录', { exact: true });
    if (browse) {
      await folder.getByRole('button', {name:'选择文件夹'}).click();
      const picker = page.getByRole('dialog', {name:'选择工作目录', exact:true});
      const navigate = name => picker.getByRole('button', {name, exact:true}).click();
      await navigate('projects');
      await navigate('显示更多文件夹');
      await picker.getByRole('button', {name:'service-b', exact:true}).waitFor();
      await picker.screenshot({path:path.join(resultDirectory, 'ssh-project-picker.png')});
      await navigate('中文 team');
      await picker.getByText('此目录没有子文件夹').waitFor();
      await navigate('上一级目录');
      await picker.getByRole('button', {name:'中文 team'}).waitFor();
      await page.keyboard.press('Escape');
      assert.equal(await input.inputValue(), '', '取消选择保留原路径');
      await input.fill('/missing');
      await folder.getByRole('button', {name:'选择文件夹'}).click();
      await picker.getByRole('alert').waitFor();
      assert.equal(await picker.getByRole('button', {name:'选择此目录'}).isDisabled(), true);
      assert.equal(await picker.getByRole('button', {name:'新建文件夹', exact:true}).isDisabled(), true);
      await navigate('主目录'); await navigate('projects'); await navigate('中文 team'); await navigate('选择此目录');
      assert.equal(await input.inputValue(), cwd);
      assert.equal(await folder.getByLabel('名称', {exact:true}).inputValue(), '');
    } else await input.fill(cwd);
    await folder.getByRole('button', { name: '添加目录', exact: true }).click();
    return folder;
  };
  for (const cwd of paths.slice(0, 2)) {
    const folder = await addFolder(cwd, cwd === paths[0]);
    await folder.waitFor({ state: 'detached' });
    await page.waitForFunction(cwd => document.querySelector('.message-assistant')?.textContent.includes(cwd), cwd);
  }
  let stored = await page.evaluate(() => window.desktop.listWorkspaces());
  assert.equal(stored.length, 2);
  assert.deepEqual(stored.map(w => w.name), paths.slice(0, 2).map(p => path.posix.basename(p)));
  assert.ok(stored.every(w => w.kind === 'ssh' && w.host === host && w.port === port && !w.claudeDir));
  assert.equal(await machine.locator('.workspace-row').count(), 2);
  assert.equal(await page.getByRole('region', { name: '本地', exact: true }).locator('.workspace-row').count(), 0);
  assert.equal(await composer.isDisabled(), true);
  const prefetchTarget = { workspaceId: stored[0].id, sessionId: ids[0] };
  await machine.locator(`.session-row[data-session-id="${prefetchTarget.sessionId}"]`).hover();
  await waitUntil(
    () => app.evaluate((_electron, target) => globalThis.__sshUI.sessionPrefetches.some(
      ({ workspaceId, sessionId }) => workspaceId === target.workspaceId && sessionId === target.sessionId), prefetchTarget),
    'Hovering a sidebar session should prefetch its history',
  );
  const folder = await addFolder(paths[0]);
  await folder.getByRole('alert').waitFor();
  await folder.getByRole('button', { name: '取消', exact: true }).click();
  assert.deepEqual(await app.evaluate(() => globalThis.__sshUI.scans), []);
  await page.screenshot({ path: path.join(resultDirectory, 'machine-tree.png') });
  // Discover conversations: first the machine, this computer or the SSH one (its check passed); nothing is read before.
  await page.getByRole('button', { name: '更多操作', exact: true }).click();
  await page.getByRole('menuitem', { name: '发现会话', exact: true }).click();
  const importer = page.getByRole('dialog', { name: '发现会话', exact: true });
  const machines = importer.getByRole('list', { name: '可发现会话的机器' });
  await machines.locator('.discover-machine[data-state="ok"]').waitFor();
  assert.deepEqual(await machines.locator('.discover-machine-text strong').allInnerTexts(), ['本机', '示例 SSH 机器']);
  assert.deepEqual(await app.evaluate(() => globalThis.__sshUI.scans), [], 'no scan before a machine is chosen');
  await importer.screenshot({ path: path.join(resultDirectory, 'discover-machines.png') });
  await machines.locator('.discover-machine[data-machine="local"]').click();
  await importer.locator('.history-scan-empty').waitFor();
  assert.equal((await app.evaluate(() => globalThis.__sshUI.scans.at(-1))).kind, 'local');
  assert.equal(await importer.locator('[data-history-host]').count(), 0, 'this computer');
  // Another machine: the SSH one's history, the folders added already marked so; closed without adding.
  await importer.getByRole('button', { name: '换一台机器', exact: true }).click();
  await machines.locator('.discover-machine[data-state="ok"]').click();
  await importer.locator(`.history-project-row[data-cwd="${discovered}"]`).waitFor();
  assert.deepEqual(await app.evaluate(() => globalThis.__sshUI.scans.at(-1)), { kind: 'ssh', host, port });
  assert.equal(await importer.locator('[data-history-host]').getAttribute('data-history-host'), host);
  assert.deepEqual(await importer.locator('.history-project-row').evaluateAll(rows => rows.map(row => [row.dataset.cwd, row.dataset.imported, row.dataset.exists])),
    [[paths[0], 'true', 'true'], [paths[1], 'true', 'true'], [paths[2], 'false', 'false'], [discovered, 'false', 'true']]);
  await importer.screenshot({ path: path.join(resultDirectory, 'discover-remote.png') });
  await importer.getByRole('button', { name: '关闭历史发现', exact: true }).click();

  await machine.locator(`.session-row[data-session-id="${ids[0]}"]`).click();
  await page.waitForFunction(() => document.querySelector('.message-assistant')?.textContent.includes('中文 team'));
  await app.evaluate(() => { globalThis.__sshUI.watchFail = true; });
  await page.locator(`.session-row[data-session-id="${ids[1]}"]`).click();
  await page.locator('.error-banner').waitFor();
  assert.match(await page.locator('.error-banner').innerText(), /connection reset/);
  assert.equal(await composer.isDisabled(), true);
  await app.evaluate(() => { globalThis.__sshUI.watchFail = false; });
  await page.locator('.error-banner').getByRole('button', { name: '重试', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('.message-assistant')?.textContent.includes('service-b'));

  const [first, second] = stored;
  const holdResumes = (...workspaceIds) => app.evaluate((_electron, workspaceIds) => {
    const { resumeGates } = globalThis.__sshUI;
    for (const id of workspaceIds) {
      let finish;
      const promise = new Promise(resolve => { finish = resolve; });
      resumeGates.set(id, { promise, finish });
    }
  }, workspaceIds);
  // Control two slow resumes independently, including the older request finishing first.
  await holdResumes(first.id, second.id);
  const resume = page.getByRole('button', { name: '续接会话', exact: true });
  const openConversation = async (index) => {
    await machine.locator(`.session-row[data-session-id="${ids[index]}"]`).click();
    await page.locator('.message-assistant').filter({ hasText: paths[index] }).waitFor();
  };
  await openConversation(0);
  await resume.click();
  await resume.locator('.rotating').waitFor();
  await openConversation(1);
  assert.equal(await resume.isEnabled(), true, 'Another history can be resumed while the first request is pending');
  assert.equal(await resume.locator('.rotating').count(), 0, 'Another history never inherits the first spinner');
  await resume.click();
  await resume.locator('.rotating').waitFor();
  await openConversation(0);
  await resume.locator('.rotating').waitFor();
  await openConversation(1);
  await app.evaluate((_electron, id) => { globalThis.__sshUI.resumeGates.get(id).finish(); }, first.id);
  await page.waitForFunction(id => document.querySelector(`.session-row[data-session-id="${id}"]`)?.dataset.sessionLive === 'true', ids[0]);
  assert.equal(await resume.isDisabled(), true, 'Finishing the first request leaves the second pending');
  assert.equal(await resume.locator('.rotating').count(), 1);
  await openConversation(0);
  await page.waitForFunction(() => !document.querySelector('textarea')?.matches(':disabled, [aria-disabled="true"]'));
  assert.equal(await resume.count(), 0, 'A live conversation stays usable during another resume');
  await openConversation(1);
  await resume.locator('.rotating').waitFor();
  await app.evaluate((_electron, id) => { globalThis.__sshUI.resumeGates.get(id).finish('Synthetic resume failure'); }, second.id);
  await page.locator('.error-banner').getByText('Synthetic resume failure', { exact: false }).waitFor();
  assert.equal(await resume.isEnabled(), true, 'The failed resume can be retried');

  // The right-hand chat becomes the primary view when the left pane closes.
  await openConversation(0);
  await openBeside(page);
  const primary = page.locator('.desk-pane[data-view="primary"]');
  const secondary = page.locator('.desk-pane[data-view="secondary"]');
  const secondaryResume = secondary.getByRole('button', { name: '续接会话', exact: true });
  const promotedResume = primary.getByRole('button', { name: '续接会话', exact: true });
  await secondary.locator('.message-assistant').filter({ hasText: paths[1] }).waitFor();
  await holdResumes(second.id);
  await secondaryResume.click();
  await secondaryResume.locator('.rotating').waitFor();
  await closePane(page, 'primary');
  await secondary.waitFor({ state: 'detached' });
  await primary.locator('.message-assistant').filter({ hasText: paths[1] }).waitFor();
  await promotedResume.locator('.rotating').waitFor();
  await app.evaluate((_electron, id) => { globalThis.__sshUI.resumeGates.get(id).finish('Synthetic moved resume failure'); }, second.id);
  await promotedResume.locator('.rotating').waitFor({ state: 'detached' });
  assert.equal(await promotedResume.isEnabled(), true, 'A failed resume releases the button in the surviving pane');
  assert.match(await primary.locator('.error-banner').allTextContents().then(lines => lines.join(' ')),
    /Synthetic moved resume failure/, 'The failure belongs to the conversation shown in the surviving pane');
  await page.screenshot({ path: path.join(resultDirectory, 'moved-resume-error.png') });
  await openConversation(0);
  assert.equal(await primary.locator('.error-banner').count(), 0, 'The failure does not follow a pane to another conversation');

  // Reopening the saved conversation can fail before it can be resumed again.
  await app.evaluate(() => { globalThis.__sshUI.watchFail = true; });
  await machine.locator(`.session-row[data-session-id="${ids[1]}"]`).click();
  const readError = primary.locator('.error-banner').filter({ hasText: 'connection reset while reading history' });
  await readError.waitFor();
  const resumeCount = () => app.evaluate(() => globalThis.__sshUI.calls.filter(call => call.method === 'resume').length);
  const resumesBeforeReadRetry = await resumeCount();
  await app.evaluate(() => { globalThis.__sshUI.watchFail = false; });
  await readError.getByRole('button', { name: '重试', exact: true }).click();
  await primary.locator('.message-assistant').filter({ hasText: paths[1] }).waitFor();
  assert.equal(await resumeCount(), resumesBeforeReadRetry, 'Retrying the history read does not resume the conversation');

  const movedError = primary.locator('.error-banner').filter({ hasText: 'Synthetic moved resume failure' });
  await movedError.getByRole('button', { name: '重试', exact: true }).click();
  await promotedResume.waitFor({ state: 'detached' });
  await page.waitForFunction(() => document.querySelector('.desk-pane[data-view="primary"] textarea')?.matches(':disabled, [aria-disabled="true"]') === false);
  assert.equal(await primary.locator('.error-banner').count(), 0, 'Retry clears the failure and reopens the composer');

  // The machine's own folder dialog browses that machine.
  const browsed = await app.evaluate(() => globalThis.__sshUI.browses.at(-1).target);
  assert.deepEqual(browsed, { kind: 'ssh', host, port });
  await app.evaluate(() => { globalThis.__sshUI.failCwd = '/srv/inaccessible'; });
  await addFolder('/srv/inaccessible');
  await page.locator('.error-banner').waitFor();
  assert.match(await page.locator('.error-banner').innerText(), /Permission denied/);
  assert.equal(await composer.isDisabled(), true);
  await page.screenshot({ path: path.join(resultDirectory, 'ssh-connection-error.png') });
  await app.evaluate(() => { globalThis.__sshUI.failCwd = ''; });
  await page.locator('.error-banner').getByRole('button', { name: '重试', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('.message-assistant')?.textContent.includes('/srv/inaccessible'));
  assert.equal(await page.locator('.error-banner').count(), 0);
  const watchesBeforeResume = await app.evaluate(() => globalThis.__sshUI.calls.filter(call => call.method === 'watch').length);
  await page.getByRole('button', { name: '续接会话', exact: true }).click();
  await page.waitForFunction(() => !document.querySelector('textarea')?.matches(':disabled, [aria-disabled="true"]'));
  assert.equal(await page.locator('.message-assistant').count(), 1);
  assert.equal(await app.evaluate(() => globalThis.__sshUI.calls.filter(call => call.method === 'watch').length), watchesBeforeResume,
    'Resume keeps the loaded history instead of opening the conversation again');
  await app.evaluate(() => globalThis.__sshUI.disconnect());
  await page.locator('.error-banner').waitFor();
  assert.equal(await composer.isDisabled(), true);
  await page.getByTitle('查看终端原屏').click();
  await page.locator('.terminal-panel[data-readonly="true"]').waitFor();
  assert.equal(await page.locator('.terminal-keybar').count(), 0);
  await page.locator('.error-banner').getByRole('button', { name: '重试', exact: true }).click();
  await page.waitForFunction(() => !document.querySelector('textarea')?.matches(':disabled, [aria-disabled="true"]'));

  if (process.platform !== 'win32') {
    const openMachineMenu = () => machine.locator('.machine-heading').click({ button: 'right' });
    const disconnect = page.getByRole('menuitem', { name: '断开 SSH 连接', exact: false });
    await openMachineMenu();
    await disconnect.getByText('这台机器没有 Lectern 自己的 SSH 连接。').waitFor();
    assert.equal(await disconnect.isDisabled(), true);
    await page.keyboard.press('Escape');
    await app.evaluate(() => { globalThis.__sshUI.master = 'private'; });
    const panel = page.locator('.terminal-panel');
    if (!await panel.isVisible()) await page.getByTitle('查看终端原屏').click();
    await panel.getByRole('button', { name: '接管终端', exact: true }).click();
    await page.locator('.terminal-panel[data-terminal-control="true"]').waitFor();
    await openMachineMenu();
    await disconnect.click();
    const confirm = page.getByRole('dialog', { name: '断开 示例 SSH 机器 的 SSH 连接？', exact: true });
    await confirm.getByText('断开会结束 Lectern 的终端接管。', { exact: true }).waitFor();
    await confirm.getByText('远端 tmux 和 Claude Code 会继续运行。', { exact: true }).waitFor();
    await confirm.getByRole('button', { name: '取消', exact: true }).click();
    assert.equal(await panel.getAttribute('data-terminal-control'), 'true');
    await openMachineMenu();
    await disconnect.click();
    await confirm.getByRole('button', { name: '断开', exact: true }).click();
    await machine.getByText('已断开', { exact: true }).waitFor();
    await page.locator('.terminal-panel[data-readonly="true"]').waitFor();
    assert.deepEqual(await app.evaluate(() => globalThis.__sshUI.connectionActions), [
      { target: { host, port }, confirmed: false }, { target: { host, port }, confirmed: false }, { target: { host, port }, confirmed: true },
    ]);
    await app.evaluate(() => { globalThis.__sshUI.current.terminalControl = undefined; });
    await openMachineMenu();
    await page.getByRole('menuitem', { name: '连接', exact: true }).click();
    await machine.getByText('已断开', { exact: true }).waitFor({ state: 'detached' });
    await page.waitForFunction(() => !document.querySelector('textarea')?.matches(':disabled, [aria-disabled="true"]'));
    const disconnectDirectly = async () => {
      await openMachineMenu();
      await disconnect.click();
      await machine.getByText('已断开', { exact: true }).waitFor();
      assert.equal(await confirm.count(), 0);
    };
    await disconnectDirectly();
    await machine.locator(`.session-row[data-workspace-id="${first.id}"][data-session-id="${ids[0]}"]`).click();
    await machine.getByText('已断开', { exact: true }).waitFor({ state: 'detached' });
    await page.locator('.message-assistant').filter({ hasText: paths[0] }).waitFor();
    await disconnectDirectly();
    await composer.fill('测试断开后发送');
    await composer.press('Enter');
    await machine.getByText('已断开', { exact: true }).waitFor({ state: 'detached' });
    await page.waitForFunction(() => document.querySelector('.composer textarea')?.value === '');
    assert.deepEqual(await app.evaluate(() => globalThis.__sshUI.sends), [
      { workspaceId: first.id, sessionId: ids[0], text: '测试断开后发送' },
    ]);
  }

  // Create one subfolder on the browsed machine, then explicitly add it to Lectern.
  const parent = '/srv/projects', newName = "示例 'draft'", newPath = `${parent}/${newName}`;
  const readWorkspaces = () => page.evaluate(() => window.desktop.listWorkspaces());
  const beforeCreate = await readWorkspaces();
  await machine.getByRole('button', { name: '在 示例 SSH 机器 添加项目文件夹' }).click();
  const addProject = page.getByRole('dialog', { name: '添加项目文件夹', exact: true });
  const cwdInput = addProject.getByLabel('工作目录', { exact: true });
  await cwdInput.fill(parent);
  await addProject.getByRole('button', { name: '选择文件夹', exact: true }).click();
  const picker = page.getByRole('dialog', { name: '选择工作目录', exact: true });
  const newFolder = picker.getByRole('button', { name: '新建文件夹', exact: true });
  const create = picker.locator('.directory-picker-create');
  const name = create.getByRole('textbox', { name: '文件夹名称', exact: true });
  const createAndSelect = create.getByRole('button', { name: '创建并选择', exact: true });
  await newFolder.click();
  await name.fill(newName);
  await createAndSelect.and(create.locator('button:enabled')).waitFor();
  await picker.screenshot({ path: path.join(resultDirectory, 'ssh-project-create-folder.png'), animations: 'disabled' });
  await create.getByRole('button', { name: '取消', exact: true }).click();
  await name.waitFor({ state: 'detached' });
  assert.deepEqual(await app.evaluate(() => globalThis.__sshUI.creates), []);
  await newFolder.click();
  await name.fill('中文 team');
  await createAndSelect.click();
  const createError = create.getByRole('alert');
  await createError.waitFor();
  assert.equal(await createError.innerText(), '此名称已存在');
  assert.equal(await name.inputValue(), '中文 team');
  assert.deepEqual(await readWorkspaces(), beforeCreate);
  await name.fill(newName);
  await createAndSelect.click();
  const closePicker = picker.getByRole('button', { name: '关闭目录选择器', exact: true });
  await closePicker.and(picker.locator('button:disabled')).waitFor();
  await page.keyboard.press('Escape');
  assert.equal(await picker.isVisible(), true);
  await app.evaluate(() => { globalThis.__sshUI.finishCreate(); });
  await picker.waitFor({ state: 'detached' });
  assert.equal(await cwdInput.inputValue(), newPath);
  assert.deepEqual(await readWorkspaces(), beforeCreate, 'Choosing the newly created folder does not add a workspace');
  assert.deepEqual(await app.evaluate(() => globalThis.__sshUI.creates), ['中文 team', newName].map(name => ({ target: { kind: 'ssh', host, port }, parent, name })));
  await addProject.getByRole('button', { name: '添加目录', exact: true }).click();
  await addProject.waitFor({ state: 'detached' });
  assert.ok((await readWorkspaces()).some(workspace => workspace.cwd === newPath && workspace.name === newName && workspace.host === host && workspace.port === port));

  // A local folder is added on the local machine, like any other.
  if (process.platform !== 'win32') {
    await page.getByRole('button', { name: '在 本地 添加项目文件夹', exact: true }).click();
    const local = page.getByRole('dialog', { name: '添加项目文件夹' });
    await local.getByLabel('名称', { exact: true }).fill('Local form fixture');
    await local.getByLabel('工作目录', { exact: true }).fill(root);
    await local.getByRole('button', { name: '添加目录', exact: true }).click();
    await local.waitFor({ state: 'detached' });
    stored = await page.evaluate(() => window.desktop.listWorkspaces());
    assert.ok(stored.some(workspace => workspace.name === 'Local form fixture' && workspace.kind === 'local' && workspace.port === undefined));
  }
  // From the SSH machine's own menu: straight to its history (it is connected); the new folder added on it.
  await machine.locator('.machine-heading').click({ button: 'right' });
  await page.getByRole('menuitem', { name: '发现这台机器上的会话', exact: true }).click();
  const remoteImporter = page.getByRole('dialog', { name: '发现会话', exact: true });
  await remoteImporter.locator(`.history-project-row[data-cwd="${discovered}"]`).waitFor();
  assert.equal(await remoteImporter.getByRole('list', { name: '可发现会话的机器' }).count(), 0, 'no machine step');
  assert.equal(await remoteImporter.locator('[data-history-host]').getAttribute('data-history-host'), host);
  await remoteImporter.getByRole('button', { name: '添加所选历史目录', exact: true }).click();
  await remoteImporter.waitFor({ state: 'detached' });
  const added = (await page.evaluate(() => window.desktop.listWorkspaces())).filter(workspace => workspace.cwd === discovered);
  assert.deepEqual(added.map(({ kind, host, port, name }) => ({ kind, host, port, name })), [{ kind: 'ssh', host, port, name: '新发现的项目' }]);
  await machine.locator('.workspace-row').filter({ hasText: '新发现的项目' }).first().waitFor();
  const fixture = await app.evaluate(() => ({ calls: globalThis.__sshUI.calls, scans: globalThis.__sshUI.scans, prefetches: globalThis.__sshUI.prefetches }));
  assert.equal(fixture.calls.filter(call => call.method === 'resume').length, 5);
  const watched = new Set(fixture.calls.filter(call => call.method === 'watch').map(call => call.workspaceId));
  assert.ok([...watched].every(id => fixture.prefetches.includes(id)), 'every opened SSH conversation indexes its folder for @');
  assert.ok(fixture.calls.every(call => ['discover', 'watch', 'resume'].includes(call.method)));
  await app.close(); app = undefined;
  const events = (await Promise.all((await readdir(diagnostics)).filter(name => name.endsWith('.jsonl')).map(name => readFile(path.join(diagnostics, name), 'utf8'))))
    .join('\n').split('\n').filter(Boolean).map(line => JSON.parse(line));
  const commands = events.filter(event => event.event.startsWith('transport.command')).map(({ event, context, data }) => JSON.stringify({
    event, commandTag: context?.commandTag, workspaceId: context?.workspaceId, script: data?.script, traceId: context?.traceId,
  }));
  assert.equal(commands.length, 0, `This UI test must never launch SSH or any native backend command\n${commands.join('\n')}`);
  const report = { success: true, scope: 'renderer SSH workflow only; local synthetic IPC', manualFolderScope: true, noScanOnMachineRegistration: true, configInheritancePreserved: true, noDuplicateFolders: true, createRemoteFolder: true,
 initialConnectionErrorsVisible: true, watchErrorsRetriable: true, movedResumeErrorRetriable: true, readonlyTerminal: true, noNativeCommandsOrModelRequests: true, scans: fixture.scans.length };
  await writeFile(path.join(resultDirectory, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify({ ...report, resultDirectory }));
} catch (error) {
  if (app) await (await app.firstWindow()).screenshot({ path: path.join(resultDirectory, 'failure.png') }).catch(() => {});
  throw error;
} finally { await app?.close(); await rm(root, { recursive: true, force: true }); }
