// node scripts/usage-e2e.mjs [packaged-executable]
// The Usage tab (UsageSettings.tsx) on this computer, with a sandboxed HOME, CLAUDE_CONFIG_DIR and CODEX_HOME holding
// transcripts written the way each CLI writes them: Claude Code requests over several days and models, a reply split
// into two records with the same message id, a subagent, a request to a model the price table does not list; a Codex
// rollout whose quota refresh repeats a token count; an Antigravity transcript. Checks the figures,
// that a transcript appended to is read again on Rescan, and takes a screenshot in both languages. No Claude process
// starts and no model or SSH machine is contacted.
import { createPrivateTmux } from './fixtures/private-tmux.mjs';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, writeFile, appendFile } from 'node:fs/promises';
import path from 'node:path';
import { _electron } from './fixtures/electron.mjs';

const root = await realpath(await mkdtemp('/tmp/lectern-usage-'));
const privateServer = createPrivateTmux(root);
const results = path.resolve('test-results');
const profile = path.join(root, 'profile'), config = path.join(root, 'claude'), cwd = path.join(root, 'work', 'shop');
const home = path.join(root, 'home'), codexHome = path.join(root, 'codex');
const project = path.join(config, 'projects', cwd.replace(/[^a-z0-9-]/gi, '-'));
const SESSION = '11111111-2222-4333-8444-555555555555', OTHER = '22222222-2222-4333-8444-555555555555';
const CODEX_THREAD = '01a26a5d-6243-7162-b0d9-9ca7fda6113e', AGY_CONVERSATION = '33333333-2222-4333-8444-555555555555';
const day = n => new Date(Date.now() - n * 86_400_000).toISOString();
let serial = 0;
function reply(id, at, model, [input, write, read, output]) {
  return JSON.stringify({ parentUuid: null, isSidechain: false, message: { id, type: 'message', role: 'assistant', model, content: [{ type: 'text', text: 'OK.' }],
    stop_reason: 'end_turn', usage: { input_tokens: input, cache_creation_input_tokens: write, cache_read_input_tokens: read, output_tokens: output,
      cache_creation: { ephemeral_1h_input_tokens: 0, ephemeral_5m_input_tokens: write } } },
  requestId: `req_${id}`, type: 'assistant', uuid: `00000000-0000-4000-8000-${String(++serial).padStart(12, '0')}`, timestamp: at, cwd, sessionId: SESSION }) + '\n';
}

