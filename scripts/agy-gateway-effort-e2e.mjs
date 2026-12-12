// npm run build && node scripts/agy-gateway-effort-e2e.mjs [packaged-executable]
// Reasoning effort of an Antigravity CLI folder whose agy runs through an enterprise model gateway (the loopback
// fake gateway, scripts/agy-matrix/fake-gateway.mjs, listing models agy knows): agy takes the effort at launch only,
// so a new chat offers low/medium/high, the running conversation shows the level Lectern started it with (not agy's
// "(Medium)"), another level restarts the same conversation after a confirmation, and a resume keeps it. Each level
// is checked in the thinkingLevel agy sends. No real model request; nothing reads the real ~/.gemini.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron, resizeWindow } from './fixtures/electron.mjs';
import { createPrivateTmux } from './fixtures/private-tmux.mjs';
import { claudeMentions } from './fixtures/agent-wording.mjs';
import { startGateway } from './agy-matrix/fake-gateway.mjs';
import { agySandbox, findAgy } from './agy-matrix/sandbox.mjs';
import { showAgentView } from './fixtures/agent-view.mjs';

const agy = findAgy();
if (!agy) { console.log('SKIP agy-gateway-effort-e2e: agy is not installed'); process.exit(0); }
const root = await realpath(await mkdtemp(path.join(process.platform === 'darwin' ? '/tmp' : tmpdir(), 'lectern-agy-effort-')));
const gateway = await startGateway({ modelIds: ['gemini-4-carbon', 'gemini-4-neon'], plans: { HOLD: [{ chunks: [{ text: 'Starting a slow reply…\n' }, { text: 'held', delay: 8000 }] }] } });
const sandbox = agySandbox({ gatewayPort: gateway.port, root });
const privateServer = createPrivateTmux(path.join(root, 'tmux'));
const profile = path.join(root, 'profile'), folder = sandbox.folder('agy-gateway').path;
sandbox.trust([folder]);
let app;
const step = name => console.log(`STEP ${name}`);
/** The thinking level agy sent with the newest request for this prompt (not the title generator's). */
const level = text => gateway.requests.filter(item => !item.title && item.request === text).at(-1)?.thinking?.thinkingLevel;
try {
  await mkdir(profile, { recursive: true });
  await mkdir(path.join(sandbox.home, '.local', 'bin'), { recursive: true });
  await symlink(agy, path.join(sandbox.home, '.local', 'bin', 'agy'));
  await writeFile(path.join(profile, 'workspaces.json'), JSON.stringify([{ id: 'agy', name: 'agy 网关', kind: 'local', cwd: folder, agent: 'agy' }]));
  const env = { ...privateServer.env, ...sandbox.env, LECTERN_LOCALE: 'zh-CN', LECTERN_USER_DATA: profile, LECTERN_DIAGNOSTIC_CONTENT: '0', LECTERN_LOG_DIR: path.join(root, 'diagnostics') };
  delete env.LECTERN_DEV_URL; delete env.ELECTRON_RUN_AS_NODE;
  const exe = process.argv[2];
  app = await _electron.launch({ args: [...(exe ? [] : ['.']), ...(process.platform === 'darwin' ? ['--use-mock-keychain'] : [])], ...(exe && { executablePath: path.resolve(exe) }), env });
  const page = await app.firstWindow();
  page.setDefaultTimeout(30000);
  await resizeWindow(app, page, 1400, 900).catch(() => {});
  await showAgentView(page, 'Antigravity');
  const input = page.locator('form.composer textarea');
  const ready = () => page.waitForFunction(() => { const el = document.querySelector('form.composer textarea'); return el && !el.matches(':disabled, [aria-disabled="true"]'); }, null, { timeout: 30000 });
  const send = async text => { await ready(); await input.fill(text); await page.locator('form.composer .send-button').click(); };
  const waitReply = text => page.waitForFunction(text => [...document.querySelectorAll('article.message-assistant:not([data-leaving])')].some(el => el.innerText.includes(`REPLY to: ${text}`)), text, { timeout: 40000 });
  const trigger = kind => page.locator(`.session-settings button[data-setting-kind="${kind}"]`);
  const shows = (kind, text) => page.waitForFunction(([kind, text]) =>
    document.querySelector(`.session-settings button[data-setting-kind="${kind}"]`)?.textContent?.trim() === text, [kind, text], { timeout: 30000 });
  const options = () => page.locator('.setting-options button[role="option"]');
  const option = label => options().filter({ has: page.locator('strong', { hasText: new RegExp(`^${label}$`) }) });
  /** An Antigravity conversation never reads "Claude" (fixtures/agent-wording.mjs). */
  const noClaude = async where => assert.deepEqual(await claudeMentions(page), [], `no "Claude" in the Antigravity conversation (${where})`);
  const dump = async error => {
    console.error('FAILED', error?.message ?? error);
    console.error('REQUESTS', JSON.stringify(gateway.requests.filter(item => !item.title).map(item => [item.request.slice(0, 30), item.url.split('/').pop(), item.thinking])));
    console.error('UI', JSON.stringify(await page.evaluate(() => ({ settings: [...document.querySelectorAll('.session-settings button')].map(el => el.textContent),
      banners: [...document.querySelectorAll('.error-banner, .resume-bar, .notice-banner, [role="alert"]')].map(el => el.textContent?.slice(0, 200)),
      dialogs: [...document.querySelectorAll('dialog[open]')].map(el => el.textContent?.slice(0, 300)) })).catch(() => ({}))));
    await page.screenshot({ path: path.join(root, 'failure.png') }).catch(() => {});
  };
  try {
    step('a new chat offers low, medium and high, the model\'s own level as the default');
    await page.getByRole('button', { name: '在 agy 网关 新建对话' }).click();
    await page.locator('.draft-settings[data-draft-settings="ready"]').waitFor();
    await shows('model', '默认 · Gemini 4 Carbon');
    await shows('effort', '默认 · medium');
    await noClaude('a new chat');
    await trigger('effort').click();
    assert.deepEqual((await options().allInnerTexts()).map(text => text.split('\n')[0]), ['默认', 'low', 'medium', 'high']);
    await option('high').click();
    await shows('effort', 'high');

    step('it starts at high: agy sends HIGH, Lectern shows high and the model without agy\'s "(Medium)"');
    await send('hello gateway');
    await waitReply('hello gateway');
    assert.equal(level('hello gateway'), 'HIGH');
    await page.waitForFunction(() => document.querySelector('.session-settings')?.getAttribute('data-setting-initialization') === 'ready', null, { timeout: 30000 });
    await shows('model', 'Gemini 4 Carbon');
    await shows('effort', 'high');
    await trigger('effort').click();
    await page.locator('.session-setting-menu .setting-menu-note', { hasText: '不能在对话中途改推理强度' }).waitFor();
    assert.equal(await option('high').getAttribute('aria-selected'), 'true');
    await noClaude('running, its effort menu open');

    step('while a reply runs the levels can\'t be chosen');
    await page.keyboard.press('Escape');
    await send('HOLD on');
    await page.waitForFunction(() => document.querySelector('.composer')?.getAttribute('data-in-turn') === 'true', null, { timeout: 30000 });
    await trigger('effort').click();
    assert.equal(await option('low').isDisabled(), true);
    await noClaude('a reply running');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => [...document.querySelectorAll('article.message-assistant:not([data-leaving])')].some(el => el.innerText.includes('held')), null, { timeout: 40000 });

    step('another level, once idle: a confirmation, then the same conversation restarted at low');
    await ready();
    await trigger('effort').click();
    await option('low').click();
    const confirm = page.locator('dialog.confirm-action[open]');
    await confirm.getByRole('heading', { name: '用 low 强度重启对话？' }).waitFor();
    assert.match(await confirm.innerText(), /续接同一段对话/);
    await noClaude('the restart confirmation');
    await confirm.getByRole('button', { name: '重启', exact: true }).click();
    await shows('effort', 'low');
    await shows('model', 'Gemini 4 Carbon');
    // Everything said before is still there, and the conversation goes on at LOW.
    const prompts = () => page.locator('article.message-user:not([data-leaving])').allInnerTexts();
    assert.ok((await prompts()).some(text => text.includes('hello gateway')), (await prompts()).join(' | '));
    await send('after restart');
    await waitReply('after restart');
    assert.equal(level('after restart'), 'LOW');
    assert.deepEqual(gateway.requests.filter(item => !item.title).map(item => item.url.split('/').pop().split(':')[0]).filter((id, index, all) => all.indexOf(id) === index), ['gemini-4-carbon']);

    step('closed and resumed: still low');
    await page.locator('button.editor-action[aria-label="关闭当前对话"]').first().click();
    await page.locator('dialog.confirm-action[open]').getByRole('button', { name: '关闭对话', exact: true }).click();
    const resume = page.getByRole('button', { name: '续接会话', exact: true });
    await resume.waitFor({ timeout: 30000 });
    await noClaude('closed, the resume bar shown');
    // Nothing asked: the chat kept its draft's settings file (none); the model and effort come from the last launch.
    await page.evaluate(() => {
      window.lecternAsked = 0;
      new MutationObserver(() => { if (document.querySelector('dialog.settings-file-dialog[open]')) window.lecternAsked++; })
        .observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['open'] });
    });
    await resume.click();
    await shows('effort', 'low');
    await send('after resume');
    await waitReply('after resume');
    assert.equal(await page.evaluate(() => window.lecternAsked), 0, 'the resume asked for no settings file');
    assert.equal(level('after resume'), 'LOW');
    await noClaude('resumed');
  } catch (error) {
    await dump(error);
    throw error;
  }
  console.log(JSON.stringify({ ok: true, steps: ['new chat levels', 'started at high', 'busy', 'restart at low', 'resume keeps low'] }));
} finally {
  await app?.close().catch(() => {});
  privateServer.kill();
  await gateway.close();
  if (!process.env.LECTERN_KEEP_E2E) await rm(root, { recursive: true, force: true });
}
