// npm run build && node scripts/codex-persistent-e2e.mjs [packaged-executable]
// A Persistent turn (gpt-6.3-astra's level, research/config-models.md §4.4) in the desktop app, with the installed codex
// in a sandbox against the loopback fake (scripts/codex-matrix/persistent.mjs: a model listing the level and the async
// message tool; work, an answer sampled again, sleeps, an async message). No real model request. The level chosen
// in the draft with Lectern's note; the turn at work through its sleeps (no busy row after an answer), the work before
// each answer folded; unread from the async message while the turn goes on; a message sent meanwhile queued, then sent
// now as a steer that wakes it; stopped during its next sleep; the rewind list with the steer listed and not chosen.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron, resizeWindow } from './fixtures/electron.mjs';
import { createPrivateTmux } from './fixtures/private-tmux.mjs';
import { cliMentions } from './fixtures/agent-wording.mjs';
import { showAgentView } from './fixtures/agent-view.mjs';
import { focusWindow } from './fixtures/focus-window.mjs';
import { MODELS, startFakeCodex } from './codex-matrix/fake-codex.mjs';
import { DEMO_PLANS } from './codex-matrix/plans.mjs';
import { PERSISTENT_MODEL, persistentPlans } from './codex-matrix/persistent.mjs';
import { codexSandbox, findCodex, stopCodexServer } from './codex-matrix/sandbox.mjs';

