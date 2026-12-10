// Run after npm run build. An optional first argument selects a packaged Electron executable.
import { createPrivateTmux } from './fixtures/private-tmux.mjs';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron } from './fixtures/electron.mjs';
import { expandFolder, folderGroup, sessionRow } from './fixtures/sidebar-folders.mjs';

const root = await realpath(await mkdtemp(path.join(tmpdir(), 'lectern-sidebar-pins-')));
const privateServer = createPrivateTmux(root);
const profile = path.join(root, 'profile'), claudeDir = path.join(root, 'config');
const output = path.resolve('test-results');
const env = {
  ...privateServer.env, LECTERN_LOCALE: 'zh-CN', CLAUDE_CONFIG_DIR: claudeDir, LECTERN_USER_DATA: profile,
  LECTERN_LOG_DIR: path.join(root, 'logs'), LECTERN_SILENT_WINDOWS: '1',
};
delete env.ELECTRON_RUN_AS_NODE;
delete env.LECTERN_DEV_URL;

/** One transcript per conversation, in the same history format as sidebar-folds-e2e. */
async function history(workspace, titles, day) {
  const { id: workspaceId, cwd } = workspace;
  const project = path.join(claudeDir, 'projects', cwd.replace(/[^a-z0-9-]/gi, '-'));
  await mkdir(project, { recursive: true });
  await mkdir(cwd, { recursive: true });
  return Promise.all(titles.map(async (title, index) => {
    const sessionId = randomUUID(), timestamp = new Date(Date.UTC(2026, 0, day, 0, index)).toISOString();
    const rows = [
      { type: 'user', uuid: randomUUID(), sessionId, cwd, timestamp, message: { role: 'user', content: title } },
      { type: 'assistant', uuid: randomUUID(), sessionId, cwd, timestamp, message: { role: 'assistant', content: [{ type: 'text', text: `回复：${title}` }], stop_reason: 'end_turn' } },
    ];
    await writeFile(path.join(project, `${sessionId}.jsonl`), rows.map(row => JSON.stringify(row)).join('\n') + '\n');
    return { workspaceId, sessionId, title };
  }));
}

let app, page;
/** Close and launch again once the old process has exited: until then it holds the profile's
 * single-instance lock, and on macOS an instance launched meanwhile quits at once. */
async function relaunch() {
  const child = app.process();
  const exited = child.exitCode !== null || child.signalCode !== null ? Promise.resolve() : new Promise(resolve => child.once('exit', resolve));
  await app.close();
  await exited;
  await launch();
}

async function launch() {
  const executablePath = process.argv[2];
  app = await _electron.launch({ executablePath, args: executablePath ? [] : ['.'], env });
  page = await app.firstWindow();
  page.setDefaultTimeout(10000);
}
const button = name => page.getByRole('button', { name, exact: true });
const row = chat => sessionRow(page, chat.workspaceId, chat.sessionId);
const folderRow = chat => folderGroup(page, chat.workspaceId).locator(`.session-row[data-session-id="${chat.sessionId}"]`);
const tree = () => page.locator('.sidebar-tree');
const pinnedGroup = () => tree().locator('[data-sort-group="pinned"]');
const pinnedToggle = () => pinnedGroup().getByRole('button', { name: '置顶', exact: true });
const pinnedList = () => pinnedGroup().getByRole('group', { name: '置顶', exact: true });
const pins = () => pinnedList().locator('.session-row');
const pinButton = chat => row(chat).locator('xpath=..').locator('.session-pin');
const titleBar = () => page.locator('.topbar-title');

async function pinByButton(chat, label) {
  await row(chat).hover();
  assert.equal(await pinButton(chat).getAttribute('aria-label'), `${label}「${chat.title}」`);
  await pinButton(chat).click();
}

async function pickSessionMenu(chat, name) {
  await row(chat).click({ button: 'right' });
  await page.getByRole('menuitem', { name, exact: true }).click();
}

