import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { codexBoxHolds, codexComposerSpan, codexScreenStatus, parseCodexScreen, parseCodexTitle, readExit, readHintRow } from '../src/codex/screen';

// Captures of codex-cli 0.177.3 (tests/fixtures/codex/screens/): `.ansi` with styles (capture-pane -e), `.txt` plain.
const capture = (name: string, styled = true) => readFileSync(new URL(`./fixtures/codex/screens/${name}.${styled ? 'ansi' : 'txt'}`, import.meta.url), 'utf8');
const screen = (name: string, styled = true) => parseCodexScreen(capture(name, styled));

test('codex screen: an empty box is told by its grey placeholder (styles), or by the known texts (plain)', () => {
  for (const styled of [true, false]) {
    const box = screen('idle-empty', styled).composer!;
    assert.equal(box.empty, true);
    assert.equal(box.text, '');
    assert.equal(box.placeholder, 'Ask Codex to do anything');
    assert.equal(box.ruled, true);
  }
  // A draft that reads like a placeholder is a draft: the styles say it is not grey.
  const lines = capture('draft').split('\n');
  const row = lines.findIndex(line => line.includes('a short draft'));
  lines[row] = lines[row].replace('a short draft', 'Ask Codex to do anything');
  assert.equal(parseCodexScreen(lines.join('\n')).composer?.empty, false);
  // The real account's first screen (truecolor, rules drawn).
  assert.equal(screen('real-start').composer?.placeholder, 'Ask Codex to do anything');
});

test('codex screen: drafts as shown, multiline, wrapped, folded paste, tall, image', () => {
  assert.deepEqual(pick(screen('draft').composer!), { text: 'a short draft', empty: false, folded: false, prompt: '›', shell: false });
  assert.equal(screen('draft-multiline').composer?.text, 'a short draft\nsecond line\n\nfourth line after a blank');
  // Codex wraps a long line onto further rows: compared without whitespace.
  const long = screen('draft-long-line').composer!;
  assert.equal(long.text.split('\n').length, 4);
  assert.ok(codexBoxHolds(long, Array.from({ length: 60 }, (_, i) => `word${String(i).padStart(2, '0')}`).join(' ')));
  assert.ok(!codexBoxHolds(long, 'word00 word01'));
  // Over 1000 characters fold into a placeholder; a tall draft scrolls (↑ at the right, no status line under it).
  const pasted = screen('draft-pasted').composer!;
  assert.deepEqual([pasted.text, pasted.folded], ['before [Pasted Content 1500 chars]', true]);
  assert.ok(!codexBoxHolds(pasted, 'before ' + 'x'.repeat(1500)));
  const tall = screen('draft-tall');
  assert.equal(tall.composer?.folded, true);
  assert.match(tall.composer!.text, /^tall line 07\n.*\ntall line 30$/su);
  assert.equal(tall.statusLine, undefined);
  assert.equal(screen('draft-image').composer?.images, 1);
});
const pick = ({ text, empty, folded, prompt, shell }: { text: string; empty: boolean; folded: boolean; prompt: string; shell: boolean }) => ({ text, empty, folded, prompt, shell });

test('codex screen: shell mode, completion lists and the shortcut overlay', () => {
  const empty = screen('shell-empty');
  assert.deepEqual([empty.composer?.prompt, empty.composer?.shell, empty.composer?.empty, empty.hints?.shellMode], ['!', true, true, true]);
  const typed = screen('shell-typed').composer!;
  assert.deepEqual([typed.text, typed.shell], ['echo shell-ok', true]);
  assert.equal(screen('slash-popup').composer?.popup, 'slash');
  assert.deepEqual([screen('slash-popup-filtered').composer?.popup, screen('slash-popup-filtered').composer?.text], ['slash', '/mo']);
  assert.equal(screen('mention-popup').composer?.popup, 'mention');
  assert.equal(screen('skill-popup').composer?.popup, 'skill');
  assert.equal(screen('draft').composer?.popup, undefined);
  assert.equal(screen('shortcuts-overlay').hints?.shortcuts, true);
  assert.equal(screen('history-search').hints?.historySearch, true);
});

