// npm run build && node scripts/codex-settings-e2e.mjs [packaged-executable]
// A Codex CLI conversation's settings file in the desktop app (src/codex/settings-file.ts), with the installed codex in a
// sandbox (its own HOME and CODEX_HOME, a loopback fake service, a private tmux; scripts/codex-matrix/). No real model
// request; nothing reads the real ~/.codex. The draft's file in Codex's words, Codex's own check (an unknown key at its
// line), a good file setting the new chat's model; the launch warning for the status line Lectern keeps; a profile in
// CODEX_HOME while Codex runs and gone after; the sidebar's menu; close and resume with it; a conversation Lectern did
// not start asks for its file on its first resume. Every step checks the conversation names no other CLI.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron, resizeWindow } from './fixtures/electron.mjs';
import { createPrivateTmux } from './fixtures/private-tmux.mjs';
import { cliMentions } from './fixtures/agent-wording.mjs';
import { showAgentView } from './fixtures/agent-view.mjs';
import { startFakeCodex } from './codex-matrix/fake-codex.mjs';
import { DEMO_PLANS } from './codex-matrix/plans.mjs';
import { codexIdle, codexSandbox, findCodex, stopCodexServer } from './codex-matrix/sandbox.mjs';

const codex = findCodex();
if (!codex || process.platform === 'win32') { console.log('SKIP codex-settings-e2e: codex is not installed'); process.exit(0); }
const STATUS = '["model","reasoning","run-state","context-used","thread-id"]';
const root = await realpath(await mkdtemp(path.join(process.platform === 'darwin' ? '/tmp' : tmpdir(), 'lectern-codex-settings-')));
const fake = await startFakeCodex({ plans: DEMO_PLANS });
await mkdir(path.join(root, 'sandbox'));
// The user's own status line in config.toml: Lectern's replaces it, and says so before a launch.
const sandbox = codexSandbox({ fake, binary: codex, root: path.join(root, 'sandbox'), extra: '[tui]\nstatus_line = ["model", "current-dir"]' });
const privateServer = createPrivateTmux(path.join(root, 'tmux'));
const profile = path.join(root, 'profile');
let app;
const step = name => console.log(`STEP ${name}`);
/** Lectern's links in CODEX_HOME while a Codex runs with a conversation's file. */
const links = async () => (await readdir(sandbox.codexHome)).filter(name => /^lectern-[0-9a-f-]{36}\.config\.toml$/.test(name));
try {
  await mkdir(profile, { recursive: true });
  await mkdir(path.join(sandbox.home, '.local', 'bin'), { recursive: true });
  await symlink(codex, path.join(sandbox.home, '.local', 'bin', 'codex'));
  await writeFile(path.join(profile, 'workspaces.json'), JSON.stringify([{ id: 'cx', name: 'cx 项目', kind: 'local', cwd: sandbox.work, agent: 'codex' }]));
  // A conversation Lectern did not start: in the sandbox's own tmux, one message, then /quit.
  const outside = sandbox.start({ args: ['-c', `tui.status_line=${STATUS}`] });
  await sandbox.waitScreen(screen => codexIdle(screen) && /[0-9a-f]{8}-[0-9a-f]{4}-/.test(screen), { target: outside, timeout: 30000, what: 'the outside Codex' });
  const outsideThread = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/.exec(sandbox.screen(outside))[1];
  await sandbox.send('from the terminal cx:demo', { target: outside });
  await sandbox.waitScreen(screen => codexIdle(screen) && /Hello from the fake model/.test(screen), { target: outside, timeout: 30000, what: 'its reply' });
  await sandbox.send('/quit', { target: outside });
  for (let i = 0; i < 50 && sandbox.server.tmux('list-panes', '-a', '-F', '#{pane_dead}').includes('0'); i++) await new Promise(resolve => setTimeout(resolve, 100));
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
  /** An answer after the prompt `text` (the fake answers a prompt without a plan of its own with the last plan's end). */
  const repliedAfter = text => page.waitForFunction(needle => { const all = [...document.querySelectorAll('article.message-user:not([data-leaving]), article.message-assistant:not([data-leaving])')];
    const at = all.findIndex(el => el.classList.contains('message-user') && el.innerText.includes(needle)); return at >= 0 && all.slice(at + 1).some(el => el.classList.contains('message-assistant')); }, text, { timeout: 40000 });
  const ownWords = async where => assert.deepEqual(await cliMentions(page, ['Claude', 'Antigravity']), [], `no other CLI named in the Codex conversation (${where})`);
  const overrides = () => page.locator('.settings-override-dialog[open]');
  const fileMenu = () => page.locator('[data-setting-menu="file"]');
  const tmux = (...args) => { try { return privateServer.tmux(...args); } catch { return ''; } };
  const codexPane = () => tmux('list-panes', '-a', '-F', '#{pane_id} #{session_name}').split('\n').find(line => / lectern-codex-/.test(line))?.split(' ')[0];
  const until = async (test, what, timeout = 20000) => { const end = Date.now() + timeout; for (;;) { const value = await test(); if (value) return value; if (Date.now() > end) throw new Error(`timed out: ${what}`); await page.waitForTimeout(200); } };
  const dump = async error => {
    console.error('FAILED', error?.message ?? error);
    const id = codexPane();
    console.error('PANE\n' + (id ? tmux('capture-pane', '-p', '-t', id) : '(none)').split('\n').filter(l => l.trim()).slice(-20).join('\n'));
    console.error('UI', JSON.stringify(await page.evaluate(() => ({ status: document.querySelector('.session-row.active')?.getAttribute('data-status'),
      banners: [...document.querySelectorAll('.error-banner, .resume-bar, .notice-banner, [role="alert"]')].map(el => el.textContent?.slice(0, 200)),
      dialogs: [...document.querySelectorAll('dialog[open], [data-setting-menu]')].map(el => el.textContent?.slice(0, 300)) })).catch(() => ({}))));
  };
  const custom = path.join(sandbox.home, 'chat settings.toml');
  try {
    step('the draft offers a settings file in Codex\'s words; Codex itself checks it (an unknown key at its line)');
    await showAgentView(page, 'Codex');
    await page.getByRole('button', { name: '在 cx 项目 新建对话' }).click();
    await page.locator('.draft-settings[data-draft-settings="ready"]').waitFor();
    await page.locator('.draft-settings button[data-setting-kind="file"]').click();
    const field = fileMenu().getByRole('textbox', { name: '自定义 Codex CLI 配置文件路径（TOML 格式）' });
    assert.equal(await field.getAttribute('placeholder'), '留空则只用 ~/.codex/config.toml');
    assert.match(await fileMenu().innerText(), /profile[\s\S]*--strict-config/);
    await writeFile(custom, 'model = "gpt-fake-mini"\nbogus_key = 1\n');
    await field.fill('~/chat settings.toml');
    await fileMenu().getByRole('button', { name: '应用', exact: true }).click();
    const issue = fileMenu().locator('ul.form-error li');
    await issue.waitFor({ timeout: 30000 });
    assert.match(await issue.innerText(), /~\/chat settings\.toml\s+2:1\s+unknown configuration field `bogus_key`/);
    await ownWords('the settings file\'s check');

    step('a good file: the new chat\'s model list defaults to its model');
    await writeFile(custom, 'model = "gpt-fake-mini"\nmodel_reasoning_effort = "low"\n[tui]\nstatus_line = ["model"]\n');
    await fileMenu().getByRole('button', { name: '应用', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('.draft-settings button[data-setting-kind="file"]')?.textContent?.includes('chat settings.toml'), null, { timeout: 30000 });
    await page.waitForFunction(() => document.querySelector('.draft-settings button[data-setting-kind="model"]')?.textContent?.includes('Fake Mini'), null, { timeout: 30000 });
    assert.deepEqual(await links(), [], 'the check left nothing in CODEX_HOME');

    step('the first message: Lectern says which status lines its own replaces, then Codex runs with the file as a profile');
    await send('hello with settings cx:demo');
    await overrides().waitFor({ timeout: 30000 });
    const warned = await overrides().innerText();
    assert.match(warned, /config\.toml[\s\S]*tui\.status_line[\s\S]*Lectern 用状态栏读取会话状态。/);
    assert.match(warned, /~\/chat settings\.toml[\s\S]*tui\.status_line/);
    await ownWords('the override warning');
    await overrides().getByRole('button', { name: '接受', exact: true }).click();
    await waitReply('Hello from the fake model.', 40000);
    assert.equal(fake.requests.filter(request => request.kind === 'main').at(-1)?.model, 'gpt-fake-mini');
    await page.waitForFunction(() => document.querySelector('.session-settings button[data-setting-kind="model"]')?.textContent?.includes('Fake Mini'), null, { timeout: 30000 });
    assert.equal((await links()).length, 1, 'its profile in CODEX_HOME while Codex runs');
    const id = await page.evaluate(() => document.querySelector('.session-row.active')?.getAttribute('data-session-id'));
    assert.equal((await page.evaluate(args => window.desktop.getConversationSettings(...args), ['cx', id]))?.settingsFile, '~/chat settings.toml');
    await ownWords('the reply');

    step('the sidebar menu edits it, in Codex\'s words');
    await page.locator('.session-row.active').click({ button: 'right' });
    await page.getByRole('menuitem', { name: '自定义配置文件…' }).click();
    const editor = page.locator('dialog.settings-file-dialog[open]');
    await editor.waitFor();
    assert.equal(await editor.locator('h2').innerText(), '自定义 Codex CLI 配置文件路径（TOML 格式）');
    assert.equal(await editor.getByRole('textbox').inputValue(), '~/chat settings.toml');
    assert.match(await editor.innerText(), /正在运行的对话下次续接时生效。/);
    await ownWords('the settings dialog');
    await editor.getByRole('button', { name: '取消', exact: true }).click();
    await editor.waitFor({ state: 'detached' });

    step('closed, its profile goes; resumed, it comes back with it');
    await ready();
    await page.locator('button.editor-action[aria-label="关闭当前对话"]').first().click();
    await page.locator('dialog.confirm-action[open]').getByRole('button', { name: '关闭对话', exact: true }).click();
    const resume = () => page.getByRole('button', { name: '续接会话', exact: true });
    await resume().waitFor({ timeout: 30000 });
    await until(async () => (await links()).length === 0, 'the profile gone once Codex exited', 15000);
    await resume().click();
    await overrides().waitFor({ timeout: 30000 });
    await overrides().getByRole('button', { name: '接受且不再显示', exact: true }).click();
    await ready(60000);
    await until(async () => (await links()).length === 1, 'its profile again');
    await send('after resume');
    await repliedAfter('after resume');
    assert.equal(fake.requests.filter(request => request.kind === 'main').at(-1)?.model, 'gpt-fake-mini');
    await ownWords('resumed');

    step('a conversation Lectern did not start asks for its file on its first resume, in Codex\'s words');
    await page.locator(`.session-row[data-session-id="${outsideThread}"]`).click();
    await page.locator('article.message-user:not([data-leaving])', { hasText: 'from the terminal' }).first().waitFor({ timeout: 30000 });
    await resume().click();
    const first = page.getByRole('dialog', { name: '续接前设置配置文件', exact: true });
    await first.waitFor({ timeout: 30000 });
    assert.equal(await first.getByRole('textbox').getAttribute('placeholder'), '留空则只用 ~/.codex/config.toml');
    assert.match(await first.innerText(), /自定义 Codex CLI 配置文件路径/);
    await ownWords('the first resume');
    await first.getByRole('textbox').fill(custom);
    await first.getByRole('button', { name: '续接', exact: true }).click();
    await ready(60000);
    assert.equal((await page.evaluate(args => window.desktop.getConversationSettings(...args), ['cx', outsideThread]))?.settingsFile, custom);
    await until(async () => (await links()).length === 2, 'both conversations\' profiles');
    await ownWords('resumed with its file');
  } catch (error) { await dump(error); await page.screenshot({ path: path.join(root, 'failure.png') }).catch(() => {}); throw error; }
  console.log(JSON.stringify({ ok: true, steps: ['draft file and check', 'model from the file', 'override warning and launch', 'sidebar menu', 'close and resume', 'first resume'] }));
} finally {
  await app?.close().catch(() => {});
  await stopCodexServer(privateServer);
  await sandbox.remove();
  await fake.close();
  if (!process.env.LECTERN_KEEP_E2E) await rm(root, { recursive: true, force: true });
}
