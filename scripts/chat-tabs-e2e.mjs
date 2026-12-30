// Run after npm run build. An optional first argument selects a packaged Electron executable.
// Conversation tabs: a click in the sidebar opens a tab (or shows its tab), tabs switch the
// pane, × and the middle button close them (the neighbour shows), Ctrl+Tab steps through them,
// drags reorder them, a tab can move to a new window, and
// the tabs come back after a restart. Preview tabs (UI v3 T02): a single click opens the pane's
// one preview tab, replaced by the next; a double click, Enter, the middle button, the command
// center, a drag, typing or Keep Open in its menu keep it; it stays a preview across a restart; the
// setting turns it off; preferences from before it come back kept. Screenshots in
// test-results/chat-tabs/.
import { createPrivateTmux } from './fixtures/private-tmux.mjs';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron, resizeWindow } from './fixtures/electron.mjs';
import { expectPreview, openKept } from './fixtures/tabs.mjs';

const output = path.resolve('test-results', 'chat-tabs');
await rm(output, { recursive: true, force: true });
await mkdir(output, { recursive: true });
const chatTitle = n => `对话 ${n}`, reply = title => `回复：${title}`;

/** One history file per title, the first the oldest; returns their session ids. */
async function history(claudeDir, cwd, titles) {
  const project = path.join(claudeDir, 'projects', cwd.replace(/[^a-z0-9-]/gi, '-'));
  await mkdir(project, { recursive: true }); await mkdir(cwd, { recursive: true });
  return Promise.all(titles.map(async (title, index) => {
    const sessionId = randomUUID(), timestamp = new Date(Date.UTC(2026, 0, 1, 0, index)).toISOString();
    const rows = [
      { type: 'user', uuid: randomUUID(), sessionId, cwd, timestamp, message: { role: 'user', content: title } },
      { type: 'assistant', uuid: randomUUID(), sessionId, cwd, timestamp, message: { id: randomUUID(), role: 'assistant', content: [{ type: 'text', text: reply(title) }], stop_reason: 'end_turn' } },
    ];
    await writeFile(path.join(project, `${sessionId}.jsonl`), rows.map(row => JSON.stringify(row)).join('\n') + '\n');
    return sessionId;
  }));
}

const root = await realpath(await mkdtemp(path.join(process.platform === 'darwin' ? '/tmp' : tmpdir(), 'lectern-tabs-')));
const privateServer = await createPrivateTmux(path.join(root, 'tmux'));
const profile = path.join(root, 'profile'), claudeDir = path.join(root, 'config');
const env = { ...privateServer.env, LECTERN_LOCALE: 'zh-CN', CLAUDE_CONFIG_DIR: claudeDir, LECTERN_USER_DATA: profile, LECTERN_LOG_DIR: path.join(root, 'logs') };
delete env.ELECTRON_RUN_AS_NODE; delete env.LECTERN_DEV_URL;
const titles = ['01', '02', '03', '04', '05'].map(chatTitle);
const ids = await history(claudeDir, path.join(root, 'designs'), titles);
await mkdir(profile, { recursive: true });
await writeFile(path.join(profile, 'workspaces.json'), JSON.stringify([
  { id: 'designs', name: '设计稿', kind: 'local', cwd: path.join(root, 'designs') },
]));

