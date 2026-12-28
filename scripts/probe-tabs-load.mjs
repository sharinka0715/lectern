// npm run build && node scripts/probe-tabs-load.mjs [--long 8] [--running 4] [--remote 4] [--window 20] [--output dir]
// A measurement, not a test (in no suite): what many open tabs cost. The demo (mock Claude in a private tmux, no
// model) with its folder on this machine and an SSH folder on a loopback sshd (scripts/fixtures/loopback-ssh.mjs)
// reached through a meter that counts the bytes. First one open conversation (the baseline), then --long saved
// conversations of 80 long turns, --running running ones here and --remote running ones over SSH, all in tabs of
// one pane. For each, idle and while the running ones stream a reply: SSH bytes and commands per second, remote and
// local commands per second (diagnostics: transport.command.request), CPU of the main and the renderer process,
// the renderer's memory; and tab switches from the click until the conversation is painted. report.json in --output.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { createConnection, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron, resizeWindow } from './fixtures/electron.mjs';
import { openKept } from './fixtures/tabs.mjs';
import { createPrivateTmux } from './fixtures/private-tmux.mjs';
import { startLoopback } from './fixtures/loopback-ssh.mjs';

const args = process.argv.slice(2);
const option = (name, fallback) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : fallback; };
const counts = { long: Number(option('--long', '8')), running: Number(option('--running', '4')), remote: Number(option('--remote', '4')) };
const windowSeconds = Number(option('--window', '20'));
const output = path.resolve(option('--output', path.join('test-results', 'tabs-load-probe')));
const started = Date.now();
const log = line => console.log(`[${((Date.now() - started) / 1000).toFixed(1).padStart(6)}s] ${line}`);
const host = 'tabs-loopback';
// The mock streams 12 characters per STREAM_MS: a reply goes on for a while without a huge prompt.
const STREAM_MS = 1000;

