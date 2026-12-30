// Use --hidden for one SSH conversation before and after hiding to the tray, idle and streaming.
// Add --cycles 24 to --hidden to repeat, switching to a fully loaded 2,800-turn history between rounds.
// Add --windows 4 for a separate idle comparison (one window, four, back to one).
// With --windows, add --git to read a changing loopback repository concurrently.
// npm run build && node scripts/probe-tabs-load.mjs [--long 8] [--running 4] [--remote 4] [--window 20] [--output dir]
// Measure what many open tabs cost. The demo (mock Claude in a private tmux, no
// model) with its folder on this machine and an SSH folder on a loopback sshd (scripts/fixtures/loopback-ssh.mjs)
// reached through a meter that counts the bytes. First one open conversation (the baseline), then --long saved
// conversations of 80 long turns, --running running ones here and --remote running ones over SSH, all in tabs of
// one pane. For each, idle and while the running ones stream a reply: SSH bytes and commands per second, remote and
// local commands per second (diagnostics: transport.command.request), CPU of the main and the renderer process,
// the renderer's memory; and tab switches from the click until the conversation is painted. report.json in --output.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { createConnection, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { _electron, resizeWindow } from './fixtures/electron.mjs';
import { loadLongHistoryPages, memorySampler, seedLongHistory, waitForLongHistory } from './fixtures/long-history.mjs';
import { refreshFolderUntil } from './fixtures/sidebar-refresh.mjs';
import { commandWindows } from './fixtures/command-windows.mjs';
import { openKept } from './fixtures/tabs.mjs';
import { createPrivateTmux } from './fixtures/private-tmux.mjs';
import { offlineEnv } from './fixtures/offline-env.mjs';
import { startLoopback } from './fixtures/loopback-ssh.mjs';

const { values } = parseArgs({ options: {
  ...Object.fromEntries(['long', 'running', 'remote', 'window', 'windows', 'cycles', 'output'].map(key => [key, { type: 'string' }])),
  hidden: { type: 'boolean', default: false }, git: { type: 'boolean', default: false },
} });
function count(key, fallback, min = 1) {
  const n = Number(values[key] ?? fallback);
  assert.ok(values[key]?.trim() !== '' && Number.isSafeInteger(n) && n >= min, `Invalid --${key}`);
  return n;
}
const counts = { long: count('long', 8), running: count('running', 4, 0), remote: count('remote', 4) };
const windowSeconds = count('window', 20);
const { hidden } = values;
const cycles = count('cycles', 0, 0);
assert.ok(!cycles || hidden, 'Use --cycles N with --hidden');
const windowCount = count('windows', 1);
assert.ok(!values.git || windowCount > 1, 'Use --git with --windows N, N > 1');
assert.ok(!hidden || windowCount === 1, 'Use --hidden and --windows separately');
assert.ok(windowSeconds * 1000 <= 2147483647, '--window exceeds the timer range');
assert.ok(values.output?.trim() !== '', 'Empty --output');
const output = path.resolve(values.output ?? path.join('test-results', 'tabs-load-probe'));

const started = Date.now();
const log = line => console.log(`[${((Date.now() - started) / 1000).toFixed(1).padStart(6)}s] ${line}`);
const host = 'tabs-loopback';
// The mock streams 12 characters per STREAM_MS: a reply goes on for a while without a huge prompt.
const STREAM_MS = 1000;

/** A TCP meter to `port` that counts the bytes each way. */
async function countingRelay(port) {
  const bytes = { up: 0, down: 0 }, sockets = new Set();
  let clients = 0, peak = 0;
  const server = createServer(client => {
    peak = Math.max(peak, ++clients);
    client.once('close', () => clients--);
    const upstream = createConnection({ host: '127.0.0.1', port });
    for (const socket of [client, upstream]) { sockets.add(socket); socket.on('close', () => sockets.delete(socket)); socket.on('error', () => {}); }
    client.on('data', chunk => { bytes.up += chunk.length; });
    upstream.on('data', chunk => { bytes.down += chunk.length; });
    client.pipe(upstream); upstream.pipe(client);
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => { server.off('error', reject); resolve(); });
  });
  return { port: server.address().port, bytes, reset() { peak = clients; }, peak: () => peak,
    close: () => { server.close(); for (const socket of sockets) socket.destroy(); } };
}

