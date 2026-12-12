// npm run build && node scripts/codex-reads-e2e.mjs [packaged-executable]
// Codex CLI reads and activity: a saved conversation forked after a rewind (its file 3 turns, the rewind's 2, the rest in
// a .jsonl.zst, scripts/codex-matrix/big-history.mjs) opens with Claude Code's first screen of 24 turns across the
// files, reads back to its start, and leaves no decompressed copy on the machine; then, live (the installed codex in a
// sandbox against the loopback fake, a private tmux): a background command whose cell printed no session id shows that
// id and its last lines while it runs; a subagent that ended while the chat was idle gives its answer to its card with
// the next turn; a subagent interrupt_agent stopped still shows stopped once the chat is closed. No real model request;
// nothing reads the real ~/.codex. No step's conversation names another CLI.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron, resizeWindow } from './fixtures/electron.mjs';
import { createPrivateTmux } from './fixtures/private-tmux.mjs';
import { cliMentions } from './fixtures/agent-wording.mjs';
import { showAgentView } from './fixtures/agent-view.mjs';
import { CODE_MODEL, MODELS, startFakeCodex } from './codex-matrix/fake-codex.mjs';
import { codexSandbox, findCodex, stopCodexServer } from './codex-matrix/sandbox.mjs';
import { bigPrompt, writeBigHistory } from './codex-matrix/big-history.mjs';

