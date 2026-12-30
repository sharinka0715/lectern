// npm run bundle && npm run bench:renderer -- --turns 3000 --seconds 8 --switches 8
// CDP task time, style work and frame intervals. Timings are observations, never CI thresholds.
import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { _electron, resizeWindow } from './fixtures/electron.mjs';
import { loadLongHistoryPages, memorySampler, seedLongHistory, waitForLongHistory } from './fixtures/long-history.mjs';
import { offlineEnv } from './fixtures/offline-env.mjs';
import { createPrivateTmux } from './fixtures/private-tmux.mjs';
import { refreshFolderUntil } from './fixtures/sidebar-refresh.mjs';
import { openKept } from './fixtures/tabs.mjs';

const { values } = parseArgs({ options: {
  memory: { type: 'boolean' }, turns: { type: 'string' }, seconds: { type: 'string' }, sidebar: { type: 'string' }, switches: { type: 'string' },
} });
const switches = Number(values.switches ?? 0);
assert.ok(Number.isSafeInteger(switches) && switches >= 0, '--switches must be a nonnegative integer');
assert.ok(!values.memory || switches, '--memory needs --switches N');
const sidebar = values.sidebar === undefined ? undefined : Number(values.sidebar);
if (sidebar !== undefined) assert.ok(Number.isSafeInteger(sidebar) && sidebar >= 0, 'invalid --sidebar');
const turns = Number(values.turns ?? 3000), seconds = Number(values.seconds ?? 8);
assert.ok(Number.isSafeInteger(turns) && turns > 0, '--turns must be a positive integer');
assert.ok(Number.isSafeInteger(seconds) && seconds > 0 && seconds * 1000 <= 2147483647, 'invalid --seconds');
const started = performance.now();
const log = (phase, data) => console.log(JSON.stringify({
  phase, elapsedMs: Math.round(performance.now() - started), ...data,
}));

function difference(begin, end) {
  const fields = ['TaskDuration', 'ScriptDuration', 'LayoutDuration', 'RecalcStyleDuration',
    'RecalcStyleCount', 'LayoutCount', 'Nodes', 'JSHeapUsedSize'];
  return Object.fromEntries(fields.map(k => [k, +(end[k] - begin[k]).toFixed(5)]));
}

// Optional, in this disposable demo only. Keep an actual archive open and vary
// the number of discovered (mostly off-screen) siblings without spawning CLIs.
async function simulateDiscovery(app, discovered, sessionId) {
  await app.evaluate(({ BrowserWindow, ipcMain }, { extra, discovery, id }) => {
    for (let i = 0; i < extra; i++) discovery.sessions.push({
      id: 'bench-history-' + i, updatedAt: new Date(1680000000000 - i * 1000).toISOString(),
      title: 'Archived ' + i, path: '/tmp/fixture/' + i + '.jsonl', mapping: 'unbound', status: 'history',
      replyProgress: { inode: String(i + 1), offset: 811 },
    });
    ipcMain.removeHandler('lectern:discover');
    ipcMain.handle('lectern:discover', () => discovery);
    const wc = BrowserWindow.getFocusedWindow().webContents;
    const send = wc.send.bind(wc);
    wc.send = (channel, ...args) => {
      if (channel === 'lectern:snapshot' && args[0].sessionId === id) {
        const { messages, _messagesSeq, _messagesReuseSeq, _messagesPatch, ...meta } = args[0];
        globalThis.benchFrame = { send, meta, seq: _messagesSeq ?? _messagesReuseSeq,
          last: (!_messagesPatch?.suffix && messages?.at(-1)) || globalThis.benchFrame?.last };
      }
      return send(channel, ...args);
    };
    globalThis.endBenchFrame = () => { wc.send = send; delete globalThis.benchFrame; };
  }, { extra: sidebar, discovery: discovered, id: sessionId });
}