/** A TCP meter to `port` that counts the bytes each way. */
async function countingRelay(port) {
  const bytes = { up: 0, down: 0 }, sockets = new Set();
  const server = createServer(client => {
    const upstream = createConnection({ host: '127.0.0.1', port });
    for (const socket of [client, upstream]) { sockets.add(socket); socket.on('close', () => sockets.delete(socket)); socket.on('error', () => {}); }
    client.on('data', chunk => { bytes.up += chunk.length; });
    upstream.on('data', chunk => { bytes.down += chunk.length; });
    client.pipe(upstream); upstream.pipe(client);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return { port: server.address().port, bytes, close: () => { server.close(); for (const socket of sockets) socket.destroy(); } };
}

/** The remote and local commands the app ran between `from` and `to` (ms since the epoch). */
async function commands(directory, from, to) {
  const result = { ssh: 0, local: 0, tags: {} };
  for (const name of (await readdir(directory).catch(() => [])).filter(file => file.endsWith('.jsonl'))) {
    for (const line of (await readFile(path.join(directory, name), 'utf8')).split('\n')) {
      if (!line.includes('"transport.command.request"')) continue;
      let entry; try { entry = JSON.parse(line); } catch { continue; }
      const at = Date.parse(entry.timestamp);
      if (!(at >= from && at <= to)) continue;
      const kind = entry.context?.transport === 'ssh' ? 'ssh' : 'local', tag = `${kind}:${entry.context?.commandTag ?? '?'}`;
      result[kind]++;
      result.tags[tag] = (result.tags[tag] ?? 0) + 1;
    }
  }
  return result;
}

/** The processes of the app: CPU seconds so far and the renderer's memory (Electron's app metrics). */
const metrics = app => app.evaluate(({ app: electron, BrowserWindow }) => {
  const renderer = BrowserWindow.getAllWindows()[0]?.webContents.getOSProcessId();
  const all = electron.getAppMetrics();
  const of = pid => all.find(item => item.pid === pid);
  const main = all.find(item => item.type === 'Browser');
  return { main: main?.cpu.cumulativeCPUUsage ?? 0, renderer: of(renderer)?.cpu.cumulativeCPUUsage ?? 0,
    rendererMemoryKiB: of(renderer)?.memory.workingSetSize ?? 0, at: Date.now() };
});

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

await rm(output, { recursive: true, force: true });
await mkdir(output, { recursive: true });
const root = await realpath(await mkdtemp(path.join(tmpdir(), 'lectern-tabs-load-')));
const privateServer = createPrivateTmux(path.join(root, 'tmux'));
const home = path.join(root, 'home'), sshRoot = path.join(root, 'sshd'), bin = path.join(root, 'bin');
for (const dir of [path.join(home, 'project'), bin]) await mkdir(dir, { recursive: true });
await mkdir(sshRoot, { mode: 0o700 });
const shared = { HOME: home, TMUX_TMPDIR: privateServer.env.TMUX_TMPDIR, LECTERN_MOCK_STREAM_MS: String(STREAM_MS), LANG: 'C.UTF-8', LC_ALL: 'C.UTF-8' };
const loopback = await startLoopback({ root: sshRoot, env: shared, alias: host });
const meter = await countingRelay(Number(/Port (\d+)/u.exec(await readFile(loopback.configPath, 'utf8'))[1]));
const sshConfig = path.join(sshRoot, 'relayed_config');
await writeFile(sshConfig, (await readFile(loopback.configPath, 'utf8')).replace(/Port \d+/u, `Port ${meter.port}`), { mode: 0o600 });
// Every ssh of the app goes through the meter to the loopback sshd: its config instead of the demo's empty one.
await writeFile(path.join(bin, 'ssh'), `#!/bin/sh\nskip=\nfor a; do shift; if [ -n "$skip" ]; then skip=; continue; fi\n` +
  `  if [ "$a" = -F ]; then skip=1; continue; fi; set -- "$@" "$a"; done\nexec /usr/bin/ssh -F ${JSON.stringify(sshConfig)} "$@"\n`, { mode: 0o700 });
const env = { ...privateServer.env, ...shared, PATH: `${bin}:${process.env.PATH}`, LECTERN_LOCALE: 'zh-CN', LECTERN_USER_DATA: path.join(root, 'profile'),
  LECTERN_LOG_DIR: path.join(output, 'diagnostics'), LECTERN_LOG_MAX_FILES: '200', LECTERN_DIAGNOSTIC_CONTENT: '0',
  LECTERN_NODE_BINARY: process.execPath, LECTERN_DEMO_SSH_HOST: host };
delete env.ELECTRON_RUN_AS_NODE; delete env.LECTERN_DEV_URL;

const report = { counts, windowSeconds, streamMs: STREAM_MS, windows: [], switches: [] };
let app, page;
const diagnostics = path.join(output, 'diagnostics');
const input = () => page.getByRole('textbox', { name: '发送给 Claude 的消息' });
const ready = () => page.waitForFunction(() => !document.querySelector('textarea[aria-label="发送给 Claude 的消息"]')?.matches(':disabled, [aria-disabled="true"]'), null, { timeout: 60_000 });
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
const switchTo = tag => page.evaluate(async tag => {
  const frame = () => new Promise(resolve => requestAnimationFrame(() => resolve()));
  const tab = [...document.querySelectorAll('.desk-pane[data-view="primary"] .chat-tab-main')].find(item => item.textContent.includes(tag));
  if (!tab) return { tag, error: 'no tab' };
  const started = performance.now();
  let empty = 0;
  tab.click();
  for (let i = 0; i < 600; i++) {
    await frame();
    const shown = [...document.querySelectorAll('.desk-pane[data-view="primary"] .conversation-scroll .message')];
    if (tab.getAttribute('aria-selected') === 'true' && shown.length && shown.at(-1).textContent.includes(tag)) {
      await frame();
      return { tag, ms: Math.round(performance.now() - started), empty, messages: shown.length };
    }
    if (!shown.length) empty++;
  }
  return { tag, error: 'not shown', empty };
}, tag);
/** One measuring window: SSH bytes and commands, local commands, CPU and the renderer's memory. */
async function measure(label) {
  const before = await metrics(app), bytes = { ...meter.bytes };
  await page.waitForTimeout(windowSeconds * 1000);
  const after = await metrics(app), seconds = (after.at - before.at) / 1000;
  await page.waitForTimeout(1500);
  const ran = await commands(diagnostics, before.at, after.at);
  const page_ = await page.evaluate(() => ({ heapMiB: Math.round(performance.memory.usedJSHeapSize / 2 ** 20), domNodes: document.getElementsByTagName('*').length }));
  const result = { label, seconds: Math.round(seconds), tabs: await page.locator('.chat-tab').count(),
    sshBytesPerSecond: { up: Math.round((meter.bytes.up - bytes.up) / seconds), down: Math.round((meter.bytes.down - bytes.down) / seconds) },
    sshCommandsPerSecond: +(ran.ssh / seconds).toFixed(2), localCommandsPerSecond: +(ran.local / seconds).toFixed(2),
    cpuPercent: { main: +((after.main - before.main) / seconds * 100).toFixed(1), renderer: +((after.renderer - before.renderer) / seconds * 100).toFixed(1) },
    rendererMemoryMiB: Math.round(after.rendererMemoryKiB / 1024), ...page_, commandTags: ran.tags };
  report.windows.push(result);
  log(`${label}: ${JSON.stringify({ ...result, commandTags: undefined })}`);
  return result;
}
/** The most ssh client processes to the loopback host alive at once (its connection and command channels; one-off
 * commands go over the connection), sampled every second while `work` runs. */
async function sshProcesses(work) {
  let most = 0, done = false;
  const sample = async () => {
    let n = 0;
    for (const pid of await readdir('/proc').catch(() => [])) {
      if (!/^\d+$/u.test(pid)) continue;
      const argv = await readFile(`/proc/${pid}/cmdline`, 'utf8').catch(() => '');
      if (argv.startsWith('/usr/bin/ssh\0') && argv.includes(`\0${host}\0`)) n++;
    }
    most = Math.max(most, n);
  };
  const loop = (async () => { while (!done) { await sample(); await new Promise(resolve => setTimeout(resolve, 1000)); } })();
  try { await work(); return { sshProcesses: most }; } finally { done = true; await loop; }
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

try {
  app = await _electron.launch({ args: ['.', '--demo'], env });
  page = await app.firstWindow();
  page.setDefaultTimeout(30_000);
  await resizeWindow(app, page, 1440, 900);
  const config = await app.evaluate(() => process.env.CLAUDE_CONFIG_DIR);
  // The SSH folder (~/project on the loopback host) reads the same Claude config as the demo's own folder.
  await symlink(config, path.join(home, '.claude'));
  const local = (await page.evaluate(() => window.desktop.listWorkspaces())).find(item => item.kind === 'local');
  await page.locator('.conversation-scroll article.message').first().waitFor({ timeout: 60_000 });
  await ready();
  log('baseline: one conversation here (the demo\'s), then one over SSH, each alone');
  report.baselineLocalSsh = await sshProcesses(() => measure('baseline: one local conversation, idle'));
  await send(longPrompt('BASE', windowSeconds + 15));
  await page.locator('.composer-area .interrupt-button').waitFor();
  await measure('baseline: one local conversation, streaming');
  await idle();
  const tags = { long: [], running: [], remote: ['S0T'] };
  await newChat('demo-ssh', 'S0T');
  // Alone: the demo's tab closes.
  await page.locator('.chat-tab', { hasNotText: 'S0T' }).first().click({ button: 'middle' });
  await page.waitForFunction(() => document.querySelectorAll('.chat-tab').length === 1);
  report.baselineSsh = await sshProcesses(() => measure('baseline: one SSH conversation, idle'));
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
  log(`tabs: ${await page.locator('.chat-tab').count()}`);

  // Many tabs, one long saved conversation shown, the others kept in the background.
  const first = tags.long[0].tag;
  report.switches.push(await switchTo(first));
  report.manySsh = await sshProcesses(() => measure(`tabs: ${counts.long} long + ${counts.running + counts.remote} running, idle`));
  for (const tag of [...tags.running, ...tags.remote]) {
    report.switches.push(await switchTo(tag));
    await send(longPrompt(tag, windowSeconds + 60));
    await page.locator('.composer-area .interrupt-button').waitFor();
  }
  report.switches.push(await switchTo(first));
  report.streamingSsh = await sshProcesses(() => measure(`tabs: ${counts.running + counts.remote} streaming in the background`));
  // Back and forth between kept tabs while they stream: saved and running, here and over SSH.
  const round = [tags.long[1]?.tag, tags.running[0], tags.remote[0], tags.long.at(-1)?.tag, first].filter(Boolean);
  for (let i = 0; i < 2; i++) for (const tag of round) report.switches.push({ ...await switchTo(tag), streaming: true });
  report.switches.push(await switchTo(tags.running[0] ?? first));
  await measure(`tabs: ${counts.running + counts.remote} streaming, one of them shown`);
  report.ok = true;
} catch (error) {
  report.error = String(error?.stack ?? error);
  console.error(error);
  await page?.screenshot({ path: path.join(output, 'failure.png') }).catch(() => {});
  process.exitCode = 1;
} finally {
  await writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2));
  await app?.close().catch(() => {});
  loopback.stop();
  meter.close();
  privateServer.killAll();
  await rm(root, { recursive: true, force: true }).catch(() => {});
  log(`report: ${path.join(output, 'report.json')}`);
}
