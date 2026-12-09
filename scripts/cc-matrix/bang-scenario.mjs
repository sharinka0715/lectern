// `!` commands (Claude Code's bash mode, src/shared/shell-command.ts) against the real CLI. Claude Code writes
// nothing while one runs; once it ends, `<bash-input>` and `<bash-stdout>…<bash-stderr>`, and (in this sandbox, as
// probe-bang.mjs found on 2.1.300 and 2.1.340) it then asks the model about it, whose answer follows in the turn.
import assert from 'node:assert/strict';
import { sel } from './app.mjs';

/** The `!` command bubbles and their replies, oldest first. */
const shellTurns = page => page.evaluate(() => {
  const nodes = [...document.querySelectorAll('article.message:not([data-leaving])')];
  return nodes.flatMap((node, i) => {
    const command = node.querySelector('.shell-prompt-code')?.textContent;
    if (node.dataset.role !== 'user' || command === undefined) return [];
    const reply = nodes[i + 1]?.dataset.role === 'assistant' ? nodes[i + 1] : undefined;
    const streams = Object.fromEntries([...reply?.querySelectorAll('.shell-stream') ?? []].map(stream => [stream.dataset.stream, stream.querySelector('.shell-output-text')?.textContent]));
    return [{ command, source: node.dataset.source, font: getComputedStyle(node.querySelector('.shell-prompt-code')).fontFamily,
      highlighted: !!node.querySelector('.sh-command'), state: reply?.querySelector('.shell-output')?.dataset.shellState, streams,
      answer: reply?.querySelector('.markdown')?.textContent ?? '', waiting: !!reply?.querySelector('[data-fade-placeholder]') }];
  });
});

export function bangScenario({ startChat, delay }) {
  return {
    id: 'bang-command',
    sandboxPhase: 'rewind',
    features: ['bang-output', 'bang-stop'],
    timeoutMs: 300_000,
    async run(ctx) {
      const { ui, page, api, folders, check, note, sandbox } = ctx;
      for (const n of [1, 2, 3, 4, 5, 6]) api.script(`bang${n}`, () => ({ text: `Saw it (ccm-bang${n}-done).` }));
      const done = async (command, timeout = 60_000) => page.waitForFunction(wanted => [...document.querySelectorAll('article.message-user:not([data-leaving])')]
        .some(node => node.querySelector('.shell-prompt-code')?.textContent === wanted && node.nextElementSibling?.querySelector('.shell-output[data-shell-state="done"]')), command, { timeout });
      await check('bang-output', async () => {
        await startChat(ctx, folders.plain, 'Before the commands ccm:bang1');
        await ui.waitReply('ccm-bang1-done');
        await ui.waitStatus('idle', 30_000);
        // Sent from Lectern: its bubble, claimed by its record; what it printed as the reply (all under stdout as
        // it succeeded), then the model's answer; never "waiting for Claude", and idle once answered.
        const sent = "printf 'ccm-bang-out\\n'; echo ccm:bang2 >&2";
        await ui.send('!' + sent);
        await done(sent);
        await ui.waitReply('ccm-bang2-done');
        await ui.waitStatus('idle', 30_000);
        // Typed in the terminal: the same.
        const pane = await ui.pane();
        sandbox.tmux('send-keys', '-t', pane, '-l', '!'); await delay(300);
        sandbox.tmux('send-keys', '-t', pane, '-l', 'echo ccm:bang3 typed'); await delay(300);
        sandbox.tmux('send-keys', '-t', pane, 'Enter');
        await done('echo ccm:bang3 typed');
        await ui.waitReply('ccm-bang3-done');
        await ui.waitStatus('idle', 30_000);
        // A prompt after them pairs with its own answer.
        await ui.send('After the commands ccm:bang4');
        await ui.waitReply('ccm-bang4-done');
        await ui.waitStatus('idle', 30_000);
        const turns = await shellTurns(page);
        note('turns', turns);
        assert.deepEqual(turns.map(turn => [turn.command, turn.source, turn.state, turn.streams, turn.waiting]), [
          [sent, 'jsonl', 'done', { stdout: 'ccm-bang-out\nccm:bang2' }, false],
          ['echo ccm:bang3 typed', 'jsonl', 'done', { stdout: 'ccm:bang3 typed' }, false]]);
        assert.ok(turns.every(turn => /mono/i.test(turn.font) && turn.highlighted), 'monospace, coloured as shell');
        assert.deepEqual(turns.map(turn => turn.answer), ['Saw it (ccm-bang2-done).', 'Saw it (ccm-bang3-done).']);
        const chat = await ui.transcript();
        assert.ok(!chat.some(message => message.source === 'pending' || /正在等待 Claude|Waiting for Claude|<bash-/u.test(message.text)), JSON.stringify(chat));
        const last = chat.slice(-2);
        assert.deepEqual(last.map(message => [message.role, message.text.includes('ccm:bang4') || message.text.includes('ccm-bang4-done')]), [['user', true], ['assistant', true]]);
        assert.equal(chat.filter(message => message.role === 'user' && message.text.includes(sent.slice(0, 20))).length, 1, 'one bubble for the command sent');
      });
      await check('bang-stop', async () => {
        await ui.waitStatus('idle', 30_000);
        // Running, it says so; stopped (the stop button), Claude Code puts it back into its box in bash mode,
        // and Lectern into its own, the bubble gone. Sent changed, Lectern leaves bash mode first, and it runs.
        const slow = 'sleep 20; echo ccm:bang5';
        await ui.send('!' + slow);
        await page.locator('.shell-output[data-shell-state="running"]').waitFor({ timeout: 30_000 });
        await page.locator(sel.stop).waitFor({ timeout: 30_000 });
        await delay(500);
        await page.locator(sel.stop).click();
        await page.waitForFunction(([selector, wanted]) => document.querySelector(selector)?.value === wanted, [sel.composer, '!' + slow], { timeout: 30_000 });
        await page.waitForFunction(wanted => ![...document.querySelectorAll('article.message-user:not([data-leaving]) .shell-prompt-code')].some(node => node.textContent === wanted), slow, { timeout: 30_000 });
        // (Lectern shows the stop at once; Claude Code's box holds the command again a moment later.)
        let back = false;
        const boxed = /^\s*─{20,}\s*\n!\s+sleep 20; echo ccm:bang5\s*\n\s*─{20,}\s*$/mu;
        for (let i = 0; i < 40 && !back; i++) { back = boxed.test(await ui.screen()); if (!back) await delay(250); }
        note('screen after stop', (await ui.screen()).split('\n').filter(Boolean).slice(-4));
        assert.ok(back, 'Claude Code put the command back into its box');
        await delay(1000);
        assert.equal((await shellTurns(page)).filter(turn => turn.command === slow).length, 0, 'stopped, it left the chat as Claude Code took it back');
        const changed = 'echo ccm:bang6 changed';
        await page.locator(sel.composer).fill('!' + changed);
        await page.locator(sel.send).click();
        await done(changed);
        await ui.waitReply('ccm-bang6-done');
        await ui.waitStatus('idle', 30_000);
        const turn = (await shellTurns(page)).find(item => item.command === changed);
        assert.deepEqual([turn?.source, turn?.streams], ['jsonl', { stdout: 'ccm:bang6 changed' }]);
        // Nothing of the stopped command was left in Claude Code's box.
        const screen = await ui.screen();
        assert.ok(!/sleep 20/u.test(screen.split('\n').slice(-6).join('\n')), screen);
      });
    },
  };
}
