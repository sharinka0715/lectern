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
        // Each wait names itself when it fails (the three gave the same message once and the cause stayed unclear).
        const step = (what, wait) => wait.catch(error => { throw new Error(`${what}: ${String(error?.message ?? error).split('\n')[0]}`); });
        await choose('Never mind');
        await step('the list after "Never mind"', page.locator(`${panel} .rewind-choices button[data-checkpoint]`).first().waitFor({ timeout: 30_000 }));
        note('bash-only.details', await panelText('.rewind-choices [data-rewind-detail]'));
        await page.locator(`${panel} header button`).click();
        await step('the panel closing', page.locator(panel).waitFor({ state: 'detached', timeout: 30_000 }));
        await step('the box ready again', ui.ready(30_000));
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

/** A bash-mode command and a long paste, both typed into Claude Code's own box: /rewind lists the
 * command once ("! echo …") and the paste by its first line (saved wrapped in <pasted_content> from
 * 2.1.332). Lectern's list must line up with it (it counted the command's output as a row of its own and
 * compared the paste by its wrapper: "does not line up with the current branch"), and the chat shows
 * neither record's tags. */
export function rewindShellPasteScenario({ startChat, delay }) {
  return {
    id: 'rewind-shell-paste',
    sandboxPhase: 'rewind',
    features: ['rewind-shell-paste'],
    timeoutMs: 300_000,
    async run(ctx) {
      const { ui, page, api, folders, check, note, sandbox } = ctx;
      for (const n of [1, 2, 3, 4]) api.script(`sp${n}`, () => ({ text: `Done sp${n} (ccm-sp${n}-done).` }));
      const prompts = () => page.locator(`${sel.user} .message-content`).allTextContents();
      const boxHas = (text, timeout = 30_000) => page.waitForFunction(([selector, wanted]) => document.querySelector(selector)?.value === wanted, [sel.composer, text], { timeout });
      await check('rewind-shell-paste', async () => {
        await startChat(ctx, folders.plain, 'Before the shell ccm:sp1');
        await ui.waitReply('ccm-sp1-done');
        await ui.waitStatus('idle', 30_000).catch(() => {});
        const pane = await ui.pane();
        sandbox.tmux('send-keys', '-t', pane, '-l', '!'); await delay(300);
        sandbox.tmux('send-keys', '-t', pane, '-l', 'echo shell-ran'); await delay(300);
        sandbox.tmux('send-keys', '-t', pane, 'Enter');
        for (let i = 0; i < 40 && !/⎿\s+shell-ran/.test(await ui.screen()); i++) await delay(250);
        await delay(800);
        await ui.send('After the shell ccm:sp2'); await ui.waitReply('ccm-sp2-done');
        await ui.waitStatus('idle', 30_000).catch(() => {});
        sandbox.tmux('set-buffer', Array.from({ length: 30 }, (_, i) => `pasted row ${i + 1}`).join('\n'));
        sandbox.tmux('paste-buffer', '-p', '-t', pane); await delay(700);
        sandbox.tmux('send-keys', '-t', pane, '-l', ' ccm:sp3'); await delay(300);
        sandbox.tmux('send-keys', '-t', pane, 'Enter');
        await ui.waitReply('ccm-sp3-done', { timeout: 40_000 });
        await ui.send('Last prompt ccm:sp4'); await ui.waitReply('ccm-sp4-done');
        await ui.waitStatus('idle', 30_000).catch(() => {});
        const shown = await prompts();
        note('bubbles', shown.map(text => text.slice(0, 40)));
        const message = page.locator(sel.user).filter({ hasText: 'After the shell ccm:sp2' }).last();
        await message.scrollIntoViewIfNeeded(); await message.hover();
        await message.locator('button.message-rewind').click();
        // Either the confirmation, or the error Lectern shows when its list does not line up.
        const choice = page.locator(`${panel} [data-rewind-choice="Restore conversation"]`), refused = page.locator('.error-banner[role="alert"]');
        await choice.or(refused).first().waitFor({ timeout: 60_000 });
        if (!await choice.count()) assert.fail(`no confirmation: ${await refused.first().innerText()}`);
        await choice.click();
        await boxHas('After the shell ccm:sp2');
        assert.deepEqual((await prompts()).filter(text => text.includes('ccm:sp')), ['Before the shell ccm:sp1']);
        assert.ok(!shown.some(text => /<pasted_content|<bash-/u.test(text)), 'no record tags in the chat');
        assert.ok(shown.some(text => text.startsWith('pasted row 1') && text.trimEnd().endsWith('ccm:sp3')), 'the paste shows as its lines and the typed text');
      });
    },
  };
}

