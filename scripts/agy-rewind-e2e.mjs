// npm run build && node scripts/agy-rewind-e2e.mjs [packaged-executable]
// Antigravity's rewind in the desktop app: the prompt goes back into the box, is edited, then sent, for a
// short, a long, a many-line and the first prompt, with time to edit in between. A real agy (isolated
// HOME), a loopback fake gateway and a private tmux; no real model request.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron, resizeWindow } from './fixtures/electron.mjs';
import { createPrivateTmux } from './fixtures/private-tmux.mjs';
import { startGateway } from './agy-matrix/fake-gateway.mjs';
import { agySandbox, findAgy, stopAgyServer } from './agy-matrix/sandbox.mjs';
import { showAgentView } from './fixtures/agent-view.mjs';

const agy = findAgy();
if (!agy) { console.log('SKIP agy-rewind-e2e: agy is not installed'); process.exit(0); }
// How long the user edits the first prompt before sending: agy names the conversation that a rewind to the first
// prompt starts only once the next message goes, and Lectern used to follow it only within 15 s of the rewind.
const FIRST_EDIT_MS = Number(process.env.AGY_REWIND_EDIT_MS ?? 20000);
const root = await realpath(await mkdtemp(path.join(process.platform === 'darwin' ? '/tmp' : tmpdir(), 'lectern-agy-rw-')));
const gateway = await startGateway({ plans: {} });
const sandbox = agySandbox({ gatewayPort: gateway.port, root });
const privateServer = createPrivateTmux(path.join(root, 'tmux'));
const profile = path.join(root, 'profile'), folder = sandbox.folder('agy-project').path;
sandbox.trust([folder]);
const long = '请帮我检查一下这个项目里的测试脚本，'.repeat(60) + '最后告诉我结果。';
const lines = Array.from({ length: 12 }, (_, i) => `第 ${i + 1} 行：一些说明文字`).join('\n');
const flat = text => text.replace(/\s+/gu, '');
let app, page;
const step = name => console.log(`STEP ${name}`);
const tmux = (...args) => { try { return privateServer.tmux(...args); } catch { return ''; } };
const pane = () => tmux('list-panes', '-a', '-F', '#{pane_id} #{session_name}').split('\n').find(line => / lectern-agy-/.test(line))?.split(' ')[0];
try {
  await mkdir(profile, { recursive: true });
  await mkdir(path.join(sandbox.home, '.local', 'bin'), { recursive: true });
  await symlink(agy, path.join(sandbox.home, '.local', 'bin', 'agy'));
  await writeFile(path.join(profile, 'workspaces.json'), JSON.stringify([{ id: 'agy', name: 'agy 项目', kind: 'local', cwd: folder, agent: 'agy' }]));
  const env = { ...privateServer.env, ...sandbox.env, LECTERN_LOCALE: 'zh-CN', LECTERN_USER_DATA: profile, LECTERN_DIAGNOSTIC_CONTENT: '0', LECTERN_LOG_DIR: path.join(root, 'diagnostics') };
  delete env.LECTERN_DEV_URL; delete env.ELECTRON_RUN_AS_NODE;
  const exe = process.argv[2];
  app = await _electron.launch({ args: [...(exe ? [] : ['.']), ...(process.platform === 'darwin' ? ['--use-mock-keychain'] : [])], ...(exe && { executablePath: path.resolve(exe) }), env });
  page = await app.firstWindow();
  page.setDefaultTimeout(30000);
  await resizeWindow(app, page, 1400, 900).catch(() => {});
  await showAgentView(page, 'Antigravity');
  const input = page.locator('form.composer textarea');
  const ready = (timeout = 30000) => page.waitForFunction(() => { const el = document.querySelector('form.composer textarea'); return el && !el.matches(':disabled, [aria-disabled="true"]'); }, null, { timeout });
  const waitReply = (needle, timeout = 40000) => page.waitForFunction(text => [...document.querySelectorAll('article.message-assistant:not([data-leaving])')].some(el => el.innerText.replace(/\s+/gu, '').includes(text)), flat(needle), { timeout });
  const send = async text => { await ready(); await input.fill(text); await page.locator('form.composer .send-button').click(); };
  const errors = () => page.evaluate(() => [...document.querySelectorAll('.error-banner, [role="alert"], .composer-error')].map(el => el.textContent?.trim()).filter(Boolean));
  /** Rewinds to the user message holding `prompt`, waits `editMs` as the user edits, then sends `edited`. */
  const rewindAndSend = async (prompt, edited, editMs = 3000) => {
    await ready();
    const message = page.locator('article.message-user:not([data-leaving])').filter({ hasText: prompt.split('\n')[0].slice(0, 30) }).last();
    await message.hover();
    await message.locator('button.message-rewind').click();
    await page.waitForFunction(text => (document.querySelector('form.composer textarea')?.value ?? '').replace(/\s+/gu, '') === text, flat(prompt), { timeout: 30000 });
    const started = Date.now();
    while (Date.now() - started < editMs) {
      await page.waitForTimeout(1000);
      assert.equal(await input.inputValue().then(flat), flat(prompt), 'the prompt stays in the box while it is edited');
    }
    await input.fill(edited);
    await page.locator('form.composer .send-button').click();
    await waitReply(`REPLY to: ${edited}`).catch(async error => { throw new Error(`${error.message}; errors: ${JSON.stringify(await errors())}`); });
    assert.deepEqual(await errors(), [], 'no error after sending the edited prompt');
    assert.equal(await page.locator('article.message-user:not([data-leaving])').filter({ hasText: prompt.split('\n')[0].slice(0, 30) }).count(), 0, 'the rewound prompt is gone');
  };
  try {
    step('a chat with a short, a long and a many-line prompt');
    await page.getByRole('button', { name: '在 agy 项目 新建对话' }).click();
    for (const prompt of ['first prompt', long, lines, 'last prompt']) { await send(prompt); await waitReply(`REPLY to: ${prompt.slice(0, 40)}`); }
    step('rewind to the last prompt, edit, send'); await rewindAndSend('last prompt', 'edited last');
    step('rewind to the many-line prompt, edit, send'); await rewindAndSend(lines, 'edited lines');
    step('rewind to the long prompt, edit, send'); await rewindAndSend(long, 'edited long');
    step('rewind to the first prompt, edit, send');
    const option = name => tmux('show-options', '-pqv', '-t', pane(), name).trim();
    const left = option('@lectern_agy_conversation');
    await rewindAndSend('first prompt', 'edited first', FIRST_EDIT_MS);
    // agy starts a new conversation and keeps the one it left as a saved conversation of its own (its list shows
    // both): the chat follows the new one, the old one is history, listed once a discovery after the follow ran.
    const started = option('@lectern_agy_conversation');
    assert.ok(started && left && started !== left, 'the pane follows agy to the conversation the rewind started');
    await page.waitForFunction(id => document.querySelector(`.session-row[data-session-id="${id}"][data-status="history"]`), left, { timeout: 30000 });
    const rows = await page.evaluate(() => [...document.querySelectorAll('.session-row')].map(el => ({ id: el.dataset.sessionId, live: el.dataset.sessionLive, active: el.classList.contains('active') })));
    assert.equal(rows.length, 2, `the chat and the conversation it left: ${JSON.stringify(rows)}`);
    assert.ok(!rows.some(row => row.id === started), 'the new conversation is the chat, not a row of its own');
    assert.ok(rows.some(row => row.active && row.live === 'true' && row.id !== left), 'the chat on screen is the running one');
  } catch (error) {
    console.error('FAILED', error?.message ?? error);
    const id = pane();
    console.error('PANE\n' + (id ? tmux('capture-pane', '-p', '-t', id) : '(none)').split('\n').filter(l => l.trim()).slice(-14).join('\n'));
    await page.screenshot({ path: path.join(root, 'failure.png') }).catch(() => {});
    throw error;
  }
  console.log(JSON.stringify({ ok: true, steps: ['last', 'many lines', 'long', 'first'] }));
} finally {
  await app?.close().catch(() => {});
  await stopAgyServer(privateServer);
  await gateway.close();
  if (!process.env.LECTERN_KEEP_E2E) await rm(root, { recursive: true, force: true });
}