const codex = findCodex();
if (!codex || process.platform === 'win32') { console.log('SKIP codex-persistent-e2e: codex is not installed'); process.exit(0); }
const root = await realpath(await mkdtemp(path.join(process.platform === 'darwin' ? '/tmp' : tmpdir(), 'lectern-codex-persistent-')));
const fake = await startFakeCodex({ plans: { ...DEMO_PLANS, ...persistentPlans({ beforeHeadsUp: 10_000 }) }, models: [PERSISTENT_MODEL, ...MODELS] });
await mkdir(path.join(root, 'sandbox'));
const sandbox = codexSandbox({ fake, binary: codex, root: path.join(root, 'sandbox'), model: PERSISTENT_MODEL.slug, effort: 'low' });
const privateServer = createPrivateTmux(path.join(root, 'tmux'));
const profile = path.join(root, 'profile');
let app;
const step = name => console.log(`STEP ${name}`);
try {
  await mkdir(profile, { recursive: true });
  await mkdir(path.join(sandbox.home, '.local', 'bin'), { recursive: true });
  await symlink(codex, path.join(sandbox.home, '.local', 'bin', 'codex'));
  await writeFile(path.join(profile, 'workspaces.json'), JSON.stringify([{ id: 'cx', name: 'cx 项目', kind: 'local', cwd: sandbox.work, agent: 'codex' }]));
  const host = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(?:OPENAI_|CODEX_|AZURE_OPENAI_|TMUX$|TMUX_PANE$|SSL_CERT_)/.test(key)));
  const env = { ...host, ...privateServer.env, ...sandbox.env, LECTERN_LOCALE: 'zh-CN', LECTERN_USER_DATA: profile, LECTERN_DIAGNOSTIC_CONTENT: '0',
    LECTERN_LOG_DIR: path.join(root, 'diagnostics') };
  delete env.LECTERN_DEV_URL; delete env.ELECTRON_RUN_AS_NODE;
  const exe = process.argv[2];
  app = await _electron.launch({ args: [...(exe ? [] : ['.']), ...(process.platform === 'darwin' ? ['--use-mock-keychain'] : [])], ...(exe && { executablePath: path.resolve(exe) }), env });
  const page = await app.firstWindow();
  page.setDefaultTimeout(30000);
  await resizeWindow(app, page, 1400, 900).catch(() => {});
  const input = () => page.locator('form.composer textarea');
  const ready = (timeout = 30000) => page.waitForFunction(() => { const el = document.querySelector('form.composer textarea'); return el && !el.matches(':disabled, [aria-disabled="true"]'); }, null, { timeout });
  const waitReply = (needle, timeout = 30000) => page.waitForFunction(text => [...document.querySelectorAll('article.message-assistant:not([data-leaving])')]
    .some(el => el.innerText.includes(text)), needle, { timeout });
  const send = async text => { await ready(); await input().fill(text); await page.locator('form.composer .send-button').click(); };
  const ownWords = async where => assert.deepEqual(await cliMentions(page, ['Claude', 'Antigravity']), [], `no other CLI named in the Codex conversation (${where})`);
  const rowState = id => page.evaluate(id => { const row = document.querySelector(`.session-row[data-session-id="${id}"]`);
    return row ? `${row.getAttribute('data-status')}${row.hasAttribute('data-unread') ? ' unread' : ''}` : 'gone'; }, id);
  const tmux = (...args) => { try { return privateServer.tmux(...args); } catch { return ''; } };
  const codexPane = () => tmux('list-panes', '-a', '-F', '#{pane_id} #{session_name}').split('\n').find(line => / lectern-codex-/.test(line))?.split(' ')[0];
  const screen = () => { const id = codexPane(); return id ? tmux('capture-pane', '-p', '-t', id) : ''; };
  const asked = text => fake.requests.some(request => request.kind === 'main' && JSON.stringify(request.body?.input ?? '').includes(text));
  const dump = async error => {
    console.error('FAILED', error?.message ?? error);
    console.error('PANE\n' + screen().split('\n').filter(l => l.trim()).slice(-20).join('\n'));
    console.error('UI', JSON.stringify(await page.evaluate(() => ({ status: document.querySelector('.session-row.active')?.getAttribute('data-status'),
      banners: [...document.querySelectorAll('.error-banner, .resume-bar, .notice-banner, [role="alert"]')].map(el => el.textContent?.slice(0, 200)),
      dialogs: [...document.querySelectorAll('dialog[open]')].map(el => el.textContent?.slice(0, 300)) })).catch(() => ({}))));
    console.error('FAKE', JSON.stringify(fake.requests.slice(-6).map(({ kind, plan, step, effort }) => ({ kind, plan, step, effort }))));
  };
  try {
    step('the draft\'s level menu: Persistent, with what it means for the turn');
    await showAgentView(page, 'Codex');
    await page.getByRole('button', { name: '在 cx 项目 新建对话' }).click();
    await page.locator('.draft-settings[data-draft-settings="ready"]').waitFor();
    await page.locator('.draft-settings button[data-setting-kind="effort"]').click();
    const persistent = page.locator('.setting-options button[role="option"]').filter({ has: page.locator('strong', { hasText: /^persistent$/ }) });
    const note = await persistent.innerText();
    assert.match(note, /长时间运行：一轮可能持续数小时[\s\S]*插话[\s\S]*停止结束这一轮/);
    await persistent.click();
    await ownWords('the level menu');

    step('the turn: at work through its sleeps, no busy row after an answer, the work before each answer folded');
    await send('go cx:persist');
    await waitReply('First result: all good.', 40000);
    const id = await page.locator('.session-row.active').getAttribute('data-session-id');
    assert.ok(fake.requests.filter(request => request.kind === 'main').every(request => request.effort === 'disabled'), 'Persistent goes to the API as effort "disabled"');
    assert.equal(await rowState(id), 'working');
    // While it sleeps after the answer the stop stays offered. Wait briefly for Codex's TUI to redraw from
    // Working into its post-answer sleep (the rollout JSONL can flush the answer slightly ahead of the TUI).
    for (const end = Date.now() + 8000; /esc to interrupt/.test(screen()) && Date.now() < end;) await page.waitForTimeout(150);
    assert.doesNotMatch(screen(), /esc to interrupt/, 'Codex shows no busy row now');
    assert.equal(await rowState(id), 'working');
    await page.locator('form.composer .interrupt-button').waitFor({ timeout: 15000 });

    step('away from it: the async message marks it unread while the turn goes on');
    await page.locator('.new-chat-button').click();
    await page.waitForFunction(id => !document.querySelector(`.session-row[data-session-id="${id}"]`)?.classList.contains('active'), id);
    const states = [];
    for (const end = Date.now() + 30000; Date.now() < end; await page.waitForTimeout(250)) {
      const state = await rowState(id);
      if (states.at(-1) !== state) states.push(state);
      if (state === 'working unread') break;
    }
    assert.equal(states.at(-1), 'working unread', states.join(' → '));
    await page.locator(`.session-row[data-session-id="${id}"]`).click();
    // Back on it as a reader is: the window focused (fixtures/focus-window.mjs; macOS kept the row unread otherwise).
    await focusWindow(app, page);
    await waitReply('Heads up: still watching.', 15000);
    const reply = page.locator('article.message-assistant:not([data-leaving])', { hasText: 'Heads up: still watching.' }).first();
    assert.ok(await reply.locator('.process-fold').count() >= 1, 'the work before the answers folds');
    assert.equal(await reply.locator('.activity-verb', { hasText: /^send_message_to_user_async$/ }).count(), 0, 'no card for the async message\'s tool');
    await ownWords('the long turn');

    step('a message sent meanwhile steers in and wakes the turn from its sleep');
    await ready();
    await input().fill('steer note');
    const actions = page.locator('form.composer .composer-turn-action');
    await actions.first().waitFor({ timeout: 15000 });
    if (/∞ (?:Sleeping|Persistent)/.test(screen())) {
      assert.equal(await actions.count(), 1, 'Codex 0.178+ Persistent turn offers steer only (no queue button)');
      assert.equal(await actions.first().getAttribute('aria-label'), '立即引导');
      await actions.first().click();
    } else {
      await actions.first().click();
      const queue = page.locator('section.turn-queue:not([data-leaving])');
      await queue.waitFor({ timeout: 15000 });
      assert.ok(!asked('steer note'), 'not sent to the model yet');
      await queue.getByRole('button', { name: '立即发送队列' }).click();
    }
    await page.locator('article.message-user:not([data-leaving])', { hasText: 'steer note' }).waitFor({ timeout: 30000 });
    await waitReply('Noted: steer seen.', 30000);
    assert.equal(await rowState(id), 'working');
    await ownWords('the steer');

    step('stopped during its next sleep: interrupted, idle, the time since the steer');
    await page.waitForTimeout(1000);
    await page.locator('form.composer .interrupt-button').click();
    await page.waitForFunction(id => document.querySelector(`.session-row[data-session-id="${id}"]`)?.getAttribute('data-status') === 'idle', id, { timeout: 30000 });
    const last = page.locator('article.message-assistant:not([data-leaving])', { hasText: 'Noted: steer seen.' }).last();
    await last.locator('.message-interrupted').waitFor({ timeout: 15000 });
    await ownWords('stopped');

    step('the rewind list: the steer listed where Codex lists it, not to be chosen, and why');
    await ready();
    await page.locator('.rewind-launch').click();
    const picker = page.locator('dialog.rewind-picker[open]');
    await picker.waitFor();
    const rows = picker.locator('.rewind-choices button');
    assert.deepEqual(await rows.evaluateAll(buttons => buttons.map(button => [button.querySelector('span')?.firstChild?.textContent, button.disabled, button.hasAttribute('data-rewind-steer')])),
      [['steer note', true, true], ['go cx:persist', false, false]]);
    assert.match(await picker.locator('[data-rewind-steer] .rewind-steer-note').innerText(), /插话.*Codex CLI 把它算在这一轮里，不能单独回退到它/);
    await ownWords('the rewind list');
    await picker.getByRole('button', { name: '关闭回退选择' }).click().catch(async () => { await page.keyboard.press('Escape'); });
    await picker.waitFor({ state: 'detached' });
    const steerMessage = page.locator('article.message-user:not([data-leaving])', { hasText: 'steer note' }).first();
    await steerMessage.hover();
    assert.equal(await steerMessage.locator('button.message-rewind').isDisabled(), true);
  } catch (error) { await dump(error); await page.screenshot({ path: path.join(root, 'failure.png') }).catch(() => {}); throw error; }
  console.log(JSON.stringify({ ok: true, steps: ['level menu', 'long turn at work', 'unread while it goes on', 'queue and steer', 'stop', 'rewind list'] }));
} finally {
  await app?.close().catch(() => {});
  await stopCodexServer(privateServer);
  await sandbox.remove();
  await fake.close();
  if (!process.env.LECTERN_KEEP_E2E) await rm(root, { recursive: true, force: true });
}