// Track the original window explicitly. Opening a new one can reorder
// BrowserWindow.getAllWindows() and mix two different CPU counters.
const metrics = app => app.evaluate(({ app: electron }, renderer) => {
  const all = electron.getAppMetrics();
  const main = all.find(item => item.type === 'Browser');
  const tab = all.find(item => item.pid === renderer);
  if (!main || !tab) throw Error('Missing benchmark process');
  const renderers = all.filter(item => item.type === 'Tab');
  return { main: main.cpu.cumulativeCPUUsage, renderer: tab.cpu.cumulativeCPUUsage,
    totalRenderers: renderers.reduce((sum, item) => sum + item.cpu.cumulativeCPUUsage, 0),
    rendererMemoryKiB: tab.memory.workingSetSize, at: Date.now() };
}, rendererPid);


/** `count` turns of long replies, as Claude Code saves them; every message names `tag`. */
function history(cwd, tag, count) {
  const sessionId = randomUUID(), rows = [];
  let parentUuid = null;
  for (let i = 0; i < count; i++) for (const role of ['user', 'assistant']) {
    const uuid = randomUUID(), timestamp = new Date(Date.UTC(2026, 0, 1) + rows.length * 1000).toISOString();
    const text = role === 'user' ? `${tag} 问题 ${i}` : `${tag} 回复 ${i}：` + '一段足够长的回复，带 **粗体**、`代码` 和一个列表：\n\n- 第一项\n- 第二项\n\n'.repeat(3 + i % 4);
    const message = role === 'user' ? { role, content: text } : { role, id: uuid, content: [{ type: 'text', text }], stop_reason: 'end_turn' };
    rows.push(JSON.stringify({ type: role, uuid, parentUuid, sessionId, cwd, timestamp, message }));
    parentUuid = uuid;
  }
  return { sessionId, jsonl: rows.join('\n') + '\n' };
}

await mkdir(output, { recursive: true });
const diagnostics = await mkdtemp(path.join(output, 'diagnostics-'));
const commands = commandWindows(diagnostics);
const root = await realpath(await mkdtemp(path.join(tmpdir(), 'lectern-tabs-load-')));
const privateServer = createPrivateTmux(path.join(root, 'tmux'), { env: offlineEnv(process.env, path.join(root, 'home')) });
const home = path.join(root, 'home'), sshRoot = path.join(root, 'sshd'), bin = path.join(root, 'bin');
let meter, loopback;
async function profile() {
  for (const dir of [path.join(home, 'project'), bin]) await mkdir(dir, { recursive: true });
  await mkdir(sshRoot, { mode: 0o700 });
  const shared = { HOME: home, TMUX_TMPDIR: privateServer.env.TMUX_TMPDIR, LECTERN_MOCK_STREAM_MS: String(STREAM_MS), LANG: 'C.UTF-8', LC_ALL: 'C.UTF-8' };
  loopback = await startLoopback({ root: sshRoot, env: shared, alias: host });
  meter = await countingRelay(loopback.port);
  const sshConfig = path.join(sshRoot, 'relayed_config');
  await writeFile(sshConfig, (await readFile(loopback.configPath, 'utf8')).replace(/Port \d+/u, `Port ${meter.port}`), { mode: 0o600 });
  // Every ssh of the app goes through the meter to the loopback sshd: its config instead of the demo's empty one.
  await writeFile(path.join(bin, 'ssh'), `#!/bin/sh\nskip=\nfor a; do shift; if [ -n "$skip" ]; then skip=; continue; fi\n` +
    `  if [ "$a" = -F ]; then skip=1; continue; fi; set -- "$@" "$a"; done\nexec /usr/bin/ssh -F ${JSON.stringify(sshConfig)} "$@"\n`, { mode: 0o700 });
  return { ...privateServer.env, ...shared, PATH: `${bin}:${process.env.PATH}`, LECTERN_LOCALE: 'zh-CN', LECTERN_USER_DATA: path.join(root, 'profile'),
    LECTERN_LOG_DIR: diagnostics, LECTERN_LOG_MAX_FILES: '200', LECTERN_DIAGNOSTIC_CONTENT: '0',
    LECTERN_NODE_BINARY: process.execPath, LECTERN_DEMO_SSH_HOST: host };
}