/** Rewinding after a stop, from Lectern as the user does it: the stop button while a tool runs, before any
 * output (Claude Code takes the prompt back into its box: its record stays in the transcript but leaves the
 * /rewind list, with nothing written to say so), the same with Esc pressed in the terminal, the same after
 * the chat was read again from its start, and with a prompt queued behind the running tool. Each case
 * rewinds to the chat's first prompt and must reach the confirmation, not "does not line up". */
export function rewindAfterStopScenario({ startChat, delay }) {
  const cases = ['stop-tool', 'stop-early', 'esc-early', 'stop-early-reread', 'stop-tool-queued', 'stop-tool-continue'];
  return {
    id: 'rewind-after-stop',
    sandboxPhase: 'rewind',
    features: cases.map(id => `rewind-${id}`),
    timeoutMs: 600_000,
    async run(ctx) {
      const { ui, page, api, folders, check, note, sandbox } = ctx;
      const failed = [];
      const soft = (id, fn) => check(id, fn).catch(error => { failed.push(`${id}: ${String(error?.message ?? error).split('\n')[0]}`); });
      const slowTool = ({ step }) => step === 0 ? { blocks: [{ type: 'tool_use', name: 'Bash', input: { command: 'sleep 8', description: 'Wait' } }] } : { text: 'Tool finished (ccm-tool-done).' };
      const nativeBox = async () => (await ui.screen()).split('\n').filter(line => /^❯/.test(line)).at(-1)?.replace(/^❯\s?/, '').trim() ?? '';
      /** Empty both boxes: Lectern's, and Claude Code's with one Ctrl+C when it holds text. */
      const emptyBoxes = async () => {
        await ui.composer.fill('').catch(() => {});
        const pane = await ui.pane();
        if (pane && await nativeBox()) { sandbox.tmux('send-keys', '-t', pane, 'C-c'); await delay(600); }
      };
      const stop = async () => { await page.waitForFunction(s => { const el = document.querySelector(s); return el && !el.disabled; }, sel.stop, { timeout: 30_000 }); await page.locator(sel.stop).click(); await delay(3000); };
      /** Rewind to `prompt` from its bubble: the confirmation, or the error Lectern shows instead. */
      const rewindTo = async prompt => {
        await emptyBoxes(); await ui.waitStatus('idle', 30_000).catch(() => {});
        const message = page.locator(sel.user).filter({ hasText: prompt }).last();
        await message.scrollIntoViewIfNeeded(); await message.hover();
        await message.locator('button.message-rewind').click();
        const choice = page.locator(`${panel} [data-rewind-choice="Restore conversation"]`), refused = page.locator('.error-banner[role="alert"]');
        await choice.or(refused).first().waitFor({ timeout: 60_000 });
        if (!await choice.count()) assert.fail(`no confirmation: ${await refused.first().innerText()}`);
        await choice.click();
        await page.waitForFunction(([s, wanted]) => document.querySelector(s)?.value === wanted, [sel.composer, prompt], { timeout: 30_000 });
        await ui.composer.fill('');
      };
      /** A new chat: one answered prompt, then `then` (which stops a second one). */
      const chat = async (p, then) => {
        api.script(`${p}a`, () => ({ text: `First answer (ccm-${p}a-done).` }));
        await startChat(ctx, folders.plain, `First prompt ccm:${p}a`);
        await ui.waitReply(`ccm-${p}a-done`); await ui.waitStatus('idle', 30_000).catch(() => {});
        await then();
        await rewindTo(`First prompt ccm:${p}a`);
      };
      const toolRunning = () => page.waitForFunction(() => /sleep (?:8|20)/.test(document.body.innerText), undefined, { timeout: 30_000 }).then(() => delay(800));
      await soft('rewind-stop-tool', () => chat('st', async () => {
        api.script('stb', slowTool); await ui.send('Run a tool ccm:stb'); await toolRunning(); await stop();
      }));
      await soft('rewind-stop-early', () => chat('se', async () => {
        api.script('seb', () => ({ text: 'Never shown.', gate: 'seb' })); await ui.send('Stopped early ccm:seb');
        await delay(1500); await stop(); api.release('seb');
      }));
      await soft('rewind-esc-early', () => chat('ee', async () => {
        api.script('eeb', () => ({ text: 'Never shown.', gate: 'eeb' })); await ui.send('Esc in the terminal ccm:eeb');
        await delay(1500); sandbox.tmux('send-keys', '-t', await ui.pane(), 'Escape'); await delay(3000); api.release('eeb');
      }));
      await soft('rewind-stop-early-reread', () => chat('sr', async () => {
        api.script('srb', () => ({ text: 'Never shown.', gate: 'srb' })); await ui.send('Stopped then reread ccm:srb');
        await delay(1500); await stop(); api.release('srb');
        await emptyBoxes(); await page.reload(); await ui.waitReply('ccm-sra-done', { timeout: 60_000 }); await delay(2000);
      }));
      // Before 2.1.333 Claude Code saves this prompt off the branch (its parent the tool call); its /rewind list has it.
      await soft('rewind-stop-tool-queued', () => chat('sq', async () => {
        api.script('sqb', ({ step }) => step === 0 ? { blocks: [{ type: 'tool_use', name: 'Bash', input: { command: 'sleep 20', description: 'Wait' } }] } : { text: 'Tool finished (ccm-tool-done).' });
        api.script('sqc', () => ({ text: 'Queued answer (ccm-sqc-done).' }));
        // Queued from Lectern while the tool runs (the queue button: the round send button is not shown then).
        await ui.send('Run a tool ccm:sqb'); await toolRunning();
        await ui.composer.fill('Queued behind it ccm:sqc'); await page.locator(sel.turnAction).first().click();
        await page.locator(sel.queue).waitFor({ timeout: 20_000 }); await delay(500);
        // Esc in the terminal, like the probe: the tool is interrupted and the queue goes out.
        sandbox.tmux('send-keys', '-t', await ui.pane(), 'Escape'); await ui.waitReply('ccm-sqc-done', { timeout: 60_000 }).catch(() => {}); await delay(1500);
      }));
      await soft('rewind-stop-tool-continue', () => chat('sc', async () => {
        api.script('scb', slowTool); api.script('scc', () => ({ text: 'Next answer (ccm-scc-done).' }));
        await ui.send('Run a tool ccm:scb'); await toolRunning(); await stop();
        await emptyBoxes(); await ui.send('Next prompt ccm:scc'); await ui.waitReply('ccm-scc-done');
      }));
      note('failed', failed);
      assert.deepEqual(failed, [], `${failed.length} cases could not rewind:\n${failed.join('\n')}`);
    },
  };
}


