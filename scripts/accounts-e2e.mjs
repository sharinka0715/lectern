// npm run build && node scripts/accounts-e2e.mjs [packaged-executable]
// Codex account switching in the desktop app (src/renderer/AccountSwitchDialog.tsx, AccountsSettings.tsx,
// DraftAccount.tsx, the status line's chip), with the installed codex in the ChatGPT sandbox of scripts/codex-matrix/
// (its own HOME and CODEX_HOME, a loopback fake service as HTTPS proxy, forged sign-ins: no real account, no real
// request). Settings → Accounts; a new chat's account row; signing in to a new account (the current one kept, Codex
// signed out, "the user signs in in a terminal" is a new auth.json, Check); closing Lectern's conversation first and
// "resume these conversations"; another Codex process found and the red Force button; switching back; a refused
// sign-in undone. LECTERN_ACCOUNTS_SHOTS=<dir> also saves screenshots there.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron, resizeWindow } from './fixtures/electron.mjs';
import { createPrivateTmux } from './fixtures/private-tmux.mjs';
import { showAgentView } from './fixtures/agent-view.mjs';
import { startFakeCodex } from './codex-matrix/fake-codex.mjs';
import { DEMO_PLANS } from './codex-matrix/plans.mjs';
import { chatgptAuth, codexSandbox, findCodex, stopCodexServer } from './codex-matrix/sandbox.mjs';