test('codex screen: busy by the busy row (title, timer, detail), or by the hint row while text streams', () => {
  const busy = screen('busy-working');
  assert.deepEqual([busy.busy?.title, busy.busy?.elapsed, busy.busy?.source], ['Working', 1, 'status']);
  assert.equal(codexScreenStatus(busy), 'working');
  const reconnecting = screen('reconnecting').busy!;
  assert.deepEqual([reconnecting.title, reconnecting.elapsed, reconnecting.detail], ['Reconnecting... waiting for network', 4, 'Connection failed: error sending request']);
  // Streaming text hides the busy row: "esc to interrupt" (and "tab to queue message" with a draft) tell.
  for (const name of ['streaming', 'streaming-tall', 'streaming-draft', 'goal-running']) {
    assert.equal(screen(name).busy?.source, 'hint', name);
    assert.equal(codexScreenStatus(screen(name)), 'working', name);
  }
  assert.equal(screen('streaming-draft').hints?.queueHint, true);
  // Below true colour the bullet blinks ◦ (plain16-busy-80 caught it so).
  for (const name of ['plain16-busy-80', 'plain16-busy-60', 'plain16-busy-40']) assert.equal(screen(name).busy?.title, 'Working', name);
  for (const name of ['idle-empty', 'idle-after-reply', 'draft', 'esc-primed', 'interrupted-with-draft']) {
    assert.equal(screen(name).busy, undefined, name);
    assert.equal(codexScreenStatus(screen(name)), 'idle', name);
  }
});

test('codex screen: background terminals, on their own row or in the busy row', () => {
  assert.equal(screen('idle-bg-two').backgroundTerminals, 2);
  assert.equal(screen('idle-bg-tip').backgroundTerminals, 1);
  assert.equal(screen('busy-bg-two').backgroundTerminals, 2);
  assert.equal(screen('streaming').backgroundTerminals, 1);
  assert.equal(screen('research-steer-pending').backgroundTerminals, 1);
  assert.equal(screen('idle-after-reply').backgroundTerminals, undefined);
});

test('codex screen: pending inputs, several and long ones cut to three rows; steers and queue together', () => {
  const four = screen('busy-queued-four').pending!;
  assert.deepEqual(four.queued.map(item => item.truncated), [false, true, false, true]);
  assert.deepEqual(four.queued.slice(0, 2).map(item => item.text), ['queued one', 'queued two first line\nsecond line\nthird line']);
  assert.match(four.queued[2].text, /^queued three is long .*\nthree is long .*\nlong queued three is long$/su);
  assert.equal(four.queued[3].text.split('\n').length, 3);
  assert.deepEqual([four.steer, four.endOfTurn], [[], []]);
  const lines = capture('busy-queued-four', false).split('\n');
  assert.match(lines[four.span.top], /^• Queued follow-up inputs$/u);
  assert.match(lines[four.span.bottom], /edit last queued message$/u);
  const both = screen('steer-and-queue').pending!;
  assert.deepEqual(both.steer, [{ text: 'steer while the tool runs', truncated: false }]);
  assert.deepEqual(both.queued, [{ text: 'and one queued', truncated: false }]);
  // With a draft in the box, and in a 60-column pane.
  assert.equal(screen('busy-draft-with-queue').pending?.queued.length, 3);
  assert.deepEqual(screen('narrow-60-busy').pending?.queued.map(item => item.text), ['narrow queued one with some words', 'narrow queued two']);
  assert.deepEqual(screen('research-queue-multiline').pending?.queued, [{ text: 'queued A', truncated: false }, { text: 'queued B line1\nline2\nline3', truncated: true }]);
  assert.equal(screen('busy-working').pending, undefined);
});

test('codex screen: the hint row: backtrack, scrolling, plan and shell mode, goal, warnings', () => {
  assert.equal(screen('esc-primed').hints?.backtrack, 'primed');
  assert.equal(screen('backtrack-browse').hints?.backtrack, 'browsing');
  assert.equal(screen('scrolled-up').scrolledUp, true);
  assert.equal(screen('scrolled-up').hints?.scrolled, true);
  assert.equal(screen('plan-mode').hints?.planMode, true);
  assert.equal(screen('goal-running').hints?.goal, 'Pursuing goal (7s)');
  assert.equal(screen('goal-paused').hints?.goal, 'Goal paused (/goal resume)');
  assert.equal(screen('warnings').hints?.warnings, 1);
  assert.equal(readHintRow('  ← for agents · ? for shortcuts').interrupt, false);
  assert.equal(readHintRow('  ← for agents · esc twice to interrupt').interrupt, true);
  // Codex leaves the hint row out for a moment after a panel closes: the last row is the status line's.
  const torn = screen('full-access');
  assert.equal(torn.hints, undefined);
  assert.equal(torn.statusLine?.approval, 'Approve for me');
});

