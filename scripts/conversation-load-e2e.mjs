// npm run build && node scripts/conversation-load-e2e.mjs [packaged-executable]
// Opening a conversation (the demo: mock Claude Code in a private tmux, saved conversations written beside it; no model):
// while its first read is slow (LECTERN_DEMO_LATENCY_MS) a spinner shows in its place, never the new chat's welcome,
// and a quick read shows no spinner; a failed first read (LECTERN_DEMO_FAIL_TAG) shows why in its place with 「重试」,
// which reads it again; the sidebar's 「重新加载对话」 reads a conversation afresh (a change no incremental read sees
// shows), back where the reader was, the running one's pane untouched, and opens one that was not open.
// Screenshots in test-results/conversation-load/.
import { createPrivateTmux } from './fixtures/private-tmux.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, open, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron, resizeWindow } from './fixtures/electron.mjs';
import { refreshFolderUntil } from './fixtures/sidebar-refresh.mjs';

const output = path.resolve('test-results', 'conversation-load');
await rm(output, { recursive: true, force: true });
await mkdir(output, { recursive: true });
// macOS: under os.tmpdir() (/private/var/folders/…) the private tmux socket path passes the ~103-byte limit
// ("File name too long"), and the demo could not start.
const root = await realpath(await mkdtemp(path.join(process.platform === 'darwin' ? '/tmp' : tmpdir(), 'lectern-load-')));
const privateServer = createPrivateTmux(path.join(root, 'tmux'));
const env = { ...privateServer.env, LECTERN_LOCALE: 'zh-CN', TMPDIR: root, LECTERN_USER_DATA: path.join(root, 'profile'),
  LECTERN_NODE_BINARY: process.execPath, LECTERN_LOG_DIR: path.join(output, 'diagnostics'), LECTERN_DIAGNOSTIC_CONTENT: '0' };
delete env.ELECTRON_RUN_AS_NODE;
delete env.LECTERN_DEV_URL;
const report = {};
let app, page;

/** A saved conversation of 48 turns in the demo's folder; every message names `name`. */
async function seed(name) {
  const [workspace] = await page.evaluate(() => window.desktop.listWorkspaces());
  const config = await app.evaluate(() => process.env.CLAUDE_CONFIG_DIR);
  assert.ok(config.startsWith(root + path.sep) && workspace.cwd.startsWith(root + path.sep));
  const file = path.join(config, 'projects', workspace.cwd.replace(/[^a-z0-9-]/gi, '-'), `${randomUUID()}.jsonl`);
  const sessionId = path.basename(file, '.jsonl'), lines = [];
  let parentUuid = null;
  for (let i = 0; i < 48; i++) for (const role of ['user', 'assistant']) {
    const uuid = randomUUID(), text = role === 'user' ? `${name} 提问 ${i}` : `${name} 回复 ${i}：` + '这一段文字足够长，好让对话可以滚动。'.repeat(3 + i % 3);
    const message = role === 'user' ? { role, content: text } : { role, id: uuid, content: [{ type: 'text', text }], stop_reason: 'end_turn' };
    lines.push(JSON.stringify({ type: role, uuid, parentUuid, sessionId, cwd: workspace.cwd, timestamp: new Date(1700000000000 + lines.length * 1000).toISOString(), message }));
    parentUuid = uuid;
  }
  await writeFile(file, lines.join('\n') + '\n', { flag: 'wx' });
  return { sessionId, file };
}
const row = id => page.locator(`.session-row[data-session-id="${id}"]`);
/** A click on the row without pointing at it first (pointing reads it ahead, which the slow steps time). */
const openRow = id => row(id).evaluate(element => element.click());
const latency = ms => app.evaluate((_electron, ms) => { if (ms) process.env.LECTERN_DEMO_LATENCY_MS = String(ms); else delete process.env.LECTERN_DEMO_LATENCY_MS; }, ms);
const failing = tag => app.evaluate((_electron, tag) => { if (tag) process.env.LECTERN_DEMO_FAIL_TAG = tag; else delete process.env.LECTERN_DEMO_FAIL_TAG; }, tag);
const loading = page => page.locator('.conversation-scroll .transcript-load[data-state="loading"]');
const failed = page => page.locator('.conversation-scroll .transcript-load[data-state="failed"]');