const report = { counts, hidden, cycles, windowCount, windowSeconds, streamMs: STREAM_MS, windows: [], switches: [] };
let app, page, rendererPid;
const input = () => page.getByRole('textbox', { name: '发送给 Claude 的消息' });
const ready = () => page.waitForFunction(() =>
  !!document.querySelector('textarea[aria-label="发送给 Claude 的消息"]:enabled:not([aria-disabled="true"])'), null, { timeout: 60_000 });
const idle = () => page.waitForFunction(() => !document.querySelector('.composer-area .interrupt-button'), null, { timeout: 120_000 });
/** Sends `text` in the conversation shown (after its reply ended, unless `streaming`). */
async function send(text) {
  await ready();
  await input().fill(text);
  await page.getByRole('button', { name: '发送消息', exact: true }).click();
}
/** A new chat in the folder of `workspaceId` (double-clicking the folder starts one), started with a message naming `tag`. */
async function newChat(workspaceId, tag) {
  await page.locator(`.workspace-row[data-workspace-id="${workspaceId}"] .workspace-select`).first().dblclick();
  await page.waitForFunction(() => document.querySelector('.draft-settings'), null, { timeout: 60_000 });
  // (Not "你好": the mock answers that with its greeting, which does not repeat the tag.)
  await send(`${tag} 开始`);
  await page.locator('.conversation-scroll article.message-assistant', { hasText: tag }).first().waitFor({ timeout: 90_000 });
  await idle();
}
/** A long prompt naming `tag`: its reply (which repeats it) streams for about `seconds`. */
const longPrompt = (tag, seconds) => `${tag} 请复述：` + '流式回复的一段文字。'.repeat(Math.ceil(seconds * 1000 / STREAM_MS * 12 / 10));
/** Click on the tab whose title names `tag`, until its conversation is painted: ms, and frames without one. */
const switchTo = async tag => {
  const result = await page.evaluate(async tag => {
    const frame = () => new Promise(resolve => requestAnimationFrame(() => resolve()));
    const tab = [...document.querySelectorAll('.window-tabs .chat-tab-main')].find(item => item.textContent.includes(tag));
    if (!tab) return { tag, error: 'no tab' };
    const started = performance.now();
    let empty = 0;
    tab.click();
    for (let i = 0; i < 600; i++) {
      await frame();
      const shown = [...document.querySelectorAll('.desk-pane[data-view="primary"] .conversation-scroll .message')];
      if (tab.getAttribute('aria-selected') === 'true' && shown.some(message => message.textContent.includes(tag))) {
        await frame();
        return { tag, ms: Math.round(performance.now() - started), empty, messages: shown.length };
      }
      if (!shown.length) empty++;
    }
    return { tag, error: 'not shown', empty };
  }, tag);
  assert.ok(!result.error, `Cannot switch to ${tag}: ${result.error}`);
  return result;
};
/** One measuring window: SSH bytes and commands, local commands, CPU and the renderer's memory. */
async function measure(label) {
  const before = await metrics(app), bytes = { ...meter.bytes };
  meter.reset();
  await page.waitForTimeout(windowSeconds * 1000);
  const after = await metrics(app), seconds = (after.at - before.at) / 1000;
  const endBytes = { ...meter.bytes }, peakSshConnections = meter.peak();
  await page.waitForTimeout(1500);
  const ran = await commands(before.at, after.at);
  const page_ = await page.evaluate(() => ({ heapMiB: Math.round(performance.memory.usedJSHeapSize / 2 ** 20), domNodes: document.getElementsByTagName('*').length }));
  const result = { label, peakSshConnections, from: before.at, to: after.at, seconds: Math.round(seconds),
    tabs: await page.locator('.window-tabs .chat-tab').count(),
    sshBytesPerSecond: { up: Math.round((endBytes.up - bytes.up) / seconds), down: Math.round((endBytes.down - bytes.down) / seconds) },
    sshCommandsPerSecond: +(ran.ssh / seconds).toFixed(2), localCommandsPerSecond: +(ran.local / seconds).toFixed(2),
    cpuPercent: Object.fromEntries(['main', 'renderer', 'totalRenderers']
      .map(key => [key, +((after[key] - before[key]) / seconds * 100).toFixed(1)])),
    rendererMemoryMiB: Math.round(after.rendererMemoryKiB / 1024), ...page_, commandTags: ran.tags };
  report.windows.push(result);
  log(`${label}: ${JSON.stringify({ ...result, commandTags: undefined })}`);
  return result;
}
/** Opens the sidebar's conversation `sessionId` (found with the filter): ms until painted. */
async function openFromSidebar(sessionId, filter) {
  const box = page.getByRole('textbox', { name: '筛选项目和对话' });
  await box.fill(filter);
  const row = page.locator(`.session-row[data-session-id="${sessionId}"]`).first();
  await row.waitFor();
  const from = Date.now();
  // To stay, so the tabs opened before keep their readers (a single click would replace the preview tab).
  await openKept(page, row);
  await page.locator('.conversation-scroll article.message', { hasText: filter }).last().waitFor({ timeout: 60_000 });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const ms = Date.now() - from;
  await box.fill('');
  return ms;
}

