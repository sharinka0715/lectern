// npm run build && node scripts/codex-activity-e2e.mjs [packaged-executable]
// The desktop app with a Codex CLI conversation in code mode (the installed codex in a sandbox, the loopback fake, a
// private tmux; scripts/codex-matrix/): a command running in front (its live card), a `!` command from Lectern's box (a
// shell turn), a background terminal after the reply (the sidebar's background work, its activity card, the task column
// with its last lines from /ps and then its whole output, its end's notice), a background subagent (the banner "N
// background agents still running", the sidebar, the activity card, its own conversation in the task column, its end),
// and clock.sleep (a wait row; the sidebar shows the reply running, unread only once it ends). Every step checks the
// conversation names no other CLI. Last, what Lectern does not run: Codex in a tmux session of its own (not lectern-…)
// in the same folder shows no state and is never unread, while Lectern's own unread mark stays once its pane is gone.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron, resizeWindow } from './fixtures/electron.mjs';
import { closeSide, sidePanel } from './fixtures/side-panel.mjs';
import { createPrivateTmux } from './fixtures/private-tmux.mjs';
import { cliMentions } from './fixtures/agent-wording.mjs';
import { showAgentView } from './fixtures/agent-view.mjs';
import { focusWindow } from './fixtures/focus-window.mjs';
import { CODE_MODEL, MODELS, startFakeCodex } from './codex-matrix/fake-codex.mjs';
import { codexIdle, codexSandbox, findCodex, stopCodexServer } from './codex-matrix/sandbox.mjs';
import { refreshFolder, refreshFolderUntil } from './fixtures/sidebar-refresh.mjs';

