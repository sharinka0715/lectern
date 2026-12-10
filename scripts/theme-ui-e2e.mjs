import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { _electron, resizeWindow } from './fixtures/electron.mjs';
import { createPrivateTmux } from './fixtures/private-tmux.mjs';

// Keep the demo's Unix-domain tmux socket within macOS's path limit (its temporary folder is long).
const root = await realpath(await mkdtemp(path.join(process.platform === 'win32' ? os.tmpdir() : '/tmp', 'lectern-theme-')));
const server = createPrivateTmux(root);
const profile = path.join(root, 'profile');
const output = path.resolve('test-results');
await mkdir(profile);
await mkdir(output, { recursive: true });
const env = { ...server.env, LECTERN_LOCALE: 'zh-CN', LECTERN_USER_DATA: profile, LECTERN_SILENT_WINDOWS: '1',
  LECTERN_DIAGNOSTIC_CONTENT: '0', LECTERN_LOG_DIR: path.join(root, 'logs'), LECTERN_NODE_BINARY: process.execPath };
for (const name of ['ELECTRON_RUN_AS_NODE', 'LECTERN_DEV_URL', 'LECTERN_DEMO_SSH_HOST', 'LECTERN_DEMO_KEEP_TMUX',
  'LECTERN_DEMO_LATENCY_MS', 'LECTERN_DEMO_FAIL_TAG', 'LECTERN_QUIT_PROMPT']) delete env[name];

let app, page;
const pageErrors = [];
const presetNames = ['纸张', '经典', '青竹', '晴空'];
const skyLight = { surface: '#ffffff', accent: '#215ae8', terminal: '#f6f8fd' };
const skyDarkSurface = '#1a1d23';
const shell = () => page.locator('.desktop-window > .app-shell');
const primaryPaneSelector = '.desktop-window > .app-shell .desk-pane[data-view="primary"]';
const settings = () => shell().getByRole('dialog', { name: '设置', exact: true });
const editor = () => settings().locator('.theme-editor');
const schemes = () => settings().getByRole('radiogroup', { name: '配色方案', exact: true });
const card = name => schemes().getByRole('radio', { name, exact: true });
const selectedCard = name => card(name).and(page.locator('[aria-checked="true"]'));
const themesStored = () => page.evaluate(() => JSON.parse(localStorage.getItem('lectern.themes.v1') ?? '{"themes":[]}').themes);
const screenshots = name => page.screenshot({ path: path.join(output, name + '.png'), animations: 'disabled' });
const rgb = hex => 'rgb(' + hex.slice(1).match(/../g).map(channel => parseInt(channel, 16)).join(', ') + ')';

async function launch() {
  const executablePath = process.argv[2];
  app = await _electron.launch({
    env, args: executablePath ? ['--demo'] : ['.', '--demo'], ...(executablePath && { executablePath: path.resolve(executablePath) }),
  });
  page = await app.firstWindow();
  page.setDefaultTimeout(20_000);
  page.on('pageerror', error => pageErrors.push(error.message));
  await resizeWindow(app, page, 1440, 920);
  await shell().waitFor();
}

async function restart() {
  // The old instance holds the profile's single-instance lock until its process exits: on macOS that can
  // be after close() returns, and an instance launched meanwhile quits at once.
  const child = app.process();
  const exited = child.exitCode !== null || child.signalCode !== null ? Promise.resolve() : new Promise(resolve => child.once('exit', resolve));
  await app.close();
  await exited;
  app = undefined;
  await launch();
}

// Demo creates a new session on every launch, while the profile keeps the old selection.
async function openDemoChat() {
  const sidebar = shell().locator('.sidebar-tree');
  const folder = sidebar.locator('.workspace-row[data-workspace-id="demo-local"] .workspace-toggle');
  if (await folder.getAttribute('aria-expanded') === 'false') await folder.click();
  const liveRow = '.session-row[data-workspace-id="demo-local"][data-session-live="true"]';
  await sidebar.locator(liveRow).first().click();
  await sidebar.locator(liveRow + '.active:not([data-loading])').first().waitFor();
  await page.locator(primaryPaneSelector).locator('.message-user').first().waitFor();
}

async function openSettings() {
  await shell().getByRole('button', { name: '界面与连接设置', exact: true }).click();
  await settings().waitFor();
}

async function closeSettings() {
  await settings().getByRole('button', { name: '关闭设置', exact: true }).click();
  await settings().waitFor({ state: 'detached' });
}

async function mode(value) {
  await settings().getByRole('combobox', { name: '界面主题', exact: true }).selectOption(value);
  await page.locator('html[data-theme="' + value + '"]').waitFor({ state: 'attached' });
}