// Warm and park one large transcript. Always compare the same two conversations, with
// the SSH tab foregrounded and the final record on disk before each sample.
async function loadArchive(local) {
  const turns = 2800;
  log(`loading ${turns} turns for ${cycles} hide/show cycles`);
  const { sessionId } = await seedLongHistory(app, local, turns);
  const row = page.locator(`.session-row[data-session-id="${sessionId}"]`);
  await refreshFolderUntil(page, local.id, row);
  await openKept(page, row);
  await page.getByText('问题 ' + (turns - 1), { exact: true }).waitFor();
  await loadLongHistoryPages(page, turns);
  await waitForLongHistory(page, turns);
  const memory = await memorySampler(app, page);
  report.checkpoints = [];
  return async cycle => {
    const before = performance.now();
    await row.evaluate(el => el.click());
    await waitForLongHistory(page, turns);
    const archiveMs = Math.round(performance.now() - before);
    const live = await switchTo('SSH-HIDDEN');
    assert.equal(live.messages, (cycle + 1) * 2, 'All SSH questions and replies remain in view');
    await ready();
    await page.waitForTimeout(1500);
    const check = { cycle, archiveMs, liveMs: live.ms, ...await memory() };
    report.checkpoints.push(check);
    log(`checkpoint: ${JSON.stringify(check)}`);
  };
}

async function compareVisibility(local) {
  const win = await app.browserWindow(page);
  const checkpoint = cycles ? await loadArchive(local) : undefined;
  const hide = async () => {
    assert.equal(await win.evaluate(w => { w.hide(); return w.isVisible(); }), false);
    await page.waitForTimeout(1500);
  };
  const show = async () => {
    await win.evaluate(w => { w.show(); w.focus(); });
    await page.waitForFunction(() => !!document.querySelector('.conversation-scroll article.message'));
  };
  await newChat('demo-ssh', 'SSH-HIDDEN');
  await page.waitForTimeout(16_000);
  for (let cycle = 1; cycle <= (cycles || 1); cycle++) {
    if (cycles) log(`round ${cycle}/${cycles}`);
    await measure('visible idle');
    await hide();
    await measure('hidden idle');
    await show();
    const marker = `SSH-HIDDEN-STREAM-${cycle}-END`;
    await send(longPrompt(marker, 2 * windowSeconds + 15));
    await page.locator('.composer-area .interrupt-button').waitFor();
    await measure('visible working');
    await hide();
    await measure('hidden working');
    assert.equal(await win.evaluate(w => w.isVisible()), false);
    await show();
    const replies = page.locator('.conversation-scroll article.message-assistant[data-source="jsonl"]', { hasText: marker });
    await replies.last().waitFor({ timeout: 90_000 });
    await idle();
    await ready();
    assert.equal(await replies.count(), 1);
    if (checkpoint) await checkpoint(cycle);
  }
}

