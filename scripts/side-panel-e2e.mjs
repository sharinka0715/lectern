// Run after npm run build. An optional first argument selects a packaged Electron executable.
// The window's side panel (UI v3, T03): a pane's 文件 and 活动 buttons open, show and close that conversation's list
// tabs; the file tree opens files as VS Code's explorer does (a click previews, a double click or Enter keeps, Ctrl+click
// beside); tabs of two conversations stay together and name their conversation; two groups split off by a drag or the
// menu, join again; the panel hides and comes back (Ctrl+Alt+B) and is restored after a reload, preview tabs included;
// a narrow window shows it over the conversation, a low one folds the group without the focus. Saved history only, no
// CLI runs. Screenshots in test-results/side-panel/.
import { createPrivateTmux } from './fixtures/private-tmux.mjs';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron, resizeWindow } from './fixtures/electron.mjs';
import { openKept } from './fixtures/tabs.mjs';

const output = path.resolve('test-results', 'side-panel');
await rm(output, { recursive: true, force: true });
await mkdir(output, { recursive: true });

const root = await realpath(await mkdtemp(path.join(process.platform === 'darwin' ? '/tmp' : tmpdir(), 'lectern-side-panel-')));
const privateServer = createPrivateTmux(path.join(root, 'tmux'));
const profile = path.join(root, 'profile'), claudeDir = path.join(root, 'config'), home = path.join(root, 'home'), folder = path.join(root, 'notes');

/** A saved conversation of one prompt and reply; `minute` orders them in the sidebar. */
async function conversation(name, minute) {
  const project = path.join(claudeDir, 'projects', folder.replace(/[^a-z0-9-]/gi, '-'));
  await mkdir(project, { recursive: true });
  const sessionId = randomUUID(), user = randomUUID(), assistant = randomUUID(), at = n => new Date(Date.UTC(2026, 0, 1, 0, minute, n)).toISOString();
  await writeFile(path.join(project, `${sessionId}.jsonl`), [
    { type: 'user', uuid: user, parentUuid: null, sessionId, cwd: folder, timestamp: at(0), message: { role: 'user', content: `${name} 的问题` } },
    { type: 'assistant', uuid: assistant, parentUuid: user, sessionId, cwd: folder, timestamp: at(1),
      message: { role: 'assistant', id: assistant, content: [{ type: 'text', text: `${name} 的回复：看看 src/app.ts 。` }], stop_reason: 'end_turn' } },
  ].map(row => JSON.stringify(row)).join('\n') + '\n');
  return { sessionId, name, title: `${name} 的问题` };
}

for (const dir of [folder, profile, home, path.join(folder, 'src', 'deep'), path.join(folder, 'docs')]) await mkdir(dir, { recursive: true });
for (const [file, text] of [['src/app.ts', 'export const app = 1;\n'], ['src/util.ts', 'export const util = 2;\n'], ['src/deep/inner.ts', 'export const inner = 3;\n'],
  ['docs/guide.md', '# 指南\n'], ['README.md', '# 说明\n'], ['package.json', '{}\n']]) await writeFile(path.join(folder, file), text);
const first = await conversation('甲', 1), second = await conversation('乙', 2);
await writeFile(path.join(profile, 'workspaces.json'), JSON.stringify([{ id: 'notes', name: '笔记', kind: 'local', cwd: folder }]));
const env = { ...privateServer.env, HOME: home, LECTERN_LOCALE: 'zh-CN', CLAUDE_CONFIG_DIR: claudeDir, LECTERN_USER_DATA: profile,
  LECTERN_LOG_DIR: path.join(output, 'diagnostics'), LECTERN_DIAGNOSTIC_CONTENT: '0' };
delete env.ELECTRON_RUN_AS_NODE; delete env.LECTERN_DEV_URL;

