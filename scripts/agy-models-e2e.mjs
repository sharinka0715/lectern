// npm run build && node scripts/agy-models-e2e.mjs [packaged-executable]
// Models and reasoning efforts of an Antigravity CLI folder, with agy signed in as an account (Application Default
// Credentials: a fake service account, Vertex AI behind the loopback gateway; see scripts/agy-matrix/sandbox.mjs):
// a new chat's lists and defaults, the running conversation's model and effort shown and switched, and the new
// defaults a later new chat starts with. No real model request; nothing reads the real ~/.gemini.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron, resizeWindow } from './fixtures/electron.mjs';
import { createPrivateTmux } from './fixtures/private-tmux.mjs';
import { startGateway } from './agy-matrix/fake-gateway.mjs';
import { agySandbox, findAgy, vertexCertificates, stopAgyServer } from './agy-matrix/sandbox.mjs';
import { showAgentView } from './fixtures/agent-view.mjs';

const agy = findAgy();
if (!agy) { console.log('SKIP agy-models-e2e: agy is not installed'); process.exit(0); }
try { execFileSync('openssl', ['version'], { stdio: 'ignore' }); } catch { console.log('SKIP agy-models-e2e: openssl is missing'); process.exit(0); }
const root = await realpath(await mkdtemp(path.join(process.platform === 'darwin' ? '/tmp' : tmpdir(), 'lectern-agy-models-')));
const certificates = vertexCertificates(path.join(root, 'ca'));
const gateway = await startGateway({ tls: certificates });
const sandbox = agySandbox({ gatewayPort: gateway.port, root, adc: { ca: certificates.ca } });
const privateServer = createPrivateTmux(path.join(root, 'tmux'));
const profile = path.join(root, 'profile'), folder = sandbox.folder('agy-models').path;
sandbox.trust([folder]);
// The Orchestrator's Planner and Executor as agy saves them from its /model panel (which this sign-in doesn't show).
const settingsFile = path.join(sandbox.state, 'settings.json');
const roles = 'Planner：Gemini 4 Neon (High)；Executor：Gemini 3.5 Flash (Low)';
let app;
const step = name => console.log(`STEP ${name}`);
/** The model and thinking level agy sent Vertex AI for a prompt (not the title generator's request). */
const sent = text => { const item = gateway.requests.filter(item => !item.title && item.request === text).at(-1);
  return item && [item.url.split('/').pop().split(':')[0], item.thinking?.thinkingLevel]; };
/** agy 1.5.30 refuses --model and --effort while it starts ("failed to apply model override"): its logs that say so. */
const refusedLaunches = async () => { const dir = path.join(sandbox.state, 'log');
  return (await Promise.all((await readdir(dir).catch(() => [])).map(async name => (await readFile(path.join(dir, name), 'utf8')).includes('failed to apply model override') ? [name] : []))).flat(); };
