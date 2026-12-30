// npm run build && node scripts/agy-ui-e2e.mjs [packaged-executable]
// The desktop app with Antigravity CLI folders: the installed agy (AGY_BIN, PATH or ~/.local/bin)
// in an isolated HOME, a loopback fake model gateway (scripts/agy-matrix/fake-gateway.mjs) and a
// private tmux. No real model request; nothing reads the real ~/.gemini.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron, resizeWindow } from './fixtures/electron.mjs';
import { closeSide, sidePanel } from './fixtures/side-panel.mjs';
import { openKept } from './fixtures/tabs.mjs';
import { createPrivateTmux } from './fixtures/private-tmux.mjs';
import { claudeMentions } from './fixtures/agent-wording.mjs';
import { startGateway } from './agy-matrix/fake-gateway.mjs';
import { agySandbox, askBeforeTools, findAgy, stopAgyServer } from './agy-matrix/sandbox.mjs';
import { showAgentView } from './fixtures/agent-view.mjs';

const agy = findAgy();
if (!agy) { console.log('SKIP agy-ui-e2e: agy is not installed'); process.exit(0); }
const plans = {
  SLOW: [{ chunks: [{ text: 'slow one\n' }, { text: 'slow two', delay: 3000 }] }],
  ASK: [{ calls: [{ name: 'ask_question', args: { questions: [{ question: 'Which color do you prefer?', options: ['(Recommended) Blue', 'Green', 'Red'] }] } }] }, { text: 'Got the answer.' }],
  LAGGY: [{ chunks: [{ text: 'laggy one\n' }, { text: 'laggy two', delay: 4000 }] }],
  // Its end comes well after its first part: another conversation shows before it, even on a slow runner.
  UNREAD: [{ chunks: [{ text: 'unread one\n' }, { text: 'unread two', delay: 12000 }] }],
  HOLD: [{ chunks: [{ text: 'Starting a slow reply…\n' }, { text: 'never shown', delay: 60000 }] }],
  TOOL_RUN: [{ chunks: [{ text: 'Running it.' }], calls: [{ name: 'run_command', args: { CommandLine: 'echo from-tool > tool.txt', toolSummary: 'Write tool.txt', WaitMsBeforeAsync: 10000 } }] }, { text: 'Command done.' }],
  PICK: [{ calls: [{ name: 'ask_question', args: { questions: [{ question: 'Pick a color?', options: ['Blue', 'Green', 'Red'] }] } }] }, { text: 'Picked.' }],
  SUBAGENT: [{ text: 'Delegating.', calls: [{ name: 'invoke_subagent', args: { TypeName: 'self', Role: 'Greeting Helper', Prompt: 'CHILDJOB say hi' } }] }, { text: 'Main agent done.' }],
  CHILDJOB: [{ text: 'Hi from the subagent.' }],
  // A subagent that reports to its parent with send_message, then ends (agy's image-generator does): agy sends no
  // "has gone idle" after it, only its own index says it is idle.
  DELEGATE: [{ text: 'Delegating.', calls: [{ name: 'invoke_subagent', args: { TypeName: 'self', Role: 'Image Generator', Prompt: 'CHILDREPORT draw it' } }] },
    { text: 'Waiting for the image.' }],
  CHILDREPORT: [{ text: 'Drawing.', calls: [{ name: 'send_message', args: { Recipient: '$PARENT', Message: 'Generated image: /tmp/fake.png' } }] },
    { text: 'Report sent to the parent.' }],
  GOALX: [{ chunks: [{ text: 'working on it\n' }, { text: 'still going', delay: 5000 }] }, { text: 'all done <!-- GOAL_COMPLETE -->' }],
  // A turn of several steps (update_steps between them): "send queue now" puts the queue in before its next step.
  FLUSH: [{ text: 'Flush turn starts.', calls: [{ name: 'update_steps', args: { steps: [{ title: 'Wait', status: 'in_progress' }] } }] },
    { chunks: [{ text: 'Still on the first step.', delay: 8000 }], calls: [{ name: 'update_steps', args: { steps: [{ title: 'Wait', status: 'done' }] } }] },
    { text: 'Flush turn finished alone.' }],
  // Held while its queue is taken back into Lectern's box ("撤回到输入框").
  WITHDRAW: [{ chunks: [{ text: 'Withdraw reply starts.\n' }, { text: 'Withdraw reply ends.', delay: 10000 }] }],
  // A command with full access (it does not ask), and after a usual resume (it asks again).
  FULLRUN: [{ calls: [{ name: 'run_command', args: { CommandLine: 'echo full-access >> full-access.txt', toolSummary: 'Append to full-access.txt', WaitMsBeforeAsync: 10000 } }] },
    { text: 'Full access command done.' }],
};
const root = await realpath(await mkdtemp(path.join(process.platform === 'darwin' ? '/tmp' : tmpdir(), 'lectern-agy-ui-')));
const gateway = await startGateway({ plans });
const sandbox = agySandbox({ gatewayPort: gateway.port, root });
const privateServer = createPrivateTmux(path.join(root, 'tmux'));
const profile = path.join(root, 'profile'), trusted = sandbox.folder('agy-project').path, untrusted = sandbox.folder('agy-untrusted').path;
sandbox.trust([trusted]);
let app;
const step = name => console.log(`STEP ${name}`);
try {
  await mkdir(profile, { recursive: true });
  await mkdir(path.join(sandbox.home, '.local', 'bin'), { recursive: true });
  await symlink(agy, path.join(sandbox.home, '.local', 'bin', 'agy'));
  await writeFile(path.join(profile, 'workspaces.json'), JSON.stringify([
    { id: 'agy', name: 'agy 项目', kind: 'local', cwd: trusted, agent: 'agy' },
    { id: 'agy-new', name: 'agy 新目录', kind: 'local', cwd: untrusted, agent: 'agy' }]));
  const env = { ...privateServer.env, ...sandbox.env, LECTERN_LOCALE: 'zh-CN', LECTERN_USER_DATA: profile, LECTERN_DIAGNOSTIC_CONTENT: '0', LECTERN_LOG_DIR: path.join(root, 'diagnostics') };
  delete env.LECTERN_DEV_URL; delete env.ELECTRON_RUN_AS_NODE;
  const exe = process.argv[2];
  let page, input, assistant;
  /** Starts the app (again: a restart, the same profile), recording from its first frame every title the open chat
   * shows: its sidebar row, tab, command center and breadcrumbs (titlesSince). */
  const launch = async () => {
    app = await _electron.launch({ args: [...(exe ? [] : ['.']), ...(process.platform === 'darwin' ? ['--use-mock-keychain'] : [])], ...(exe && { executablePath: path.resolve(exe) }), env });
    page = await app.firstWindow();
    page.setDefaultTimeout(30000);
    await page.waitForFunction(() => document.body);
    await page.evaluate(() => {
      const seen = window.lecternTitles = [];
      const text = selector => document.querySelector(selector)?.textContent?.trim() ?? null;
      const read = () => {
        const now = [text('.session-row.active .session-title'), text('.window-tabs .chat-tab[data-shown] .chat-tab-title')];
        if (JSON.stringify(seen.at(-1)) !== JSON.stringify(now)) seen.push(now);
      };
      read();
      new MutationObserver(read).observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['class', 'data-shown'] });
    });
    await resizeWindow(app, page, 1400, 900).catch(() => {});
    // Antigravity's folders are on their own sidebar tab.
    await showAgentView(page, 'Antigravity');
    input = page.locator('form.composer textarea');
    assistant = page.locator('article.message-assistant:not([data-leaving])');
  };
  await launch();
  const titleMark = () => page.evaluate(() => window.lecternTitles.length);
  /** The open chat's titles since `mark`: never 「新对话」 on the way, `title` everywhere in the end. */
  const titlesKept = async (mark, title, where) => {
    const seen = await page.evaluate(from => window.lecternTitles.slice(Math.max(0, from - 1)), mark);
    assert.ok(!seen.some(row => row.includes('新对话')), `no 「新对话」 while ${where}: ${JSON.stringify(seen)}`);
    assert.deepEqual(seen.at(-1), [title, title], `the title ${where}: ${JSON.stringify(seen)}`);
  };
  const ready = (timeout = 30000) => page.waitForFunction(() => { const el = document.querySelector('form.composer textarea'); return el && !el.matches(':disabled, [aria-disabled="true"]'); }, null, { timeout });
  const lastReply = () => assistant.last().innerText().catch(() => '');
  const waitReply = async (needle, timeout = 30000) => page.waitForFunction(text => [...document.querySelectorAll('article.message-assistant:not([data-leaving])')].some(el => el.innerText.includes(text)), needle, { timeout });
  const send = async text => { await ready(); await input.fill(text); await page.locator('form.composer .send-button').click(); };
  const tmux = (...args) => { try { return privateServer.tmux(...args); } catch { return ''; } };
  const pane = () => tmux('list-panes', '-a', '-F', '#{pane_id} #{session_name}').split('\n').find(line => / lectern-agy-/.test(line))?.split(' ')[0];
  /** An Antigravity conversation never reads "Claude" (fixtures/agent-wording.mjs). */
  const noClaude = async where => assert.deepEqual(await claudeMentions(page), [], `no "Claude" in the Antigravity conversation (${where})`);
  const dump = async error => {
    console.error('FAILED', error?.message ?? error);
    const id = pane();
    console.error('PANE\n' + (id ? tmux('capture-pane', '-p', '-t', id) : '(none)').split('\n').filter(l => l.trim()).slice(-20).join('\n'));
    console.error('UI', JSON.stringify(await page.evaluate(() => ({ status: document.querySelector('.session-row.active')?.getAttribute('data-status'),
      banners: [...document.querySelectorAll('.error-banner, .resume-bar, .notice-banner, [role="alert"]')].map(el => el.textContent?.slice(0, 160)),
      dialogs: [...document.querySelectorAll('dialog[open]')].map(el => el.textContent?.slice(0, 200)),
      terminal: document.querySelector('.terminal-panel')?.textContent?.slice(-400) })).catch(() => ({}))));
    // What agy asked the model for last, and when: a turn that never came shows as a missing request.
    console.error('GATEWAY', JSON.stringify(gateway.requests.slice(-8).map(({ at, plan, step, title, request }) =>
      ({ at, plan: title ? 'title' : plan ?? 'echo', step, request: request.slice(-80) }))));
  };
  try {
    step('new chat and a first reply');
    await page.getByRole('button', { name: '在 agy 项目 新建对话' }).click();
    await send('hello agy');
    await waitReply('REPLY to: hello agy');
    const row = page.locator('.session-row.active');
    await page.waitForFunction(() => document.querySelector('.session-row.active')?.textContent?.includes('Fake title'), null, { timeout: 30000 });
    assert.match(await row.innerText(), /Fake title/);

    step('streaming preview before the reply is saved');
    await send('SLOW stream');
    await waitReply('slow one', 15000);
    assert.doesNotMatch(await lastReply(), /slow two/, 'the first line shows while the rest still streams');
    await waitReply('slow two');

    step('permission card');
    // agy 1.5.29's auto mode runs commands without asking: its default mode asks.
    await ready();
    await askBeforeTools(privateServer.tmux, pane());
    await send('TOOL_RUN now');
    const card = page.locator('section.permission-card:not([data-leaving])');
    await card.waitFor({ timeout: 30000 });
    assert.match(await card.innerText(), /echo from-tool > tool\.txt/);
    const labels = await card.locator('[data-permission-option] strong').allInnerTexts();
    assert.equal(labels[0], 'Yes, run command');
    await noClaude('a permission card');
    await card.locator('[data-permission-option="1"]').click();
    await waitReply('Command done.');
    // The command's row folds with the rest of the work before the answer (ProcessFold).
    await page.locator('details.process-fold details.tool-block[data-tool-name="Bash"]').first().waitFor({ state: 'attached' });

    step('stop');
    await send('HOLD please');
    await waitReply('Starting a slow reply', 15000);
    await page.locator('form.composer .interrupt-button').click();
    await page.waitForFunction(() => document.querySelector('.session-row.active')?.getAttribute('data-status') === 'idle', null, { timeout: 30000 });

    step('queue during a reply');
    await send('LAGGY go');
    await waitReply('laggy one', 15000);
    await input.fill('after the slow one');
    await page.locator('form.composer .composer-turn-action').first().click();
    await page.locator('section.turn-queue:not([data-leaving])').waitFor({ timeout: 10000 });
    await waitReply('REPLY to: after the slow one', 30000);
    step('send the queue now: two queued, alt+m, they go in before the next step');
    await send('FLUSH go');
    await waitReply('Flush turn starts.', 15000);
    for (const text of ['first flushed', 'second flushed']) {
      await input.fill(text);
      await page.locator('form.composer .composer-turn-action').first().click();
      await page.waitForFunction(wanted => [...document.querySelectorAll('section.turn-queue:not([data-leaving]) li')].some(li => li.textContent === wanted), text, { timeout: 10000 });
    }
    await page.locator('section.turn-queue:not([data-leaving]) button', { hasText: '立即发送队列' }).click();
    await page.locator('section.turn-queue [data-queue-sending]').waitFor({ timeout: 10000 });
    await waitReply('REPLY to: first flushed', 30000);
    assert.ok(await page.locator('article.message-user:not([data-leaving])', { hasText: 'second flushed' }).count(), 'the queue went in as one message');
    assert.equal(await page.locator('article.message-assistant:not([data-leaving])', { hasText: 'Flush turn finished alone.' }).count(), 0,
      'it went in before the turn\'s next step, not after the turn');
    step('back to the box: two queued (one of two lines) taken back into Lectern\'s box, the reply ends with nothing sent');
    await send('WITHDRAW go');
    await waitReply('Withdraw reply starts.', 15000);
    for (const text of ['first taken back\nwith a second line', 'second taken back']) {
      await input.fill(text);
      await page.locator('form.composer .composer-turn-action').first().click();
      await page.waitForFunction(() => (document.querySelector('form.composer textarea')?.value ?? 'x') === '', null, { timeout: 10000 });
    }
    await page.waitForFunction(() => document.querySelectorAll('section.turn-queue:not([data-leaving]) li').length === 2, null, { timeout: 10000 });
    await page.locator('section.turn-queue:not([data-leaving]) [data-withdraw-queue]').click();
    await page.waitForFunction(wanted => document.querySelector('form.composer textarea')?.value === wanted, 'first taken back\nwith a second line\nsecond taken back', { timeout: 15000 });
    await page.locator('section.turn-queue').waitFor({ state: 'detached', timeout: 10000 });
    await waitReply('Withdraw reply ends.', 30000);
    await page.waitForFunction(() => document.querySelector('.session-row.active')?.getAttribute('data-status') === 'idle', null, { timeout: 30000 });
    await new Promise(resolve => setTimeout(resolve, 2000));
    assert.equal(await page.locator('article.message-user:not([data-leaving])', { hasText: 'taken back' }).count(), 0, 'nothing of the queue was sent');
    assert.ok(!gateway.requests.some(request => request.request.includes('taken back')), 'the model never saw the queue');
    assert.equal(tmux('capture-pane', '-p', '-t', pane()).split('\n').filter(line => /^> \S/u.test(line)).some(line => line.includes('taken back')), false, 'agy\'s box is empty');
    await input.fill('');
    step('switch the model from the picker');
    await ready();
    await page.waitForFunction(() => document.querySelector('.session-settings')?.getAttribute('data-setting-initialization') === 'ready', null, { timeout: 30000 });
    await page.locator('button[data-setting-kind="model"]').click();
    const other = page.locator('.setting-options button[role="option"]', { hasText: 'Other Model' });
    await other.waitFor({ timeout: 30000 });
    await other.click();
    await page.waitForFunction(() => document.querySelector('button[data-setting-kind="model"]')?.textContent?.includes('Other Model'), null, { timeout: 30000 });
    step('the terminal view shows agy\'s own screen');
    await page.getByTitle('查看终端原屏').click();
    await page.locator('.terminal-panel pre').waitFor();
    await page.waitForFunction(() => /REPLY to: after the slow one/.test(document.querySelector('.terminal-panel pre')?.textContent ?? ''), null, { timeout: 15000 });
    await page.getByTitle('查看终端原屏').click();
    await page.locator('.terminal-panel').waitFor({ state: 'detached' });
    step('a /btw side question');
    await send('/btw what is two plus two');
    const panel = page.locator('section.btw-panel[data-btw-status="done"]');
    await panel.waitFor({ timeout: 40000 });
    assert.match(await panel.innerText(), /REPLY to: what is two plus two/);
    await noClaude('a side question answered');
    await ready();
    step('a question card');
    await send('ASK which');
    const question = page.locator('section.permission-card:not([data-leaving])');
    await question.waitFor({ timeout: 30000 });
    assert.match(await question.innerText(), /Which color do you prefer\?/);
    await noClaude('a question card');
    await question.locator('[data-permission-option="2"]').click();
    await waitReply('Got the answer.');

    step('a written-in answer from the question card');
    await send('PICK write');
    const pick = page.locator('section.permission-card:not([data-leaving])');
    await pick.waitFor({ timeout: 30000 });
    await pick.locator('[data-permission-option="4"]').click();
    // Digits are text in the field, not choices.
    await pick.locator('[data-permission-write-in] input').fill('Purple 42');
    await pick.locator('[data-permission-write-in] button[type="submit"]').click();
    await waitReply('Picked.');
    assert.match(tmux('capture-pane', '-p', '-t', pane()), /Purple 42/);

    step('a subagent, opened in the subagent column');
    await send('SUBAGENT go');
    await waitReply('[SUBAGENT done]', 40000);
    if (!await page.locator('.activity-float').isVisible()) await page.locator('.activity-float-pill').click();
    const agents = page.locator('.activity-float-section').filter({ has: page.locator('.activity-float-title', { hasText: '子代理' }) });
    await agents.waitFor({ timeout: 30000 });
    await agents.locator('.activity-float-toggle').click();
    const agentCard = page.locator('article.activity-card[data-activity-state="completed"]', { hasText: 'Greeting Helper' }).first();
    await agentCard.locator('.activity-open-conversation').click();
    const column = sidePanel(page);
    await column.locator('article.message-user', { hasText: 'CHILDJOB say hi' }).waitFor({ timeout: 30000 })
      .catch(async error => { console.error('COLUMN', (await column.innerText().catch(() => '(none)')).slice(0, 800)); throw error; });
    await column.locator('article.message-assistant', { hasText: 'Hi from the subagent.' }).waitFor();
    await noClaude('a subagent in the task column');
    await closeSide(page);
    // Fold the activity card back so it covers nothing later.
    const fold = page.locator('.activity-float-anchor button[aria-label="收起会话活动"]');
    if (await fold.count()) await fold.click();

    step('a subagent that reports back with a message and ends: no "gone idle" from agy, done as agy lists it');
    await send('DELEGATE go');
    await waitReply('[DELEGATE done]', 40000);
    // The sidebar row, the notice over the chat and the activity pill: nothing still running once agy lists it idle.
    await page.waitForFunction(() => !/子代理/.test(document.querySelector('.session-row.active')?.textContent ?? '')
      && !document.querySelector('.desk-pane[data-active="true"]')?.textContent?.includes('后台代理仍在运行'), null, { timeout: 15000 })
      .catch(async error => { console.error('ROW', await page.locator('.session-row.active').innerText()); throw error; });

    step('a goal: agy\'s way to end it while it runs, then met');
    await send('/goal GOALX finish');
    const goal = page.locator('details.goal-status[data-goal-status="active"]');
    await goal.waitFor({ timeout: 30000 });
    await goal.locator('summary').click();
    await goal.locator('[data-goal-clear-note]').waitFor();
    await noClaude('a goal running');
    assert.equal(await goal.locator('[data-goal-clear]').count(), 0, 'no clear button: agy has no /goal clear');
    await page.locator('details.goal-status[data-goal-status="met"]').waitFor({ timeout: 40000 });
    assert.doesNotMatch(await lastReply(), /GOAL_COMPLETE/);

    step('rename the running conversation from the sidebar');
    await ready();
    await page.locator('.session-row.active').press('F2');
    const renaming = page.getByRole('dialog', { name: '重命名会话', exact: true });
    await renaming.getByRole('textbox', { name: '会话名称' }).fill('agy 改名');
    await renaming.getByRole('button', { name: '保存', exact: true }).click();
    await renaming.waitFor({ state: 'hidden', timeout: 30000 });
    await page.waitForFunction(() => document.querySelector('.session-row.active .session-title')?.textContent === 'agy 改名', null, { timeout: 30000 });

    step('close the conversation, restart the app, then resume it');
    await ready();
    const closing = await titleMark();
    await page.locator('button.editor-action[aria-label="关闭当前对话"]').first().click();
    await page.locator('dialog.confirm-action[open]').getByRole('button', { name: '关闭对话', exact: true }).click();
    const resume = () => page.getByRole('button', { name: '续接会话', exact: true });
    await resume().waitFor({ timeout: 30000 });
    await noClaude('closed, the resume bar shown');
    // The renamed title stays: closing used to show 「新对话」 in the row, the tab and the title bar until the folder's
    // next read, and after a restart the closed new chat (its id Lectern's own) named no conversation.
    await page.waitForTimeout(1500);
    await titlesKept(closing, 'agy 改名', 'closing');
    const chatId = await page.locator('.session-row.active').getAttribute('data-session-id');
    await app.close();
    // A new chat keeps what its draft chose (no file here), so its resumes don't ask; one Lectern has no record for
    // (from before 0.5.0, or started elsewhere) asks on its first resume: the records go to make it that one.
    const settingsRecords = path.join(profile, 'conversation-settings.json');
    const kept = JSON.parse(await readFile(settingsRecords, 'utf8'));
    assert.deepEqual(kept[JSON.stringify(['local', null, null, chatId])], { settingsFile: null }, 'the new chat kept its draft\'s choice');
    for (const key of Object.keys(kept)) if (key.startsWith('[')) delete kept[key];
    await writeFile(settingsRecords, JSON.stringify(kept));
    await launch();
    await page.locator('article.message-user:not([data-leaving])', { hasText: 'hello agy' }).first().waitFor({ timeout: 30000 });
    await page.waitForFunction(() => document.querySelector('.session-row.active .session-title')?.textContent === 'agy 改名', null, { timeout: 30000 });
    await titlesKept(0, 'agy 改名', 'restarting');
    await resume().click();
    // The first resume of a conversation without a record asks for a settings file, in agy's words.
    const firstResume = page.getByRole('dialog', { name: '续接前设置配置文件', exact: true });
    await firstResume.waitFor({ timeout: 30000 });
    assert.match(await firstResume.locator('input').getAttribute('placeholder'), /antigravity-cli\/settings\.json/);
    assert.match(await firstResume.innerText(), /Antigravity CLI/);
    assert.doesNotMatch(await firstResume.innerText(), /\bagy\b/);
    await firstResume.getByRole('button', { name: '续接', exact: true }).click();
    await ready(60000);
    await send('after resume');
    await waitReply('REPLY to: after resume');
    step('rewind to an earlier prompt, then send it edited');
    await ready();
    const first = page.locator('article.message-user:not([data-leaving])', { hasText: 'hello agy' }).first();
    await first.hover();
    await first.locator('button.message-rewind').click();
    await page.waitForFunction(() => document.querySelector('form.composer textarea')?.value === 'hello agy', null, { timeout: 30000 });
    await page.waitForFunction(() => ![...document.querySelectorAll('article.message-user:not([data-leaving])')].some(el => el.innerText.includes('SLOW stream')), null, { timeout: 30000 });
    await input.fill('hello again');
    await page.locator('form.composer .send-button').click();
    await waitReply('REPLY to: hello again');
    assert.equal(await page.locator('article.message-user:not([data-leaving])', { hasText: 'SLOW stream' }).count(), 0, 'the turns after the rewind are gone');

    step('/fork: the pane goes on with the fork, the original resumes beside it');
    await ready();
    const original = await page.locator('.session-row.active').getAttribute('data-session-id');
    await send('/fork');
    await page.waitForFunction(id => { const row = document.querySelector('.session-row.active'); return row && row.getAttribute('data-session-id') !== id; }, original, { timeout: 60000 });
    const forked = await page.locator('.session-row.active').getAttribute('data-session-id');
    await page.waitForFunction(id => ['idle', 'working'].includes(document.querySelector(`.session-row[data-session-id="${id}"]`)?.getAttribute('data-status') ?? ''), original, { timeout: 60000 });
    // Right after /fork (before sending anything in the fork), the pre-fork context must already be visible.
    await waitReply('REPLY to: hello again', 30000);
    await send('after the fork');
    await waitReply('REPLY to: after the fork');
    assert.ok(await page.locator('article.message-assistant:not([data-leaving])', { hasText: 'REPLY to: hello again' }).count() > 0, 'pre-fork reply stays visible after post-fork turn');

    step('a reply that ends while another conversation shows is unread');
    const sentAt = Date.now();
    await send('UNREAD go');
    await waitReply('unread one', 15000);
    // Only a reply that ends while another conversation shows is unread: it must still be going when that one shows
    // (macOS CI once showed the first part only after a 3 s reply had ended).
    const shownAfter = Date.now() - sentAt;
    console.log(`the first part showed ${shownAfter} ms after sending`);
    assert.equal(await page.locator(`.session-row[data-session-id="${forked}"]`).getAttribute('data-status'), 'working',
      `still replying when another conversation shows (first part after ${shownAfter} ms)`);
    await openKept(page, original);
    await page.waitForFunction(id => document.querySelector(`.session-row[data-session-id="${id}"]`)?.getAttribute('data-unread') === 'true', forked, { timeout: 60000 });
    await page.locator(`.session-row[data-session-id="${forked}"]`).click();
    await page.waitForFunction(id => document.querySelector(`.session-row[data-session-id="${id}"]`)?.getAttribute('data-unread') !== 'true', forked, { timeout: 30000 });

    step('reload the running conversation from the sidebar: read afresh, its pane untouched');
    await ready();
    await waitReply('unread two', 30000);
    const shown = await page.locator('.conversation-scroll').elementHandle();
    const panes = tmux('list-panes', '-a', '-F', '#{pane_id} #{pane_pid}');
    await page.locator(`.session-row[data-session-id="${forked}"]`).click({ button: 'right' });
    await page.locator('.context-menu:popover-open').getByRole('menuitem', { name: '重新加载对话', exact: true }).click();
    await page.waitForFunction(old => !old.isConnected, shown);
    await shown.dispose();
    // A new reader of agy's conversation reads it from its tail again (it used to go on from the old one's offset: nothing).
    await waitReply('unread two', 30000);
    await waitReply('REPLY to: after the fork', 30000);
    await waitReply('REPLY to: hello again', 30000);
    await ready();
    assert.equal(tmux('list-panes', '-a', '-F', '#{pane_id} #{pane_pid}'), panes, 'the panes and their processes are untouched');

    step('resume with full access: agy with --dangerously-skip-permissions, its badge, commands without asking; closed, a usual resume asks again');
    await ready();
    const mode = () => page.locator('.session-execution-mode').getAttribute('data-execution-mode');
    const usualMode = await mode();
    assert.notEqual(usualMode, 'bypassPermissions');
    console.log(`the mode before: ${usualMode}`);
    /** The command line of the agy in this conversation's pane (it execs agy) and the pane's full-access option. */
    const launched = () => {
      const [id, pid] = tmux('list-panes', '-a', '-F', '#{pane_id} #{pane_pid} #{session_name}').split('\n')
        .find(line => line.split(' ')[2]?.startsWith(`lectern-agy-${forked.slice(0, 8)}-`))?.split(' ') ?? [];
      if (!id) return { args: '', bypass: '' };
      return { args: execFileSync('ps', ['-o', 'args=', '-p', pid], { encoding: 'utf8' }).trim(), bypass: tmux('show-options', '-p', '-v', '-t', id, '@lectern_agy_bypass').trim() };
    };
    const closeChat = async () => {
      await page.locator('button.editor-action[aria-label="关闭当前对话"]').first().click();
      await page.locator('dialog.confirm-action[open]').getByRole('button', { name: '关闭对话', exact: true }).click();
      await resume().waitFor({ timeout: 30000 });
    };
    /** Resumes from the resume bar (with full access or as usual), through the settings file asked for a first resume. */
    const resumeAs = async bypass => {
      await page.locator(`.resume-bar button${bypass ? '.resume-bypass' : ':not(.resume-bypass)'}`).first().click();
      const asked = page.getByRole('dialog', { name: '续接前设置配置文件', exact: true });
      await Promise.race([asked.waitFor({ timeout: 60000 }).then(() => asked.getByRole('button', { name: '续接', exact: true }).click(), () => {}),
        page.waitForFunction(() => !document.querySelector('.resume-bar:not([data-leaving])'), null, { timeout: 60000 })]);
      await ready(60000);
    };
    // Each card seen from here on (a command that asks).
    await page.evaluate(() => {
      window.lecternCards = 0;
      new MutationObserver(() => { if (document.querySelector('section.permission-card:not([data-leaving])')) window.lecternCards++; })
        .observe(document.body, { subtree: true, childList: true });
    });
    await closeChat();
    // The resume bar offers it, in Antigravity CLI's words.
    const offer = page.locator('.resume-bar button.resume-bypass');
    assert.match(await offer.getAttribute('data-tip-detail') ?? await offer.getAttribute('title') ?? '', /Antigravity CLI/);
    await noClaude('the resume bar with full access');
    await resumeAs(true);
    assert.match(launched().args, /(^|\s)--dangerously-skip-permissions(\s|$)/);
    assert.equal(launched().bypass, '1');
    await page.waitForFunction(() => document.querySelector('.session-execution-mode')?.getAttribute('data-execution-mode') === 'bypassPermissions', null, { timeout: 30000 });
    const badge = page.locator('.session-execution-mode');
    assert.match(await badge.innerText(), /完全放行/);
    assert.match(await badge.getAttribute('data-tip-detail') ?? '', /--dangerously-skip-permissions/);
    assert.doesNotMatch(await badge.getAttribute('data-tip-detail') ?? '', /自动拒绝/, 'Antigravity CLI\'s own words, not Claude Code\'s');
    await noClaude('the full access badge');
    // No card: the command runs as it is.
    await send('FULLRUN with full access');
    await waitReply('Full access command done.', 40000);
    assert.equal(await page.evaluate(() => window.lecternCards), 0, 'no permission card with full access');
    assert.ok(existsSync(path.join(trusted, 'full-access.txt')), 'the command ran');
    // Closed, a usual resume: agy without the flag, the mode it had, and the command asks again.
    await closeChat();
    await resumeAs(false);
    assert.doesNotMatch(launched().args, /--dangerously-skip-permissions/);
    assert.equal(launched().bypass, '');
    await page.waitForFunction(mode => document.querySelector('.session-execution-mode')?.getAttribute('data-execution-mode') === mode, usualMode, { timeout: 30000 });
    if (usualMode === 'default') {
      await send('FULLRUN asked again');
      const asks = page.locator('section.permission-card:not([data-leaving])');
      await asks.waitFor({ timeout: 30000 });
      assert.match(await asks.innerText(), /echo full-access >> full-access\.txt/);
      await asks.locator('[data-permission-option="1"]').click();
      await page.waitForFunction(() => [...document.querySelectorAll('article.message-assistant:not([data-leaving])')]
        .filter(el => el.innerText.includes('Full access command done.')).length >= 2, null, { timeout: 40000 });
    }
  } catch (error) { await dump(error); await page.screenshot({ path: path.join(root, 'failure.png') }).catch(() => {}); throw error; }
  try {
    step('folder trust declined on its card ("No, exit"): agy ends, the new chat is back with the message in its box');
    await page.getByRole('button', { name: '在 agy 新目录 新建对话' }).click();
    const panesIn = dir => tmux('list-panes', '-a', '-F', '#{pane_id} #{pane_current_path}').split('\n').filter(line => line.endsWith(` ${dir}`));
    await send('declined first');
    const declineCard = page.locator('section.permission-card:not([data-leaving])');
    await declineCard.waitFor({ timeout: 30000 });
    assert.match(await declineCard.innerText(), /Do you trust the contents of this project\?/);
    await declineCard.locator('[data-permission-option="2"]').click();
    await page.waitForFunction(() => document.querySelector('form.composer textarea')?.value === 'declined first', null, { timeout: 30000 });
    for (const end = Date.now() + 5000; panesIn(untrusted).length && Date.now() < end;) await page.waitForTimeout(100);
    assert.deepEqual(panesIn(untrusted), [], 'agy ended');
    assert.equal(await page.getByText('新对话没有启动成功', { exact: false }).count(), 0, 'the user ended it: no error');
    await input.fill('');

    step('a settings file for a new chat, folder trust as a card, then the first message');
    await page.getByRole('button', { name: '在 agy 新目录 新建对话' }).click();
    // agy checks the file (it refuses unknown keys); this one starts the chat on the other model.
    const settingsFile = path.join(root, 'agy-settings.json');
    await writeFile(settingsFile, JSON.stringify({ model: 'Other Model' }));
    await page.locator('button[data-setting-kind="file"]').click();
    const fileMenu = page.locator('.settings-file-menu');
    await fileMenu.locator('input').fill(settingsFile);
    await fileMenu.getByRole('button', { name: '应用', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('button[data-setting-kind="file"]')?.textContent?.includes('agy-settings.json'), null, { timeout: 30000 });
    await send('hello trust');
    const trust = page.locator('section.permission-card:not([data-leaving])');
    await trust.waitFor({ timeout: 30000 });
    assert.match(await trust.innerText(), /Do you trust the contents of this project\?/);
    await noClaude('folder trust as a card');
    await trust.locator('[data-permission-option="1"]').click();
    await waitReply('REPLY to: hello trust', 40000);
    await page.waitForFunction(() => document.querySelector('button[data-setting-kind="model"]')?.textContent?.includes('Other Model'), null, { timeout: 30000 });

    step('the draft\'s settings file stays with the chat: closed and resumed, nothing asked, agy starts with it again');
    await ready();
    const withFile = await page.locator('.session-row.active').getAttribute('data-session-id');
    await page.locator('button.editor-action[aria-label="关闭当前对话"]').first().click();
    await page.locator('dialog.confirm-action[open]').getByRole('button', { name: '关闭对话', exact: true }).click();
    const resumeFile = page.getByRole('button', { name: '续接会话', exact: true });
    await resumeFile.waitFor({ timeout: 30000 });
    // Any settings dialog from here on: the first resume's question would be one.
    await page.evaluate(() => {
      window.lecternAsked = 0;
      new MutationObserver(() => { if (document.querySelector('dialog.settings-file-dialog[open]')) window.lecternAsked++; })
        .observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['open'] });
    });
    await resumeFile.click();
    await ready(60000);
    assert.equal(await page.evaluate(() => window.lecternAsked), 0, 'the resume asked nothing: the chat kept its file');
    // agy runs with the file again: merged with Lectern's status line into a private copy (without it, inline JSON).
    const [, filePid] = tmux('list-panes', '-a', '-F', '#{pane_id} #{pane_pid} #{session_name}').split('\n')
      .find(line => line.split(' ')[2]?.startsWith(`lectern-agy-${withFile.slice(0, 8)}-`))?.split(' ') ?? [];
    assert.ok(filePid, 'the resumed chat has a pane');
    assert.match(execFileSync('ps', ['-o', 'args=', '-p', filePid], { encoding: 'utf8' }), /(^|\s)--settings[ =]\S*\/lectern-settings-\d+\/[0-9a-f-]{36}\.json(\s|$)/);
    await page.waitForFunction(() => document.querySelector('button[data-setting-kind="model"]')?.textContent?.includes('Other Model'), null, { timeout: 30000 });
    // The sidebar's entry for it names the file.
    await page.locator(`.session-row[data-session-id="${withFile}"]`).click({ button: 'right' });
    await page.locator('.context-menu:popover-open').getByRole('menuitem', { name: '自定义配置文件…', exact: true }).click();
    const fileEditor = page.locator('dialog.settings-file-dialog[open]');
    await fileEditor.waitFor({ timeout: 30000 });
    assert.equal(await fileEditor.locator('input').inputValue(), settingsFile);
    await fileEditor.getByRole('button', { name: '取消', exact: true }).click();
    await fileEditor.waitFor({ state: 'hidden', timeout: 30000 });
    await noClaude('resumed with its settings file');
  } catch (error) { await dump(error); await page.screenshot({ path: path.join(root, 'failure-trust.png') }).catch(() => {}); throw error; }
  try {
    step('a new chat with full access from the draft: agy with --dangerously-skip-permissions and its badge; the next new chat starts normally');
    const launchMode = () => page.locator('[data-setting-kind="launch"]').getAttribute('data-launch-mode');
    const draftReady = () => page.waitForFunction(() => document.querySelector('[data-draft-settings]')?.dataset.draftSettings === 'ready', null, { timeout: 60000 });
    await page.getByRole('button', { name: '在 agy 项目 新建对话' }).click();
    await draftReady();
    assert.equal(await launchMode(), 'normal');
    await page.locator('[data-setting-kind="launch"]').click();
    const option = page.locator('[data-setting-menu="launch"] [data-option-value="bypass"]');
    assert.match(await option.innerText(), /Antigravity CLI/);
    await option.click();
    assert.equal(await launchMode(), 'bypass');
    await send('hello full access');
    await waitReply('REPLY to: hello full access', 40000);
    const started = await page.locator('.session-row.active').getAttribute('data-session-id');
    const [paneId, pid] = tmux('list-panes', '-a', '-F', '#{pane_id} #{pane_pid} #{session_name}').split('\n')
      .find(line => line.split(' ')[2]?.startsWith(`lectern-agy-${started.slice(0, 8)}-`))?.split(' ') ?? [];
    assert.ok(pid, 'the new chat has a pane');
    assert.match(execFileSync('ps', ['-o', 'args=', '-p', pid], { encoding: 'utf8' }), /(^|\s)--dangerously-skip-permissions(\s|$)/);
    assert.equal(tmux('show-options', '-p', '-v', '-t', paneId, '@lectern_agy_bypass').trim(), '1');
    await page.waitForFunction(() => document.querySelector('.session-execution-mode')?.getAttribute('data-execution-mode') === 'bypassPermissions', null, { timeout: 30000 });
    await noClaude('a new chat with full access');
    await page.getByRole('button', { name: '在 agy 项目 新建对话' }).click();
    await draftReady();
    assert.equal(await launchMode(), 'normal', 'the next new chat starts normally');
  } catch (error) { await dump(error); await page.screenshot({ path: path.join(root, 'failure-new-bypass.png') }).catch(() => {}); throw error; }
  console.log(JSON.stringify({ ok: true, steps: ['first reply', 'streaming preview', 'permission', 'stop', 'queue', 'send queue now', 'back to the box', 'model', 'terminal', 'btw', 'question', 'write-in',
    'subagent', 'subagent reporting back', 'goal', 'rename', 'close, restart and resume', 'rewind', 'fork', 'unread', 'reload', 'full access', 'trust declined', 'settings file', 'trust', 'settings file kept', 'new chat with full access'] }));
} finally {
  await app?.close().catch(() => {});
  // agy writes its caches as it quits: wait for it before the sandbox goes.
  await stopAgyServer(privateServer);
  await gateway.close();
  if (!process.env.LECTERN_KEEP_E2E) await rm(root, { recursive: true, force: true });
}