let app, page;
const errors = [];
const pane = () => page.locator('.desk-pane[data-view="primary"]');
const side = () => page.locator('aside.side-panel');
const button = name => pane().locator('.editor-actions').getByRole('button', { name, exact: true });
const filesButton = () => button('浏览工作目录'), activityButton = () => button('查看会话活动');
const groups = () => side().locator('.side-group');
const tabs = (group = 0) => groups().nth(group).locator('.side-tabs .chat-tab');
const tab = title => side().locator('.side-tabs .chat-tab').filter({ has: page.locator('.chat-tab-title', { hasText: new RegExp(`^${title}$`) }) });
const row = p => side().locator(`.tree-row[data-entry-path="${p}"]`).filter({ visible: true });
/** Each group's tabs as titles, a preview's in ~, the shown one in [ ]. */
const strips = () => groups().evaluateAll(nodes => nodes.map(group => [...group.querySelectorAll('.side-tabs .chat-tab')].map(node => {
  const title = (node.hasAttribute('data-preview') ? '~' : '') + node.querySelector('.chat-tab-title').textContent;
  return node.hasAttribute('data-shown') ? `[${title}]` : title;
})));
/** Waits for the strips to read `expected`. */
async function expectStrips(expected, message) {
  let seen;
  for (const until = Date.now() + 5000; Date.now() < until; await page.waitForTimeout(50))
    if (JSON.stringify(seen = await strips()) === JSON.stringify(expected)) return;
  assert.deepEqual(seen, expected, message);
}
const pressed = async control => (await control.getAttribute('aria-pressed')) === 'true';
// A write promotes that panel to the end of the recency list. Position
// cannot identify a conversation, especially after opening a second one.
const saved = (conversation = first) => page.evaluate(id => {
  const panels = JSON.parse(localStorage.getItem('lectern.conversation-panels.v1') ?? '{}');
  const panel = panels[JSON.stringify(['notes', id])];
  if (!panel) throw new Error('No saved panel for the requested conversation');
  return panel;
}, conversation.sessionId);
/** A side tab dragged onto `target` at its relative point (an HTML drag Chromium sends from the page). */
const dragTab = (title, target, fx, fy) => page.evaluate(([title, selector, fx, fy]) => {
  const source = [...document.querySelectorAll('aside.side-panel .side-tabs .chat-tab')].find(node => node.querySelector('.chat-tab-title')?.textContent === title);
  const into = document.querySelector(selector), box = into.getBoundingClientRect(), data = new DataTransfer();
  const at = { clientX: box.left + box.width * fx, clientY: box.top + box.height * fy, dataTransfer: data, bubbles: true, cancelable: true };
  source.dispatchEvent(new DragEvent('dragstart', at));
  into.dispatchEvent(new DragEvent('dragover', at));
  into.dispatchEvent(new DragEvent('drop', at));
  source.dispatchEvent(new DragEvent('dragend', at));
}, [title, target, fx, fy]);