const codex = findCodex();
if (!codex || process.platform === 'win32') { console.log('SKIP codex-activity-e2e: codex is not installed'); process.exit(0); }
const js = input => ({ custom: 'exec', input });
const plans = {
  front: [{ text: 'Running it in front.', phase: 'commentary', calls: [js('const r = await tools.exec_command({cmd: "sleep 4; echo front-done", yield_time_ms: 15000});\ntext(r.output);')] },
    { text: 'Front done.', phase: 'final_answer' }],
  bg: [{ text: 'Starting it.', phase: 'commentary', calls: [js('const r = await tools.exec_command({cmd: "for i in 1 2 3 4 5 6 7 8 9 10 11 12; do echo tick-$i; sleep 1; done", yield_time_ms: 600});\ntext(JSON.stringify(r));')] },
    { text: 'Left it running.', phase: 'final_answer' }],
  agent: [{ text: 'Spawning a helper.', phase: 'commentary', calls: [{ namespace: 'collaboration', name: 'spawn_agent', args: { task_name: 'helper', message: 'Look around. cx:child', fork_turns: 'none' } }] },
    { text: 'The helper is on it.', phase: 'final_answer' }],
  child: [{ text: 'Child looking around.', phase: 'commentary', calls: [js('const r = await tools.exec_command({cmd: "echo child-saw-it", yield_time_ms: 5000});\ntext(r.output);')] },
    { gate: 'child', text: 'Child result text.', phase: 'final_answer' }],
  nap: [{ calls: [{ namespace: 'clock', name: 'sleep', args: { duration_ms: 6000 } }] }, { gate: 'nap-final', text: 'Rested.', phase: 'final_answer' }],
  slow: [{ chunks: [{ text: 'Slow start. ' }, { text: 'Slow end.', delay: 5000 }], phase: 'final_answer' }],
};
const root = await realpath(await mkdtemp(path.join(process.platform === 'darwin' ? '/tmp' : tmpdir(), 'lectern-codex-activity-')));
const fake = await startFakeCodex({ plans, models: MODELS.map(model => model.slug === CODE_MODEL ? { ...model, experimental_supported_tools: ['clock'] } : model) });
await mkdir(path.join(root, 'sandbox'));
const sandbox = codexSandbox({ fake, binary: codex, root: path.join(root, 'sandbox'), model: CODE_MODEL });
const privateServer = createPrivateTmux(path.join(root, 'tmux'));
const profile = path.join(root, 'profile');
let app;
const step = name => console.log(`STEP ${name}`);
try {
  await mkdir(profile, { recursive: true });
  await mkdir(path.join(sandbox.home, '.local', 'bin'), { recursive: true });
  await symlink(codex, path.join(sandbox.home, '.local', 'bin', 'codex'));
  await writeFile(path.join(profile, 'workspaces.json'), '[]');
  const host = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(?:OPENAI_|CODEX_|AZURE_OPENAI_|TMUX$|TMUX_PANE$|SSL_CERT_)/.test(key)));
  const env = { ...host, ...privateServer.env, ...sandbox.env, LECTERN_LOCALE: 'zh-CN', LECTERN_USER_DATA: profile, LECTERN_DIAGNOSTIC_CONTENT: '0',
    LECTERN_LOG_DIR: path.join(root, 'diagnostics') };
  delete env.LECTERN_DEV_URL; delete env.ELECTRON_RUN_AS_NODE;
  const exe = process.argv[2];
  app = await _electron.launch({ args: [...(exe ? [] : ['.']), ...(process.platform === 'darwin' ? ['--use-mock-keychain'] : [])], ...(exe && { executablePath: path.resolve(exe) }), env });
  const page = await app.firstWindow();
  page.setDefaultTimeout(30000);
  await page.waitForFunction(() => document.body);
  await resizeWindow(app, page, 1400, 900).catch(() => {});
  // Unread marks are checked below: the window focused, as a reader's is (replies shown unfocused are unread later).
  await focusWindow(app, page);
  await showAgentView(page, 'Codex');
  const input = page.locator('form.composer textarea');
  const ready = (timeout = 30000) => page.waitForFunction(() => { const el = document.querySelector('form.composer textarea'); return el && !el.matches(':disabled, [aria-disabled="true"]'); }, null, { timeout });
  const waitReply = (needle, timeout = 30000) => page.waitForFunction(text => [...document.querySelectorAll('article.message-assistant:not([data-leaving])')].some(el => el.innerText.includes(text)), needle, { timeout });
  const send = async text => { await ready(); await input.fill(text); await page.locator('form.composer .send-button').click(); };
  const rowStatus = (status, timeout = 30000) => page.waitForFunction(wanted => document.querySelector('.session-row.active')?.getAttribute('data-status') === wanted, status, { timeout });
  const tmux = (...args) => { try { return privateServer.tmux(...args); } catch { return ''; } };
  const pane = () => tmux('list-panes', '-a', '-F', '#{pane_id} #{session_name}').split('\n').find(line => / lectern-codex-/.test(line))?.split(' ')[0];
  const ownWords = async where => assert.deepEqual(await cliMentions(page, ['Claude', 'Antigravity']), [], `no other CLI named in the Codex conversation (${where})`);
  const openCard = async () => { if (!await page.locator('.activity-float').isVisible()) await page.locator('.activity-float-pill').click(); };
  const section = title => page.locator('.activity-float-section').filter({ has: page.locator('.activity-float-title', { hasText: title }) });
  const dump = async error => {
    console.error('FAILED', error?.message ?? error);
    const id = pane();
    console.error('PANE\n' + (id ? tmux('capture-pane', '-p', '-t', id) : '(none)').split('\n').filter(l => l.trim()).slice(-24).join('\n'));
    console.error('UI', JSON.stringify(await page.evaluate(() => ({ status: document.querySelector('.session-row.active')?.getAttribute('data-status'),
      row: document.querySelector('.session-row.active')?.getAttribute('aria-label'),
      banners: [...document.querySelectorAll('.error-banner, .notice-banner, [role="alert"]')].map(el => el.textContent?.slice(0, 160)),
      cards: [...document.querySelectorAll('article.activity-card')].map(el => `${el.getAttribute('data-activity-state')} ${el.innerText.slice(0, 60)}`) })).catch(() => ({}))));
    console.error('FAKE', JSON.stringify(fake.requests.slice(-6).map(({ kind, plan, step }) => ({ kind, plan, step }))));
  };
  try {
    step('a Codex folder and a new chat');
    await page.getByRole('button', { name: '在 本地 添加项目文件夹' }).click();
    const dialog = page.locator('dialog[open]');
    await dialog.getByLabel('工作目录').fill(sandbox.work);
    await dialog.getByRole('button', { name: '添加目录', exact: true }).click();
    await dialog.waitFor({ state: 'detached' });
    await page.locator('.new-chat-button').click();
    await send('hello codex');
    await waitReply('REPLY to: hello codex', 40000);
    await rowStatus('idle');

    step('a command running in front: its live card with the command and its time, then its output');
    await send('front cx:front');
    const live = page.locator('.tool-live[data-live-state="running"]');
    await live.waitFor({ timeout: 20000 });
    assert.match(await live.locator('.tool-live-command').innerText(), /\$ sleep 4; echo front-done/);
    await live.locator('.tool-live-time').waitFor();
    await waitReply('Front done.', 30000);
    await live.waitFor({ state: 'detached', timeout: 15000 });
    await rowStatus('idle');
    await ownWords('a command in front');

    step('`!` from the box: Codex runs it in its shell mode, a shell turn of its own');
    await send('!echo bang-from-lectern');
    await page.waitForFunction(() => [...document.querySelectorAll('.shell-output[data-shell-state="done"]')].some(el => el.innerText.includes('bang-from-lectern')), null, { timeout: 30000 });
    assert.equal(await page.locator('.shell-prompt-code').last().innerText(), 'echo bang-from-lectern');
    assert.ok(!fake.requests.some(request => JSON.stringify(request.items ?? '').includes('<user_shell_command>') && request.step === undefined), 'no model request of its own');
    await rowStatus('idle');

    step('a background terminal: background work in the sidebar, its card, its last lines (/ps), its whole output and its end');
    await send('back cx:bg');
    await waitReply('Left it running.', 30000);
    const backgroundRow = page.locator('.session-row.active[data-background]');
    await backgroundRow.locator('.session-background-label', { hasText: /^后台任务 1$/ }).waitFor({ timeout: 20000 });
    await openCard();
    const shells = section('终端');
    await shells.waitFor({ timeout: 20000 });
    const running = page.locator('article.activity-card[data-activity-state="running"]', { hasText: 'tick' });
    if (await shells.locator('.activity-float-toggle').getAttribute('aria-expanded') === 'false') await shells.locator('.activity-float-toggle').click();
    await running.waitFor({ timeout: 15000 });
    await running.locator('.activity-open-conversation').click();
    const column = sidePanel(page);
    await column.waitFor();
    const detail = column.locator('[data-task-detail]').first();
    await detail.locator('.task-output', { hasText: /tick-\d+/ }).waitFor({ timeout: 20000 });
    await column.locator('[data-task-detail][data-state="completed"]').waitFor({ timeout: 40000 });
    await detail.locator('.task-output', { hasText: 'tick-12' }).waitFor({ timeout: 15000 });
    assert.match(await detail.locator('.task-output').innerText(), /tick-1\n[\s\S]*tick-12/, 'the whole output once it ended');
    await backgroundRow.waitFor({ state: 'detached', timeout: 15000 });
    // Its row's headline is cut in the middle (activityExcerpt): its start and its end.
    await page.locator('details.task-notice', { hasText: /Background command "for i in[\s\S]*completed \(exit code 0\)/ }).first().waitFor({ timeout: 15000 });
    await closeSide(page);
    await ownWords('a background terminal');

    // Before any subagent: a subagent's answer, coming in with the next turn, ends a wait at once ("Sleep interrupted
    // by new input", sandbox-probed).
    step('clock.sleep: a wait row; the sidebar shows the reply running while it waits, unread only once it ends');
    const id = await page.locator('.session-row.active').getAttribute('data-session-id');
    const workspaceId = await page.locator('.session-row.active').getAttribute('data-workspace-id');
    await send('rest cx:nap');
    const wait = page.locator('details.tool-block summary', { has: page.locator('.activity-verb', { hasText: /^等待$/ }) }).first();
    // In the reply's work (folded once the answer comes): attached, not necessarily shown.
    await wait.waitFor({ state: 'attached', timeout: 20000 });
    assert.equal((await wait.locator('.activity-subject').textContent())?.trim(), '6 秒');
    assert.equal(await wait.evaluate(node => node.closest('details.tool-block')?.getAttribute('data-tool-state')), 'sleeping', 'sleeping while it waits');
    await rowStatus('working');
    // Observe transitions even if two of them fit between Playwright polls. The final answer
    // stays behind a gate while a folder refresh and the real CLI's sleep both run.
    const transitions = await page.evaluateHandle(id => {
      const states = [];
      const sample = () => {
        const row = document.querySelector(`.session-row[data-session-id="${id}"]`);
        const dot = row?.querySelector('.session-status-dot');
        const state = row ? [row.dataset.status, row.hasAttribute('data-unread'), dot?.classList.contains('state-unread')] : ['gone'];
        if (String(states.at(-1)) !== String(state)) states.push(state);
      };
      const observer = new MutationObserver(sample);
      observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-status', 'data-unread', 'class'] });
      sample();
      return { states, observer };
    }, id);
    await page.locator('.new-chat-button').click();
    await page.waitForFunction(id => !document.querySelector(`.session-row[data-session-id="${id}"]`)?.classList.contains('active'), id);
    await refreshFolder(page, workspaceId);
    await fake.waitFor(r => r.plan === 'nap' && r.step === 1, { timeout: 30000 });
    const pending = await transitions.evaluate(({ states }) => states);
    assert.equal(pending.at(-1)?.[0], 'working', JSON.stringify(pending));
    assert.ok(!pending.some(([, unread, dot]) => unread || dot), `unread before a reply: ${JSON.stringify(pending)}`);
    fake.release('nap-final');
    // The record can arrive before Codex redraws its screen. While the screen is
    // busy the working indicator wins. A completed answer must eventually be unread.
    await page.locator(`.session-row[data-session-id="${id}"][data-status="idle"][data-unread] .session-status-dot.state-unread`)
      .waitFor({ state: 'attached', timeout: 40000 });
    const states = await transitions.evaluate(({ observer, states }) => { observer.disconnect(); return states; });
    await transitions.dispose();
    assert.ok(!states.some(([status, , dot]) => status === 'working' && dot), JSON.stringify(states));
    assert.deepEqual(states.at(-1), ['idle', true, true]);
    await page.locator(`.session-row[data-session-id="${id}"]`).click();
    await waitReply('Rested.', 15000);
    await ownWords('a wait');
    await rowStatus('idle');
    step('a background subagent: the banner, the sidebar, its card and its own conversation; its end');
    await send('helper cx:agent');
    await waitReply('The helper is on it.', 30000);
    await page.locator('.notice-banner', { hasText: '本轮已结束，1 个后台代理仍在运行。' }).waitFor({ timeout: 30000 });
    await backgroundRow.locator('.session-background-label', { hasText: /^子代理 1$/ }).waitFor({ timeout: 20000 });
    await openCard();
    const agents = section('子代理');
    await agents.waitFor({ timeout: 20000 });
    const agentCard = page.locator('article.activity-card[data-activity-state="running"]', { hasText: 'helper' }).first();
    if (await agents.locator('.activity-float-toggle').getAttribute('aria-expanded') === 'false') await agents.locator('.activity-float-toggle').click();
    await agentCard.waitFor({ timeout: 15000 });
    await agentCard.locator('.activity-open-conversation').click();
    await column.locator('article.message-user', { hasText: 'Look around. cx:child' }).waitFor({ timeout: 30000 })
      .catch(async error => { console.error('COLUMN', (await column.innerText().catch(() => '(none)')).slice(0, 800)); throw error; });
    await column.locator('article.message-assistant', { hasText: 'Child looking around.' }).waitFor({ timeout: 20000 });
    await ownWords('a subagent in the task column');
    fake.release('child');
    await column.locator('[data-subagent-detail][data-state="completed"]').waitFor({ timeout: 40000 });
    await page.locator('.notice-banner:not(.host-tools-outdated)').waitFor({ state: 'detached', timeout: 20000 });
    await backgroundRow.waitFor({ state: 'detached', timeout: 15000 });
    await page.locator('details.task-notice', { hasText: 'Agent "/root/helper" completed' }).first().waitFor({ timeout: 15000 });
    await closeSide(page);

    step('its unread mark stays once its pane is gone; Codex run outside Lectern shows no state and is never unread');
    const rowState = chat => page.evaluate(chat => { const row = document.querySelector(`.session-row[data-session-id="${chat}"]`);
      return row ? `${row.getAttribute('data-status')}${row.hasAttribute('data-unread') ? ' unread' : ''} dot=${[...row.querySelector('.session-status-dot')?.classList ?? []]
        .filter(name => name.startsWith('state-')).join('+') || '-'}` : 'gone'; }, chat);
    const folderState = () => page.locator(`.workspace-row[data-workspace-id="${workspaceId}"]`).getAttribute('data-status');
    await send('slow one cx:slow');
    await rowStatus('working');
    await page.locator('.new-chat-button').click();
    await page.waitForFunction(id => document.querySelector(`.session-row[data-session-id="${id}"]`)?.hasAttribute('data-unread'), id, { timeout: 40000 });
    // Its Codex gone (quit in its terminal, here the pane closed): history, still unread until read.
    tmux('kill-pane', '-t', pane());
    await page.waitForFunction(id => document.querySelector(`.session-row[data-session-id="${id}"]`)?.getAttribute('data-status') === 'history', id, { timeout: 30000 });
    assert.equal(await rowState(id), 'history unread dot=state-unread', 'unread with its pane gone');
    await page.locator(`.session-row[data-session-id="${id}"]`).click();
    await waitReply('Slow end.', 15000);
    await page.waitForFunction(id => !document.querySelector(`.session-row[data-session-id="${id}"]`)?.hasAttribute('data-unread'), id, { timeout: 15000 });
    assert.equal(await folderState(), null, 'nothing in the folder asks for attention');
    // The user's own Codex in the same folder: a tmux session of its own (the sandbox's server), not one of Lectern's.
    // An added folder lists only what Lectern runs until its saved conversations are scanned: scan them.
    await page.getByRole('button', { name: '扫描所有对话', exact: true }).click();
    await page.locator('.tree-note-scan').waitFor({ state: 'detached', timeout: 30000 });
    const before = new Set(sandbox.rollouts());
    const outside = sandbox.start({ name: 'outside' });
    await sandbox.waitScreen(codexIdle, { target: outside, timeout: 60000, what: 'Codex started outside Lectern' });
    await sandbox.send('outside one', { target: outside });
    await sandbox.waitScreen(screen => screen.includes('REPLY to: outside one') && codexIdle(screen), { target: outside, timeout: 60000, what: 'its first reply' });
    const rollout = sandbox.rollouts().find(file => !before.has(file)) ?? '';
    const thread = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/.exec(rollout)?.[1];
    assert.ok(thread, `its rollout: ${rollout}`);
    // Listed (the sidebar's receipt starts here), then a reply that runs a few seconds and ends.
    await refreshFolderUntil(page, workspaceId, page.locator(`.session-row[data-session-id="${thread}"]`), { timeout: 30000 });
    const outsideStates = [];
    const record = async () => { const state = `${await rowState(thread)} folder=${await folderState() ?? '-'}`; if (outsideStates.at(-1) !== state) outsideStates.push(state); };
    await sandbox.send('outside two cx:slow', { target: outside });
    for (const end = Date.now() + 40000; Date.now() < end; await page.waitForTimeout(250)) {
      await record();
      const screen = sandbox.screen(outside);
      if (screen.includes('Slow end.') && codexIdle(screen)) break;
    }
    assert.match(sandbox.screen(outside), /Slow end\./, 'the outside reply ended');
    // Scans after its end: the shown folder's own, and three asked for.
    for (let i = 0; i < 3; i++) { await refreshFolder(page, workspaceId); for (let n = 0; n < 12; n++) { await record(); await page.waitForTimeout(250); } }
    console.log('OUTSIDE ROW STATES\n  ' + outsideStates.join('\n  '));
    assert.deepEqual(outsideStates, ['history dot=- folder=-'], 'no state, no unread, nothing in its folder');

  } catch (error) { await dump(error); await page.screenshot({ path: path.join(root, 'failure.png') }).catch(() => {}); throw error; }
  console.log(JSON.stringify({ ok: true, steps: ['front command', '! command', 'background terminal', 'subagent', 'sleep and unread', 'unread after the pane', 'outside Lectern'] }));
} finally {
  await app?.close().catch(() => {});
  await stopCodexServer(privateServer);
  await sandbox.remove();
  await fake.close();
  if (!process.env.LECTERN_KEEP_E2E) await rm(root, { recursive: true, force: true });
}