let app, page;
const pane = view => page.locator(`.desk-pane[data-view="${view}"]`);
const row = n => page.locator(`.session-row[data-session-id="${ids[Number(n) - 1]}"]`);
const paneTabs = view => page.locator(`.window-tabs .chat-tab[data-pane="${view}"]`);
const tab = (view, n) => paneTabs(view).filter({ has: page.locator('.chat-tab-title', { hasText: new RegExp(`^${chatTitle(n)}$`) }) }).locator('.chat-tab-main');
const shows = (view, n) => pane(view).getByText(reply(chatTitle(n)), { exact: true }).waitFor();
const strip = _view => page.locator('.window-tabs');
const focusedPane = view => page.waitForFunction(view => document.querySelector(`.desk-pane[data-view="${view}"]`)?.dataset.active === 'true', view);
/** The pane's tab names in order and the shown one, once they are `want` and `shown`. */
async function expectTabs(view, want, shown, why) {
  const read = () => page.evaluate(view => {
    const tabs = [...document.querySelectorAll(`.window-tabs .chat-tab[data-pane="${view}"]`)];
    return { names: tabs.map(tab => tab.querySelector('.chat-tab-title')?.textContent),
      shown: tabs.find(tab => tab.hasAttribute('data-shown'))?.querySelector('.chat-tab-title')?.textContent ?? null };
  }, view);
  const expected = { names: want.map(chatTitle), shown: shown && chatTitle(shown) };
  let got;
  for (const until = Date.now() + 10000; Date.now() < until; await page.waitForTimeout(100))
    if (JSON.stringify(got = await read()) === JSON.stringify(expected)) break;
  assert.deepEqual(got, expected, why);
  if (shown) await shows(view, shown);
}
/** Drags `from` over `to` and drops it there, `at` of the way across. */
async function drag(from, to, at = 0.25) {
  // The previous tab switch may still be animating a reorder. Wait for
  // stable geometry without moving the pointer or starting a second drag.
  await Promise.all([from, to].map(tab => tab.hover({ trial: true })));
  const a = await from.boundingBox(), b = await to.boundingBox();
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
  await page.mouse.down();
  try {
    await page.mouse.move(a.x + a.width / 2 + 12, a.y + a.height / 2, { steps: 4 });
    await page.mouse.move(b.x + b.width * at, b.y + b.height / 2, { steps: 12 });
    await page.mouse.move(b.x + b.width * at + 1, b.y + b.height / 2, { steps: 2 });
  } finally {
    await page.mouse.up();
  }
}
async function launch() {
  app = await _electron.launch({ executablePath: process.argv[2], args: process.argv[2] ? [] : ['.'], env });
  page = await app.firstWindow();
  page.setDefaultTimeout(11000);
  await resizeWindow(app, page, 1440, 900);
}

