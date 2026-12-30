// npm run build && node --import tsx scripts/native-branch-ui.mjs
// Isolated synthetic history, native CLI and Electron. No model requests.
import { createPrivateTmux } from './fixtures/private-tmux.mjs';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { _electron, resizeWindow } from './fixtures/electron.mjs';
import { nativeBranchFixture } from '../tests/helpers/native-branch-fixture.ts';
import { offlineEnv } from './fixtures/offline-env.mjs';

const { root, cwd, ws, env: fixture, originalId, ids } = await nativeBranchFixture(36);
const profile = path.join(root, 'profile'), logs = path.join(root, 'logs');
await mkdir(profile);
await writeFile(path.join(profile, 'workspaces.json'), JSON.stringify([ws]));
const env = {
  ...offlineEnv(process.env, fixture.HOME), ...fixture, LECTERN_LOCALE: 'zh-CN',
  LECTERN_USER_DATA: profile, LECTERN_LOG_DIR: logs, LECTERN_DIAGNOSTIC_CONTENT: '0', LANG: 'en_US.UTF-8',
};
const privateServer = createPrivateTmux(root, { env });
const tmux = (...args) => privateServer.tmux('-f', '/dev/null', ...args).trim();
let app, page, stage = 'launch';
const row = id => page.locator(`.session-row[data-session-id="${id}"]`);
const pane = () => page.locator('.desk-pane[data-view="primary"]');
const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const box = () => pane().locator('form.composer textarea');
async function send(text) {
  await box().fill(text);
  await button(pane(), '发送消息').click();
}
const shows = id => page.locator(`.session-row[data-session-id="${id}"][aria-current="page"]`).waitFor();
const ready = id => page.waitForFunction(id => window.__observed?.[id]?.nativeInputReady, id, { timeout: 30000 });
const before = new Set([originalId]);
async function nextBranch() {
  const id = await page.waitForFunction(known =>
    [...document.querySelectorAll('.session-row[data-session-live="true"]')]
      .map(el => el.dataset.sessionId).find(id => !known.includes(id)), [...before], { timeout: 35000 });
  const value = await id.jsonValue();
  before.add(value);
  return value;
}
try {
  tmux('new-session', '-d', '-s', 'fixture-owner', '-c', cwd, 'sleep', '160');
  tmux('set-option', '-g', 'focus-events', 'on');
  app = await _electron.launch({ env: privateServer.env, args: ['.'] });
  page = await app.firstWindow();
  page.setDefaultTimeout(30000);
  await resizeWindow(app, page, 1440, 900);
  await page.waitForFunction(() => !!window.desktop);
  await page.evaluate(() => {
    window.__observed = {};
    window.desktop.onSnapshot(s => window.__observed[s.sessionId] = s);
  });
  stage = 'resume fixture';
  await row(originalId).click();
  await button(pane(), '续接会话').click();
  await button(page.getByRole('dialog', { name: '续接前设置配置文件' }), '续接').click();
  await ready(originalId);
  const sourcePane = await page.evaluate(id => window.__observed[id].paneId, originalId);
  stage = 'fork and follow new chat';
  await send('/fork');
  const firstFork = await nextBranch();
  await shows(firstFork);
  await ready(firstFork);
  const bindings = await page.evaluate(async ws =>
    (await window.desktop.discover(ws)).sessions.map(({ id, paneId }) => [id, paneId]), ws.id);
  const pairs = Object.fromEntries(bindings);
  assert.equal(pairs[firstFork], sourcePane);
  assert.notEqual(pairs[originalId], sourcePane);
  stage = 'manual switch while fork in flight';
  await send('/fork');
  await row(originalId).click();
  await shows(originalId);
  const secondFork = await nextBranch();
  // Seeing a row through sidebar polling is not proof of a completed operation.
  // Wait until the original of this second fork has a distinct resumed pane.
  await page.waitForFunction(async ({ ws, id, oldPane }) => {
    const current = (await window.desktop.discover(ws)).sessions.find(s => s.id === id);
    return !!current?.paneId && current.paneId !== oldPane;
  }, { ws: ws.id, id: firstFork, oldPane: sourcePane }, { timeout: 35000, polling: 600 });
  await page.waitForFunction(() => document.querySelector('form.composer textarea:enabled'));
  await shows(originalId);
  stage = 'keep the original open in another window';
  await row(secondFork).click();
  await shows(secondFork);
  await ready(secondFork);
  const opening = app.waitForEvent('window');
  await row(originalId).click({ button: 'right' });
  await page.getByRole('menuitem', { name: '在新窗口打开' }).click();
  const other = await opening;
  // A new chat window can start with its sidebar folded.
  await other.locator(`.session-row[data-session-id="${originalId}"][aria-current="page"]`).waitFor({ state: 'attached' });
  const answer = other.locator('.message-assistant').filter({ hasText: 'Fixture answer 35' });
  await answer.waitFor();
  const draft = other.locator('form.composer textarea:enabled');
  await draft.fill('Keep this draft');
  await other.evaluate(() => {
    window.__sessions = new Set();
    window.desktop.onSnapshot(s => window.__sessions.add(s.sessionId));
  });
  await page.bringToFront();
  stage = 'choose earlier duplicate';
  await send('/rewind');
  const picker = page.getByRole('dialog', { name: '选择回退位置' });
  await picker.waitFor();
  const selected = picker.locator(`[data-rewind-uuid="${ids[1]}"]`);
  if (!(await selected.count())) await button(picker, '加载更早的消息').click();
  await selected.waitFor();
  assert.equal(await picker.locator('button').filter({ hasText: 'Repeated prompt' }).count(), 2);
  await selected.click();
  await pane().locator('[data-rewind-choice="Restore conversation"]').click({ timeout: 45000 });
  await page.waitForFunction(id => window.__observed[id]?.turnControls?.restoredDraft === 'Repeated prompt', secondFork);
  assert.equal(await box().inputValue(), 'Repeated prompt');
  const active = await page.evaluate(id => window.__observed[id].messages.filter(m => m.rewindUuid).map(m => m.text), secondFork);
  assert.deepEqual(active, ['Prompt 0']);
  await shows(secondFork);
  assert.equal(await draft.inputValue(), 'Keep this draft');
  assert.ok(await answer.isVisible(), 'rewind cannot truncate the original');
  await other.waitForFunction(id => window.__sessions.has(id), originalId);
  assert.deepEqual(await other.evaluate(() => [...window.__sessions]), [originalId], 'cross-window snapshots stay isolated');
  console.log('Verified fork bindings, delayed response, paged duplicate rewind and independent windows.');
} catch (error) {
  console.error('Failure during ' + stage, await page?.locator('.error-banner, [role=alert], .error').allTextContents().catch(() => []));
  const output = path.resolve('test-results', 'branch-ui-' + Date.now());
  await mkdir(output, { recursive: true });
  await page?.screenshot({ path: path.join(output, 'failure.png') }).catch(() => {});
  const dump = await page?.evaluate(() => ({ text: document.body.innerText, snapshots: window.__observed })).catch(() => undefined);
  await writeFile(path.join(output, 'failure.json'), JSON.stringify(dump ?? {}));
  console.error(output);
  throw error;
} finally {
  try { await app?.close(); } finally { privateServer.cleanup(); }
}