async function traceUpdates(app, page, metrics, stream) {
  await delay(750);
  await page.evaluate(() => {
    const save = Storage.prototype.setItem;
    let writes = 0, characters = 0;
    Storage.prototype.setItem = function (key, value) {
      if (key.startsWith('lectern.sidebar-receipts.')) { writes++; characters += value.length; }
      return Reflect.apply(save, this, [key, value]);
    };
    window.finishStorageTrace = () => { Storage.prototype.setItem = save; return { writes, characters }; };
  });
  const before = await metrics();
  await app.evaluate(async (_, { streaming, count }) => {
    const { send, last, meta, seq } = globalThis.benchFrame;
    if (!seq || !last) throw new Error('Missing archive snapshot');
    let base = seq;
    for (let i = 0; i < 40; i++) {
      const done = i === 39, next = base + 100;
      const status = done ? 'idle' : 'working';
      const update = streaming ? {
        status, navigationStatus: status, paneId: '%9999',
        transcriptPosition: { inode: '42', offset: 100000 + i * 1000 },
        messages: [{ ...last, status: done ? 'complete' : 'streaming', text: 'streaming-iteration ' + i }],
        _messagesSeq: next, _messagesPatch: { base, prefix: count * 2 - 1, suffix: 0 },
      } : { _messagesReuseSeq: seq };
      send('lectern:snapshot', { ...meta, screenCapturedAt: new Date().toISOString(), ...update });
      base = next;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    if (streaming) globalThis.endBenchFrame();
  }, { streaming: stream, count: turns });
  if (stream) await page.locator('.conversation-scroll .message').last().getByText('streaming-iteration 39', { exact: true }).waitFor();
  await delay(750);
  const after = await metrics();
  const rows = await page.locator('.conversation-scroll .message').count();
  assert.equal(rows, 2 * turns, 'a refresh lost part of the conversation');
  assert.equal(await page.locator('.conversation-scroll .message').first().locator('.user-text').textContent(), '问题 0');
  log(stream ? 'stream' : 'heartbeat', { sidebar, updates: 40, rows,
    ...await page.evaluate(() => window.finishStorageTrace()), ...difference(before, after) });
}

// Count rows on the actual main-to-preload channel. Ignore other chats,
// invoke replies, control messages and the contents of each row.
async function trackPushes(app, page, sessionId) {
  const win = await app.browserWindow(page);
  await win.evaluate(({ webContents: wc }, id) => {
    const send = wc.send.bind(wc);
    let packets = 0, rows = 0;
    wc.send = (channel, ...args) => {
      if (channel === 'lectern:snapshot' && args[0]?.sessionId === id) {
        packets++;
        rows += args[0].messages?.length ?? 0;
      }
      return send(channel, ...args);
    };
    wc.finishCountingRows = done => {
      const result = { packets, rows };
      packets = rows = 0;
      if (done) { wc.send = send; delete wc.finishCountingRows; }
      return result;
    };
  }, sessionId);
  return done => win.evaluate(({ webContents: wc }, done) => wc.finishCountingRows(done), done);
}

async function switchHistory(app, page, metrics, live, row, counter) {
  const memory = values.memory ? await memorySampler(app, page) : undefined;
  const samples = [], start = await metrics();
  let reused = 0;
  for (let i = 0; i < switches; i++) {
    // A strong reference here would keep a supposedly evicted DOM alive.
    await page.evaluate(() => {
      window.benchRow = new WeakRef(document.querySelector('.conversation-scroll article.message'));
    });
    await live.evaluate(el => el.click());
    await page.waitForFunction(() => document.querySelector('.session-row.active[data-session-live="true"]'));
    await delay(280);
    const before = performance.now();
    // The driver's evaluate can take longer than the click and the
    // renderer's next frame. Compare durations, never clocks across processes.
    if (memory) await row.evaluate(el => {
      const start = performance.now();
      el.click();
      const dispatchMs = performance.now() - start;
      requestAnimationFrame(() => {
        window.benchTiming = { dispatchMs, nextFrameMs: performance.now() - start };
      });
    });
    else await row.evaluate(el => el.click());
    const clickReturnedMs = performance.now() - before;
    await waitForLongHistory(page, turns);
    const totalMs = performance.now() - before;
    samples.push(Math.round(totalMs));
    const { retained, timing } = await page.evaluate(() => {
      const old = window.benchRow.deref(), timing = window.benchTiming;
      delete window.benchRow;
      delete window.benchTiming;
      return { retained: !!old && old === document.querySelector('.conversation-scroll article.message'), timing };
    });
    if (retained) reused++;
    if (memory) {
      assert.ok(timing && timing.nextFrameMs >= timing.dispatchMs, 'missing click frame');
      log('switch timing', { through: i + 1, clickReturnedMs, totalMs, ...timing });
    }
    await delay(450);
    // Never mix this run's aggregate task duration with a timing-only run.
    if (memory && (!i || (i + 1) % 10 === 0 || i + 1 === switches))
      log('memory', { through: i + 1, ...await memory() });
  }
  log('switches', { samples, reused, ...await counter(true), ...difference(start, await metrics()) });
}

async function history(app, page, metrics) {
  const [ws] = await page.evaluate(() => window.desktop.listWorkspaces());
  const { sessionId } = await seedLongHistory(app, ws, turns);
  const row = page.locator(`.session-row[data-session-id="${sessionId}"]`);
  await refreshFolderUntil(page, ws.id, row);
  if (sidebar !== undefined) {
    const discovered = await page.evaluate(id => window.desktop.discover(id), ws.id);
    assert.ok(discovered.sessions.some(item => item.id === sessionId));
    await simulateDiscovery(app, discovered, sessionId);
    await refreshFolderUntil(page, ws.id, row);
    if (sidebar) await page.waitForFunction(id => Object.keys(localStorage).some(key =>
      key.startsWith('lectern.sidebar-receipts.v2:') && localStorage.getItem(key).includes('bench-history-' + id)), sidebar - 1);
  }
  const live = page.locator('.session-row[data-session-live="true"]').first();
  const counter = switches ? await trackPushes(app, page, sessionId) : undefined;
  if (switches) await openKept(page, live);
  const before = await metrics(), start = performance.now();
  if (switches) await openKept(page, row);
  else await row.click();
  await page.getByText('问题 ' + (turns - 1), { exact: true }).waitFor();
  const initialMs = Math.round(performance.now() - start);
  const messages = page.locator('.conversation-scroll .message');
  await delay(600);
  log('first page', { turns, initialMs, messages: await messages.count() });
  await loadLongHistoryPages(page, turns, data => log('loading history', data));
  await delay(750);
  let loaded = await metrics();
  const count = await messages.count();
  assert.equal(count, 2 * turns);
  const openMs = Math.round(performance.now() - start - 1350);
  const elements = await page.locator('.transcript-slot').first().evaluate(slot => slot.getElementsByTagName('*').length);
  log('loaded', { count, elements, openMs, ...difference(before, loaded) });
  if (counter) {
    log('history pushes', await counter(false));
    await switchHistory(app, page, metrics, live, row, counter);
    loaded = await metrics();
  }
  await delay(6000);
  const idle = await metrics();
  log('idle', difference(loaded, idle));
  // The reader follows the last reply until a wheel, pointer or key event.
  // Pure programmatic scrolling would be undone by the next scroll handler.
  const timing = await page.evaluate(async () => {
    const view = document.querySelector('.conversation-scroll');
    const samples = [], range = view.scrollHeight - view.clientHeight;
    let maxError = 0, minTop = range, start = performance.now();
    for (let i = 0; i < 90; i++) {
      const target = (1 - Math.sin(Math.PI * i / 89)) * range;
      view.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: target - view.scrollTop }));
      view.scrollTop = target;
      await new Promise(requestAnimationFrame);
      const actual = view.scrollTop;
      maxError = Math.max(maxError, Math.abs(actual - target));
      minTop = Math.min(minTop, actual);
      samples.push(performance.now() - start);
      start = performance.now();
    }
    samples.sort((a, b) => a - b);
    return { p50Ms: samples[45], p95Ms: samples[85], worstMs: samples.at(-1),
      over50Ms: samples.filter(ms => ms >= 50).length, range, minTop, maxError, endTop: view.scrollTop };
  });
  assert.ok(timing.maxError <= 2, 'scripted scroll missed its target: ' + JSON.stringify(timing));
  log('scroll', { ...timing, ...difference(idle, await metrics()) });
  if (sidebar !== undefined) {
    await traceUpdates(app, page, metrics, false);
    await traceUpdates(app, page, metrics, true);
  }
}

