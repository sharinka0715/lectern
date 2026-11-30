// File paths in a reply are links (a blue button opening the file) once Lectern has checked them
// on the machine: live, after reloading the window, and after quitting Lectern and opening it again
// (with the conversation still running, and after it was closed and only its history is read). A fresh
// window checks the whole transcript at once; a check that gets no answer is asked again (it used to
// leave those paths plain text for good: artifact-reference-cache.ts).
// Claude Code writes files with Write and Bash, from the folder and from a subfolder after a cd,
// then names them in its reply as absolute paths, folder-relative, ./-relative with a line,
// bare names, cwd-relative after the cd, and one outside the folder.
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { launchApp, sel, ui as uiOf } from './app.mjs';

export function fileLinksScenario({ startChat, delay }) {
  return {
    id: 'file-links',
    sandboxPhase: 'links',
    features: ['links-live', 'links-reload', 'links-restart', 'links-history'],
    timeoutMs: 600_000,
    async run(ctx) {
      const { api, folders, check, note, sandbox, dir } = ctx;
      let { page, ui, app } = ctx;
      const work = folders.main.cwd, outside = path.join(sandbox.root, 'outside-notes.txt');
      await writeFile(outside, 'outside\n');
      await mkdir(path.join(work, 'deep', 'inner'), { recursive: true });
      const tool = (name, input) => ({ blocks: [{ type: 'tool_use', name, input }] });
      const text = [
        `Wrote ${path.join(work, 'notes', 'plan.md')} and notes/plan.md (see ./notes/plan.md:2).`,
        'The data is in deep/inner/data.csv, and data.csv once more; the plan is plan.md.',
        `From deep/inner: ./data.csv and ../inner/data.csv. Outside: ${outside}.`,
        'Done (ccm-links-done).',
      ].join('\n\n');
      api.script('links', ({ step }) => [
        tool('Write', { file_path: path.join(work, 'notes', 'plan.md'), content: 'one\ntwo\nthree\n' }),
        tool('Bash', { command: 'cd deep/inner && echo a,b > data.csv', description: 'Write the data' }),
        { text },
      ][step] ?? { text: 'Again (ccm-links-again).' });
      /** The file links of the reply that says `marker`, by the text shown and the file opened. */
      const links = () => page.locator(sel.assistant).filter({ hasText: 'ccm-links-done' }).last().locator('.artifact-link')
        .evaluateAll(els => els.map(el => `${el.textContent} → ${el.dataset.filePath}`).sort());
      const settled = async () => { let last = '', same = 0;
        for (let i = 0; i < 40 && same < 4; i++) { await delay(500); const now = JSON.stringify(await links()); same = now === last ? same + 1 : 0; last = now; }
        return JSON.parse(last || '[]'); };
      let live;
      await check('links-live', async () => {
        await startChat(ctx, folders.main, 'Write the files ccm:links');
        await ui.waitReply('ccm-links-done', { timeout: 90_000 });
        live = await settled();
        note('live', live);
        assert.ok(live.length >= 6, `links live: ${JSON.stringify(live)}`);
      });
      const session = await ui.activeSessionId();
      await check('links-reload', async () => {
        await page.reload();
        await ui.waitReply('ccm-links-done', { timeout: 30_000 });
        const reloaded = await settled();
        note('reload', reloaded);
        assert.deepEqual(reloaded, live);
      });
      const restart = async () => {
        await app.close().catch(() => {});
        const launched = await launchApp(sandbox, { output: path.join(dir, 'file-links-restart') });
        ({ app, page } = launched);
        ui = uiOf(page, sandbox);
        await page.locator(sel.row(session)).first().click({ timeout: 30_000 });
        await ui.waitReply('ccm-links-done', { timeout: 60_000 });
      };
      await check('links-restart', async () => {
        await restart();
        const restarted = await settled();
        note('restart', restarted);
        assert.deepEqual(restarted, live);
      });
      await check('links-history', async () => {
        await ui.closeChat();
        await restart();
        const history = await settled();
        note('history', history);
        assert.deepEqual(history, live);
        await app.close().catch(() => {});
      });
    },
  };
}
