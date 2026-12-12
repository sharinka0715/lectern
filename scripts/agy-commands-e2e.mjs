// npm run build && node scripts/agy-commands-e2e.mjs [packaged-executable]
// Antigravity CLI's commands in the desktop app, with the installed agy (AGY_BIN, PATH or ~/.local/bin) in an isolated
// HOME, a loopback fake model gateway and a private tmux: a turn tracking its steps (update_steps) is at work while agy
// shows them, a foreground command's live card counts its output lines
// (read from agy's own database: agy shows none), and a command that outlasts its wait goes on in the background,
// shown in the activity card and the task column with its log, then finished. The permission cards are answered
// with one round trip a key, and go as soon as their dialog closed. No real model request; the real ~/.gemini is
// never read.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron, resizeWindow } from './fixtures/electron.mjs';
import { createPrivateTmux } from './fixtures/private-tmux.mjs';
import { startGateway } from './agy-matrix/fake-gateway.mjs';
import { agySandbox, askBeforeTools, findAgy, stopAgyServer } from './agy-matrix/sandbox.mjs';
import { showAgentView } from './fixtures/agent-view.mjs';

const agy = findAgy();
if (!agy) { console.log('SKIP agy-commands-e2e: agy is not installed'); process.exit(0); }
const foreground = 'for i in $(seq 1 7); do echo row $i; sleep 1; done';
const background = 'for i in $(seq 1 10); do echo bg $i; sleep 1; done';
const steps = (...statuses) => ({ name: 'update_steps', args: { steps: statuses.map((status, index) => ({ title: `Step number ${index + 1}`, status })) } });
const plans = {
  FGRUN: [{ text: 'Counting rows.', calls: [{ name: 'run_command', args: { CommandLine: foreground, toolSummary: 'Row counter', WaitMsBeforeAsync: 10000 } }] }, { text: 'Rows done.' }],
  BGRUN: [{ text: 'Starting it.', calls: [{ name: 'run_command', args: { CommandLine: background, toolSummary: 'Bg counter', WaitMsBeforeAsync: 500 } }] },
    { text: 'It runs in the background.' }],
  // A turn that tracks its steps: agy shows them under its busy row while the model thinks between them. Its first
  // reply is long enough to scroll the prompt out of what Lectern reads of the screen, as a long turn's tool rounds do.
  STEPS: [{ text: ['Planning the steps.', ...Array.from({ length: 200 }, (_, index) => `Plan line ${index + 1}.`)].join('\n'), calls: [steps('in_progress', 'pending', 'pending')] },
    { chunks: [{ text: 'First step under way.', delay: 2500 }, { text: ' Still on it.', delay: 2500 }], calls: [steps('done', 'in_progress', 'pending')] },
    { chunks: [{ text: 'Second step under way.', delay: 2500 }, { text: ' Nearly there.', delay: 2500 }], calls: [steps('done', 'done', 'in_progress')] },
    { calls: [steps('done', 'done', 'done')] }, { text: 'All three steps done.' }],
};
const root = await realpath(await mkdtemp(path.join(process.platform === 'darwin' ? '/tmp' : tmpdir(), 'lectern-agy-commands-')));
const gateway = await startGateway({ plans });
const sandbox = agySandbox({ gatewayPort: gateway.port, root });
const privateServer = createPrivateTmux(path.join(root, 'tmux'));
const profile = path.join(root, 'profile'), project = sandbox.folder('agy-project').path, diagnostics = path.join(root, 'diagnostics');
sandbox.trust([project]);
let app;
const step = name => console.log(`STEP ${name}`);
/** The diagnostics events named `name` so far. */
async function events(name) {
  const found = [];
  for (const file of (await readdir(diagnostics).catch(() => [])).filter(entry => entry.endsWith('.jsonl')))
    for (const line of (await readFile(path.join(diagnostics, file), 'utf8')).split('\n')) if (line.includes(`"${name}"`)) found.push(JSON.parse(line));
  return found;
}
try {
  await mkdir(profile, { recursive: true });
  await mkdir(path.join(sandbox.home, '.local', 'bin'), { recursive: true });
  await symlink(agy, path.join(sandbox.home, '.local', 'bin', 'agy'));
  await writeFile(path.join(profile, 'workspaces.json'), JSON.stringify([{ id: 'agy', name: 'agy 项目', kind: 'local', cwd: project, agent: 'agy' }]));
  const env = { ...privateServer.env, ...sandbox.env, LECTERN_LOCALE: 'zh-CN', LECTERN_USER_DATA: profile, LECTERN_DIAGNOSTIC_CONTENT: '0', LECTERN_LOG_DIR: diagnostics };
  delete env.LECTERN_DEV_URL; delete env.ELECTRON_RUN_AS_NODE;
  const exe = process.argv[2];
  app = await _electron.launch({ args: [...(exe ? [] : ['.']), ...(process.platform === 'darwin' ? ['--use-mock-keychain'] : [])], ...(exe && { executablePath: path.resolve(exe) }), env });
  const page = await app.firstWindow();
  page.setDefaultTimeout(30000);
  await resizeWindow(app, page, 1400, 900).catch(() => {});
  await showAgentView(page, 'Antigravity');
  const input = page.locator('form.composer textarea');
  const ready = (timeout = 30000) => page.waitForFunction(() => { const el = document.querySelector('form.composer textarea'); return el && !el.matches(':disabled, [aria-disabled="true"]'); }, null, { timeout });
  const waitReply = async (needle, timeout = 30000) => page.waitForFunction(text => [...document.querySelectorAll('article.message-assistant:not([data-leaving])')].some(el => el.innerText.includes(text)), needle, { timeout });
  const send = async text => { await ready(); await input.fill(text); await page.locator('form.composer .send-button').click(); };
  const card = page.locator('section.permission-card:not([data-leaving])');
  /** The command's permission card: its first choice, after which the card goes as soon as the dialog closed. */
  const allow = async command => {
    await card.waitFor({ timeout: 30000 });
    assert.match(await card.innerText(), new RegExp(command.slice(0, 20).replace(/[$()]/g, '\\$&')));
    const before = (await events('agy.dialog.answered')).length;
    await card.locator('[data-permission-option="1"]').click();
    await card.waitFor({ state: 'detached', timeout: 15000 });
    let answered = [];
    for (let attempt = 0; attempt < 50 && !answered.length; attempt++, await new Promise(resolve => setTimeout(resolve, 100)))
      answered = (await events('agy.dialog.answered')).slice(before);
    assert.equal(answered.length, 1);
    assert.equal(answered[0].data?.closed, true, 'the driver saw the dialog close');
  };
  const pane = () => privateServer.tmux('list-panes', '-a', '-F', '#{pane_id} #{session_name}').split('\n').find(line => / lectern-agy-/.test(line))?.split(' ')[0];
  const dump = async error => {
    console.error('FAILED', error?.message ?? error);
    try { const id = pane(); console.error('PANE\n' + (id ? privateServer.tmux('capture-pane', '-p', '-t', id) : '(none)').split('\n').filter(l => l.trim()).slice(-24).join('\n')); }
    catch { console.error('PANE (unreadable)'); }
    await page.screenshot({ path: path.join(root, 'failure.png') }).catch(() => {});
  };
  try {
    step('new chat and a first reply');
    await page.getByRole('button', { name: '在 agy 项目 新建对话' }).click();
    await send('hello agy');
    await waitReply('REPLY to: hello agy');

    step('a turn that tracks its steps: working, with a stop button, all the while agy shows its checklist');
    await send('STEPS go');
    const screen = () => privateServer.tmux('capture-pane', '-p', '-t', pane());
    // agy 1.5.27 draws the steps under its busy row ("N/M steps · …"); Lectern used to read that as idle.
    const checklist = /^ {2}⎿ {2}[✓●○] Step number 1$/mu;
    const shown = () => page.evaluate(() => ({ row: document.querySelector('.session-row.active')?.getAttribute('data-status'),
      stop: document.querySelector('form.composer .interrupt-button')?.disabled === false }));
    // Where the step list is: under the conversation, or after a message (the reply it ends).
    const listPlace = () => page.evaluate(() => {
      const list = document.querySelector('.conversation-tasks');
      if (!list) return 'none';
      if (!list.hasAttribute('data-turn-tasks')) return list.nextElementSibling?.classList.contains('conversation-end') ? 'bottom' : 'elsewhere';
      const before = list.previousElementSibling;
      return before?.matches('article.message-assistant') ? `after: ${before.textContent.includes('All three steps done.') ? 'its reply' : 'another'}` : 'elsewhere';
    });
    const places = new Set();
    let looks = 0;
    for (const end = Date.now() + 40000; Date.now() < end && !/All three steps done\./u.test(screen());) {
      if (checklist.test(screen())) {
        // The checklist there before and after a few of Lectern's polls (250 ms apart in a reply): what they showed.
        await new Promise(resolve => setTimeout(resolve, 700));
        const state = await shown();
        const place = await listPlace();
        if (checklist.test(screen())) {
          looks++;
          assert.deepEqual(state, { row: 'working', stop: true }, `working while agy shows its steps (look ${looks})`);
          places.add(place);
        }
      }
      await new Promise(resolve => setTimeout(resolve, 200));
    }
    assert.ok(looks >= 4, `agy showed its steps long enough to look (${looks})`);
    await waitReply('All three steps done.', 30000);
    await page.waitForFunction(() => document.querySelector('.session-row.active')?.getAttribute('data-status') === 'idle', null, { timeout: 30000 });
    assert.deepEqual(await page.locator('.conversation-tasks li').evaluateAll(rows => rows.map(row => [row.textContent.trim(), row.dataset.taskStatus])),
      [['Step number 1', 'completed'], ['Step number 2', 'completed'], ['Step number 3', 'completed']]);
    assert.ok(places.has('bottom') && !places.has('elsewhere') && ![...places].some(place => place.startsWith('after')),
      `under the conversation while its turn runs: ${[...places]}`);
    await page.waitForFunction(() => document.querySelector('.conversation-tasks[data-turn-tasks]')?.previousElementSibling?.textContent
      ?.includes('All three steps done.'), null, { timeout: 10000 });
    assert.equal(await listPlace(), 'after: its reply', 'the finished turn keeps its steps at its end');

    step('a foreground command: its live card counts the lines it printed');
    // agy 1.5.29's auto mode runs commands without asking: its default mode asks (the permission cards).
    await askBeforeTools((...args) => privateServer.tmux(...args), pane());
    await send('FGRUN now');
    await page.locator('article.message-user', { hasText: 'FGRUN now' }).waitFor({ timeout: 15000 });
    assert.equal(await listPlace(), 'after: its reply', 'the next turn leaves the steps with theirs');
    assert.equal(await page.evaluate(() => document.querySelector('.conversation-tasks')?.nextElementSibling?.matches('article.message-user')), true,
      'the next prompt comes after them');
    await allow(foreground);
    const live = page.locator('.tool-live[data-live-state="running"]');
    await live.waitFor({ timeout: 15000 });
    assert.match(await live.innerText(), /Row counter/);
    // agy shows no count; Lectern reads the command's output so far from agy's own database.
    const counted = await page.waitForFunction(() => {
      const count = Number(/\d+/.exec(document.querySelector('.tool-live .tool-live-lines')?.textContent ?? '')?.[0]);
      return count >= 2 ? count : undefined;
    }, null, { timeout: 15000 }).then(handle => handle.jsonValue());
    assert.ok(counted >= 2 && counted <= 7, `counted ${counted}`);
    await waitReply('Rows done.', 30000);
    await live.waitFor({ state: 'detached', timeout: 15000 });

    step('a command past its wait goes on in the background: activity card, task column with its log, then finished');
    await send('BGRUN now');
    await allow(background);
    await waitReply('It runs in the background.', 30000);
    // The reply done, the command runs on (agy lists it under its box): the sidebar shows background work, not idle.
    const backgroundRow = page.locator('.session-row.active[data-background]');
    await backgroundRow.locator('.session-background-label', { hasText: /^后台任务 1$/ }).waitFor({ timeout: 15000 });
    if (!await page.locator('.activity-float').isVisible()) await page.locator('.activity-float-pill').click();
    const shells = page.locator('.activity-float-section').filter({ has: page.locator('.activity-float-title', { hasText: '终端' }) });
    await shells.waitFor({ timeout: 30000 });
    const running = page.locator('article.activity-card[data-activity-state="running"]', { hasText: 'Bg counter' });
    if (await shells.locator('.activity-float-toggle').getAttribute('aria-expanded') === 'false') await shells.locator('.activity-float-toggle').click();
    await running.waitFor({ timeout: 15000 });
    await running.locator('.activity-open-conversation').click();
    const column = page.locator('[data-task-column]');
    await column.waitFor();
    const detail = column.locator('[data-task-detail]').first();
    await detail.locator('.task-output', { hasText: 'bg 2' }).waitFor({ timeout: 20000 });
    assert.equal(await detail.getAttribute('data-source'), 'task');
    // While agy lists the task under its box, the box still reads: a message goes out.
    assert.match(privateServer.tmux('capture-pane', '-p', '-t', pane()), /^ {2}● \[\d+:\d+:\d+\] for i in \$\(seq 1 10\).* running$/mu);
    await send('while it runs');
    await waitReply('REPLY to: while it runs');
    // agy's notification when it ends: finished in the column, and in the chat in Claude Code's words.
    await column.locator('.task-column-list button[data-kind="shell"][data-state="completed"]').waitFor({ timeout: 30000 });
    await backgroundRow.waitFor({ state: 'detached', timeout: 15000 });
    await detail.locator('.task-output', { hasText: 'bg 10' }).waitFor({ timeout: 15000 });
    await page.locator('details.task-notice', { hasText: 'Background command "Bg counter" completed (exit code 0)' }).first().waitFor({ timeout: 15000 })
      .catch(async error => { console.error('CHAT', (await page.locator('article.message-assistant').last().innerText()).slice(0, 600)); throw error; });
    await column.getByRole('button', { name: '关闭后台任务栏' }).click();

    step('/compact: the receipt says what started it, how long it took and the tokens it used');
    await send('/compact');
    const receipt = page.locator('[data-compact-receipt]:not([data-leaving])');
    await receipt.waitFor({ timeout: 60000 });
    const closed = await receipt.locator('summary').innerText();
    assert.match(closed, /上次压缩完成/);
    assert.match(closed, /用时 \S+/);
    assert.match(closed, /用量：输入 12k，输出 5/, 'the checkpoint line\'s own usage (the fake gateway reports 12,000 in and 5 out)');
    assert.doesNotMatch(closed, /实际消耗|未上报|未记录/);
    await receipt.locator('summary').click();
    assert.match(await receipt.innerText(), /手动压缩/);
  } catch (error) { await dump(error); throw error; }
  console.log(JSON.stringify({ ok: true, steps: ['first reply', 'steps', 'foreground line count', 'background task', 'compact receipt'] }));
} finally {
  await app?.close().catch(() => {});
  // agy writes its caches as it quits: wait for it before the sandbox goes.
  await stopAgyServer(privateServer);
  await gateway.close();
  if (!process.env.LECTERN_KEEP_E2E) await rm(root, { recursive: true, force: true });
}
