// npm run build && node scripts/codex-composer-e2e.mjs [packaged-executable]
// The input box of a Codex CLI conversation: a new chat's model and effort (no settings file: Codex takes none), "@"
// lists the folder's files and the mention reaches Codex as text (the "/" and "$" lists: codex-commands-e2e), images from disk and from the clipboard reach the model as images and show once in
// the bubble, an image Codex can't take is said so and nothing is sent, the terminal's own screen is shown, taken over,
// typed into and handed back. The installed codex runs in a sandbox (scripts/codex-matrix/) against the loopback
// fake service, in a private tmux; no real model request; nothing reads the real ~/.codex. Each step checks that the
// conversation names no other CLI (fixtures/agent-wording.mjs).
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron, resizeWindow } from './fixtures/electron.mjs';
import { createPrivateTmux } from './fixtures/private-tmux.mjs';
import { cliMentions } from './fixtures/agent-wording.mjs';
import { showAgentView } from './fixtures/agent-view.mjs';
import { startFakeCodex } from './codex-matrix/fake-codex.mjs';
import { codexSandbox, findCodex, stopCodexServer } from './codex-matrix/sandbox.mjs';

const codex = findCodex();
if (!codex || process.platform === 'win32') { console.log('SKIP codex-composer-e2e: codex is not installed'); process.exit(0); }
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const root = await realpath(await mkdtemp(path.join(process.platform === 'darwin' ? '/tmp' : tmpdir(), 'lectern-codex-composer-')));
const fake = await startFakeCodex({ plans: {} });
await mkdir(path.join(root, 'sandbox'));
const sandbox = codexSandbox({ fake, binary: codex, root: path.join(root, 'sandbox') });
const privateServer = createPrivateTmux(path.join(root, 'tmux'));
const profile = path.join(root, 'profile');
let app;
const step = name => console.log(`STEP ${name}`);
try {
  await mkdir(profile, { recursive: true });
  await mkdir(path.join(sandbox.home, '.local', 'bin'), { recursive: true });
  await symlink(codex, path.join(sandbox.home, '.local', 'bin', 'codex'));
  await writeFile(path.join(sandbox.work, 'notes.txt'), 'notes for the model\n');
  await mkdir(path.join(root, 'shots here'));
  const shot = path.join(root, 'shots here', 'screen shot.png');
  await writeFile(shot, await readFile(new URL('../docs/images/chat-en.png', import.meta.url)));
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
  const mains = () => fake.requests.filter(request => request.kind === 'main');
  /** The main request whose newest prompt's last text is `text` (Codex puts the images' tags before it): its texts and images. */
  const answered = async (text, timeout = 30000) => {
    const end = Date.now() + timeout;
    for (;;) {
      for (const request of mains().reverse()) {
        // The prompt, then maybe what Codex adds after it (a $skill's instructions).
        const users = request.body.input.filter(entry => entry.role === 'user');
        for (const entry of [...users].reverse()) {
          const content = entry.content ?? [], texts = content.filter(part => part.type === 'input_text').map(part => part.text);
          if (texts.at(-1)?.replace(/^(?:\[Image #\d+\] )+/u, '') === text)
            return { request, texts, images: content.filter(part => part.type === 'input_image').length, all: users.flatMap(item => item.content ?? []).map(part => part.text ?? '') };
        }
      }
      if (Date.now() > end) throw new Error(`no request for ${JSON.stringify(text)}: ${JSON.stringify(mains().slice(-3).map(request => request.body.input.filter(entry => entry.role === 'user').at(-1)?.content?.map(part => part.text ?? part.type)))}`);
      await page.waitForTimeout(200);
    }
  };
  const options = () => page.locator('.composer-completion [role="option"]').evaluateAll(rows => rows.map(row => row.querySelector('span')?.textContent ?? ''));
  const typeFresh = async text => { await ready(); await input().fill(''); await input().click(); await page.keyboard.type(text); };
  const errorShown = needle => page.waitForFunction(text => [...document.querySelectorAll('.error-banner, .notice-banner, [role="alert"], .toast')]
    .some(el => el.textContent?.includes(text)), needle, { timeout: 30000 });
  const tmux = (...args) => { try { return privateServer.tmux(...args); } catch { return ''; } };
  const codexPane = () => tmux('list-panes', '-a', '-F', '#{pane_id} #{session_name}').split('\n').find(line => / lectern-codex-/.test(line))?.split(' ')[0];
  const screen = () => { const id = codexPane(); return id ? tmux('capture-pane', '-p', '-t', id) : ''; };
  const ownWords = async where => assert.deepEqual(await cliMentions(page, ['Claude', 'Antigravity']), [], `no other CLI named in the Codex conversation (${where})`);
  const trigger = kind => page.locator(`.session-settings button[data-setting-kind="${kind}"]`);
  const option = label => page.locator('.setting-options button[role="option"]').filter({ has: page.locator('strong', { hasText: new RegExp(`^${label}$`) }) });
  try {
    step('a new chat\'s model and effort; its settings file in Codex\'s words');
    await showAgentView(page, 'Codex');
    await page.getByRole('button', { name: '在 cx 项目 新建对话' }).click();
    await page.locator('.draft-settings[data-draft-settings="ready"]').waitFor();
    assert.equal(await page.locator('.draft-settings button[data-setting-kind="file"]').getAttribute('aria-label'), '自定义 Codex CLI 配置文件路径（TOML 格式）');
    await ownWords('the draft');
    await trigger('model').click();
    const models = (await page.locator('.setting-options button[role="option"]').allInnerTexts()).map(text => text.split('\n')[0]);
    for (const name of ['Fake Model', 'Fake Mini', 'Fake Code']) assert.ok(models.includes(name), `${name} in ${models.join(' | ')}`);
    await ownWords('the model menu');
    await option('Fake Mini').click();
    await trigger('effort').click();
    assert.deepEqual((await page.locator('.setting-options button[role="option"]').allInnerTexts()).map(text => text.split('\n')[0]), ['默认', 'low', 'medium']);
    await option('medium').click();
    await send('hello draft');
    const drafted = await answered('hello draft', 40000);
    assert.deepEqual([drafted.request.model, drafted.request.effort], ['gpt-fake-mini', 'medium']);
    await waitReply('REPLY to: hello draft', 40000);
    await page.waitForFunction(() => document.querySelector('.session-settings button[data-setting-kind="model"]')?.textContent?.includes('Fake Mini'), null, { timeout: 30000 });
    await ownWords('the first reply');

    step('"@" lists the folder\'s files; the mention reaches Codex as text, as its own @ list puts it');
    await typeFresh('@not');
    await page.waitForFunction(() => document.querySelector('.composer-completion [role="listbox"]')?.getAttribute('aria-label') === '工作目录文件');
    await page.waitForFunction(() => document.querySelector('.composer-completion [role="option"] span')?.textContent === 'notes.txt');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => [...document.querySelectorAll('.composer-chip-face')].some(el => el.dataset.chipLabel === 'notes.txt'));
    await page.keyboard.type('what does it say');
    await page.locator('form.composer .send-button').click();
    assert.equal((await answered('@notes.txt what does it say')).images, 0);
    await waitReply('REPLY to: @notes.txt what does it say');

    step('images from disk and from the clipboard reach the model as images; the bubble shows each once');
    await typeFresh('compare');
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: '添加文件', exact: true }).click()]);
    await chooser.setFiles(shot);
    await input().evaluate((element, bytes) => {
      const data = new DataTransfer();
      data.items.add(new File([new Uint8Array(bytes)], 'image.png', { type: 'image/png' }));
      element.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    }, [...PNG]);
    await page.waitForFunction(() => document.querySelectorAll('.composer-attachments [data-attachment-card]').length === 2 && !document.querySelector('.composer-attachments [data-state="uploading"]'));
    const pasted = await page.locator('.composer-attachments [data-attachment-card]').nth(1).getAttribute('data-tip-detail');
    await page.locator('form.composer .send-button').click();
    const pictured = await answered(`compare @"${shot}" @${pasted}`, 40000);
    assert.equal(pictured.images, 2);
    await waitReply('REPLY to:', 30000);
    const bubble = page.locator('article.message-user:not([data-leaving])', { hasText: 'compare' }).last();
    await bubble.locator('.attachment-chip').nth(1).waitFor();
    assert.doesNotMatch(await bubble.innerText(), /\[Image #/);
    await page.waitForFunction(() => [...document.querySelectorAll('article.message-user:not([data-leaving])')].filter(el => el.innerText.includes('compare')).length === 1, null, { timeout: 15000 });
    await ownWords('the images');

    step('an image Codex can\'t take is said so; nothing is sent and its box stays clean');
    const before = mains().length;
    await send('see @/nonexistent/missing.png');
    await errorShown('missing.png');
    await ownWords('the refused image');
    assert.equal(mains().length, before);
    await send('after the missing image');
    assert.equal((await answered('after the missing image')).images, 0);
    await waitReply('REPLY to: after the missing image');

    step('the terminal\'s own screen; take it over, type and send there, hand it back, then send from the box');
    await ready();
    await page.getByTitle('查看终端原屏').click();
    const panel = page.locator('.terminal-panel');
    // Read-only, the panel shows Codex's screen as it is: the box and the status line Lectern starts it with.
    await page.waitForFunction(() => /› Ask Codex to do anything[\s\S]*Fake Mini · medium/.test(document.querySelector('.terminal-panel')?.textContent ?? ''), null, { timeout: 15000 })
      .catch(async error => { console.error('TERMINAL', JSON.stringify((await panel.innerText().catch(() => '')).slice(-600))); throw error; });
    await ownWords('the terminal panel');
    await panel.locator('[data-terminal-action="take"]').click();
    await page.waitForFunction(() => document.querySelector('.terminal-panel')?.getAttribute('data-terminal-control') === 'true');
    const terminal = page.getByRole('textbox', { name: '原生终端输入' });
    await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === '原生终端输入');
    assert.equal(await input().isDisabled(), true, 'the box pauses while the terminal is taken over');
    // As a person types: Codex reads keys a few ms apart as a paste and an Enter right after them as a new line.
    await page.keyboard.type('typed in terminal', { delay: 30 });
    await page.waitForFunction(() => /typed in terminal/.test(document.querySelector('.terminal-panel .xterm-rows')?.textContent ?? ''), null, { timeout: 15000 })
      .catch(error => { console.error('SCREEN\n' + screen()); throw error; });
    await page.waitForTimeout(400);
    await terminal.press('Enter');
    await answered('typed in terminal');
    await waitReply('REPLY to: typed in terminal');
    await panel.locator('[data-terminal-action="release"]').click();
    await page.waitForFunction(() => document.querySelector('.terminal-panel')?.getAttribute('data-terminal-control') === 'false');
    await page.getByRole('button', { name: '关闭终端原屏', exact: true }).click();
    await panel.waitFor({ state: 'detached' });
    await send('after the terminal');
    await waitReply('REPLY to: after the terminal');
    assert.equal(await page.locator('article.message-user:not([data-leaving])', { hasText: 'typed in terminal' }).count(), 1);
    await ownWords('handed back');
  } catch (error) {
    console.error('FAILED', error?.message ?? error);
    console.error('PANE\n' + screen().split('\n').filter(line => line.trim()).slice(-20).join('\n'));
    console.error('UI', JSON.stringify(await page.evaluate(() => ({
      banners: [...document.querySelectorAll('.error-banner, .resume-bar, .notice-banner, [role="alert"]')].map(el => el.textContent?.slice(0, 200)),
      options: [...document.querySelectorAll('.composer-completion [role="option"]')].map(el => el.textContent?.slice(0, 80)),
      boxes: [...document.querySelectorAll('form.composer textarea')].map(el => el.value) })).catch(() => ({}))));
    await page.screenshot({ path: path.join(root, 'failure.png') }).catch(() => {});
    throw error;
  }
  console.log(JSON.stringify({ ok: true, steps: ['draft model and effort', '@ mention', 'images', 'refused image', 'terminal'] }));
} finally {
  await app?.close().catch(() => {});
  await stopCodexServer(privateServer);
  await sandbox.remove();
  await fake.close();
  if (!process.env.LECTERN_KEEP_E2E) await rm(root, { recursive: true, force: true });
}
