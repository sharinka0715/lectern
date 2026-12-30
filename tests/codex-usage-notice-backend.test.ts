// Codex's own rows over its box against a real Codex CLI (sandbox CODEX_HOME, loopback fake service, private tmux):
// Lectern starts it with no tips (no "└ Tip: …" under a turn past 30 s), and its usage notice ("⚠ 5h limit: 9% left ·
// resets at …", right above the box once a quota window is past its threshold) is no reply text, hides no busy row or
// queue, and refuses no key. Skipped where codex is not installed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { Transport } from '../src/backend/transport';
import { codexRead } from '../src/codex/adapter';
import { codexPreview } from '../src/codex/preview';
import { codexWorld, skipWithoutCodex, until } from './helpers/codex-sandbox';
import { harness, started } from './helpers/codex-commands';

const plans = {
  hold: [{ gate: 'hold', text: 'Held reply done.' }],
  quota: [{ text: 'Quota reply.' }],
  hold2: [{ gate: 'hold2', text: 'Second held reply done.' }],
  stream: [{ chunks: [{ text: 'Streaming the first line.\n' }, { text: 'A second line arrives.\n', delay: 300 }, { text: 'Never shown.\n', delay: 60_000 }] }],
};
/** A custom provider's quota (x-codex-* headers on each answer): past 75% used, the 5h window warns. */
const LOW = { primary: { used: 91, windowMinutes: 300, resetsIn: 5400 }, secondary: { used: 40, windowMinutes: 10_080, resetsIn: 300_000 } };
const NOTICE = /^ +⚠ 5h limit: 9% left\b/mu;

test('codex usage notice backend: no tips; the usage notice is no reply text and hides no busy row or queue', { skip: skipWithoutCodex, timeout: 300_000 }, async () => {
  const world = await codexWorld({ tmux: 'cxnotice', fake: { plans } });
  const h = harness(world, new Transport(undefined, {}), 'cxnotice');
  const shown = async (id: string) => codexRead(await h.read(id))?.display ?? '';
  try {
    const { id } = await started(h);
    // A turn past 30 s: Codex would add "└ Tip: …" under its busy row; Lectern's start turns tips off.
    await h.backend.sendMessage(h.workspace, id, 'hold me cx:hold');
    const busyPane = await h.busy(id, 'the held reply');
    await new Promise(resolve => setTimeout(resolve, 31_000));
    // With animations off (macOS CI Reduced Motion), Codex 0.179.0 stops timer-only ticks of "Working (Ns)" until
    // a viewport redraw (SIGWINCH) arrives; nudging the tmux window width forces a redraw without emitting reply text.
    const redraw = async () => {
      if (!world.tmux || !busyPane.session.paneId) return;
      execFileSync('tmux', world.tmux.args('resize-window', '-t', busyPane.session.paneId, '-x', '119'));
      await new Promise(resolve => setTimeout(resolve, 100));
      execFileSync('tmux', world.tmux.args('resize-window', '-t', busyPane.session.paneId, '-x', '120'));
    };
    await redraw();
    let polls = 0;
    const held = await until(async () => {
      const read = await h.read(id);
      if (/Working \(3\d+s/u.test(codexRead(read)?.display ?? '')) return read;
      if (++polls % 4 === 0) await redraw();
      return undefined;
    }, 'Working past 30 s', 15_000);
    assert.match(codexRead(held)!.display!, /Working \(3\d+s/u);
    assert.doesNotMatch(codexRead(held)!.display!, /└ Tip: /u);
    assert.equal(codexRead(held)!.screen.busy?.detail, undefined);
    world.fake.release('hold');
    await until(async () => (await h.read(id), h.replied('hold me cx:hold') || undefined), 'the held reply');
    await h.idle(id, 'idle after the held reply');
    // The quota past its threshold: the next answer's headers bring the notice.
    world.fake.setQuota(LOW);
    await h.backend.sendMessage(h.workspace, id, 'quota now cx:quota');
    await until(async () => NOTICE.test(await shown(id)) || undefined, 'the usage notice');
    await h.idle(id, 'idle with the notice');
    // A reply streaming under it: the preview is the reply's text alone.
    await h.backend.sendMessage(h.workspace, id, 'stream please cx:stream');
    const streaming = await until(async () => { const read = codexRead(await h.read(id)); return read?.lastTurn?.text.includes('A second line arrives.') ? read : undefined; }, 'the streamed text');
    assert.match(streaming.display ?? '', NOTICE);
    assert.equal(streaming.lastTurn!.text, 'Streaming the first line.\nA second line arrives.');
    const preview = codexPreview(streaming.screen, streaming.lastTurn, 'stream please cx:stream', '', streaming.title);
    assert.deepEqual([preview.text, preview.status], ['Streaming the first line.\nA second line arrives.', 'working']);
    let pane = await h.read(id);
    await h.backend.turnAction(h.workspace, id, pane.session.paneId!, pane.panePid!, { kind: 'stop' });
    const idle = codexRead(await h.idle(id, 'idle after the stop'))!;
    // A reset past midnight is said with its day (" on 15 Dec", usage_notice.rs): a run late in the evening sees one.
    assert.match(idle.screen.usageNotice?.text ?? '', /^⚠ 5h limit: 9% left · resets at \S+(?: [AP]M)?(?: on \d{1,2} [A-Z][a-z]{2})?$/u, 'a provider\'s quota: no "/status"');
    assert.equal(idle.screen.conversationEnd, idle.screen.usageNotice!.row);
    // The busy row and a queued message over the notice; the queue taken back (its key's guard spans the notice row).
    await h.backend.sendMessage(h.workspace, id, 'hold again cx:hold2');
    pane = await until(async () => { const result = await h.read(id); return codexRead(result)?.screen.busy?.source === 'status' && NOTICE.test(codexRead(result)!.display!) ? result : undefined; }, 'the busy row over the notice');
    assert.equal(codexRead(pane)!.screen.busy!.title, 'Working');
    await h.backend.turnAction(h.workspace, id, pane.session.paneId!, pane.panePid!, { kind: 'queue', text: 'queued under the notice' });
    const queued = await until(async () => { const read = codexRead(await h.read(id)); return read?.screen.pending?.queued.length ? read : undefined; }, 'the queued row');
    assert.deepEqual(queued.screen.pending!.queued.map(item => item.text), ['queued under the notice']);
    assert.ok(queued.screen.usageNotice, 'the notice still shows');
    assert.deepEqual(await h.backend.turnAction(h.workspace, id, pane.session.paneId!, pane.panePid!, { kind: 'withdrawQueue' }), { withdrawn: 'queued under the notice' });
    world.fake.release('hold2');
    await until(async () => (await h.read(id), h.replied('hold again cx:hold2') || undefined), 'the second held reply');
  } catch (error) {
    try { for (const p of world.tmux?.tmux('list-panes', '-a', '-F', '#{pane_id}').trim().split('\n') ?? []) console.error(world.tmux!.tmux('capture-pane', '-p', '-t', p)); } catch { /* none */ }
    throw error;
  } finally {
    assert.deepEqual(await world.cleanup(), []);
  }
});
