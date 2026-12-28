// npm run build && node scripts/merged-sidebar-e2e.mjs [packaged-executable]
// The sidebar's layout (Settings › Project folders › Sidebar layout, src/renderer/sidebar-merge.ts). The first launch
// asks it (SidebarLayoutPrompt.tsx), separate already picked, Esc not an answer; so does the first launch of a profile
// from before the choice, keeping its other preferences; once answered, a restart does not ask. Merged: one folder row
// for a directory that each CLI has a folder for, the three CLIs' conversations in it newest first, each led by its
// CLI's mark; the list across projects has them all too; a new chat starts in the CLI last used and its draft can go
// to another CLI, which adds that CLI's folder at the path when the row has none (the typed text goes with it); an
// "add folder" adds one per CLI checked. Separate: back to a view per CLI, each with only its own folders, no marks.
// Claude Code, Antigravity and Codex conversations are written as files (scripts/fixtures/three-cli-samples.mjs); the
// CLIs on the PATH are stand-ins, so nothing runs and no model is asked.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron, resizeWindow } from './fixtures/electron.mjs';
import { createPrivateTmux } from './fixtures/private-tmux.mjs';
import { installCliStubs, sampleHomes, writeThreeCliSamples } from './fixtures/three-cli-samples.mjs';

const root = await realpath(await mkdtemp(path.join(process.platform === 'darwin' ? '/tmp' : tmpdir(), 'lectern-merged-')));
const privateServer = createPrivateTmux(path.join(root, 'tmux'));
const homes = sampleHomes(root), bin = path.join(homes.home, '.local', 'bin');
const app = path.join(root, 'work', 'app'), lib = path.join(root, 'work', 'lib'), extra = path.join(root, 'work', 'extra');
const chats = Object.fromEntries(writeThreeCliSamples(root, [
  { key: 'appCodex', cli: 'codex', cwd: app, title: 'Codex 在 app 的对话', minutesAgo: 5 },
  { key: 'appClaudeA', cli: 'claude', cwd: app, title: 'Claude 在 app 的对话 A', minutesAgo: 10 },
  { key: 'libAgy', cli: 'agy', cwd: lib, title: 'Antigravity 在 lib 的对话', minutesAgo: 15 },
  { key: 'appAgy', cli: 'agy', cwd: app, title: 'Antigravity 在 app 的对话', minutesAgo: 20 },
  { key: 'libClaude', cli: 'claude', cwd: lib, title: 'Claude 在 lib 的对话', minutesAgo: 30 },
  { key: 'appClaudeB', cli: 'claude', cwd: app, title: 'Claude 在 app 的对话 B', minutesAgo: 40 },
  // lib has no Codex folder yet: this one shows once the draft's switch adds it and its history is scanned.
  { key: 'libCodex', cli: 'codex', cwd: lib, title: 'Codex 在 lib 的对话', minutesAgo: 8 },
]).map(chat => [chat.key, chat]));
await mkdir(extra, { recursive: true });
await installCliStubs(bin);
const folders = [
  { id: 'cc-app', name: 'app', kind: 'local', cwd: app }, { id: 'ag-app', name: 'app', kind: 'local', cwd: app, agent: 'agy' },
  { id: 'cx-app', name: 'app', kind: 'local', cwd: app, agent: 'codex' },
  { id: 'cc-lib', name: 'lib', kind: 'local', cwd: lib }, { id: 'ag-lib', name: 'lib', kind: 'local', cwd: lib + '/', agent: 'agy' },
];
const env = { ...privateServer.env, HOME: homes.home, CLAUDE_CONFIG_DIR: homes.claudeDir, CODEX_HOME: homes.codexHome, PATH: `${bin}:${process.env.PATH}`,
  LECTERN_LOCALE: 'zh-CN', LECTERN_DIAGNOSTIC_CONTENT: '0', LECTERN_LOG_DIR: path.join(root, 'diagnostics'),
  // The question itself is under test: no layout chosen before launch (scripts/fixtures/electron.mjs).
  LECTERN_SIDEBAR_LAYOUT: '' };
