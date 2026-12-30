// npm run build && node scripts/agy-composer-e2e.mjs [packaged-executable]
// The input box of an Antigravity CLI conversation: "/" lists Antigravity CLI's own commands and the machine's skills
// (not Claude Code's), a name it doesn't know is refused rather than sent (agy would run a similar command), "@" lists
// the folder's files and the mention reaches agy, images from disk and from the clipboard reach the model as images, an
// image agy can't take is said so, the terminal is taken over and handed back, and after switching to a Claude Code draft
// each box lists its own CLI's commands. The installed agy runs in an isolated HOME against the loopback fake gateway
// (it records the images a request carries) in a private tmux; no real model request, nothing reads the real ~/.gemini.
import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron, resizeWindow } from './fixtures/electron.mjs';
import { createPrivateTmux } from './fixtures/private-tmux.mjs';
import { startGateway } from './agy-matrix/fake-gateway.mjs';
import { agySandbox, findAgy, stopAgyServer } from './agy-matrix/sandbox.mjs';
import { showAgentView } from './fixtures/agent-view.mjs';

const agy = findAgy();
if (!agy) { console.log('SKIP agy-composer-e2e: agy is not installed'); process.exit(0); }
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const root = await realpath(await mkdtemp(path.join(process.platform === 'darwin' ? '/tmp' : tmpdir(), 'lectern-agy-composer-')));
const gateway = await startGateway();
const sandbox = agySandbox({ gatewayPort: gateway.port, root });
const privateServer = createPrivateTmux(path.join(root, 'tmux'));
const profile = path.join(root, 'profile'), project = sandbox.folder('agy-project').path, claudeProject = sandbox.folder('cc-project').path;
sandbox.trust([project]);
const skill = async (dir, name) => {
  await mkdir(path.join(dir, name), { recursive: true });
  await writeFile(path.join(dir, name, 'SKILL.md'), `---\nname: ${name}\ndescription: A test skill\n---\nDo ${name}.\n`);
};
let app;
const step = name => console.log(`STEP ${name}`);
try {
  await mkdir(profile, { recursive: true });
  const bin = path.join(sandbox.home, '.local', 'bin');
  await mkdir(bin, { recursive: true });
  await symlink(agy, path.join(bin, 'agy'));
  // Claude Code's side is only a new chat's draft: a stand-in that answers the host check (it never runs a session).
  await writeFile(path.join(bin, 'claude'), '#!/bin/sh\n[ "$1" = --version ] && echo "2.1.340 (Claude Code)"\nexit 0\n');
  await chmod(path.join(bin, 'claude'), 0o755);
  await skill(path.join(project, '.agents', 'skills'), 'proj-skill');
  await skill(path.join(sandbox.home, '.gemini', 'skills'), 'user-skill');
  await writeFile(path.join(project, 'notes.txt'), 'notes for the model\n');
  await mkdir(path.join(root, 'shots here'));
  const shot = path.join(root, 'shots here', 'screen shot.png');
  await writeFile(shot, PNG);
  await writeFile(path.join(profile, 'workspaces.json'), JSON.stringify([
    { id: 'cc', name: 'cc 项目', kind: 'local', cwd: claudeProject },
    { id: 'agy', name: 'agy 项目', kind: 'local', cwd: project, agent: 'agy' }]));
  const env = { ...privateServer.env, ...sandbox.env, TMPDIR: root, CLAUDE_CONFIG_DIR: path.join(root, 'claude'), LECTERN_LOCALE: 'zh-CN',
    LECTERN_USER_DATA: profile, LECTERN_DIAGNOSTIC_CONTENT: '0', LECTERN_LOG_DIR: path.join(root, 'diagnostics') };
  delete env.LECTERN_DEV_URL; delete env.ELECTRON_RUN_AS_NODE;
  const exe = process.argv[2];
  app = await _electron.launch({ args: [...(exe ? [] : ['.']), ...(process.platform === 'darwin' ? ['--use-mock-keychain'] : [])], ...(exe && { executablePath: path.resolve(exe) }), env });
  const page = await app.firstWindow();
  page.setDefaultTimeout(30000);
  await resizeWindow(app, page, 1400, 900).catch(() => {});
  const pane = view => page.locator(`.desk-pane[data-view="${view}"]`);
  let view = 'primary';
  const input = () => pane(view).locator('form.composer textarea');
  const ready = (timeout = 30000) => page.waitForFunction(v => { const el = document.querySelector(`.desk-pane[data-view="${v}"] form.composer textarea`);
    return el && !el.matches(':disabled, [aria-disabled="true"]'); }, view, { timeout });
  const waitReply = (needle, timeout = 30000) => page.waitForFunction(text => [...document.querySelectorAll('article.message-assistant:not([data-leaving])')]
    .some(el => el.innerText.includes(text)), needle, { timeout });
  const send = async text => { await ready(); await input().fill(text); await pane(view).locator('form.composer .send-button').click(); };
  const typed = text => gateway.requests.filter(request => !request.title && request.request === text);
  const answered = async (text, timeout = 30000) => {
    const end = Date.now() + timeout;
    while (!typed(text).length) { if (Date.now() > end) throw new Error(`no request ${JSON.stringify(text)}: ${JSON.stringify(gateway.requests.slice(-4))}`); await page.waitForTimeout(200); }
    return typed(text).at(-1);
  };
  const options = () => pane(view).locator('.composer-completion [role="option"]').evaluateAll(rows => rows.map(row => row.querySelector('span')?.textContent ?? ''));
  /** Type into the box as a user would (the list follows the caret), from an empty box. */
  const typeFresh = async text => { await ready(); await input().fill(''); await input().click(); await page.keyboard.type(text); };
  const errorShown = needle => page.waitForFunction(text => [...document.querySelectorAll('.error-banner, .notice-banner, [role="alert"], .toast')]
    .some(el => el.textContent?.includes(text)), needle, { timeout: 30000 });
  const tmux = (...args) => { try { return privateServer.tmux(...args); } catch { return ''; } };
  const agyPane = () => tmux('list-panes', '-a', '-F', '#{pane_id} #{session_name}').split('\n').find(line => / lectern-agy-/.test(line))?.split(' ')[0];
  const screen = () => { const id = agyPane(); return id ? tmux('capture-pane', '-p', '-t', id) : ''; };
  try {
    step('a new Antigravity chat and its first reply');
    await showAgentView(page, 'Antigravity');
    await page.getByRole('button', { name: '在 agy 项目 新建对话' }).click();
    await send('hello agy');
    await waitReply('REPLY to: hello agy');
    const agyChat = await page.locator('.session-row.active').getAttribute('data-session-id');

    step('"/" lists Antigravity CLI\'s commands, then the machine\'s skills too; not Claude Code\'s');
    await typeFresh('/');
    await page.waitForFunction(() => document.querySelector('.composer-completion [role="listbox"]')?.getAttribute('aria-label') === '斜杠命令');
    let listed = await options();
    for (const name of ['/plan', '/goal', '/btw', '/compact']) assert.ok(listed.includes(name), `${name} in ${listed}`);
    for (const name of ['/security-review', '/cost', '/init', '/todos', '/thinking', '/codesearch']) assert.ok(!listed.includes(name), `${name} not in ${listed}`);
    assert.match(await pane(view).locator('.composer-completion [role="option"]', { hasText: '/goal' }).innerText(), /Antigravity 会一直工作/);
    // agy takes a moment to list the skills (agy -p /skills, read when the conversation opened).
    await page.waitForFunction(() => [...document.querySelectorAll('.composer-completion [role="option"] span')].some(el => el.textContent === '/user-skill'), null, { timeout: 90000 });
    await page.keyboard.type('pro');
    await page.waitForFunction(() => document.querySelector('.composer-completion [role="option"] span')?.textContent === '/proj-skill');
    assert.match(await pane(view).locator('.composer-completion [role="option"]').first().innerText(), /项目/);
    await page.keyboard.press('Enter');
    await page.waitForFunction(v => document.querySelector(`.desk-pane[data-view="${v}"] form.composer textarea`)?.value === '/proj-skill ', view);
    await page.keyboard.type('hi skill');
    await pane(view).locator('form.composer .send-button').click();
    // Sent as typed: agy expands the skill (it did not become another command).
    await answered('/proj-skill hi skill');
    await waitReply('REPLY to: /proj-skill hi skill');

    step('a name Antigravity CLI doesn\'t know is refused, not sent as a similar command; panel commands stay in the terminal');
    const before = gateway.requests.length;
    await send('/automation hi');
    await errorShown('/automation');
    await send('/thinking');
    await errorShown('/thinking');
    await page.waitForTimeout(1000);
    assert.equal(gateway.requests.length, before, JSON.stringify(gateway.requests.slice(before)));
    assert.doesNotMatch(screen(), /agy-customizations hi/);

    step('"@" lists the folder\'s files; the mention reaches Antigravity CLI as text, as its own @ list puts it');
    await typeFresh('@not');
    await page.waitForFunction(() => document.querySelector('.composer-completion [role="listbox"]')?.getAttribute('aria-label') === '工作目录文件');
    await page.waitForFunction(() => document.querySelector('.composer-completion [role="option"] span')?.textContent === 'notes.txt');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => [...document.querySelectorAll('.composer-chip-face')].some(el => el.dataset.chipLabel === 'notes.txt'));
    // The chip comes with a space after it.
    await page.keyboard.type('what does it say');
    await pane(view).locator('form.composer .send-button').click();
    assert.deepEqual((await answered('@notes.txt what does it say')).media, []);
    await waitReply('REPLY to: @notes.txt what does it say');

    step('images from disk and from the clipboard reach the model as images, their mentions stay in the text');
    await typeFresh('compare');
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), pane(view).getByRole('button', { name: '添加文件', exact: true }).click()]);
    await chooser.setFiles(shot);
    await input().evaluate((element, bytes) => {
      const data = new DataTransfer();
      data.items.add(new File([new Uint8Array(bytes)], 'image.png', { type: 'image/png' }));
      element.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    }, [...PNG]);
    await page.waitForFunction(() => document.querySelectorAll('.composer-attachments [data-attachment-card]').length === 2 && !document.querySelector('.composer-attachments [data-state="uploading"]'));
    const pasted = await pane(view).locator('.composer-attachments [data-attachment-card]').nth(1).getAttribute('data-tip-detail');
    assert.ok(pasted?.startsWith(path.join(root, `lectern-attachments-${process.getuid()}`) + '/'), pasted);
    await pane(view).locator('form.composer .send-button').click();
    const images = await answered(`compare @"${shot}" @${pasted}`);
    assert.deepEqual(images.media, ['image/png', 'image/png']);
    await waitReply('REPLY to: compare');
    // The bubble shows the two mentions as chips, not the images a second time.
    const bubble = page.locator('article.message-user:not([data-leaving])', { hasText: 'compare' }).last();
    await bubble.locator('.attachment-chip').nth(1).waitFor();

    step('an image Antigravity CLI can\'t take is said so; nothing is sent and its box stays clean');
    const beforeMissing = gateway.requests.length;
    await send('see @/nonexistent/missing.png');
    await errorShown('missing.png');
    assert.equal(gateway.requests.length, beforeMissing);
    await send('after the missing image');
    assert.deepEqual((await answered('after the missing image')).media, []);
    await waitReply('REPLY to: after the missing image');

    step('take over the terminal, type and send there, hand it back, then send from the box');
    await ready();
    await page.getByTitle('查看终端原屏').click();
    const panel = page.locator('.terminal-panel');
    await panel.locator('[data-terminal-action="take"]').click();
    await page.waitForFunction(() => document.querySelector('.terminal-panel')?.getAttribute('data-terminal-control') === 'true');
    const terminal = page.getByRole('textbox', { name: '原生终端输入' });
    await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === '原生终端输入');
    assert.equal(await input().isDisabled(), true, 'the box pauses while the terminal is taken over');
    await page.keyboard.type('typed in terminal');
    await page.waitForFunction(() => /> typed in terminal/.test(document.querySelector('.terminal-panel .xterm-rows')?.textContent ?? ''), null, { timeout: 15000 })
      .catch(error => { console.error('SCREEN\n' + screen()); throw error; });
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

    step('switching between a Claude Code draft tab and an Antigravity tab: each box lists its own CLI\'s commands');
    await showAgentView(page, 'Claude Code');
    await page.getByRole('button', { name: '在 cc 项目 新建对话' }).click();
    view = 'primary';
    await typeFresh('/');
    await page.waitForFunction(() => document.querySelectorAll('.desk-pane[data-view="primary"] .composer-completion [role="option"]').length > 0);
    await page.waitForTimeout(1500);
    listed = await options();
    assert.ok(listed.includes('/security-review') && !listed.includes('/grill-me'), `claude tab: ${listed}`);
    await page.keyboard.press('Escape');
    await input().fill('');
    await showAgentView(page, 'Antigravity');
    await page.locator(`.session-row[data-session-id="${agyChat}"]`).click();
    await pane('primary').locator('article.message-assistant', { hasText: 'REPLY to: after the terminal' }).waitFor();
    await typeFresh('/');
    await page.waitForFunction(() => document.querySelectorAll('.desk-pane[data-view="primary"] .composer-completion [role="option"]').length > 0);
    await page.waitForTimeout(1500);
    listed = await options();
    assert.ok(listed.includes('/grill-me') && !listed.includes('/security-review'), `agy tab: ${listed}`);
    await page.keyboard.press('Escape');
    await input().fill('');
  } catch (error) {
    console.error('FAILED', error?.message ?? error);
    console.error('PANE\n' + screen().split('\n').filter(line => line.trim()).slice(-20).join('\n'));
    console.error('UI', JSON.stringify(await page.evaluate(() => ({
      banners: [...document.querySelectorAll('.error-banner, .resume-bar, .notice-banner, [role="alert"]')].map(el => el.textContent?.slice(0, 200)),
      options: [...document.querySelectorAll('.composer-completion [role="option"]')].map(el => el.textContent?.slice(0, 80)),
      boxes: [...document.querySelectorAll('form.composer textarea')].map(el => el.value) })).catch(() => ({}))));
    console.error('REQUESTS', JSON.stringify(gateway.requests.slice(-6)));
    await page.screenshot({ path: path.join(root, 'failure.png') }).catch(() => {});
    throw error;
  }
  console.log(JSON.stringify({ ok: true, steps: ['first reply', 'slash list and skills', 'unknown and panel commands', '@ mention', 'images', 'missing image',
    'terminal takeover', 'per-tab completions'] }));
} finally {
  await app?.close().catch(() => {});
  // agy writes its caches as it quits: wait for it before the sandbox goes.
  await stopAgyServer(privateServer);
  await gateway.close();
  if (!process.env.LECTERN_KEEP_E2E) await rm(root, { recursive: true, force: true });
}