try {
  await writeFile(settingsFile, JSON.stringify({ ...JSON.parse(await readFile(settingsFile, 'utf8')),
    orchestrator: { planner: 'Gemini 4 Neon (High)', executor: 'Gemini 3.5 Flash (Low)' } }, null, 2));
  await mkdir(profile, { recursive: true });
  await mkdir(path.join(sandbox.home, '.local', 'bin'), { recursive: true });
  await symlink(agy, path.join(sandbox.home, '.local', 'bin', 'agy'));
  await writeFile(path.join(profile, 'workspaces.json'), JSON.stringify([{ id: 'agy', name: 'agy 模型', kind: 'local', cwd: folder, agent: 'agy' }]));
  const env = { ...privateServer.env, ...sandbox.env, LECTERN_LOCALE: 'zh-CN', LECTERN_USER_DATA: profile, LECTERN_DIAGNOSTIC_CONTENT: '0', LECTERN_LOG_DIR: path.join(root, 'diagnostics') };
  delete env.LECTERN_DEV_URL; delete env.ELECTRON_RUN_AS_NODE;
  const exe = process.argv[2];
  app = await _electron.launch({ args: [...(exe ? [] : ['.']), ...(process.platform === 'darwin' ? ['--use-mock-keychain'] : [])], ...(exe && { executablePath: path.resolve(exe) }), env });
  const page = await app.firstWindow();
  page.setDefaultTimeout(30000);
  await resizeWindow(app, page, 1400, 900).catch(() => {});
  // Antigravity's folders are on their own sidebar tab.
  await showAgentView(page, 'Antigravity');
  const input = page.locator('form.composer textarea');
  const ready = () => page.waitForFunction(() => { const el = document.querySelector('form.composer textarea'); return el && !el.matches(':disabled, [aria-disabled="true"]'); }, null, { timeout: 30000 });
  const trigger = kind => page.locator(`.session-settings button[data-setting-kind="${kind}"]`);
  const shows = (kind, text, timeout = 30000) => page.waitForFunction(([kind, text]) =>
    document.querySelector(`.session-settings button[data-setting-kind="${kind}"]`)?.textContent?.includes(text), [kind, text], { timeout });
  const options = () => page.locator('.setting-options button[role="option"]').allInnerTexts();
  const text = async kind => (await trigger(kind).innerText()).trim();
  const detail = async kind => await trigger(kind).getAttribute('data-tip-detail') ?? '';
  const live = () => page.waitForFunction(() => document.querySelector('.session-settings')?.getAttribute('data-setting-initialization') === 'ready', null, { timeout: 30000 });
  const option = label => page.locator('.setting-options button[role="option"]').filter({ has: page.locator('strong', { hasText: new RegExp(`^${label.replace(/[.()]/g, '\\$&')}$`) }) });
  const pickExact = async (kind, label) => { await trigger(kind).click(); await option(label).first().click(); };
  const newChat = async () => { await page.getByRole('button', { name: '在 agy 模型 新建对话' }).click(); await page.locator('.draft-settings[data-draft-settings="ready"]').waitFor(); };
  try {
    step('a new chat: agy\'s models, one row each, its default model and effort');
    await newChat();
    await shows('model', '默认 · Gemini 4 Carbon');
    await shows('effort', '默认 · medium');
    await trigger('model').click();
    const models = await options();
    for (const name of ['Gemini 4 Neon', 'Gemini 4 Hydrogen', 'Gemini 4 Argon', 'Gemini 3 Flash']) assert.ok(models.some(text => text.split('\n')[0] === name), `${name} in ${models.join(' | ')}`);
    // Variants are efforts of one row (a lone one, "Gemini 3.1 Pro (Low)", stays whole as in agy's picker).
    assert.ok(!models.some(text => /^Gemini 4 .*\(/.test(text.split('\n')[0])), models.join(' | '));
    await option('Gemini 4 Neon').click();
    await trigger('effort').click();
    assert.deepEqual((await options()).map(text => text.split('\n')[0]), ['默认', 'low', 'medium', 'high', 'xhigh']);
    await option('high').click();
    await shows('effort', 'high');

    step('the conversation runs on the chosen model and effort, both shown');
    await ready();
    await input.fill('hello models');
    await page.locator('form.composer .send-button').click();
    await page.waitForFunction(() => [...document.querySelectorAll('article.message-assistant')].some(el => el.innerText.includes('REPLY to: hello models')), null, { timeout: 40000 });
    await live();
    await shows('model', 'Gemini 4 Neon');
    await shows('effort', 'high');
    // agy reports "Gemini 4 Neon (High)": the model button names the row, the effort shows once, on its own button.
    assert.equal(await text('model'), 'Gemini 4 Neon');
    // What agy ran: the chosen variant from the first request on, taken when it started (no refused launch flags).
    assert.deepEqual(sent('hello models'), ['gemini-4-neon', 'HIGH']);
    assert.deepEqual(await refusedLaunches(), []);
    assert.match(await detail('model'), /状态栏上报的模型 · Gemini 4 Neon。/);
    assert.doesNotMatch(await detail('model'), /\(High\)/);

    step('the status bar names agy\'s permission mode as Claude Code\'s and has no prompt cache item');
    // A signed-in agy started in its auto mode (cycle_mode "auto"); from 1.5.30 one signed in with Application Default
    // Credentials starts in its default mode and has no auto mode (shift+tab: default → accept-edits → plan, as through
    // a gateway): no cycle_mode, no hint in the box. It reports no prompt cache.
    // (agy's version read in the sandbox: nothing touches the real ~/.gemini.)
    const agyVersion = /\d+\.\d+\.\d+/.exec(execFileSync(agy, ['--version'], { env: { ...process.env, ...sandbox.env }, cwd: sandbox.home }).toString())?.[0];
    // The mode agy itself says it is in: its status line's cycle_mode, else the grey hint in its empty box (none: the
    // default mode). Which one it starts in is agy's: 1.5.30 starts in its auto mode where its own sandbox runs (CI)
    // and in the default mode where it can't (this container: "connecting to sandbox server").
    const agyMode = () => {
      const pane = privateServer.tmux('list-panes', '-a', '-F', '#{pane_id}').trim().split('\n')[0];
      const option = privateServer.tmux('show-options', '-p', '-t', pane).split('\n').find(line => line.startsWith('@lectern_agy_status_'));
      let cycle;
      try { cycle = option && JSON.parse(Buffer.from(option.split(' ').pop(), 'base64').toString()).cycle_mode; } catch { /* unreadable */ }
      if (typeof cycle === 'string' && cycle) return cycle;
      const hint = /^> (Auto|Plan|Accept-edits) mode: /m.exec(privateServer.tmux('capture-pane', '-p', '-t', pane))?.[1];
      return hint === 'Auto' ? 'auto' : hint ? `unexpected ${hint}` : 'default';
    };
    const mode = agyMode(), label = { auto: '自动', default: '手动' }[mode];
    assert.ok(label, `agy ${agyVersion} reports mode ${mode}`);
    await page.waitForFunction(mode => document.querySelector('.session-execution-mode')?.getAttribute('data-execution-mode') === mode, mode, { timeout: 30000 })
      .catch(async error => {
        // What Lectern shows, agy's last status-line sample (its cycle_mode) and the box's last rows, for a CI log.
        const shown = await page.evaluate(() => { const node = document.querySelector('.session-execution-mode');
          return node ? `${node.getAttribute('data-execution-mode')} "${node.textContent?.trim()}"` : 'no mode item'; });
        const panes = privateServer.tmux('list-panes', '-a', '-F', '#{pane_id}').trim().split('\n').filter(Boolean);
        const seen = panes.map(pane => {
          const options = privateServer.tmux('show-options', '-p', '-t', pane).split('\n').filter(line => line.startsWith('@lectern_agy_status_'));
          const sample = options.map(line => { try { return JSON.parse(Buffer.from(line.split(' ').pop(), 'base64').toString()).cycle_mode ?? 'no cycle_mode'; } catch { return 'unreadable'; } });
          return `${pane} cycle_mode ${JSON.stringify(sample)}; screen:\n${privateServer.tmux('capture-pane', '-p', '-t', pane).trimEnd().split('\n').slice(-10).join('\n')}`;
        });
        throw new Error(`agy ${agyVersion}: wanted mode ${mode}, Lectern shows ${shown}\n${seen.join('\n')}`, { cause: error });
      });
    assert.equal((await page.locator('.session-execution-mode').innerText()).trim(), label);
    assert.equal(await page.locator('.telemetry-cache').count(), 0);
    // agy's context: the bar shows a whole share of where agy compacts (512,000 for this sign-in's default Gemini 4 model,
    // compact-threshold.ts), the
    // hover that share and the window's (12,000 to 14,000 of 1,048,576 tokens: 1.1…% to 1.3…%) to two decimals, of agy's
    // own context count (total_input_tokens). (agy's first sample after a reply can still count the request's 12,000.)
    const context = page.locator('.session-context-usage');
    // agy's status line lags: a sample from before the reply was counted shows 0% first (Lectern shows the latest sample).
    const shownShare = () => page.evaluate(() => document.querySelector('.session-context-usage .context-number')?.textContent?.trim() ?? '');
    await page.waitForFunction(() => /^[1-9]\d*%$/.test(document.querySelector('.session-context-usage .context-number')?.textContent?.trim() ?? ''), null, { timeout: 30000 })
      .catch(async error => { throw new Error(`the context share never read above 0% (it reads ${JSON.stringify(await shownShare())})`, { cause: error }); });
    const hover = await context.getAttribute('data-tip-detail') ?? '';
    const figure = re => Number(re.exec(hover)?.[1]?.replaceAll(',', ''));
    const [counted, threshold, toCompact, window, share] = [/本次上下文输入 ([\d,]+) tokens/, /自动压缩阈值 ([\d,]+) tokens/,
      /自动压缩阈值 [\d,]+ tokens，已用 (\d+(?:\.\d+)?)%/, /模型窗口 ([\d,]+) tokens/, /模型窗口 [\d,]+ tokens，已用 (\d+\.\d+)%/].map(figure);
    // agy 1.6.0 used 512,000 for Gemini 4 Neon, 1.6.1 uses 256,000; Lectern derives it dynamically from agy's status line.
    assert.ok(threshold >= 100_000 && threshold <= window, hover);
    const liveStatus = (() => {
      const pane = privateServer.tmux('list-panes', '-a', '-F', '#{pane_id}').trim().split('\n')[0];
      const option = privateServer.tmux('show-options', '-p', '-t', pane).split('\n').find(line => line.startsWith('@lectern_agy_status_'));
      try { return option && JSON.parse(Buffer.from(option.split(' ').pop(), 'base64').toString()); } catch { return undefined; }
    })();
    const livePct = liveStatus?.context_window?.used_percentage;
    if (typeof livePct === 'number' && livePct > 0) assert.ok(Math.abs(toCompact - livePct) <= 0.1, `derived ${toCompact}% vs agy ${livePct}%: ${hover}`);
    assert.ok(share > 1 && share < 2, hover);
    // The hover gives two decimals: the count over the window, and over the threshold, rounds to each.
    assert.ok(Math.abs(counted / window * 100 - share) <= 0.005 + 1e-9, `the count over the window is the share: ${hover}`);
    assert.ok(Math.abs(counted / threshold * 100 - toCompact) <= 0.005 + 1e-9, `the count over the threshold is the ring's share: ${hover}`);
    assert.equal(await shownShare(), `${Math.round(toCompact)}%`);

    step('switch the effort, then the model, while it runs');
    await ready();
    await pickExact('effort', 'low');
    await shows('effort', 'low');

    step('the Orchestrator: one row with the saved Planner and Executor, one step in and out, no effort of its own');
    await ready();
    await trigger('model').click();
    assert.deepEqual((await options()).filter(text => text.startsWith('Orchestrator')).map(text => text.split('\n').map(line => line.trim()).filter(Boolean)),
      [['Orchestrator', roles]]);
    await option('Orchestrator').click();
    await shows('model', 'Orchestrator');
    await page.waitForFunction(() => document.querySelector('.session-settings button[data-setting-kind="effort"]')?.textContent?.trim() === '推理强度');
    assert.equal(await text('model'), 'Orchestrator');
    assert.ok((await detail('model')).includes(`这台机器保存的设置：${roles}。它们的模型和推理强度请在终端里用 /model 调整。`), await detail('model'));
    assert.match(await detail('effort'), /^Orchestrator 没有统一的推理强度/);
    await trigger('effort').click();
    assert.deepEqual(await options(), []);
    await page.locator('.setting-menu-note', { hasText: 'Orchestrator 没有统一的推理强度' }).waitFor();
    await trigger('effort').click();
    await ready();
    await pickExact('model', 'Gemini 4 Hydrogen');
    await shows('model', 'Gemini 4 Hydrogen');
    assert.equal(await text('model'), 'Gemini 4 Hydrogen');
    assert.ok(!(await page.locator('article.message-user').allInnerTexts()).some(text => /\/(model|effort)\b/.test(text)), 'no /model or /effort prompt');

    step('a later new chat starts on the defaults agy saved; a level chosen alone runs that model at it');
    await newChat();
    await shows('model', '默认 · Gemini 4 Hydrogen');
    await pickExact('effort', 'low');
    await shows('effort', 'low');
    await ready();
    await input.fill('hello default low');
    await page.locator('form.composer .send-button').click();
    await page.waitForFunction(() => [...document.querySelectorAll('article.message-assistant')].some(el => el.innerText.includes('REPLY to: hello default low')), null, { timeout: 40000 });
    await live();
    await shows('model', 'Gemini 4 Hydrogen');
    await shows('effort', 'low');
    assert.deepEqual(sent('hello default low'), ['gemini-4-hydrogen', 'LOW']);
    assert.deepEqual(await refusedLaunches(), []);

    step('a new chat on the Orchestrator: no effort to choose, then it runs on it');
    await newChat();
    await shows('model', '默认 · Gemini 4 Hydrogen');
    await pickExact('model', 'Orchestrator');
    await shows('model', 'Orchestrator');
    assert.equal(await trigger('effort').isDisabled(), true);
    assert.match(await detail('effort'), /^Orchestrator 没有统一的推理强度/);
    await ready();
    await input.fill('hello orchestrator');
    await page.locator('form.composer .send-button').click();
    await page.waitForFunction(() => [...document.querySelectorAll('article.message-assistant')].some(el => el.innerText.includes('REPLY to: hello orchestrator')), null, { timeout: 40000 });
    await live();
    await page.waitForFunction(() => document.querySelector('.session-settings button[data-setting-kind="model"]')?.getAttribute('data-tip-detail')?.includes('状态栏上报的模型 · Orchestrator'), null, { timeout: 30000 });
    assert.equal(await text('model'), 'Orchestrator');
    assert.deepEqual(await refusedLaunches(), []);
  } catch (error) {
    console.error('FAILED', error?.message ?? error);
    await page.screenshot({ path: path.join(root, 'failure.png') }).catch(() => {});
    throw error;
  }
  console.log(JSON.stringify({ ok: true, steps: ['new chat lists', 'chosen model and effort', 'mode and no cache', 'switch', 'orchestrator', 'new defaults, a level alone', 'new chat on orchestrator'] }));
} finally {
  await app?.close().catch(() => {});
  // agy writes its caches as it quits: wait for it before the sandbox goes.
  await stopAgyServer(privateServer);
  await gateway.close();
  if (!process.env.LECTERN_KEEP_E2E) await rm(root, { recursive: true, force: true });
}
