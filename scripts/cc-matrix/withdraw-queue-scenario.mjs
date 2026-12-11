// "Back to the box" on the queue panel (turnAction withdrawQueue): two messages queued behind a held reply, one of two
// lines, taken back with Claude Code's Up into Lectern's box; Claude Code's box is empty again, the reply finishes and
// neither message is sent. With nothing queued the action is refused and no Up reaches the terminal (it would recall
// the last prompt into Claude Code's box). Native behaviour: scratch probe-queue-withdraw.mjs, 2.1.332–2.1.345.
import assert from 'node:assert/strict';
import { sel } from './app.mjs';

const borderRule = /^\s*(?:[─━]{5,}|[─━]{3,} .+ [─━]{3,})\s*$/u;
/** Claude Code's input box off a plain capture: its upper border and rows (U+00A0 after ❯ read as a space). */
export function nativeBox(screen) {
  const lines = screen.split('\n').map(line => line.replace(/ /gu, ' ').trimEnd());
  let end = lines.length - 1;
  while (end >= 0 && !lines[end]) end--;
  let bottom = end;
  while (bottom >= 0 && !borderRule.test(lines[bottom])) bottom--;
  let top = bottom - 1;
  while (top >= 0 && !borderRule.test(lines[top])) top--;
  return top < 0 ? undefined : { upper: lines[top], rows: lines.slice(top + 1, bottom) };
}

export function withdrawQueueScenario({ startChat, delay }) {
  return {
    id: 'withdraw-queue',
    features: ['withdraw-queue', 'withdraw-queue-empty'],
    timeoutMs: 240_000,
    async run(ctx) {
      const { ui, page, api, folders, check, note } = ctx;
      const first = 'First queued message ccm:wq-a\nwith its second line', second = 'Second queued message ccm:wq-b';
      for (const name of ['wq-a', 'wq-b']) api.script(name, () => ({ text: `Never sent (${name}).` }));
      const held = name => api.script(name, () => ({ text: `Held reply done (ccm-${name}-done).`, gate: name }));
      /** The reply `gate` runs: held at the fake API, Lectern's stop button on. */
      const running = async gate => {
        for (let i = 0; i < 120 && !api.waiting(gate); i++) await delay(250);
        assert.ok(api.waiting(gate), `the request ${gate} reached the fake API`);
        await page.waitForFunction(s => { const el = document.querySelector(s); return el && !el.disabled; }, sel.stop, { timeout: 30_000 });
      };
      const box = async () => nativeBox(await ui.screen());
      const emptyBox = value => value?.rows.length === 1 && value.rows[0].trim() === '❯' && !/ History \d+\/\d+ /u.test(value.upper);
      await check('withdraw-queue', async () => {
        held('wq-held');
        await startChat(ctx, folders.main, 'A held reply ccm:wq-held');
        await running('wq-held');
        try {
          for (const [index, text] of [first, second].entries()) {
            await ui.type(text);
            await page.locator(sel.turnAction).first().click();
            await page.waitForFunction(([s, n]) => document.querySelectorAll(s).length === n, [`${sel.queue} li`, index + 1], { timeout: 20_000 });
          }
          note('native.queued', (await box())?.rows);
          await page.locator(`${sel.queue} [data-withdraw-queue]`).click();
          await page.waitForFunction(([s, wanted]) => document.querySelector(s)?.value === wanted, [sel.composer, `${first}\n${second}`], { timeout: 20_000 });
          await page.locator(sel.queue).waitFor({ state: 'detached', timeout: 20_000 });
          const after = await box();
          note('native.after', after);
          assert.ok(emptyBox(after), `Claude Code's box is empty: ${JSON.stringify(after)}`);
          // The stop button comes back once the poll after the action publishes (it is off while the action runs).
          await page.waitForFunction(s => { const el = document.querySelector(s); return el && !el.disabled; }, sel.stop, { timeout: 15_000 });
          assert.ok(api.waiting('wq-held') >= 1, 'the held request is still open');
        } finally { api.release('wq-held'); }
        await ui.waitReply('ccm-wq-held-done', { timeout: 60_000 });
        await ui.waitStatus('idle', 30_000);
        await delay(2500);
        const sent = api.requests.filter(r => r.script === 'wq-a' || r.script === 'wq-b').map(r => r.script);
        assert.deepEqual(sent, [], 'neither queued message went out');
        assert.equal(await page.locator(sel.composer).inputValue(), `${first}\n${second}`, 'the text stays in Lectern\'s box');
        await ui.type('');
      });
      await check('withdraw-queue-empty', async () => {
        held('wq-held2');
        await ui.send('Another held reply ccm:wq-held2');
        await running('wq-held2');
        try {
          const row = page.locator(sel.activeRow);
          const [workspace, session] = await Promise.all([row.getAttribute('data-workspace-id'), row.getAttribute('data-session-id')]);
          const pane = await ui.pane(), pid = Number(ctx.sandbox.tmux('display-message', '-p', '-t', pane, '#{pane_pid}').trim());
          const outcome = await page.evaluate(([w, s, p, n]) => window.desktop.turnAction(w, s, p, n, { kind: 'withdrawQueue' })
            .then(result => ({ result }), error => ({ error: String(error?.message ?? error) })), [workspace, session, pane, pid]);
          note('empty.outcome', outcome);
          // Refused by the backend's own check (the input box shows no queue hint), not by the controller's identity check.
          assert.match(outcome.error ?? '', /画面已变化|native screen changed/iu, `refused: ${JSON.stringify(outcome)}`);
          await delay(800);
          const after = await box();
          note('empty.native', after);
          assert.ok(emptyBox(after), `no Up reached Claude Code (nothing recalled): ${JSON.stringify(after)}`);
        } finally { api.release('wq-held2'); }
        await ui.waitReply('ccm-wq-held2-done', { timeout: 60_000 });
        await ui.waitStatus('idle', 30_000);
      });
    },
  };
}
