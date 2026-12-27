// npm run build && node scripts/agent-tabs-e2e.mjs [packaged-executable]
// The sidebar's Claude Code, Antigravity and Codex tabs: each lists its own folders (one directory added on all three
// stays three folders), a folder added on a tab belongs to it, "new chat" and discovery work on the tab's CLI, and a
// split shows a Claude Code conversation beside an Antigravity one, then an Antigravity one beside a Codex one, the
// tab following the pane in front, each pane with its own CLI's words, tab marks and commands (binding a tmux session
// only for Claude Code's); then all three reply at once, in two panes and across one pane's tabs, each with its own
// text, mark and status as the others go on, end or stop. Antigravity CLI runs for real in an isolated HOME against
// the loopback fake gateway, Codex CLI (when installed) in its sandbox against its loopback fake service
// (scripts/codex-matrix/), Claude Code as the offline fixture (scripts/mock-claude.mjs, fixtures/mock-claude-bin.mjs).
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron, resizeWindow } from './fixtures/electron.mjs';
import { openKept } from './fixtures/tabs.mjs';
import { createPrivateTmux } from './fixtures/private-tmux.mjs';
import { showAgentView } from './fixtures/agent-view.mjs';
import { installMockClaude, mockClaudeLaunches, releaseMockClaude } from './fixtures/mock-claude-bin.mjs';
import { startGateway } from './agy-matrix/fake-gateway.mjs';
import { agySandbox, findAgy, stopAgyServer } from './agy-matrix/sandbox.mjs';
import { startFakeCodex } from './codex-matrix/fake-codex.mjs';
import { codexSandbox, findCodex } from './codex-matrix/sandbox.mjs';