test('codex screen: interrupted turns, the exit summary and full-screen views', () => {
  assert.equal(screen('interrupted-ctrl-c').interrupted, true);
  assert.equal(screen('interrupted-with-draft').interrupted, true);
  assert.equal(screen('interrupted-with-draft').composer?.text, 'draft during stream');
  assert.equal(screen('idle-after-reply').interrupted, false);
  // A finished turn shows "Worked for …" after its prompt (folded steps: above the answer); a running one does not.
  for (const name of ['idle-after-reply', 'plan-implement', 'ask2-answered', 'interrupted-ctrl-c']) assert.equal(screen(name).turnEnded, true, name);
  for (const name of ['busy-working', 'streaming', 'approval-exec', 'ask2-q1']) assert.equal(screen(name).turnEnded, false, name);
  assert.equal(screen('idle-after-reply', false).turnEnded, true);
  // --no-daemon: "To continue this session, run:"; the shared server's "To reconnect, run:"; a session with no message.
  assert.deepEqual(screen('exit').exited, { sessionId: '01a2694b-383d-7830-a734-e773c0905a83', daemon: false });
  assert.deepEqual(screen('daemon-exit').exited, { sessionId: '01a2692c-4d6d-7851-95d1-4a26793c83ee', daemon: true });
  assert.deepEqual(screen('real-quit').exited, { sessionId: '019b0000-0000-7000-8000-000000000000', daemon: false });
  assert.equal(readExit(['  To continue this session, run:']), undefined);
  for (const name of ['exit', 'daemon-exit', 'real-quit']) assert.equal(codexScreenStatus(screen(name)), 'unknown', name);
  assert.equal(screen('resume-picker').view, 'resume-picker');
  assert.equal(screen('agents-center').view, 'agents-center');
  assert.equal(screen('agents-center').composer, undefined);
});

test('codex screen: 16 colours draw no rules: the box is read between blank rows, a dialog by its key hints', () => {
  for (const styled of [true, false]) {
    const idle = screen('plain16-idle', styled);
    assert.deepEqual([idle.composer?.ruled, idle.composer?.empty, idle.statusLine?.model], [false, true, 'Fake Model'], String(styled));
    assert.equal(idle.hints?.text, '← for agents · ? for shortcuts');
  }
  // Plain dialogs (no styles, no rules: "› 1. Yes, just this once (y)" is no box).
  for (const name of ['network-approval', 'permissions-request', 'approval-exec']) {
    const parsed = screen(name, false);
    assert.equal(parsed.composer, undefined, name);
    assert.equal(parsed.dialog?.asks, true, name);
  }
});

test('codex screen: status from screen and pane title', () => {
  assert.deepEqual(parseCodexTitle('⠋ Fake title | work'), { spinner: true, actionRequired: false, text: 'Fake title | work' });
  assert.deepEqual(parseCodexTitle('[ ! ] Action Required | Fake title | work'), { spinner: false, actionRequired: true, text: 'Fake title | work' });
  assert.deepEqual(parseCodexTitle('[ . ] Action Required'), { spinner: false, actionRequired: true, text: '' });
  assert.deepEqual(parseCodexTitle('Fake title | work'), { spinner: false, actionRequired: false, text: 'Fake title | work' });
  // The spinner shows a turn the screen does not (streamed text hides the busy row; a panel hides the box), where the
  // status line says nothing of it; Lectern's says "Ready" when no task runs, which a spinner left up does not undo.
  assert.equal(codexScreenStatus(screen('dlg-async-question'), '⠴ Fake title | work'), 'working');
  assert.equal(codexScreenStatus(screen('idle-after-reply'), '⠴ Fake title | work'), 'idle');
  assert.equal(codexScreenStatus(screen('approval-exec')), 'waiting');
  assert.equal(codexScreenStatus(screen('permissions-panel')), 'unknown');
  assert.equal(codexScreenStatus(screen('real-status'), '[ ! ] Action Required | x'), 'waiting');
});

test('codex screen: the box\'s rows for key guards', () => {
  const lines = capture('draft', false).split('\n');
  const span = codexComposerSpan(capture('draft'))!;
  assert.match(lines[span.top], /^─{120}$/u);
  assert.match(lines[span.top + 1], /^› a short draft$/u);
  assert.match(lines[span.footer], /^─{120}$/u);
  assert.equal(codexComposerSpan(capture('approval-exec')), undefined);
});

test('codex screen: rows from the source the sandbox did not show (subagent approvals, end-of-turn steers)', () => {
  // busy-working with rows set above the box as bottom_pane/mod.rs stacks them (pending_thread_approvals.rs, pending_input_preview.rs).
  const lines = capture('busy-working', false).split('\n');
  const box = lines.findIndex(line => /^─{100,}$/u.test(line));
  lines.splice(box - 1, 1, '', '  ! Approval needed in Robie [explorer]', '  ! Approval needed in Meitner', '    /subagents to review requests', '',
    '• Messages to be submitted at end of turn', '  ↳ review this later', '',
    '• Queued follow-up inputs', '  ↳ then this', '    shift+← edit last queued message', '');
  const parsed = parseCodexScreen(lines.slice(lines.length - 40).join('\n'));
  assert.deepEqual(parsed.approvalsElsewhere, ['Robie [explorer]', 'Meitner']);
  assert.deepEqual(parsed.pending?.endOfTurn, [{ text: 'review this later', truncated: false }]);
  assert.deepEqual(parsed.pending?.queued, [{ text: 'then this', truncated: false }]);
  assert.equal(parsed.busy?.title, 'Working');
});