async function sortBy(mode, label) {
  await button('对话排序').click();
  await page.getByRole('menuitem', { name: label, exact: true }).click();
  await page.locator(`.sidebar-tree[data-sidebar-sort="${mode}"]`).waitFor();
}

async function expectPins(mode, ordered, below) {
  await pins().nth(ordered.length - 1).waitFor();
  // The side bar's header (the view's name and the conversations' actions), then the filter, then the tree.
  assert.equal(await page.locator('.sidebar-header + .project-filter + nav.sidebar-tree').count(), 1, 'The tree follows the sidebar heading');
  assert.equal(await page.locator('.sidebar-header .sidebar-title').textContent(), 'Claude Code', `Sidebar heading in ${mode}`);
  assert.equal(await page.locator('.sidebar-header').getByRole('toolbar', { name: '对话', exact: true }).count(), 1, `Sidebar actions in ${mode}`);
  const first = mode === 'projects' ? '.sidebar-tree > :first-child' : '.sidebar-global > :first-child';
  assert.equal(await page.locator(first).getAttribute('data-sort-group'), 'pinned', `Pins are first in ${mode}`);
  assert.deepEqual(await pins().evaluateAll(rows => rows.map(row => row.dataset.sessionId)), ordered.map(chat => chat.sessionId));
  for (const chat of ordered) assert.equal(await row(chat).count(), 1, `Only the pinned row is listed in ${mode}: ${chat.title}`);
  await row(below).waitFor();
}

