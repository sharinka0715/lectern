// Offline close-to-tray scenarios with a demo conversation in private tmux.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { _electron, recordCompletionSounds } from './fixtures/electron.mjs';
import { createPrivateTmux } from './fixtures/private-tmux.mjs';

// Keep the demo's Unix-domain tmux socket within macOS's path limit.
const root = await realpath(await mkdtemp(path.join(process.platform === 'win32' ? os.tmpdir() : '/tmp', 'lectern-tray-')));
const server = createPrivateTmux(root);
const profile = path.join(root, 'profile');
const logs = path.join(root, 'logs');
await mkdir(profile);
const env = { ...server.env, TMPDIR: root, LECTERN_LOCALE: 'zh-CN', LECTERN_USER_DATA: profile, LECTERN_SILENT_WINDOWS: '1',
  LECTERN_DIAGNOSTIC_CONTENT: '0', LECTERN_LOG_DIR: logs, LECTERN_NODE_BINARY: process.execPath,
  LECTERN_QUIT_PROMPT: '1', LECTERN_MOCK_PRESENCE: '1', LECTERN_MOCK_BLINK_MS: '0', LECTERN_MOCK_STREAM_MS: '25' };
for (const name of ['ELECTRON_RUN_AS_NODE', 'LECTERN_DEV_URL', 'LECTERN_DEMO_SSH_HOST', 'LECTERN_DEMO_KEEP_TMUX',
  'LECTERN_DEMO_LATENCY_MS', 'LECTERN_DEMO_FAIL_TAG']) delete env[name];

const timeout = 20_000;
async function until(description, condition) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const result = await condition();
    if (result) return result;
    await delay(50);
  }
  assert.fail(`Timed out waiting for ${description}`);
}