// Measure the cost first. Counting animation frames itself schedules work, so sample them separately.
async function activity(app, page, metrics, hidden) {
  const before = await metrics();
  const cpu = () => app.evaluate(({ app }) => Object.fromEntries(app.getAppMetrics()
    .filter(item => ['Browser', 'GPU', 'Tab'].includes(item.type))
    .map(item => [item.pid, { type: item.type, time: item.cpu.cumulativeCPUUsage }])));
  const first = await cpu();
  await delay(seconds * 1000);
  const after = await metrics(), last = await cpu();
  const cpuSeconds = {};
  for (const [pid, { type, time }] of Object.entries(last)) if (first[pid]?.type === type) {
    cpuSeconds[type] = +((cpuSeconds[type] ?? 0) + time - first[pid].time).toFixed(3);
  }
  await page.evaluate(() => {
    let id, count = 0;
    const tick = () => { count++; id = requestAnimationFrame(tick); };
    id = requestAnimationFrame(tick);
    window.endBench = () => { cancelAnimationFrame(id); return count; };
  });
  await delay(1200);
  const frames = await page.evaluate(() => window.endBench());
  log(hidden ? 'working hidden' : 'working visible', {
    seconds, cpuSeconds, callbacksIn1200ms: frames, ...difference(before, after),
  });
}

