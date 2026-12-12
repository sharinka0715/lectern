// npm run build && node scripts/codex-dialogs-e2e.mjs [packaged-executable]
// Codex CLI's dialogs in the desktop app: the installed codex (CODEX_BIN, PATH or npm's global install) in a sandbox
// (its own HOME and CODEX_HOME, a loopback fake service, its fake MCP server, a private tmux; scripts/codex-matrix/).
// No real model request; nothing reads the real ~/.codex. A command's approval declined with guidance (sent as the
// next message), Plan mode switched from the mode badge, three questions on the question card (notes, a skipped one,
// the review), the answered question card, the plan's implement offer, an MCP tool's approval, a question in Default
// mode (blocking questions only, no async tool offered), Settings → Session allowing non-blocking questions and an async
// question's read-only card in a new chat; no other CLI named anywhere in the conversation.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron, resizeWindow } from './fixtures/electron.mjs';
import { createPrivateTmux } from './fixtures/private-tmux.mjs';
import { cliMentions } from './fixtures/agent-wording.mjs';
import { showAgentView } from './fixtures/agent-view.mjs';
import { startFakeCodex } from './codex-matrix/fake-codex.mjs';
import { codexSandbox, findCodex, stopCodexServer } from './codex-matrix/sandbox.mjs';
import { ASYNC_MODELS, DIALOG_PLANS, MCP_SERVER_TOML } from './codex-matrix/dialog-plans.mjs';

