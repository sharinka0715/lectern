// Offline Electron and mock-Claude coverage of a new chat's launch options: starting with full access from the draft
// (the consent card declined and accepted, a refusal as root and the mode turned off by settings, each with the way on
// a resume with full access has), and the settings file dialog's list of files applied before.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron, resizeWindow } from './fixtures/electron.mjs';
import { createPrivateTmux } from './fixtures/private-tmux.mjs';
import { sel, ui, writeWorkspaces } from './cc-matrix/app.mjs';

const root = await realpath(await mkdtemp(path.join(tmpdir(), 'lectern-launch-')));
const profile = path.join(root, 'profile'), config = path.join(root, 'claude'), cwd = path.join(root, 'project');
const home = path.join(root, 'home'), bin = path.join(home, '.local', 'bin');
const env = { ...process.env, HOME: home, TMPDIR: root, CLAUDE_CONFIG_DIR: config, LECTERN_SETTINGS_FIXTURE: '1', LECTERN_DIAGNOSTIC_CONTENT: '0' };
delete env.LECTERN_DEV_URL; delete env.ELECTRON_RUN_AS_NODE;
const privateServer = createPrivateTmux(root, { env });
const tmux = (...args) => {
  try { return privateServer.tmux(...args); }
  catch (error) { if (error.status === 1) return ''; throw error; }
};
const project = { id: 'launch-fixture', name: '启动选项', cwd };
const shots = path.resolve('test-results', 'launch-options');
const FLAG = '--dangerously-skip-permissions';
let app, page, chat;

const screenshot = name => page.screenshot({ path: path.join(shots, `${name}.png`), animations: 'disabled' });
const launches = async () => (await readFile(path.join(config, 'launches.jsonl'), 'utf8').catch(() => '')).trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
/** What the mock does when started with full access (scripts/mock-claude.mjs). */
const bypassBehavior = value => writeFile(path.join(config, 'bypass.json'), JSON.stringify(value));
const panes = () => tmux('list-panes', '-a', '-F', '#{pane_id}').split('\n').filter(Boolean);
const launchMode = () => page.locator('[data-setting-kind="launch"]').getAttribute('data-launch-mode');
const banner = text => page.locator('.error-banner', { hasText: text });

async function draft() {
  await chat.openDraft(project.name);
  await page.waitForFunction(() => document.querySelector('[data-draft-settings]')?.dataset.draftSettings === 'ready');
}
async function chooseLaunch(mode) {
  await page.locator('[data-setting-kind="launch"]').click();
  const menu = page.locator('[data-setting-menu="launch"]');
  await menu.waitFor();
  await menu.locator(`[data-option-value="${mode}"]`).click();
  await menu.waitFor({ state: 'detached' });
  assert.equal(await launchMode(), mode);
}
async function closeChat() {
  await page.getByRole('button', { name: '关闭当前对话', exact: true }).click();
  await page.locator('dialog.confirm-action[open] button[type="submit"]').click();
  await page.locator('.resume-bar').getByRole('button', { name: '续接会话' }).waitFor();
}
/** The mode badge under the input box (data-execution-mode). */
async function waitMode(mode) {
  await page.waitForFunction(wanted => document.querySelector('.session-execution-mode')?.getAttribute('data-execution-mode') === wanted, mode, { timeout: 30_000 });
}