try {
  app = await _electron.launch({ executablePath: process.argv[2], args: process.argv[2] ? [] : ['.'], env });
  page = await app.firstWindow();
  page.setDefaultTimeout(15000);
  page.on('pageerror', error => errors.push(error.message));
  await resizeWindow(app, page, 1440, 900);
  await openKept(page, first.sessionId);
  await pane().getByText('甲 的回复', { exact: false }).first().waitFor();

  // 文件: opens the conversation's 文件 tab (the panel opening), a tree of its folder.
  assert.equal(await pressed(filesButton()), false);
  await filesButton().click();
  await row('src').waitFor();
  assert.equal(await pressed(filesButton()), true, 'the button shows the tab is on screen');
  await expectStrips([['[文件]']]);
  assert.deepEqual(await side().locator('.file-tree > .tree-row[role="treeitem"]').evaluateAll(rows => rows.map(node => node.dataset.entryPath)),
    ['docs', 'src', 'package.json', 'README.md'], 'folders first');
  // Local file explorer: right-clicking a file or folder offers revealing in the system file manager, never Download.
  const revealText = process.platform === 'darwin' ? '在访达中显示' : process.platform === 'win32' ? '在资源管理器中显示' : '在文件管理器中显示';
  await app.evaluate(({ shell }) => { globalThis.__lecternRevealed = []; shell.showItemInFolder = target => { globalThis.__lecternRevealed.push(target); }; });
  const contextMenu = page.locator('.context-menu:popover-open');
  await row('README.md').dispatchEvent('contextmenu', { button: 2 });
  await contextMenu.getByRole('menuitem', { name: revealText, exact: true }).waitFor();
  assert.equal(await contextMenu.getByRole('menuitem', { name: '下载', exact: true }).count(), 0, 'local file tree omits Download');
  await contextMenu.getByRole('menuitem', { name: revealText, exact: true }).click();
  await row('src').dispatchEvent('contextmenu', { button: 2 });
  await contextMenu.getByRole('menuitem', { name: revealText, exact: true }).click();
  let revealed = [];
  for (const until = Date.now() + 5000; Date.now() < until; await page.waitForTimeout(50)) {
    revealed = await app.evaluate(() => globalThis.__lecternRevealed);
    if (revealed.length >= 2) break;
  }
  assert.deepEqual(revealed, [path.join(folder, 'README.md'), path.join(folder, 'src')]);
  // A folder opens in place; a click on a file previews it (the 文件 tab stays, no longer shown).
  await row('src').click();
  await row('src/app.ts').waitFor();
  assert.equal(await row('src').getAttribute('aria-expanded'), 'true');
  await row('src/app.ts').click();
  await side().locator('.artifact-drawer[data-artifact-path="src/app.ts"]').getByText('export const app = 1;').waitFor();
  await expectStrips([['文件', '[~app.ts]']]);
  assert.equal(await pressed(filesButton()), false, 'not on screen: not pressed');
  assert.equal(await tab('app.ts').locator('.chat-tab-title').evaluate(node => getComputedStyle(node).fontStyle), 'italic');
  // 文件 again shows it (no second tab); a third press closes it.
  await filesButton().click();
  await expectStrips([['[文件]', '~app.ts']]);
  await filesButton().click();
  await expectStrips([['[~app.ts]']]);
  await filesButton().click();
  await expectStrips([['~app.ts', '[文件]']], 'a list tab comes at the end of the group');

  // The keyboard in the tree: arrows move, → opens a folder and ← goes back up, Enter keeps a file open (no preview).
  await row('docs').focus();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowRight');
  await row('src/app.ts').waitFor();
  assert.equal(await page.evaluate(() => document.activeElement?.dataset.entryPath), 'src');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await row('src/deep/inner.ts').waitFor();
  assert.equal(await page.evaluate(() => document.activeElement?.dataset.entryPath), 'src/deep', '→ on an open folder goes into it');
  await page.keyboard.press('ArrowLeft');
  await row('src/deep/inner.ts').waitFor({ state: 'detached' });
  await page.keyboard.press('ArrowLeft');
  assert.equal(await page.evaluate(() => document.activeElement?.dataset.entryPath), 'src');
  await page.keyboard.press('u');
  assert.equal(await page.evaluate(() => document.activeElement?.dataset.entryPath), 'src/util.ts', 'a letter goes to the next name starting with it');
  await page.keyboard.press('Enter');
  await side().getByText('export const util = 2;').waitFor();
  await expectStrips([['~app.ts', '文件', '[util.ts]']]);
  // Shown again, the tree is as it was: its open folders are the tab's.
  await tab('文件').locator('.chat-tab-main').click();
  assert.equal(await row('src').getAttribute('aria-expanded'), 'true');
  assert.deepEqual((await saved()).groups[0].tabs.find(item => item.kind === 'files').expanded, ['src']);
  // A click replaces the preview; a double click keeps the file.
  // The old preview goes; the new one comes right of the shown tab (VS Code's place for it).
  await row('README.md').click();
  await expectStrips([['文件', '[~README.md]', 'util.ts']]);
  await tab('文件').locator('.chat-tab-main').click();
  // A double click keeps the file, though its tab covers the tree after the first click.
  await row('package.json').dblclick();
  await expectStrips([['文件', '[package.json]', 'util.ts']]);
  await page.screenshot({ path: path.join(output, 'tree-and-tabs.png') });

  // Per-conversation side panel isolation: switching to a second conversation shows its own panel state,
  // and returning to the first conversation restores its open files and activity tabs.
  await activityButton().click();
  await side().locator('.side-activity .subagent-note').waitFor();
  await expectStrips([['文件', 'package.json', 'util.ts', '[活动]']]);
  await openKept(page, second.sessionId);
  await pane().getByText('乙 的回复', { exact: false }).first().waitFor();
  await side().waitFor({ state: 'detached' });
  await filesButton().click();
  await expectStrips([['[文件]']]);
  await page.locator('.window-tabs .chat-tab').filter({ has: page.locator('.chat-tab-title', { hasText: first.title }) }).locator('.chat-tab-main').click();
  await pane().getByText('甲 的回复', { exact: false }).first().waitFor();
  await expectStrips([['文件', 'package.json', 'util.ts', '[活动]']]);
  await page.screenshot({ path: path.join(output, 'two-conversations.png') });

  // Two groups. A tab dragged to the lower part of its group's content splits it off below.
  await tab('package.json').locator('.chat-tab-main').click();
  await dragTab('package.json', 'aside.side-panel .side-group .side-body', .5, .85);
  await expectStrips([['文件', '[util.ts]', '活动'], ['[package.json]']]);
  assert.notEqual(await groups().nth(1).getAttribute('data-active'), null, 'the new group is the active one');
  // What opens goes into the active group; Ctrl+click in a list opens beside, and with two groups a list opens what it
  // lists in the other group, so it stays in sight.
  await tab('文件').first().locator('.chat-tab-main').click();
  await row('src/app.ts').click({ modifiers: [process.platform === 'darwin' ? 'Meta' : 'Control'] });
  await expectStrips([['[文件]', 'util.ts', '活动'], ['package.json', '[~app.ts]']]);
  await row('README.md').click();
  await expectStrips([['[文件]', 'util.ts', '活动'], ['package.json', '[~README.md]']]);
  // A tab dropped on the other group's strip moves there, kept.
  await dragTab('util.ts', 'aside.side-panel .side-group:nth-of-type(2) .side-tabs', .02, .5);
  await expectStrips([['[文件]', '活动'], ['[util.ts]', 'package.json', '~README.md']]);
  // The sash: arrow keys move it, a double click shares evenly.
  const sash = side().getByRole('separator', { name: '调整两组的大小' });
  const otherPanel = await saved(second);
  const topHeight = async () => (await groups().first().boundingBox()).height;
  const initialHeight = await topHeight();
  await sash.press('ArrowDown');
  const ratio = (await saved()).ratio;
  assert.ok(ratio > .5 && ratio <= .8, `the first group grows: ${ratio}`);
  assert.equal(await sash.getAttribute('aria-valuenow'), String(Math.round(ratio * 100)));
  assert.ok(Math.abs(await topHeight() - initialHeight - 24) <= 1, 'arrow moves the sash 24 px');
  await sash.dblclick();
  assert.equal((await saved()).ratio, .5, 'double click resets both groups');
  assert.ok(Math.abs(await topHeight() - initialHeight) <= 1);
  await sash.press('ArrowDown');
  assert.equal((await saved()).ratio, ratio);
  assert.deepEqual(await saved(second), otherPanel, 'resizing leaves the other conversation unchanged');
  await page.screenshot({ path: path.join(output, 'two-groups.png') });
  // Side by side where two columns of 320 fit (the sidebar hidden), stacked again on the menu.
  await page.getByRole('button', { name: '收起侧栏', exact: true }).click();
  await groups().nth(0).getByRole('button', { name: '更多', exact: true }).click();
  await page.locator('.context-menu').getByRole('menuitem', { name: '改为左右排列', exact: true }).click();
  await side().and(page.locator('[data-direction="columns"]')).waitFor();
  const [left, right] = await Promise.all([groups().nth(0).boundingBox(), groups().nth(1).boundingBox()]);
  assert.ok(left.width >= 320 && right.width >= 320 && right.x >= left.x + left.width - 1, `two columns: ${JSON.stringify([left, right])}`);
  await page.screenshot({ path: path.join(output, 'columns.png') });
  // Narrow window adapts to stacked layout below 920px surface width (and back to side at 1440px).
  await page.getByRole('button', { name: '展开侧栏', exact: true }).click();
  await side().and(page.locator('[data-direction="rows"]')).waitFor();
  assert.equal((await saved()).direction, 'columns');
  await resizeWindow(app, page, 850, 820);
  await side().and(page.locator('[data-mode="stack"]')).waitFor();
  await page.screenshot({ path: path.join(output, 'narrow.png') });
  await resizeWindow(app, page, 1440, 900);
  await page.getByRole('button', { name: '收起侧栏', exact: true }).click();
  await side().and(page.locator('[data-direction="columns"]')).waitFor();
  await groups().nth(0).getByRole('button', { name: '更多', exact: true }).click();
  await page.locator('.context-menu').getByRole('menuitem', { name: '改为上下排列', exact: true }).click();
  await side().and(page.locator('[data-direction="rows"]')).waitFor();
  await page.getByRole('button', { name: '展开侧栏', exact: true }).click();
  // A low window: the group without the focus folds to its strip; a click on one of its tabs unfolds it.
  await resizeWindow(app, page, 1440, 600);
  await side().locator('.side-group[data-folded]').waitFor();
  const folded = await groups().nth(0).getAttribute('data-folded') !== null ? 0 : 1;
  assert.equal(await groups().nth(1 - folded).getAttribute('data-active'), 'true', 'the active group keeps its content');
  await groups().nth(folded).locator('.side-tabs .chat-tab-main').first().click();
  await groups().nth(1 - folded).and(page.locator('[data-folded]')).waitFor();
  assert.equal(await groups().nth(folded).getAttribute('data-folded'), null);
  await page.screenshot({ path: path.join(output, 'low.png') });
  await resizeWindow(app, page, 1440, 900);

  // The left edge resizes the panel; the width is kept.
  const edge = page.getByRole('separator', { name: '调整右侧栏宽度' });
  const before = (await side().boundingBox()).width;
  await edge.focus();
  await page.keyboard.press('ArrowLeft');
  await page.waitForFunction(width => Math.abs(document.querySelector('aside.side-panel').getBoundingClientRect().width - width - 24) <= 1, before);
  assert.equal((await saved()).width, Math.round(before + 24));
  // Hidden with its key, Ctrl+Alt+B brings it back with its tabs.
  await side().getByRole('button', { name: '收起右侧栏', exact: true }).click();
  await side().waitFor({ state: 'detached' });
  assert.equal(await pressed(filesButton()), false);
  await page.keyboard.press('Control+Alt+KeyB');
  await expectStrips([['[文件]', '活动'], ['[util.ts]', 'package.json', '~README.md']]);
  // Restored after a reload: the groups, their tabs (the preview one too), the direction, the ratio and the width.
  const kept = await saved();
  await page.reload();
  await side().waitFor();
  await expectStrips([['[文件]', '活动'], ['[util.ts]', 'package.json', '~README.md']]);
  assert.deepEqual(await saved(), kept);
  assert.ok(Math.abs((await side().boundingBox()).width - kept.width) <= 1);
  // Closing second chat tab leaves first chat's own side panel untouched.
  const chatTab = title => page.locator('.window-tabs .chat-tab').filter({ has: page.locator('.chat-tab-title', { hasText: title }) });
  await chatTab(second.title).locator('.chat-tab-close').click({ force: true });
  await expectStrips([['[文件]', '活动'], ['[util.ts]', 'package.json', '~README.md']]);
  // Closing a group's last tabs joins the groups; Ctrl/Cmd+W in the side panel closes its focused tab (not the chat tab) and keeps focus in the panel.
  for (const title of ['文件', '活动']) await tab(title).locator('.chat-tab-close').click();
  await expectStrips([['[util.ts]', 'package.json', '~README.md']]);
  const chatTabsBefore = await page.locator('.window-tabs .chat-tab').count();
  const modW = process.platform === 'darwin' ? 'Meta+w' : 'Control+w';
  await tab('util.ts').locator('.chat-tab-main').focus();
  await page.keyboard.press(modW);
  await expectStrips([['[package.json]', '~README.md']]);
  await page.waitForFunction(() => !!document.activeElement?.closest('aside.side-panel'));
  await page.keyboard.press(modW);
  await expectStrips([['[~README.md]']]);
  assert.equal(await page.locator('.window-tabs .chat-tab').count(), chatTabsBefore, 'Ctrl/Cmd+W in side panel leaves chat tabs untouched');
  await page.keyboard.press(modW);
  await side().waitFor({ state: 'detached' });
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ success: true, output }));
} catch (error) {
  await page?.screenshot({ path: path.join(output, 'failure.png') }).catch(() => {});
  console.error(error);
  process.exitCode = 1;
} finally {
  await app?.close().catch(() => {});
  privateServer.killAll();
  await rm(root, { recursive: true, force: true });
}
