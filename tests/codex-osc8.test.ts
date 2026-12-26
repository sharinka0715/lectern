// Regression tests for OSC 8 terminal hyperlinks emitted by Codex CLI 0.180+ inside tmux 3.4+:
// `tmux capture-pane -p -e` includes `\x1b]8;;<url>\x1b\\...`, while `capture-pane -p` does not.
// Both codexSpanGuard (digest before pressing Enter) and read-only terminal display must strip
// OSC sequences completely so pasting URLs neither triggers `codex.notSent` nor leaks `]8;;...`.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { quoteShell as q } from '../src/backend/transport';
import { codexSpanGuard } from '../src/codex/backend';
import { slashPopupFocus } from '../src/codex/commands';
import { parseCodexScreen } from '../src/codex/screen';
import { codexPasteLanded } from '../src/codex/send';
import { codexSideView } from '../src/codex/side';
import { stripTerminalEscapes } from '../src/core/screen';
import { paintFrame } from '../src/renderer/terminal-input';
import { agyLastTurn } from '../src/agy/screen';

const RULE = '─'.repeat(80);
const URL_A = 'https://example.com/app/app_17mpt86gavc#mvp/T0192';

function codexScreenWithComposer(composerLines: string[]): string {
  return [
    '• Please paste the full URL below.',
    '',
    RULE,
    ...composerLines,
    RULE,
    '  gpt-6.3-astra xhigh · Ready · 01a2b2ae-24b9-7c00-8505-dee93fec0e1e · 5% left',
    '  ? for shortcuts',
    '',
  ].join('\n');
}

function runGuard(styledFrame: string, plainNow: string, span: { top: number; footer: number }): string {
  const script = `${codexSpanGuard(`printf '%s' ${q(plainNow)}`, styledFrame, span, '{ printf refused; exit 0; }')}\nprintf sent`;
  return spawnSync('/bin/sh', ['-c', script], { encoding: 'utf8' }).stdout;
}

test('codexSpanGuard matches plain tmux capture when Codex composer wraps a pasted URL in OSC 8 (ST / BEL / id)', { skip: process.platform === 'win32' }, () => {
  const osc8St = `\x1b[1m›\x1b[0m \x1b]8;;${URL_A}\x1b\\${URL_A}\x1b]8;;\x1b\\`;
  const osc8Bel = `\x1b[1m›\x1b[0m \x1b]8;;${URL_A}\x07${URL_A}\x1b]8;;\x07`;
  const osc8Id = `\x1b[1m›\x1b[0m \x1b]8;id=42;${URL_A}\x1b\\${URL_A}\x1b]8;;\x1b\\`;
  const osc8C1 = `\x1b[1m›\x1b[0m \x1b]8;;${URL_A}\x9c${URL_A}\x1b]8;;\x9c`;

  const plainScreen = codexScreenWithComposer([`› ${URL_A}`]);
  for (const row of [osc8St, osc8Bel, osc8Id, osc8C1]) {
    const styledScreen = codexScreenWithComposer([row]);
    const parsed = parseCodexScreen(styledScreen);
    assert.ok(parsed.composer, 'composer detected');
    assert.equal(parsed.composer.text, URL_A);
    assert.equal(codexPasteLanded(parsed.composer, URL_A), true);
    const span = { top: parsed.composer.span.top, footer: parsed.composer.span.bottom };
    assert.equal(runGuard(styledScreen, plainScreen, span), 'sent', 'guard digest matches plain capture');
    // Genuine edit in the composer still refuses the key.
    const editedPlain = codexScreenWithComposer([`› ${URL_A}/extra`]);
    assert.equal(runGuard(styledScreen, editedPlain, span), 'refused', 'real change still refused');
  }
});

test('wrapped multi-line OSC 8 URL in Codex composer lands cleanly and passes codexSpanGuard', { skip: process.platform === 'win32' }, () => {
  const part1 = 'https://example.com/app/app_17mpt86gavc#mvp/';
  const part2 = 'T0192?tab=overview&mode=detail';
  const full = part1 + part2;
  const styledScreen = codexScreenWithComposer([
    `\x1b[1m›\x1b[0m \x1b]8;id=9;${full}\x1b\\${part1}\x1b]8;;\x1b\\`,
    `  \x1b]8;id=9;${full}\x1b\\${part2}\x1b]8;;\x1b\\`,
  ]);
  const plainScreen = codexScreenWithComposer([`› ${part1}`, `  ${part2}`]);
  const parsed = parseCodexScreen(styledScreen);
  assert.ok(parsed.composer);
  assert.equal(codexPasteLanded(parsed.composer, full), true);
  assert.equal(runGuard(styledScreen, plainScreen, { top: parsed.composer.span.top, footer: parsed.composer.span.bottom }), 'sent');
  const display = stripTerminalEscapes(styledScreen);
  assert.equal(display.includes(']8;'), false, 'read-only display has no leaked OSC 8 prefix');
  assert.equal(display.includes('\x1b'), false, 'read-only display has no raw ESC bytes');
  assert.ok(display.includes(part1) && display.includes(part2));
});

test('OSC 8 hyperlinks do not break slashPopupFocus, codexSideView, paintFrame, or agyLastTurn', () => {
  const oscUrl = `\x1b]8;;${URL_A}\x1b\\${URL_A}\x1b]8;;\x1b\\`;
  const capture = [
    `• See ${oscUrl}`,
    '› /compact  summarize conversation',
    RULE,
    '› /compact',
    RULE,
    '  gpt-6.3-astra xhigh · Ready · 01a2b2ae-24b9-7c00-8505-dee93fec0e1e',
    '  ? for shortcuts',
  ].join('\n');
  const screen = parseCodexScreen(capture);
  assert.equal(slashPopupFocus(capture, screen), 'compact');

  const sideCapture = [
    `• ${oscUrl} │ Side from main`,
    '  content │› Ask a follow-up question',
  ].join('\n');
  assert.equal(codexSideView(sideCapture).open, true);

  const painted = paintFrame({ paneId: '%1', ansi: `\x1b[32m${oscUrl}\x1b[0m`, cols: 80, rows: 5, cursorX: 0, cursorY: 0, cursorVisible: true });
  assert.equal(painted.includes(']8;'), false);
  assert.ok(painted.includes(URL_A));

  const agyCapture = [
    '────────────────────────────────────────',
    `\x1b[1;34m> Check ${oscUrl}\x1b[0m`,
    `  Done checking ${oscUrl}`,
    '────────────────────────────────────────',
    '> ',
    '────────────────────────────────────────',
  ].join('\n');
  const turn = agyLastTurn(agyCapture);
  assert.equal(turn?.prompt, `Check ${URL_A}`);
  assert.equal(turn?.text, `Done checking ${URL_A}`);
});