try {
  await Promise.all([profile, cwd, bin, shots, config].map(dir => mkdir(dir, { recursive: true })));
  const mock = path.join(root, 'claude-code', 'cli.js');
  await mkdir(path.dirname(mock));
  await symlink(path.resolve('scripts/mock-claude.mjs'), mock);
  const quote = value => "'" + value.replaceAll("'", "'\"'\"'") + "'";
  await writeFile(path.join(bin, 'claude'), `#!/bin/sh\ncase "$1" in --version) echo "2.1.352 (Claude Code)"; exit 0;; auth) exit 0;; esac\nexec ${quote(process.execPath)} ${quote(mock)} --fixture-config "$CLAUDE_CONFIG_DIR" "$@"\n`, { mode: 0o700 });
  await writeWorkspaces({ profile }, [project]);
  app = await _electron.launch({ args: ['.', '--disable-background-networking'], env: { ...privateServer.env, LECTERN_LOCALE: 'zh-CN', LECTERN_USER_DATA: profile }, timeout: 60_000 });
  page = await app.firstWindow();
  page.setDefaultTimeout(20_000);
  await resizeWindow(app, page, 1400, 900);
  chat = ui(page, { tmux });

  console.log('新建对话：默认普通启动，可选完全放行');
  await draft();
  assert.equal(await launchMode(), 'normal');
  await page.locator('[data-setting-kind="launch"]').click();
  await page.locator('[data-setting-menu="launch"] [data-option-value="bypass"]').waitFor();
  await screenshot('zh-01-launch-menu');
  await page.locator('[data-setting-menu="launch"] [data-option-value="bypass"]').click();
  assert.equal(await launchMode(), 'bypass');

  console.log('首次确认框：拒绝后回到草稿，横幅给出「普通启动」');
  await bypassBehavior({ consent: true });
  await chat.send('完全放行 第一次');
  const consent = page.locator('.directory-trust-card[data-directory-trust-kind="bypass"]:not([data-leaving])');
  await consent.waitFor({ timeout: 30_000 });
  assert.match(await consent.innerText(), /新对话不会启动/, 'the card says what declining leaves for a new chat');
  await screenshot('zh-02-consent');
  assert.ok((await launches()).at(-1).args.includes(FLAG));
  await consent.locator('[data-trust-decision="exit"]').click();
  await banner('没有接受完全放行模式').waitFor();
  assert.equal(await page.locator(sel.composer).inputValue(), '完全放行 第一次', 'the message is back in the draft');
  assert.equal(await launchMode(), 'bypass', 'the draft keeps its choices');
  await banner('没有接受完全放行模式').getByRole('button', { name: '普通启动', exact: true }).click();
  await chat.waitUser('完全放行 第一次');
  assert.ok(!(await launches()).at(-1).args.includes(FLAG), 'a usual start');
  await waitMode('default');
  await closeChat();

  console.log('下一次新建仍默认普通启动；接受确认后以完全放行运行');
  await draft();
  assert.equal(await launchMode(), 'normal', 'never kept as a default');
  await chooseLaunch('bypass');
  await chat.send('完全放行 接受');
  await consent.waitFor({ timeout: 30_000 });
  await consent.locator('[data-trust-decision="trust"]').click();
  await chat.waitUser('完全放行 接受');
  await waitMode('bypassPermissions');
  assert.ok((await launches()).at(-1).args.includes(FLAG));
  assert.match(await page.locator('.session-execution-mode').innerText(), /完全放行/);
  await chat.waitReply('已收到你的消息：完全放行 接受');
  await screenshot('zh-03-running-bypass');
  await closeChat();

  console.log('以 root 身份被拒：回到草稿，横幅说明原因并给出「普通启动」');
  await bypassBehavior({ refuse: true });
  await draft();
  await chooseLaunch('bypass');
  const before = panes().length;
  await chat.send('完全放行 root');
  await banner('不允许以 root 身份使用完全放行').waitFor({ timeout: 30_000 });
  assert.match(await banner('不允许以 root 身份使用完全放行').innerText(), /新对话没有启动/);
  assert.equal(await page.locator(sel.composer).inputValue(), '完全放行 root');
  assert.equal(panes().length, before, 'no pane is left behind');
  await screenshot('zh-04-root-refused');
  await banner('不允许以 root 身份使用完全放行').getByRole('button', { name: '普通启动', exact: true }).click();
  await chat.waitUser('完全放行 root');
  assert.ok(!(await launches()).at(-1).args.includes(FLAG));
  await waitMode('default');
  await draft();
  assert.equal(await launchMode(), 'normal', 'the usual start dropped the choice');

  console.log('被设置关闭：以其他模式启动并提示');
  await bypassBehavior({ disabled: true });
  await chooseLaunch('bypass');
  await chat.send('完全放行 关闭');
  await chat.waitUser('完全放行 关闭');
  const notice = page.locator('.notice-banner.bypass-notice');
  await notice.waitFor({ timeout: 30_000 });
  assert.match(await notice.innerText(), /完全放行已被 Claude Code 的设置关闭.*这次以「手动」模式启动/u);
  await waitMode('default');
  await notice.getByRole('button').click();
  await notice.waitFor({ state: 'detached' });
  await bypassBehavior({});

  console.log('配置文件：应用过的出现在下拉列表里，可选中、可删除，失效的照常报错');
  const files = Object.fromEntries(['a', 'b', 'gone'].map(name => [name, path.join(home, `${name}.json`)]));
  for (const [name, file] of Object.entries(files)) await writeFile(file, JSON.stringify({ env: { [`EXAMPLE_${name.toUpperCase()}`]: name } }));
  await draft();
  const editor = page.locator('[data-setting-menu="file"]');
  const field = editor.getByRole('textbox', { name: '自定义 Claude 配置文件路径（JSON 格式）' });
  const recent = editor.locator('.settings-file-recent');
  const listed = () => recent.locator('[data-recent-file]').evaluateAll(rows => rows.map(row => row.getAttribute('data-recent-file')));
  const open = async () => {
    await page.locator('[data-setting-kind="file"]').click();
    await editor.waitFor();
  };
  const applyFile = async file => {
    await open();
    await field.fill(file);
    await editor.getByRole('button', { name: '应用', exact: true }).click();
    await page.locator('[data-setting-kind="file"]').getByText(path.basename(file)).waitFor();
    await editor.getByRole('button', { name: '关闭设置菜单' }).click();
  };
  await open();
  assert.equal(await editor.locator('.settings-file-recent-toggle').count(), 0, 'nothing applied before: no list');
  await editor.getByRole('button', { name: '关闭设置菜单' }).click();
  for (const file of [files.a, files.b, files.gone]) await applyFile(file);
  await open();
  await editor.locator('.settings-file-recent-toggle').click();
  await recent.waitFor();
  assert.deepEqual(await listed(), [files.gone, files.b, files.a], 'newest first');
  await screenshot('zh-05-settings-recent');
  // Gone from the machine since it was applied: still listed, its pick checked as usual (below).
  await rm(files.gone);
  await recent.locator(`[data-recent-file="${files.a}"] .settings-file-recent-pick`).click();
  assert.equal(await field.inputValue(), files.a);
  await editor.getByText('配置文件格式有效。', { exact: true }).waitFor();
  await editor.getByRole('button', { name: '应用', exact: true }).click();
  await page.locator('[data-setting-kind="file"]').getByText('a.json').waitFor();
  await editor.getByRole('button', { name: '关闭设置菜单' }).click();
  await open();
  await editor.locator('.settings-file-recent-toggle').click();
  assert.deepEqual(await listed(), [files.a, files.gone, files.b], 'applied again: first');
  // A file that is gone is picked like a typed path: the usual error.
  await recent.locator(`[data-recent-file="${files.gone}"] .settings-file-recent-pick`).click();
  await editor.getByRole('alert').filter({ hasText: '配置文件不存在。' }).waitFor();
  await editor.locator('.settings-file-recent-toggle').click();
  await recent.locator(`[data-recent-file="${files.b}"]`).getByRole('button', { name: `从列表中删除 ${files.b}` }).click();
  await page.waitForFunction(file => !document.querySelector(`[data-recent-file="${CSS.escape(file)}"]`), files.b);
  assert.deepEqual(await listed(), [files.a, files.gone]);
  await editor.getByRole('button', { name: '关闭设置菜单' }).click();
  const saved = JSON.parse(await readFile(path.join(profile, 'conversation-settings.json'), 'utf8'));
  assert.deepEqual(Object.values(saved.recentSettingsFiles), [[files.a, files.gone]], 'paths only, this machine and CLI');

  console.log('全局设置：按 CLI 设置默认启动方式，按机器与 CLI 设置默认配置文件');
  await page.getByRole('button', { name: '界面与连接设置' }).click();
  const prefsPane = page.getByRole('region', { name: '设置', exact: true });
  await prefsPane.locator('nav').getByRole('button', { name: '会话与 CLI', exact: true }).click();
  const modeSelect = cli => prefsPane.locator(`[data-default-launch-mode="${cli}"] select`);
  for (const cli of ['claude', 'agy', 'codex']) assert.equal(await modeSelect(cli).inputValue(), 'normal');
  await modeSelect('claude').selectOption('bypass');
  assert.equal(await modeSelect('agy').inputValue(), 'normal', 'per-CLI launch defaults stay independent');
  const localForm = prefsPane.locator('[data-default-files-machine="local"]');
  const claudeFileRow = localForm.locator('[data-default-file-cli="claude"]');
  await claudeFileRow.locator('input').fill('relative.json');
  await localForm.getByRole('button', { name: '保存', exact: true }).click();
  await claudeFileRow.getByRole('alert').waitFor();
  await claudeFileRow.locator('.settings-file-recent-toggle').click();
  await claudeFileRow.locator(`[data-recent-file="${files.a}"] .settings-file-recent-pick`).click();
  await localForm.getByRole('button', { name: '保存', exact: true }).click();
  await localForm.locator('.pref-default-files-saved').waitFor();
  await screenshot('zh-06-session-defaults');
  await prefsPane.getByRole('button', { name: '关闭设置', exact: true }).click();
  const savedDefaults = JSON.parse(await readFile(path.join(profile, 'conversation-settings.json'), 'utf8'));
  assert.equal(savedDefaults.defaultSettingsFiles[0].files.claude, files.a);

  console.log('当次草稿手动覆盖默认，发送后下一次新建恢复默认，历史续接不受影响');
  await chooseLaunch('normal');
  await open();
  await editor.getByRole('button', { name: '清除', exact: true }).click();
  await page.locator('[data-setting-kind="file"]').getByText('默认配置').waitFor();
  await editor.getByRole('button', { name: '关闭设置菜单' }).click();
  await chat.send('覆盖全局默认');
  await chat.waitUser('覆盖全局默认');
  let last = (await launches()).at(-1);
  assert.ok(!last.args.includes(FLAG), 'per-draft override starts normally');
  assert.equal(last.settings?.env?.EXAMPLE_A, undefined, 'per-draft clear skips default settings file');
  await closeChat();
  await page.locator('.resume-bar').getByRole('button', { name: '续接会话' }).click();
  await page.waitForFunction(() => !document.querySelector('.resume-bar'));
  assert.ok(!(await launches()).at(-1).args.includes(FLAG), 'resuming a saved chat keeps its own mode');
  await closeChat();

  await draft();
  assert.equal(await launchMode(), 'bypass', 'new chat picks up the per-CLI default launch mode');
  await page.locator('[data-setting-kind="file"]').getByText('a.json').waitFor();
  await chat.send('套用全局默认');
  await chat.waitUser('套用全局默认');
  last = (await launches()).at(-1);
  assert.ok(last.args.includes(FLAG), 'new chat launched with default full access');
  assert.equal(last.settings?.env?.EXAMPLE_A, 'a', 'new chat launched with machine+CLI default settings file');
  await closeChat();

  await page.getByRole('button', { name: '界面与连接设置' }).click();
  await prefsPane.locator('nav').getByRole('button', { name: '会话与 CLI', exact: true }).click();
  const modeCard = prefsPane.locator('[data-setting-id="defaultLaunchMode"]');
  await modeCard.hover();
  await modeCard.getByRole('button', { name: '恢复默认', exact: true }).click();
  assert.equal(await modeSelect('claude').inputValue(), 'normal');
  await claudeFileRow.locator('input').fill('');
  await localForm.getByRole('button', { name: '保存', exact: true }).click();
  await localForm.locator('.pref-default-files-saved').waitFor();
  await prefsPane.getByRole('button', { name: '关闭设置', exact: true }).click();
  await draft();
  assert.equal(await launchMode(), 'normal');
  await page.locator('[data-setting-kind="file"]').getByText('默认配置').waitFor();

  console.log('PASS: launch options (full access for a new chat, settings files used before, global defaults)');
} finally {
  await app?.close();
  privateServer.cleanup();
  await rm(root, { recursive: true, force: true });
}
