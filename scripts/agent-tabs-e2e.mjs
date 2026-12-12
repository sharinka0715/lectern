// npm run build && node scripts/agent-tabs-e2e.mjs [packaged-executable]
// The sidebar's Claude Code, Antigravity and Codex tabs: each lists its own folders (one directory added on all three
// stays three folders), a folder added on a tab belongs to it, "new chat" and discovery work on the tab's CLI, and a
// split shows a Claude Code conversation beside an Antigravity one, then an Antigravity one beside a Codex one, the
// tab following the pane in front, each pane with its own CLI's words, tab marks and commands (binding a tmux session
// only for Claude Code's). Antigravity CLI runs for real in an isolated HOME against the loopback fake gateway, Codex
// CLI (when installed) in its sandbox against its loopback fake service (scripts/codex-matrix/); Claude Code's side
// is saved history only.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron, resizeWindow } from './fixtures/electron.mjs';
import { createPrivateTmux } from './fixtures/private-tmux.mjs';
import { startGateway } from './agy-matrix/fake-gateway.mjs';
import { agySandbox, findAgy, stopAgyServer } from './agy-matrix/sandbox.mjs';
import { startFakeCodex } from './codex-matrix/fake-codex.mjs';
import { codexSandbox, findCodex } from './codex-matrix/sandbox.mjs';