const codex = findCodex();
if (!codex || process.platform === 'win32') { console.log('SKIP codex-reads-e2e: codex is not installed'); process.exit(0); }
const js = input => ({ custom: 'exec', input });
const spawn = (task, message) => ({ namespace: 'collaboration', name: 'spawn_agent', args: { task_name: task, message, fork_turns: 'none' } });
const plans = {
  quiet: [{ text: 'Starting it.', phase: 'commentary', calls: [js('await tools.exec_command({cmd: "for i in $(seq 1 14); do echo quiet-$i; sleep 1; done", yield_time_ms: 400});')] },
    { text: 'Quiet left.', phase: 'final_answer' }],
  bgagent: [{ text: 'Spawning.', phase: 'commentary', calls: [spawn('helper', 'Slow task. cx:slowchild')] }, { text: 'Spawned it.', phase: 'final_answer' }],
  slowchild: [{ gate: 'child', text: 'Child result text.', phase: 'final_answer' }],
  interrupt: [{ calls: [spawn('victim', 'Hang. cx:hangchild')] }, { calls: [{ namespace: 'collaboration', name: 'interrupt_agent', args: { target: '/root/victim' } }] },
    { text: 'Interrupted it.', phase: 'final_answer' }],
  hangchild: [{ gate: 'never', text: 'never' }],
};
const root = await realpath(await mkdtemp(path.join(process.platform === 'darwin' ? '/tmp' : tmpdir(), 'lectern-codex-reads-')));
const fake = await startFakeCodex({ plans, models: MODELS });
await mkdir(path.join(root, 'sandbox'));
const sandbox = codexSandbox({ fake, binary: codex, root: path.join(root, 'sandbox'), model: CODE_MODEL });
const privateServer = createPrivateTmux(path.join(root, 'tmux'));
const profile = path.join(root, 'profile');
// Where the target (this machine) keeps decompressed .zst copies (src/codex/read.ts ZST_COPIES): the app's TMPDIR.
const copies = path.join(sandbox.env.TMPDIR ?? tmpdir(), `lectern-codex-${process.getuid()}`);
let app;
const step = name => console.log(`STEP ${name}`);
try {
  await mkdir(profile, { recursive: true });
  await mkdir(path.join(sandbox.home, '.local', 'bin'), { recursive: true });
  await symlink(codex, path.join(sandbox.home, '.local', 'bin', 'codex'));
  await writeFile(path.join(profile, 'workspaces.json'), JSON.stringify([{ id: 'cx', name: 'cx 项目', kind: 'local', cwd: sandbox.work, agent: 'codex' }]));
  // Saved before any codex runs here (no state database yet: the threads are listed from the rollouts' first lines).
  const history = writeBigHistory({ codexHome: sandbox.codexHome, thread: '01a26aff-0000-7000-8000-0000000000d1', cwd: sandbox.work, turns: 80,
    imageEvery: 20, imageBytes: 60_000, rewindAt: 77, fork: true, zst: true, start: Date.now() - 3_600_000 });
  assert.equal(history.shown.length, 83);
  const host = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(?:OPENAI_|CODEX_|AZURE_OPENAI_|TMUX$|TMUX_PANE$|SSL_CERT_)/.test(key)));
  const env = { ...host, ...privateServer.env, ...sandbox.env, LECTERN_LOCALE: 'zh-CN', LECTERN_USER_DATA: profile, LECTERN_DIAGNOSTIC_CONTENT: '0',
    LECTERN_LOG_DIR: path.join(root, 'diagnostics') };
  delete env.LECTERN_DEV_URL; delete env.ELECTRON_RUN_AS_NODE;
  const exe = process.argv[2];
  app = await _electron.launch({ args: [...(exe ? [] : ['.']), ...(process.platform === 'darwin' ? ['--use-mock-keychain'] : [])], ...(exe && { executablePath: path.resolve(exe) }), env });
  const page = await app.firstWindow();
  page.setDefaultTimeout(30000);
  await resizeWindow(app, page, 1400, 900).catch(() => {});
  await showAgentView(page, 'Codex');
  const input = page.locator('form.composer textarea');
  const ready = (timeout = 30000) => page.waitForFunction(() => { const el = document.querySelector('form.composer textarea'); return el && !el.matches(':disabled, [aria-disabled="true"]'); }, null, { timeout });
  const waitReply = (needle, timeout = 30000) => page.waitForFunction(text => [...document.querySelectorAll('article.message-assistant:not([data-leaving])')].some(el => el.innerText.includes(text)), needle, { timeout });
  const send = async text => { await ready(); await input.fill(text); await page.locator('form.composer .send-button').click(); };
  const prompts = () => page.evaluate(() => [...document.querySelectorAll('.desk-pane[data-view="primary"] article.message-user:not([data-leaving])')].map(el => el.innerText.trim()));
  const tmux = (...args) => { try { return privateServer.tmux(...args); } catch { return ''; } };
  const ownWords = async where => assert.deepEqual(await cliMentions(page, ['Claude', 'Antigravity']), [], `no other CLI named in the Codex conversation (${where})`);
  const openCard = async () => { if (!await page.locator('.activity-float').isVisible()) await page.locator('.activity-float-pill').click(); };
  const section = title => page.locator('.activity-float-section').filter({ has: page.locator('.activity-float-title', { hasText: title }) });
  /** The activity card of `text` in the section `title`, open (its facts and result shown). */
  const card = async (title, text, state) => {
    await openCard();
    const where = section(title);
    await where.waitFor({ timeout: 20000 });
    const found = page.locator(`article.activity-card${state ? `[data-activity-state="${state}"]` : ''}`, { hasText: text }).first();
    if (await where.locator('.activity-float-toggle').getAttribute('aria-expanded') === 'false') await where.locator('.activity-float-toggle').click();
    await found.waitFor({ timeout: 20000 });
    if (await found.locator('.activity-card-heading').getAttribute('aria-expanded') !== 'true') await found.locator('.activity-card-heading').click();
    return found;
  };
  const dump = async error => {
    console.error('FAILED', error?.message ?? error);
    const id = tmux('list-panes', '-a', '-F', '#{pane_id} #{session_name}').split('\n').find(line => / lectern-codex-/.test(line))?.split(' ')[0];
    console.error('PANE\n' + (id ? tmux('capture-pane', '-p', '-t', id) : '(none)').split('\n').filter(l => l.trim()).slice(-24).join('\n'));
    console.error('UI', JSON.stringify(await page.evaluate(() => ({ prompts: document.querySelectorAll('article.message-user').length,
      cards: [...document.querySelectorAll('article.activity-card')].map(el => `${el.getAttribute('data-activity-state')} ${el.innerText.slice(0, 80)}`) })).catch(() => ({}))));
    await page.screenshot({ path: path.join(root, 'failure.png') }).catch(() => {});
  };
  const numbers = texts => texts.map(text => Number(/问题 (\d+)：/u.exec(text)?.[1] ?? -1));
  try {
    step('a fork of a rewound conversation opens with 24 turns: its own 3, the rewind\'s 2 and 19 from the .zst before them');
    const row = page.locator(`.session-row[data-session-id="${history.fork}"]`);
    await row.waitFor({ timeout: 30000 });
    await row.click();
    await waitReply('回复 82');
    await page.waitForFunction(count => document.querySelectorAll('.desk-pane[data-view="primary"] article.message-user:not([data-leaving])').length >= count, 24, { timeout: 20000 });
    const wanted = numbers(history.shown.slice(-24));
    assert.deepEqual(numbers(await prompts()), wanted, 'the last 24 turns of the whole history, in order');
    assert.ok(numbers(await prompts()).every(n => n !== -1) && !(await prompts()).some(text => text.includes('被回退的问题')), 'not the branch the rewind left');
    // The 19 from the .zst came through one decompressed copy on this machine, in a directory of the user's own.
    assert.ok(existsSync(copies), 'a private copy while the .zst is read');
    await ownWords('the first screen across files');

    step('read back to the start: every turn once, in order');
    const earlier = page.locator('.desk-pane[data-view="primary"] .history-page-control');
    for (let attempt = 0; attempt < 60 && !numbers(await prompts()).includes(0); attempt++) {
      const failed = await earlier.locator('.history-page-error').textContent({ timeout: 100 }).catch(() => null);
      assert.equal(failed, null, 'an older page failed');
      if (await earlier.isVisible() && await earlier.locator('button').getAttribute('aria-disabled') !== 'true') await earlier.locator('button').click();
      await page.waitForTimeout(400);
    }
    await page.waitForFunction(count => document.querySelectorAll('.desk-pane[data-view="primary"] article.message-user:not([data-leaving])').length >= count, 83, { timeout: 30000 });
    assert.deepEqual(numbers(await prompts()), numbers(history.shown));
    assert.equal(history.shown[0], bigPrompt(0));
    await ownWords('the whole history');

    step('live: a background command whose cell printed no session id, named and read while it runs');
    await page.getByRole('button', { name: '在 cx 项目 新建对话' }).click();
    await send('quiet cx:quiet');
    await waitReply('Quiet left.', 40000);
    const backgroundRow = page.locator('.session-row.active[data-background]');
    await backgroundRow.locator('.session-background-label', { hasText: /^后台任务 1$/ }).waitFor({ timeout: 20000 });
    const quiet = await card('终端', 'quiet-', 'running');
    assert.match(await quiet.locator('.activity-facts code').innerText(), /^\d+$/, 'its session id, from Codex\'s command_sessions note');
    await quiet.locator('.activity-open-conversation').click();
    const column = page.locator('[data-task-column]');
    const detail = column.locator('[data-task-detail]').first();
    await detail.locator('.task-output', { hasText: /quiet-\d+/ }).waitFor({ timeout: 20000 });
    assert.ok(await column.locator('.task-column-list button[data-kind="shell"][data-state="running"]').count() === 1, 'its last lines while it runs (/ps)');
    await column.locator('.task-column-list button[data-kind="shell"][data-state="completed"]').waitFor({ timeout: 40000 });
    await detail.locator('.task-output', { hasText: 'quiet-14' }).waitFor({ timeout: 15000 });
    await column.getByRole('button', { name: '关闭后台任务栏' }).click();
    await ownWords('the background command');

    step('live: a subagent that ends while the chat is idle; its answer comes with the next turn, to its card');
    await send('go cx:bgagent');
    await waitReply('Spawned it.', 40000);
    await card('子代理', 'helper', 'running');
    fake.release('child');
    await page.locator('article.activity-card[data-activity-state="completed"]', { hasText: 'helper' }).first().waitFor({ timeout: 40000 });
    await send('and now');
    await page.locator('details.task-notice', { hasText: 'Agent "/root/helper" finished' }).first().waitFor({ timeout: 40000 });
    const helper = await card('子代理', 'helper', 'completed');
    await helper.locator('.activity-result', { hasText: 'Child result text.' }).waitFor({ timeout: 20000 });
    await ownWords('the later answer');

    step('live: interrupt_agent stops a subagent; closed and opened again, it still shows stopped (not interrupted)');
    await send('stop it cx:interrupt');
    await waitReply('Interrupted it.', 40000);
    await card('子代理', 'victim', 'stopped');
    const id = await page.locator('.session-row.active').getAttribute('data-session-id');
    await ready();
    await page.locator('button.editor-action[aria-label="关闭当前对话"]').first().click();
    await page.locator('dialog.confirm-action[open]').getByRole('button', { name: '关闭对话', exact: true }).click();
    await page.waitForFunction(id => document.querySelector(`.session-row[data-session-id="${id}"]`)?.getAttribute('data-status') === 'history', id, { timeout: 30000 });
    await page.locator('.new-chat-button').click();
    await page.locator(`.session-row[data-session-id="${id}"]`).click();
    await waitReply('Interrupted it.', 30000);
    // Over a few listings (each ~1 s): stopped throughout, never "interrupted" (Codex wrote "interrupted" in its file).
    for (let read = 0; read < 6; read++) {
      await card('子代理', 'victim', 'stopped');
      assert.equal(await page.locator('article.activity-card[data-activity-state="interrupted"]', { hasText: 'victim' }).count(), 0);
      await page.waitForTimeout(700);
    }
    await ownWords('the closed chat');
  } catch (error) { await dump(error); throw error; }
  await app.close();
  app = undefined;
  // Quitting cleared whatever copy a page short of the .zst's start or the turn rail's scan left.
  assert.ok(!existsSync(copies), 'no decompressed copy left on the machine');
  console.log(JSON.stringify({ ok: true, steps: ['first screen across files', 'read back to the start', 'background command named', 'later answer', 'stop kept after closing', 'no copy left'] }));
} finally {
  await app?.close().catch(() => {});
  await stopCodexServer(privateServer);
  await sandbox.remove();
  await fake.close();
  if (!process.env.LECTERN_KEEP_E2E) await rm(root, { recursive: true, force: true });
}
