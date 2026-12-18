// npm run build && node scripts/codex-commands-e2e.mjs [packaged-executable]
// Codex CLI's commands and turn operations in the desktop app (a real codex in a sandbox: its own HOME and CODEX_HOME,
// a loopback fake service, a private tmux; scripts/codex-matrix/; no real model request, nothing reads ~/.codex): the
// `/` list and an unknown command, rewinds to the last, a many-line and the first prompt rewritten and sent, /compact's
// receipt, a /goal to its end, the queue taken back and sent now (a steer), a rename kept through closing and reopening.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron, resizeWindow } from './fixtures/electron.mjs';
import { createPrivateTmux } from './fixtures/private-tmux.mjs';
import { cliMentions } from './fixtures/agent-wording.mjs';
import { showAgentView } from './fixtures/agent-view.mjs';
import { call, startFakeCodex } from './codex-matrix/fake-codex.mjs';
import { codexSandbox, findCodex, stopCodexServer } from './codex-matrix/sandbox.mjs';

const codex = findCodex();
if (!codex || process.platform === 'win32') { console.log('SKIP codex-commands-e2e: codex is not installed'); process.exit(0); }
const plans = {
  ctx: [{ text: 'A reply with context.', usage: { input: 50000, output: 300 } }],
  gp: [{ calls: [call.fn('update_goal', { status: 'complete' }, 'goals')], usage: { input: 6000, output: 20 } }, { text: 'Goal done.' }],
  hold: [{ gate: 'hold', chunks: [{ text: 'Holding the reply.\n' }, { text: 'Released.\n' }] }],
  side: [{ text: 'side answer line 1\nside answer line 2' }],
  rv: [{ text: JSON.stringify({ findings: [{ title: '[P2] Missing newline', body: 'hello.txt has no trailing newline.', confidence_score: 0.7, priority: 2,
    code_location: { absolute_file_path: '/home/user/project/hello.txt', line_range: { start: 2, end: 2 } } }],
    overall_correctness: 'patch is incorrect', overall_explanation: 'One small issue.', overall_confidence_score: 0.6 }) }],
};
const root = await realpath(await mkdtemp(path.join(process.platform === 'darwin' ? '/tmp' : tmpdir(), 'lectern-codex-cmd-')));
const fake = await startFakeCodex({ plans });
await mkdir(path.join(root, 'sandbox'));
const sandbox = codexSandbox({ fake, binary: codex, root: path.join(root, 'sandbox') });
const privateServer = createPrivateTmux(path.join(root, 'tmux'));
const profile = path.join(root, 'profile');
const flat = text => text.replace(/\s+/gu, '');
let app;
const step = name => console.log(`STEP ${name}`);
try {
  await mkdir(profile, { recursive: true });
  // Lectern's PATH starts with ~/.local/bin (backend/transport.ts shellEnvironment): the sandbox's codex is found there.
  await mkdir(path.join(sandbox.home, '.local', 'bin'), { recursive: true });
  await symlink(codex, path.join(sandbox.home, '.local', 'bin', 'codex'));
  await writeFile(path.join(profile, 'workspaces.json'), JSON.stringify([{ id: 'codex-cmd', name: 'work', kind: 'local', cwd: sandbox.work, agent: 'codex' }]));
  const host = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(?:OPENAI_|CODEX_|AZURE_OPENAI_|TMUX$|TMUX_PANE$|SSL_CERT_)/.test(key)));
  const env = { ...host, ...privateServer.env, ...sandbox.env, LECTERN_LOCALE: 'zh-CN', LECTERN_USER_DATA: profile, LECTERN_DIAGNOSTIC_CONTENT: '0',
    LECTERN_LOG_DIR: path.join(root, 'diagnostics') };
  delete env.LECTERN_DEV_URL; delete env.ELECTRON_RUN_AS_NODE;
  const exe = process.argv[2];
  let page, input;
  const launch = async () => {
    app = await _electron.launch({ args: [...(exe ? [] : ['.']), ...(process.platform === 'darwin' ? ['--use-mock-keychain'] : [])], ...(exe && { executablePath: path.resolve(exe) }), env });
    page = await app.firstWindow();
    page.setDefaultTimeout(30000);
    await page.waitForFunction(() => document.body);
    await resizeWindow(app, page, 1400, 900).catch(() => {});
    await showAgentView(page, 'Codex');
    input = page.locator('form.composer textarea');
  };
  await launch();
  const ready = (timeout = 30000) => page.waitForFunction(() => { const el = document.querySelector('form.composer textarea'); return el && !el.matches(':disabled, [aria-disabled="true"]'); }, null, { timeout });
  const waitReply = (needle, timeout = 40000) => page.waitForFunction(text => [...document.querySelectorAll('article.message-assistant:not([data-leaving])')].some(el => el.innerText.replace(/\s+/gu, '').includes(text)), flat(needle), { timeout });
  const send = async text => { await ready(); await input.fill(text); await page.locator('form.composer .send-button').click(); };
  const rowStatus = status => page.waitForFunction(wanted => document.querySelector('.session-row.active')?.getAttribute('data-status') === wanted, status, { timeout: 30000 });
  const errors = () => page.evaluate(() => [...document.querySelectorAll('.error-banner, [role="alert"], .composer-error')].map(el => el.textContent?.trim()).filter(Boolean));
  const users = () => page.evaluate(() => [...document.querySelectorAll('article.message-user:not([data-leaving])')].map(el => (el.querySelector('.user-text') ?? el).textContent.replace(/\s+/gu, '')));
  const tmux = (...args) => { try { return privateServer.tmux(...args); } catch { return ''; } };
  const pane = () => tmux('list-panes', '-a', '-F', '#{pane_id} #{session_name}').split('\n').find(line => / lectern-codex-/.test(line))?.split(' ')[0];
  /** A Codex CLI conversation never reads another CLI's name (fixtures/agent-wording.mjs). */
  const ownWords = async where => assert.deepEqual(await cliMentions(page, ['Claude', 'Antigravity']), [], `no other CLI named in the Codex conversation (${where})`);
  const dump = async error => {
    console.error('FAILED', error?.message ?? error);
    const id = pane();
    // The whole pane (40 rows): a dialog of Codex's may be at its top (the side's archive question).
    console.error('PANE\n' + (id ? tmux('capture-pane', '-p', '-t', id) : '(none)').split('\n').filter(l => l.trim()).join('\n'));
    console.error('UI', JSON.stringify({ errors: await errors().catch(() => []), status: await page.evaluate(() => document.querySelector('.session-row.active')?.getAttribute('data-status')).catch(() => ''),
      prompts: await users().catch(() => []), toasts: await page.evaluate(() => [...document.querySelectorAll('.toast, [role="alert"], [role="status"]')].map(el => el.textContent?.trim()).filter(Boolean)).catch(() => []) }));
    console.error('FAKE', JSON.stringify(fake.requests.slice(-6).map(({ kind, plan, step }) => ({ kind, plan, step }))));
  };
  /** Rewinds to the user message holding `prompt` (Codex puts it back into its box, Lectern into its own), edits it, sends. */
  const rewindAndSend = async (prompt, edited) => {
    await ready();
    const message = page.locator('article.message-user:not([data-leaving])').filter({ hasText: prompt.split('\n')[0] }).last();
    await message.hover();
    await message.locator('button.message-rewind').click();
    await page.waitForFunction(text => (document.querySelector('form.composer textarea')?.value ?? '').replace(/\s+/gu, '') === text, flat(prompt), { timeout: 30000 });
    await page.waitForTimeout(1500);
    assert.equal(flat(await input.inputValue()), flat(prompt), 'the prompt stays in the box while it is edited');
    await input.fill(edited);
    await page.locator('form.composer .send-button').click();
    await waitReply(`REPLY to: ${edited}`).catch(async error => { throw new Error(`${error.message}; errors: ${JSON.stringify(await errors())}`); });
    assert.deepEqual(await errors(), [], 'no error after sending the edited prompt');
    assert.ok(!(await users()).includes(flat(prompt)), 'the rewound prompt is gone');
  };
  try {
    step('a chat; the / list is Codex\'s; an unknown command is refused before it is typed');
    await page.getByRole('button', { name: '在 work 新建对话' }).click();
    await send('first prompt');
    await waitReply('REPLY to: first prompt');
    await ready();
    await input.fill('/');
    const options = page.locator('.composer-completion [role="option"]');
    await options.first().waitFor({ timeout: 20000 });
    const listed = await options.allInnerTexts();
    assert.ok(['/compact', '/side', '/goal', '/review'].every(name => listed.some(row => row.startsWith(name))), JSON.stringify(listed));
    assert.ok(!listed.some(row => /^\/(?:context|cost|permissions)\b/.test(row)), 'no command of another CLI, none that opens a panel');
    await input.fill('/foo bar');
    await page.locator('form.composer .send-button').click();
    await page.waitForFunction(() => /Codex CLI 没有 \/foo/.test(document.body.innerText), null, { timeout: 10000 });
    assert.equal(await input.inputValue(), '/foo bar', 'the text stays in the box');

    step('rewind to the last, a many-line and the first prompt, each rewritten and sent');
    for (const prompt of ['second line one\nsecond line two', 'third prompt']) { await send(prompt); await waitReply(`REPLY to: ${prompt}`); }
    await rewindAndSend('third prompt', 'third rewritten');
    await rewindAndSend('second line one\nsecond line two', 'second rewritten');
    await rewindAndSend('first prompt', 'first rewritten');
    await ownWords('after the rewinds');

    step('/compact: its receipt says it was typed, how long it took and the context before and after');
    await send('more context cx:ctx');
    await waitReply('A reply with context.');
    await send('/compact');
    const receipt = page.locator('[data-compact-receipt]:not([data-leaving])');
    await receipt.waitFor({ timeout: 60000 });
    // Codex's screen may show the turn a moment after its rollout ended it (a loaded machine): the receipt gives way to the
    // 正在回复 pill meanwhile and comes back closed. Read and opened once the conversation is idle.
    await rowStatus('idle');
    await receipt.waitFor({ timeout: 30000 });
    const closed = await receipt.locator('summary').innerText();
    assert.match(closed, /上次压缩完成/);
    assert.match(closed, /用时 \S+/);
    assert.match(closed, /上下文 50\.?\d*k → \S+/, closed);
    await receipt.locator('summary').click();
    assert.match(await receipt.innerText(), /手动压缩/);

    step('/goal: set, pursued, met');
    await send('/goal write the tests cx:gp');
    await page.locator('details.goal-status[data-goal-status="met"]').waitFor({ timeout: 60000 });
    await ownWords('the goal met');

    step('during a reply: a queued message taken back into the box, queued again and sent now (a steer)');
    await send('hold me cx:hold');
    await rowStatus('working');
    await input.fill('queued once');
    await page.locator('form.composer .composer-turn-action').first().click();
    const queue = page.locator('section.turn-queue:not([data-leaving])');
    await queue.waitFor({ timeout: 15000 });
    await queue.locator('[data-withdraw-queue]').click();
    await page.waitForFunction(() => document.querySelector('form.composer textarea')?.value === 'queued once', null, { timeout: 30000 });
    await queue.waitFor({ state: 'detached', timeout: 15000 });
    await page.locator('form.composer .composer-turn-action').first().click();
    await queue.waitFor({ timeout: 15000 });
    await queue.locator('button', { hasText: '立即发送队列' }).click();
    // Codex holds a steer until the model's next step: released, it goes into the same turn.
    await page.waitForTimeout(1000);
    fake.release('hold');
    await page.locator('article.message-user:not([data-leaving])', { hasText: 'queued once' }).waitFor({ timeout: 40000 });
    await rowStatus('idle');
    assert.equal((await users()).filter(text => text === 'queuedonce').length, 1, `sent once: ${JSON.stringify(await users())}`);
    assert.ok(JSON.stringify(fake.requests.at(-1)?.body ?? '').includes('queued once'));
    await ownWords('the queue');

    step('/review: a card with what it reviewed and its verdict, the findings as the reply');
    await send('/review check the change cx:rv');
    const card = page.locator('.review-card[data-review-state="done"]:not([data-leaving])');
    await card.waitFor({ timeout: 40000 });
    assert.match(await card.innerText(), /代码审查[\s\S]*check the change[\s\S]*1 条意见[\s\S]*P2[\s\S]*patch is incorrect/);
    await waitReply('Missing newline');
    assert.ok(!(await users()).some(text => text.includes('checkthechange')), 'the reviewer\'s prompt is not shown as the user\'s');

    step('/side: the answer in Lectern\'s side panel, Codex\'s side closed again');
    await rowStatus('idle');
    await send('/side what is this cx:side');
    const panel = page.locator('section.btw-panel[data-btw-status="done"]');
    await panel.waitFor({ timeout: 40000 });
    assert.match(await panel.innerText(), /side answer line 1[\s\S]*side answer line 2/);
    await page.waitForFunction(() => document.querySelector('.session-row.active')?.getAttribute('data-status') === 'idle', null, { timeout: 30000 });
    await ownWords('the side panel');
    // Codex's own side closed (archived): the main box is back whole, nothing of the side or its question left.
    const mainBack = screen => !/Ask a follow-up question|This will remove it from Side chats|Archive this session\?/u.test(screen) && /^─{60,}/mu.test(screen);
    for (const end = Date.now() + 15000; !mainBack(tmux('capture-pane', '-p', '-t', pane())); await page.waitForTimeout(250))
      if (Date.now() > end) throw new Error('Codex\'s side is still open in its pane');
    await panel.locator('button.btw-close').click();

    step('rename, close, reopen: the title stays');
    await ready();
    await page.locator('.session-row.active').press('F2');
    const renaming = page.getByRole('dialog', { name: '重命名会话', exact: true });
    await renaming.getByRole('textbox', { name: '会话名称' }).fill('Codex 改名');
    await renaming.getByRole('button', { name: '保存', exact: true }).click();
    await renaming.waitFor({ state: 'hidden', timeout: 30000 });
    await page.waitForFunction(() => document.querySelector('.session-row.active .session-title')?.textContent === 'Codex 改名', null, { timeout: 30000 });
    await page.locator('button.editor-action[aria-label="关闭当前对话"]').first().click();
    await page.locator('dialog.confirm-action[open]').getByRole('button', { name: '关闭对话', exact: true }).click();
    await page.getByRole('button', { name: '续接会话', exact: true }).waitFor({ timeout: 30000 });
    await page.waitForFunction(() => document.querySelector('.session-row.active .session-title')?.textContent === 'Codex 改名', null, { timeout: 30000 });
    await app.close();
    await launch();
    await page.waitForFunction(() => document.querySelector('.session-row.active .session-title')?.textContent === 'Codex 改名', null, { timeout: 30000 });
    // Renamed again as a saved conversation (no session started for it).
    await page.locator('.session-row.active').press('F2');
    const again = page.getByRole('dialog', { name: '重命名会话', exact: true });
    await again.getByRole('textbox', { name: '会话名称' }).fill('Codex 已保存改名');
    await again.getByRole('button', { name: '保存', exact: true }).click();
    await again.waitFor({ state: 'hidden', timeout: 30000 });
    await page.waitForFunction(() => document.querySelector('.session-row.active .session-title')?.textContent === 'Codex 已保存改名', null, { timeout: 30000 });
    assert.equal(pane(), undefined, 'no pane started for a saved rename');
    await ownWords('renamed and reopened');
  } catch (error) { await dump(error); await page.screenshot({ path: path.join(root, 'failure.png') }).catch(() => {}); throw error; }
  console.log(JSON.stringify({ ok: true, steps: ['/ list and unknown command', 'rewinds', 'compact receipt', 'goal', 'withdraw and send now', 'review card', 'side panel', 'rename kept'] }));
} finally {
  fake.release('hold');
  await app?.close().catch(() => {});
  await stopCodexServer(privateServer);
  await sandbox.remove();
  await fake.close();
  if (!process.env.LECTERN_KEEP_E2E) await rm(root, { recursive: true, force: true });
}
