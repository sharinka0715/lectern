// The background subagents a conversation has going after its reply, in the activity card and in the banner
// above the conversation ("本轮已结束，N 个后台代理仍在运行。"), counted from one list. Two are launched: one held,
// one that starts two background shells and ends its turn while they run. Claude Code then notifies "is waiting
// on its own background work" (status completed, the result may be interim), marks its meta file finished and
// stops counting it in turn_duration's pendingBackgroundAgentCount; it resumes it when a shell reports, and it
// notifies again with the same task ID. It is not done: the card shows it 等待后台任务 and counts it as running,
// as the banner does, until its last shell has ended and it reported for good (the user's card said 3 running
// with 6 going, 2026-12-10; the banner, built from the turn_duration count, said 2). A reply stopped with Esc
// writes no turn_duration: the banner still says what runs, and goes once nothing does. probe-background-count.mjs.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { sel } from './app.mjs';

export function backgroundBannerScenario({ startChat, poll, delay }) {
  return {
    id: 'background-banner',
    features: ['subagent-awaiting', 'background-banner', 'background-banner-stopped'],
    timeoutMs: 240_000,
    async run(ctx) {
      const { ui, page, api, folders, check, note } = ctx;
      const release = n => path.join(folders.main.cwd, `bnb-release-${n}`);
      const agent = (description, prompt) => ({ type: 'tool_use', name: 'Agent', input: { description, prompt, subagent_type: 'general-purpose', run_in_background: true } });
      api.script('bnb-main', ({ step }) => step === 0
        ? { blocks: [agent('Banner held helper', 'Wait for the signal ccm:bnb-held'), agent('Banner shell helper', 'Start a command and report ccm:bnb-shell')] }
        : { text: `Main step ${step} (ccm-bnb-main-${step}).` });
      api.script('bnb-held', () => ({ gate: 'bnb-held', gateTimeoutMs: 230_000, text: 'Held helper report (ccm-bnb-held-report).' }));
      const wait = n => ({ type: 'tool_use', name: 'Bash', input: { command: `until test -f bnb-release-${n}; do sleep 0.2; done; echo ccm-bnb-shell-${n}-done`, description: `Banner helper command ${n}`, run_in_background: true } });
      api.script('bnb-shell', ({ step }) => step === 0 ? { blocks: [wait(1), wait(2)] } : { text: `Shell helper step ${step} (ccm-bnb-shell-${step}).` });
      // Streams slowly: stopped with text shown, the prompt stays (marked interrupted).
      api.script('bnb-stop', () => ({ text: `Streaming slowly ${'word '.repeat(120)}(ccm-bnb-stop-late).`, chunk: 6, delayMs: 250 }));
      // The banner's sentence (a stopped reply's own notice may come before it), and the running subagents of
      // the activity card (its status dots).
      const shown = () => page.evaluate(() => {
        const section = [...document.querySelectorAll('.activity-float-section')].find(el => el.querySelector('.activity-float-title')?.textContent === '子代理');
        return { banner: [...document.querySelectorAll('.notice-banner')].map(el => /本轮已结束[^。]*。/.exec(el.textContent)?.[0]).find(Boolean) ?? null,
          card: section ? section.querySelectorAll('.activity-float-dots i[data-state="running"]').length : null };
      });
      const openCard = async () => { if (!await page.locator('.activity-float').isVisible()) await page.locator(sel.activityPill).click(); };
      // The shell helper's state in the card's subagent section (opened), and whether it waits for its own work.
      const helperState = async () => {
        const section = page.locator('.activity-float-section').filter({ has: page.locator('.activity-float-title', { hasText: /^子代理$/ }) });
        if (!await section.locator('article.activity-card').count()) await section.locator('.activity-float-toggle').click().catch(() => {});
        const state = section.locator('article.activity-card', { hasText: 'Banner shell helper' }).locator('.activity-state');
        return { text: (await state.textContent({ timeout: 2_000 }).catch(() => null))?.trim() ?? null, awaiting: await state.getAttribute('data-awaiting', { timeout: 2_000 }).catch(() => null) === 'true' };
      };
      const expect = async (banner, card, helper, ms = 45_000) => {
        const read = async () => ({ ...await shown(), helper: await helperState() });
        const seen = await poll(read, value => value.banner === banner && value.card === card && value.helper.text === helper, ms);
        assert.deepEqual([seen.banner, seen.card, seen.helper.text, seen.helper.awaiting], [banner, card, helper, helper === '等待后台任务']);
        return seen;
      };
      const reports = () => page.locator('.task-notice', { hasText: 'Banner shell helper' }).count();
      const releaseShell = async n => {
        const before = await reports();
        await writeFile(release(n), '');
        note(`reports after shell ${n}`, [before, await poll(reports, count => count > before, 60_000)]);
        await delay(2000);
      };
      try {
        await check('subagent-awaiting', async () => {
          await startChat(ctx, folders.main, 'Launch two helpers ccm:bnb-main');
          // The shell helper's first report (its commands still run), and the reply to it.
          await ui.waitReply('ccm-bnb-main-2', { timeout: 90_000 });
          await ui.waitStatus('idle', 60_000);
          await openCard();
          note('reported', await expect('本轮已结束，2 个后台代理仍在运行。', 2, '等待后台任务'));
          // Its first command ends: it resumes and reports again, the other command still running.
          await releaseShell(1);
          note('first command ended', await expect('本轮已结束，2 个后台代理仍在运行。', 2, '等待后台任务'));
        });
        await check('background-banner-stopped', async () => {
          // A reply stopped while it streams: no turn_duration; both helpers still going.
          await ui.send('A reply to stop ccm:bnb-stop');
          await ui.waitReply('Streaming slowly', { timeout: 60_000, source: '' });
          await page.locator(sel.stop).waitFor({ timeout: 30_000 });
          await page.locator(sel.stop).click();
          await page.locator(`${sel.assistant} .message-interrupted`).last().waitFor({ timeout: 30_000 });
          await ui.waitStatus('idle', 30_000);
          note('stopped', await expect('本轮已结束，2 个后台代理仍在运行。', 2, '等待后台任务'));
        });
        await check('background-banner', async () => {
          // Its last command ends: it reports for good.
          await releaseShell(2);
          note('last command ended', await expect('本轮已结束，1 个后台代理仍在运行。', 1, '已完成', 90_000));
          // The held helper ends: nothing runs, no banner.
          api.release('bnb-held');
          note('all ended', await expect(null, 0, '已完成', 90_000));
        });
      } finally {
        api.release('bnb-held');
        for (const n of [1, 2]) if (!existsSync(release(n))) await writeFile(release(n), '').catch(() => {});
      }
    },
  };
}