/** Watches every frame from now: what the conversation area showed (welcome, the hidden or shown spinner, failure, messages). */
function watchFrames() {
  return page.evaluateHandle(() => {
    const seen = { welcome: 0, waiting: 0, spinner: 0, failed: 0, messages: 0, frames: 0 };
    let on = true;
    const frame = () => {
      if (!on) return;
      const area = document.querySelector('.conversation-scroll');
      seen.frames++;
      if (area?.querySelector('.welcome')) seen.welcome++;
      if (area?.querySelector('.transcript-load[data-state="loading"]:not([data-shown])')) seen.waiting++;
      if (area?.querySelector('.transcript-load[data-state="loading"][data-shown] .transcript-load-spinner')) seen.spinner++;
      if (area?.querySelector('.transcript-load[data-state="failed"]')) seen.failed++;
      if (area?.querySelector('.message')) seen.messages++;
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
    return { stop: () => { on = false; return seen; } };
  });
}
const stop = async watch => { const seen = await watch.evaluate(w => w.stop()); await watch.dispose(); return seen; };
/** The first message in view (its words) and its offset from the view's top. */
const topMessage = () => page.evaluate(() => {
  const view = document.querySelector('.conversation-scroll'), top = view.getBoundingClientRect().top;
  const first = [...view.querySelectorAll('.message')].find(message => message.getBoundingClientRect().bottom > top + 1);
  return first && { text: first.querySelector('.user-text, .markdown')?.textContent.slice(0, 7), offset: Math.round(first.getBoundingClientRect().top - top) };
});

try {
  const executable = process.argv[2];
  app = await _electron.launch({ args: executable ? ['--demo'] : ['.', '--demo'], env, ...(executable && { executablePath: path.resolve(executable) }) });
  page = await app.firstWindow();
  page.setDefaultTimeout(20000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await resizeWindow(app, page, 1280, 820);
  const liveId = await page.locator('.session-row.active[data-session-live="true"]').getAttribute('data-session-id');
  await page.locator('.message-assistant').first().waitFor();
  const [a, b, c, d] = [await seed('甲'), await seed('乙'), await seed('丙'), await seed('丁')];
  await refreshFolderUntil(page, 'demo-local', row(d.sessionId));
  for (const conversation of [a, b, c]) await row(conversation.sessionId).waitFor();

  // 1. A slow first read: the spinner in its place (after a moment), in both themes; never the welcome of a new chat.
  await latency(6000);
  let watch = await watchFrames();
  const slowFrom = Date.now();
  await openRow(a.sessionId);
  const spinner = loading(page).locator('.transcript-load-spinner');
  await spinner.waitFor({ timeout: 3000 });
  assert.equal(await loading(page).getAttribute('role'), 'status');
  assert.equal((await loading(page).innerText()).trim(), '正在读取对话…');
  await page.locator('.main-area').first().screenshot({ path: path.join(output, 'loading-light.png') });
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.waitForFunction(() => matchMedia('(prefers-color-scheme: dark)').matches);
  await page.locator('.main-area').first().screenshot({ path: path.join(output, 'loading-dark.png') });
  await page.emulateMedia({ colorScheme: 'light' });
  assert.equal(await spinner.count(), 1, 'both screenshots while it still reads');
  await latency(0);
  await page.getByText('甲 回复 47', { exact: false }).waitFor({ timeout: 30000 });
  await loading(page).waitFor({ state: 'detached' });
  report.slow = { ms: Date.now() - slowFrom, ...await stop(watch) };
  assert.equal(report.slow.welcome, 0, 'the new chat\'s welcome never shows while a conversation opens');
  assert.ok(report.slow.waiting > 0 && report.slow.spinner > 0, JSON.stringify(report.slow));

  // 2. A quick read: no spinner (it shows only after LOAD_SPINNER_DELAY_MS, 300 ms).
  watch = await watchFrames();
  const quickFrom = Date.now();
  await openRow(b.sessionId);
  await page.getByText('乙 回复 47', { exact: false }).waitFor();
  report.quick = { ms: Date.now() - quickFrom, ...await stop(watch) };
  assert.equal(report.quick.welcome, 0);
  if (report.quick.ms < 300) assert.equal(report.quick.spinner, 0, JSON.stringify(report.quick));

  // 3. A failed first read: why, in its place, with 「重试」 (once in the error banner above it, not twice); 「重试」 reads again.
  await failing('session.poll');
  await latency(1200);
  await openRow(c.sessionId);
  const failure = failed(page);
  await failure.waitFor({ timeout: 20000 });
  assert.equal(await failure.getAttribute('role'), 'alert');
  assert.match(await failure.innerText(), /无法读取这段对话[\s\S]*Rehearsed failure: session\.poll/);
  assert.equal(await page.locator('.error-banner', { hasText: 'Rehearsed failure' }).count(), 0, 'not said twice');
  await failure.screenshot({ path: path.join(output, 'failed-element.png') });
  await page.locator('.main-area').first().screenshot({ path: path.join(output, 'failed.png') });
  watch = await watchFrames();
  await failure.getByRole('button', { name: '重试', exact: true }).click();
  await loading(page).locator('.transcript-load-spinner').waitFor({ timeout: 3000 });
  await failed(page).waitFor({ timeout: 20000 });
  await failing(undefined);
  await failed(page).getByRole('button', { name: '重试', exact: true }).click();
  await page.getByText('丙 回复 47', { exact: false }).waitFor({ timeout: 20000 });
  await latency(0);
  report.failure = await stop(watch);
  assert.ok(report.failure.spinner > 0 && report.failure.failed > 0 && report.failure.welcome === 0, JSON.stringify(report.failure));

  // 4. 「重新加载对话」 on the conversation shown: read afresh, back where the reader was. An in-place change (same size,
  // far from the end) is seen by no incremental read, only by a fresh one.
  await openRow(a.sessionId);
  await page.getByText('甲 回复 47', { exact: false }).waitFor();
  const view = page.locator('.conversation-scroll');
  await page.waitForFunction(() => { const v = document.querySelector('.conversation-scroll'); return v.scrollHeight - v.clientHeight - v.scrollTop <= 2; });
  await view.hover();
  await page.mouse.wheel(0, -900);
  await page.getByRole('button', { name: '滚动到最新消息' }).waitFor();
  await page.waitForTimeout(400);
  const place = await topMessage();
  assert.match(place?.text ?? '', /^甲 (提问|回复) \d+/);
  const bytes = await readFile(a.file), at = bytes.indexOf(Buffer.from('甲 回复 46：'));
  assert.ok(at > 0 && bytes.length - at > 1024);
  const handle = await open(a.file, 'r+');
  await handle.write(Buffer.from('甲 回复 46★'), 0, Buffer.byteLength('甲 回复 46★'), at);
  await handle.close();
  // The usual read sees nothing new.
  await page.waitForTimeout(6000);
  assert.equal(await page.getByText('甲 回复 46★', { exact: false }).count(), 0);
  const before = await view.elementHandle();
  await row(a.sessionId).click({ button: 'right' });
  const menu = page.locator('.context-menu:popover-open');
  await menu.getByRole('menuitem', { name: '重新加载对话' }).waitFor();
  await page.screenshot({ path: path.join(output, 'reload-menu.png') });
  await latency(1500);
  watch = await watchFrames();
  await menu.getByRole('menuitem', { name: '重新加载对话' }).click();
  await loading(page).locator('.transcript-load-spinner').waitFor({ timeout: 3000 });
  await latency(0);
  await page.getByText('甲 回复 46★', { exact: false }).waitFor({ timeout: 20000 });
  report.reload = { ...await stop(watch), place, replaced: !await before.evaluate(element => element.isConnected) };
  await before.dispose();
  assert.ok(report.reload.replaced, 'the kept transcript went with the reader');
  assert.equal(report.reload.welcome, 0);
  await page.getByRole('button', { name: '滚动到最新消息' }).waitFor();
  await page.waitForFunction(place => {
    const view = document.querySelector('.conversation-scroll'), top = view.getBoundingClientRect().top;
    const first = [...view.querySelectorAll('.message')].find(message => message.getBoundingClientRect().bottom > top + 1);
    return first?.querySelector('.user-text, .markdown')?.textContent.slice(0, 7) === place.text && Math.abs(first.getBoundingClientRect().top - top - place.offset) <= 4;
  }, place, { timeout: 10000 });

  // 5. The running conversation: read afresh, its pane and Claude Code's process the same.
  const socket = path.join(privateServer.env.TMUX_TMPDIR, `tmux-${process.getuid()}`, `lectern-demo-${await app.evaluate(() => process.pid)}`);
  const panes = () => execFileSync('tmux', ['-S', socket, 'list-panes', '-a', '-F', '#{pane_id} #{pane_pid}'], { env: privateServer.env }).toString().trim();
  await openRow(liveId);
  await page.waitForFunction(() => document.querySelector('textarea')?.matches(':disabled, [aria-disabled="true"]') === false);
  const panesBefore = panes();
  await row(liveId).click({ button: 'right' });
  await menu.getByRole('menuitem', { name: '重新加载对话' }).click();
  await page.locator('.message-assistant').first().waitFor();
  await page.waitForFunction(() => document.querySelector('textarea')?.matches(':disabled, [aria-disabled="true"]') === false);
  assert.equal(await row(liveId).getAttribute('data-session-live'), 'true');
  assert.equal(panes(), panesBefore, 'the pane and its process are untouched');

  // 6. One not open: it opens in a new tab, read.
  const tabs = await page.locator('.chat-tab').count();
  await row(d.sessionId).click({ button: 'right' });
  await menu.getByRole('menuitem', { name: '重新加载对话' }).click();
  await page.getByText('丁 回复 47', { exact: false }).waitFor();
  assert.equal(await page.locator('.chat-tab').count(), tabs + 1);
  assert.equal(await row(d.sessionId).evaluate(element => element.classList.contains('active')), true);

  assert.deepEqual(errors, []);
  report.success = true;
} catch (error) {
  report.success = false;
  report.error = String(error.stack ?? error);
  await page?.screenshot({ path: path.join(output, 'failure.png') }).catch(() => {});
  process.exitCode = 1;
} finally {
  await app?.close().catch(() => {});
  privateServer.killAll();
  await rm(root, { recursive: true, force: true });
  await writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify({ ...report, output }));
}
