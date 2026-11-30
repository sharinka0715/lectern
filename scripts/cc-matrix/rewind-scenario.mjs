// Rewind from Lectern as from Claude Code's /rewind (2.1.300–2.1.332): its confirmation offers the code
// choices only when Write/Edit changed files since the prompt, two summaries (with optional context) and
// "Never mind" (back to the list). Each case starts a chat in a git repository or a plain folder, rewinds
// from a prompt's bubble, picks a choice in Lectern's panel and checks the files, the chat and the box,
// and how long the panel took and how long the window stalled meanwhile.
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { sel } from './app.mjs';
import { compareVersions } from './versions.mjs';

const panel = 'section.rewind-panel:not([data-leaving])';

export function rewindScenario({ startChat, delay }) {
  return {
    id: 'rewind-choices',
    sandboxPhase: 'rewind',
    features: ['rewind-code-both', 'rewind-conversation', 'rewind-code-only', 'rewind-no-change', 'rewind-bash-only', 'rewind-summarize-from',
      'rewind-summarize-upto', 'rewind-after-compact', 'rewind-long'],
    timeoutMs: 1_200_000,
    async run(ctx) {
      const { ui, page, api, folders, check, note } = ctx;
      const failed = [];
      // Every case runs; one that differs from Claude Code is its own failed row.
      const soft = (id, fn) => check(id, fn).catch(error => { failed.push(`${id}: ${String(error?.message ?? error).split('\n')[0]}`); });
      const tool = (name, input) => ({ blocks: [{ type: 'tool_use', name, input }] });
      const turn = (name, steps = [], text) => api.script(name, ({ step }) => step < steps.length ? steps[step] : { text: text ?? `Done ${name} (ccm-${name}-done).` });
      const read = (folder, name) => readFile(path.join(folder.cwd, name), 'utf8').catch(() => null);
      /** A new chat of five turns: text, Write <p>-a.txt, Read+Edit it, Bash into <p>-b.txt, text. */
      const five = async (folder, p) => {
        const a = path.join(folder.cwd, `${p}-a.txt`);
        turn(`${p}1`);
        turn(`${p}2`, [tool('Write', { file_path: a, content: 'one\n' })]);
        turn(`${p}3`, [tool('Read', { file_path: a }), tool('Edit', { file_path: a, old_string: 'one', new_string: 'one\ntwo' })]);
        turn(`${p}4`, [tool('Bash', { command: `echo bash >> ${p}-b.txt`, description: 'Append' })]);
        turn(`${p}5`);
        const prompts = [`First turn ccm:${p}1`, `Create a file ccm:${p}2`, `Edit the file ccm:${p}3`, `Bash change ccm:${p}4`, `Last turn ccm:${p}5`];
        await startChat(ctx, folder, prompts[0]);
        await ui.waitReply(`ccm-${p}1-done`);
        for (const [i, prompt] of prompts.slice(1).entries()) { await ui.send(prompt); await ui.waitReply(`ccm-${p}${i + 2}-done`, { timeout: 40_000 }); }
        await ui.waitStatus('idle', 30_000).catch(() => {});
        return prompts;
      };
      /** Window stalls (main-thread tasks over 50 ms) from now on. */
      const watchStalls = () => page.evaluate(() => {
        window.__rwStalls = [];
        window.__rwObserver?.disconnect();
        window.__rwObserver = new PerformanceObserver(list => { for (const entry of list.getEntries()) window.__rwStalls.push(Math.round(entry.duration)); });
        window.__rwObserver.observe({ type: 'longtask', buffered: false });
      }).catch(() => {});
      const stalls = () => page.evaluate(() => { window.__rwObserver?.disconnect(); const all = window.__rwStalls ?? []; return { max: Math.max(0, ...all), total: all.reduce((a, b) => a + b, 0) }; }).catch(() => ({}));
      /** Scroll up (reading earlier pages) until `prompt`'s bubble is in the chat. */
      const reveal = async prompt => {
        const message = page.locator(sel.user).filter({ hasText: prompt }).last();
        for (let i = 0; i < 12 && !await message.count(); i++) {
          await page.locator('.conversation-scroll').evaluate(el => { el.scrollTop = 0; }).catch(() => {});
          await delay(1000);
        }
        return message;
      };
      /** Rewind from `prompt`'s bubble to the panel's confirmation: the ms it took. */
      const openConfirm = async prompt => {
        const message = await reveal(prompt);
        await message.scrollIntoViewIfNeeded();
        await message.hover();
        await watchStalls();
        const started = Date.now();
        await message.locator('button.message-rewind').click();
        await page.locator(`${panel} [data-rewind-choice]`).first().waitFor({ timeout: 60_000 });
        return Date.now() - started;
      };
      const shownChoices = () => page.locator(`${panel} [data-rewind-choice]`).evaluateAll(els => els.map(el => el.dataset.rewindChoice));
      const panelText = selector => page.locator(`${panel} ${selector}`).allTextContents();
      const choose = async (choice, context) => {
        if (context) await page.locator(`${panel} .rewind-context input`).fill(context);
        await page.locator(`${panel} [data-rewind-choice="${choice}"]`).click();
      };
      const boxHas = (text, timeout = 30_000) => page.waitForFunction(([selector, wanted]) => document.querySelector(selector)?.value === wanted, [sel.composer, text], { timeout });
      const prompts = () => page.locator(`${sel.user} .message-content`).allTextContents();
      const all = ['Restore code and conversation', 'Restore conversation', 'Restore code', 'Summarize from here', 'Summarize up to here', 'Never mind'];
      const plain = ['Restore conversation', 'Summarize from here', 'Summarize up to here', 'Never mind'];
      /** Close what a failed case left: the panel, Claude Code's menu or a put-back draft. */
      const settle = async () => {
        for (let i = 0; i < 3 && await page.locator(panel).count(); i++) { await page.locator(`${panel} header button`).click().catch(() => {}); await delay(800); }
        await ui.composer.fill('').catch(() => {});
      };
      const timed = async (id, started) => { const result = { ms: started, ...await stalls() }; note(`${id}.timing`, result); return result; };

      // Write and Edit changed the file since the prompt: six choices, the code line and the warning.
      await soft('rewind-code-both', async () => {
        const p = await five(folders.git, 'cb');
        await timed('code-both', await openConfirm(p[2]));
        assert.deepEqual(await shownChoices(), all);
        assert.match((await panelText('[data-rewind-code]')).join(), /cb-a\.txt（-1）/u);
        assert.equal((await panelText('.rewind-warning')).length, 1);
        await choose('Restore code and conversation');
        await boxHas(p[2]);
        assert.deepEqual([await read(folders.git, 'cb-a.txt'), await read(folders.git, 'cb-b.txt')], ['one\n', 'bash\n'], 'the edit is undone, the Bash change kept');
        assert.deepEqual((await prompts()).filter(text => text.includes('ccm:cb')), p.slice(0, 2));
      });
      await settle();
      await soft('rewind-conversation', async () => {
        const p = await five(folders.git, 'cv');
        await openConfirm(p[2]);
        await choose('Restore conversation');
        await boxHas(p[2]);
        assert.equal(await read(folders.git, 'cv-a.txt'), 'one\ntwo\n', 'the code stays');
        assert.deepEqual((await prompts()).filter(text => text.includes('ccm:cv')), p.slice(0, 2));
      });
      await settle();
      await soft('rewind-code-only', async () => {
        const p = await five(folders.plain, 'co');
        await openConfirm(p[2]);
        await choose('Restore code');
        await page.locator(panel).waitFor({ state: 'detached', timeout: 30_000 });
        await delay(1500);
        assert.equal(await read(folders.plain, 'co-a.txt'), 'one\n');
        assert.deepEqual((await prompts()).filter(text => text.includes('ccm:co')), p, 'the conversation stays');
        assert.equal(await ui.composer.inputValue(), '');
      });
      await settle();
      // Nothing Write or Edit changed since the last prompt: four choices.
      await soft('rewind-no-change', async () => {
        const p = await five(folders.plain, 'nc');
        await openConfirm(p[4]);
        assert.deepEqual(await shownChoices(), plain);
        assert.match((await panelText('[data-rewind-code]')).join(), /没有可恢复的代码改动/u);
        await choose('Restore conversation');
        await boxHas(p[4]);
        assert.deepEqual((await prompts()).filter(text => text.includes('ccm:nc')), p.slice(0, 4));
      });
      await settle();
      // Only a Bash change since: four choices and its warning; "Never mind" goes back to the list.
      await soft('rewind-bash-only', async () => {
        const p = await five(folders.git, 'bo');
        await openConfirm(p[3]);
        assert.deepEqual(await shownChoices(), plain);
        // Claude Code warns about Bash changes from 2.1.326; before, the page says nothing about them.
        if (compareVersions(ctx.version, '2.1.326') >= 0) assert.match((await panelText('.rewind-warning')).join(), /命令运行时改动的文件无法恢复/u);
        await choose('Never mind');
        await page.locator(`${panel} .rewind-choices button[data-checkpoint]`).first().waitFor({ timeout: 30_000 });
        note('bash-only.details', await panelText('.rewind-choices [data-rewind-detail]'));
        await page.locator(`${panel} header button`).click();
        await page.locator(panel).waitFor({ state: 'detached', timeout: 30_000 });
        await ui.ready(30_000);
        assert.deepEqual((await prompts()).filter(text => text.includes('ccm:bo')), p, 'nothing changed');
      });
      await settle();
      // Summaries: from here (with context; the prompt comes back once written), and up to here.
      api.script('@compact', () => ({ text: '<summary>\n1. Primary Request and Intent: rewind summary for the matrix (ccm-rewind-summary).\n</summary>' }));
      await soft('rewind-summarize-from', async () => {
        const p = await five(folders.plain, 'sf');
        await openConfirm(p[2]);
        await choose('Summarize from here', 'keep the edits short');
        await boxHas(p[2], 60_000);
        await delay(1500);
        note('summarize-from.chat', (await ui.transcript()).slice(-6).map(m => `${m.role}/${m.source}: ${m.text.slice(0, 60)}`));
        await page.screenshot({ path: path.join(ctx.dir, 'rewind-summarize-from.png') }).catch(() => {});
        await writeFile(path.join(ctx.dir, 'rewind-summarize-from.screen.txt'), await ui.screen()).catch(() => {});
        note('summarize-from.requests', api.requests.slice(-4).map(r => r.kind));
        const receipt = page.locator('[data-compact-receipt]:not([data-leaving])');
        await receipt.waitFor({ timeout: 20_000 });
        assert.match(await receipt.textContent(), /已总结从这里开始的 \d+ 条消息/u);
        await receipt.locator('summary').click();
        assert.match(await receipt.locator('[data-summary-context]').textContent(), /keep the edits short/u);
      });
      await settle();
      await soft('rewind-summarize-upto', async () => {
        const p = await five(folders.plain, 'su');
        await openConfirm(p[2]);
        await choose('Summarize up to here');
        await page.locator(panel).waitFor({ state: 'detached', timeout: 60_000 });
        await ui.ready(60_000).catch(async error => {
          await page.screenshot({ path: path.join(ctx.dir, 'rewind-summarize-upto-locked.png') }).catch(() => {});
          await writeFile(path.join(ctx.dir, 'rewind-summarize-upto-locked.screen.txt'), await ui.screen()).catch(() => {});
          note('summarize-upto.locked', await page.locator(sel.composer).getAttribute('placeholder').catch(() => null));
          throw error;
        });
        await delay(1500);
        note('summarize-upto.chat', (await ui.transcript()).slice(-6).map(m => `${m.role}/${m.source}: ${m.text.slice(0, 60)}`));
        await page.screenshot({ path: path.join(ctx.dir, 'rewind-summarize-upto.png') }).catch(() => {});
        await writeFile(path.join(ctx.dir, 'rewind-summarize-upto.screen.txt'), await ui.screen()).catch(() => {});
        assert.equal(await ui.composer.inputValue(), '');
        assert.match(await page.locator('[data-compact-receipt]:not([data-leaving])').textContent({ timeout: 20_000 }), /已总结到这里为止的 \d+ 条消息/u);
      });
      await settle();
      // A prompt before /compact, in the same process: listed, its code restorable.
      await soft('rewind-after-compact', async () => {
        const a = path.join(folders.git.cwd, 'ac-a.txt');
        turn('ac1'); turn('ac2', [tool('Write', { file_path: a, content: 'one\n' })]);
        turn('ac3', [tool('Read', { file_path: a }), tool('Edit', { file_path: a, old_string: 'one', new_string: 'one\ntwo' })]); turn('ac4');
        await startChat(ctx, folders.git, 'First turn ccm:ac1');
        await ui.waitReply('ccm-ac1-done');
        await ui.send('Create a file ccm:ac2'); await ui.waitReply('ccm-ac2-done', { timeout: 40_000 });
        await ui.send('/compact');
        await page.locator('[data-compact-receipt]:not([data-leaving])').waitFor({ timeout: 60_000 });
        await ui.send('Edit the file ccm:ac3'); await ui.waitReply('ccm-ac3-done', { timeout: 40_000 });
        await ui.send('Last turn ccm:ac4'); await ui.waitReply('ccm-ac4-done', { timeout: 40_000 });
        await page.locator('.rewind-launch').click();
        await page.locator('dialog.rewind-picker .rewind-choices button', { hasText: 'Create a file ccm:ac2' }).click();
        await page.locator(`${panel} [data-rewind-choice]`).first().waitFor({ timeout: 60_000 });
        assert.deepEqual(await shownChoices(), all);
        await choose('Restore code and conversation');
        await boxHas('Create a file ccm:ac2');
        assert.equal(await read(folders.git, 'ac-a.txt'), null, 'the file Write created is gone');
      });
      await settle();
      // A long chat (40 turns of some 3 KB each): rewinding many turns back stays quick and the window responsive.
      await soft('rewind-long', async () => {
        const long = 'This reply is long enough to make the transcript sizeable for the rewind timing. '.repeat(40);
        for (let i = 1; i <= 40; i++) turn(`lg${i}`, [], `${long}(ccm-lg${i}-done)`);
        await startChat(ctx, folders.plain, 'Long turn 1 ccm:lg1');
        await ui.waitReply('ccm-lg1-done');
        for (let i = 2; i <= 40; i++) { await ui.send(`Long turn ${i} ccm:lg${i}`); await ui.waitReply(`ccm-lg${i}-done`, { timeout: 40_000 }); }
        await ui.waitStatus('idle', 30_000).catch(() => {});
        const timing = await timed('long', await openConfirm('Long turn 22 ccm:lg22'));
        assert.deepEqual(await shownChoices(), plain);
        await choose('Restore conversation');
        await boxHas('Long turn 22 ccm:lg22');
        assert.ok(!(await prompts()).some(text => text.includes('ccm:lg22')), 'turn 22 and later left the chat');
        assert.ok(timing.ms < 8000, `the confirmation took ${timing.ms} ms`);
        assert.ok(!timing.max || timing.max < 1500, `the window stalled for ${timing.max} ms`);
      });
      await settle();
      assert.deepEqual(failed, [], `${failed.length} cases differ from Claude Code:\n${failed.join('\n')}`);
    },
  };
}