const agy = findAgy();
if (!agy) { console.log('SKIP agent-tabs-e2e: agy is not installed'); process.exit(0); }
const root = await realpath(await mkdtemp(path.join(process.platform === 'darwin' ? '/tmp' : tmpdir(), 'lectern-agent-tabs-')));
// Replies held while the three run at once: Antigravity's until it is stopped, Codex's until its gate opens.
const gateway = await startGateway({ plans: { TABHOLD: [{ chunks: [{ text: 'Antigravity 回复进行中\n' }, { text: 'never shown', delay: 120000 }] }] } });
const sandbox = agySandbox({ gatewayPort: gateway.port, root });
const privateServer = createPrivateTmux(path.join(root, 'tmux'));
const profile = path.join(root, 'profile'), claudeDir = path.join(root, 'claude');
const shared = sandbox.folder('shared').path, extra = sandbox.folder('extra').path, codexExtra = sandbox.folder('codex-extra').path;
sandbox.trust([shared, extra]);
// Codex CLI beside it (its own CODEX_HOME and fake service; agy's HOME), when installed: the same folders trusted.
const codex = process.platform === 'win32' ? undefined : findCodex();
const codexFake = codex ? await startFakeCodex({ plans: { tabhold: [{ gate: 'tabhold', text: 'Codex 回复完毕。' }] } }) : undefined;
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
  await installMockClaude(path.join(sandbox.home, '.local', 'bin'));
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
  const cliIdOf = name => ({ 'Claude Code': 'claude', Antigravity: 'agy', Codex: 'codex' })[name] ?? name;
  const tab = name => page.locator(`.hs-view[data-view="${cliIdOf(name)}"]`);
  const folders = () => page.locator('.sidebar .workspace-row[data-workspace-id]').evaluateAll(rows => rows.map(row => row.dataset.workspaceId));
  const selectedTab = () => page.locator('.hs-view[aria-checked="true"]').getAttribute('data-view').then(v => ({ claude: 'Claude Code', agy: 'Antigravity', codex: 'Codex' })[v] ?? v);
  const pane = view => page.locator(`.desk-pane[data-view="${view}"]`);
  const paneTabs = view => page.locator(`.window-tabs .chat-tab[data-pane="${view}"]`);
  const ready = (view, timeout = 30000) => page.waitForFunction(view => {
    const el = document.querySelector(`.desk-pane[data-view="${view}"] form.composer textarea`);
    return el && !el.matches(':disabled, [aria-disabled="true"]');
  }, view, { timeout });
  const sendIn = async (view, text) => {
    await ready(view);
    await pane(view).locator('form.composer textarea').fill(text);
    await pane(view).locator('form.composer .send-button').click();
  };
  /** A pane's tab of `agent`'s conversation (one a pane here), shown. */
  const showTab = async (view, agent) => {
    await paneTabs(view).filter({ has: page.locator(`.chat-tab-agent[data-agent="${agent}"]`) }).locator('.chat-tab-main').click();
    await paneTabs(view).filter({ has: page.locator(`.chat-tab-agent[data-agent="${agent}"]`) }).filter({ has: page.locator('[data-shown], :scope[data-shown]') }).first().waitFor().catch(() =>
      page.locator(`.window-tabs .chat-tab[data-pane="${view}"][data-shown] .chat-tab-agent[data-agent="${agent}"]`).waitFor());
  };
  /** Each tab of a pane by its CLI's mark: whether its conversation is at work (its status dot). */
  const atWork = view => paneTabs(view).evaluateAll(tabs => Object.fromEntries(tabs.map(tab =>
    [tab.querySelector('.chat-tab-agent')?.dataset.agent ?? '?', !!tab.querySelector('.session-status-dot.state-working')]).sort()));
  /** Waits until `read()` gives `expected` (compared as JSON), then fails with what it gave last. */
  const settled = async (what, read, expected, timeout = 30000) => {
    let last;
    for (const end = Date.now() + timeout; Date.now() < end; await page.waitForTimeout(200))
      if (JSON.stringify(last = await read()) === JSON.stringify(expected)) return;
    assert.deepEqual(last, expected, what);
  };
  const interrupt = view => pane(view).locator('form.composer .interrupt-button');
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
    const agyChat = await page.locator('.session-row.active').getAttribute('data-session-id');

    step('a split: the saved Claude Code conversation beside it, the tab following the pane in front');
    await tab('Claude Code').click();
    await page.locator(`.session-row[data-session-id="${claudeChat}"]`).click({ button: 'right' });
    await page.getByRole('menuitem', { name: '在旁边分屏打开' }).click();
    await pane('secondary').locator('article.message-assistant', { hasText: 'Saved reply from Claude Code.' }).waitFor();
    assert.match(await pane('primary').innerText(), /REPLY to: hello agy/);
    await pane('primary').locator('article.message-assistant').first().click();
    await page.waitForFunction(() => document.querySelector('.hs-view[aria-checked="true"]')?.getAttribute('data-view') === 'agy');
    await pane('secondary').locator('article.message-assistant').first().click();
    await page.waitForFunction(() => document.querySelector('.hs-view[aria-checked="true"]')?.getAttribute('data-view') === 'claude');

    step('Claude Code resumed beside it: the offline fixture runs the saved conversation');
    await pane('secondary').getByRole('button', { name: '续接会话', exact: true }).click();
    // The first resume asks for a settings file.
    const firstResume = page.getByRole('dialog', { name: '续接前设置配置文件', exact: true });
    await firstResume.waitFor();
    await firstResume.getByRole('button', { name: '续接', exact: true }).click();
    await ready('secondary', 60000);
    assert.ok((await mockClaudeLaunches(claudeDir)).some(launch => launch.id === claudeChat && launch.args.includes('--resume')),
      JSON.stringify(await mockClaudeLaunches(claudeDir)));
    await page.waitForFunction(id => document.querySelector(`.session-row[data-session-id="${id}"]`)?.getAttribute('data-session-live') === 'true',
      claudeChat, { timeout: 30000 });

    step('the split keeps each CLI\'s words, marks and commands to its own pane');
    // Outside the tab strip (whose tabs may be either CLI's), the Antigravity pane names no Claude and the Claude Code
    // pane no Antigravity: text, titles, labels and tooltips.
    const mentions = (view, word) => pane(view).evaluate((root, word) => {
      const hits = [], outside = node => !(node instanceof Element ? node : node.parentElement)?.closest('.chat-tabs');
      for (const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT); walker.nextNode();)
        if (outside(walker.currentNode) && walker.currentNode.textContent.includes(word)) hits.push(`text: ${walker.currentNode.textContent.trim().slice(0, 80)}`);
      for (const element of [root, ...root.querySelectorAll('*')]) for (const name of ['title', 'aria-label', 'placeholder', 'data-tip', 'data-tip-detail', 'data-tip-card', 'aria-description', 'aria-valuetext', 'alt'])
        if (outside(element) && element.getAttribute(name)?.includes(word)) hits.push(`${name}: ${element.getAttribute(name).slice(0, 80)}`);
      return hits;
    }, word);
    assert.deepEqual(await mentions('primary', 'Claude'), []);
    assert.deepEqual(await mentions('secondary', 'Antigravity'), []);
    // Each tab's mark (shown once the tabs are of both CLIs) is its own conversation's CLI.
    const marks = view => page.locator(`.window-tabs .chat-tab[data-pane="${view}"]:is([data-shown], [data-split-secondary]) .chat-tab-agent`).evaluateAll(images => images.map(image => image.dataset.agent));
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
      // Escape is its input's (focused once it shows): pressed before, it went to the conversation and the list stayed.
      await page.waitForFunction(() => document.activeElement?.matches('.quick-pick-input'), null, { timeout: 5000 });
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
      // Codex's own start first, while Lectern holds the message ("…once Codex CLI is ready"): 0-4 s as a rule, but now
      // and then 24-45 s on a macOS runner, before Codex has even opened its log store (3 of 39 starts in the debug runs
      // after CI run 49637211381; `sample` of that Codex hung as well). The reply's 40 s count from the message handed over.
      await page.waitForFunction(() => {
        const view = document.querySelector('.desk-pane[data-view="secondary"]');
        window.firstBarSeen ||= !!view?.querySelector('.first-message-bar');
        return window.firstBarSeen && !view?.querySelector('.first-message-bar')
          || [...view?.querySelectorAll('article.message-assistant') ?? []].some(reply => reply.innerText.includes('REPLY to: hello codex'));
      }, null, { timeout: 90_000, polling: 100 });
      await pane('secondary').locator('article.message-assistant', { hasText: 'REPLY to: hello codex' }).waitFor({ timeout: 40000 });
      assert.match(await pane('primary').innerText(), /REPLY to: hello agy/);
      // Each pane's tab shows its own CLI's mark; the side bar's tab follows the pane in front.
      const mark = view => page.locator(`.window-tabs .chat-tab[data-pane="${view}"]:is([data-shown], [data-split-secondary]) .chat-tab-agent`).getAttribute('data-agent');
      assert.deepEqual([await mark('primary'), await mark('secondary')], ['agy', 'codex']);
      await pane('primary').locator('article.message-assistant').first().click();
      await page.waitForFunction(() => document.querySelector('.hs-view[aria-checked="true"]')?.getAttribute('data-view') === 'agy');
      await pane('secondary').locator('article.message-assistant').first().click();
      await page.waitForFunction(() => document.querySelector('.hs-view[aria-checked="true"]')?.getAttribute('data-view') === 'codex');
      // Neither conversation names another CLI (the tab strip, which names them all to switch, aside).
      for (const [view, words] of [['primary', ['Claude', 'Codex']], ['secondary', ['Claude', 'Antigravity']]])
        for (const word of words) assert.deepEqual(await mentions(view, word), [], `${view}: ${word}`);
    }

    step(codex ? 'all three at work at once: Antigravity in one pane, Claude Code and Codex in the other\'s tabs'
      : 'both at work at once: Antigravity and Claude Code side by side');
    const agyText = 'Antigravity 回复进行中', claudeText = '你好！这是运行在真实', codexText = 'REPLY to: hello codex';
    if (codex) {
      // Claude Code's conversation as a tab beside Codex's again (the new chat took its tab's place), opened from the
      // side bar into the pane in front.
      await showAgentView(page, 'Claude Code');
      await openKept(page, claudeChat);
      await page.locator('.window-tabs .chat-tab[data-pane="secondary"][data-shown] .chat-tab-agent[data-agent="claude"]').waitFor();
      assert.equal(await paneTabs('secondary').count(), 2);
    }
    await sendIn('primary', 'TABHOLD agy');
    await pane('primary').locator('article.message-assistant', { hasText: agyText }).waitFor({ timeout: 40000 });
    await interrupt('primary').waitFor();
    // Claude Code's reply held after its first characters (mock-hold), Codex's before its first (its gate).
    if (codex) await showTab('secondary', 'claude');
    await sendIn('secondary', 'mock-hold 你好 claude');
    await pane('secondary').locator('article.message-assistant', { hasText: claudeText }).waitFor({ timeout: 30000 });
    await interrupt('secondary').waitFor();
    if (codex) {
      await showTab('secondary', 'codex');
      await sendIn('secondary', 'cx:tabhold codex');
      await interrupt('secondary').waitFor({ timeout: 30000 });
    }
    const states = async () => [await atWork('primary'), await atWork('secondary')];
    await settled('all at work, each tab with its own mark', states, [{ agy: true }, codex ? { claude: true, codex: true } : { claude: true }]);
    // Each pane, and each tab shown in it, has its own conversation's text and its own CLI's words.
    const holds = async (view, own, others) => {
      const text = await pane(view).innerText();
      for (const item of own) assert.ok(text.includes(item), `${view} shows ${item}`);
      for (const item of others) assert.ok(!text.includes(item), `${view} does not show ${item}`);
    };
    const named = async (view, words) => { for (const word of words) assert.deepEqual(await mentions(view, word), [], `${view}: ${word}`); };
    await holds('primary', [agyText], [claudeText, codexText, 'Saved reply from Claude Code.']);
    await named('primary', ['Claude', 'Codex']);
    if (codex) {
      await holds('secondary', [codexText], [agyText, claudeText, 'Saved reply from Claude Code.']);
      await named('secondary', ['Claude', 'Antigravity']);
      // Back to Claude Code's tab: its reply still held there, still at work.
      await showTab('secondary', 'claude');
      await interrupt('secondary').waitFor();
    }
    await holds('secondary', [claudeText, 'Saved reply from Claude Code.'], [agyText, codexText]);
    await named('secondary', ['Antigravity', 'Codex']);
    // Each CLI's view in the side bar has its own conversation at work (Codex's the only one in its view: its folder
    // opened, a folder whose conversation is not in front may be folded).
    const rows = [['Antigravity', agyChat], ['Claude Code', claudeChat], ...codex ? [['Codex']] : []];
    const sidebarStates = async expected => {
      for (const row of rows) {
        const [view] = row;
        await showAgentView(page, view);
        const folded = page.locator('.sidebar .workspace-toggle[aria-expanded="false"]');
        for (let left = 8; left > 0 && await folded.count(); left--) await folded.first().click();
        if (!row[1]) {
          await page.locator('.sidebar .session-row').first().waitFor();
          assert.equal(await page.locator('.sidebar .session-row').count(), 1, `${view}: one conversation`);
          row[1] = await page.locator('.sidebar .session-row').getAttribute('data-session-id');
        }
        const id = row[1];
        await page.waitForFunction(([id, status]) => document.querySelector(`.session-row[data-session-id="${id}"]`)?.getAttribute('data-status') === status,
          [id, expected[view]], { timeout: 30000 }).catch(async error => {
          throw new Error(`${view}'s row: ${await page.locator(`.session-row[data-session-id="${id}"]`).getAttribute('data-status').catch(() => null)}, not ${expected[view]}: ${error.message}`);
        });
      }
    };
    await sidebarStates({ Antigravity: 'working', 'Claude Code': 'working', Codex: 'working' });
    // Claude Code's reply ends where it shows; the others go on.
    await releaseMockClaude(claudeDir);
    await pane('secondary').locator('article.message-assistant', { hasText: '你可以关闭窗口再回来' }).waitFor({ timeout: 30000 });
    await settled('Claude Code done, the others at work', states, [{ agy: true }, codex ? { claude: false, codex: true } : { claude: false }]);
    await ready('secondary');
    await interrupt('primary').waitFor();
    if (codex) {
      // Codex's ends in the tab not shown: its tab says so; then its reply is there.
      codexFake.release('tabhold');
      await settled('Codex done, Antigravity at work', states, [{ agy: true }, { claude: false, codex: false }]);
      await showTab('secondary', 'codex');
      await pane('secondary').locator('article.message-assistant', { hasText: 'Codex 回复完毕。' }).waitFor({ timeout: 30000 });
      await holds('secondary', [codexText, 'Codex 回复完毕。'], [agyText, claudeText]);
    }
    // Antigravity's, stopped: only its own pane stops.
    await interrupt('primary').click();
    await settled('all ended', states, [{ agy: false }, codex ? { claude: false, codex: false } : { claude: false }]);
    await ready('primary');
    await sidebarStates({ Antigravity: 'idle', 'Claude Code': 'idle', Codex: 'idle' });
    // The pane in front as before: the side bar on its CLI.
    await pane('secondary').locator('article.message-assistant').first().click();
    await page.waitForFunction(view => document.querySelector('.hs-view[aria-checked="true"]')?.getAttribute('data-view') === view, codex ? 'codex' : 'claude');

    step('discover conversations on the Antigravity tab: Antigravity CLI\'s history');
    await tab('Antigravity').click();
    await page.getByRole('button', { name: '更多操作', exact: true }).click();
    await page.getByRole('menuitem', { name: '发现会话', exact: true }).click();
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
      await page.getByRole('button', { name: '更多操作', exact: true }).click();
      await page.getByRole('menuitem', { name: '发现会话', exact: true }).click();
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
    for (const view of ['primary', 'secondary']) console.error(view.toUpperCase(), (await pane(view).innerText().catch(() => '')).slice(-600));
    console.error('SIDEBAR', JSON.stringify(await page.evaluate(() => ({ view: document.querySelector('.hs-view[aria-checked="true"]')?.getAttribute('aria-label'),
      shown: !!document.querySelector('#workspace-sidebar')?.checkVisibility(),
      rows: [...document.querySelectorAll('.session-row')].map(row => [row.dataset.sessionId, row.className, row.dataset.status, row.querySelector('.session-title')?.textContent]) })).catch(() => ({}))));
    // Every pane of the app's tmux server: what each CLI showed last.
    try {
      for (const line of privateServer.tmux('list-panes', '-a', '-F', '#{pane_id} #{session_name}').split('\n').filter(Boolean)) {
        const [id, name] = line.split(' ');
        console.error(`PANE ${name}\n${privateServer.tmux('capture-pane', '-p', '-t', id).split('\n').filter(row => row.trim()).slice(-12).join('\n')}`);
      }
    } catch (failure) { console.error('PANES', failure?.message); }
    await page.screenshot({ path: path.join(root, 'failure.png') }).catch(() => {});
    throw error;
  }
  console.log(JSON.stringify({ ok: true, steps: ['own folders', 'add on a tab', 'new chat', 'split and following', 'Claude Code resumed', 'split words and commands',
    ...codex ? ['Codex tab', 'Antigravity beside Codex'] : [], 'all at work at once', 'discover', ...codex ? ['Codex discovery'] : []] }));
} finally {
  await app?.close().catch(() => {});
  // agy writes its caches as it quits: wait for it before the sandbox goes.
  await stopAgyServer(privateServer);
  await gateway.close();
  await codexBox?.remove();
  await codexFake?.close();
  if (!process.env.LECTERN_KEEP_E2E) await rm(root, { recursive: true, force: true });
}
