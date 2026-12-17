// node scripts/time-zone-e2e.mjs [packaged-executable]
// The time zone of the 7d reset and of replies' end times (Settings › Appearance): this computer's, each machine's own,
// or a UTC offset. With each machine's own, a conversation on this computer shows this computer's zone and one on an
// SSH machine that machine's system zone, as its host check read it: each split pane by its own conversation. Every
// target IPC is replaced inside the app (no SSH process, no tmux, no model request); the SSH machines report Asia/Kolkata
// (+5:30), only an offset (+0545: Intl in the window takes "+05:45" as a zone), and nothing (this computer's zone, said so).
// Screenshots: test-results/time-zone-menu.png, time-zone-hover-machine.png, time-zone-split.png.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron } from './fixtures/electron.mjs';

const root = await mkdtemp(path.join(tmpdir(), 'lectern-time-zone-'));
const results = path.resolve('test-results');
await mkdir(results, { recursive: true });
const env = { ...process.env, LECTERN_LOCALE: 'zh-CN', LECTERN_USER_DATA: path.join(root, 'profile'), LECTERN_LOG_DIR: path.join(root, 'logs'),
  LECTERN_TEST_SSH_CONTROL_ROOT: root };
delete env.ELECTRON_RUN_AS_NODE; delete env.LECTERN_DEV_URL;
const here = path.join(root, 'here');
await mkdir(here, { recursive: true });
// Folder id → machine; each folder has one conversation.
const folders = [
  { id: 'here', kind: 'local', cwd: here },
  { id: 'far', kind: 'ssh', host: 'tz-kolkata', cwd: '/srv/far', zone: { names: ['Asia/Kolkata'], offset: '+0530' } },
  { id: 'nepal', kind: 'ssh', host: 'tz-offset', cwd: '/srv/nepal', zone: { names: [], offset: '+0545' } },
  { id: 'dark', kind: 'ssh', host: 'tz-unread', cwd: '/srv/dark' },
].map(folder => ({ ...folder, session: randomUUID() }));
const now = Date.now(), ended = new Date(now - 10 * 60_000).toISOString(), resetsAt = Math.floor(now / 1000) + 3 * 86400 + 3600;
/** "HH:MM" and "UTC+5:30" in a zone (undefined: this computer's), as the app writes them. */
function clock(ms, zone) {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: zone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZoneName: 'shortOffset' }).formatToParts(ms);
  const get = type => parts.find(part => part.type === type)?.value ?? '';
  return { time: `${get('hour')}:${get('minute')}`, offset: (o => !o || /^[+-]0(?::00)?$/u.test(o) ? 'UTC±0' : 'UTC' + o.replace('-', '−'))(get('timeZoneName').replace(/^(?:GMT|UTC)/u, '')) };
}
const escape = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const local = clock(Date.parse(ended));
let app;
try {
  const executablePath = process.argv[2];
  app = await _electron.launch({ args: executablePath ? [] : ['.'], ...(executablePath && { executablePath: path.resolve(executablePath) }), env });
  const page = await app.firstWindow();
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.getByRole('button', { name: '添加 SSH 机器', exact: true }).waitFor();
  await app.evaluate(({ ipcMain }, { folders, ended, resetsAt }) => {
    const fixture = globalThis.__timeZone = { checks: [] };
    const replace = (method, handler) => { ipcMain.removeHandler(`lectern:${method}`); ipcMain.handle(`lectern:${method}`, handler); };
    const folderOf = id => folders.find(folder => folder.id === id);
    replace('sshMasterState', async () => 'private');
    replace('checkSshConnection', async () => ({ ok: true }));
    // Each machine's check: tmux and Claude Code are there; the SSH machines say their zone (one says nothing).
    replace('checkHost', async (_event, target) => {
      fixture.checks.push(target.host ?? target.kind);
      const zone = folders.find(folder => folder.kind === 'ssh' && folder.host === target.host)?.zone;
      return { ok: true, tools: { system: 'Linux', distro: ['ubuntu'], managers: ['apt-get'], root: false,
        tmux: { path: '/usr/bin/tmux', version: 'tmux 3.4' }, claude: { path: '/home/dev/.local/bin/claude', version: '2.1.340 (Claude Code)' }, ...zone && { timeZone: zone } } };
    });
    replace('discover', async (event, id) => {
      const workspace = (await event.sender.executeJavaScript('window.desktop.listWorkspaces()')).find(item => item.id === id);
      return { workspace, panes: [], sessions: [{ id: folderOf(id).session, title: `${id} 的对话`, path: `/r/${id}.jsonl`, updatedAt: ended, mapping: 'exact',
        status: 'idle', paneId: `%${folders.indexOf(folderOf(id)) + 40}` }] };
    });
    // A running pane (the status line is only read from one) whose reply ended ten minutes ago, and its 7d window.
    replace('watchSession', async (_event, id, sessionId) => ({ workspaceId: id, sessionId, paneId: `%${folders.indexOf(folderOf(id)) + 40}`,
      status: 'idle', navigationStatus: 'idle', screen: '❯ ', viewport: '❯ ',
      statusLineManaged: true, endpointBilling: 'subscription',
      statusLine: { sessionId, modelId: 'claude-opus-5-5', modelName: 'Opus 5.5', quotaAsOf: Math.floor(Date.parse(ended) / 1000),
        fiveHour: { usedPercentage: 21, resetsAt: resetsAt - 3 * 86400 }, sevenDay: { usedPercentage: 46, resetsAt } },
      messages: [{ id: `${sessionId}-u`, role: 'user', text: `${id} 的提问`, tools: [], source: 'jsonl', status: 'complete', timestamp: ended },
        { id: `${sessionId}-a`, role: 'assistant', text: `${id} 的回复`, tools: [], source: 'jsonl', status: 'complete', timing: { at: ended, workMs: 45_000, wallMs: 45_000 } }] }));
    for (const method of ['unwatchSession', 'prefetchSession', 'setOpenChats', 'prefetchFileIndex']) replace(method, async () => {});
    replace('resolveArtifactReferences', async () => []);
    replace('gitChanges', async () => ({ kind: 'none' }));
    replace('modelCatalog', async () => ({ status: 'failed', error: 'synthetic: no model list' }));
    replace('getConversationSettings', async () => ({ settingsFile: null }));
    replace('inspectConversationSettings', async () => ({ settingsFile: null, overrides: [] }));
  }, { folders, ended, resetsAt });
  for (const { id, kind, host, cwd } of folders)
    await page.evaluate(workspace => window.desktop.saveWorkspace(workspace), { id, name: `${id} 项目`, kind, ...host && { host }, cwd });
  // Split: this computer's conversation on the left, the Kolkata machine's on the right.
  await page.evaluate(({ folders }) => {
    const key = 'lectern.desktop.preferences.v1', prefs = JSON.parse(localStorage.getItem(key) || '{}');
    const chat = id => ({ workspaceId: id, sessionId: folders.find(folder => folder.id === id).session, title: '' });
    localStorage.setItem(key, JSON.stringify({ ...prefs, split: true, active: 'primary', panes: { primary: chat('here'), secondary: chat('far') },
      tabs: { primary: [chat('here')], secondary: [chat('far')] },
      sidebarFolds: { expandedFolders: folders.map(folder => folder.id), collapsedMachines: [], collapsedGroups: [], folderListed: {}, groupListed: {} } }));
  }, { folders });
  await page.reload();
  const pane = view => page.locator(`.desk-pane[data-view="${view}"]`);
  const timing = view => pane(view).locator('.message-assistant .turn-timing').first();
  const reset = view => pane(view).locator('.session-quota-usage[data-quota-window="7d"] .quota-reset');
  await timing('primary').waitFor();
  await timing('secondary').waitFor();
  await reset('secondary').waitFor();
  const settings = page.getByRole('region', { name: '设置', exact: true });
  const zonePicker = settings.getByLabel('时间显示的时区');
  const openZoneSettings = async () => {
    await page.getByRole('button', { name: '界面与连接设置' }).click();
    await settings.locator('nav').getByRole('button', { name: '消息与状态栏', exact: true }).click();
  };
  const choose = async value => {
    await openZoneSettings();
    await zonePicker.selectOption(value);
    await settings.getByRole('button', { name: '关闭设置' }).click();
  };
  /** Each pane's end time (on the line and on hover) and 7d reset, in the zone expected there. */
  const expect = async (view, zone, title) => {
    const at = clock(Date.parse(ended), zone), resets = clock(resetsAt * 1000, zone);
    await page.waitForFunction(([view, title]) => document.querySelector(`.desk-pane[data-view="${view}"] .message-assistant .turn-timing`)?.getAttribute('title')?.includes(title),
      [view, title]);
    assert.match(await timing(view).innerText(), new RegExp(`^(?:昨天 )?${escape(at.time)} · 用时 45秒$`, 'u'));
    assert.match(await timing(view).getAttribute('title'), new RegExp(`^结束于 \\d{4}/\\d{1,2}/\\d{1,2} \\S+ ${escape(at.time)}（${escape(title)}）\\n`, 'u'));
    assert.match(await reset(view).innerText(), new RegExp(`${escape(resets.time)} ${escape(resets.offset)}$`, 'u'));
  };

  // The menu: this computer's zone, each machine's own, then UTC−12 to UTC+12; no regions.
  await openZoneSettings();
  const options = await zonePicker.locator('option').evaluateAll(nodes => nodes.map(node => [node.value, node.textContent]));
  assert.equal(options.length, 27);
  assert.deepEqual(options[0], ['', `本机时区（${clock(now).offset}）`]);
  assert.deepEqual(options[1], ['machine', '每台机器各自的时区']);
  assert.deepEqual(options.slice(2).map(([, label]) => label), Array.from({ length: 25 }, (_, index) => index - 12)
    .map(hours => hours === 0 ? 'UTC±0' : `UTC${hours > 0 ? '+' : '−'}${Math.abs(hours)}`));
  assert.deepEqual(options.find(([, label]) => label === 'UTC+8'), ['Etc/GMT-8', 'UTC+8']);
  assert.equal(await zonePicker.inputValue(), '');
  await zonePicker.click();
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(results, 'time-zone-menu.png') });
  await page.keyboard.press('Escape');
  if (await settings.isVisible()) await settings.getByRole('button', { name: '关闭设置' }).click();

  // This computer's zone (the default) for both panes.
  await expect('primary', undefined, `本机时区，${local.offset}`);
  await expect('secondary', undefined, `本机时区，${local.offset}`);

  // Each machine's own: this computer's conversation keeps this computer's zone, the SSH one takes its machine's.
  await choose('machine');
  const kolkata = 'tz-kolkata 的系统时区 Asia/Kolkata，UTC+5:30';
  await expect('primary', undefined, `本机时区，${local.offset}`);
  await expect('secondary', 'Asia/Kolkata', kolkata);
  assert.ok((await app.evaluate(() => globalThis.__timeZone.checks)).includes('tz-kolkata'), 'the machine was checked');
  // The 7d card on hover says which zone, with its offset.
  await reset('secondary').hover();
  const card = page.locator('.hover-tip[role="tooltip"]', { hasText: '7 天订阅额度' }).first();
  await card.waitFor();
  assert.ok((await card.innerText()).includes(kolkata), await card.innerText());
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(results, 'time-zone-hover-machine.png') });
  await page.mouse.move(1, 1);
  await page.screenshot({ path: path.join(results, 'time-zone-split.png') });

  // Another SSH conversation in the right pane: a machine known by its offset only (+0545), then one that said nothing.
  const show = async id => {
    await pane('secondary').locator('.message-assistant').first().click();
    await page.locator(`.sidebar [data-session-id="${folders.find(folder => folder.id === id).session}"]`).first().click();
    await pane('secondary').locator('.message-assistant', { hasText: `${id} 的回复` }).waitFor();
  };
  await show('nepal');
  await expect('secondary', '+05:45', 'tz-offset 的系统时区，UTC+5:45');
  await show('dark');
  await expect('secondary', undefined, `本机时区，${local.offset}；未读到 tz-unread 的时区`);
  await expect('primary', undefined, `本机时区，${local.offset}`);

  // A UTC offset: every conversation alike.
  await choose('Etc/GMT-8');
  await expect('primary', 'Etc/GMT-8', 'UTC+8');
  await expect('secondary', 'Etc/GMT-8', 'UTC+8');
  await choose('Etc/GMT+5');
  await expect('secondary', 'Etc/GMT+5', 'UTC−5');

  // A region saved by an earlier version: its offset now when a whole hour (Tokyo: UTC+9), else this computer's zone.
  const saved = async zone => {
    await page.evaluate(zone => {
      const key = 'lectern.desktop.preferences.v1';
      localStorage.setItem(key, JSON.stringify({ ...JSON.parse(localStorage.getItem(key) || '{}'), quotaTimeZone: zone }));
    }, zone);
    await page.reload();
    await timing('primary').waitFor();
  };
  await saved('Asia/Tokyo');
  await expect('primary', 'Asia/Tokyo', 'UTC+9');
  await openZoneSettings();
  assert.equal(await zonePicker.inputValue(), 'Etc/GMT-9');
  await settings.getByRole('button', { name: '关闭设置' }).click();
  await saved('Asia/Kolkata');
  await expect('primary', undefined, `本机时区，${local.offset}`);
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ ok: true, screenshots: ['time-zone-menu.png', 'time-zone-hover-machine.png', 'time-zone-split.png'] }));
} finally {
  await app?.close();
  await rm(root, { recursive: true, force: true });
}