async function compareGit(pages) {
  const repo = path.join(home, 'project');
  execFileSync('git', ['init', '-q'], { cwd: repo, env: offlineEnv(process.env, home) });
  const rounds = 10;
  const from = Date.now();
  for (let i = 1; i <= rounds; i++) {
    const file = `round-${i}.txt`;
    await writeFile(path.join(repo, file), String(i));
    const results = await Promise.all(pages.map(win => win.evaluate(() => window.desktop.gitChanges('demo-ssh'))));
    for (const r of results) {
      assert.equal(r.kind, 'repo');
      assert.ok(r.changes.files.some(change => change.path === file), `Stale Git result before ${file}`);
    }
  }
  const to = Date.now();
  await page.waitForTimeout(1500); // let the last command reach the diagnostic log
  const ran = await commands(from, to);
  const reads = ran.tags['ssh:git.changes'] ?? 0;
  report.git = { from, to, rounds, calls: rounds * pages.length, reads };
  log(`concurrent Git: ${JSON.stringify(report.git)}`);
  assert.ok(reads >= rounds, 'each new change needs a fresh command');
}

async function compareWindows() {
  await newChat('demo-ssh', 'SSH-WINDOW');
  await page.waitForTimeout(16_000);
  await measure('one window');
  const others = [];
  for (let i = 1; i < windowCount; i++) {
    const opened = app.waitForEvent('window');
    await page.evaluate(() => window.desktop.openNewWindow({ sidebarOpen: true }));
    const win = await opened;
    await win.locator('.workspace-row[data-workspace-id="demo-ssh"]').first().waitFor();
    // Stagger discovery clocks. Synchronized starts would only test concurrent requests.
    await win.waitForTimeout(930);
    others.push(win);
    log(`opened window ${i + 1}/${windowCount}`);
  }
  await page.waitForTimeout(10_000);
  await measure(`${windowCount} windows`);
  if (values.git) await compareGit([page, ...others]);
  for (const win of others) {
    const closed = win.waitForEvent('close');
    await win.evaluate(() => window.desktop.closeCurrentWindow()).catch(() => {});
    await closed;
  }
  await page.waitForTimeout(3500);
  await measure('back to one window');
}

