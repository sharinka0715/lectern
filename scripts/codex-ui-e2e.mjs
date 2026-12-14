// npm run build && node scripts/codex-ui-e2e.mjs [packaged-executable]
// The desktop app with a Codex CLI folder: the installed codex (CODEX_BIN, PATH or npm's global install) in a sandbox
// (its own HOME and CODEX_HOME, a loopback fake service, a private tmux; scripts/codex-matrix/). No real model request;
// nothing reads the real ~/.codex. The folder is added on the Codex tab; a new chat, its reply and the sidebar's state,
// a stop, a message queued during a reply, closing, restarting the app and resuming; a new chat in a folder Codex does not
// trust yet: declined on the trust card (Codex ends, the message back in the box), then trusted (the message goes once);
// a new chat with full access from the draft.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron, resizeWindow } from './fixtures/electron.mjs';
import { createPrivateTmux } from './fixtures/private-tmux.mjs';
import { cliMentions } from './fixtures/agent-wording.mjs';
import { showAgentView } from './fixtures/agent-view.mjs';
import { startFakeCodex } from './codex-matrix/fake-codex.mjs';
import { codexSandbox, findCodex, stopCodexServer } from './codex-matrix/sandbox.mjs';

const codex = findCodex();
if (!codex || process.platform === 'win32') { console.log('SKIP codex-ui-e2e: codex is not installed'); process.exit(0); }
const plans = {
  slow: [{ chunks: Array.from({ length: 8 }, (_, i) => ({ text: `slow line ${i + 1}\n`, delay: 700 })) }],
  hold: [{ chunks: [{ text: 'Starting a slow reply.\n' }, { text: 'never shown', delay: 60000 }] }],
  long: [{ chunks: Array.from({ length: 8 }, (_, i) => ({ text: `step ${i + 1}\n`, delay: 700 })) }],
};
const root = await realpath(await mkdtemp(path.join(process.platform === 'darwin' ? '/tmp' : tmpdir(), 'lectern-codex-ui-')));
const fake = await startFakeCodex({ plans });
await mkdir(path.join(root, 'sandbox'));
const sandbox = codexSandbox({ fake, binary: codex, root: path.join(root, 'sandbox') });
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
  // The host's own Codex settings and credentials stay out (as the sandbox's apply() does for a test process).
  const host = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(?:OPENAI_|CODEX_|AZURE_OPENAI_|TMUX$|TMUX_PANE$|SSL_CERT_)/.test(key)));
  const env = { ...host, ...privateServer.env, ...sandbox.env, LECTERN_LOCALE: 'zh-CN', LECTERN_USER_DATA: profile, LECTERN_DIAGNOSTIC_CONTENT: '0',
    LECTERN_LOG_DIR: path.join(root, 'diagnostics') };
  delete env.LECTERN_DEV_URL; delete env.ELECTRON_RUN_AS_NODE;
  const exe = process.argv[2];
  let page, input;
  const launch = async () => {
    app = await _electron.launch({ args: [...(exe ? [] : ['.']), ...(process.platform === 'darwin' ? ['--use-mock-keychain'] : [])], ...(exe && { executablePath: path.resolve(exe) }), env });
    page = await app.firstWindow();
    page.setDefaultTimeout(30000);
    await page.waitForFunction(() => document.body);
    await resizeWindow(app, page, 1400, 900).catch(() => {});
    await showAgentView(page, 'Codex');
    input = page.locator('form.composer textarea');
  };
  await launch();
  const ready = (timeout = 30000) => page.waitForFunction(() => { const el = document.querySelector('form.composer textarea'); return el && !el.matches(':disabled, [aria-disabled="true"]'); }, null, { timeout });
  const waitReply = (needle, timeout = 30000) => page.waitForFunction(text => [...document.querySelectorAll('article.message-assistant:not([data-leaving])')].some(el => el.innerText.includes(text)), needle, { timeout });
  const send = async text => { await ready(); await input.fill(text); await page.locator('form.composer .send-button').click(); };
  const rowStatus = status => page.waitForFunction(wanted => document.querySelector('.session-row.active')?.getAttribute('data-status') === wanted, status, { timeout: 30000 });
  const tmux = (...args) => { try { return privateServer.tmux(...args); } catch { return ''; } };
  const pane = () => tmux('list-panes', '-a', '-F', '#{pane_id} #{session_name}').split('\n').find(line => / lectern-codex-/.test(line))?.split(' ')[0];
  /** A Codex CLI conversation never reads another CLI's name (fixtures/agent-wording.mjs). */
  const ownWords = async where => assert.deepEqual(await cliMentions(page, ['Claude', 'Antigravity']), [], `no other CLI named in the Codex conversation (${where})`);
  const dump = async error => {
    console.error('FAILED', error?.message ?? error);
    const id = pane();
    console.error('PANE\n' + (id ? tmux('capture-pane', '-p', '-t', id) : '(none)').split('\n').filter(l => l.trim()).slice(-20).join('\n'));
    console.error('UI', JSON.stringify(await page.evaluate(() => ({ status: document.querySelector('.session-row.active')?.getAttribute('data-status'),
      banners: [...document.querySelectorAll('.error-banner, .resume-bar, .notice-banner, [role="alert"]')].map(el => el.textContent?.slice(0, 160)),
      dialogs: [...document.querySelectorAll('dialog[open]')].map(el => el.textContent?.slice(0, 200)) })).catch(() => ({}))));
    console.error('FAKE', JSON.stringify(fake.requests.slice(-6).map(({ kind, plan, step }) => ({ kind, plan, step }))));
  };
  try {
    step('a folder added on the Codex tab is a Codex CLI folder; no CLI to choose');
    await page.getByRole('button', { name: '在 本地 添加项目文件夹' }).click();
    const dialog = page.locator('dialog[open]');
    assert.equal(await dialog.locator('[data-folder-agent]').innerText(), 'Codex 的文件夹');
    await dialog.getByLabel('工作目录').fill(sandbox.work);
    await dialog.getByRole('button', { name: '添加目录', exact: true }).click();
    await dialog.waitFor({ state: 'detached' });
    const saved = await page.evaluate(() => window.desktop.listWorkspaces());
    assert.equal(saved.find(folder => folder.cwd === sandbox.work)?.agent, 'codex', JSON.stringify(saved));

    step('new chat and a first reply, the sidebar row titled by Codex');
    await page.locator('.new-chat-button').click();
    await send('hello codex');
    await waitReply('REPLY to: hello codex', 40000);
    await page.waitForFunction(() => document.querySelector('.session-row.active')?.textContent?.includes('Fake title'), null, { timeout: 30000 });
    await rowStatus('idle');
    await ownWords('the first reply');

    step('the sidebar shows the reply running, then done');
    await send('slow lines cx:slow');
    await rowStatus('working');
    await waitReply('slow line 8', 30000);
    await rowStatus('idle');

    step('stop');
    await send('hold please cx:hold');
    await waitReply('Starting a slow reply', 20000);
    await page.locator('form.composer .interrupt-button').click();
    await rowStatus('idle');
    // The reply is marked interrupted (the rollout's turn_aborted). Codex writes a message to its rollout only once it is
    // whole: what had streamed stays as the terminal's preview, as Lectern says.
    await page.locator('article.message-assistant:not([data-leaving]) .message-interrupted').last().waitFor({ timeout: 15000 });

    step('a message sent during a reply waits in Codex\'s queue, then goes in on its own');
    await send('long one cx:long');
    await waitReply('step 1', 20000);
    await input.fill('after the long one');
    await page.locator('form.composer .composer-turn-action').first().click();
    await page.locator('section.turn-queue:not([data-leaving])').waitFor({ timeout: 15000 });
    await page.locator('article.message-user:not([data-leaving])', { hasText: 'after the long one' }).waitFor({ timeout: 40000 });
    await rowStatus('idle');
    await ownWords('the queue');

    step('close the conversation, restart the app, then resume it');
    await ready();
    await page.locator('button.editor-action[aria-label="关闭当前对话"]').first().click();
    await page.locator('dialog.confirm-action[open]').getByRole('button', { name: '关闭对话', exact: true }).click();
    const resume = () => page.getByRole('button', { name: '续接会话', exact: true });
    await resume().waitFor({ timeout: 30000 });
    await page.waitForFunction(() => !document.querySelector('.session-row.active .session-title')?.textContent?.includes('新对话'), null, { timeout: 15000 });
    assert.equal(pane(), undefined, 'Codex quit and its pane went');
    await ownWords('closed, the resume bar shown');
    await app.close();
    await launch();
    await page.locator('article.message-user:not([data-leaving])', { hasText: 'hello codex' }).first().waitFor({ timeout: 30000 });
    await page.waitForFunction(() => document.querySelector('.session-row.active .session-title')?.textContent === 'Fake title', null, { timeout: 30000 });
    await resume().click();
    // A first resume may ask for the conversation's settings file: none.
    const firstResume = page.getByRole('dialog', { name: '续接前设置配置文件', exact: true });
    if (await firstResume.waitFor({ timeout: 5000 }).then(() => true, () => false)) await firstResume.getByRole('button', { name: '续接', exact: true }).click();
    await ready(60000);
    await send('after resume');
    await page.locator('article.message-user:not([data-leaving])', { hasText: 'after resume' }).waitFor({ timeout: 30000 });
    await page.waitForFunction(() => { const all = [...document.querySelectorAll('article.message-user:not([data-leaving]), article.message-assistant:not([data-leaving])')];
      const at = all.findIndex(el => el.classList.contains('message-user') && el.innerText.includes('after resume')); return at >= 0 && all.slice(at + 1).some(el => el.classList.contains('message-assistant')); }, null, { timeout: 30000 });
    await ownWords('resumed');

    step('a new chat in a folder Codex does not trust yet: declined on its card, Codex ends and the message is back in the box');
    await page.getByRole('button', { name: '在 本地 添加项目文件夹' }).click();
    const added = page.locator('dialog[open]');
    await added.getByLabel('工作目录').fill(sandbox.untrusted);
    await added.getByRole('button', { name: '添加目录', exact: true }).click();
    await added.waitFor({ state: 'detached' });
    await page.locator('.new-chat-button').click();
    const firstText = 'first in an untrusted folder', mainRequests = () => fake.requests.filter(r => r.kind === 'main' && JSON.stringify(r.body?.input ?? '').includes(firstText)).length;
    const trustCard = () => page.locator('section.permission-card:not([data-leaving])');
    await send(firstText);
    await trustCard().waitFor({ timeout: 40000 });
    assert.match(await trustCard().innerText(), /Trust this folder\?/u);
    await ownWords('the trust card');
    // "Back to Agent Command Center" (Codex's other choice): Lectern ends that Codex, as Claude Code's "No, exit".
    const panesIn = dir => tmux('list-panes', '-a', '-F', '#{pane_id} #{pane_current_path}').split('\n').filter(line => line.endsWith(` ${dir}`));
    await trustCard().locator('[data-permission-option="2"]').click();
    await page.waitForFunction(text => document.querySelector('form.composer textarea')?.value === text, firstText, { timeout: 30000 });
    await page.waitForFunction(() => !document.querySelector('section.permission-card:not([data-leaving])'), null, { timeout: 15000 });
    assert.deepEqual(panesIn(sandbox.untrusted), [], 'Codex ended');
    assert.equal(await page.getByText('新对话没有启动成功', { exact: false }).count(), 0, 'the user ended it: no error');
    assert.equal(mainRequests(), 0);

    step('sent again, trusted on its card: the first message goes in once, by itself');
    await page.locator('form.composer .send-button').click();
    await trustCard().waitFor({ timeout: 40000 });
    await trustCard().locator('[data-permission-option="1"]').click();
    await waitReply(`REPLY to: ${firstText}`, 40000);
    await rowStatus('idle');
    await page.waitForTimeout(1500);
    assert.equal(await page.locator('article.message-user:not([data-leaving])', { hasText: firstText }).count(), 1, 'one bubble');
    assert.equal(mainRequests(), 1, 'sent once');
    assert.equal(await input.inputValue(), '', 'nothing left in the box');

    step('a new chat with full access from the draft: Codex with --dangerously-bypass-approvals-and-sandbox, no confirmation, Full Access; the next starts normally');
    const launchMode = () => page.locator('[data-setting-kind="launch"]').getAttribute('data-launch-mode');
    const draftReady = () => page.waitForFunction(() => document.querySelector('[data-draft-settings]')?.dataset.draftSettings === 'ready', null, { timeout: 60000 });
    await page.locator('.new-chat-button').click();
    await draftReady();
    assert.equal(await launchMode(), 'normal');
    await page.locator('[data-setting-kind="launch"]').click();
    const option = page.locator('[data-setting-menu="launch"] [data-option-value="bypass"]');
    assert.match(await option.innerText(), /Codex CLI/);
    await option.click();
    await ownWords('the draft\'s launch menu');
    await send('hello full access');
    await waitReply('REPLY to: hello full access', 40000);
    const started = await page.locator('.session-row.active').getAttribute('data-session-id');
    const [, pid] = tmux('list-panes', '-a', '-F', '#{pane_id} #{pane_pid} #{session_name}').split('\n')
      .find(line => line.split(' ')[2]?.startsWith(`lectern-codex-${started.slice(0, 8)}-`))?.split(' ') ?? [];
    assert.ok(pid, 'the new chat has a pane');
    // The pane execs Codex (its launcher, then the binary, both with Lectern's arguments).
    assert.match(execFileSync('ps', ['-ww', '-o', 'args=', '-p', pid], { encoding: 'utf8' }), /--dangerously-bypass-approvals-and-sandbox/);
    await page.waitForFunction(() => document.querySelector('.session-execution-mode')?.getAttribute('data-execution-mode') === 'bypassPermissions', null, { timeout: 30000 });
    assert.equal(await page.locator('.notice-banner.bypass-notice').count(), 0, 'nothing to tell: it runs with full access');
    await page.locator('.new-chat-button').click();
    await draftReady();
    assert.equal(await launchMode(), 'normal', 'the next new chat starts normally');
  } catch (error) { await dump(error); await page.screenshot({ path: path.join(root, 'failure.png') }).catch(() => {}); throw error; }
  console.log(JSON.stringify({ ok: true, steps: ['add folder', 'first reply', 'sidebar status', 'stop', 'queue', 'close, restart and resume', 'trust declined', 'trusted', 'new chat with full access'] }));
} finally {
  await app?.close().catch(() => {});
  await stopCodexServer(privateServer);
  await sandbox.remove();
  await fake.close();
  if (!process.env.LECTERN_KEEP_E2E) await rm(root, { recursive: true, force: true });
}
