import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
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
const settings = () => shell().getByRole('region', { name: '设置', exact: true });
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

async function ensureSidebarOpen() {
  const sidebar = shell().locator('#workspace-sidebar');
  if (await sidebar.isVisible()) return;
  await shell().locator('.nav-handle').click();
  await sidebar.waitFor({ state: 'visible' });
}

// Demo creates a new session on every launch, while the profile keeps the old selection.
async function openDemoChat() {
  await ensureSidebarOpen();
  const sidebar = shell().locator('.sidebar-tree');
  const folder = sidebar.locator('.workspace-row[data-workspace-id="demo-local"] .workspace-toggle');
  if (await folder.getAttribute('aria-expanded') === 'false') await folder.click();
  const liveRow = '.session-row[data-workspace-id="demo-local"][data-session-live="true"]';
  await sidebar.locator(liveRow).first().click();
  await sidebar.locator(liveRow + '.active:not([data-loading])').first().waitFor();
  await page.locator(primaryPaneSelector).locator('.message-user').first().waitFor();
}

async function openSettings() {
  if (!await settings().isVisible()) {
    await ensureSidebarOpen();
    await shell().getByRole('button', { name: '界面与连接设置', exact: true }).click();
    await settings().waitFor();
  }
  await settings().locator('nav').getByRole('button', { name: '外观与界面', exact: true }).click();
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
  const menu = page.getByRole('menu', { name: '主题操作', exact: true }).and(page.locator(':popover-open'));
  await menu.waitFor();
  return menu;
}

const fontChoices = () => settings().getByRole('radiogroup', { name: '字体', exact: true });
const fontChoice = name => fontChoices().getByRole('radio', { name, exact: true });
const fontPicker = slot => settings().locator(`.theme-font-setting[data-font-slot="${slot}"]`);
const openPopup = () => page.locator('.font-picker:popover-open');
const prefsKey = 'lectern.desktop.preferences.v1';
const storedPrefs = () => page.evaluate(key => JSON.parse(localStorage.getItem(key)), prefsKey);
// The computed family of text in each stack: the interface (inherits --font-sans) and code (--font-mono).
// Chromium quotes a family name in a computed style only when it is not an identifier ("Fira Code", but Menlo).
const leads = (value, family) => value.startsWith(`"${family}", `) || value.startsWith(`${family}, `);
const drawnFamilies = () => page.evaluate(() => {
  const code = document.body.appendChild(document.createElement('code'));
  const families = { sans: getComputedStyle(document.body).fontFamily, mono: getComputedStyle(code).fontFamily };
  code.remove();
  return families;
});

async function openPicker(slot) {
  await fontPicker(slot).locator('.font-picker-trigger').click();
  const popup = fontPicker(slot).locator('.font-picker:popover-open[data-open]');
  await popup.locator('[role="option"][data-family]:not([data-family=""])').first().waitFor();
  return popup;
}

/** The picker's rows: the default first, then the installed families (each drawn in itself), grouped for code. */
async function pickerRows(popup) {
  return popup.locator('[role="option"]').evaluateAll(nodes => nodes.map(node => ({
    family: node.dataset.family, chosen: node.dataset.chosen === 'true',
    mono: node.closest('[role="group"]')?.getAttribute('aria-label') === '等宽',
    drawnIn: node.querySelector('.font-picker-name').style.fontFamily,
  })));
}

/** On Linux the fonts are fontconfig's: whether a family is one of theirs (any of its localized names). fc-list leaves out
 * fonts it sees no characters in (Chromium lists and draws some): fc-scan reads the files in fontconfig's folders. */
function fontconfigFamilies() {
  if (process.platform !== 'linux') return undefined;
  const names = (command, args) => execFileSync(command, args, { encoding: 'utf8', maxBuffer: 64 << 20 }).split('\n')
    .flatMap(line => line.split(',')).map(name => name.trim()).filter(Boolean);
  try {
    const listed = new Set(names('fc-list', [':', 'family']));
    let scanned;
    return family => listed.has(family) || (scanned ??= new Set(names('fc-scan', ['--format', '%{family}\\n',
      ...new Set(execFileSync('fc-list', ['--format', '%{file}\\n'], { encoding: 'utf8' }).split('\n').filter(Boolean).map(path.dirname))]))).has(family);
  } catch { return undefined; }
}

