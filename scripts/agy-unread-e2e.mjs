// npm run build && node scripts/agy-unread-e2e.mjs [packaged-executable]
// An Antigravity conversation the user is not looking at, whose reply ends with a command running in the background:
// when the command ends agy wakes the model, which replies again. Its sidebar row reads as background work with the
// first reply unread (as Claude Code's), then as replying while the woken reply runs (it used to read unread, the
// unread dot over the working one), then unread. It stays unread once its pane is gone, until read. agy run outside
// Lectern (a tmux session of its own, not lectern-…) in the same folder shows no state and is never unread.
// The installed agy in an isolated HOME, a loopback fake gateway and a private tmux; no real model request.
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron, resizeWindow } from './fixtures/electron.mjs';
import { createPrivateTmux } from './fixtures/private-tmux.mjs';
import { startGateway } from './agy-matrix/fake-gateway.mjs';
import { agySandbox, askBeforeTools, findAgy, stopAgyServer } from './agy-matrix/sandbox.mjs';
import { showAgentView } from './fixtures/agent-view.mjs';
import { refreshFolder, refreshFolderUntil } from './fixtures/sidebar-refresh.mjs';

const agy = findAgy();
if (!agy) { console.log('SKIP agy-unread-e2e: agy is not installed'); process.exit(0); }
const command = 'sleep 8; echo woke';
const plans = {
  WAKE: [{ text: 'Starting it.', calls: [{ name: 'run_command', args: { CommandLine: command, toolSummary: 'Sleeper', WaitMsBeforeAsync: 500 } }] },
    // The reply ends while the user looks at another chat.
    { chunks: [{ text: 'Started; ' }, { text: 'waiting for it.', delay: 4000 }] },
    // Woken by the command's end: a reply that takes a while.
    { chunks: [{ text: 'Back after the command.\n' }, { text: 'Woken reply done.', delay: 6000 }] }],
  SLOW: [{ chunks: [{ text: 'Slow start.\n' }, { text: 'Slow end.', delay: 5000 }] }],
};
const root = await realpath(await mkdtemp(path.join(process.platform === 'darwin' ? '/tmp' : tmpdir(), 'lectern-agy-unread-')));
const gateway = await startGateway({ plans });
const sandbox = agySandbox({ gatewayPort: gateway.port, root });
const privateServer = createPrivateTmux(path.join(root, 'tmux'));
// The user's own agy, outside Lectern: a private server of its own (sessions not named lectern-…).
const outsideServer = createPrivateTmux(path.join(root, 'outside'), { env: { ...process.env, ...sandbox.env } });
const profile = path.join(root, 'profile'), project = sandbox.folder('agy-project').path;
sandbox.trust([project]);
let app;
const step = name => console.log(`STEP ${name}`);
try {
  await mkdir(profile, { recursive: true });
  await mkdir(path.join(sandbox.home, '.local', 'bin'), { recursive: true });
  await symlink(agy, path.join(sandbox.home, '.local', 'bin', 'agy'));
  await writeFile(path.join(profile, 'workspaces.json'), JSON.stringify([{ id: 'agy', name: 'agy 项目', kind: 'local', cwd: project, agent: 'agy' }]));
  const env = { ...privateServer.env, ...sandbox.env, LECTERN_LOCALE: 'zh-CN', LECTERN_USER_DATA: profile, LECTERN_DIAGNOSTIC_CONTENT: '0', LECTERN_LOG_DIR: path.join(root, 'diagnostics') };
  delete env.LECTERN_DEV_URL; delete env.ELECTRON_RUN_AS_NODE;
  const exe = process.argv[2];
  app = await _electron.launch({ args: [...(exe ? [] : ['.']), ...(process.platform === 'darwin' ? ['--use-mock-keychain'] : [])], ...(exe && { executablePath: path.resolve(exe) }), env });
  const page = await app.firstWindow();
  page.setDefaultTimeout(30000);
  await resizeWindow(app, page, 1400, 900).catch(() => {});
  await showAgentView(page, 'Antigravity');
  const input = page.locator('form.composer textarea');
  const ready = () => page.waitForFunction(() => { const el = document.querySelector('form.composer textarea'); return el && !el.matches(':disabled, [aria-disabled="true"]'); });
  const waitReply = (needle, timeout = 30000) => page.waitForFunction(text => [...document.querySelectorAll('article.message-assistant:not([data-leaving])')].some(el => el.innerText.includes(text)), needle, { timeout });
  const send = async text => { await ready(); await input.fill(text); await page.locator('form.composer .send-button').click(); };
  const pane = () => privateServer.tmux('list-panes', '-a', '-F', '#{pane_id} #{session_name}').split('\n').find(line => / lectern-agy-/.test(line))?.split(' ')[0];
  /** The conversation's sidebar row: its state, dot, label and markers. */
  const rowState = id => page.evaluate(id => {
    const row = document.querySelector(`.session-row[data-session-id="${id}"]`);
    if (!row) return 'gone';
    const dot = [...row.querySelector('.session-status-dot')?.classList ?? []].filter(name => name.startsWith('state-')).join('+');
    const label = row.getAttribute('aria-label')?.split(/[，,]\s*/).slice(1).join(' / ') ?? '';
    return `${row.getAttribute('data-status')} dot=${dot || '-'}${row.hasAttribute('data-unread') ? ' unread' : ''}${row.hasAttribute('data-background') ? ' background' : ''} | ${label}`;
  }, id);
  /** Its folder's row status (data-status: error, waiting, unread or none), which follows the rows' own dots. */
  const folderState = id => page.evaluate(id => {
    const workspace = document.querySelector(`.session-row[data-session-id="${id}"]`)?.getAttribute('data-workspace-id');
    const row = workspace && document.querySelector(`.workspace-row[data-workspace-id="${workspace}"]`);
    return row ? row.getAttribute('data-status') ?? '-' : 'gone';
  }, id);
  try {
    step('a reply that leaves a command running in the background');
    await page.getByRole('button', { name: '在 agy 项目 新建对话' }).click();
    await send('hello agy');
    await waitReply('REPLY to: hello agy');
    // agy 1.5.29's auto mode would run the command in its own sandbox: ask before tools instead (the card allows it).
    await askBeforeTools((...args) => privateServer.tmux(...args), pane());
    await send('WAKE now');
    const card = page.locator('section.permission-card:not([data-leaving])');
    await card.waitFor({ timeout: 30000 });
    const id = await page.locator('.session-row.active').getAttribute('data-session-id');
    await card.locator('[data-permission-option="1"]').click();
    step('another chat in front before the reply ends; the first goes on in the background');
    await page.getByRole('button', { name: '在 agy 项目 新建对话' }).click();
    await page.waitForFunction(id => !document.querySelector(`.session-row[data-session-id="${id}"]`)?.classList.contains('active'), id);
    const seen = [];
    const woken = () => gateway.requests.filter(request => request.plan === 'WAKE' && request.step === 2);
    for (const end = Date.now() + 60000; Date.now() < end; await page.waitForTimeout(250)) {
      const state = await rowState(id), folder = await folderState(id);
      if (seen.at(-1)?.state !== state || seen.at(-1)?.folder !== folder) seen.push({ at: Date.now(), state, folder, woken: woken().length });
      if (woken().length && /dot=state-unread/.test(state) && Date.now() - Date.parse(woken()[0].at) > 8000) break;
    }
    console.log('ROW STATES\n' + seen.map(({ state, folder, woken }) => `  ${woken ? 'after wake ' : 'before wake'} ${state} [folder ${folder}]`).join('\n'));
    const wakeAt = Date.parse(woken()[0]?.at ?? '');
    assert.ok(wakeAt, 'agy woke the model when the command ended');
    // Waiting on the command: background work (the first reply may already be unread, as with Claude Code).
    assert.ok(seen.some(({ state, woken }) => !woken && /^idle dot=state-background(\+state-unread)? (unread )?background \|/.test(state)), 'background work before the wake');
    // Woken: replying, its dot never the unread one while the woken reply runs (about 6 s).
    assert.ok(seen.some(({ state, woken }) => woken && /^working dot=state-working /.test(state)), 'replying after the wake');
    const early = seen.filter(({ state, at }) => /^working dot=state-unread/.test(state) && at < wakeAt + 5500);
    assert.deepEqual(early.map(({ state }) => state), [], 'replying shows as replying, not unread');
    // Its folder follows the row: no unread dot while the woken reply runs over the earlier unread one.
    const folderEarly = seen.filter(({ state, folder }) => /^working /.test(state) && folder === 'unread');
    assert.deepEqual(folderEarly.map(({ state }) => state), [], 'the folder shows no unread dot while its only chat replies');
    // Done: unread, the folder too.
    assert.match(seen.at(-1).state, /^idle dot=state-unread unread \| 未读$/);
    assert.equal(seen.at(-1).folder, 'unread', 'the folder is unread once the reply is done');

    step('its unread mark stays once its pane is gone, until read');
    privateServer.tmux('kill-pane', '-t', pane());
    await page.waitForFunction(id => document.querySelector(`.session-row[data-session-id="${id}"]`)?.getAttribute('data-status') === 'history', id, { timeout: 30000 });
    assert.match(await rowState(id), /^history dot=state-unread unread \|/);
    await page.locator(`.session-row[data-session-id="${id}"]`).click();
    await waitReply('Woken reply done.');
    await page.waitForFunction(id => !document.querySelector(`.session-row[data-session-id="${id}"]`)?.hasAttribute('data-unread'), id, { timeout: 20000 });
    assert.equal(await folderState(id), '-', 'nothing in the folder asks for attention');

    step('agy run outside Lectern in the same folder: no state, never unread');
    const outside = 'outside:0.0', screen = () => outsideServer.tmux('capture-pane', '-p', '-t', outside);
    const until = async (test, what, timeout = 60000) => {
      for (const end = Date.now() + timeout; !test(screen()); await page.waitForTimeout(250))
        if (Date.now() > end) throw new Error(`${what}; the outside pane showed:\n${screen()}`);
    };
    const type = async text => { outsideServer.tmux('send-keys', '-t', outside, '-l', text); await page.waitForTimeout(300); outsideServer.tmux('send-keys', '-t', outside, 'Enter'); };
    outsideServer.tmux('new-session', '-d', '-s', 'outside', '-x', '120', '-y', '40', '-c', project, `exec ${agy}`);
    await until(text => /^>/m.test(text), 'agy started outside Lectern');
    await type('outside one');
    await until(text => text.includes('REPLY to: outside one'), 'its first reply');
    const brain = path.join(sandbox.state, 'brain'), log = conversation => path.join(brain, conversation, '.system_generated', 'logs', 'transcript.jsonl');
    const conversation = readdirSync(brain).find(name => existsSync(log(name)) && readFileSync(log(name), 'utf8').includes('outside one'));
    assert.ok(conversation, 'its conversation');
    // Listed (the sidebar's receipt starts here), then a reply that runs a few seconds and ends.
    await refreshFolderUntil(page, 'agy', page.locator(`.session-row[data-session-id="${conversation}"]`), { timeout: 30000 });
    const outsideStates = [];
    const record = async () => { const state = `${await rowState(conversation)} [folder ${await folderState(conversation)}]`; if (outsideStates.at(-1) !== state) outsideStates.push(state); };
    await type('SLOW outside two');
    for (const end = Date.now() + 40000; Date.now() < end && !screen().includes('Slow end.'); await page.waitForTimeout(250)) await record();
    assert.ok(screen().includes('Slow end.'), 'the outside reply ended');
    // Scans after its end: the shown folder's own, and three asked for.
    for (let i = 0; i < 3; i++) { await refreshFolder(page, 'agy'); for (let n = 0; n < 12; n++) { await record(); await page.waitForTimeout(250); } }
    console.log('OUTSIDE ROW STATES\n  ' + outsideStates.join('\n  '));
    assert.deepEqual([...new Set(outsideStates.map(state => state.replace(/ \|.*\[/, ' [')))], ['history dot=- [folder -]'], 'no state, no unread, nothing in its folder');
  } catch (error) {
    console.error('FAILED', error?.message ?? error);
    console.error('PANE\n' + (pane() ? privateServer.tmux('capture-pane', '-p', '-t', pane()) : '(none)').split('\n').filter(l => l.trim()).slice(-14).join('\n'));
    throw error;
  }
} finally {
  await app?.close().catch(() => {});
  await stopAgyServer(outsideServer);
  await stopAgyServer(privateServer);
  await gateway.close();
  if (!process.env.LECTERN_KEEP_E2E) await rm(root, { recursive: true, force: true });
}
