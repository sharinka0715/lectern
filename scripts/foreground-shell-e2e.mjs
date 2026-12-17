// npm run test:all -- --only build,foreground-shell-e2e
// Installed Claude Code, a private tmux server and a loopback mock model.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createSandbox, readJsonl } from './cc-matrix/sandbox.mjs';
import { _electron } from './fixtures/electron.mjs';
import { answerAutoModeCheck, isAutoModeCheck, LOCAL_AUTO_MODE_CHECK } from './fixtures/auto-mode-check.mjs';

const timedId = 'toolu_fg_timed', firstId = 'toolu_fg_first', flowId = 'toolu_fg_flow', waitingId = 'toolu_fg_waiting';
const preface = '接下来检查前台命令。';
const done = '命令已处理。';
const timedFirstLine = 'touch timed.started; for i in 1 2 3; do echo fg-line-$i; sleep 1; done';
const holdCommand = name => `for i in $(seq 1 100); do [ -f ${name}.release ] && break; sleep 1; done`;
const timedCommand = `${timedFirstLine}\n${holdCommand('timed')}\n# End of the test command`;
const flowCommand = 'while [ ! -f flow.release ]; do sleep 1; done';
const bash = (id, command, description, timeout) => ({
  type: 'tool_use', id, name: 'Bash', input: { command, description, timeout },
});
const plans = new Map([
  ['检查限时命令', [
    bash(firstId, `touch first.started; ${holdCommand('first')}`, 'Run the first command'),
    bash(timedId, timedCommand, 'Print three lines and wait', 600_000),
  ]],
  ['检查无显式限时的命令', [bash(flowId, flowCommand, flowCommand)]],
  ['检查等待确认的命令', [bash(waitingId, 'echo waiting > waiting.txt', 'Write a file after confirmation', 90_000)]],
]);
const served = new Set();
let requestId = 0, releasePreface, releaseFollowup;
const pauseReply = (res, onRelease) => new Promise(resolve => {
  onRelease(resolve);
  res.once('close', resolve);
});
const server = createServer(async (req, res) => {
  let raw = ''; for await (const chunk of req) raw += chunk;
  let body; try { body = JSON.parse(raw); } catch {}
  if (req.method === 'POST' && isAutoModeCheck(body)) return answerAutoModeCheck(res, body);
  if (req.method !== 'POST' || !body?.stream) return res.writeHead(200, { 'content-type': 'application/json' }).end('{}');
  const last = [...(body.messages ?? [])].reverse().find(message => message.role === 'user')?.content;
  const text = typeof last === 'string' ? last : (last ?? []).filter(b => b.type === 'text').map(b => b.text).join('\n');
  // Only the main loop (it offers Bash) gets a plan: Claude Code (2.1.337) also asks for a title with the
  // prompt's text, without tools, and that request can come first.
  const mainLoop = (body.tools ?? []).some(tool => tool?.name === 'Bash');
  const prompt = mainLoop ? [...plans.keys()].find(key => text.includes(key) && !served.has(key)) : undefined;
  const calls = plans.get(prompt);
  if (prompt) served.add(prompt);
  const send = (type, fields = {}) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...fields })}\n\n`);
  const textBlock = (index, text) => {
    send('content_block_start', { index, content_block: { type: 'text', text: '' } });
    send('content_block_delta', { index, delta: { type: 'text_delta', text } });
  };

  res.writeHead(200, { 'content-type': 'text/event-stream' });
  send('message_start', { message: { id: `msg_fg_${++requestId}`, type: 'message', role: 'assistant', model: body.model, content: [],
    stop_reason: null, usage: { input_tokens: 5, output_tokens: 0 } } });
  if (Array.isArray(last) && last.some(b => b.type === 'tool_result' && b.tool_use_id === timedId)) {
    // Keep the next response open so Claude Code leaves the completed Bash block on screen while thinking.
    await pauseReply(res, release => { releaseFollowup = release; });
    if (res.destroyed) return;
  }
  const hasPreface = calls?.[0].id === firstId;
  if (hasPreface || !calls) {
    textBlock(0, hasPreface ? preface : done);
    send('content_block_stop', { index: 0 });
  }
  for (const [i, { input, ...tool }] of (calls ?? []).entries()) {
    const index = i + Number(hasPreface);
    send('content_block_start', { index, content_block: { ...tool, input: {} } });
    if (hasPreface && i === 0) await pauseReply(res, release => { releasePreface = release; });
    if (res.destroyed) return;
    send('content_block_delta', { index, delta: { type: 'input_json_delta', partial_json: JSON.stringify(input) } });
    send('content_block_stop', { index });
  }
  send('message_delta', { delta: { stop_reason: calls ? 'tool_use' : 'end_turn' }, usage: { output_tokens: 5 } });
  send('message_stop');
  res.end();
});
const claude = (process.env.PATH ?? '').split(path.delimiter).map(dir => path.join(dir, 'claude')).find(existsSync);
assert.ok(claude, 'Claude Code must be installed');
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const url = `http://127.0.0.1:${server.address().port}`;
const sandbox = await createSandbox({ version: '2.1.300', label: 'foreground-shell', binary: await realpath(claude), api: { url } });
const cwd = path.join(sandbox.work, 'sandbox', 'foreground-command-fixtures', 'project');
const manualCwd = path.join(sandbox.work, 'manual');
const screenshots = process.env.LECTERN_FG_SCREENSHOTS;
let app, page;