test("codex status: a title's spinner over an idle box works, unless the status line says Ready (a spinner not taken down yet)", () => {
  const ready = parseCodexScreen(readFileSync(new URL('./fixtures/codex/async/turn-ended.ansi', import.meta.url), 'utf8'));
  assert.equal(ready.statusLine?.runState, 'Ready');
  // 0.177.4 leaves "⠸ work" up some 250 ms after a start has loaded, the box idle and Ready (scratch/codex/impl/050-probe).
  assert.deepEqual([codexScreenStatus(ready, '⠸ work'), codexScreenStatus(ready, 'work')], ['idle', 'idle']);
  // No run state on the status line (not Lectern's, or none drawn): the spinner says it works.
  const plain = screen('dlg-async-question');
  assert.equal(plain.statusLine?.runState, undefined);
  assert.deepEqual([codexScreenStatus(plain, '⠸ project'), codexScreenStatus(plain, 'project')], ['working', 'idle']);
});

test('codex screen: 0.178+ Persistent hint-row indicators (idle, working, sleeping) and draft without left hints', () => {
  assert.equal(readHintRow('  ← for agents · ? for shortcuts                     ∞ Persistent · ⚠ 1 warning · f2 to view').persistent, 'idle');
  assert.equal(readHintRow('  esc to interrupt                                                    ∞ Persistent (2s)').persistent, 'working');
  assert.equal(readHintRow('  ← for agents · ? for shortcuts                       ∞ Sleeping · ⚠ 1 warning · f2 to view').persistent, 'sleeping');
  assert.equal(readHintRow('                                                                           ∞ Sleeping').persistent, 'sleeping');
  // Sleeping with a draft in the box: the hint row holds only "∞ Sleeping" at the right, not leaked into statusLine.unknown.
  const rule = '─'.repeat(100);
  const sleepingDraft = parseCodexScreen([
    '• Heads up: still watching.',
    rule,
    '› draft while sleep',
    rule,
    '  Fake Astra · persistent · Working · Context 0% used · Ask for approval · Workspace · Standard',
    '                                                                                      ∞ Sleeping',
  ].join('\n'));
  assert.equal(sleepingDraft.hints?.persistent, 'sleeping');
  assert.deepEqual(sleepingDraft.statusLine?.unknown, []);
  assert.equal(sleepingDraft.busy?.source, 'run-state');
  // Without Lectern's status line run-state, ∞ Sleeping / ∞ Persistent (2s) still reports busy.
  const noRunState = parseCodexScreen([
    '• Heads up: still watching.',
    rule,
    '› Ask Codex to do anything',
    rule,
    '  Fake Astra · persistent',
    '  ← for agents · ? for shortcuts                                                      ∞ Sleeping',
  ].join('\n'));
  assert.equal(noRunState.busy?.source, 'hint');
  assert.equal(codexScreenStatus(noRunState), 'working');
  // Compact 0.180+ hint row drops the "∞" glyph and separates right-hand indicators with "|".
  const compactWorking = readHintRow('  ← for agents | ? for shortcuts                                             Persistent (1s) | ⚠ 1 warning · f2 to view');
  assert.equal(compactWorking.persistent, 'working');
  assert.equal(compactWorking.warnings, 1);
  const compactSleeping = readHintRow('  ← for agents | ? for shortcuts                                             Sleeping | ⚠ 1 warning · f2 to view');
  assert.equal(compactSleeping.persistent, 'sleeping');
  assert.equal(compactSleeping.warnings, 1);
  const compactIdle = readHintRow('  ← for agents | ? for shortcuts                                             Plan mode (shift+tab to cycle) | Persistent | ⚠ 2 warnings · f2 to view');
  assert.equal(compactIdle.persistent, 'idle');
  assert.equal(compactIdle.planMode, true);
  assert.equal(compactIdle.warnings, 2);
  const compactDraft = parseCodexScreen([
    '• Working (1s • esc to interrupt)',
    rule,
    '› steer draft',
    rule,
    '  Fake Astra · persistent · Working · Context 0% used · Ask for approval · Workspace · Standard',
    '                                                                                   Persistent (1s)',
  ].join('\n'));
  assert.equal(compactDraft.hints?.persistent, 'working');
  assert.deepEqual(compactDraft.statusLine?.unknown, []);
});