for (const key of Object.keys(env)) if (/^OPENAI_|^AZURE_OPENAI_|^ANTHROPIC_|^CODEX_SQLITE/.test(key)) delete env[key];
delete env.LECTERN_DEV_URL; delete env.ELECTRON_RUN_AS_NODE;
const preferences = 'lectern.desktop.preferences.v1';
const step = name => console.log(`STEP ${name}`);
let electron, page, failed = false;

/** Starts the app on `profile` (its userData). */
async function launch(profile) {
  const exe = process.argv[2];
  electron = await _electron.launch({ args: [...(exe ? [] : ['.']), ...(process.platform === 'darwin' ? ['--use-mock-keychain'] : [])],
    ...(exe && { executablePath: path.resolve(exe) }), env: { ...env, LECTERN_USER_DATA: profile } });
  page = await electron.firstWindow();
  page.setDefaultTimeout(20000);
  await resizeWindow(electron, page, 1400, 900).catch(() => {});
}
async function close() {
  await electron?.close().catch(() => {});
  electron = undefined;
}
const prompt = () => page.locator('dialog.sidebar-layout-prompt[open]');
const row = id => page.locator(`.sidebar-tree .session-row[data-session-id="${id}"]`);
/** The rows the sidebar lists: each one's CLI mark (merged) and conversation id. */
const listed = scope => page.locator(`${scope} .session-row`).evaluateAll(rows => rows.map(row =>
  [row.querySelector('.session-agent-mark') ? row.dataset.agent : null, row.dataset.sessionId]));
const folderRows = () => page.locator('.sidebar-tree .workspace-row[data-workspace-id]').evaluateAll(rows => rows.map(row =>
  row.dataset.folderMembers ?? row.dataset.workspaceId));
const stored = () => page.evaluate(key => JSON.parse(localStorage.getItem(key) ?? '{}'), preferences);
/** Settings › Project folders › Sidebar layout. */
async function chooseLayout(label) {
  await page.getByRole('button', { name: '界面与连接设置', exact: true }).click();
  const settings = page.getByRole('region', { name: '设置', exact: true });
  await settings.locator('nav').getByRole('button', { name: '侧栏与页签', exact: true }).click();
  await settings.getByLabel('侧栏显示方式', { exact: true }).selectOption({ label });
  await settings.getByRole('button', { name: '关闭设置', exact: true }).click();
  await settings.waitFor({ state: 'detached' });
}
/** The question comes, separate already picked, and stays through Esc; answered with `layout`. */
async function answer(layout) {
  await prompt().waitFor({ timeout: 30000 });
  assert.equal(await prompt().locator('input[value="separate"]').isChecked(), true, 'separate is picked at first');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
  assert.equal(await prompt().count(), 1, 'Esc does not answer it');
  assert.equal(await page.locator('dialog.update-prompt').count(), 0, 'nothing else comes up over it');
  if (layout === 'merged') await prompt().locator('.layout-choice[data-layout="merged"]').click();
  assert.equal(await prompt().locator(`input[value="${layout}"]`).isChecked(), true);
  await prompt().getByRole('button', { name: '确定', exact: true }).click();
  await prompt().waitFor({ state: 'detached' });
  await page.waitForFunction(([key, layout]) => JSON.parse(localStorage.getItem(key) ?? '{}').sidebarLayout === layout, [preferences, layout]);
}

