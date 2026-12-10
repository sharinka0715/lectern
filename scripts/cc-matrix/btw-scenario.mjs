// Claude Code's /btw side question from Lectern (2.1.300–2.1.332). Claude Code answers in a panel in
// place of its input box, from the conversation alone (no tools), writing nothing to the transcript,
// and keeps the exchanges of its process for later side questions; Esc drops an answer still coming,
// "f" forks the newest into a background agent, "x" clears the earlier ones. Lectern types the
// question, reads the answer off that panel (scrolling through a long one), closes it again and shows
// the answer in its own panel over the input box. Each case asks from Lectern's box and compares.
import assert from 'node:assert/strict';
import path from 'node:path';
import { sel } from './app.mjs';

const panel = 'section.btw-panel:not([data-leaving])';
const long = Array.from({ length: 60 }, (_, i) => `- Item ${i + 1} of the long side answer`);

export function btwScenario({ startChat, poll, delay }) {
  return {
    id: 'btw',
    features: ['btw-idle', 'btw-long', 'btw-cjk', 'btw-busy', 'btw-history', 'btw-close-answering', 'btw-stop', 'btw-clear', 'btw-fork', 'btw-terminal'],
    timeoutMs: 900_000,
    async run(ctx) {
      const { ui, page, api, folders, check, note, sandbox, dir } = ctx;
      const shot = name => page.screenshot({ path: path.join(dir, `btw-${name}.png`) }).catch(() => {});
      const failed = [];
      const soft = (id, fn) => check(id, fn).catch(error => { failed.push(`${id}: ${String(error?.message ?? error).split('\n')[0]}`); });
      // What each side question's request carried (Claude Code sends the earlier side questions along).
      const carried = new Map();
      const answer = (name, text, extra = {}) => api.script(name, ({ messages }) => { carried.set(name, JSON.stringify(messages)); return { text, ...extra }; });
      const shown = () => page.locator(`${panel} .btw-line`).evaluateAll(els => els.map(el => el.textContent));
      const status = () => page.locator(panel).getAttribute('data-btw-status', { timeout: 2_000 }).catch(() => null);
      const waitStatus = (wanted, timeout = 30_000) => page.waitForFunction(([selector, value]) => document.querySelector(selector)?.dataset.btwStatus === value, [panel, wanted], { timeout });
      /** Claude Code's own input box is back (its panel closed). */
      const boxBack = () => poll(() => ui.screen(), screen => /^❯ /mu.test(screen ?? '') && !/esc to close\s*$/iu.test((screen ?? '').trimEnd()), 20_000);
      const ask = async question => {
        await page.locator(sel.composer).fill(`/btw ${question}`);
        await page.locator(sel.composer).press('Enter');
        try { await page.locator(`${panel} [data-btw-question]`).filter({ hasText: question.slice(0, 20) }).waitFor({ timeout: 20_000 }); }
        catch (error) {
          const state = await page.evaluate(([composer, stop]) => ({ draft: document.querySelector(composer)?.value, disabled: document.querySelector(composer)?.getAttribute('aria-disabled'),
            stop: document.querySelector(stop)?.disabled, error: document.querySelector('.composer-error, .error-banner, [role=alert]')?.textContent,
            popup: !!document.querySelector('.composer-completion, [role=listbox]'), form: { ...document.querySelector('form.composer')?.dataset } }), [sel.composer, sel.stop]).catch(() => ({}));
          throw new Error(`${error.message.split('\n')[0]} ${JSON.stringify(state)}`);
        }
      };
      const userPrompts = () => page.locator(`${sel.user} .message-content`).allTextContents();
      const close = async () => { if (await page.locator(panel).count()) await page.locator(`${panel} .btw-close`).click(); await page.locator(panel).waitFor({ state: 'detached', timeout: 10_000 }); };

      // Its own first exchange: another scenario of the same run answers ccm:hello its own way.
      api.script('btw-hello', () => ({ text: 'Ready for side questions (ccm-btw-hello).' }));
      await startChat(ctx, folders.main, 'Hello there ccm:btw-hello');
      await ui.waitReply('ccm-btw-hello', { timeout: 60_000 });
      await ui.waitStatus('idle', 30_000).catch(() => {});

      await soft('btw-idle', async () => {
        answer('btw-a', '# Heading\n\nSide answer A: `code` and **bold**.\n\n```js\nconst a = 1;\n```\n\n- first point\n- second point');
        const before = await userPrompts();
        const started = Date.now();
        await ask('what is this ccm:btw-a');
        await waitStatus('done');
        note('idle-ms', Date.now() - started);
        assert.deepEqual(await shown(), ['Heading', '', 'Side answer A: code and bold.', '', 'const a = 1;', '', '- first point', '- second point']);
        // Inline code keeps a colour of its own (bright white, or a light blue in 256 colours).
        assert.match(await page.locator(`${panel} .btw-run`).filter({ hasText: /^code$/u }).first().getAttribute('class'), /\b(?:code|tone-\w+)\b/u);
        await boxBack();
        // Nothing of it in the conversation, and the conversation still works.
        assert.deepEqual(await userPrompts(), before);
        assert.ok(!(await ui.transcript()).some(m => m.text.includes('Side answer A')), 'the answer is not in the chat');
        await shot('idle');
        // Esc in the box closes it, as in Claude Code.
        await page.locator(sel.composer).press('Escape');
        await page.locator(panel).waitFor({ state: 'detached', timeout: 10_000 });
      });

      await soft('btw-long', async () => {
        answer('btw-long', `A long side answer.\n\n${long.join('\n')}\n\nThe end of it.`);
        await ask('a long one ccm:btw-long');
        await waitStatus('done', 60_000);
        const lines = await shown();
        assert.deepEqual(lines.filter(line => line.startsWith('- Item')), long, 'every item, in order, once');
        assert.equal(lines.at(-1), 'The end of it.');
        await shot('long');
        await boxBack();
        await close();
      });

      await soft('btw-cjk', async () => {
        const text = '中文的旁问回答：' + '这是一段很长的中文内容，用来观察折行。'.repeat(12);
        answer('btw-cjk', text);
        await ask('中文问题 ccm:btw-cjk');
        await waitStatus('done');
        assert.deepEqual(await shown(), [text]);
        await close();
      });

      await soft('btw-busy', () => busyCase().finally(() => api.release('slow-main')));
      async function busyCase() {
        api.script('slow-main', () => ({ text: 'Slow main reply (ccm-slow-main-done).', gate: 'slow-main' }));
        answer('btw-busy', 'Answered while the main turn runs.');
        await ui.send('Work slowly ccm:slow-main');
        // The reply runs (the prompt is in the transcript, the send done).
        await ui.waitUser('Work slowly ccm:slow-main', 30_000);
        await page.locator('form.composer[data-in-turn]').waitFor({ timeout: 30_000 });
        await ask('are we busy ccm:btw-busy');
        await waitStatus('done');
        // The reply still runs, and can still be stopped.
        await page.waitForFunction(selector => document.querySelector(selector)?.disabled === false, sel.stop, { timeout: 5_000 })
          .catch(() => { throw new Error('the stop button stays'); });
        assert.deepEqual(await shown(), ['Answered while the main turn runs.']);
        await shot('busy');
        await boxBack();
        api.release('slow-main');
        await ui.waitReply('ccm-slow-main-done', { timeout: 60_000 });
        assert.equal(await status(), 'done', 'the side panel stays open across the reply');
        await close();
        await ui.waitStatus('idle', 30_000).catch(() => {});
      }

      await soft('btw-history', async () => {
        answer('btw-second', 'The second side answer.');
        await ask('a second one ccm:btw-second');
        await waitStatus('done');
        // Claude Code sends the earlier side questions along with a new one.
        assert.match(carried.get('btw-second') ?? '', /are we busy ccm:btw-busy/u, 'the earlier side question went along');
        assert.ok(await page.locator(`${panel} [data-btw-position]`).count(), 'earlier ones can be browsed');
        await page.locator(`${panel} .btw-browse button`).first().click();
        assert.match(await page.locator(`${panel} [data-btw-question]`).textContent(), /are we busy/u);
        await page.locator(`${panel} .btw-browse button`).last().click();
        assert.match(await page.locator(`${panel} [data-btw-question]`).textContent(), /a second one/u);
        await close();
      });

      await soft('btw-close-answering', async () => {
        api.script('btw-held', () => ({ text: 'Too late (ccm-btw-held).', gate: 'btw-held' }));
        await ask('held ccm:btw-held');
        await waitStatus('answering');
        await page.locator(`${panel} .btw-close`).click();
        await page.locator(panel).waitFor({ state: 'detached', timeout: 10_000 });
        await boxBack();
        api.release('btw-held');
        await delay(2_000);
        // Claude Code dropped it, and Lectern can send again.
        const screen = await ui.screen();
        assert.ok(!screen.includes('Too late'), 'the late answer shows nowhere');
        await ui.send('Still here ccm:after-close');
        await ui.waitReply('OK.', { timeout: 30_000 });
      });

      await soft('btw-stop', async () => {
        api.script('slow-stop', () => ({ text: 'Never finished (ccm-slow-stop).', gate: 'slow-stop' }));
        api.script('btw-stopheld', () => ({ text: 'Never answered.', gate: 'btw-stopheld' }));
        await ui.waitStatus('idle', 30_000).catch(() => {});
        await ui.send('Work slowly again ccm:slow-stop');
        await ui.waitUser('Work slowly again ccm:slow-stop', 30_000);
        await page.locator('form.composer[data-in-turn]').waitFor({ timeout: 30_000 });
        await ask('while stopping ccm:btw-stopheld');
        await waitStatus('answering');
        // Stop closes the side question first (as Esc would), then stops the reply.
        await page.locator(sel.stop).click();
        await waitStatus('cancelled', 20_000);
        await ui.waitStatus('idle', 30_000);
        api.release('slow-stop'); api.release('btw-stopheld');
        await close().catch(() => {});
      });

      await soft('btw-clear', async () => {
        answer('btw-third', 'The third side answer.');
        await ask('a third one ccm:btw-third');
        await waitStatus('done');
        await page.locator(`${panel} footer button`).filter({ hasText: /清空历史|Clear history/u }).click();
        await page.waitForFunction(selector => !document.querySelector(`${selector} [data-btw-position]`), panel, { timeout: 20_000 });
        await boxBack();
        // The next side question no longer carries the cleared ones.
        answer('btw-fourth', 'The fourth side answer.');
        await close();
        await ask('a fourth one ccm:btw-fourth');
        await waitStatus('done');
        const body = carried.get('btw-fourth') ?? '';
        assert.ok(body.includes('ccm:btw-third') && !body.includes('ccm:btw-second'), 'only the side question kept goes along');
      });

      await soft('btw-fork', async () => {
        api.script('btw-fourth', () => ({ text: 'Forked side answer (ccm-btw-forked).' }));
        await page.locator(`${panel} footer button`).filter({ hasText: /分叉|Fork/u }).click();
        await page.locator(panel).waitFor({ state: 'detached', timeout: 20_000 });
        await boxBack();
        // A background agent takes the question on; its result comes back into the conversation.
        await ui.waitReply('ccm-btw-forked', { timeout: 90_000 });
        await ui.waitStatus('idle', 60_000).catch(() => {});
      });

      await soft('btw-terminal', async () => {
        answer('btw-term', 'Asked in the terminal.');
        const pane = await ui.pane();
        sandbox.tmux('send-keys', '-t', pane, '-l', '/btw typed in the terminal ccm:btw-term');
        await delay(400);
        sandbox.tmux('send-keys', '-t', pane, 'Enter');
        // Lectern takes the panel on: reads the answer and closes it.
        await page.locator(`${panel} [data-btw-question]`).filter({ hasText: 'typed in the terminal' }).waitFor({ timeout: 30_000 });
        await waitStatus('done');
        assert.deepEqual(await shown(), ['Asked in the terminal.']);
        await boxBack();
        await close();
      });

      if (failed.length) throw new Error(failed.join('\n'));
    },
  };
}
