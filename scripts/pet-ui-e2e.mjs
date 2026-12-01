// Offline desktop pet scenarios. Each launch uses silent windows and its own private tmux.
import assert from 'node:assert/strict';
import { copyFile, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { ZipFile } from 'yazl';
import { _electron } from './fixtures/electron.mjs';
import { createPrivateTmux } from './fixtures/private-tmux.mjs';

const root = await realpath(await mkdtemp(path.join(tmpdir(), 'lectern-pet-e2e-')));
const profile = path.join(root, 'profile');
const codexHome = path.join(root, 'codex');
const results = path.resolve('test-results');
const executable = process.argv[2];
const folio = path.resolve('build/pets/folio/spritesheet.webp');
const servers = [];
const errors = [];
let run;

const workspaceId = 'demo-local';
const timeout = 25_000;
const windowsFor = (app, entry) => app.windows().filter(page => page.url().endsWith('/' + entry));
async function windowPage(app, entry) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const [page, duplicate] = windowsFor(app, entry);
    assert.ok(!duplicate, `More than one window loaded ${entry}`);
    if (page) {
      page.setDefaultTimeout(timeout);
      return page;
    }
    if (app.process().exitCode !== null || app.process().signalCode !== null) break;
    await delay(50);
  }
  throw new Error(`No window loaded ${entry}`);
}

const sprite = page => page.locator('.pet-sprite');
async function petPage(app) {
  const page = await windowPage(app, 'pet.html');
  page.on('pageerror', error => errors.push(`pet: ${error.message}`));
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await sprite(page).waitFor();
  assert.equal(windowsFor(app, 'pet.html').length, 1);
  return page;
}

async function zipPet(file, unsafe = false) {
  const zip = new ZipFile();
  zip.addBuffer(Buffer.from(JSON.stringify({
    id: 'zip-folio', displayName: 'Zip Folio', description: 'Offline fixture', spritesheetPath: 'spritesheet.webp', extra: true,
  })), 'pet.json');
  zip.addBuffer(await readFile(folio), 'spritesheet.webp');
  if (unsafe) zip.addBuffer(Buffer.from('ignored'), 'badname');
  zip.end();
  const chunks = [];
  for await (const chunk of zip.outputStream) chunks.push(chunk);
  const bytes = Buffer.concat(chunks);
  if (unsafe) {
    let entries = 0;
    for (let offset = bytes.indexOf('badname'); offset >= 0; offset = bytes.indexOf('badname', offset + 7)) {
      bytes.write('../evil', offset);
      entries++;
    }
    assert.equal(entries, 2, 'the unsafe name must be in the local and central ZIP headers');
  }
  await writeFile(file, bytes);
}