const results = {};
try {
  await launch();
  // The folder's newest conversation opens by itself at launch, in a tab.
  await expectTabs('primary', ['05'], '05', 'launch');
  await openKept(page, row('01'));
  await expectTabs('primary', ['05', '01'], '01', 'a click in the sidebar opens a tab right of the shown one');
  await openKept(page, row('02'));
  await expectTabs('primary', ['05', '01', '02'], '02');
  await tab('primary', '01').click();
  await expectTabs('primary', ['05', '01', '02'], '01', 'a tab shows its conversation');
  assert.equal(await row('01').getAttribute('aria-current'), 'page', 'the sidebar marks the shown tab');
  await row('01').click();
  await expectTabs('primary', ['05', '01', '02'], '01', 'its tab, not a second one');
  results.open = true;
  await page.locator('.window-tabs .chat-tab[data-pane="primary"][data-shown] .chat-tab-close').click();
  await expectTabs('primary', ['05', '02'], '02', '× closes it; the right neighbour shows');
  await tab('primary', '05').click({ button: 'middle' });
  await expectTabs('primary', ['02'], '02', 'the middle button closes a tab');
  results.close = true;
  await openKept(page, row('01'));
  await openKept(page, row('03'));
  await expectTabs('primary', ['02', '01', '03'], '03');
  await pane('primary').getByText(reply(chatTitle('03')), { exact: true }).click();
  await page.keyboard.press('Control+Tab');
  await expectTabs('primary', ['02', '01', '03'], '02', 'Ctrl+Tab: the next tab, round to the first');
  await page.keyboard.press('Control+Shift+Tab');
  await expectTabs('primary', ['02', '01', '03'], '03', 'Ctrl+Shift+Tab: the previous one');
  results.keys = true;
  await drag(paneTabs('primary').nth(2), paneTabs('primary').nth(0));
  await expectTabs('primary', ['03', '02', '01'], '03', 'a dragged tab goes where it is dropped');
  results.reorder = true;
  await page.screenshot({ path: path.join(output, 'tabs.png') });
  // From the sidebar onto the Chrome tab strip: opens at the drop position with no stuck drop line.
  await drag(row('04'), paneTabs('primary').nth(0), 0.2);
  await expectTabs('primary', ['04', '03', '02', '01'], '04', 'dropped from the sidebar before the first tab');
  await page.locator('.window-tabs .chat-tab[data-pane="primary"][data-shown] .chat-tab-close').click();
  await expectTabs('primary', ['03', '02', '01'], '03');
  await tab('primary', '01').click();
  results.move = true;
  // Close 03 so we keep ['02', '01'] with '01' shown for the remaining draft & preview tests.
  await tab('primary', '03').click({ button: 'middle' });
  await expectTabs('primary', ['02', '01'], '01');
  results.lastTab = true;
  // A new chat is a tab too.
  await page.getByRole('button', { name: '新建对话' }).first().click();
  await page.waitForFunction(() => document.querySelectorAll('.window-tabs .chat-tab').length === 3);
  assert.equal(await page.locator('.window-tabs .chat-tab[data-shown] .chat-tab-title').textContent(), '新对话 · 设计稿');
  await page.locator('.window-tabs .chat-tab[data-shown] .chat-tab-close').click();
  await expectTabs('primary', ['02', '01'], '01', 'closing the new chat shows its left neighbour');
  results.draft = true;
  // Preview tabs (UI v3 T02): a single click opens the pane's one preview tab, its title in italics, the focus left in
  // the sidebar; the next single click replaces it. Said once, the first time.
  await row('03').click();
  await expectTabs('primary', ['02', '01', '03'], '03', 'a single click: a preview tab right of the shown one');
  await expectPreview(page, 'primary', chatTitle('03'));
  await page.locator('.context-toast', { hasText: '单击是临时打开' }).waitFor();
  assert.equal(await row('03').evaluate(el => document.activeElement === el), true, 'the focus stays in the sidebar');
  await page.screenshot({ path: path.join(output, 'preview.png') });
  await row('04').click();
  await expectTabs('primary', ['02', '01', '04'], '04', 'the next single click replaces it, in its place');
  await expectPreview(page, 'primary', chatTitle('04'));
  await tab('primary', '02').click();
  await row('03').click();
  await expectTabs('primary', ['02', '03', '01'], '03', 'from a kept tab: right of it, the preview tab elsewhere gone');
  assert.match(await tab('primary', '03').getAttribute('title'), /预览：双击标题保持打开/);
  await tab('primary', '03').dblclick();
  await expectPreview(page, 'primary', null);
  results.previewReplaced = true;
  // The keyboard: Space previews (the focus staying), Enter keeps; the middle button keeps.
  await row('04').focus();
  await page.keyboard.press('Space');
  await expectTabs('primary', ['02', '03', '04', '01'], '04', 'Space');
  await expectPreview(page, 'primary', chatTitle('04'));
  assert.equal(await row('04').evaluate(el => document.activeElement === el), true, 'Space leaves the focus in the sidebar');
  await page.keyboard.press('Enter');
  await expectPreview(page, 'primary', null);
  await row('05').click({ button: 'middle' });
  await expectTabs('primary', ['02', '03', '04', '05', '01'], '05', 'the middle button');
  await expectPreview(page, 'primary', null);
  // The command center opens to keep; dragging a preview tab keeps it.
  await tab('primary', '05').click({ button: 'middle' });
  await expectTabs('primary', ['02', '03', '04', '01'], '01');
  await page.locator('.window-titlebar').getByRole('button', { name: '命令中心' }).click();
  const pick = page.getByRole('dialog', { name: '命令中心' });
  await pick.getByRole('combobox').fill(chatTitle('05'));
  await pick.locator('[role="option"][data-kind="chat"]').first().click();
  await expectTabs('primary', ['02', '03', '04', '01', '05'], '05', 'the command center');
  await expectPreview(page, 'primary', null);
  await page.locator('.window-tabs .chat-tab[data-shown] .chat-tab-close').click();
  await expectTabs('primary', ['02', '03', '04', '01'], '01');
  await row('05').click();
  await expectTabs('primary', ['02', '03', '04', '01', '05'], '05', 'single-click preview');
  await expectPreview(page, 'primary', chatTitle('05'));
  // Dragged, it stays.
  await drag(paneTabs('primary').nth(4), paneTabs('primary').nth(0));
  await expectTabs('primary', ['05', '02', '03', '04', '01'], '05', 'dragged');
  await expectPreview(page, 'primary', null);
  results.previewEntries = true;
  // A single click on a folder toggles expand/collapse without opening a new chat; double-clicking or the + button opens a kept draft.
  const draftTitle = '新对话 · 设计稿';
  const designsFolder = page.locator('.workspace-row[data-workspace-id="designs"] .workspace-select');
  const designsGroup = page.locator('#workspace-children-designs');
  await designsGroup.waitFor();
  await designsFolder.click();
  await designsGroup.waitFor({ state: 'detached' });
  assert.equal(await designsFolder.getAttribute('aria-expanded'), 'false');
  await expectTabs('primary', ['05', '02', '03', '04', '01'], '05', 'single-click on folder only collapses');
  await designsFolder.click();
  await designsGroup.waitFor();
  assert.equal(await designsFolder.getAttribute('aria-expanded'), 'true');
  await expectTabs('primary', ['05', '02', '03', '04', '01'], '05', 'single-click on folder only expands');
  await designsFolder.dblclick();
  await page.locator('.window-tabs .chat-tab[data-shown] .chat-tab-title.draft', { hasText: draftTitle }).waitFor();
  await expectPreview(page, 'primary', null);
  assert.equal(await designsFolder.getAttribute('aria-expanded'), 'true', 'double-click does not collapse an expanded folder');
  await page.locator('.window-tabs .chat-tab[data-shown] .chat-tab-close').click();
  await expectTabs('primary', ['05', '02', '03', '04', '01'], '02');
  await page.getByRole('button', { name: '在 设计稿 新建对话', exact: true }).click();
  await page.locator('.window-tabs .chat-tab[data-shown] .chat-tab-title.draft', { hasText: draftTitle }).waitFor();
  await expectPreview(page, 'primary', null);
  await page.locator('.window-tabs .chat-tab[data-shown] .chat-tab-close').click();
  await expectTabs('primary', ['05', '02', '03', '04', '01'], '03');
  await tab('primary', '05').click();
  await expectTabs('primary', ['05', '02', '03', '04', '01'], '05');
  // A click on the machine heading previews a new chat; typing in it keeps the tab (an edited file stays in VS Code).
  await page.locator('.machine-open').first().click();
  await expectPreview(page, 'primary', draftTitle);
  assert.equal(await page.locator('.window-tabs .chat-tab[data-preview] .chat-tab-title').evaluate(el => el.classList.contains('draft')), true);
  const box = pane('primary').locator('form.composer textarea');
  await box.click();
  await page.keyboard.type('想法');
  await expectPreview(page, 'primary', null);
  await box.fill('');
  await page.locator('.window-tabs .chat-tab[data-shown] .chat-tab-close').click();
  await expectTabs('primary', ['05', '02', '03', '04', '01'], '02');
  results.previewTyped = true;
  // Keep Open, first in a preview tab's menu (only there), keeps it.
  await tab('primary', '04').click({ button: 'middle' });
  await row('04').click();
  await expectPreview(page, 'primary', chatTitle('04'));
  // Ctrl+K only focuses the sidebar's filter (no Ctrl+K Enter chord: the user's choice); Enter there keeps nothing.
  await page.keyboard.press('Control+K');
  await page.waitForFunction(() => document.activeElement?.matches('.project-filter input'));
  await page.keyboard.press('Enter');
  await page.waitForTimeout(300);
  await expectPreview(page, 'primary', chatTitle('04'));
  await page.keyboard.press('Escape');
  await tab('primary', '04').click({ button: 'right' });
  const keepOpen = page.getByRole('menuitem', { name: '保持打开' });
  assert.equal(await page.getByRole('menuitem').first().textContent(), '保持打开', 'first in the menu');
  await keepOpen.click();
  await expectPreview(page, 'primary', null);
  await tab('primary', '04').click({ button: 'right' });
  await page.getByRole('menuitem', { name: '关闭页签' }).waitFor();
  assert.equal(await page.getByRole('menuitem', { name: '保持打开' }).count(), 0, 'not on a kept tab');
  await page.keyboard.press('Escape');
  results.previewKeepOpen = true;
  // A preview tab is one again after a restart; the tabs come back.
  await tab('primary', '03').click({ button: 'middle' });
  await row('03').click();
  await expectTabs('primary', ['05', '02', '04', '03', '01'], '03');
  await app.close();
  await launch();
  await expectTabs('primary', ['05', '02', '04', '03', '01'], '03', 'restored after a restart');
  await expectPreview(page, 'primary', chatTitle('03'));
  results.restart = true;
  // Settings › Chat layout › Preview tabs off: the preview tab is kept at once, and a single click opens to keep.
  await page.getByRole('button', { name: '界面与连接设置' }).click();
  const settings = page.getByRole('region', { name: '设置', exact: true });
  await settings.locator('nav').getByRole('button', { name: '侧栏与页签', exact: true }).click();
  await settings.getByRole('checkbox', { name: '预览页签', exact: true }).uncheck();
  await settings.getByRole('button', { name: '关闭设置' }).click();
  await expectPreview(page, 'primary', null);
  await tab('primary', '04').click({ button: 'middle' });
  await row('04').click();
  await expectTabs('primary', ['05', '02', '03', '04', '01'], '04', 'preview tabs off: a single click keeps');
  await expectPreview(page, 'primary', null);
  results.previewOff = true;
  // Preferences saved before preview tabs (none of their fields): the tabs come back kept, preview tabs are on, and
  // the first preview tab is explained again.
  await page.evaluate(key => {
    const saved = JSON.parse(localStorage.getItem(key));
    for (const field of ['previewTabs', 'previewTabsHinted', 'layoutRev', 'side']) delete saved[field];
    localStorage.setItem(key, JSON.stringify(saved));
  }, 'lectern.desktop.preferences.v1');
  await page.reload();
  await expectTabs('primary', ['05', '02', '03', '04', '01'], '04', 'old preferences');
  await expectPreview(page, 'primary', null);
  await tab('primary', '02').click({ button: 'middle' });
  await row('02').click();
  await expectTabs('primary', ['05', '03', '04', '02', '01'], '02', 'old preferences: a single click previews, beside the kept tabs');
  await expectPreview(page, 'primary', chatTitle('02'));
  await page.locator('.context-toast', { hasText: '单击是临时打开' }).waitFor();
  results.previewMigrated = true;
  // Ctrl+W (Cmd+W on macOS) and File -> Close Tab close only the focused tab (never the window, never behind a dialog).
  const modW = process.platform === 'darwin' ? 'Meta+w' : 'Control+w';
  await pane('primary').locator('.composer-input textarea').focus();
  await page.keyboard.press(modW);
  await expectTabs('primary', ['05', '03', '04', '01'], '01', 'Ctrl/Cmd+W closes exactly one active chat tab');
  // Native File -> Close Tab menu item also closes one active tab (CmdOrCtrl+W accelerator; Close Window is CmdOrCtrl+Shift+W).
  const menuCheck = await app.evaluate(({ Menu }) => {
    const file = Menu.getApplicationMenu()?.items.find(item => item.label === '文件' || item.label === 'File');
    const items = file?.submenu?.items ?? [];
    const closeTab = items.find(item => item.label === '关闭页签' || item.label === 'Close Tab');
    const closeWin = items.find(item => item.role === 'close');
    closeTab?.click();
    return { closeTabAccel: closeTab?.accelerator, closeWinAccel: closeWin?.accelerator };
  });
  assert.equal(menuCheck.closeTabAccel, 'CmdOrCtrl+W');
  assert.equal(menuCheck.closeWinAccel, 'CmdOrCtrl+Shift+W');
  await expectTabs('primary', ['05', '03', '04'], '04', 'File -> Close Tab closes one active tab');
  // Detaching a tab opens a standalone window; Ctrl/Cmd+W in that window closes its tab and window cleanly.
  const detachWindowPromise = app.waitForEvent('window');
  await tab('primary', '04').click({ button: 'right' });
  await page.getByRole('menuitem', { name: '移到新窗口' }).click();
  const detachedWin = await detachWindowPromise;
  await detachedWin.waitForLoadState('domcontentloaded');
  await detachedWin.locator('.window-tabs .chat-tab', { hasText: chatTitle('04') }).waitFor();
  await expectTabs('primary', ['05', '03'], '03', 'primary after moving 04 to new window');
  await detachedWin.bringToFront();
  const detachedClosed = detachedWin.waitForEvent('close');
  await detachedWin.keyboard.press(modW).catch(() => {});
  await detachedClosed;
  await expectTabs('primary', ['05', '03'], '03', 'closing last tab in detached window leaves primary untouched');
  // Settings opens as an editor tab; Ctrl/Cmd+W closes the Settings tab and returns to the chat tab.
  await page.getByRole('button', { name: '界面与连接设置' }).click();
  await page.getByRole('region', { name: '设置', exact: true }).waitFor();
  await page.keyboard.press(modW);
  await page.getByRole('region', { name: '设置', exact: true }).waitFor({ state: 'detached' });
  await expectTabs('primary', ['05', '03'], '03', 'Ctrl/Cmd+W closes the Settings tab');
  // Behind a modal dialog, Ctrl/Cmd+W closes no tab.
  await page.locator('.sidebar-footer').getByRole('button', { name: '使用说明', exact: true }).click();
  const helpDialog = page.getByRole('dialog', { name: '使用说明' });
  await helpDialog.waitFor();
  await page.keyboard.press(modW);
  await page.waitForTimeout(200);
  await page.keyboard.press('Escape');
  await helpDialog.waitFor({ state: 'detached' });
  await expectTabs('primary', ['05', '03'], '03', 'Ctrl/Cmd+W does not close tabs while a modal dialog is open');
  // Closing every remaining tab and pressing Ctrl/Cmd+W again keeps the window open and visible.
  await page.keyboard.press(modW);
  await expectTabs('primary', ['05'], '05', 'closes 03');
  await page.keyboard.press(modW);
  await page.waitForFunction(() => document.querySelectorAll('.window-tabs .chat-tab').length === 0);
  await page.keyboard.press(modW);
  await page.waitForTimeout(200);
  const windowAlive = await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0];
    return !!win && !win.isDestroyed() && win.isVisible();
  });
  assert.equal(windowAlive, true, 'Ctrl/Cmd+W with no tabs left keeps the Lectern window open');
  results.closeTabShortcut = true;
  await page.screenshot({ path: path.join(output, 'restored.png') });
  console.log(JSON.stringify({ success: true, output, results }));
} catch (error) {
  await page?.screenshot({ path: path.join(output, 'failure.png') }).catch(() => {});
  console.error(error);
  process.exitCode = 1;
} finally {
  await app?.close().catch(() => {});
  privateServer.killAll();
  await rm(root, { recursive: true, force: true });
}