/** Multi-line text from Lectern into Claude Code's box, never shown there as "[Pasted text #N +M lines]"
 * (one paste of more than two line breaks is): a /goal of several lines sent over the prompt a rewind or a
 * stop put back (Lectern clears the box first), from an idle box and during a reply (Claude Code must run it
 * with the whole condition, not send it as a plain prompt), and lines with tabs and a trailing ";". */
export function multilineInputScenario({ startChat, delay }) {
  const cases = ['multiline-rewind-goal', 'multiline-stop-goal', 'multiline-idle-goal', 'multiline-reply-goal', 'multiline-tabs', 'multiline-queue'];
  return {
    id: 'multiline-input',
    sandboxPhase: 'rewind',
    features: cases,
    timeoutMs: 600_000,
    async run(ctx) {
      const { ui, page, api, folders, check, note, sandbox } = ctx;
      const failed = [];
      const soft = (id, fn) => check(id, fn).catch(error => { failed.push(`${id}: ${String(error?.message ?? error).split('\n')[0]}`); });
      const boxHas = (text, timeout = 30_000) => page.waitForFunction(([selector, wanted]) => document.querySelector(selector)?.value === wanted, [sel.composer, text], { timeout });
      const flat = text => text.replace(/\s+/gu, '');
      const prompts = () => page.locator(`${sel.user} .message-content`).allTextContents();
      const banner = () => page.locator('.error-banner[role="alert"]').allInnerTexts().catch(() => []);
      const reply = n => api.script(n, () => ({ text: `Done ${n} (ccm-${n}-done).` }));
      /** The reply `gate` runs: its request is held at the fake API and Lectern's stop button is on (as interrupt-restore waits). */
      const running = async gate => {
        for (let i = 0; i < 120 && !api.waiting(gate); i++) await delay(250);
        await page.waitForFunction(s => { const el = document.querySelector(s); return el && !el.disabled; }, sel.stop, { timeout: 30_000 });
      };
      /** A /goal of four lines (the evaluator answers "met" at once) and its condition. */
      const goal = n => { const condition = `今晚的长期目标 ccm:${n} ccm-goal:yes\n1. 完成评测，保存视频。\n2. 拿到噪声测试的结论。\n3. 启动训练，排队就排着。`; reply(n); return { text: `/goal ${condition}`, condition }; };
      /** Every native frame from now on that shows a collapsed paste; the returned function stops and lists them. */
      const watchPastes = pane => {
        const seen = []; let on = true;
        const loop = (async () => { while (on) {
          for (const line of sandbox.capture(pane).split('\n')) if (/\[Pasted text/.test(line) && !seen.includes(line.trim())) seen.push(line.trim());
          await delay(40);
        } })();
        return async () => { on = false; await loop; return seen; };
      };
      /** Send with `submit`, then check the box never collapsed it and, for a /goal, that it ran with its whole condition. */
      const sent = async (label, submit, { condition, done }) => {
        const stop = watchPastes(await ui.pane());
        const evaluated = () => api.requests.some(r => r.kind === 'goal' && flat(r.condition ?? '') === flat(condition ?? ''));
        let ok = false, pastes;
        try {
          await submit();
          for (let i = 0; i < 160 && !ok; i++) { ok = condition ? evaluated() : await page.locator(sel.assistant).filter({ hasText: done }).count() > 0; if (!ok) await delay(250); }
        } finally { pastes = await stop(); }
        note(`${label}.pastes`, pastes); note(`${label}.banner`, await banner());
        if (!ok) note(`${label}.screen`, (await ui.screen()).split('\n').filter(line => line.trim()).slice(-14));
        assert.deepEqual(pastes, [], 'the native box never shows a collapsed paste');
        assert.ok(ok, condition ? `the goal ran with its whole condition: ${(await banner()).join(' | ')}` : `answered: ${(await banner()).join(' | ')}`);
      };
      await soft('multiline-rewind-goal', async () => {
        for (const n of ['mr1', 'mr2', 'mr3']) reply(n);
        const asked = 'A prompt of three lines\nits second line\nand its third ccm:mr2';
        await startChat(ctx, folders.plain, 'First prompt ccm:mr1'); await ui.waitReply('ccm-mr1-done');
        await ui.send(asked); await ui.waitReply('ccm-mr2-done', { timeout: 40_000 });
        await ui.send('Last prompt ccm:mr3'); await ui.waitReply('ccm-mr3-done', { timeout: 40_000 });
        await ui.waitStatus('idle', 30_000).catch(() => {});
        const message = page.locator(sel.user).filter({ hasText: 'A prompt of three lines' }).last();
        await message.scrollIntoViewIfNeeded(); await message.hover();
        await message.locator('button.message-rewind').click();
        await page.locator(`${panel} [data-rewind-choice="Restore conversation"]`).click({ timeout: 60_000 });
        await boxHas(asked);
        const g = goal('mrg');
        await sent('rewind', () => ui.send(g.text), g);
      });
      await soft('multiline-stop-goal', async () => {
        reply('ms0'); api.script('ms1', () => ({ text: 'Never shown.', gate: 'ms1' }));
        const asked = 'A stopped prompt\nof two lines ccm:ms1';
        await startChat(ctx, folders.plain, 'First prompt ccm:ms0'); await ui.waitReply('ccm-ms0-done');
        await ui.waitStatus('idle', 30_000).catch(() => {});
        await ui.send(asked);
        await running('ms1'); await page.locator(sel.stop).click();
        await boxHas(asked); api.release('ms1');
        await ui.waitStatus('idle', 30_000).catch(() => {});
        const g = goal('msg');
        await sent('stop', () => ui.send(g.text), g);
      });
      await soft('multiline-idle-goal', async () => {
        reply('mi0');
        await startChat(ctx, folders.plain, 'First prompt ccm:mi0'); await ui.waitReply('ccm-mi0-done');
        await ui.waitStatus('idle', 30_000).catch(() => {});
        const g = goal('mig');
        await sent('idle', () => ui.send(g.text), g);
      });
      await soft('multiline-reply-goal', async () => {
        api.script('mh0', () => ({ text: 'Held reply (ccm-mh0-done).', gate: 'mh0' }));
        await startChat(ctx, folders.plain, 'A held reply ccm:mh0');
        await running('mh0');
        const g = goal('mhg');
        await sent('reply', async () => { await ui.type(g.text); await page.locator(sel.composer).press('Enter'); await delay(2500); api.release('mh0'); }, g);
      });
      await soft('multiline-tabs', async () => {
        reply('mt0'); reply('mt1');
        await startChat(ctx, folders.plain, 'First prompt ccm:mt0'); await ui.waitReply('ccm-mt0-done');
        await ui.waitStatus('idle', 30_000).catch(() => {});
        const code = 'Code lines ccm:mt1\nint x = 1;\n\tif (x) {\n\t\treturn;\n\t}\nfind . -name a -exec rm {} \;\n;';
        await sent('tabs', () => ui.send(code), { done: 'ccm-mt1-done' });
        assert.equal(flat((await prompts()).at(-1) ?? ''), flat(code), 'every line and ";" arrived');
      });
      // Queued during a reply: a long prompt of several lines with a blank line among them, listed whole.
      await soft('multiline-queue', async () => {
        api.script('mq0', () => ({ text: 'Held reply (ccm-mq0-done).', gate: 'mq0' })); reply('mq1');
        await startChat(ctx, folders.plain, 'A held reply ccm:mq0');
        await running('mq0');
        const long = '持续观察各项指标的变化是否符合预期，出现问题就总结原因。'.repeat(4);
        const text = `请参考下面这段说明 ccm:mq1\n\n/goal 今晚的长期目标\n1. 完成评测。\n2. ${long}`;
        await sent('queue', async () => {
          try {
            await ui.type(text); await page.locator(sel.turnAction).first().click();
            for (let i = 0; i < 40 && !(await page.locator(`${sel.queue} li`).count()); i++) await delay(250);
            const listed = await page.locator(`${sel.queue} li`).allInnerTexts();
            note('queue.listed', listed.map(item => item.slice(0, 60)));
            assert.deepEqual(listed.map(flat), [flat(text)], 'the queue lists the whole prompt');
          } finally { api.release('mq0'); }
        }, { done: 'ccm-mq1-done' });
      });
      note('failed', failed);
      assert.deepEqual(failed, [], `${failed.length} cases failed:\n${failed.join('\n')}`);
    },
  };
}