async function launch() {
  const directory = await mkdtemp('/tmp/lt-pet-');
  const server = createPrivateTmux(directory);
  servers.push(server);
  const env = {
    ...server.env, CODEX_HOME: codexHome, LECTERN_USER_DATA: profile, LECTERN_LOCALE: 'zh-CN',
    TMPDIR: root, LECTERN_LOG_DIR: path.join(profile, 'diagnostics'), LECTERN_SILENT_WINDOWS: '1',
    LECTERN_NODE_BINARY: process.execPath, LECTERN_DIAGNOSTIC_CONTENT: '0', LECTERN_QUIT_PROMPT: '1',
    LECTERN_DEMO_KEEP_TMUX: '1', LECTERN_MOCK_PRESENCE: '1', LECTERN_MOCK_BLINK_MS: '0',
  };
  for (const key of ['ELECTRON_RUN_AS_NODE', 'LECTERN_DEV_URL', 'LECTERN_DEMO_SSH_HOST', 'CLAUDE_CONFIG_DIR']) delete env[key];
  const app = await _electron.launch({
    args: executable ? ['--demo'] : ['.', '--demo'], ...(executable && { executablePath: path.resolve(executable) }),
    env, timeout: 60_000,
  });
  const child = app.process();
  const next = run = { app, child, exited: new Promise(resolve => child.once('exit', (code, signal) => resolve({ code, signal }))) };
  const page = await windowPage(app, 'index.html');
  page.on('pageerror', error => errors.push(`main: ${error.message}`));
  const live = page.locator(`.session-row[data-workspace-id="${workspaceId}"][data-session-live="true"]`);
  await live.waitFor();
  // The live row comes from discovery after setupDemo has launched the mock.
  const config = await app.evaluate(() => process.env.CLAUDE_CONFIG_DIR);
  assert.equal(typeof config, 'string', 'demo must have initialized CLAUDE_CONFIG_DIR');
  assert.equal(path.dirname(path.dirname(config)), root, 'the mock configuration must be inside this test fixture');
  assert.equal(await app.evaluate(() => typeof globalThis.__lecternPetTest?.setDnd), 'function');
  const session = await live.getAttribute('data-session-id');
  assert.ok(session, 'the sole live demo row has a session ID');
  const row = page.locator(`.session-row[data-workspace-id="${workspaceId}"][data-session-id="${session}"]`);
  // Demo mode seeds a new session on restart even though the profile is reused.
  if (await row.getAttribute('aria-current') !== 'page') await row.click();
  await row.and(page.locator('.active[data-status="idle"]')).waitFor();
  await page.locator('.message-assistant[data-source="jsonl"]:not([data-leaving])').waitFor();
  const main = await app.browserWindow(page);
  await page.evaluate(() => {
    window.desktop.onWindowReadable(readable => { window.petTestMainReadable = readable; });
  });
  await main.evaluate(win => win.focus());
  await page.waitForFunction(() => window.petTestMainReadable === true);
  return Object.assign(next, { page, main, config, session, row });
}

async function settings(page) {
  await page.getByRole('button', { name: '界面与连接设置', exact: true }).click();
  const dialog = page.locator('dialog.desktop-preferences[open]');
  await dialog.getByRole('button', { name: '桌面宠物', exact: true }).click();
  await dialog.locator('.pet-settings').waitFor();
  return dialog;
}
async function closeSettings(dialog) {
  await dialog.getByRole('button', { name: '关闭设置', exact: true }).click();
  await dialog.waitFor({ state: 'hidden' });
}
const titleToggle = dialog => dialog.getByRole('checkbox', { name: '气泡里显示对话标题', exact: true });
const enabledToggle = dialog => dialog.getByRole('checkbox', { name: '显示桌面宠物', exact: true });
const idle = ({ page, row }) => row.and(page.locator('.active[data-status="idle"]')).waitFor();
async function expectSprite(page, source) {
  const url = `lectern-pet://${source}/spritesheet`;
  await page.waitForFunction(url => {
    const el = document.querySelector('.pet-sprite');
    return el && getComputedStyle(el).backgroundImage === `url("${url}")`;
  }, url);
  assert.equal(await page.evaluate(url => new Promise((resolve, reject) => {
    const image = new Image();
    const timer = setTimeout(() => reject(new Error(`Timed out loading ${url}`)), 10_000);
    image.onload = () => { clearTimeout(timer); resolve(image.naturalWidth); };
    image.onerror = () => { clearTimeout(timer); reject(new Error(`Could not load ${url}`)); };
    image.src = url;
  }), url), 1536);
}
async function observePet(page) {
  // A short animation may finish before a Playwright poll, and no bubble is expected during DND.
  await sprite(page).evaluate(el => {
    const observation = window.petTestObservations = { jumped: false, dnd: false, events: [] };
    const frames = new MutationObserver(() => {
      if (el.dataset.row === '4') {
        observation.jumped = true;
        frames.disconnect();
      }
    });
    frames.observe(el, { attributes: true, attributeFilter: ['data-row'] });
    window.pet.onState(({ dnd, mainFocused, prefs, summary }) => {
      observation.dnd = dnd;
      observation.showTitles = prefs.showTitles;
      for (const { sessionId, kind } of summary.events) observation.events.push({ sessionId, kind, dnd, mainFocused });
    });
  });
}
async function blur({ main, page }) {
  await main.evaluate(win => win.blur());
  await page.waitForFunction(() => window.petTestMainReadable === false);
}
async function send(page, text) {
  const composer = page.locator('.composer');
  const input = composer.getByRole('textbox', { name: '发送给 Claude 的消息', exact: true })
    .and(page.locator('textarea:not(:disabled):not([aria-disabled="true"])'));
  await input.fill(text);
  await composer.getByRole('button', { name: '发送消息', exact: true }).click();
}
async function largePetBounds(app, page) {
  await page.mouse.move(-20, -20);
  await page.waitForFunction(() => {
    const el = document.querySelector('.pet-sprite[data-size="large"]');
    return el?.offsetWidth === 192 && el.offsetHeight === 208 && innerWidth === 192 && innerHeight === 208;
  });
  const win = await app.browserWindow(page);
  return win.evaluate(w => w.getBounds());
}
async function quit({ app, page, session, exited }, pet) {
  await app.evaluate(({ app }) => { app.quit(); });
  const dialog = page.locator('dialog.quit-dialog[open][data-phase="confirm"]');
  await dialog.locator(`.quit-session[data-workspace-id="${workspaceId}"][data-session-id="${session}"]`).waitFor();
  assert.equal(pet.isClosed(), false, 'the pet stays open while the user decides whether to quit');
  await Promise.all([
    pet.waitForEvent('close', { timeout }),
    dialog.locator('button.quit-leave').click(),
  ]);
  let timer;
  try {
    const deadline = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Lectern did not quit')), timeout); });
    assert.deepEqual(await Promise.race([exited, deadline]), { code: 0, signal: null });
  } finally { clearTimeout(timer); }
}