const { appCodex, appClaudeA, appAgy, appClaudeB, libAgy, libClaude, libCodex } = chats;
const appRow = () => page.locator('.sidebar-tree .workspace-row[data-workspace-id="cc-app"]');
const libRow = () => page.locator('.sidebar-tree .workspace-row[data-workspace-id="cc-lib"]');
try {
  const merged = path.join(root, 'profile-merged'), separate = path.join(root, 'profile-separate');
  for (const profile of [merged, separate]) {
    await mkdir(profile, { recursive: true });
    await writeFile(path.join(profile, 'workspaces.json'), JSON.stringify(folders));
  }

  step('a fresh profile asks first; merged: one row per directory, the three CLIs newest first, each with its mark');
  await launch(merged);
  await answer('merged');
  await page.locator('.hs-view[data-view="all"][aria-checked="true"]').waitFor();
  assert.equal(await page.locator('.hs-view').count(), 4, '4-state harness switcher: all + 3 CLIs');
  assert.equal(await page.locator('.hs-view[aria-checked="true"] .hs-label').innerText(), '全部');
  await row(appAgy.id).waitFor({ timeout: 30000 });
  await row(appCodex.id).waitFor();
  await row(appClaudeA.id).waitFor();
  assert.deepEqual(await folderRows(), ['cc-app ag-app cx-app', 'cc-lib ag-lib'], 'a row per directory, trailing slash aside');
  assert.deepEqual(await page.locator('.sidebar-tree .workspace-row[data-workspace-id="cc-app"]').getAttribute('data-agents'), 'claude agy codex');
  assert.deepEqual(await listed('[role="group"][aria-label="app 的会话"]'),
    [['codex', appCodex.id], ['claude', appClaudeA.id], ['agy', appAgy.id], ['claude', appClaudeB.id]], 'newest first, whichever CLI');
  for (const [chat, name] of [[appCodex, 'Codex'], [appAgy, 'Antigravity'], [appClaudeA, 'Claude Code']]) {
    assert.match(await row(chat.id).getAttribute('aria-label'), new RegExp(`^${chat.title}，${name}`), 'the CLI named for screen readers');
    assert.equal(await row(chat.id).locator('img.session-agent-mark').getAttribute('alt'), '');
  }
  // The mark sits after the knot (the row's ::before on the line) and before the title.
  const geometry = await row(appCodex.id).evaluate(button => {
    const mark = button.querySelector('.session-agent-mark').getBoundingClientRect(), title = button.querySelector('.session-title').getBoundingClientRect();
    const knot = getComputedStyle(button, '::before'), wrap = button.parentElement.getBoundingClientRect();
    return { knot: wrap.left + parseFloat(knot.left) + parseFloat(knot.width), mark: mark.left, markEnd: mark.right, title: title.left };
  });
  assert.ok(geometry.knot < geometry.mark && geometry.markEnd <= geometry.title, JSON.stringify(geometry));

  step('the list across projects has every CLI\'s conversations, newest first');
  await libRow().getByRole('button', { name: '展开 lib', exact: true }).click();
  await row(libAgy.id).waitFor();
  await page.getByRole('button', { name: '对话排序', exact: true }).click();
  await page.getByRole('menuitem', { name: '最近更新', exact: true }).click();
  await page.locator('.sidebar-tree[data-sidebar-sort="recent"]').waitFor();
  assert.deepEqual(await listed('[data-sort-group="recent"]'), [['codex', appCodex.id], ['claude', appClaudeA.id], ['agy', libAgy.id],
    ['agy', appAgy.id], ['claude', libClaude.id], ['claude', appClaudeB.id]]);
  await page.getByRole('button', { name: '对话排序', exact: true }).click();
  await page.getByRole('menuitem', { name: '按项目', exact: true }).click();
  await page.locator('.sidebar-tree[data-sidebar-sort="projects"]').waitFor();
  await close();

  step('answered: a restart does not ask, and the sidebar is still merged');
  await launch(merged);
  await row(appCodex.id).waitFor({ timeout: 30000 });
  await page.waitForTimeout(1000);
  assert.equal(await prompt().count(), 0, 'not asked again');
  assert.equal(await page.locator('.hs-view[data-view="all"][aria-checked="true"]').count(), 1);

  step('single click on a merged folder row expands/collapses all its members; double click opens a new chat');
  const libGroup = page.getByRole('group', { name: 'lib 的会话', exact: true });
  const libOpenBefore = await libRow().locator('.workspace-select').getAttribute('aria-expanded') === 'true';
  await libRow().locator('.workspace-select').click();
  if (libOpenBefore) await libGroup.waitFor({ state: 'detached' }); else await libGroup.waitFor();
  assert.equal(await page.locator('.draft-cli').count(), 0, 'single click only toggles the merged folder');
  await libRow().locator('.workspace-select').click();
  if (libOpenBefore) await libGroup.waitFor(); else await libGroup.waitFor({ state: 'detached' });

  step('a new chat: the CLI last used; its draft goes to a CLI the row has no folder for, which adds it, the text with it');
  await libRow().locator('.workspace-select').dblclick();
  const switcher = page.locator('.draft-cli [role="radiogroup"]');
  await switcher.waitFor();
  const started = await page.evaluate(() => window.desktop.listWorkspaces());
  const draftCli = await switcher.locator('[aria-checked="true"]').getAttribute('data-agent');
  assert.ok(['claude', 'agy'].includes(draftCli), `one of lib's folders: ${draftCli}`);
  const input = page.locator('form.composer textarea');
  await input.fill('带到 Codex 的草稿');
  await switcher.locator('[data-agent="codex"]').click();
  await switcher.locator('[data-agent="codex"][aria-checked="true"]').waitFor();
  const after = await page.evaluate(() => window.desktop.listWorkspaces());
  const added = after.filter(folder => !started.some(item => item.id === folder.id));
  assert.equal(added.length, 1, JSON.stringify(added));
  assert.deepEqual([added[0].agent, added[0].cwd, added[0].name, added[0].kind], ['codex', lib, 'lib', 'local']);
  assert.equal(await input.inputValue(), '带到 Codex 的草稿', 'the typed text goes with it');
  assert.equal((await stored()).sidebarAgent, 'codex', 'the CLI last used');
  await page.waitForFunction(id => document.querySelector('.sidebar-tree .workspace-row[data-workspace-id="cc-lib"]')?.dataset.folderMembers === `cc-lib ag-lib ${id}`, added[0].id);
  assert.deepEqual(await folderRows(), ['cc-app ag-app cx-app', `cc-lib ag-lib ${added[0].id}`], 'still one row for lib');

  step('the added folder\'s note is its own line, with its mark; scanning it lists its conversation in the row');
  const note = libGroup.locator('.tree-note-scan[data-agent="codex"]');
  await note.waitFor();
  assert.match(await note.innerText(), /^Codex：/);
  assert.equal(await note.locator('img.tree-note-mark').count(), 1);
  assert.equal(await libGroup.locator('.tree-note-scan').count(), 1, 'only the Codex folder is unscanned');
  await note.getByRole('button', { name: '扫描所有对话', exact: true }).click();
  await row(libCodex.id).waitFor({ timeout: 30000 });
  assert.deepEqual((await listed('[role="group"][aria-label="lib 的会话"]')).slice(0, 2), [['codex', libCodex.id], ['agy', libAgy.id]]);

  step('the next new chat starts with that CLI; "edit" opens its folder');
  await appRow().hover();
  await appRow().getByRole('button', { name: '在 app 新建对话', exact: true }).click();
  await switcher.locator('[data-agent="codex"][aria-checked="true"]').waitFor();
  assert.equal((await stored()).panes.primary.workspaceId, 'cx-app');
  await appRow().getByRole('button', { name: '编辑 app', exact: true }).click();
  const editing = page.locator('dialog.workspace-modal[open]');
  assert.equal(await editing.locator('[data-folder-agent]').getAttribute('data-folder-agent'), 'codex');
  await editing.getByRole('button', { name: '取消', exact: true }).click();
  await editing.waitFor({ state: 'detached' });

  step('"add folder" on a machine: a folder per CLI checked (the installed ones at first), one row');
  await page.getByRole('button', { name: '在 本地 添加项目文件夹', exact: true }).click();
  const adding = page.locator('dialog.workspace-modal[open]');
  assert.equal(await adding.locator('[data-folder-agent]').count(), 0);
  const checks = adding.locator('.folder-cli-option input');
  assert.deepEqual(await checks.evaluateAll(boxes => boxes.map(box => box.checked)), [true, true, true], 'the stand-ins are installed');
  await adding.locator('.folder-cli-option[data-agent="agy"] input').uncheck();
  await adding.getByLabel('工作目录').fill(extra);
  await adding.getByRole('button', { name: '添加目录', exact: true }).click();
  await adding.waitFor({ state: 'detached' });
  const extras = (await page.evaluate(() => window.desktop.listWorkspaces())).filter(folder => folder.cwd === extra);
  assert.deepEqual(extras.map(folder => folder.agent ?? 'claude').sort(), ['claude', 'codex']);
  await page.waitForFunction(() => document.querySelectorAll('.sidebar-tree .workspace-row[data-workspace-id]').length === 3);
  assert.equal((await folderRows()).at(-1).split(' ').length, 2, 'the two as one row');

  step('back to separate in Settings: a view per CLI again, each with its own folders and no marks');
  await chooseLayout('按 CLI 分开');
  await page.locator('.hs-view[data-view="all"][aria-checked="false"]').waitFor();
  assert.equal(await page.locator('.hs-view[data-view="all"][aria-checked="true"]').count(), 0);
  assert.equal(await page.locator('.sidebar-tree .session-agent-mark').count(), 0);
  const ids = cli => (cli === 'claude' ? ['cc-app', 'cc-lib'] : cli === 'agy' ? ['ag-app', 'ag-lib'] : ['cx-app', added[0].id])
    .concat(extras.filter(folder => (folder.agent ?? 'claude') === cli).map(folder => folder.id));
  for (const [name, cli] of [['Claude Code', 'claude'], ['Antigravity', 'agy'], ['Codex', 'codex']]) {
    const tab = page.locator(`.hs-view[data-view="${cli}"]`);
    if (await tab.getAttribute('aria-checked') !== 'true') await tab.click();
    await page.waitForFunction(view => document.querySelector('.hs-view[aria-checked="true"]')?.getAttribute('data-view') === view, cli);
    await page.waitForFunction(count => document.querySelectorAll('.sidebar-tree .workspace-row[data-workspace-id]').length === count, ids(cli).length);
    assert.deepEqual(await folderRows(), ids(cli), `${name}'s own folders`);
    assert.equal(await page.locator('.sidebar-tree [data-folder-members]').count(), 0);
  }
  await close();

  step('a profile from before the choice (preferences without it) is asked too, and keeps its other preferences');
  await launch(separate);
  await prompt().waitFor({ timeout: 30000 });
  // What an older version saved; written once the launch's own saves are over (the newest conversation opened behind
  // the question), and checked to have stayed.
  await page.locator('.sidebar-tree .session-row[aria-current="page"]').waitFor({ timeout: 30000 });
  const old = { theme: 'dark', sidebarSort: 'recent', sidebarAgent: 'agy', sidebarOpen: true };
  for (let attempt = 0; ; attempt++) {
    await page.evaluate(([key, old]) => localStorage.setItem(key, JSON.stringify(old)), [preferences, old]);
    await page.waitForTimeout(1500);
    if (JSON.stringify(await stored()) === JSON.stringify(old)) break;
    assert.ok(attempt < 5, 'the old preferences stay written');
  }
  await close();
  await launch(separate);
  await answer('separate');
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'dark');
  await page.locator('.sidebar-tree[data-sidebar-sort="recent"]').waitFor();
  assert.equal(await page.locator('.hs-view:not([data-view="all"])[aria-checked="true"]').count(), 1, 'separate: a CLI view active');
  assert.equal(await page.locator('.hs-view[data-view="all"][aria-checked="true"]').count(), 0);
  await row(appClaudeA.id).or(row(appAgy.id)).first().waitFor({ timeout: 30000 });
  assert.equal(await page.locator('.sidebar-tree .session-agent-mark').count(), 0);
  const tab = (await page.locator('.hs-view[aria-checked="true"]').getAttribute('data-view'));
  const own = { claude: [appClaudeA, libClaude, appClaudeB], agy: [libAgy, appAgy], codex: [appCodex] }[tab].map(chat => chat.id).sort();
  await page.waitForFunction(count => document.querySelectorAll('.sidebar-tree .session-row').length === count, own.length);
  assert.deepEqual((await listed('.sidebar-tree')).map(([, id]) => id).sort(), own, `only ${tab}'s conversations`);
  await close();

  step('answered: the next launch does not ask');
  await launch(separate);
  await page.locator('.hs-view:not([data-view="all"])[aria-checked="true"]').waitFor();
  await page.locator('.sidebar-tree .session-row').first().waitFor({ timeout: 30000 });
  await page.waitForTimeout(1000);
  assert.equal(await prompt().count(), 0);
  assert.equal((await stored()).sidebarLayout, 'separate');
  console.log('merged-sidebar-e2e passed');
} catch (error) {
  failed = true;
  await page?.screenshot({ path: path.join(root, 'failure.png') }).catch(() => {});
  console.error(`FAILED (screenshot and diagnostics under ${root})`);
  throw error;
} finally {
  await close();
  privateServer.killAll();
  if (!failed && !process.env.KEEP_MERGED_E2E) await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
}