async function measureTabs(config, local) {
  log('baseline: one conversation here (the demo\'s), then one over SSH, each alone');
  await measure('baseline: one local conversation, idle');
  await send(longPrompt('BASE', windowSeconds + 15));
  await page.locator('.composer-area .interrupt-button').waitFor();
  await measure('baseline: one local conversation, streaming');
  await idle();
  const tags = { long: [], running: [], remote: ['S0T'] };
  await newChat('demo-ssh', 'S0T');
  // Alone: the demo's tab closes.
  await page.locator('.chat-tab', { hasNotText: 'S0T' }).first().click({ button: 'middle' });
  await page.waitForFunction(() => document.querySelectorAll('.chat-tab').length === 1);
  await measure('baseline: one SSH conversation, idle');
  await send(longPrompt('S0T', windowSeconds + 15));
  await page.locator('.composer-area .interrupt-button').waitFor();
  await measure('baseline: one SSH conversation, streaming');
  await idle();

  const project = path.join(config, 'projects', local.cwd.replace(/[^a-zA-Z0-9-]/g, '-'));
  for (let i = 0; i < counts.long; i++) {
    const tag = `L${i}T`, saved = history(local.cwd, tag, 80);
    await writeFile(path.join(project, `${saved.sessionId}.jsonl`), saved.jsonl);
    tags.long.push({ tag, sessionId: saved.sessionId });
  }
  await page.waitForTimeout(6000);
  report.freshOpenMs = [];
  for (const { tag, sessionId } of tags.long) report.freshOpenMs.push(await openFromSidebar(sessionId, `${tag} 问题`));
  log(`opened ${counts.long} long conversations: ${report.freshOpenMs.join(', ')} ms`);
  for (let i = 0; i < counts.running; i++) { tags.running.push(`R${i}T`); await newChat(local.id, `R${i}T`); }
  for (let i = 1; i < counts.remote; i++) { tags.remote.push(`S${i}T`); await newChat('demo-ssh', `S${i}T`); }
  log(`tabs: ${await page.locator('.window-tabs .chat-tab').count()}`);

  // Many tabs, one long saved conversation shown, the others kept in the background.
  const first = tags.long[0].tag;
  report.switches.push(await switchTo(first));
  await measure(`tabs: ${counts.long} long + ${counts.running + counts.remote} running, idle`);
  for (const tag of [...tags.running, ...tags.remote]) {
    report.switches.push(await switchTo(tag));
    await send(longPrompt(tag, windowSeconds * 2 + 60));
    await page.locator('.composer-area .interrupt-button').waitFor();
  }
  report.switches.push(await switchTo(first));
  await measure(`tabs: ${counts.running + counts.remote} streaming in the background`);
  // Back and forth between kept tabs while they stream: saved and running, here and over SSH.
  const round = [tags.long[1]?.tag, tags.running[0], tags.remote[0], tags.long.at(-1)?.tag, first].filter(Boolean);
  for (let i = 0; i < 2; i++) for (const tag of round) report.switches.push({ ...await switchTo(tag), streaming: true });
  report.switches.push(await switchTo(tags.running[0] ?? tags.remote[0]));
  await measure(`tabs: ${counts.running + counts.remote} streaming, one of them shown`);
  assert.ok(await page.locator('.composer-area .interrupt-button').isVisible(), 'foreground reply ended before measurement finished');
  assert.equal(await page.locator('.window-tabs .chat-tab').count(), counts.long + counts.remote + counts.running);
}
try {
  app = await _electron.launch({ args: ['.', '--demo'], env: await profile() });
  page = await app.firstWindow();
  page.setDefaultTimeout(30_000);
  await resizeWindow(app, page, 1440, 900);
  rendererPid = await (await app.browserWindow(page)).evaluate(w => w.webContents.getOSProcessId());
  const config = await app.evaluate(() => process.env.CLAUDE_CONFIG_DIR);
  // The SSH folder (~/project on the loopback host) reads the demo's Claude config.
  await symlink(config, path.join(home, '.claude'));
  const local = (await page.evaluate(() => window.desktop.listWorkspaces())).find(item => item.kind === 'local');
  await page.locator('.conversation-scroll article.message').first().waitFor({ timeout: 60_000 });
  await ready();
  if (hidden) await compareVisibility(local);
  else if (windowCount > 1) await compareWindows();
  else await measureTabs(config, local);
  assert.ok(report.windows.some(item => item.sshCommandsPerSecond > 0 && item.sshBytesPerSecond.down > 0));
  const info = await page.evaluate(() => window.desktop.diagnosticsInfo());
  assert.ok(info.enabled && !info.lastError && info.droppedEvents === 0, 'Incomplete diagnostic samples');
  report.ok = true;
} catch (error) {
  report.error = String(error?.stack ?? error);
  console.error(error);
  await page?.screenshot({ path: path.join(output, 'failure.png') }).catch(() => {});
  process.exitCode = 1;
} finally {
  try {
    await writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2));
    log(`report: ${path.join(output, 'report.json')}`);
  } finally {
    await app?.close().catch(() => {});
    loopback?.stop();
    meter?.close();
    try { privateServer.killAll(); }
    finally { await rm(root, { recursive: true, force: true, maxRetries: 5 }); }
  }
}
