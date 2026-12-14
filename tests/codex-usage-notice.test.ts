// Codex CLI's usage notice ("⚠ 5h limit: 9% left · resets at 7:37 PM · /status", right-aligned on the row right above
// its box, chatwidget/usage_notice.rs) and its turn tips ("└ Tip: …", app/turn_tips.rs): rows over the box, no
// conversation. Real captures of codex 0.177.4 (tests/fixtures/codex/screens/usage-notice-*, tip-*), and the notice's
// other forms written into the gap row of older captures.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { cells, codexGuardGap, parseCodexScreen, usageNoticeRow } from '../src/codex/screen';
import { codexLastTurn, codexPreview } from '../src/codex/preview';
import { codexSpanGuard } from '../src/codex/backend';
import { parsePsView } from '../src/codex/terminals';
import { quoteShell as q } from '../src/backend/transport';

const capture = (name: string, styled = true) => readFileSync(new URL(`./fixtures/codex/screens/${name}.${styled ? 'ansi' : 'txt'}`, import.meta.url), 'utf8');
const posix = process.platform === 'win32' && 'POSIX sh';
/** A capture with `notice` on the row right above its box, right-aligned one column in from the pane's right edge. */
function withNotice(text: string, notice: string): string {
  const rows = text.split('\n'), top = parseCodexScreen(text).composer!.span.top;
  const width = Math.max(...rows.map(row => cells(row.replace(/\x1b\[[0-9;:]*m/gu, ''))));
  assert.equal(rows[top - 1].replace(/\x1b\[[0-9;:]*m/gu, '').trim(), '', 'the gap row is blank');
  rows[top - 1] = ' '.repeat(width - 1 - cells(notice)) + notice;
  return rows.join('\n');
}
/** Every form Codex writes (labels from limit_label_for_window; reset times in 12- and 24-hour clocks, another day's
 * with its date; " · /status" left out for a provider's own quota; the short form when nothing else fits; "only" from
 * 95% used, "<1%" at 100%), and ends cut off by a pane narrowing under the capture. */
const FORMS = [
  '⚠ 5h limit: 9% left · resets at 7:37 PM · /status', '⚠ 5h limit: 49% left · resets at 19:37 · /status',
  '⚠ weekly limit: only 4% left · resets at 3:20 PM on 17 Dec · /status', '⚠ daily limit: <1% left · resets at 11:05 AM',
  '⚠ monthly limit: only 2% left · /status', '⚠ annual limit: 20% left', '⚠ usage limit: 10% left · /status',
  '⚠ secondary usage limit: only 5% left · resets at 9:00 AM · /status', '⚠ weekly 4% left', '⚠ 5h <1% left', '⚠ usage 25% left',
  '⚠ weekly limit: only 4% left · resets at 3:2', '⚠ secondary usage limit', '⚠ 5h 9%',
];

test('codex usage notice: a real capture, idle and after a reply: no conversation, the hint row\'s warnings beside it', () => {
  for (const styled of [true, false]) {
    for (const name of ['usage-notice-idle', 'usage-notice-after-reply']) {
      const screen = parseCodexScreen(capture(name, styled));
      // The sandbox's C.UTF-8 locale: a 24-hour clock.
      assert.match(screen.usageNotice?.text ?? '', /^⚠ 5h limit: 9% left · resets at \d{2}:\d{2} · \/status$/u, name);
      assert.equal(screen.conversationEnd, screen.usageNotice!.row, name);
      assert.equal(screen.usageNotice!.row, screen.composer!.span.top - 1);
      assert.equal(screen.hints?.warnings, 2, `${name}: "⚠ 2 warnings · f2 to view" on the hint row`);
      assert.equal(screen.busy, undefined);
      assert.equal(screen.composer?.empty, true);
    }
  }
  assert.deepEqual(codexLastTurn(capture('usage-notice-after-reply')), { prompt: 'hello cx:demo', pinned: false, text: 'Hello from the fake model.', afterTool: true });
});

test('codex usage notice: every form, on the row above the box only', () => {
  const base = capture('idle-after-reply', false);
  for (const form of FORMS) {
    assert.ok(usageNoticeRow(`${' '.repeat(30)}${form}`), form);
    const screen = parseCodexScreen(withNotice(base, form));
    assert.equal(screen.usageNotice?.text, form);
    assert.deepEqual(codexLastTurn(withNotice(capture('idle-after-reply'), form))?.text, 'Hello from the fake model.');
  }
  // Not the notice: at the left edge (a reply's own row), Codex's history warning, the hint row's warnings, other words.
  for (const row of ['⚠ 5h limit: 9% left', '  ⚠ Heads up, you have less than 25% of your 5h limit left.', '   ⚠ 1 warning · f2 to view',
    '   ⚠ 5h limitless', '   ⚠ hourly limit: 9% left', '   ⚠ weekly limits: 9% left', '   ↓ Back to bottom · esc'])
    assert.ok(!usageNoticeRow(row), row);
  // The same words in the conversation, a row higher: the reply's.
  const lines = base.split('\n'), top = parseCodexScreen(base).composer!.span.top;
  lines[top - 2] = `${' '.repeat(60)}⚠ 5h limit: 9% left`;
  assert.equal(parseCodexScreen(lines.join('\n')).usageNotice, undefined);
  // The hint row's warnings and the notice together.
  const both = parseCodexScreen(withNotice(capture('warnings', false), '⚠ weekly limit: only 4% left · /status'));
  assert.deepEqual([both.hints?.warnings, both.usageNotice?.text], [1, '⚠ weekly limit: only 4% left · /status']);
});

test('codex usage notice: a streaming reply under it is read without it', () => {
  // The real capture: the reply's two rows, the notice not among them.
  for (const name of ['usage-notice-streaming']) {
    const text = capture(name), screen = parseCodexScreen(text), turn = codexLastTurn(text, screen)!;
    assert.equal(turn.text, 'Streaming the first line of the reply.\nA second line arrives.');
    assert.deepEqual(codexPreview(screen, turn, 'stream please cx:stream'), { text: turn.text, anchored: true, status: 'working', reason: 'prompt-anchor' });
    assert.ok(screen.usageNotice);
  }
  // An older capture with the notice written in: the same text as without.
  const streamed = Array.from({ length: 4 }, (_, i) => `Streamed line ${String(i + 1).padStart(2, '0')} of the reply.`).join('\n');
  for (const form of FORMS) assert.equal(codexLastTurn(withNotice(capture('streaming'), form))?.text, streamed, form);
});

test('codex usage notice: the busy row and the queue over it', () => {
  for (const styled of [true, false]) {
    const busy = parseCodexScreen(capture('usage-notice-busy', styled));
    assert.deepEqual([busy.busy?.source, busy.busy?.title, !!busy.usageNotice], ['status', 'Working', true]);
    // With the box's rules (as Lectern starts Codex) and without (16 colours: blank rows round the box).
    for (const name of ['usage-notice-busy-queued', 'usage-notice-plain16-busy-queued']) {
      const queued = parseCodexScreen(capture(name, styled));
      assert.deepEqual([queued.busy?.source, queued.pending?.queued.map(item => item.text), !!queued.usageNotice], ['status', ['queued while busy'], true], name);
      assert.equal(queued.pending!.span.bottom, queued.usageNotice!.row - 1, `${name}: the queue right above the notice`);
      assert.deepEqual(codexLastTurn(capture(name))?.text, '', name);
    }
  }
  // Written into older captures: the same busy row, background terminals, queue.
  const form = '⚠ weekly limit: only 4% left · resets at 3:20 PM on 17 Dec · /status';
  for (const name of ['busy-working', 'busy-bg-two', 'busy-queued-three', 'steer-and-queue']) {
    const plain = parseCodexScreen(capture(name, false)), noticed = parseCodexScreen(withNotice(capture(name, false), form));
    assert.deepEqual([noticed.busy, noticed.pending, noticed.backgroundTerminals], [plain.busy, plain.pending, plain.backgroundTerminals], name);
    assert.equal(noticed.usageNotice?.text, form);
  }
});

test('codex usage notice: the other forms Codex drew: a weekly window, narrow panes, a provider\'s quota', () => {
  // The weekly window 96% used (its reset days away, "resets at 11:30 on 17 Dec", did not fit half the row); 60 and 36
  // columns; a custom provider's quota (from each answer's headers: no "/status").
  const forms = { 'usage-notice-weekly': '⚠ weekly limit: only 4% left · /status', 'usage-notice-narrow-60': '⚠ weekly limit: only 4% left',
    'usage-notice-narrow-36': '⚠ weekly 4% left', 'usage-notice-provider': '⚠ 5h limit: 9% left · resets at 10:00' };
  for (const [name, form] of Object.entries(forms)) for (const styled of [true, false]) {
    const screen = parseCodexScreen(capture(name, styled));
    assert.equal(screen.usageNotice?.text, form, name);
    assert.equal(screen.conversationEnd, screen.usageNotice!.row, name);
  }
  // Codex's one-time warning in the conversation is no reply text either.
  for (const name of ['usage-notice-weekly', 'usage-notice-narrow-36']) assert.equal(codexLastTurn(capture(name))?.text, 'Weekly reply.', name);
  assert.match(capture('usage-notice-weekly', false), /^⚠ Heads up, you have less than 5% of your weekly limit left\./mu);
  assert.equal(codexLastTurn(capture('usage-notice-provider'))?.text, 'Hello from the fake model.');
});

test('codex turn tips: the one under the busy row is no detail of it', () => {
  for (const styled of [true, false]) {
    const tipped = parseCodexScreen(capture('tip-working', styled));
    assert.deepEqual([tipped.busy?.source, tipped.busy?.title, tipped.busy?.detail], ['status', 'Working', undefined]);
    assert.ok(tipped.conversationEnd <= tipped.busy!.row!);
    const off = parseCodexScreen(capture('tip-off-working', styled));
    assert.deepEqual([off.busy?.source, off.busy?.detail], ['status', undefined]);
  }
  // After 30 s of a turn (app/turn_tips.rs); with tui.show_tooltips=false, as Lectern starts Codex, none.
  assert.match(capture('tip-working', false), /^• Working \(3\ds • esc to interrupt\)\n {2}└ Tip: /mu);
  assert.doesNotMatch(capture('tip-off-working', false), /Tip: /u);
});

test('codex usage notice: /ps reads the conversation only', () => {
  // The listing's last output row right above the notice: the background terminals' row taken out.
  const lines = capture('activity-ps', false).split('\n'), at = lines.findIndex(line => /background terminal running/u.test(line));
  lines.splice(at - 1, 2);
  const noticed = withNotice(lines.join('\n'), '⚠ 5h limit: 9% left · /status'), shown = parseCodexScreen(noticed);
  assert.ok(shown.usageNotice);
  assert.match(parsePsView(noticed)!.at(-1)!.lines.at(-1)!, /⚠ 5h limit/u, 'the whole screen reads the notice as output');
  assert.equal(parsePsView(noticed.split('\n').slice(0, shown.conversationEnd).join('\n'))!.at(-1)!.lines.at(-1), 'tick-5');
});

test('codex usage notice: a key\'s guard over the queue and the box leaves the notice row out, on both ends', { skip: posix }, () => {
  const read = capture('usage-notice-busy-queued', false), screen = parseCodexScreen(read);
  const span = { top: screen.pending!.span.top, footer: screen.composer!.span.bottom };
  assert.equal(codexGuardGap(read, span), screen.usageNotice!.row);
  // Only the box: nothing left out.
  assert.equal(codexGuardGap(read, { top: screen.composer!.span.top, footer: screen.composer!.span.bottom }), undefined);
  // The pane's rows now, as tmux prints them, then the guard on the rows read.
  const guard = (frame: string, now: string) => spawnSync('sh', ['-c', `${codexSpanGuard(`printf '%s' ${q(now)}`, frame, span, '{ printf refused; exit 0; }')}\nprintf sent`], { encoding: 'utf8' }).stdout;
  const lines = read.split('\n');
  const changed = (row: number, text: string) => lines.map((line, index) => index === row ? text : line).join('\n');
  assert.equal(guard(read, read), 'sent');
  // The quota moved on: the notice's text changed, or it went.
  assert.equal(guard(read, changed(screen.usageNotice!.row, lines[screen.usageNotice!.row].replace('9% left', '8% left'))), 'sent');
  assert.equal(guard(read, changed(screen.usageNotice!.row, '')), 'sent');
  // The queue or the box changed: refused.
  assert.equal(guard(read, changed(screen.pending!.span.bottom, '  ↳ something else')), 'refused');
  assert.equal(guard(read, changed(screen.composer!.span.top + 1, '› a draft')), 'refused');
});