async function waitColor(token, hex) {
  await page.waitForFunction(([property, expected]) => {
    const probe = document.createElement('span');
    probe.hidden = true;
    probe.style.color = 'var(--' + property + ')';
    document.body.append(probe);
    const color = getComputedStyle(probe).color;
    probe.remove();
    return color === expected;
  }, [token, rgb(hex)]);
}

async function waitWindowColors() {
  const end = Date.now() + 10_000;
  let colors;
  while (Date.now() < end) {
    try { colors = JSON.parse(await readFile(path.join(profile, 'window-colors.json'), 'utf8')); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (colors?.light.background === skyLight.surface && colors?.dark.background === skyDarkSurface) return;
    await delay(100);
  }
  assert.fail('Window colors did not persist sky: ' + JSON.stringify(colors));
}

async function editAccent() {
  await settings().getByRole('button', { name: '新建主题', exact: true }).click();
  await editor().getByRole('heading', { name: '编辑主题', exact: true }).waitFor();
  const base = editor().locator('label > select');
  assert.deepEqual(await base.locator('option').allTextContents(), presetNames);
  assert.equal(await base.inputValue(), 'sky');
  assert.equal(await editor().getByRole('button', { name: '浅色', exact: true }).getAttribute('aria-pressed'), 'true');
  const row = editor().locator('.theme-color-row[data-token="accent"]');
  const accent = row.locator('input.theme-hex[type="text"]').and(row.getByLabel('强调色', { exact: true }));
  await row.locator('input[type="color"]').and(row.getByLabel('选择强调色', { exact: true })).waitFor();
  await accent.fill('#aa3366');
  await accent.press('Enter');
  await waitColor('accent', '#aa3366');
  assert.equal(await page.locator('html').getAttribute('data-theme-preview'), 'light');
}

async function actions(name) {
  const container = schemes().locator('.theme-card').filter({ has: page.getByRole('radio', { name, exact: true }) });
  await container.getByRole('button', { name: '主题操作', exact: true }).click();
  const menu = settings().getByRole('menu', { name: '主题操作', exact: true }).and(page.locator(':popover-open'));
  await menu.waitFor();
  return menu;
}

try {
  await launch();
  await openSettings();
  await mode('light');
  await waitColor('surface', '#f8f4ec');
  assert.deepEqual(await schemes().getByRole('radio').allTextContents(), presetNames);
  await selectedCard('纸张').waitFor();
  assert.equal(await page.locator('#lectern-theme').count(), 0);
  await screenshots('theme-cards');

  await closeSettings();
  await openDemoChat();
  await openSettings();
  await card('经典').click();
  await waitColor('rail-selected', '#ebebeb');
  await page.waitForFunction(expected => {
    const row = document.querySelector('.sidebar-tree .session-row.active');
    if (!row || document.documentElement.dataset.sidebarStyle !== 'flat') return false;
    const style = getComputedStyle(row);
    return style.backgroundColor === expected && style.boxShadow === 'none';
  }, rgb('#ebebeb'));
  await card('纸张').click();
  await page.waitForFunction(() => {
    const row = document.querySelector('.sidebar-tree .session-row.active');
    return document.documentElement.dataset.sidebarStyle === 'card' && row && getComputedStyle(row).boxShadow !== 'none';
  });

  await card('晴空').click();
  await waitColor('surface', skyLight.surface);
  await mode('dark');
  await waitColor('surface', skyDarkSurface);
  await waitWindowColors();
  await closeSettings();
  await screenshots('theme-sky-dark');
  await restart();
  await waitColor('surface', skyDarkSurface);
  assert.equal(await page.locator('html').getAttribute('data-color-theme'), 'sky');

  await openSettings();
  await mode('light');
  await editAccent();
  await screenshots('theme-editor');
  await editor().getByRole('button', { name: '取消', exact: true }).click();
  await waitColor('accent', skyLight.accent);
  assert.equal((await themesStored()).length, 0);
  await editAccent();
  await closeSettings();
  await waitColor('accent', skyLight.accent);
  assert.equal((await themesStored()).length, 0);
  await openSettings();
  await editAccent();
  await editor().getByRole('button', { name: '保存', exact: true }).click();
  const custom = '晴空 副本';
  await selectedCard(custom).waitFor();
  const saved = await themesStored();
  assert.equal(saved.length, 1);
  await restart();
  await waitColor('accent', '#aa3366');
  assert.equal(await page.locator('html').getAttribute('data-color-theme'), saved[0].id);

  await openSettings();
  const exported = path.join(root, 'export.lectern-theme.json');
  const imported = path.join(root, 'import.lectern-theme.json');
  await app.evaluate((_, { exported, imported }) => {
    globalThis.__lecternThemeTest.exportPath = exported;
    globalThis.__lecternThemeTest.importPath = imported;
  }, { exported, imported });
  const menu = await actions(custom);
  await menu.getByRole('menuitem', { name: '导出…', exact: true }).click();
  await menu.waitFor({ state: 'hidden' });
  const expected = { lecternTheme: 1, name: custom, base: 'sky', light: { accent: '#aa3366' }, dark: {} };
  let exportedText;
  const end = Date.now() + 10_000;
  while (Date.now() < end) {
    try { exportedText = await readFile(exported, 'utf8'); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (exportedText?.endsWith('\n')) break;
    await delay(100);
  }
  assert.equal(exportedText, JSON.stringify(expected, null, 2) + '\n');

  await writeFile(imported, JSON.stringify({ ...expected, light: { accent: 'url(x)' } }));
  const importButton = settings().getByRole('button', { name: '导入…', exact: true });
  await importButton.click();
  const feedback = settings().locator('.theme-section');
  const alert = feedback.getByRole('alert');
  await alert.waitFor();
  assert.match(await alert.textContent(), /不是有效颜色.*url\(x\)/);
  assert.equal((await themesStored()).length, 1);
  await writeFile(imported, JSON.stringify({ ...expected, light: { accent: '#ab4455', unknown: '#000' } }));
  const notice = feedback.getByRole('status').filter({ hasText: /^已导入，忽略了 1 个未知颜色$/ });
  await Promise.all([notice.waitFor(), importButton.click()]);
  const importedName = custom + ' (2)';
  await selectedCard(importedName).waitFor();
  assert.equal((await themesStored()).length, 2);
  await alert.waitFor({ state: 'hidden' });
  await waitColor('accent', '#ab4455');

  const deleteMenu = await actions(importedName);
  await deleteMenu.getByRole('menuitem', { name: '删除', exact: true }).click();
  assert.equal((await themesStored()).length, 2);
  await deleteMenu.getByRole('menuitem', { name: '确认删除', exact: true }).click();
  await deleteMenu.waitFor({ state: 'hidden' });
  await card(importedName).waitFor({ state: 'detached' });
  await selectedCard('纸张').waitFor();
  await waitColor('surface', '#f8f4ec');

  const monoFont = settings().getByLabel('等宽字体', { exact: true });
  await monoFont.fill('Nonexistent Font 123');
  const fontNote = settings().locator('.theme-font-note[role="status"]')
    .filter({ hasText: /^本机未检测到这个字体，已回退到默认字体$/ });
  await fontNote.waitFor();
  assert.equal(await monoFont.getAttribute('aria-describedby'), await fontNote.getAttribute('id'));
  await page.waitForFunction(() => getComputedStyle(document.documentElement)
    .getPropertyValue('--font-mono').trim().startsWith('"Nonexistent Font 123"'));
  await closeSettings();

  await openDemoChat();
  const primaryPane = page.locator(primaryPaneSelector);
  await primaryPane.locator('.editor-actions').getByTitle('查看终端原屏', { exact: true }).click();
  await primaryPane.locator('.terminal-panel button[data-terminal-action="take"]').click();
  const terminalSelector = primaryPaneSelector + ' .terminal-panel[data-terminal-control="true"] .terminal-grid > .xterm';
  const terminal = page.locator(terminalSelector);
  await terminal.waitFor({ state: 'attached' });
  await terminal.evaluate(node => { node.dataset.themeFixture = 'same-terminal'; });
  const expectTerminalColor = hex => page.waitForFunction(([selector, expected]) => {
    const root = document.querySelector(selector);
    if (!root) return false;
    return ['.xterm-viewport', '.xterm-scrollable-element'].every(part => {
      const node = root.querySelector(part);
      return node && getComputedStyle(node).backgroundColor === expected;
    });
  }, [terminalSelector, rgb(hex)]);
  await expectTerminalColor('#fdfaf3');
  await openSettings();
  await card('晴空').click();
  await expectTerminalColor(skyLight.terminal);
  await closeSettings();
  assert.equal(await terminal.getAttribute('data-theme-fixture'), 'same-terminal');
  assert.deepEqual(pageErrors, []);
  console.log('PASS: theme schemes, persistence, live editing, import/export, deletion, fonts and terminal colors.');
} finally {
  try { await app?.close(); }
  finally {
    server.killAll();
    await rm(root, { recursive: true, force: true });
  }
}