try {
  await mkdir(output, { recursive: true });
  const alpha = { id: 'alpha', name: '甲项目', kind: 'local', cwd: path.join(root, 'alpha') };
  const beta = { id: 'beta', name: '乙项目', kind: 'local', cwd: path.join(root, 'beta') };
  const [first, other, third, fourth] = await history(alpha, ['接口草案', '测试清单', '上线回顾', '数据核对'], 1);
  // Older rows fill several pages below the pins without changing the initial test rows.
  await history(beta, Array.from({ length: 32 }, (_, index) => `历史记录 ${index + 1}`), 0);
  const [second] = await history(beta, ['迁移计划', '权限检查', '交付说明', '改动记录'], 2);
  await mkdir(profile, { recursive: true });
  await writeFile(path.join(profile, 'workspaces.json'), JSON.stringify([alpha, beta]));
  await launch();

  await folderRow(first).waitFor();
  await expandFolder(page, beta.id);
  await folderRow(other).click();
  await titleBar().filter({ hasText: other.title }).waitFor();
  await pinByButton(first, '置顶');
  await expectPins('projects', [first], other);
  assert.equal(await row(first).locator('.session-origin').innerText(), '本地 · 甲项目');
  assert.equal(await folderRow(first).count(), 0);
  assert.equal(await titleBar().innerText(), other.title, 'Pinning by button does not open the conversation');

  await pinByButton(second, '置顶');
  await expectPins('projects', [second, first], other);
  for (const [mode, label] of [['recent', '最近更新'], ['priority', '进行中优先'], ['projects', '按项目']]) {
    await sortBy(mode, label);
    await expectPins(mode, [second, first], other);
  }

  await row(first).click();
  await titleBar().filter({ hasText: first.title }).waitFor();
  assert.equal(await titleBar().innerText(), first.title);
  assert.match(await row(first).getAttribute('class'), /\bactive\b/);
  assert.equal(await row(first).getAttribute('aria-current'), 'page');

  await pickSessionMenu(first, '取消置顶');
  await folderRow(first).waitFor();
  await expectPins('projects', [second], first);
  await pinByButton(second, '取消置顶');
  await folderRow(second).waitFor();
  await pinnedGroup().waitFor({ state: 'detached' });

  await pickSessionMenu(first, '置顶对话');
  await expectPins('projects', [first], other);
  await relaunch();
  await expectPins('projects', [first], other);

  const search = page.getByRole('textbox', { name: '筛选项目和对话', exact: true });
  await search.fill(other.title);
  await folderRow(other).waitFor();
  await pinnedGroup().waitFor({ state: 'detached' });
  await search.clear();
  await expectPins('projects', [first], other);

  await pickSessionMenu(first, '归档对话');
  await pinnedGroup().waitFor({ state: 'detached' });
  assert.equal(await row(first).count(), 0);
  await button('界面与连接设置').click();
  const settings = page.getByRole('dialog', { name: '设置', exact: true });
  await settings.getByRole('button', { name: '回收站', exact: true }).click();
  await settings.getByRole('button', { name: `恢复 ${first.title}`, exact: true }).click();
  await settings.getByRole('button', { name: '关闭设置', exact: true }).click();
  await folderRow(first).waitFor();
  assert.equal(await pinnedGroup().count(), 0, 'Restoring a conversation does not restore its pin');

  await pinByButton(first, '置顶');
  await pinByButton(second, '置顶');
  await expectPins('projects', [second, first], other);
  await pinnedToggle().click();
  await pinnedList().waitFor({ state: 'detached' });
  assert.equal(await pinnedToggle().getAttribute('aria-expanded'), 'false');
  await relaunch();
  await pinnedToggle().waitFor();
  assert.equal(await pinnedToggle().getAttribute('aria-expanded'), 'false', 'The pinned group stays folded after restart');
  assert.equal(await pinnedList().count(), 0);
  const restartedSearch = page.getByRole('textbox', { name: '筛选项目和对话', exact: true });
  await restartedSearch.fill(first.title);
  await pins().first().waitFor();
  assert.equal(await pinnedToggle().getAttribute('aria-expanded'), 'true', 'Search opens the folded group');
  assert.deepEqual(await pins().locator('.session-title').allTextContents(), [first.title]);
  await restartedSearch.clear();
  await pinnedList().waitFor({ state: 'detached' });
  await pinnedToggle().click();
  await expectPins('projects', [second, first], other);

  await pinByButton(third, '置顶');
  await pinByButton(fourth, '置顶');
  await expectPins('projects', [fourth, third, second, first], other);
  const showMore = folderGroup(page, beta.id).getByRole('button', { name: '展开更多 乙项目 的对话', exact: true });
  for (let batch = 0; batch < 3; batch++) await showMore.click();

  const geometry = await tree().evaluate(scroll => {
    const heading = scroll.parentElement.querySelector(':scope > .sidebar-header');
    const headerTopBefore = heading.getBoundingClientRect().top;
    scroll.scrollTo({ top: scroll.scrollHeight, behavior: 'instant' });
    const pinned = scroll.querySelector('[data-sort-group="pinned"]');
    const viewport = scroll.getBoundingClientRect(), header = heading.getBoundingClientRect();
    return {
      atBottom: scroll.scrollTop > 0 && scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop <= 1,
      pinsAboveViewport: pinned.getBoundingClientRect().bottom <= viewport.top + 1,
      headerMovedBy: header.top - headerTopBefore,
      headerVisible: document.elementFromPoint(header.left + header.width / 2, header.top + header.height / 2)
        ?.closest('.sidebar-header') === heading,
    };
  });
  assert.ok(geometry.atBottom && geometry.pinsAboveViewport, 'Scrolling the tree to the bottom moves the pins out of view');
  assert.ok(Math.abs(geometry.headerMovedBy) <= 1 && geometry.headerVisible, 'The sidebar heading stays visible in place');
  await tree().evaluate(scroll => scroll.scrollTo({ top: 0, behavior: 'instant' }));
  await page.screenshot({ path: path.join(output, 'sidebar-pins.png') });
  console.log('PASS: sidebar pin order, sorting, selection, both pin controls, persistence, filtering, archive and restore, folds, and shared scrolling.');
} catch (error) {
  console.error(error);
  if (page) await page.screenshot({ path: path.join(output, 'sidebar-pins-failure.png') }).catch(() => {});
  process.exitCode = 1;
} finally {
  await app?.close();
  privateServer.killAll();
  await rm(root, { recursive: true, force: true });
}