try {
  const fake = path.join(codexHome, 'pets', 'codex-folio');
  const exportDir = path.join(root, 'export');
  await mkdir(fake, { recursive: true });
  await mkdir(exportDir, { recursive: true });
  await mkdir(profile, { recursive: true });
  await mkdir(results, { recursive: true });
  await copyFile(folio, path.join(fake, 'spritesheet.webp'));
  await writeFile(path.join(fake, 'pet.json'), JSON.stringify({
    id: 'codex-folio', displayName: 'Codex Folio', description: 'Offline fixture', spritesheetPath: 'spritesheet.webp',
  }));
  const validZip = path.join(root, 'valid.zip'), unsafeZip = path.join(root, 'unsafe.zip');
  await zipPet(validZip);
  await zipPet(unsafeZip, true);

  console.log('Pet: launch the demo and enable Folio');
  const first = await launch();
  const { app, page, config, session, row } = first;
  assert.equal(windowsFor(app, 'pet.html').length, 0);
  let preferences = await settings(page);
  assert.equal(await enabledToggle(preferences).isChecked(), false);
  assert.equal(windowsFor(app, 'pet.html').length, 0);
  await enabledToggle(preferences).check();
  const pet = await petPage(app);
  await observePet(pet);
  await expectSprite(pet, 'builtin/folio');
  await closeSettings(preferences);

  console.log('Pet: held reply, jump and conversation navigation');
  await idle(first);
  const chatTitle = await row.locator('.session-title').innerText();
  assert.ok(chatTitle);
  await send(page, 'mock-hold');
  await pet.locator('.pet-root[data-mood="working"] .pet-sprite[data-row="7"]').waitFor();
  // Leave the conversation while the reply is still held. The live folder is
  // polled with the draft open, and the bubble click can immediately reopen the chat.
  await page.locator('.new-chat-button').click();
  await page.locator('.composer .draft-settings').waitFor();
  await row.and(page.locator(':not(.active)')).waitFor();
  await blur(first);
  const done = pet.locator(`.pet-bubble[data-kind="done"][data-session="${session}"]`);
  await writeFile(path.join(config, 'mock-release'), '');
  await done.locator('.pet-bubble-open').click();
  await pet.waitForFunction(() => window.petTestObservations.jumped);
  await row.and(page.locator('.active')).waitFor();
  await page.locator('.message-assistant[data-source="jsonl"]:not([data-leaving])')
    .filter({ hasText: '已收到你的消息：mock-hold' }).waitFor();
  await page.waitForFunction(() => window.petTestMainReadable === true);

  console.log('Pet: permission bubble, title privacy and DND');
  await idle(first);
  await blur(first);
  await send(page, 'pet prompt permission-late:600000');
  const card = page.locator('.composer-area section.permission-card:not([data-leaving])');
  const deny = card.locator('button[data-permission-option="3"]');
  const waiting = pet.locator(`.pet-bubble[data-kind="waiting"][data-session="${session}"]`);
  await deny.waitFor();
  await pet.locator('.pet-root[data-mood="waiting"]').waitFor();
  const waitingTitle = waiting.locator('.pet-bubble-open > span:first-child');
  await waitingTitle.hover();
  assert.equal(await waitingTitle.innerText(), `${chatTitle} 等你确认`);
  await pet.screenshot({ path: path.join(results, 'pet-window.png'), animations: 'disabled' });
  // Leave the pet: a pointer left resting there would land on the sprite once the bubble goes and
  // open its hover panel whenever a conversation is listed, keeping the window expanded.
  await pet.mouse.move(-20, -20);

  // The pet follows the color scheme chosen in the main window (both install theme/runtime.ts): a scheme
  // written to the preferences reaches the pet through the storage event, and Paper again removes it.
  const preferencesKey = 'lectern.desktop.preferences.v1';
  const savedPreferences = await page.evaluate(key => localStorage.getItem(key), preferencesKey);
  await page.evaluate(([key, value]) => localStorage.setItem(key, JSON.stringify({ ...JSON.parse(value ?? '{}'), colorTheme: 'lagoon' })),
    [preferencesKey, savedPreferences]);
  await pet.waitForFunction(() => document.getElementById('lectern-theme')?.textContent?.includes('--page-surface-raised:light-dark(#fcfdfe,'));
  await page.evaluate(([key, value]) => value === null ? localStorage.removeItem(key) : localStorage.setItem(key, value), [preferencesKey, savedPreferences]);
  await pet.waitForFunction(() => !document.getElementById('lectern-theme'));

  async function denyPermission() {
    await deny.click();
    await card.waitFor({ state: 'detached' });
    await pet.locator('.pet-root:not([data-mood="waiting"])').waitFor();
    await waiting.waitFor({ state: 'detached' });
    await idle(first);
  }
  await denyPermission();

  // Verify privacy with a fresh event so opening Settings does not race the eight-second bubble.
  preferences = await settings(page);
  await titleToggle(preferences).uncheck();
  await pet.waitForFunction(() => window.petTestObservations.showTitles === false);
  await closeSettings(preferences);
  await blur(first);
  await send(page, 'pet private prompt permission-late:600000');
  await deny.waitFor();
  await waitingTitle.and(pet.getByText('有对话等你确认', { exact: true })).waitFor();
  assert.equal(await waiting.locator('.pet-secondary').count(), 0);
  await denyPermission();

  await blur(first);
  await app.evaluate(() => globalThis.__lecternPetTest.setDnd(60));
  await pet.waitForFunction(() => window.petTestObservations.dnd);
  await send(page, 'pet DND prompt permission-late:600000');
  await deny.waitFor();
  await pet.waitForFunction(sessionId => window.petTestObservations.events.some(event =>
    event.sessionId === sessionId && event.kind === 'waiting' && event.dnd && !event.mainFocused), session);
  await pet.locator('.pet-root[data-mood="waiting"]').waitFor();
  assert.equal(await waiting.count(), 0);

  console.log('Pet: Codex library, ZIP import, export and deletion');
  preferences = await settings(page);
  const grid = preferences.getByRole('radiogroup', { name: '形象', exact: true });
  const codex = grid.getByRole('radio', { name: 'Codex Folio', exact: true });
  await codex.getByText('来自 Codex', { exact: true }).waitFor();
  await codex.click();
  await expectSprite(pet, 'codex/codex-folio');
  const importer = preferences.getByRole('button', { name: '导入…', exact: true });
  await app.evaluate((_, file) => { globalThis.__lecternPetTest.importPath = file; }, validZip);
  await importer.click();
  const imported = grid.getByRole('radio', { name: 'Zip Folio', exact: true });
  await imported.getByText('已导入', { exact: true }).waitFor();
  await grid.getByRole('radio', { name: 'Zip Folio', exact: true, checked: true }).waitFor();
  await expectSprite(pet, 'imported/zip-folio');
  await app.evaluate((_, file) => { globalThis.__lecternPetTest.importPath = file; }, unsafeZip);
  await importer.click();
  await preferences.locator('.pet-settings-error[role="alert"]').filter({ hasText: 'zip 内容不安全或格式不对' }).waitFor();
  await app.evaluate((_, dir) => { globalThis.__lecternPetTest.exportDir = dir; }, exportDir);
  const options = grid.getByRole('button', { name: 'Zip Folio 的选项', exact: true });
  const menu = preferences.getByRole('menu', { name: 'Zip Folio 的选项', exact: true });
  await options.click();
  await menu.getByRole('menuitem', { name: '导出…', exact: true }).click();
  await menu.waitFor({ state: 'hidden' });
  await options.click(); // The options button is disabled until the export IPC has settled.
  assert.deepEqual(Object.keys(JSON.parse(await readFile(path.join(exportDir, 'zip-folio', 'pet.json'), 'utf8'))).sort(),
    ['description', 'displayName', 'id', 'spritesheetPath']);
  await menu.getByRole('menuitem', { name: '删除', exact: true }).click();
  const confirmation = page.locator('dialog.confirm-action[open]');
  await confirmation.getByRole('button', { name: '确认删除', exact: true }).click();
  await confirmation.waitFor({ state: 'hidden' });
  await imported.waitFor({ state: 'detached' });
  await grid.getByRole('radio', { name: '小书', exact: true, checked: true }).waitFor();
  await expectSprite(pet, 'builtin/folio');

  console.log('Pet: resize, quit and restore the same profile');
  await preferences.getByRole('group', { name: '大小', exact: true }).getByRole('button', { name: '大', exact: true }).click();
  const bounds = await largePetBounds(app, pet);
  await preferences.locator('.pref-section').evaluate(section => { section.scrollTop = 0; });
  await page.screenshot({ path: path.join(results, 'pet-settings.png'), animations: 'disabled' });
  await closeSettings(preferences);
  await quit(first, pet);
  const saved = JSON.parse(await readFile(path.join(profile, 'pet-window.json'), 'utf8'));
  assert.deepEqual([saved.version, saved.x, saved.y], [1, bounds.x, bounds.y]);

  const second = await launch();
  const restored = await petPage(second.app);
  await expectSprite(restored, 'builtin/folio');
  assert.deepEqual(await largePetBounds(second.app, restored), bounds);
  preferences = await settings(second.page);
  assert.equal(await enabledToggle(preferences).isChecked(), true);
  await closeSettings(preferences);
  await quit(second, restored);
  assert.deepEqual(errors, []);
  console.log('PASS: desktop pet notifications, privacy, import/export, position restoration and quit');
} finally {
  if (run && run.child.exitCode === null && run.child.signalCode === null) {
    run.child.kill('SIGKILL');
    await run.exited;
  }
  for (const server of servers) {
    server.killAll();
    await rm(server.dir, { recursive: true, force: true });
  }
  await rm(root, { recursive: true, force: true });
}