let child, exited;
try {
  const executablePath = process.argv[2];
  const app = await _electron.launch({
    env, args: executablePath ? ['--demo'] : ['.', '--demo'], ...(executablePath && { executablePath: path.resolve(executablePath) }),
  });
  child = app.process();
  // Wait for the old process itself to exit before cleaning its profile and private tmux.
  exited = child.exitCode !== null || child.signalCode !== null ? Promise.resolve() : new Promise(resolve => child.once('exit', resolve));
  const page = await app.firstWindow();
  page.setDefaultTimeout(timeout);
  const row = page.locator('.session-row.active[data-workspace-id="demo-local"][data-session-live="true"][data-status="idle"]');
  await row.waitFor();
  const sessionId = await row.getAttribute('data-session-id');
  assert.ok(sessionId);
  const config = await app.evaluate(() => process.env.CLAUDE_CONFIG_DIR);
  assert.equal(path.dirname(path.dirname(config)), root);
  const main = await app.browserWindow(page);
  const contentsId = await main.evaluate(win => win.webContents.id);
  // A hidden window can suspend painting. Keep completion notifications working
  // through the same IPC path, without playing audio on a developer's machine.
  assert.equal(await main.evaluate(win => win.webContents.getBackgroundThrottling()), true);
  // Count calls at the IPC boundary. A background reply must still
  // notify us, but there is no reason to read Git until the window returns.
  await app.evaluate(({ ipcMain, BrowserWindow }) => {
    globalThis.__trayGitReads = [];
    ipcMain.removeHandler('lectern:gitChanges');
    ipcMain.handle('lectern:gitChanges', (event, workspaceId) => {
      globalThis.__trayGitReads.push({ workspaceId, visible: BrowserWindow.fromWebContents(event.sender)?.isVisible() });
      return { kind: 'none' };
    });
  });
  const reads = () => app.evaluate(() => globalThis.__trayGitReads);
  await recordCompletionSounds(page);
  await row.waitFor();
  const visible = () => main.evaluate(win => win.isVisible());
  await page.evaluate(() => {
    window.desktop.onWindowReadable((readable, shown) => { window.__native = { readable, shown }; });
  });
  const shownByBridge = () => page.evaluate(() => window.__native?.shown === true);
  await until('initial native visibility', shownByBridge);
  const closeWindow = async () => {
    await main.evaluate(win => { win.close(); });
    await until('the same main window to be hidden', () => main.evaluate(win => !win.isDestroyed() && !win.isVisible()));
    await until('hidden and unreadable in the renderer', () => page.evaluate(() =>
      window.__native?.shown === false && window.__native?.readable === false));
    assert.equal(child.exitCode, null);
    assert.equal(child.signalCode, null);
  };
  const click = index => app.evaluate((_, index) => globalThis.__lecternTrayTest.click(index), index);
  const labels = () => app.evaluate(() => globalThis.__lecternTrayTest.labels());

  console.log('Tray: closing the main window and reopening the same page');
  await page.evaluate(() => { window.trayTestMarker = 'same page'; });
  await closeWindow();
  const records = await until('the window.hidden_to_tray diagnostic', async () => {
    const log = await readFile(path.join(logs, 'events.000.jsonl'), 'utf8');
    const records = log.split('\n').slice(0, -1).filter(Boolean).map(line => JSON.parse(line));
    return records.some(record => record.event === 'window.hidden_to_tray') && records;
  });
  assert.ok(!records.some(record => record.event === 'app.quit_request'));
  const chineseLabels = ['打开 Lectern', '显示桌面宠物', '-', '退出 Lectern'];
  assert.deepEqual(await labels(), chineseLabels);
  await click(0);
  await until('the main window to reopen from the tray menu', visible);
  await until('the renderer sees the restored window', shownByBridge);
  assert.equal(await main.evaluate(win => win.webContents.id), contentsId);
  assert.equal(await page.evaluate(() => window.trayTestMarker), 'same page');
  await page.evaluate(() => window.desktop.setLocalePreference('en'));
  assert.deepEqual(await labels(), ['Open Lectern', 'Show desktop pet', '-', 'Quit Lectern']);
  await page.evaluate(() => window.desktop.setLocalePreference('zh-CN'));
  assert.deepEqual(await labels(), chineseLabels);

  console.log('Tray: enabling the pet and receiving a reply while the main window is hidden');
  await closeWindow();
  await click(1);
  const pet = await until('the pet window', () => app.windows().find(candidate => candidate.url().endsWith('/pet.html')));
  pet.setDefaultTimeout(timeout);
  await pet.locator('.pet-sprite').waitFor();
  assert.equal(await app.evaluate(({ Menu }) => Menu.getApplicationMenu().items.find(item => item.label === '显示')
    .submenu.items.find(item => item.label === '显示桌面宠物').checked), true);
  await pet.evaluate(() => {
    window.trayPetStates = [];
    window.pet.onState(({ mainFocused, summary }) => window.trayPetStates.push({ mainFocused, summary }));
  });
  assert.equal(await visible(), false, 'Toggling the pet from the tray leaves the main window hidden');
  await click(0);
  await until('the main window to show from the tray', visible);
  const composer = page.locator('.desk-pane[data-view="primary"] .composer');
  const input = composer.getByRole('textbox', { name: '发送给 Claude 的消息', exact: true })
    .and(page.locator('textarea:not(:disabled):not([aria-disabled="true"])'));
  assert.equal(await page.evaluate(() => window.__sounds.length), 0, 'restoring history is silent');
  await until('the initial visible Git read', async () => (await reads()).length > 0);
  const beforeTurn = await reads();
  await input.fill('mock-hold');
  await composer.getByRole('button', { name: '发送消息', exact: true }).click();
  await closeWindow();
  await pet.waitForFunction(id => window.trayPetStates.some(({ mainFocused, summary }) => !mainFocused &&
    summary.items.some(item => item.sessionId === id && item.kind === 'working')), sessionId, { polling: 50 });
  await writeFile(path.join(config, 'mock-release'), '');
  await pet.waitForFunction(id => window.trayPetStates.some(({ mainFocused, summary }) => !mainFocused &&
    summary.events.some(event => event.sessionId === id && event.kind === 'done')), sessionId, { polling: 50 });
  await page.waitForFunction(() => window.__sounds.length, null, { polling: 250 });
  assert.equal(await visible(), false, 'completion never shows the main window');
  // Deliberately stay hidden past the card's 600 ms refresh delay.
  await delay(900);
  assert.deepEqual(await reads(), beforeTurn, 'no Git refresh for a hidden completion');

  console.log('Tray: icon activation and quit confirmation from a hidden window');
  await app.evaluate(() => globalThis.__lecternTrayTest.clickIcon());
  await until('the main window to reopen from the tray icon', visible);
  await page.getByText(/已收到你的消息：mock-hold/).last().waitFor();
  assert.equal(await page.evaluate(() => window.__sounds.length), 1, 'one chime across hide and restore');
  await until('one deferred Git read on return', async () => (await reads()).length > beforeTurn.length);
  assert.deepEqual((await reads()).slice(beforeTurn.length), [{ workspaceId: 'demo-local', visible: true }]);
  await closeWindow();
  await click(3);
  const dialog = page.locator('dialog.quit-dialog[open][data-phase="confirm"]');
  await dialog.locator(`.quit-session[data-workspace-id="demo-local"][data-session-id="${sessionId}"]`).waitFor();
  assert.equal(await visible(), true);
  await dialog.locator('button.quit-leave').click();
  await until('Lectern to exit', () => child.exitCode !== null || child.signalCode !== null);
  await exited;
  assert.equal(child.exitCode, 0);
  assert.equal(child.signalCode, null);
  console.log('PASS: close to tray, reopen, pet updates and quit confirmation.');
} finally {
  if (child && child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  await exited;
  server.killAll();
  await rm(root, { recursive: true, force: true });
}