const agy = findAgy();
if (!agy) { console.log('SKIP agent-tabs-e2e: agy is not installed'); process.exit(0); }
const root = await realpath(await mkdtemp(path.join(process.platform === 'darwin' ? '/tmp' : tmpdir(), 'lectern-agent-tabs-')));
const gateway = await startGateway();
const sandbox = agySandbox({ gatewayPort: gateway.port, root });
const privateServer = createPrivateTmux(path.join(root, 'tmux'));
const profile = path.join(root, 'profile'), claudeDir = path.join(root, 'claude');
const shared = sandbox.folder('shared').path, extra = sandbox.folder('extra').path, codexExtra = sandbox.folder('codex-extra').path;
sandbox.trust([shared, extra]);
// Codex CLI beside it (its own CODEX_HOME and fake service; agy's HOME), when installed: the same folders trusted.
const codex = process.platform === 'win32' ? undefined : findCodex();
const codexFake = codex ? await startFakeCodex({ plans: {} }) : undefined;
if (codex) mkdirSync(path.join(root, 'codex'));
const codexBox = codex ? codexSandbox({ fake: codexFake, binary: codex, root: path.join(root, 'codex') }) : undefined;
for (const folder of codexBox ? [shared, codexExtra] : []) codexBox.trust(folder);
if (!codex) console.log('agent-tabs-e2e: codex is not installed; the Codex tab steps are skipped');
// One saved Claude Code conversation in the shared folder.
const claudeChat = randomUUID();
{
  const project = path.join(claudeDir, 'projects', shared.replace(/[^a-z0-9-]/gi, '-'));
  await mkdir(project, { recursive: true });
  const timestamp = new Date(Date.UTC(2026, 0, 1)).toISOString();
  await writeFile(path.join(project, `${claudeChat}.jsonl`), [
    { type: 'user', uuid: randomUUID(), sessionId: claudeChat, cwd: shared, timestamp, message: { role: 'user', content: 'hello claude' } },
    { type: 'assistant', uuid: randomUUID(), sessionId: claudeChat, cwd: shared, timestamp, message: { id: randomUUID(), role: 'assistant', content: [{ type: 'text', text: 'Saved reply from Claude Code.' }], stop_reason: 'end_turn' } },
  ].map(row => JSON.stringify(row)).join('\n') + '\n');
}
let app;
const step = name => console.log(`STEP ${name}`);
try {
  await mkdir(profile, { recursive: true });
  await mkdir(path.join(sandbox.home, '.local', 'bin'), { recursive: true });
  await symlink(agy, path.join(sandbox.home, '.local', 'bin', 'agy'));
  if (codex) await symlink(codex, path.join(sandbox.home, '.local', 'bin', 'codex'));
  // The same directory on every tab: a folder per CLI.
  await writeFile(path.join(profile, 'workspaces.json'), JSON.stringify([
    { id: 'cc', name: '共用目录', kind: 'local', cwd: shared },
    { id: 'ag', name: '共用目录', kind: 'local', cwd: shared, agent: 'agy' },
    ...codex ? [{ id: 'cx', name: '共用目录', kind: 'local', cwd: shared, agent: 'codex' }] : []]));
  // Codex's variables over agy's, but agy's HOME (both CLIs are found in its ~/.local/bin; agy keeps its state there).
  const { HOME: _codexHome, ...codexEnv } = codexBox?.env ?? {};
  const env = { ...privateServer.env, ...sandbox.env, ...codexEnv, CLAUDE_CONFIG_DIR: claudeDir, LECTERN_LOCALE: 'zh-CN', LECTERN_USER_DATA: profile,
    LECTERN_DIAGNOSTIC_CONTENT: '0', LECTERN_LOG_DIR: path.join(root, 'diagnostics') };
  for (const key of Object.keys(env)) if (/^OPENAI_|^AZURE_OPENAI_/.test(key)) delete env[key];
  delete env.LECTERN_DEV_URL; delete env.ELECTRON_RUN_AS_NODE;
  const exe = process.argv[2];
  app = await _electron.launch({ args: [...(exe ? [] : ['.']), ...(process.platform === 'darwin' ? ['--use-mock-keychain'] : [])], ...(exe && { executablePath: path.resolve(exe) }), env });
  const page = await app.firstWindow();
  page.setDefaultTimeout(30000);
  await resizeWindow(app, page, 1400, 900).catch(() => {});
  const tab = name => page.getByRole('tab', { name, exact: true });
  const folders = () => page.locator('.sidebar .workspace-row[data-workspace-id]').evaluateAll(rows => rows.map(row => row.dataset.workspaceId));
  const selectedTab = () => page.locator('.agent-tab[aria-selected="true"]').innerText();
  const pane = view => page.locator(`.desk-pane[data-view="${view}"]`);
  try {
    step('a tab per CLI, each with its own folders: one directory on each is a folder per CLI');
    assert.equal(await selectedTab(), 'Claude Code');
    await page.waitForFunction(() => document.querySelector('.sidebar .workspace-row[data-workspace-id="cc"]'));
    assert.deepEqual(await folders(), ['cc']);
    await tab('Antigravity').click();
    await page.waitForFunction(() => document.querySelector('.sidebar .workspace-row[data-workspace-id="ag"]'));
    assert.deepEqual(await folders(), ['ag']);

    step('a folder added on the Antigravity tab is Antigravity\'s; no CLI to choose');
    await page.getByRole('button', { name: '在 本地 添加项目文件夹' }).click();
    const dialog = page.locator('dialog[open]');
    assert.equal(await dialog.locator('[data-folder-agent]').innerText(), 'Antigravity 的文件夹');
    assert.equal(await dialog.locator('select[data-testid="folder-cli"]').count(), 0);
    await dialog.getByLabel('工作目录').fill(extra);
    await dialog.getByRole('button', { name: '添加目录', exact: true }).click();
    await dialog.waitFor({ state: 'detached' });
    const saved = await page.evaluate(() => window.desktop.listWorkspaces());
    assert.equal(saved.find(folder => folder.cwd === extra)?.agent, 'agy', JSON.stringify(saved));
    await page.waitForFunction(() => document.querySelectorAll('.sidebar .workspace-row[data-workspace-id]').length === 2);
    await tab('Claude Code').click();
    assert.deepEqual(await folders(), ['cc']);

    step('new chat on the Antigravity tab: an Antigravity conversation, in the folder open there');
    await tab('Antigravity').click();
    await page.locator('.new-chat-button').click();
    await page.waitForFunction(() => { const el = document.querySelector('form.composer textarea'); return el && !el.matches(':disabled, [aria-disabled="true"]'); });
    await page.locator('form.composer textarea').fill('hello agy');
    await page.locator('form.composer .send-button').click();
    await page.waitForFunction(() => [...document.querySelectorAll('article.message-assistant')].some(el => el.innerText.includes('REPLY to: hello agy')), null, { timeout: 40000 });
    // agy lists the conversation in its index about 0.7 s after the reply (agy 1.5.27); its title comes from there.
    // Discovery below reads that index once, so it waits for it.
    await page.waitForFunction(() => document.querySelector('.session-row.active')?.textContent?.includes('Fake title'), null, { timeout: 30000 });

    step('a split: the saved Claude Code conversation beside it, the tab following the pane in front');
    await tab('Claude Code').click();
    await page.locator(`.session-row[data-session-id="${claudeChat}"]`).click({ button: 'right' });
    await page.getByRole('menuitem', { name: '在旁边分屏打开' }).click();
    await pane('secondary').locator('article.message-assistant', { hasText: 'Saved reply from Claude Code.' }).waitFor();
    assert.match(await pane('primary').innerText(), /REPLY to: hello agy/);
    await pane('primary').locator('article.message-assistant').first().click();
    await page.waitForFunction(() => document.querySelector('.agent-tab[aria-selected="true"]')?.textContent === 'Antigravity');
    await pane('secondary').locator('article.message-assistant').first().click();
    await page.waitForFunction(() => document.querySelector('.agent-tab[aria-selected="true"]')?.textContent === 'Claude Code');

    step('the split keeps each CLI\'s words, marks and commands to its own pane');
    // Outside the tab strip (whose tabs may be either CLI's), the Antigravity pane names no Claude and the Claude Code
    // pane no Antigravity: text, titles, labels and tooltips.
    const mentions = (view, word) => pane(view).evaluate((root, word) => {
      const hits = [], outside = node => !(node instanceof Element ? node : node.parentElement)?.closest('.chat-tabs');
      for (const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT); walker.nextNode();)
        if (outside(walker.currentNode) && walker.currentNode.textContent.includes(word)) hits.push(`text: ${walker.currentNode.textContent.trim().slice(0, 80)}`);
      for (const element of [root, ...root.querySelectorAll('*')]) for (const name of ['title', 'aria-label', 'placeholder', 'data-tip', 'data-tip-detail', 'alt'])
        if (outside(element) && element.getAttribute(name)?.includes(word)) hits.push(`${name}: ${element.getAttribute(name).slice(0, 80)}`);
      return hits;
    }, word);
    assert.deepEqual(await mentions('primary', 'Claude'), []);
    assert.deepEqual(await mentions('secondary', 'Antigravity'), []);
    // Each tab's mark (shown once the tabs are of both CLIs) is its own conversation's CLI.
    const marks = view => pane(view).locator('.chat-tab[data-shown] .chat-tab-agent').evaluateAll(images => images.map(image => image.dataset.agent));
    assert.ok(['[]', '["agy"]'].includes(JSON.stringify(await marks('primary'))), JSON.stringify(await marks('primary')));
    assert.ok(['[]', '["claude"]'].includes(JSON.stringify(await marks('secondary'))), JSON.stringify(await marks('secondary')));
    // The command center offers to bind a tmux session to the Claude Code conversation only (Antigravity CLI's backend
    // refuses it: it used to fail only once chosen).
    const quickPick = page.getByRole('dialog', { name: '命令中心', exact: true });
    const offersBinding = async view => {
      await pane(view).locator('article.message-assistant').first().click();
      await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Shift+P' : 'Control+Shift+P');
      await quickPick.waitFor();
      const labels = await quickPick.locator('[role="option"] .quick-pick-label').allTextContents();
      await page.keyboard.press('Escape');
      await quickPick.waitFor({ state: 'hidden' });
      return labels.includes('绑定 tmux 会话');
    };
    assert.equal(await offersBinding('primary'), false);
    assert.equal(await offersBinding('secondary'), true);

    if (codex) {
      step('the Codex tab: its own folder of the same directory; one added there is Codex\'s');
      await tab('Codex').click();
      await page.waitForFunction(() => document.querySelector('.sidebar .workspace-row[data-workspace-id="cx"]'));
      assert.deepEqual(await folders(), ['cx']);
      await page.getByRole('button', { name: '在 本地 添加项目文件夹' }).click();
      const add = page.locator('dialog[open]');
      assert.equal(await add.locator('[data-folder-agent]').innerText(), 'Codex 的文件夹');
      await add.getByLabel('工作目录').fill(codexExtra);
      await add.getByRole('button', { name: '添加目录', exact: true }).click();
      await add.waitFor({ state: 'detached' });
      const listed = await page.evaluate(() => window.desktop.listWorkspaces());
      assert.equal(listed.find(folder => folder.cwd === codexExtra)?.agent, 'codex', JSON.stringify(listed));
      await page.waitForFunction(() => document.querySelectorAll('.sidebar .workspace-row[data-workspace-id]').length === 2);
      await tab('Antigravity').click();
      // (The Antigravity tab stays in front, as the step before left it: clicking the tab in front hides the side bar.)
      assert.deepEqual((await folders()).sort(), ['ag', listed.find(folder => folder.cwd === extra).id].sort());
    }

    if (codex) {
      step('new chat on the Codex tab, in the focused pane: an Antigravity conversation beside a Codex one');
      await tab('Codex').click();
      await page.locator('.new-chat-button').click();
      await page.waitForFunction(() => { const el = document.querySelector('.desk-pane[data-view="secondary"] form.composer textarea'); return el && !el.matches(':disabled, [aria-disabled="true"]'); });
      await pane('secondary').locator('form.composer textarea').fill('hello codex');
      await pane('secondary').locator('form.composer .send-button').click();
      await pane('secondary').locator('article.message-assistant', { hasText: 'REPLY to: hello codex' }).waitFor({ timeout: 40000 });
      assert.match(await pane('primary').innerText(), /REPLY to: hello agy/);
      // Each pane's tab shows its own CLI's mark; the side bar's tab follows the pane in front.
      const mark = view => pane(view).locator('.chat-tab[data-shown] .chat-tab-agent').getAttribute('data-agent');
      assert.deepEqual([await mark('primary'), await mark('secondary')], ['agy', 'codex']);
      await pane('primary').locator('article.message-assistant').first().click();
      await page.waitForFunction(() => document.querySelector('.agent-tab[aria-selected="true"]')?.textContent === 'Antigravity');
      await pane('secondary').locator('article.message-assistant').first().click();
      await page.waitForFunction(() => document.querySelector('.agent-tab[aria-selected="true"]')?.textContent === 'Codex');
      // Neither conversation names another CLI (the tab strip, which names them all to switch, aside).
      for (const [view, words] of [['primary', ['Claude', 'Codex']], ['secondary', ['Claude', 'Antigravity']]])
        for (const word of words) assert.deepEqual(await mentions(view, word), [], `${view}: ${word}`);
    }

    step('discover conversations on the Antigravity tab: Antigravity CLI\'s history');
    await tab('Antigravity').click();
    await page.getByRole('button', { name: '发现会话' }).click();
    const discover = page.locator('dialog[open]');
    assert.equal(await discover.locator('[data-discover-agent]').innerText(), 'Antigravity');
    await discover.locator('.discover-machine[data-machine="local"]').click();
    // The new chat above ran in the folder just added (the one open when "new chat" was pressed).
    const found = discover.locator(`.history-project-row[data-cwd="${extra}"]`);
    await found.waitFor();
    assert.equal(await found.getAttribute('data-imported'), 'true');
    await page.keyboard.press('Escape');
    await discover.waitFor({ state: 'detached' });
    if (codex) {
      step('discover conversations on the Codex tab: Codex CLI\'s history');
      await tab('Codex').click();
      await page.getByRole('button', { name: '发现会话' }).click();
      const dialog = page.locator('dialog[open]');
      assert.equal(await dialog.locator('[data-discover-agent]').innerText(), 'Codex');
      await dialog.locator('.discover-machine[data-machine="local"]').click();
      const row = dialog.locator(`.history-project-row[data-cwd="${codexExtra}"]`);
      await row.waitFor();
      assert.equal(await row.getAttribute('data-imported'), 'true');
      assert.equal(await dialog.locator(`.history-project-row[data-cwd="${extra}"]`).count(), 0, 'agy\'s folder is not among Codex\'s');
      await page.keyboard.press('Escape');
    }
  } catch (error) {
    console.error('FAILED', error?.message ?? error);
    console.error('DIALOG', await page.evaluate(() => document.querySelector('dialog[open]')?.textContent?.slice(0, 600)).catch(() => ''));
    await page.screenshot({ path: path.join(root, 'failure.png') }).catch(() => {});
    throw error;
  }
  console.log(JSON.stringify({ ok: true, steps: ['own folders', 'add on a tab', 'new chat', 'split and following', 'split words and commands', 'discover', ...codex ? ['Codex tab', 'Antigravity beside Codex', 'Codex discovery'] : []] }));
} finally {
  await app?.close().catch(() => {});
  // agy writes its caches as it quits: wait for it before the sandbox goes.
  await stopAgyServer(privateServer);
  await gateway.close();
  await codexBox?.remove();
  await codexFake?.close();
  if (!process.env.LECTERN_KEEP_E2E) await rm(root, { recursive: true, force: true });
}
