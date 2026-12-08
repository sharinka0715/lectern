// npm run build && node scripts/agy-ui-e2e.mjs [packaged-executable]
// The desktop app with Antigravity CLI folders: the installed agy (AGY_BIN, PATH or ~/.local/bin)
// in an isolated HOME, a loopback fake model gateway (scripts/agy-matrix/fake-gateway.mjs) and a
// private tmux. No real model request; nothing reads the real ~/.gemini.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron, resizeWindow } from './fixtures/electron.mjs';
import { createPrivateTmux } from './fixtures/private-tmux.mjs';
import { startGateway } from './agy-matrix/fake-gateway.mjs';
import { agySandbox, findAgy } from './agy-matrix/sandbox.mjs';

const agy = findAgy();
if (!agy) { console.log('SKIP agy-ui-e2e: agy is not installed'); process.exit(0); }
const plans = {
  SLOW: [{ chunks: [{ text: 'slow one\n' }, { text: 'slow two', delay: 3000 }] }],
  ASK: [{ calls: [{ name: 'ask_question', args: { questions: [{ question: 'Which color do you prefer?', options: ['(Recommended) Blue', 'Green', 'Red'] }] } }] }, { text: 'Got the answer.' }],
  LAGGY: [{ chunks: [{ text: 'laggy one\n' }, { text: 'laggy two', delay: 4000 }] }],
  HOLD: [{ chunks: [{ text: 'Starting a slow reply…\n' }, { text: 'never shown', delay: 60000 }] }],
  TOOL_RUN: [{ chunks: [{ text: 'Running it.' }], calls: [{ name: 'run_command', args: { CommandLine: 'echo from-tool > tool.txt', toolSummary: 'Write tool.txt', WaitMsBeforeAsync: 10000 } }] }, { text: 'Command done.' }],
};
const root = await realpath(await mkdtemp(path.join(tmpdir(), 'lectern-agy-ui-')));
const gateway = await startGateway({ plans });
const sandbox = agySandbox({ gatewayPort: gateway.port, root });
const privateServer = createPrivateTmux(path.join(root, 'tmux'));
const profile = path.join(root, 'profile'), trusted = sandbox.folder('agy-project').path, untrusted = sandbox.folder('agy-untrusted').path;
sandbox.trust([trusted]);
let app;
const step = name => console.log(`STEP ${name}`);
try {
  await mkdir(profile, { recursive: true });
  await mkdir(path.join(sandbox.home, '.local', 'bin'), { recursive: true });
  await symlink(agy, path.join(sandbox.home, '.local', 'bin', 'agy'));
  await writeFile(path.join(profile, 'workspaces.json'), JSON.stringify([
    { id: 'agy', name: 'agy 项目', kind: 'local', cwd: trusted, agent: 'agy' },
    { id: 'agy-new', name: 'agy 新目录', kind: 'local', cwd: untrusted, agent: 'agy' }]));
  const env = { ...privateServer.env, ...sandbox.env, LECTERN_LOCALE: 'zh-CN', LECTERN_USER_DATA: profile, LECTERN_DIAGNOSTIC_CONTENT: '0', LECTERN_LOG_DIR: path.join(root, 'diagnostics') };
  delete env.LECTERN_DEV_URL; delete env.ELECTRON_RUN_AS_NODE;
  const exe = process.argv[2];
  app = await _electron.launch({ args: [...(exe ? [] : ['.']), ...(process.platform === 'darwin' ? ['--use-mock-keychain'] : [])], ...(exe && { executablePath: path.resolve(exe) }), env });
  const page = await app.firstWindow();
  page.setDefaultTimeout(30000);
  await resizeWindow(app, page, 1400, 900).catch(() => {});
  const input = page.locator('form.composer textarea');
  const ready = (timeout = 30000) => page.waitForFunction(() => { const el = document.querySelector('form.composer textarea'); return el && !el.matches(':disabled, [aria-disabled="true"]'); }, null, { timeout });
  const assistant = page.locator('article.message-assistant:not([data-leaving])');
  const lastReply = () => assistant.last().innerText().catch(() => '');
  const waitReply = async (needle, timeout = 30000) => page.waitForFunction(text => [...document.querySelectorAll('article.message-assistant:not([data-leaving])')].some(el => el.innerText.includes(text)), needle, { timeout });
  const send = async text => { await ready(); await input.fill(text); await page.locator('form.composer .send-button').click(); };
  const tmux = (...args) => { try { return privateServer.tmux(...args); } catch { return ''; } };
  const pane = () => tmux('list-panes', '-a', '-F', '#{pane_id} #{session_name}').split('\n').find(line => / lectern-agy-/.test(line))?.split(' ')[0];
  const dump = async error => {
    console.error('FAILED', error?.message ?? error);
    const id = pane();
    console.error('PANE\n' + (id ? tmux('capture-pane', '-p', '-t', id) : '(none)').split('\n').filter(l => l.trim()).slice(-20).join('\n'));
    console.error('UI', JSON.stringify(await page.evaluate(() => ({ status: document.querySelector('.session-row.active')?.getAttribute('data-status'),
      banners: [...document.querySelectorAll('.error-banner, .resume-bar, .notice-banner')].map(el => el.textContent?.slice(0, 160)),
      terminal: document.querySelector('.terminal-panel')?.textContent?.slice(-400) })).catch(() => ({}))));
  };
  try {
    step('new chat and a first reply');
    await page.getByRole('button', { name: '在 agy 项目 新建对话' }).click();
    await send('hello agy');
    await waitReply('REPLY to: hello agy');
    const row = page.locator('.session-row.active');
    await page.waitForFunction(() => document.querySelector('.session-row.active')?.textContent?.includes('Fake title'), null, { timeout: 30000 });
    assert.match(await row.innerText(), /Fake title/);

    step('streaming preview before the reply is saved');
    await send('SLOW stream');
    await waitReply('slow one', 15000);
    assert.doesNotMatch(await lastReply(), /slow two/, 'the first line shows while the rest still streams');
    await waitReply('slow two');

    step('permission card');
    await send('TOOL_RUN now');
    const card = page.locator('section.permission-card:not([data-leaving])');
    await card.waitFor({ timeout: 30000 });
    assert.match(await card.innerText(), /echo from-tool > tool\.txt/);
    const labels = await card.locator('[data-permission-option] strong').allInnerTexts();
    assert.equal(labels[0], 'Yes, run command');
    await card.locator('[data-permission-option="1"]').click();
    await waitReply('Command done.');
    await page.locator('details.tool-block[data-tool-name="Bash"]').first().waitFor();

    step('stop');
    await send('HOLD please');
    await waitReply('Starting a slow reply', 15000);
    await page.locator('form.composer .interrupt-button').click();
    await page.waitForFunction(() => document.querySelector('.session-row.active')?.getAttribute('data-status') === 'idle', null, { timeout: 30000 });

    step('queue during a reply');
    await send('LAGGY go');
    await waitReply('laggy one', 15000);
    await input.fill('after the slow one');
    await page.locator('form.composer .composer-turn-action').first().click();
    await page.locator('section.turn-queue:not([data-leaving])').waitFor({ timeout: 10000 });
    await waitReply('REPLY to: after the slow one', 30000);
    step('switch the model from the picker');
    await ready();
    await page.waitForFunction(() => document.querySelector('.session-settings')?.getAttribute('data-setting-initialization') === 'ready', null, { timeout: 30000 });
    await page.locator('button[data-setting-kind="model"]').click();
    const other = page.locator('.setting-options button[role="option"]', { hasText: 'Other Model' });
    await other.waitFor({ timeout: 30000 });
    await other.click();
    await page.waitForFunction(() => document.querySelector('button[data-setting-kind="model"]')?.textContent?.includes('Other Model'), null, { timeout: 30000 });
    step('the terminal view shows agy\'s own screen');
    await page.getByTitle('查看终端原屏').click();
    await page.locator('.terminal-panel pre').waitFor();
    await page.waitForFunction(() => /REPLY to: after the slow one/.test(document.querySelector('.terminal-panel pre')?.textContent ?? ''), null, { timeout: 15000 });
    await page.getByTitle('查看终端原屏').click();
    await page.locator('.terminal-panel').waitFor({ state: 'detached' });
    step('a /btw side question');
    await send('/btw what is two plus two');
    const panel = page.locator('section.btw-panel[data-btw-status="done"]');
    await panel.waitFor({ timeout: 40000 });
    assert.match(await panel.innerText(), /REPLY to: what is two plus two/);
    await ready();
    step('a question card');
    await send('ASK which');
    const question = page.locator('section.permission-card:not([data-leaving])');
    await question.waitFor({ timeout: 30000 });
    assert.match(await question.innerText(), /Which color do you prefer\?/);
    await question.locator('[data-permission-option="2"]').click();
    await waitReply('Got the answer.');

    step('close the conversation, then resume it');
    await ready();
    await page.locator('button.toolbar-button', { hasText: '关闭对话' }).first().click();
    await page.locator('dialog.confirm-action[open]').getByRole('button', { name: '关闭对话', exact: true }).click();
    const resume = page.getByRole('button', { name: '续接会话', exact: true });
    await resume.waitFor({ timeout: 30000 });
    await resume.click();
    await ready(60000);
    await send('after resume');
    await waitReply('REPLY to: after resume');
    step('rewind to an earlier prompt, then send it edited');
    await ready();
    const first = page.locator('article.message-user:not([data-leaving])', { hasText: 'hello agy' }).first();
    await first.hover();
    await first.locator('button.message-rewind').click();
    await page.waitForFunction(() => document.querySelector('form.composer textarea')?.value === 'hello agy', null, { timeout: 30000 });
    await page.waitForFunction(() => ![...document.querySelectorAll('article.message-user:not([data-leaving])')].some(el => el.innerText.includes('SLOW stream')), null, { timeout: 30000 });
    await input.fill('hello again');
    await page.locator('form.composer .send-button').click();
    await waitReply('REPLY to: hello again');
    assert.equal(await page.locator('article.message-user:not([data-leaving])', { hasText: 'SLOW stream' }).count(), 0, 'the turns after the rewind are gone');
  } catch (error) { await dump(error); await page.screenshot({ path: path.join(root, 'failure.png') }).catch(() => {}); throw error; }
  try {
    step('folder trust as a card, then the first message');
    await page.getByRole('button', { name: '在 agy 新目录 新建对话' }).click();
    await send('hello trust');
    const trust = page.locator('section.permission-card:not([data-leaving])');
    await trust.waitFor({ timeout: 30000 });
    assert.match(await trust.innerText(), /Do you trust the contents of this project\?/);
    await trust.locator('[data-permission-option="1"]').click();
    await waitReply('REPLY to: hello trust', 40000);
  } catch (error) { await dump(error); await page.screenshot({ path: path.join(root, 'failure-trust.png') }).catch(() => {}); throw error; }
  console.log(JSON.stringify({ ok: true, steps: ['first reply', 'streaming preview', 'permission', 'stop', 'queue', 'model', 'terminal', 'btw', 'question', 'close and resume', 'rewind', 'trust'] }));
} finally {
  await app?.close().catch(() => {});
  privateServer.kill();
  await gateway.close();
  if (!process.env.LECTERN_KEEP_E2E) await rm(root, { recursive: true, force: true });
}