const until = async (check, label) => {
  const deadline = Date.now() + 15_000;
  do {
    const value = await check();
    if (value) return value;
    await delay(100);
  } while (Date.now() < deadline);
  throw new Error(label);
};
const nativeTail = screen => screen.split('\n').filter(line => line.trim()).slice(-18).join('\n');
const readRecords = async () => (await Promise.all((await sandbox.projectFiles()).map(readJsonl))).flat();
const hasTool = (records, id, type) => records.some(row => Array.isArray(row.message?.content)
  && row.message.content.some(block => block.type === type && (block.id ?? block.tool_use_id) === id));
const screenshot = async (locator, name) => {
  if (screenshots) await locator.screenshot({ path: path.join(screenshots, `${name}.png`) });
};
try {
  const cli = execFileSync(path.join(sandbox.home, '.local', 'bin', 'claude'), ['--version'], { env: sandbox.env, encoding: 'utf8' }).trim();
  console.log('Claude Code:', cli);
  await Promise.all([cwd, manualCwd].map(dir => mkdir(path.join(dir, '.claude'), { recursive: true })));
  const configFile = path.join(sandbox.config, '.claude.json');
  const config = JSON.parse(await readFile(configFile, 'utf8'));
  const version = cli.split(' ')[0];
  const trusted = config.projects[sandbox.work];
  await Promise.all([
    writeFile(configFile, JSON.stringify({ ...config, lastOnboardingVersion: version, lastReleaseNotesSeen: version,
      projects: { [cwd]: trusted, [manualCwd]: trusted } })),
    writeFile(path.join(cwd, '.claude', 'settings.json'), JSON.stringify({ permissions: { allow: ['Bash'] } })),
    writeFile(path.join(manualCwd, '.claude', 'settings.json'), JSON.stringify({ permissions: { defaultMode: 'default', disableAutoMode: 'disable' } })),
    writeFile(path.join(sandbox.profile, 'workspaces.json'), JSON.stringify([
      { id: 'fg', name: '前台命令', kind: 'local', cwd }, { id: 'manual', name: '确认命令', kind: 'local', cwd: manualCwd },
    ])),
  ]);
  if (screenshots) await mkdir(screenshots, { recursive: true });

  const env = { ...sandbox.env, ...LOCAL_AUTO_MODE_CHECK, LECTERN_LOCALE: 'zh-CN', LECTERN_USER_DATA: sandbox.profile,
    ELECTRON_DISABLE_SANDBOX: process.env.ELECTRON_DISABLE_SANDBOX, LECTERN_UPDATE_REPOSITORY: 'OWNER/offline', LECTERN_DIAGNOSTIC_CONTENT: '0' };
  const exe = process.argv[2];
  app = await _electron.launch({ args: exe ? [] : ['.'], ...(exe && { executablePath: path.resolve(exe) }), env });
  page = await app.firstWindow();
  page.setDefaultTimeout(20_000);
  const live = id => page.locator(`.tool-live[data-live-tool="${id}"]`);
  const input = page.getByRole('textbox', { name: '发送给 Claude 的消息' });
  const send = page.getByRole('button', { name: '发送消息', exact: true });
  const ask = async prompt => {
    await input.locator('xpath=self::*[not(@disabled) and not(@aria-disabled="true")]').waitFor();
    await input.fill(prompt);
    await send.click();
  };
  const acceptOverrides = async next => {
    const accept = page.locator('.settings-override-dialog').getByRole('button', { name: '接受', exact: true });
    await accept.or(next).first().waitFor();
    if (await accept.isVisible()) await accept.click();
  };
  const theme = async (name, mode) => {
    await page.getByRole('button', { name: '界面与连接设置' }).click();
    const settings = page.getByRole('region', { name: '设置', exact: true });
    await settings.locator('nav').getByRole('button', { name: '外观与界面', exact: true }).click();
    await settings.getByLabel('界面主题').selectOption(mode);
    await settings.getByRole('radio', { name, exact: true }).click();
    await settings.getByRole('button', { name: '关闭设置' }).click();
    await settings.waitFor({ state: 'hidden' });
  };
  const commandStyle = locator => locator.evaluate(node => {
    const style = getComputedStyle(node);
    return { overflow: style.textOverflow, wraps: style.whiteSpace, clipped: node.scrollWidth > node.clientWidth };
  });

  if (screenshots) await theme('经典', 'light');
  await page.getByRole('button', { name: '在 前台命令 新建对话' }).click();
  await ask('检查限时命令');
  const preview = page.locator('.message-assistant[data-source="preview"]').getByText(preface, { exact: true });
  await acceptOverrides(preview);
  await preview.waitFor();
  const replyId = await preview.locator('xpath=ancestor::article').getAttribute('data-message-id');
  releasePreface();
  const first = live(firstId);
  await first.waitFor();
  const pane = sandbox.panes()[0];
  await until(() => existsSync(path.join(cwd, 'first.started')), 'first command did not start');
  const beforeSecond = await readRecords();
  const earlySecond = { toolUseOnDisk: hasTool(beforeSecond, timedId, 'tool_use'), cardOnScreen: !!await live(timedId).count(),
    firstResultOnDisk: hasTool(beforeSecond, firstId, 'tool_result'), secondStarted: existsSync(path.join(cwd, 'timed.started')),
    secondCommandOnNativeScreen: sandbox.capture(pane).includes(timedFirstLine) };
  console.log('Second Bash before releasing the first:', JSON.stringify(earlySecond));
  assert.equal(earlySecond.firstResultOnDisk, false, 'the first Bash is still running');
  assert.equal(earlySecond.secondStarted, false, 'the second Bash has not started');
  await writeFile(path.join(cwd, 'first.release'), '');

  const timed = live(timedId);
  await timed.waitFor();
  const message = timed.locator('xpath=ancestor::article');
  assert.equal(await message.getAttribute('data-source'), 'jsonl');
  assert.equal(await message.getAttribute('data-message-id'), replyId, 'the transcript replaces the same streamed reply');
  await first.waitFor({ state: 'detached' });
  assert.equal(await timed.locator('xpath=preceding-sibling::*[1]').evaluate(node => node.matches('.activity-group:not([open])')), true);
  assert.equal(await timed.getAttribute('aria-label'), '前台命令正在运行');
  assert.equal(await timed.locator('.tool-live-title').textContent(), 'Print three lines and wait');
  assert.equal(await timed.locator('.tool-live-state').textContent(), '正在运行');
  assert.equal(await timed.locator('.tool-live-cwd').getAttribute('title'), cwd);
  assert.match(await timed.locator('.tool-live-time').textContent(), /^\d+ 秒 \/ 10 分钟$/u);
  const lines = timed.locator('.tool-live-lines');
  await lines.waitFor();
  assert.match(await lines.textContent(), /已输出 [1-4] 行/u);
  const running = await until(() => {
    const screen = sandbox.capture(pane);
    return /\(\d+s · [1-4] lines?\)/u.test(screen) && screen.includes('to run in background') && screen;
  }, 'native screen did not show running Bash progress');
  console.log('NATIVE RUNNING\n' + nativeTail(running));

  const fill = timed.locator('.tool-live-fill');
  const percent = () => fill.evaluate(node => Number.parseFloat(node.style.width));
  const initial = await percent();
  const initialTime = await timed.locator('.tool-live-time').textContent();
  const grown = await until(async () => {
    const width = await percent();
    return width > initial && width;
  }, 'timeout progress did not grow');
  assert.ok(grown > 0 && grown < 100);
  assert.notEqual(await timed.locator('.tool-live-time').textContent(), initialTime, 'displayed elapsed time ticks between snapshots');
  console.log('Timed progress:', { initial, grown, screenLineCount: await lines.textContent() });
  await screenshot(timed, 'classic-light-timeout');

  const expand = timed.getByRole('button', { name: '展开完整命令' });
  assert.equal(await expand.getAttribute('aria-expanded'), 'false');
  assert.equal(await expand.locator('code').textContent(), `$ ${timedFirstLine}`);
  assert.deepEqual(await commandStyle(expand.locator('code')), { overflow: 'ellipsis', wraps: 'pre', clipped: false });
  await expand.click();
  const collapse = timed.getByRole('button', { name: '收起完整命令' });
  assert.equal(await collapse.getAttribute('aria-expanded'), 'true');
  const full = collapse.locator('.tool-live-command-full');
  assert.equal(await full.textContent(), `$ ${timedCommand}`);
  assert.equal((await commandStyle(full)).wraps, 'pre-wrap');
  await screenshot(timed, 'expanded-command');
  await collapse.press('Enter');
  await expand.waitFor();
  assert.equal(await full.count(), 0);

  const panel = page.locator('.activity-float');
  if (!await panel.count()) await page.locator('.activity-float-pill').first().click();
  await panel.waitFor();
  assert.equal(await panel.getByRole('button', { name: /^终端/ }).count(), 0, 'a foreground command is not a background task');
  await writeFile(path.join(cwd, 'timed.release'), '');
  await until(() => releaseFollowup, 'the model was not asked to continue after the timed command');
  const finished = await until(() => {
    const screen = sandbox.capture(pane);
    return screen.includes(timedFirstLine) && !screen.includes('to run in background') && screen;
  }, 'native screen did not show the completed Bash block');
  console.log('NATIVE JUST FINISHED\n' + nativeTail(finished));
  await until(async () => hasTool(await readRecords(), timedId, 'tool_result'), 'the finished Bash result was not written');
  await timed.waitFor({ state: 'detached' });
  releaseFollowup();
  await page.locator('.message-assistant').getByText(done, { exact: true }).waitFor();

  if (screenshots) await theme('纸张', 'light');
  await ask('检查无显式限时的命令');
  const flow = live(flowId);
  await flow.waitFor();
  assert.equal(await flow.locator('.tool-live-row code').textContent(), `$ ${flowCommand}`);
  assert.equal(await flow.locator('.tool-live-title, .tool-live-time small, .tool-live-fill, .tool-live-lines, button').count(), 0);
  const motion = flow.locator('.tool-live-flow');
  assert.equal(await motion.evaluate(node => node.getAnimations().length), 1);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  assert.deepEqual(await motion.evaluate(node => ({ animations: node.getAnimations().length, opacity: getComputedStyle(node).opacity })), { animations: 0, opacity: '0.35' });
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await screenshot(flow, 'paper-light-no-timeout');
  if (screenshots) {
    await theme('经典', 'dark');
    await screenshot(flow, 'classic-dark-no-timeout');
    await theme('青竹', 'light');
    await screenshot(flow, 'bamboo-light-no-timeout');
    await theme('晴空', 'light');
    await screenshot(flow, 'sky-light-no-timeout');
  }

  // Narrowing the card exercises single-line overflow without changing the native terminal.
  await flow.evaluate(node => { node.style.maxWidth = '290px'; });
  const expandFlow = flow.getByRole('button', { name: '展开完整命令' });
  await expandFlow.waitFor();
  assert.deepEqual(await commandStyle(expandFlow.locator('code')), { overflow: 'ellipsis', wraps: 'pre', clipped: true });
  assert.equal(await expandFlow.evaluate(node => getComputedStyle(node).cursor), 'pointer');
  const cwdClipped = await flow.locator('.tool-live-path-start').evaluate(node => node.scrollWidth > node.clientWidth);
  assert.ok(cwdClipped);
  assert.equal(await flow.locator('.tool-live-path-end').textContent(), '/project');
  await expandFlow.press('Enter');
  assert.equal(await flow.locator('.tool-live-command-full').textContent(), `$ ${flowCommand}`);
  await flow.evaluate(node => { node.style.removeProperty('max-width'); });
  await flow.locator('button').waitFor({ state: 'detached' });
  assert.notEqual(await flow.locator('.tool-live-command').evaluate(node => getComputedStyle(node).cursor), 'pointer');
  await writeFile(path.join(cwd, 'flow.release'), '');
  await flow.waitFor({ state: 'detached' });

  await page.getByRole('button', { name: '在 确认命令 新建对话' }).click();
  await ask('检查等待确认的命令');
  const permission = page.locator('.permission-card:not([data-leaving])');
  await acceptOverrides(permission);
  await permission.waitFor();
  const waiting = live(waitingId);
  await waiting.waitFor();
  assert.equal(await waiting.getAttribute('aria-label'), '前台命令等待确认');
  assert.equal(await waiting.locator('.tool-live-state').textContent(), '等待确认');
  assert.match(await waiting.locator('.tool-live-time').textContent(), / \/ 1 分 30 秒$/u);
  assert.equal(await waiting.locator('.pulse-dot, .tool-live-track > span').count(), 0);
  assert.equal(existsSync(path.join(manualCwd, 'waiting.txt')), false);
  await screenshot(waiting, 'waiting-confirmation');
  console.log(JSON.stringify({ ok: true, secondBash: earlySecond, nativeScreens: true, groupedCard: true, previewReplaced: true,
    progress: true, disclosure: true, reducedMotion: true, waiting: true, panelExcluded: true }));
} catch (error) {
  for (const pane of sandbox.panes()) console.error('PANE', pane, '\n' + nativeTail(sandbox.capture(pane)));
  if (page) console.error('MESSAGES', JSON.stringify(await page.locator('.message-content').allTextContents()));
  throw error;
} finally {
  releasePreface?.();
  releaseFollowup?.();
  try { await app?.close(); }
  finally {
    server.closeAllConnections();
    server.close();
    const leftovers = await sandbox.close();
    assert.deepEqual(leftovers, [], 'test processes must exit with their private server');
  }
}