async function launch(locale) {
  const env = { ...privateServer.env, HOME: home, CODEX_HOME: codexHome, CLAUDE_CONFIG_DIR: config, LECTERN_LOCALE: locale, LECTERN_USER_DATA: profile, LECTERN_LOG_DIR: path.join(root, 'logs'), LECTERN_DIAGNOSTIC_CONTENT: '0' };
  delete env.LECTERN_DEV_URL; delete env.ELECTRON_RUN_AS_NODE;
  const exe = process.argv[2];
  const extra = process.env.LECTERN_E2E_HEADLESS === '1' ? ['--ozone-platform=headless', '--no-sandbox'] : [];
  if (process.platform === 'darwin') extra.push('--use-mock-keychain');
  const app = await _electron.launch({ args: exe ? extra : ['.', ...extra], ...(exe && { executablePath: path.resolve(exe) }), env });
  const page = await app.firstWindow();
  page.setDefaultTimeout(20000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  return { app, page, errors };
}

let app;
try {
  await mkdir(path.join(project, SESSION, 'subagents'), { recursive: true });
  await mkdir(cwd, { recursive: true });
  // $4 in + $20 out per million for Opus 5.5 (src/shared/model-prices.json); Sonnet 5.5 $2 / $10.
  await writeFile(path.join(project, `${SESSION}.jsonl`),
    reply('msg_1', day(2), 'claude-opus-5-5', [1_000_000, 0, 0, 0])
    + reply('msg_1', day(2), 'claude-opus-5-5', [1_000_000, 0, 0, 0]) // the same reply's second block: counted once
    + reply('msg_2', day(1), 'claude-opus-5-5', [0, 0, 0, 100_000])
    + reply('msg_3', day(0), 'some-gateway-model', [5, 0, 0, 5]));
  await writeFile(path.join(project, SESSION, 'subagents', 'agent-a1.jsonl'), reply('msg_4', day(1), 'claude-sonnet-5-5', [500_000, 0, 0, 0]));
  await writeFile(path.join(project, `${OTHER}.jsonl`), reply('msg_5', day(40), 'claude-opus-5-5', [250_000, 0, 0, 0]));
  // Codex: gpt-5.6-sol at $5 per million input; its input counts the cached part. Antigravity: Gemini 4 Neon at $3.
  const date = new Date(day(1)), dir = path.join(codexHome, 'sessions', String(date.getUTCFullYear()), String(date.getUTCMonth() + 1).padStart(2, '0'), String(date.getUTCDate()).padStart(2, '0'));
  await mkdir(dir, { recursive: true });
  const codex = (ordinal, type, payload) => JSON.stringify({ timestamp: day(1), ordinal, type, payload }) + '\n';
  const count = ordinal => codex(ordinal, 'event_msg', { type: 'token_count', info: { total_token_usage: { input_tokens: 200_000, cached_input_tokens: 100_000, output_tokens: 0, total_tokens: 200_000 },
    last_token_usage: { input_tokens: 200_000, cached_input_tokens: 100_000, output_tokens: 0, reasoning_output_tokens: 0, total_tokens: 200_000 } } });
  await writeFile(path.join(dir, `rollout-2026-12-01T10-00-00-${CODEX_THREAD}.jsonl`), codex(0, 'session_meta', { id: CODEX_THREAD, cwd })
    + codex(1, 'turn_context', { cwd, model: 'gpt-5.6-sol' }) + count(2) + count(3));
  const agy = path.join(home, '.gemini', 'antigravity-cli', 'brain', AGY_CONVERSATION, '.system_generated', 'logs');
  await mkdir(agy, { recursive: true });
  await writeFile(path.join(agy, 'transcript.jsonl'), JSON.stringify({ step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: day(0),
    model: 'gemini-4-neon', input_tokens: 1_000_000, cache_read_tokens: 0, output_tokens: 0, content: 'OK.' }) + '\n');

  let launched = await launch('zh-CN'), page = launched.page;
  app = launched.app;
  // Verify Usage is completely separated from Settings.
  await page.locator('.sidebar-footer').getByRole('button', { name: '界面与连接设置', exact: true }).click();
  const settings = page.getByRole('region', { name: '设置', exact: true });
  await settings.waitFor();
  assert.equal(await settings.locator('nav').getByRole('button', { name: '用量统计', exact: true }).count(), 0, 'Usage is not inside Settings');
  await settings.getByRole('button', { name: '关闭设置', exact: true }).click();
  await settings.waitFor({ state: 'detached' });

  const usage = page.getByRole('region', { name: '用量统计', exact: true });
  await page.locator('.sidebar-footer').getByRole('button', { name: '用量统计', exact: true }).click();
  await usage.waitFor();
  const tile = label => usage.locator('.usage-tile', { hasText: label }).locator('strong');
  // 30 days: Claude Code 4 + 2 + 1, Codex 0.55 (its repeated count once, 100k cached at $0.5 a million), Antigravity 3 dollars;
  // msg_5 (40 days ago) only under All.
  await page.waitForFunction(() => document.querySelectorAll('.usage-machines li[data-state="ok"]').length === 3);
  assert.equal(await tile('估算费用').textContent(), '$10.55');
  assert.equal(await tile('请求数').textContent(), '6');
  const clis = await usage.locator('.usage-table-section', { hasText: '按 CLI' }).locator('tbody tr td:first-child').allTextContents();
  assert.deepEqual(clis, ['Claude Code', 'Antigravity', 'Codex']);
  await usage.getByLabel('CLI', { exact: true }).selectOption('codex');
  assert.equal(await tile('请求数').textContent(), '1');
  await usage.getByLabel('CLI', { exact: true }).selectOption('');
  await usage.getByText(/1 次请求的模型不在价格表里.*some-gateway-model/).waitFor();
  const models = await usage.locator('.usage-table-section', { hasText: '按模型' }).locator('tbody tr td:first-child').allTextContents();
  assert.deepEqual(models, ['claude-opus-5-5', 'gemini-4-neon', 'claude-sonnet-5-5', 'gpt-5.6-sol', 'some-gateway-model']);
  await usage.getByLabel('时间范围').selectOption('all');
  assert.equal(await tile('估算费用').textContent(), '$11.55');
  await page.screenshot({ path: path.join(results, 'usage-zh-CN.png') });

  // Exercise the actual preload boundary. Rescanning the same files must not broadcast
  // the complete report to every window or invalidate this pane's data and filters.
  const changes = await page.evaluateHandle(() => {
    const signals = [];
    const stop = window.desktop.onUsageChanged(progress => signals.push({
      revision: progress.revision, heavy: 'buckets' in progress,
      done: progress.machines.every(item => item.state === 'ok'),
    }));
    return { signals, stop };
  });
  const initialRevision = await page.evaluate(async () => (await window.desktop.usageReport()).revision);
  await usage.getByRole('button', { name: '重新统计' }).click();
  await page.waitForFunction(({ signals }) => signals.at(-1)?.done, changes);
  const same = await changes.evaluate(({ signals }) => signals);
  assert.ok(same.length && same.every(item => item.revision === initialRevision && !item.heavy), JSON.stringify(same));
  assert.equal(await usage.getByLabel('时间范围').inputValue(), 'all');
  assert.equal(await tile('估算费用').textContent(), '$11.55');

  // Appended since: Rescan reads the new bytes.
  await appendFile(path.join(project, `${SESSION}.jsonl`), reply('msg_6', day(0), 'claude-sonnet-5-5', [0, 0, 0, 100_000]));
  await usage.getByRole('button', { name: '重新统计' }).click();
  await page.waitForFunction(() => [...document.querySelectorAll('.usage-tile strong')][0]?.textContent === '$12.55');
  await page.waitForFunction(({ signals }) => signals.at(-1)?.done && signals.at(-1).revision > signals[0].revision, changes);
  assert.equal(await changes.evaluate(({ signals, stop }) => { stop(); return signals.some(item => item.heavy); }), false);
  await changes.dispose();
  assert.deepEqual(launched.errors, []);
  await app.close();

  launched = await launch('en'); app = launched.app; page = launched.page;
  const english = page.getByRole('region', { name: 'Usage', exact: true });
  if (!await english.isVisible().catch(() => false)) {
    if (!await page.locator('#workspace-sidebar').isVisible()) await page.locator('.nav-handle').click();
    await page.locator('.sidebar-footer').getByRole('button', { name: 'Usage', exact: true }).click();
  }
  await english.waitFor();
  await page.waitForFunction(() => document.querySelectorAll('.usage-machines li[data-state="ok"]').length === 3);
  await english.getByLabel('Time range').selectOption('all');
  assert.equal(await english.locator('.usage-tile', { hasText: 'Estimated cost' }).locator('strong').textContent(), '$12.55');
  await page.screenshot({ path: path.join(results, 'usage-en.png') });
  assert.deepEqual(launched.errors, []);
  console.log('usage-e2e: ok');
} finally {
  await app?.close().catch(() => {});
  privateServer.killAll();
  await rm(root, { recursive: true, force: true });
}