const root = await realpath(await mkdtemp('/tmp/lt-bench-'));
let tmux, app;
try {
  tmux = createPrivateTmux(path.join(root, 'tmux'), { env: offlineEnv(process.env, root) });
  const env = { ...tmux.env, TMPDIR: root, LECTERN_USER_DATA: path.join(root, 'profile'),
    LECTERN_NODE_BINARY: process.execPath, LECTERN_LOG_DIR: path.join(root, 'logs'), LECTERN_DIAGNOSTIC_CONTENT: '0' };
  app = await _electron.launch({ args: ['.', '--demo'], env });
  const page = await app.firstWindow(), win = await app.browserWindow(page);
  const errors = [];
  page.setDefaultTimeout(90000);
  page.on('pageerror', e => errors.push(e.message));
  await resizeWindow(app, page, 1320, 840);
  const live = page.locator('.session-row[data-session-live="true"]').first();
  await live.locator('.state-idle').waitFor();
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Performance.enable');
  const metrics = async () => Object.fromEntries((await cdp.send('Performance.getMetrics'))
    .metrics.map(({ name, value }) => [name, value]));
  log('ready', { turns, seconds, sidebar, switches, memory: !!values.memory });
  await history(app, page, metrics);
  await live.click();
  await page.getByRole('textbox', { name: '发送给 Claude 的消息' }).fill('性能测试 mock-hold');
  await page.getByRole('button', { name: '发送消息', exact: true }).click();
  await live.locator('.state-working').waitFor();
  await delay(4200);
  await activity(app, page, metrics, false);
  assert.equal(await win.evaluate(w => { w.hide(); return w.isVisible(); }), false);
  await delay(900);
  await activity(app, page, metrics, true);
  const config = await app.evaluate(() => process.env.CLAUDE_CONFIG_DIR);
  // An unread badge can replace the idle dot. Wait for the authoritative response
  // even when Chromium has stopped producing animation frames for this window.
  await page.evaluate(() => {
    const off = window.desktop.onSnapshot(snapshot => {
      const last = snapshot.messages.at(-1);
      if (snapshot.status === 'idle' && last?.source === 'jsonl' && last.role === 'assistant'
          && last.text.includes('性能测试 mock-hold')) {
        window.benchCompleted = true;
        off();
      }
    });
  });
  await writeFile(path.join(config, 'mock-release'), '');
  await page.waitForFunction(() => window.benchCompleted, null, { timeout: 30000, polling: 250 });
  assert.equal(await win.evaluate(w => w.isVisible()), false);
  await win.evaluate(w => { w.show(); w.focus(); });
  await page.getByText(/已收到你的消息：性能测试/).last().waitFor();
  assert.deepEqual(errors, []);
  log('restored', { ok: true });
} finally {
  try { await app?.close(); }
  finally {
    try { tmux?.killAll(); }
    finally { await rm(root, { recursive: true, force: true, maxRetries: 5 }); }
  }
}
