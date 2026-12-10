// Stop like Claude Code's Esc (2.1.300–2.1.332 alike). Early (no text or tool call after the prompt yet,
// thinking aside), with its own input box empty and nothing queued, Claude Code takes the prompt back into
// its input box and out of the conversation; otherwise the prompt stays, marked interrupted. A draft in
// Lectern's box counts as one in Claude Code's: the prompt stays and the draft too. Each case sends a
// prompt from Lectern, stops it, and compares what Lectern then shows with what Claude Code did, and
// how soon (Claude Code repaints in some 0.1 s; Lectern must show the outcome within `quick` ms).
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { sel } from './app.mjs';

const visible = text => (text ?? '').replace(/\s+/gu, '');

export function interruptScenario({ startChat, poll, delay, nativeStatus }) {
  return {
    id: 'interrupt-restore',
    features: ['early', 'edit-resend', 'resend', 'think', 'late-text', 'late-tool', 'after-tool', 'wrap', 'multiline', 'tall', 'duplicate', 'file-ref',
      'retry', 'during-send', 'double-stop', 'switch-back', 'renamed', 'draft', 'queued', 'bg-shell', 'bg-agent'],
    timeoutMs: 1_200_000,
    async run(ctx) {
      const { ui, page, api, folders, check, note, sandbox } = ctx;
      /** Every change of the chat's prompts, the stop button and the chat box, every 10 ms. */
      const record = () => page.evaluate(([users, stop, composer]) => {
        const log = window.__irLog = [], start = window.__irStart = performance.now();
        let last;
        clearInterval(window.__irTimer);
        window.__irTimer = setInterval(() => {
          const button = document.querySelector(stop);
          const state = JSON.stringify({
            users: [...document.querySelectorAll(users)].slice(-2).map(el => `${el.dataset.source ?? '?'}:${el.querySelector('.message-content')?.textContent.trim().slice(0, 30)}`),
            stop: button ? button.disabled ? 'disabled' : 'enabled' : 'none',
            count: document.querySelectorAll(users).length,
            draft: document.querySelector(composer)?.value.slice(0, 40) ?? null,
            interrupted: document.querySelectorAll('article.message .message-interrupted').length,
          });
          if (state !== last) { log.push({ ms: Math.round(performance.now() - start), ...JSON.parse(state) }); last = state; }
        }, 10);
      }, [sel.user, sel.stop, sel.composer]);
      const mark = label => page.evaluate(label => window.__irLog?.push({ mark: label, ms: Math.round(performance.now() - window.__irStart) }), label);
      const recorded = () => page.evaluate(() => { clearInterval(window.__irTimer); return window.__irLog ?? []; });
      /** Claude Code's input box: the rows between the last two rules (a named session's rule carries its name; a
       * box taller than it shows, 2.1.326+, "↑ N more"). */
      const nativeBox = async () => {
        const lines = (await ui.screen()).split('\n'), rules = lines.flatMap((line, i) => /^─{3,}/.test(line) ? [i] : []);
        return rules.length < 2 ? undefined : lines.slice(rules.at(-2) + 1, rules.at(-1)).map(line => line.replace(/^❯ ?|^ {2}/u, '')).join('\n').trimEnd();
      };
      const stopReady = () => page.waitForFunction(selector => { const el = document.querySelector(selector); return el && !el.disabled; }, sel.stop, { timeout: 40_000 });
      /** What Lectern shows about `prompt`: its bubbles (and whether a reply marked interrupted follows the
       * last), the chat box and the stop button. */
      const observe = prompt => page.evaluate(([users, composer, stop, wanted]) => {
        const squash = text => (text ?? '').replace(/\s+/gu, '');
        const bubbles = [...document.querySelectorAll(users)].filter(el => squash(el.querySelector('.message-content')?.textContent).includes(wanted));
        let next = bubbles.at(-1)?.nextElementSibling;
        while (next && !next.matches('article.message')) next = next.nextElementSibling;
        // Prompts between it and the next reply (a queued one Claude Code took into the stopped turn), and that reply.
        const between = [];
        let reply = next;
        while (reply && !reply.matches('article.message-assistant')) {
          if (reply.matches('article.message-user')) between.push(squash(reply.querySelector('.message-content')?.textContent));
          reply = reply.nextElementSibling;
        }
        const box = document.querySelector(composer), button = document.querySelector(stop);
        // The box draws an attached file's @-mention as a chip: figure spaces around hidden tag characters.
        const labels = [...document.querySelectorAll('form.composer .composer-chip-face')].map(el => el.dataset.chipLabel);
        let chip = 0;
        const draft = box?.value.replace(/\u2007\u{E0001}[\u{E0030}-\u{E0039}]{1,9}\u{E002D}[\u{E0030}-\u{E0039}]{1,2}\u{E007F}\u2007*/gu, () => `@${labels[chip++] ?? '?'}`);
        return { bubbles: bubbles.length, source: bubbles.at(-1)?.dataset.source, interrupted: !!next?.matches('article.message-assistant') && !!next.querySelector('.message-interrupted'),
          between, laterInterrupted: !!reply?.querySelector('.message-interrupted'),
          draft: draft ?? null, locked: box?.getAttribute('aria-disabled') === 'true' || !!box?.disabled, placeholder: box?.placeholder ?? '',
          stop: button ? button.disabled ? 'disabled' : 'enabled' : 'none', rewind: !!document.querySelector('.rewind-menu, [data-rewind-menu]') };
      }, [sel.user, sel.composer, sel.stop, visible(prompt).slice(0, 40)]);
      /** What differs from Claude Code: `restore` (box holds the prompt, no bubble) or `keep` (bubble marked interrupted, box keeps `draft`). */
      const problems = (expect, seen, before, prompt, native, draft = '', screen = '') => {
        const out = [];
        if (expect === 'restore') {
          if (seen.draft !== prompt) out.push(seen.draft === '' ? 'box empty' : visible(seen.draft) === visible(prompt) ? 'box text differs in spacing' : `box holds ${JSON.stringify(seen.draft.slice(0, 40))}`);
          if (seen.bubbles > before) out.push(`prompt still in the chat (${seen.source})`);
          if (seen.locked) out.push(`box locked: ${seen.placeholder}`);
          // A tall box shows only its last rows.
          if (!visible(native) || !visible(prompt).includes(visible(native))) out.push(`Claude Code's box: ${JSON.stringify((native ?? '').slice(0, 40))}`);
        } else {
          if (seen.bubbles <= before) out.push('prompt gone from the chat');
          // Claude Code may take a queued prompt into the turn it stops (2.1.321 once, in CI): its own screen then shows that
          // prompt above "Interrupted", and the mark belongs after it, as Lectern shows it.
          else if (!seen.interrupted && !(seen.laterInterrupted && seen.between.length && interruptedAfter(screen, prompt, seen.between))) out.push('no interrupted mark');
          if (seen.draft !== draft) out.push(`box holds ${JSON.stringify((seen.draft ?? '').slice(0, 40))}`);
          if (seen.locked) out.push(`box locked: ${seen.placeholder}`);
        }
        if (seen.stop !== 'none') out.push(`stop button ${seen.stop}`);
        if (seen.rewind) out.push('rewind menu open');
        return out;
      };
      /** Whether Claude Code's screen shows `prompts` (squashed) after the stopped `prompt` and above its "Interrupted" row. */
      const interruptedAfter = (screen, prompt, prompts) => {
        const rows = screen.split('\n').map(row => row.replace(/\s+/gu, ''));
        const start = rows.findLastIndex(row => row.includes(visible(prompt).replace(/\s+/gu, '').slice(0, 30)));
        const stop = rows.findIndex((row, i) => i > start && /^⎿Interrupted/u.test(row));
        return start >= 0 && stop > start && prompts.every(text => rows.slice(start + 1, stop).some(row => row.replace(/^❯/u, '').length > 0 && text.includes(row.replace(/^❯/u, '').slice(0, 20))));
      };
      /** Empty both boxes and wait for an idle chat. */
      const reset = async () => {
        // A stop that did not take (or a turn still running): stop it now.
        if ((await observe('\u0000never')).stop === 'enabled') { await page.locator(sel.stop).click().catch(() => {}); await delay(1500); }
        const pane = await ui.pane();
        // Ctrl+C empties a box that holds text (as Lectern's own clear does); never on an empty box, where twice would quit.
        // A box that kept its text after one press holds no draft (a dim hint): stop there.
        for (let i = 0, text = await nativeBox() ?? '', was; i < 2 && pane && text !== '' && text !== was; i++) {
          sandbox.tmux('send-keys', '-t', pane, 'C-c'); await delay(500); was = text; text = await nativeBox() ?? '';
        }
        await ui.composer.fill('').catch(() => {});
        await poll(() => observe('\u0000never'), seen => seen.stop === 'none' && !seen.locked, 20_000).catch(() => {});
        await delay(800);
      };
      /** When after the stop the chat reached the final state: as many prompts as before the send and text in the
       * box (the same prompt may be in the chat already; an attached file shows as a chip), or one more mark. */
      const settledAt = (timeline, expect) => {
        const at = timeline.findIndex(e => e.mark === 'stop');
        if (at < 0) return;
        const prompts = timeline.find(e => !e.mark)?.count, marks = timeline.slice(0, at).filter(e => !e.mark).at(-1)?.interrupted ?? 0;
        const done = timeline.slice(at).find(e => !e.mark && (expect === 'restore' ? e.count === prompts && !!e.draft : e.interrupted > marks));
        return done && Math.max(0, done.ms - timeline[at].ms);
      };
      // Every case runs: one that differs from Claude Code is its own failed row, and the scenario fails at the end.
      const failed = [];
      /** Send from Lectern's box once it can be used (20 s at most: a locked box is the case's own failure). */
      const send = async (text, label = 'send') => {
        try {
          await page.waitForFunction(selector => { const el = document.querySelector(selector); return el && !el.disabled && el.getAttribute('aria-disabled') !== 'true'; }, sel.composer, { timeout: 20_000 });
        } catch (error) {
          const seen = await observe('\u0000never').catch(() => undefined);
          note(`${label}.locked`, { placeholder: seen?.placeholder, stop: seen?.stop, native: (await nativeBox().catch(() => ''))?.slice(0, 80) });
          await page.screenshot({ path: path.join(ctx.dir, `interrupt-${label}-locked.png`) }).catch(() => {});
          await writeFile(path.join(ctx.dir, `interrupt-${label}-locked.screen.txt`), await ui.screen()).catch(() => {});
          throw new Error(`Lectern's box stayed locked: ${seen?.placeholder ?? '?'}`);
        }
        await ui.composer.fill(text);
        await page.locator(sel.send).click({ timeout: 10_000 });
      };
      /** A step that prepares later cases: a failure is noted and the cases go on. */
      const step = async (name, fn) => { try { await fn(); } catch (error) { failed.push(`${name} (setup): ${String(error?.message ?? error).split('\n')[0]}`); note(`${name}.setupError`, String(error?.message ?? error).slice(0, 400)); } };
      const clickStop = async () => { await stopReady(); await mark('stop'); await page.locator(sel.stop).click(); };
      /** Send `prompt`, wait for `ready`, type `draft`, stop (`stop`), and compare with Claude Code after `settle` ms. */
      const stopCase = (id, { prompt, expect, gate, ready, draft, stop = clickStop, after, settle = 3500, immediate = false, quick = 1500 }) => check(id, async () => {
        await reset();
        const before = (await observe(prompt)).bubbles;
        await record();
        await send(prompt, id);
        await mark('sent');
        if (gate && !immediate) await poll(() => api.waiting(gate), n => n > 0, 30_000);
        if (ready) await ready();
        if (draft) await ui.composer.fill(draft);
        await stop();
        await delay(settle);
        const seen = await observe(prompt), native = await nativeBox(), timeline = await recorded();
        const found = problems(expect, seen, before, prompt, native, draft, await ui.screen().catch(() => ''));
        // As quick as Claude Code's own Esc: the chat shows the outcome at once, not after the next read.
        const settledMs = settledAt(timeline, expect);
        if (!found.length && quick && (settledMs === undefined || settledMs > quick)) found.push(`shown after ${settledMs ?? '?'} ms`);
        const result = { expect, problems: found, settledMs, native: native?.slice(0, 60), nativeStatus: await nativeStatus(sandbox, await ui.activeSessionId()), seen };
        note(id, result);
        if (found.length) {
          note(`${id}.timeline`, timeline);
          await page.screenshot({ path: path.join(ctx.dir, `interrupt-${id}.png`) }).catch(() => {});
          await writeFile(path.join(ctx.dir, `interrupt-${id}.screen.txt`), await ui.screen()).catch(() => {});
        }
        if (gate) api.release(gate);
        if (after && !found.length) await after(seen);
        assert.deepEqual(found, [], `${id}: ${found.join('; ')}`);
      }).catch(error => { failed.push(`${id}: ${String(error?.message ?? error).split('\n')[0]}`); });
      /** A prompt the fake API holds (no answer at all) until the case releases it. */
      const held = name => { api.script(name, () => ({ gate: name, text: `Held answer (ccm-${name}-done).` })); return name; };
      api.script('ir-seed', () => ({ text: 'Seeded (ccm-ir-seed).' }));
      api.script('ir-other', () => ({ text: 'Other chat (ccm-ir-other).' }));
      await startChat(ctx, folders.tasks, 'Another chat ccm:ir-other');
      await ui.waitReply('ccm-ir-other');
      const other = await ui.activeSessionId();
      await startChat(ctx, folders.main, 'Seed the chat ccm:ir-seed');
      await ui.waitReply('ccm-ir-seed');
      const main = await ui.activeSessionId();

      await stopCase('early', { prompt: 'Early stop ccm:ir-early', gate: held('ir-early'), expect: 'restore' });
      api.script('ir-edited', () => ({ text: 'Edited answer (ccm-ir-edited-done).' }));
      await stopCase('edit-resend', { prompt: 'Stop then edit ccm:ir-edit-src', gate: held('ir-edit-src'), expect: 'restore', after: async () => {
        await ui.composer.fill('Edited prompt ccm:ir-edited');
        await page.locator(sel.send).click({ timeout: 10_000 });
        await ui.waitReply('ccm-ir-edited-done', { timeout: 30_000 });
        await delay(1500);
        assert.equal((await observe('Stop then edit ccm:ir-edit-src')).bubbles, 0, 'the stopped prompt stays out of the chat');
        assert.equal((await observe('Edited prompt ccm:ir-edited')).bubbles, 1, 'the edited prompt shows once');
      } });
      await stopCase('resend', { prompt: 'Stop then resend ccm:ir-resend', gate: held('ir-resend'), expect: 'restore', after: async () => {
        await page.locator(sel.send).click({ timeout: 10_000 });
        await ui.waitReply('ccm-ir-resend-done', { timeout: 30_000 });
        await delay(1500);
        assert.equal((await observe('Stop then resend ccm:ir-resend')).bubbles, 1, 'the prompt shows once');
      } });
      api.script('ir-think', () => ({ blocks: [{ type: 'thinking', thinking: 'Considering the request carefully. '.repeat(12) }, { type: 'text', text: 'Thought (ccm-ir-think-done).' }], chunk: 8, delayMs: 200 }));
      await stopCase('think', { prompt: 'Think first ccm:ir-think', expect: 'restore', ready: () => delay(2500) });
      const para = 'The compatibility matrix streams this sentence slowly so that the turn can be stopped. ';
      api.script('ir-late', () => ({ text: para.repeat(8) + 'ccm-ir-late-end', chunk: 10, delayMs: 200 }));
      await stopCase('late-text', { prompt: 'Late stop ccm:ir-late', expect: 'keep',
        ready: () => page.waitForFunction(s => [...document.querySelectorAll(s)].some(el => el.textContent.includes('streams this sentence')), sel.assistant, { timeout: 30_000 }) });
      api.script('ir-tool', ({ step }) => step === 0 ? { blocks: [{ type: 'tool_use', name: 'Bash', input: { command: `node -e "setTimeout(() => {}, 40000)"`, description: 'Wait a while', timeout: 120000 } }] }
        : { text: 'Tool answer (ccm-ir-tool-done).' });
      await stopCase('late-tool', { prompt: 'Tool stop ccm:ir-tool', expect: 'keep', ready: () => poll(() => api.requests.filter(r => r.script === 'ir-tool').length, n => n > 0, 30_000).then(() => delay(2500)) });
      api.script('ir-after-tool', ({ step }) => step === 0 ? { blocks: [{ type: 'tool_use', name: 'Bash', input: { command: 'echo ccm-ir-tool-ran', description: 'Quick' } }] }
        : { gate: 'ir-after-tool', text: 'After tool (ccm-ir-after-tool-done).' });
      await stopCase('after-tool', { prompt: 'After a tool ccm:ir-after-tool', gate: 'ir-after-tool', expect: 'keep', ready: () => delay(800) });
      // Wider than Claude Code's box (Lectern's terminal is 120 columns): it wraps there.
      await stopCase('wrap', { prompt: '请帮我把这个仓库里所有和中断相关的逻辑梳理一遍，列出每个入口、每种状态之间怎样转换，并标出哪些地方依赖终端画面、哪些地方依赖 JSONL 记录，最后给出改进建议 ccm:ir-wrap',
        gate: held('ir-wrap'), expect: 'restore' });
      await stopCase('multiline', { prompt: '第一行：先看看\n第二行：再改改 ccm:ir-lines', gate: held('ir-lines'), expect: 'restore' });
      const tall = Array.from({ length: 30 }, (_, i) => `第 ${i + 1} 行：这是一条很长的多行提示词，用来看输入框放不下时会怎样`).join('\n') + '\nend ccm:ir-tall';
      await stopCase('tall', { prompt: tall, gate: held('ir-tall'), expect: 'restore' });
      // The same words as an earlier prompt.
      let dup = 0;
      api.script('ir-dup', () => ++dup === 1 ? { text: 'First time (ccm-ir-dup-1).' } : { gate: 'ir-dup', text: 'Again (ccm-ir-dup-2).' });
      await step('duplicate', async () => {
        await reset();
        await send('继续 ccm:ir-dup');
        await ui.waitReply('ccm-ir-dup-1', { timeout: 30_000 });
        await ui.waitStatus('idle', 30_000).catch(() => {});
      });
      await stopCase('duplicate', { prompt: '继续 ccm:ir-dup', gate: 'ir-dup', expect: 'restore' });
      await writeFile(path.join(folders.main.cwd, 'ccm-notes.txt'), 'notes for the interrupt matrix\n');
      await stopCase('file-ref', { prompt: 'Read @ccm-notes.txt then stop ccm:ir-file', gate: held('ir-file'), expect: 'restore' });
      // Claude Code retries a 529 after 1, 2, 4… s and shows the wait.
      let retries = 0;
      // Before 2.1.326 Claude Code gives up after three in a row: two, then the held answer; stop while it waits to retry.
      api.script('ir-retry', () => ++retries <= 2 ? { status: 529, errorType: 'overloaded_error', errorMessage: 'Overloaded' } : { gate: 'ir-retry', text: 'Retried (ccm-ir-retry-done).' });
      await stopCase('retry', { prompt: 'Retry stop ccm:ir-retry', expect: 'restore', ready: () => poll(() => retries, n => n >= 1, 30_000).then(() => delay(300)),
        stop: async () => {
          const ready = await page.waitForFunction(s => { const el = document.querySelector(s); return el && !el.disabled; }, sel.stop, { timeout: 4000 }).then(() => true, () => false);
          note('retry.stopReady', { ready, retries });
          await mark('stop');
          if (ready) await page.locator(sel.stop).click();
        } });
      api.release('ir-retry');
      // Clicked while Lectern still types the prompt in (the stop button may still be off).
      await stopCase('during-send', { prompt: 'Stop while sending ccm:ir-send', gate: held('ir-send'), expect: 'restore', immediate: true, quick: 0,
        stop: async () => {
          await page.waitForFunction(s => { const el = document.querySelector(s); return el && !el.disabled; }, sel.stop, { timeout: 2000 }).catch(() => {});
          note('during-send.button', { ...await page.evaluate(() => ({ sending: !!document.querySelector('form.composer .interrupt-button') })), stop: (await observe('\u0000never')).stop });
          await mark('stop');
          await page.evaluate(s => document.querySelector(s)?.click(), sel.stop);
        } });
      // Clicked twice, the second some 250 ms later.
      await stopCase('double-stop', { prompt: 'Stop twice ccm:ir-twice', gate: held('ir-twice'), expect: 'restore',
        stop: async () => { await stopReady(); await mark('stop'); await page.locator(sel.stop).click(); await delay(250); await page.evaluate(s => document.querySelector(s)?.click(), sel.stop); } });
      await stopCase('switch-back', { prompt: 'Stop then switch ccm:ir-switch', gate: held('ir-switch'), expect: 'restore', after: async () => {
        await page.locator(sel.row(other)).click();
        await delay(1500);
        await page.locator(sel.row(main)).click();
        await delay(2500);
        const seen = await observe('Stop then switch ccm:ir-switch');
        assert.equal(seen.draft, 'Stop then switch ccm:ir-switch', 'back in the chat, the box still holds it');
        assert.ok(!seen.locked, `the box can be used: ${seen.placeholder}`);
        assert.equal(seen.bubbles, 0, 'still out of the chat');
      } });
      // Named in the terminal (/rename): the input box's upper rule carries the name.
      await step('renamed', async () => {
        await reset();
        assert.equal(await nativeBox(), '', 'Claude Code\'s box is empty before /rename');
        sandbox.tmux('send-keys', '-t', await ui.pane(), '-l', '/rename ccm stop named');
        await delay(400);
        sandbox.tmux('send-keys', '-t', await ui.pane(), 'Enter');
        await poll(() => ui.screen(), screen => /ccm stop named/.test(screen.split('\n').slice(-8).join('\n')), 15_000).catch(() => note('renamed.noName', true));
      });
      await stopCase('renamed', { prompt: 'Stop in a named chat ccm:ir-named', gate: held('ir-named'), expect: 'restore' });
      // A draft typed in Lectern's box meanwhile: as if typed in Claude Code's box, the prompt stays.
      await stopCase('draft', { prompt: 'Stop with a draft ccm:ir-draft', gate: held('ir-draft'), draft: 'a draft typed meanwhile', expect: 'keep' });
      // A message queued behind it: the prompt stays and the queue goes out.
      api.script('ir-queued', () => ({ text: 'Queued answer (ccm-ir-queued-done).' }));
      await stopCase('queued', { prompt: 'Stop with a queue ccm:ir-busy', gate: held('ir-busy'), expect: 'keep', settle: 5000,
        ready: async () => {
          await ui.composer.fill('Queued behind ccm:ir-queued');
          await page.locator(sel.turnAction).first().click();
          await page.locator(sel.queue).waitFor({ timeout: 20_000 });
        },
        after: () => ui.waitReply('ccm-ir-queued-done', { timeout: 30_000 }) });
      // Background work keeps running after the reply: a command (Claude Code's status: shell), then a subagent (busy).
      api.script('ir-bg', ({ step }) => step === 0 ? { blocks: [{ type: 'tool_use', name: 'Bash', input: { command: `node -e "setTimeout(() => {}, 120000)"`, description: 'Background wait', run_in_background: true } }] }
        : { text: 'Background started (ccm-ir-bg-started).' });
      await step('bg-shell', async () => {
        await reset();
        await send('Start a background wait ccm:ir-bg');
        await ui.waitReply('ccm-ir-bg-started', { timeout: 30_000 });
        await delay(1500);
      });
      await stopCase('bg-shell', { prompt: 'Stop with a background command ccm:ir-bg-early', gate: held('ir-bg-early'), expect: 'restore' });
      api.script('ir-agent', ({ step }) => step === 0
        ? { blocks: [{ type: 'tool_use', name: 'Agent', input: { description: 'Interrupt helper', prompt: 'Work a while ccm:ir-helper', subagent_type: 'general-purpose', run_in_background: true } }] }
        : { text: `Helper launched (ccm-ir-agent-${step}).` });
      api.script('ir-helper', ({ step, body }) => step === 0 ? { blocks: [{ type: 'tool_use', name: 'Bash', input: { command: `node -e "setTimeout(() => {}, 90000)"`, description: 'Work a while', timeout: 120_000 } }] }
        : (body.tools ?? []).some(tool => tool.name === 'SubagentHandback') ? { blocks: [{ type: 'tool_use', name: 'SubagentHandback', input: { message: 'Helper done.' } }] } : { text: 'Helper done.' });
      await step('bg-agent', async () => {
        await reset();
        await send('Launch a helper ccm:ir-agent');
        await ui.waitReply('ccm-ir-agent-1', { timeout: 40_000 });
        await delay(2000);
      });
      await stopCase('bg-agent', { prompt: 'Stop with a helper running ccm:ir-agent-early', gate: held('ir-agent-early'), expect: 'restore' });
      await reset();
      assert.deepEqual(failed, [], `${failed.length} cases differ from Claude Code:\n${failed.join('\n')}`);
    },
  };
}