const codex = findCodex();
if (!codex || process.platform === 'win32') { console.log('SKIP codex-dialogs-e2e: codex is not installed'); process.exit(0); }
const root = await realpath(await mkdtemp(path.join(process.platform === 'darwin' ? '/tmp' : tmpdir(), 'lectern-codex-dlg-')));
const fake = await startFakeCodex({ plans: DIALOG_PLANS, models: ASYNC_MODELS });
await mkdir(path.join(root, 'sandbox'));
const sandbox = codexSandbox({ fake, binary: codex, root: path.join(root, 'sandbox'), extra: MCP_SERVER_TOML });
const privateServer = createPrivateTmux(path.join(root, 'tmux'));
const profile = path.join(root, 'profile');
let app;
const step = name => console.log(`STEP ${name}`);
try {
  await mkdir(profile, { recursive: true });
  // Lectern's PATH starts with ~/.local/bin (backend/transport.ts shellEnvironment): the sandbox's codex is found there.
  await mkdir(path.join(sandbox.home, '.local', 'bin'), { recursive: true });
  await symlink(codex, path.join(sandbox.home, '.local', 'bin', 'codex'));
  await writeFile(path.join(profile, 'workspaces.json'), '[]');
  const host = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(?:OPENAI_|CODEX_|AZURE_OPENAI_|TMUX$|TMUX_PANE$|SSL_CERT_)/.test(key)));
  const env = { ...host, ...privateServer.env, ...sandbox.env, LECTERN_LOCALE: 'zh-CN', LECTERN_USER_DATA: profile, LECTERN_DIAGNOSTIC_CONTENT: '0',
    LECTERN_LOG_DIR: path.join(root, 'diagnostics') };
  delete env.LECTERN_DEV_URL; delete env.ELECTRON_RUN_AS_NODE;
  const exe = process.argv[2];
  app = await _electron.launch({ args: [...(exe ? [] : ['.']), ...(process.platform === 'darwin' ? ['--use-mock-keychain'] : [])], ...(exe && { executablePath: path.resolve(exe) }), env });
  const page = await app.firstWindow();
  page.setDefaultTimeout(30000);
  await page.waitForFunction(() => document.body);
  await resizeWindow(app, page, 1400, 900).catch(() => {});
  await showAgentView(page, 'Codex');
  const input = page.locator('form.composer textarea');
  const ready = (timeout = 30000) => page.waitForFunction(() => { const el = document.querySelector('form.composer textarea'); return el && !el.matches(':disabled, [aria-disabled="true"]'); }, null, { timeout });
  const waitReply = (needle, timeout = 30000) => page.waitForFunction(text => [...document.querySelectorAll('article.message-assistant:not([data-leaving])')].some(el => el.innerText.includes(text)), needle, { timeout });
  const send = async text => { await ready(); await input.fill(text); await page.locator('form.composer .send-button').click(); };
  const rowStatus = status => page.waitForFunction(wanted => document.querySelector('.session-row.active')?.getAttribute('data-status') === wanted, status, { timeout: 30000 });
  const tmux = (...args) => { try { return privateServer.tmux(...args); } catch { return ''; } };
  const pane = () => tmux('list-panes', '-a', '-F', '#{pane_id} #{session_name}').split('\n').find(line => / lectern-codex-/.test(line))?.split(' ')[0];
  const ownWords = async where => assert.deepEqual(await cliMentions(page, ['Claude', 'Antigravity']), [], `no other CLI named in the Codex conversation (${where})`);
  const permission = () => page.locator('section.permission-card:not([data-leaving])');
  const question = () => page.locator('section.question-card:not(.permission-card):not([data-leaving])');
  /** The question card on page `tab` (1-based; its nav marks it), or the review. */
  const questionPage = tab => page.waitForFunction(wanted => {
    const card = document.querySelector('section.question-card:not(.permission-card):not([data-leaving])');
    if (!card || card.getAttribute('aria-busy') === 'true') return false;
    const current = [...card.querySelectorAll('.question-nav li')].findIndex(li => li.getAttribute('aria-current') === 'step');
    return wanted === 'review' ? current === card.querySelectorAll('.question-nav li').length - 1 : current === wanted - 1;
  }, tab, { timeout: 30000 });
  // LECTERN_E2E_SHOTS=<dir>: a screenshot of each card, to look at.
  const shot = async name => { if (process.env.LECTERN_E2E_SHOTS) await page.screenshot({ path: path.join(process.env.LECTERN_E2E_SHOTS, `${name}.png`) }); };
  const mode = () => page.locator('.composer-context .session-execution-mode').getAttribute('data-execution-mode');
  const dump = async error => {
    console.error('FAILED', error?.message ?? error);
    const id = pane();
    console.error('PANE\n' + (id ? tmux('capture-pane', '-p', '-t', id) : '(none)').split('\n').filter(l => l.trim()).slice(-24).join('\n'));
    console.error('UI', JSON.stringify(await page.evaluate(() => ({ status: document.querySelector('.session-row.active')?.getAttribute('data-status'),
      cards: [...document.querySelectorAll('section.question-card')].map(el => el.textContent?.slice(0, 300)),
      errors: [...document.querySelectorAll('.question-error, .error-banner, [role="alert"]')].map(el => el.textContent?.slice(0, 200)) })).catch(() => ({}))));
    console.error('FAKE', JSON.stringify(fake.requests.slice(-6).map(({ kind, plan, step }) => ({ kind, plan, step }))));
  };
  try {
    step('a Codex CLI folder and a new chat');
    await page.getByRole('button', { name: '在 本地 添加项目文件夹' }).click();
    const dialog = page.locator('dialog[open]');
    await dialog.getByLabel('工作目录').fill(sandbox.work);
    await dialog.getByRole('button', { name: '添加目录', exact: true }).click();
    await dialog.waitFor({ state: 'detached' });
    await page.locator('.new-chat-button').click();
    await send('hello codex');
    await waitReply('REPLY to: hello codex', 40000);
    await rowStatus('idle');

    step('a command\'s approval: the card; "No, and tell Codex…" with guidance, sent as the next message');
    await send('touch it cx:escalate');
    await permission().waitFor();
    await rowStatus('waiting');
    assert.match(await permission().innerText(), /Would you like to run the following command\?/u);
    await ownWords('the approval card');
    await shot('approval');
    const tell = permission().locator('button.question-option', { hasText: 'No, and tell Codex what to do differently' });
    await tell.click();
    await permission().locator('form.question-write-in input').fill('Do it in the workspace instead');
    await shot('approval-guidance');
    await permission().locator('form.question-write-in button[type="submit"]').click();
    await permission().waitFor({ state: 'detached', timeout: 30000 });
    await page.locator('article.message-user:not([data-leaving])', { hasText: 'Do it in the workspace instead' }).waitFor({ timeout: 30000 });
    await rowStatus('idle');

    step('Plan mode from the mode badge (Shift+Tab in Codex, confirmed by its hint row)');
    await ready();
    await page.locator('.composer-context button.session-execution-mode').click();
    await page.waitForFunction(() => document.querySelector('.composer-context .session-execution-mode')?.getAttribute('data-execution-mode') === 'plan', null, { timeout: 15000 });

    step('three questions on the question card: notes on Blue, the second skipped, the review, submitted');
    await send('ask me three cx:ask3');
    await questionPage(1);
    await rowStatus('waiting');
    await ownWords('the question card');
    await shot('question-1');
    assert.match(await question().innerText(), /Which color do you prefer\?/u);
    await question().getByRole('button', { name: '备注「Blue」' }).click();
    await question().locator('.question-editor textarea').waitFor({ timeout: 15000 });
    await question().locator('.question-editor textarea').fill('my note');
    await question().getByRole('button', { name: '写入原屏', exact: true }).click();
    await page.waitForFunction(() => { const card = document.querySelector('section.question-card:not(.permission-card)');
      return card?.getAttribute('aria-busy') !== 'true' && card?.querySelector('.question-editor textarea')?.value === 'my note'
        && [...card.querySelectorAll('button')].some(button => button.textContent === '选用此项与备注' && !button.disabled); }, null, { timeout: 15000 });
    await shot('question-notes');
    await question().getByRole('button', { name: '选用此项与备注', exact: true }).click();
    await questionPage(2);
    await question().getByRole('button', { name: '下一页', exact: true }).click();
    await questionPage(3);
    await question().getByRole('button', { name: '核对回答', exact: true }).click();
    await questionPage('review');
    assert.match(await question().innerText(), /Blue · my note/u);
    await shot('question-review');
    await question().getByRole('button', { name: '提交已答部分', exact: true }).click();
    await question().waitFor({ state: 'detached', timeout: 30000 });
    await waitReply('You answered:', 30000);
    const answered = page.locator('section.answered-question[data-question-state="completed"]').last();
    await answered.waitFor({ timeout: 30000 });
    const answeredText = await answered.innerText();
    assert.match(answeredText, /Blue/u);
    assert.match(answeredText, /my note/u);
    await rowStatus('idle');
    await ownWords('the answered questions');
    await shot('answered');

    step('the plan\'s implement offer: a card; "No, stay in Plan mode"; the badge back to the default mode');
    await send('plan it cx:plan');
    await permission().waitFor();
    assert.match(await permission().innerText(), /Implement this plan\?/u);
    await shot('implement');
    await permission().locator('button.question-option', { hasText: 'No, stay in Plan mode' }).click();
    await permission().waitFor({ state: 'detached', timeout: 30000 });
    assert.equal(await mode(), 'plan');
    await ready();
    await page.waitForFunction(() => !!document.querySelector('.composer-context button.session-execution-mode'), null, { timeout: 15000 });
    await page.locator('.composer-context button.session-execution-mode').click();
    await page.waitForFunction(() => document.querySelector('.composer-context .session-execution-mode')?.getAttribute('data-execution-mode') !== 'plan', null, { timeout: 15000 });

    step('an MCP tool\'s approval: Allow');
    await send('echo it cx:echo');
    await permission().waitFor({ timeout: 40000 });
    assert.match(await permission().innerText(), /Allow the fake MCP server to run tool "echo"\?/u);
    await permission().locator('button[data-permission-option="1"]').click();
    await permission().waitFor({ state: 'detached', timeout: 30000 });
    await waitReply('echo: hi', 30000);

    step('a question in Default mode (Lectern\'s sessions ask with blocking questions only): the card; Blue');
    assert.notEqual(await mode(), 'plan');
    await send('ask me cx:ask1');
    await question().waitFor({ timeout: 30000 });
    await rowStatus('waiting');
    assert.match(await question().innerText(), /Which color do you prefer\?/u);
    await ownWords('the Default-mode question');
    await shot('default-question');
    await question().locator('button.question-option', { hasText: 'Blue' }).first().click();
    await question().waitFor({ state: 'detached', timeout: 30000 });
    await waitReply('"answers":["Blue"]', 30000);
    await page.locator('section.answered-question[data-question-state="completed"]', { hasText: 'Blue' }).last().waitFor({ timeout: 30000 });
    assert.ok(!fake.requests.some(request => request.kind === 'main' && request.tools.includes('request_user_input_async')), 'no async tool offered');
    await rowStatus('idle');

    step('Settings → Session: allow non-blocking questions (help says it applies to later chats), a new chat');
    const settings = page.getByRole('dialog', { name: '设置' });
    await page.getByRole('button', { name: '界面与连接设置' }).click();
    await settings.waitFor();
    await settings.locator('nav').getByRole('button', { name: '会话', exact: true }).click();
    const allow = settings.getByRole('checkbox', { name: 'Codex：允许非阻塞提问' });
    assert.equal(await allow.isChecked(), false, 'off by default');
    assert.match(await settings.locator('#codex-async-questions-help').innerText(), /只对之后新建或续接的对话生效/u);
    await allow.check();
    await shot('settings');
    await page.keyboard.press('Escape');
    await settings.waitFor({ state: 'detached' });
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('lectern.desktop.preferences.v1') ?? '{}').codexAsyncQuestions), true);
    await page.locator('.new-chat-button').click();

    step('an async question: a read-only card, Codex goes on');
    await send('ask async cx:asyncq');
    await waitReply('Asked: {"accepted":true}', 40000);
    const asked = page.locator('section.answered-question[data-question-state="async"]').last();
    await asked.waitFor({ timeout: 15000 });
    assert.match(await asked.innerText(), /Pick a color\?/u);
    await rowStatus('idle');
    await ownWords('the async question');
    await shot('async');
  } catch (error) { await dump(error); await page.screenshot({ path: path.join(root, 'failure.png') }).catch(() => {}); throw error; }
  console.log(JSON.stringify({ ok: true, steps: ['approval with guidance', 'plan mode', 'questions and review', 'answered card', 'implement offer', 'mcp approval', 'default-mode question', 'async setting', 'async question'] }));
} finally {
  await app?.close().catch(() => {});
  await stopCodexServer(privateServer);
  await sandbox.remove();
  await fake.close();
  if (!process.env.LECTERN_KEEP_E2E) await rm(root, { recursive: true, force: true });
}
