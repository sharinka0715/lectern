// npm run build && node scripts/agy-schedule-e2e.mjs [packaged-executable]
// Antigravity CLI's schedule tool in the desktop app: a 6 s timer is a "定时" row in the chat and a schedule in the
// activity card while it waits; when it fires, the chat shows the firing before the reply it woke, and the schedule
// is done. The installed agy in an isolated HOME, a loopback fake gateway and a private tmux; no real model request.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron, recordCompletionSounds, resizeWindow } from './fixtures/electron.mjs';
import { createPrivateTmux } from './fixtures/private-tmux.mjs';
import { startGateway } from './agy-matrix/fake-gateway.mjs';
import { agySandbox, findAgy, stopAgyServer } from './agy-matrix/sandbox.mjs';
import { showAgentView } from './fixtures/agent-view.mjs';

const agy = findAgy();
if (!agy) { console.log('SKIP agy-schedule-e2e: agy is not installed'); process.exit(0); }
const prompt = 'TIMERFIRED check the job';
const plans = {
  // The timer's firing wakes the model on this plan's next step; CRON + CHAT verify multi-turn silence while a cron runs.
  SCHED: [{ text: 'Setting a timer.', calls: [{ name: 'schedule', args: { DurationSeconds: 6, Prompt: prompt } }] }, { text: 'Timer set; waiting.' }, { text: 'Timer handled.' }],
  CRON: [{ text: 'Setting a cron.', calls: [{ name: 'schedule', args: { CronExpression: '*/5 * * * *', Prompt: 'CRONCHECK periodic' } }] }, { text: 'Cron running.' }],
  CHAT: [{ text: 'Replied during cron.' }],
};
const root = await realpath(await mkdtemp(path.join(process.platform === 'darwin' ? '/tmp' : tmpdir(), 'lectern-agy-sched-')));
const gateway = await startGateway({ plans });
const sandbox = agySandbox({ gatewayPort: gateway.port, root });
const privateServer = createPrivateTmux(path.join(root, 'tmux'));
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
  await recordCompletionSounds(page);
  await page.evaluate(() => {
    window.__schedule = [];
    window.desktop.onSnapshot(({ status, background, messages }) => {
      const row = messages.at(-1);
      window.__schedule.push({
        status, background: !!background, source: row?.source, reply: row?.text.slice(-48),
      });
      if (window.__schedule.length > 48) window.__schedule.shift();
    });
  });
  const waitForCron = text => page.waitForFunction(needle => {
    const last = window.__schedule.at(-1);
    return last?.status === 'idle' && last.background && last.source === 'jsonl' && last.reply?.includes(needle)
      && document.querySelector('.session-row.active[data-background]');
  }, text);
  await showAgentView(page, 'Antigravity');
  const input = page.locator('form.composer textarea');
  const ready = () => page.waitForFunction(() => { const el = document.querySelector('form.composer textarea'); return el && !el.matches(':disabled, [aria-disabled="true"]'); });
  const waitReply = (needle, timeout = 30000) => page.waitForFunction(text => [...document.querySelectorAll('article.message-assistant:not([data-leaving])')].some(el => el.innerText.includes(text)), needle, { timeout });
  const pane = () => privateServer.tmux('list-panes', '-a', '-F', '#{pane_id} #{session_name}').split('\n').find(line => / lectern-agy-/.test(line))?.split(' ')[0];
  try {
    step('a 6 s timer: a "定时" row, and a schedule in the activity card while it waits');
    await page.getByRole('button', { name: '在 agy 项目 新建对话' }).click();
    await ready();
    await input.fill('SCHED now');
    await page.locator('form.composer .send-button').click();
    await waitReply('Timer set; waiting.');
    assert.equal(await page.locator('article.message-assistant details.process-fold').count(), 0, 'waiting on timer does not prematurely fold');
    const row = page.locator('details.tool-block summary', { has: page.locator('.activity-verb', { hasText: /^定时$/ }) }).first();
    assert.equal((await row.locator('.activity-subject').textContent())?.trim(), prompt);
    if (!await page.locator('.activity-float').isVisible()) await page.locator('.activity-float-pill').click();
    const section = page.locator('.activity-float-section').filter({ has: page.locator('.activity-float-title', { hasText: '定时任务' }) });
    await section.waitFor({ timeout: 15000 });
    const card = section.locator('article.activity-card', { hasText: prompt });
    if (await section.locator('.activity-float-toggle').getAttribute('aria-expanded') === 'false') await section.locator('.activity-float-toggle').click();
    await card.waitFor({ state: 'visible' });
    assert.equal(await card.getAttribute('data-activity-state'), 'running');
    assert.match(await card.innerText(), /6 秒后触发一次/);
    // Waiting on the timer, the conversation has background work and must NOT play the completion sound.
    await page.locator('.session-row.active[data-background] .session-background-label', { hasText: /^后台任务 1$/ }).waitFor({ timeout: 15000 });
    assert.deepEqual(await page.evaluate(() => window.__sounds), [], 'no chime after turn 1 while timer runs');

    step('it fires: the firing shows before the reply it woke, schedule completes, and completion sound fires once');
    const notice = page.locator('details.task-notice', { hasText: `Scheduled prompt fired: ${prompt}` });
    await notice.waitFor({ state: 'attached', timeout: 30000 });
    await waitReply('Timer handled.');
    assert.equal(await page.locator('article.message-assistant details.process-fold').count(), 1, 'folds into one process once naturally finished');
    const order = await page.evaluate(text => {
      const nodes = [...document.querySelectorAll('details.task-notice, article.message-assistant .markdown')];
      return [nodes.findIndex(node => node.textContent.includes(`Scheduled prompt fired: ${text}`)), nodes.findIndex(node => node.textContent.includes('Timer handled.'))];
    }, prompt);
    assert.ok(order[0] >= 0 && order[0] < order[1], `the firing shows before the reply it woke: ${order}`);
    await page.waitForFunction(text => [...document.querySelectorAll('article.activity-card')].some(el => el.innerText.includes(text) && el.getAttribute('data-activity-state') === 'completed'), prompt, { timeout: 15000 });
    await page.waitForFunction(() => (window.__sounds ?? []).length >= 1, null, { timeout: 15000 });
    const played = await page.evaluate(() => window.__sounds);
    assert.equal(played.length, 1, `expected exactly one completion chime once timer finished, got ${JSON.stringify(played)}`);
    assert.match(played[0], /agy-complete(?:-[^./]+)?\.wav$/);

    step('a running cron (no terminal) suppresses completion sound across both its setup turn and follow-up turns');
    await ready();
    await input.fill('CRON start');
    await page.locator('form.composer .send-button').click();
    await waitReply('Cron running.');
    await page.locator('.session-row.active[data-background] .session-background-label', { hasText: /^后台任务 1$/ }).waitFor({ timeout: 15000 });
    await waitForCron('Cron running.');
    assert.equal((await page.evaluate(() => window.__sounds)).length, 1, 'no chime after starting cron');
    await ready();
    await input.fill('CHAT check');
    await page.locator('form.composer .send-button').click();
    await waitReply('Replied during cron.');
    await waitForCron('Replied during cron.');
    assert.equal((await page.evaluate(() => window.__sounds)).length, 1, 'no chime after follow-up turn while cron runs');
    await page.screenshot({ path: path.join(process.env.AGY_SCHEDULE_SHOTS ?? root, 'agy-schedule.png') });
  } catch (error) {
    console.error('FAILED', error?.message ?? error);
    console.error('SCHEDULE', await page.evaluate(() => JSON.stringify({
      observed: window.__schedule, sounds: window.__sounds,
      enabled: JSON.parse(localStorage.getItem('lectern.desktop.preferences.v1') || '{}').completionSound,
    })).catch(() => 'page closed'));
    console.error('PANE\n' + (pane() ? privateServer.tmux('capture-pane', '-p', '-t', pane()) : '(none)').split('\n').filter(l => l.trim()).slice(-14).join('\n'));
    await page.screenshot({ path: path.join(root, 'failure.png') }).catch(() => {});
    throw error;
  }
  console.log(JSON.stringify({ ok: true, steps: ['timer row and card', 'firing and reply'] }));
} finally {
  await app?.close().catch(() => {});
  await stopAgyServer(privateServer);
  await gateway.close();
  if (!process.env.LECTERN_KEEP_E2E) await rm(root, { recursive: true, force: true });
}