const codex = findCodex();
if (!codex || process.platform === 'win32') { console.log('SKIP accounts-e2e: codex is not installed'); process.exit(0); }
const shots = process.env.LECTERN_ACCOUNTS_SHOTS;
const root = await realpath(await mkdtemp(path.join(process.platform === 'darwin' ? '/tmp' : tmpdir(), 'lectern-accounts-')));
const fake = await startFakeCodex({ plans: DEMO_PLANS, tls: true, workspaces: { 'acct-acme': 'Acme', 'acct-bob': null } });
await mkdir(path.join(root, 'sandbox'));
const sandbox = codexSandbox({ fake, binary: codex, mode: 'chatgpt', root: path.join(root, 'sandbox'), email: 'alice@example.com', account: 'acct-acme', plan: 'team' });
const privateServer = createPrivateTmux(path.join(root, 'tmux'));
const profile = path.join(root, 'profile');
let app, standIn;
const step = name => console.log(`STEP ${name}`);
const signIn = (email, account, plan) => writeFile(path.join(sandbox.codexHome, 'auth.json'), JSON.stringify(chatgptAuth({ email, account, plan }), null, 2), { mode: 0o600 });
const day = 86_400;
/** What Lectern knew of a machine not connected now and of Antigravity accounts (no credential: names and usage only). */
const seeded = {
  version: 1, keychainGranted: [],
  accounts: [
    { key: JSON.stringify(['agy', 'carol@example.com', '']), cli: 'agy', email: 'carol@example.com', firstSeen: Date.now() - 3 * day * 1000, lastSeen: Date.now() - day * 1000,
      usage: { groups: { gemini: { fiveHour: { usedPercentage: 18, resetsAt: Math.floor(Date.now() / 1000) + 6000 }, sevenDay: { usedPercentage: 35, resetsAt: Math.floor(Date.now() / 1000) + 3 * day } },
        '3p': { fiveHour: { usedPercentage: 64, resetsAt: Math.floor(Date.now() / 1000) + 6000 }, sevenDay: { usedPercentage: 72, resetsAt: Math.floor(Date.now() / 1000) + 3 * day } } },
      at: Date.now() - 25 * 60_000, machine: JSON.stringify(['ssh', 'gpu-box', null]), title: '调整学习率调度' } },
    { key: JSON.stringify(['agy', 'dave@example.com', '']), cli: 'agy', email: 'dave@example.com', firstSeen: Date.now() - 3 * day * 1000, lastSeen: Date.now() - day * 1000 },
  ],
  machines: [{ key: JSON.stringify(['ssh', 'gpu-box', null]), endpoint: { kind: 'ssh', host: 'gpu-box' }, system: 'Linux', clis: {
    agy: { route: 'account', current: JSON.stringify(['agy', 'carol@example.com', '']), saved: [JSON.stringify(['agy', 'dave@example.com', ''])],
      expired: [JSON.stringify(['agy', 'dave@example.com', ''])], checkedAt: Date.now() - day * 1000 },
    codex: { route: 'apikey', saved: [], checkedAt: Date.now() - day * 1000 } } }],
};
try {
  await mkdir(profile, { recursive: true });
  await writeFile(path.join(profile, 'workspaces.json'), JSON.stringify([{ id: 'cx', name: 'cx 项目', kind: 'local', cwd: sandbox.work, agent: 'codex' }]));
  await writeFile(path.join(profile, 'accounts.json'), JSON.stringify(seeded));
  const host = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(?:OPENAI_|CODEX_|AZURE_OPENAI_|TMUX$|TMUX_PANE$|SSL_CERT_|AGY_)/.test(key)));
  const env = { ...host, ...privateServer.env, ...sandbox.env, LECTERN_LOCALE: 'zh-CN', LECTERN_USER_DATA: profile, LECTERN_DIAGNOSTIC_CONTENT: '0',
    LECTERN_LOG_DIR: path.join(root, 'diagnostics') };
  delete env.LECTERN_DEV_URL; delete env.ELECTRON_RUN_AS_NODE;
  const exe = process.argv[2];
  app = await _electron.launch({ args: [...(exe ? [] : ['.']), ...(process.platform === 'darwin' ? ['--use-mock-keychain'] : [])], ...(exe && { executablePath: path.resolve(exe) }), env });
  const page = await app.firstWindow();
  page.setDefaultTimeout(30000);
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(String(error?.stack ?? error).slice(0, 800)));
  page.on('console', message => { if (message.type() === 'error') pageErrors.push(message.text().slice(0, 800)); });
  await resizeWindow(app, page, 1360, 860).catch(() => {});
  const shot = async (name, target = page) => { if (shots) { await mkdir(shots, { recursive: true }); await target.screenshot({ path: path.join(shots, `${name}.png`), animations: 'disabled' }); } };
  const ready = (timeout = 30000) => page.waitForFunction(() => { const el = document.querySelector('form.composer textarea'); return el && !el.matches(':disabled, [aria-disabled="true"]'); }, null, { timeout });
  const send = async text => { await ready(60000); await page.locator('form.composer textarea').fill(text); await page.locator('form.composer .send-button').click(); };
  const waitReply = (needle, timeout = 40000) => page.waitForFunction(text => [...document.querySelectorAll('article.message-assistant:not([data-leaving])')]
    .some(el => el.innerText.includes(text)), needle, { timeout });
  const dialog = page.locator('dialog.acct-dialog[open]');
  const phase = name => page.locator(`dialog.acct-dialog[open][data-phase="${name}"]`).waitFor({ timeout: 60000 });
  const draft = async () => { await page.getByRole('button', { name: '在 cx 项目 新建对话' }).click(); await page.locator('.draft-account').waitFor(); };
  /** Past the steps before the switch itself: close Lectern's conversations, force past other processes (the dev
   * machine may run Codex of its own), until `target`. */
  const through = async target => {
    for (const end = Date.now() + 120_000; Date.now() < end;) {
      const now = await dialog.getAttribute('data-phase').catch(() => undefined);
      if (now === target) return;
      if (now === 'lectern') await dialog.getByRole('button', { name: /^关闭 \d+ 个对话并继续$/ }).click();
      else if (now === 'found') await dialog.locator('.modal-footer .danger-button').click();
      await page.waitForTimeout(250);
    }
    throw new Error(`the dialog never reached ${target}`);
  };
  const authOf = async () => JSON.parse(await readFile(path.join(sandbox.codexHome, 'auth.json'), 'utf8')).tokens.account_id;
  const dump = async error => {
    console.error('FAILED', error?.message ?? error);
    console.error('PAGE ERRORS', JSON.stringify(pageErrors.slice(-6), null, 1));
    if (shots) await page.screenshot({ path: path.join(shots, 'failure.png') }).catch(() => {});
    console.error('UI', JSON.stringify(await page.evaluate(() => ({ dialog: document.querySelector('dialog.acct-dialog[open]')?.textContent?.slice(0, 800),
      phase: document.querySelector('dialog.acct-dialog[open]')?.getAttribute('data-phase') })).catch(() => ({}))));
  };
  try {
    step('Settings → Accounts: the machine\'s Codex account (who, workspace, plan), a machine not connected, accounts known from before');
    await showAgentView(page, 'Codex');
    const settings = page.getByRole('region', { name: '设置' });
    await page.getByRole('button', { name: '界面与连接设置' }).click();
    await settings.waitFor();
    await settings.locator('nav').getByRole('button', { name: '账号', exact: true }).click();
    const alice = settings.locator('.acct-card[data-account="alice@example.com"]');
    await alice.locator('.acct-chip[data-machine="local"][data-state="current"]').waitFor({ timeout: 60000 });
    assert.match(await alice.innerText(), /Acme 工作区 · Team/);
    assert.match(await settings.locator('.acct-card[data-account="dave@example.com"]').innerText(), /需重新登录 · 未连接/);
    assert.match(await settings.locator('.acct-group[data-cli="codex"] .acct-notes').innerText(), /gpu-box 上的 Codex：用 API key 登录，没有账号可切/);
    await shot('30-settings-accounts', settings);
    await settings.getByRole('radio', { name: '按机器' }).click();
    await settings.locator('.acct-machine[data-machine="local"] .acct-machine-row[data-cli="codex"]', { hasText: 'alice@example.com · Acme' }).waitFor();
    await shot('36-settings-machines', settings);
    await settings.getByRole('radio', { name: '按账号' }).click();
    await settings.getByRole('button', { name: '关闭设置' }).click();
    await settings.waitFor({ state: 'detached' });

    step('a new chat names the account and its usage; a conversation reports live usage on the status line');
    await draft();
    await page.locator('.draft-account[data-account="alice@example.com"]').waitFor();
    await shot('40-draft-account');
    await send('hello cx:demo');
    await waitReply('Hello from the fake model.');
    const chip = page.locator('.telemetry-account[data-account="alice@example.com"]');
    await chip.waitFor();
    await page.waitForFunction(() => !document.querySelector('.telemetry-account')?.hasAttribute('data-cached'), null, { timeout: 30000 });
    const card = JSON.parse(await chip.getAttribute('data-tip-card'));
    assert.equal(card.title, 'Codex 账号');
    assert.equal(card.value, 'Team');
    assert.ok(card.notes.some(note => /^实时：/.test(note)), JSON.stringify(card.notes));
    assert.ok(!JSON.stringify(card).includes('bob@'), 'only this account on the card');
    await chip.hover();
    await page.waitForTimeout(900);
    await shot('01-status-chip');

    step('a new account: Lectern\'s conversation closed first, another Codex process found, forced past');
    standIn = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 600000)'], { argv0: path.join(root, 'bin', 'codex'), stdio: 'ignore' });
    await draft();
    await page.locator('.draft-account').getByRole('button', { name: '切换…' }).click();
    await phase('pick');
    await dialog.locator('.acct-pick-new:not([disabled])').waitFor();
    await shot('10-switch-pick', dialog);
    await dialog.getByRole('button', { name: /登录新账号/ }).click();
    await phase('lectern');
    assert.match(await dialog.innerText(), /本机上还有 1 个 Lectern 打开的 Codex 对话在运行/);
    await shot('11-switch-lectern', dialog);
    await dialog.getByRole('button', { name: '关闭 1 个对话并继续' }).click();
    await phase('found');
    assert.ok(await dialog.locator(`li.acct-proc[data-pid="${standIn.pid}"][data-kind="terminal"]`).count(), 'the stand-in Codex is listed');
    assert.equal(await dialog.locator('input[type="checkbox"]').count(), 0, 'no checkbox: the red button is enough');
    await shot('14-switch-found', dialog);
    await dialog.getByRole('button', { name: '强制继续' }).click();
    await phase('login');
    assert.equal(await page.evaluate(() => document.querySelector('dialog.acct-dialog code')?.textContent), 'codex login');
    await shot('20-login', dialog);
    await dialog.getByRole('button', { name: '检查', exact: true }).click();
    await dialog.locator('.acct-login-message', { hasText: '还没有登录' }).waitFor();
    await shot('21-login-signed-out', dialog);

    step('the user signs in from a terminal; Check keeps the new account; the closed conversation resumes with it');
    await signIn('bob@example.com', 'acct-bob', 'plus');
    await dialog.getByRole('button', { name: '检查', exact: true }).click();
    await phase('login-done');
    assert.match(await dialog.innerText(), /已保存新账号 bob@example\.com/);
    await shot('22-login-done', dialog);
    await dialog.getByRole('button', { name: '续接这 1 个对话' }).click();
    await dialog.locator('.acct-resume[data-resume="done"]').waitFor({ timeout: 60000 });
    assert.match(await dialog.locator('.acct-resume').innerText(), /已续接 1 个对话/);
    await dialog.getByRole('button', { name: '完成' }).click();
    await dialog.waitFor({ state: 'detached' });
    assert.equal(await authOf(), 'acct-bob');

    step('switching back: the saved account is suggested, the resumed conversation closes first, the switch is checked');
    await draft();
    await page.locator('.draft-account[data-account="bob@example.com"]').waitFor();
    await page.locator('.draft-account').getByRole('button', { name: '切换…' }).click();
    await phase('pick');
    await dialog.locator('.acct-pick-row[data-account="alice@example.com"][data-chosen]').waitFor();
    await dialog.locator('.acct-pick-new:not([disabled])').waitFor();
    await shot('12-switch-pick-saved', dialog);
    await dialog.getByRole('button', { name: '切换到 alice · Acme' }).click();
    await phase('lectern');
    await dialog.getByRole('button', { name: '关闭 1 个对话并继续' }).click();
    await phase('found');
    await dialog.getByRole('button', { name: '强制切换' }).click();
    await phase('done');
    assert.match(await dialog.innerText(), /已核对：Codex 报告的账号是 alice@example\.com · Acme · Team，与目标一致/);
    assert.match(await dialog.innerText(), /bob · .*用量已记下|bob 的用量已记下/);
    await shot('17-switch-done', dialog);
    await dialog.getByRole('button', { name: '续接这 1 个对话' }).click();
    await dialog.locator('.acct-resume[data-resume="done"]').waitFor({ timeout: 60000 });
    await dialog.getByRole('button', { name: '完成' }).click();
    assert.equal(await authOf(), 'acct-acme');

    step('a new sign-in given up after signing in another account: keep it, discard it, or use it');
    await draft();
    await page.locator('.draft-account').getByRole('button', { name: '切换…' }).click();
    await phase('pick');
    await dialog.getByRole('button', { name: /登录新账号/ }).click();
    await through('login');
    await signIn('carol@example.com', 'acct-carol', 'pro');
    await dialog.getByRole('button', { name: '取消，换回 alice · Acme' }).click();
    await phase('login-cancel');
    assert.match(await dialog.innerText(), /已经登录了 carol@example\.com/);
    await shot('23-login-cancel', dialog);
    await dialog.getByRole('button', { name: '丢弃它，再换回' }).click();
    await dialog.waitFor({ state: 'detached' });
    assert.equal(await authOf(), 'acct-acme', 'alice is back');

    step('a refused sign-in: the switch is undone, the account marked to sign in again');
    fake.revokedAccounts.add('acct-bob');
    standIn.kill('SIGKILL'); standIn = undefined;
    await draft();
    await page.locator('.draft-account').getByRole('button', { name: '切换…' }).click();
    await phase('pick');
    await dialog.getByRole('button', { name: '切换到 bob' }).click();
    await through('failed');
    assert.match(await dialog.innerText(), /已换回原来的账号/);
    assert.match(await dialog.innerText(), /bob 的登录已失效/);
    await shot('18-switch-failed', dialog);
    await dialog.getByRole('button', { name: '关闭', exact: true }).last().click();
    assert.equal(await authOf(), 'acct-acme');
    fake.revokedAccounts.delete('acct-bob');

    step('Settings again: both Codex accounts, which machine uses which, the refused one to sign in again');
    await page.getByRole('button', { name: '界面与连接设置' }).click();
    await settings.locator('nav').getByRole('button', { name: '账号', exact: true }).click();
    await settings.locator('.acct-card[data-account="bob@example.com"] .acct-chip[data-machine="local"][data-state="expired"]').waitFor({ timeout: 60000 });
    await settings.locator('.acct-card[data-account="alice@example.com"] .acct-chip[data-machine="local"][data-state="current"]').waitFor();
    await shot('31-settings-accounts-after', settings);
    await settings.getByRole('radio', { name: '按机器' }).click();
    await shot('37-settings-machines-after', settings);
    const stored = await readFile(path.join(profile, 'accounts.json'), 'utf8').catch(() => '');
    assert.ok(!/refresh_token|access_token|id_token|fake-refresh/.test(stored), 'no credential in userData');
  } catch (error) { await dump(error); await page.screenshot({ path: path.join(root, 'failure.png') }).catch(() => {}); throw error; }
  console.log(JSON.stringify({ ok: true, steps: ['settings', 'draft and status line', 'new account', 'switch back', 'refused'] }));
} finally {
  standIn?.kill('SIGKILL');
  await app?.close().catch(() => {});
  await stopCodexServer(privateServer);
  await sandbox.remove();
  await fake.close();
  if (!process.env.LECTERN_KEEP_E2E) await rm(root, { recursive: true, force: true });
}
