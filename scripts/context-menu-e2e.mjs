// node scripts/context-menu-e2e.mjs [packaged-executable]
// Right-click menus in the demo workspace (mock Claude, private tmux). No model request.
import assert from 'node:assert/strict';
import { _electron } from './fixtures/electron.mjs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const root = await mkdtemp(path.join(tmpdir(), 'lectern-menu-'));
const env = { ...process.env, LECTERN_LOCALE: 'zh-CN', LECTERN_USER_DATA: path.join(root, 'profile'), LECTERN_LOG_DIR: path.join(root, 'logs'), LECTERN_NODE_BINARY: process.execPath };
delete env.ELECTRON_RUN_AS_NODE; delete env.LECTERN_DEV_URL;
let app;
try {
  const executablePath = process.argv[2];
  app = await _electron.launch({ args: executablePath ? ['--demo'] : ['.', '--demo'], ...(executablePath && { executablePath: path.resolve(executablePath) }), env, timeout: 60000 });
  const page = await app.firstWindow();
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const clipboard = () => app.evaluate(({ clipboard }) => clipboard.readText());
  const menu = page.locator('.context-menu:popover-open');
  const items = () => menu.getByRole('menuitem').evaluateAll(nodes => nodes.map(node => `${node.textContent}${node.disabled ? ' [disabled]' : ''}`));
  const choose = async label => { await menu.getByRole('menuitem', { name: label, exact: false }).first().click(); await menu.waitFor({ state: 'detached' }).catch(() => menu.waitFor({ state: 'hidden' })); };
  await page.locator('.message-assistant').first().waitFor();
  await page.waitForFunction(() => document.querySelector('.session-row.active')?.getAttribute('data-status') === 'idle');

  // Conversation: copy, plain text and quoting into the composer.
  await page.locator('.message-assistant .message-content').first().click({ button: 'right' });
  assert.deepEqual((await items()).filter(label => label.startsWith('复制') || label.startsWith('引用')), ['复制全文（Markdown）', '复制纯文本', '引用到输入框']);
  await choose('复制全文');
  const reply = await clipboard();
  assert.ok(reply.trim().length > 0, 'the reply was copied');
  await page.locator('.context-toast').getByText('已复制').waitFor();
  const target = page.locator('.message-assistant .message-content').first();
  const pointer = await target.boundingBox();
  await target.click({ button: 'right', position: { x: 40, y: 12 } });
  // The menu opens on a spring (opacity and scale, out of the pointer). Once it has settled its box is the laid-out one
  // and stays put, and the focus is on its first item.
  const settled = await menu.evaluate(async node => {
    const opening = { animation: getComputedStyle(node).animationName, origin: getComputedStyle(node).transformOrigin,
      left: node.offsetLeft, top: node.offsetTop };
    await Promise.all(node.getAnimations().map(animation => animation.finished.catch(() => {})));
    const frame = () => new Promise(requestAnimationFrame);
    const box = () => { const rect = node.getBoundingClientRect(); return [rect.left, rect.top, rect.width, rect.height]; };
    const first = box();
    await frame(); await frame();
    return { ...opening, first, later: box(), laidOut: [node.offsetLeft, node.offsetTop, node.offsetWidth, node.offsetHeight],
      scale: getComputedStyle(node).scale, running: node.getAnimations().length,
      focused: document.activeElement === node.querySelector('[role="menuitem"]:not(:disabled)') };
  });
  assert.equal(settled.animation, 'context-menu-in', JSON.stringify(settled));
  assert.deepEqual([settled.running, settled.scale, settled.first, settled.focused], [0, 'none', settled.later, true], JSON.stringify(settled));
  assert.ok(settled.first.every((value, index) => Math.abs(value - settled.laidOut[index]) <= 1),
    `the settled menu is its laid-out box: ${JSON.stringify(settled)}`);
  const [originX, originY] = settled.origin.split(' ').map(parseFloat);
  assert.ok(Math.abs(settled.left + originX - (pointer.x + 40)) <= 1 && Math.abs(settled.top + originY - (pointer.y + 12)) <= 1,
    `it grows out of the pointer: ${JSON.stringify({ settled, pointer })}`);
  await page.keyboard.press('ArrowDown');
  assert.equal(await menu.evaluate(node => node.contains(document.activeElement) && document.activeElement.textContent), '复制纯文本', 'arrow keys move through the menu');
  await page.keyboard.press('Escape');
  await menu.waitFor({ state: 'hidden' });
  await page.locator('.message-assistant .message-content').first().click({ button: 'right' });
  await choose('引用到输入框');
  const draft = await page.getByRole('textbox', { name: '发送给 Claude 的消息' }).inputValue();
  assert.match(draft, /^> /, 'quoted into the composer');
  await page.getByRole('textbox', { name: '发送给 Claude 的消息' }).fill('');

  // Sidebar: conversation, folder and machine rows.
  const row = page.locator('.session-row.active');
  const sessionId = await row.getAttribute('data-session-id');
  await row.click({ button: 'right' });
  const sessionItems = await items();
  for (const label of ['打开', '在旁边分屏打开', '重新加载对话', '重命名…F2', '复制会话 ID', '复制续接命令', '归档对话运行中 [disabled]']) assert.ok(sessionItems.includes(label), `${label} in ${sessionItems}`);
  await choose('复制会话 ID');
  assert.equal(await clipboard(), sessionId);
  const [workspace] = await page.evaluate(() => window.desktop.listWorkspaces());
  await page.locator('.workspace-row').first().click({ button: 'right' });
  const folderItems = await items();
  assert.ok(folderItems.includes('重命名… [disabled]') && folderItems.includes('从侧栏移除… [disabled]'), 'the demo folder cannot be changed');
  await choose('复制路径');
  assert.equal(await clipboard(), workspace.cwd);
  await page.locator('.machine-heading').first().click({ button: 'right' });
  assert.deepEqual(await items(), ['添加项目文件夹 [disabled]', '发现这台机器上的会话 [disabled]']);
  await page.keyboard.press('Escape');

  // The side panel: the file tree's entries and a file's tab.
  await writeFile(path.join(workspace.cwd, 'menu-note.txt'), 'right-click fixture\n');
  await page.getByRole('button', { name: '浏览工作目录' }).click();
  const entry = page.locator('aside.side-panel .tree-row[role="treeitem"]').first();
  await entry.waitFor();
  const entryPath = await entry.getAttribute('data-entry-path');
  await entry.click({ button: 'right' });
  assert.ok((await items()).includes('复制路径'));
  await choose('复制路径');
  assert.equal(await clipboard(), entryPath);
  await page.locator('aside.side-panel .tree-row[data-entry-path="menu-note.txt"]').click();
  const file = page.locator('aside.side-panel .artifact-drawer[data-artifact-path="menu-note.txt"]');
  await file.getByText('right-click fixture').waitFor();
  await file.locator('.side-crumbs').click({ button: 'right' });
  const panelItems = await items();
  for (const label of ['复制路径', '复制名称', '重新读取', '关闭']) assert.ok(panelItems.includes(label), `${label} in ${panelItems}`);
  await choose('关闭');
  await file.waitFor({ state: 'detached' });
  await page.getByRole('button', { name: '浏览工作目录' }).click();
  await page.locator('aside.side-panel').waitFor({ state: 'detached' });

  // Right-clicking empty space shows nothing. A real right-click on macOS
  // also selects the word under the pointer and opens the native Copy menu,
  // whose modal tracking would then hold up quitting; dispatch the event
  // so only Lectern's own handling is exercised here.
  await page.locator('.editor-breadcrumbs .breadcrumb').first().dispatchEvent('contextmenu', { button: 2 });
  assert.equal(await menu.count(), 0);
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ ok: true, copiedReplyChars: reply.length, sessionItems, folderItems }));
} finally {
  await app?.close().catch(() => {});
  await rm(root, { recursive: true, force: true });
}
