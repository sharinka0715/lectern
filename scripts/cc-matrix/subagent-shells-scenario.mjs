// Background shells a subagent starts (its own transcript records them, not the main one): the
// activity card's terminal section and the conversation's 活动 list in the side panel list them with the subagent
// that started them, running until their notification arrives, their output readable; the sidebar counts them
// as background tasks (it used to say only "background tasks running": Claude Code's session record
// said shells ran, the main transcript had none). One keeps running after the subagent reported;
// Lectern is quit and opened again meanwhile (a fresh read of the subagent's transcript).
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { launchApp, openTaskBeside, sel, ui as uiOf } from './app.mjs';
import { readJsonl } from './sandbox.mjs';

export function subagentShellsScenario({ startChat, poll, compareVersions }) {
  return {
    id: 'subagent-shells',
    sandboxPhase: 'subshells',
    features: ['subagent-shells', 'subagent-shell-restart', 'subagent-shell-ended'],
    timeoutMs: 300_000,
    async run(ctx) {
      const { api, sandbox, folders, check, note, dir } = ctx;
      let { page, ui, app } = ctx;
      const work = folders.main.cwd, release = path.join(work, 'ssm-release');
      const bash = (command, description) => ({ type: 'tool_use', name: 'Bash', input: { command, description, run_in_background: true } });
      api.script('ssm-main', ({ step }) => step === 0
        ? { blocks: [{ type: 'tool_use', name: 'Agent', input: { description: 'Matrix shell helper', prompt: 'Start the commands ccm:ssm-child', subagent_type: 'general-purpose', run_in_background: true } }] }
        : { text: `Main step ${step} (ccm-ssm-main-${step}).` });
      api.script('ssm-child', ({ step }) => step === 0
        ? { blocks: [bash('echo ccm-ssm-long-start; until test -f ssm-release; do sleep 0.2; done; echo ccm-ssm-long-done', 'Matrix long command'),
          bash('echo ccm-ssm-short-1; sleep 1; echo ccm-ssm-short-2', 'Matrix short command')] }
        : { text: `Helper step ${step} (ccm-ssm-child-${step}).` });
      // The subagent's Bash calls, by description, from its own transcript.
      const calls = async id => {
        const projects = path.join(sandbox.config, 'projects'), found = {};
        for (const project of await readdir(projects).catch(() => [])) {
          const folder = path.join(projects, project, id, 'subagents');
          for (const name of (await readdir(folder).catch(() => [])).filter(name => name.endsWith('.jsonl'))) {
            for (const r of await readJsonl(path.join(folder, name)).catch(() => [])) for (const b of Array.isArray(r.message?.content) ? r.message.content : [])
              if (b.type === 'tool_use' && b.name === 'Bash') found[b.input?.description] = b.id;
          }
        }
        return found;
      };
      // The subagent's meta file (Claude Code marks it `finished` when the subagent is done).
      const childMeta = async id => {
        const projects = path.join(sandbox.config, 'projects');
        for (const project of await readdir(projects).catch(() => [])) {
          const folder = path.join(projects, project, id, 'subagents');
          for (const name of (await readdir(folder).catch(() => [])).filter(name => name.endsWith('.meta.json')))
            return JSON.parse(await readFile(path.join(folder, name), 'utf8').catch(() => '{}'));
        }
      };
      const card = (id, state) => `article.activity-card[data-activity-id="${id}"]${state ? `[data-activity-state="${state}"]` : ''}`;
      const openShells = async () => {
        if (!await page.locator('.activity-float').isVisible()) await page.locator(sel.activityPill).click();
        const section = page.locator('.activity-float-section').filter({ has: page.locator('.activity-float-title', { hasText: /^终端$/ }) });
        await section.waitFor({ timeout: 30_000 });
        if (!await section.locator('article.activity-card').count()) await section.locator('.activity-float-toggle').click();
      };
      const waiting = '子代理 1 · 后台任务 1';
      const label = async id => page.locator(`${sel.row(id)} .session-background-label`).textContent({ timeout: 1_000 }).catch(() => null);
      let id, long, short, relaunched = false;
      try {
        await check('subagent-shells', async () => {
          await startChat(ctx, folders.main, 'Start a shell helper ccm:ssm-main');
          // The subagent's report, then the reply to it: the long command still runs.
          await ui.waitReply('ccm-ssm-main-2', { timeout: 90_000 });
          id = await ui.activeSessionId();
          ({ 'Matrix long command': long, 'Matrix short command': short } = await poll(() => calls(id), found => found['Matrix long command'] && found['Matrix short command']));
          assert.ok(long && short, 'the subagent transcript has both calls');
          await openShells();
          await page.locator(card(long, 'running')).waitFor({ timeout: 30_000 });
          await page.locator(card(short, 'completed')).waitFor({ timeout: 30_000 });
          assert.match(await page.locator(`${card(long)} [data-activity-subagent]`).innerText(), /Matrix shell helper/);
          // Its recent output in the card, sampled like the session's own shells'.
          await page.locator(`${card(long)} .activity-card-heading`).click();
          await page.locator(`${card(long)} .activity-output pre`, { hasText: 'ccm-ssm-long-start' }).waitFor({ timeout: 30_000 });
          // The sidebar counts it: a background task, not "background tasks running" (an unknown one); and the
          // subagent, which waits on it (it resumes when the command reports), as a subagent still going.
          await ui.waitStatus('idle', 60_000);
          const counted = await poll(() => label(id), text => text === waiting, 30_000);
          note('sidebar', counted);
          assert.equal(counted, waiting);
          // Its tab in the side panel: its command and output, and which subagent started it; the 活动 list below
          // has the other one, ended.
          await openTaskBeside(page, page.locator(`${card(long)} ${sel.openSubagent}`));
          const detail = page.locator(sel.taskDetail(long));
          await detail.locator('.task-output', { hasText: 'ccm-ssm-long-start' }).waitFor({ timeout: 30_000 });
          assert.match(await detail.locator('[data-task-subagent]').innerText(), /Matrix shell helper/);
          assert.equal(await page.locator(sel.taskRow(short)).getAttribute('data-state'), 'completed');
          await page.screenshot({ path: path.join(dir, 'subagent-shells.live.png') }).catch(() => {});
        });
        await check('subagent-shell-restart', async () => {
          // Quit and open Lectern again: nothing read of the subagent's transcript before.
          await app.close().catch(() => {});
          ({ app, page } = await launchApp(sandbox, { output: path.join(dir, 'subagent-shells-restart') }));
          relaunched = true;
          ui = uiOf(page, sandbox);
          await page.locator(sel.row(id)).first().click({ timeout: 60_000 });
          await ui.waitReply('ccm-ssm-main-2', { timeout: 60_000 });
          await openShells();
          await page.locator(card(long, 'running')).waitFor({ timeout: 30_000 });
          await page.locator(card(short, 'completed')).waitFor({ timeout: 30_000 });
          assert.equal(await poll(() => label(id), text => text === waiting, 30_000), waiting);
          // The panel comes back with the window's tabs: opened afresh all the same, to read what this run shows.
          await openTaskBeside(page, page.locator(`${card(long)} ${sel.openSubagent}`));
          await page.locator(sel.taskDetail(long)).locator('.task-output', { hasText: 'ccm-ssm-long-start' }).waitFor({ timeout: 30_000 });
        });
        await check('subagent-shell-ended', async () => {
          await writeFile(release, '');
          const detail = page.locator(sel.taskDetail(long));
          await page.waitForFunction(selector => document.querySelector(selector)?.dataset.state === 'completed', sel.taskDetail(long), { timeout: 60_000 });
          await detail.locator('.task-output', { hasText: 'ccm-ssm-long-done' }).waitFor({ timeout: 30_000 });
          await detail.locator('[data-exit-code="0"]').waitFor({ timeout: 20_000 });
          await page.locator(card(long, 'completed')).waitFor({ state: 'attached', timeout: 20_000 });
          // The shell is no longer counted. Whether the subagent still shows is Claude Code's call: it resumes the
          // subagent with the notice and then marks it finished in its meta file, which on a loaded runner once took
          // over a minute (2.1.337, CI 2026-12-10). The sidebar must follow that file either way.
          // Lectern reads subagents from their meta files from 2.1.310 on; before that, the main chain's result.
          const metaRun = compareVersions(ctx.version, '2.1.310') >= 0;
          const expected = async () => !metaRun || (await childMeta(id))?.finished ? null : '子代理 1';
          const settled = await poll(async () => [await label(id), await expected()], ([shown, want]) => shown === want, 90_000);
          note('ended-label', settled);
          assert.equal(settled[0], settled[1], 'once its shell has ended, the sidebar shows what the subagent\'s own state says');
          await page.screenshot({ path: path.join(dir, 'subagent-shells.ended.png') }).catch(() => {});
        });
      } finally {
        if (!existsSync(release)) await writeFile(release, '').catch(() => {});
        // The relaunched app is not the run's: close it here (the run closes the first one).
        if (relaunched) await app.close().catch(() => {});
      }
    },
  };
}