/** Settings › Appearance › Fonts: Default, System, Custom; Custom picks installed families, searchable, each in itself. */
async function verifyFontChoice() {
  assert.deepEqual(await fontChoices().locator('.font-card-name').allTextContents(), ['默认', '系统', '自定义']);
  assert.equal(await fontChoice('默认').getAttribute('aria-checked'), 'true');
  // Check the compiled renderer and its actual local fonts. A computed family
  // alone still looks right if a stylesheet or a packaged font is missing.
  const loaded = await page.evaluate(async () => {
    const styles = [['Lectern Sans', 'normal', 'A'], ['Lectern Sans', 'italic', 'A'],
      ['Lectern Sans SC', '400', '中'], ['Lectern Sans SC', '500', '中'], ['Lectern Sans SC', '600', '中'],
      ['Lectern Mono', 'normal', '1'], ['Lectern Mono', 'italic', '1']];
    return Promise.all(styles.map(async ([name, style, glyph]) => {
      const faces = await document.fonts.load(`${style} 14px "${name}"`, glyph);
      return faces.some(face => face.status === 'loaded' && face.family.replace(/["']/g, '') === name);
    }));
  });
  assert.deepEqual(loaded, Array(7).fill(true));
  const samples = await fontChoices().locator('.font-card-sample').evaluateAll(nodes => nodes.map(node => getComputedStyle(node).fontFamily));
  assert.match(samples[0], /^"Lectern Sans", "Lectern Sans SC"/);
  assert.match(samples[1], /^-apple-system/);
  assert.match(await settings().locator('.font-section > p').first().textContent(), /Inter、HarmonyOS Sans、JetBrains Mono/);
  assert.equal(await settings().locator('.theme-font-setting').count(), 0, 'no pickers until Custom');
  await fontChoices().scrollIntoViewIfNeeded();
  await screenshots('theme-fonts-default');

  await fontChoice('自定义').click();
  assert.equal(await fontChoice('自定义').getAttribute('aria-checked'), 'true');
  assert.deepEqual(await settings().locator('.font-picker-value').allTextContents(), ['默认（Inter、HarmonyOS Sans）', '默认（JetBrains Mono）']);
  const rootFonts = () => page.evaluate(() => ['--font-sans', '--font-mono'].map(name => document.documentElement.style.getPropertyValue(name)));
  assert.deepEqual(await rootFonts(), ['', ''], 'nothing picked yet: the default fonts');

  // Code: the monospaced families first; only installed ones (fontconfig's on Linux), each once, each drawn in itself.
  let popup = await openPicker('customMonoFont');
  const rows = await pickerRows(popup), families = rows.slice(1);
  assert.deepEqual([rows[0].family, rows[0].chosen], ['', true]);
  assert.ok(families.length > 0, 'installed families are listed');
  assert.equal(new Set(families.map(row => row.family.toLowerCase())).size, families.length);
  for (const row of families) assert.ok(leads(row.drawnIn, row.family), `${row.family} in itself: ${row.drawnIn}`);
  const firstOther = families.findIndex(row => !row.mono);
  assert.ok(firstOther < 0 || families.slice(firstOther).every(row => !row.mono), 'monospaced families first');
  const known = fontconfigFamilies();
  if (known) for (const row of families) assert.ok(known(row.family), `${row.family} is installed`);
  const listed = name => families.find(row => row.family === name);
  for (const name of ['DejaVu Sans Mono', 'Liberation Mono', 'Menlo', 'Courier New']) if (listed(name)) assert.ok(listed(name).mono, name);
  for (const name of ['DejaVu Sans', 'Liberation Sans', 'Helvetica', 'Arial']) if (listed(name)) assert.equal(listed(name).mono, false, name);
  const mono = ['DejaVu Sans Mono', 'Liberation Mono', 'Menlo'].find(listed) ?? (families.find(row => row.mono) ?? families[0]).family;
  const ui = ['DejaVu Sans', 'Liberation Sans', 'Helvetica'].find(listed) ?? (families.find(row => !row.mono) ?? families[0]).family;
  console.log(`stage: ${families.length} installed families, ${families.filter(row => row.mono).length} monospaced; picking ${ui} / ${mono}`);

  // Search in any case, then the keyboard: arrows to the family, Enter.
  const search = popup.getByRole('combobox', { name: '搜索已安装的字体', exact: true });
  assert.ok(await search.evaluate(node => node === document.activeElement), 'the search box has the focus');
  await search.fill(mono.toUpperCase());
  const matches = await popup.locator('[role="option"]').evaluateAll(nodes => nodes.map(node => node.dataset.family));
  assert.ok(matches.length && matches.every(family => family.toLowerCase().includes(mono.toLowerCase())), matches.join(', '));
  for (let i = 0; i < matches.indexOf(mono); i++) await search.press('ArrowDown');
  await search.press('Enter');
  await openPopup().waitFor({ state: 'detached' });
  await settings().waitFor();
  assert.equal(await fontPicker('customMonoFont').locator('.font-picker-value').textContent(), mono);
  const drawn = await drawnFamilies();
  assert.ok(leads(drawn.mono, mono) && drawn.mono.includes(', "Lectern Mono", '), `code is drawn in it, Lectern's fonts after: ${drawn.mono}`);

  // The interface: a click on the family. Escape closes only the picker.
  popup = await openPicker('customUiFont');
  await popup.locator(`[role="option"][data-family="${ui}"]`).click();
  await openPopup().waitFor({ state: 'detached' });
  assert.ok(leads((await drawnFamilies()).sans, ui));
  assert.ok(leads(await settings().locator('h3').first().evaluate(node => getComputedStyle(node).fontFamily), ui));
  popup = await openPicker('customUiFont');
  assert.equal(await popup.locator('[role="option"][data-chosen="true"]').getAttribute('data-family'), ui);
  await screenshots('theme-fonts-custom-ui-open');
  await page.keyboard.press('Escape');
  await openPopup().waitFor({ state: 'detached' });
  await settings().waitFor();
  await openPicker('customMonoFont');
  await screenshots('theme-fonts-custom-mono-open');
  await page.keyboard.press('Escape');
  await mode('dark');
  await openPicker('customMonoFont');
  await screenshots('theme-fonts-dark');
  await page.keyboard.press('Escape');
  await mode('light');

  // Saved as Custom with both families; Default puts Lectern's back and keeps them for switching back.
  const prefs = await storedPrefs();
  assert.deepEqual([prefs.fontSource, prefs.customUiFont, prefs.customMonoFont, 'uiFont' in prefs], ['custom', ui, mono, false]);
  await fontChoice('默认').click();
  await page.waitForFunction(() => !document.documentElement.style.getPropertyValue('--font-sans'));
  assert.deepEqual(await rootFonts(), ['', '']);
  assert.equal(await settings().locator('.theme-font-setting').count(), 0);
  await fontChoice('自定义').click();
  assert.deepEqual(await settings().locator('.font-picker-value').allTextContents(), [ui, mono]);
  assert.ok(leads((await drawnFamilies()).mono, mono));
  return { ui, mono };
}

/** At start, preferences from before 0.4.0 (typed names): an installed one makes it Custom (in the installed spelling), one
 * that isn't goes back to the default and Settings says so; the old fields are gone. */
async function verifyFontStart(ui) {
  await page.evaluate(([key, ui]) => {
    const { customUiFont, customMonoFont, ...prefs } = JSON.parse(localStorage.getItem(key));
    localStorage.setItem(key, JSON.stringify({ ...prefs, fontSource: 'system', uiFont: ui.toLowerCase(), monoFont: 'Nonexistent Font 123' }));
  }, [prefsKey, ui]);
  await page.reload();
  await shell().waitFor();
  await page.waitForFunction(([key, ui]) => {
    const prefs = JSON.parse(localStorage.getItem(key));
    return prefs.customUiFont === ui && prefs.customMonoFont === '';
  }, [prefsKey, ui]);
  const prefs = await storedPrefs();
  assert.deepEqual([prefs.fontSource, 'uiFont' in prefs, 'monoFont' in prefs], ['custom', false, false]);
  const drawn = await drawnFamilies();
  assert.ok(leads(drawn.sans, ui) && drawn.mono.startsWith('"Lectern Mono", '), JSON.stringify(drawn));
  await openSettings();
  assert.equal(await fontChoice('自定义').getAttribute('aria-checked'), 'true');
  await settings().locator('.theme-font-note[role="status"]')
    .filter({ hasText: /^这台电脑上已没有等宽字体「Nonexistent Font 123」，已改用默认字体$/ }).waitFor();
  assert.deepEqual(await settings().locator('.font-picker-value').allTextContents(), [ui, '默认（JetBrains Mono）']);
  await fontChoices().scrollIntoViewIfNeeded();
  await screenshots('theme-fonts-missing');
  // Choosing fonts again clears the notice.
  await fontChoice('默认').click();
  await settings().locator('.theme-font-note').waitFor({ state: 'detached' });
  await closeSettings();
}

// Glass: automated runs stay solid on any machine; LECTERN_GLASS=1 turns it on without a GPU, and the system's "reduce
// transparency" or Settings › Appearance › Transparency off make it solid again.
async function verifyGlass() {
  const state = () => page.evaluate(() => ({ glass: document.documentElement.dataset.glass ?? null,
    filter: getComputedStyle(document.documentElement).getPropertyValue('--glass-filter').trim() }));
  assert.deepEqual(await state(), { glass: null, filter: 'none' }, 'an automated run has no glass');
  env.LECTERN_GLASS = '1';
  try { await restart(); } finally { delete env.LECTERN_GLASS; }
  await page.waitForFunction(() => document.documentElement.dataset.glass === 'on');
  // The system's setting is emulated both ways: macOS runners have "Reduce transparency" on, so the host's own
  // setting made the glass solid there (the app doing as it should, the check assuming it off).
  const cdp = await page.context().newCDPSession(page);
  const transparencyPref = value => cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-transparency', value }] });
  await transparencyPref('no-preference');
  assert.equal((await state()).filter, 'blur(24px) saturate(1.7)');
  await transparencyPref('reduce');
  assert.deepEqual(await state(), { glass: 'on', filter: 'none' }, 'the system reduces transparency');
  await transparencyPref('no-preference');
  assert.equal((await state()).filter, 'blur(24px) saturate(1.7)');
  await openSettings();
  const transparency = settings().getByRole('combobox', { name: '透明效果', exact: true });
  assert.equal(await transparency.inputValue(), 'auto', 'automatic by default');
  await transparency.selectOption('off');
  await page.waitForFunction(() => document.documentElement.dataset.glass === undefined);
  assert.equal((await state()).filter, 'none');
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('lectern.desktop.preferences.v1')).glass), 'off');
  await transparency.selectOption('auto');
  await page.waitForFunction(() => document.documentElement.dataset.glass === 'on');
  await closeSettings();
  await cdp.send('Emulation.setEmulatedMedia', { features: [] });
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
  await waitColor('rail-selected', '#d1d1d1');
  await closeSettings();
  await page.waitForFunction(expected => {
    const row = document.querySelector('.sidebar-tree .session-row.active');
    if (!row || document.documentElement.dataset.sidebarStyle !== 'flat') return false;
    const style = getComputedStyle(row);
    return style.backgroundColor === expected && style.boxShadow === 'none';
  }, rgb('#d1d1d1'));
  await openSettings();
  await card('纸张').click();
  await closeSettings();
  await page.waitForFunction(() => {
    const row = document.querySelector('.sidebar-tree .session-row.active');
    return document.documentElement.dataset.sidebarStyle === 'card' && row && getComputedStyle(row).boxShadow !== 'none';
  });
  await openSettings();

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
  const feedback = settings().locator('.theme-section').first();
  const importButton = feedback.getByRole('button', { name: '导入…', exact: true });
  await importButton.click();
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

  const fonts = await verifyFontChoice();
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
  // The terminal keeps its own stack: the custom monospace family first, never Lectern's fonts.
  const terminalFont = await terminal.locator('.xterm-rows').evaluate(node => getComputedStyle(node).fontFamily);
  assert.ok(leads(terminalFont, fonts.mono) && !/Lectern/.test(terminalFont), terminalFont);
  await openSettings();
  await card('晴空').click();
  await expectTerminalColor(skyLight.terminal);
  await closeSettings();
  assert.equal(await terminal.getAttribute('data-theme-fixture'), 'same-terminal');
  await verifyFontStart(fonts.ui);
  await verifyGlass();
  assert.deepEqual(pageErrors, []);
  console.log('PASS: theme schemes, persistence, live editing, import/export, deletion, font choices, installed-font pickers, migration, terminal colors and glass.');
} finally {
  try { await app?.close(); }
  finally {
    server.killAll();
    await rm(root, { recursive: true, force: true });
  }
}
