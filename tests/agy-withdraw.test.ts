// "Back to the box" in an Antigravity CLI conversation (AgyBackend.withdrawQueue), from agy 1.5.29 screens captured
// live (scratch probes with the loopback gateway): the queue rows, agy's box after Up took them back, a box that
// scrolls or wraps, and the race where the turn ended (agy sent the queue) as the keys came. A scripted transport
// stands for the target in the backend's part.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { composerSpan, composerWhole, parseAgyScreen, queueSpan } from '../src/agy/screen';
import { matchQueued, queueRowShows, withdrawnInBox } from '../src/agy/withdraw';
import { AgyBackend, spanDigest } from '../src/agy/backend';
import { quoteShell as q, type Transport } from '../src/backend/transport';
import type { Workspace } from '../src/shared/types';

const screen = (name: string) => readFileSync(new URL(`./fixtures/agy/screens/${name}.txt`, import.meta.url), 'utf8');
const rows = (name: string) => screen(name).replace(/\n$/u, '').split('\n');

test('agy withdraw: a tall draft scrolled either way is folded, the scroll rows are no text', () => {
  const end = parseAgyScreen(screen('withdraw-paste-after-up')).composer!;
  assert.equal(end.folded, true);
  assert.match(end.text, /^romeo pasted line 21\n[\s\S]*\nromeo pasted line 40$/u);
  // The cursor at the draft's start (agy scrolls the box to its top): "↓ 20 more lines" under it.
  const top = parseAgyScreen(screen('withdraw-scrolled-top')).composer!;
  assert.equal(top.folded, true);
  assert.equal(top.empty, false);
  assert.match(top.text, /^romeo pasted line 1\n[\s\S]*\nromeo pasted line 20$/u);
  assert.doesNotMatch(top.text, /more lines/u);
});

test('agy withdraw: the rows Up acts on, and agy\'s box afterwards', () => {
  // Two queued, the box empty (Lectern's status line command prints nothing under the box).
  const queued = parseAgyScreen(screen('withdraw-two-queued'));
  assert.deepEqual(queued.queued, ['bravo first', 'bravo second']);
  const span = queueSpan(screen('withdraw-two-queued'))!;
  assert.match(rows('withdraw-two-queued')[span.top], /^▸ bravo first$/u);
  // Also once alt+m sent them ("Sending to agent..."): Up still takes them back.
  assert.ok(queueSpan(screen('withdraw-sending')));
  assert.equal(parseAgyScreen(screen('withdraw-sending')).queueSending, true);
  // Up: all of them in the box, one per line, the queue rows gone, the reply going on.
  const after = parseAgyScreen(screen('withdraw-two-after-up'));
  assert.deepEqual(after.queued, []);
  assert.equal(after.busy?.label, 'Generating...');
  assert.equal(after.composer?.text, 'bravo first\nbravo second');
  const box = composerSpan(screen('withdraw-two-after-up'))!;
  assert.deepEqual(rows('withdraw-two-after-up').slice(box.top + 1, box.footer), ['> bravo first', '  bravo second']);
  assert.match(rows('withdraw-two-after-up')[box.footer], /^─{100,}$/u);
  // The letter typed first, then Up: the queue in its place (one message of two lines and one more).
  assert.equal(parseAgyScreen(screen('withdraw-sentinel-pulled')).composer?.text, 'mike one\nmike two\nmike two b');
  // A permission dialog hides the queue (it is kept) and takes Up itself: nothing for "Back to the box".
  const dialog = parseAgyScreen(screen('withdraw-dialog-hides-queue'));
  assert.ok(dialog.dialog);
  assert.equal(queueSpan(screen('withdraw-dialog-hides-queue')), undefined);
});

test('agy withdraw: when the turn ends as Up comes, the letter typed first tells the queue went out', () => {
  // Plain Up after agy sent the queue brings back the message just sent from its history: the same text as a queue
  // taken back (box and the new prompt row alike), and nothing queued any more.
  const recalled = parseAgyScreen(screen('withdraw-race-up-recalled'));
  assert.equal(recalled.composer?.text, 'queued SLOWQ r3');
  assert.deepEqual(recalled.queued, []);
  const history = parseAgyScreen(screen('withdraw-up-empty-queue-history'));
  assert.equal(history.composer?.text, 'HOLD e2', 'Up in an empty box, nothing queued: the running prompt again');
  // With the letter first: Up finds nothing queued and leaves it; the queued message's own turn runs.
  const late = parseAgyScreen(screen('withdraw-already-sent'));
  assert.equal(late.composer?.text, 'x');
  assert.deepEqual(late.queued, []);
  assert.equal(late.busy?.label, 'Generating...');
});

test('agy withdraw: whether the box shows the draft whole and as typed', () => {
  assert.equal(composerWhole(screen('withdraw-two-after-up')), true);
  assert.equal(composerWhole(screen('withdraw-multiline-after-up')), true);
  // A line wider than the box wraps at a space ("…word15" / "word16 …"): the rows are no lines of the draft.
  assert.equal(composerWhole(screen('withdraw-long-after-up')), false);
  // Scrolled: part of it only.
  assert.equal(composerWhole(screen('withdraw-paste-after-up')), false);
  assert.equal(composerWhole(screen('withdraw-scrolled-top')), false);
  // Synthetic: a short row, then a word that would have fitted on it, is a newline; a wide character counts two cells.
  const rule = '─'.repeat(120);
  assert.equal(composerWhole(`${rule}\n> one\n  two\n${rule}\n`), true);
  assert.equal(composerWhole(`${rule}\n> ${'word '.repeat(23).trim()}\n  more\n${rule}\n`), false);
  assert.equal(composerWhole(`${rule}\n> ${'中文'.repeat(28)}\n  下一行\n${rule}\n`), false);
  assert.equal(composerWhole(`${rule}\n> ${'中文'.repeat(14)}\n  下一行\n${rule}\n`), true);
});

test('agy withdraw: queue rows matched to what Lectern queued', () => {
  // agy 1.5.29: the first line, "..." when there is more or it is cut at the pane's width.
  assert.equal(queueRowShows('second queued...', 'second queued\nits second line\nits third line'), true);
  assert.equal(queueRowShows('third queued long words long wor...', `third queued ${'long words '.repeat(16).trim()}`), true);
  assert.equal(queueRowShows('bravo first', 'bravo first'), true);
  assert.equal(queueRowShows('bravo first', 'bravo first\nand more'), false, 'more lines would show "..."');
  assert.equal(queueRowShows('bravo', 'bravo first'), false);
  assert.equal(queueRowShows('quebec pasted xxxxxxxx...', `quebec pasted ${'x'.repeat(2600)} tail`), true, 'a long paste shows expanded');
  // The screen's rows (queued-several) and the texts sent (probe-rows.mjs).
  const several = parseAgyScreen(readFileSync(new URL('./fixtures/agy/screens/queued-several.txt', import.meta.url), 'utf8')).queued;
  const sent = ['first queued', 'second queued\nits second line\nits third line', `third queued ${'long words '.repeat(16).trim()}`];
  assert.deepEqual(matchQueued(several, ['HOLD go', ...sent]), sent);
  // One typed in the terminal between them: no text for that row; the newest of equal texts; order kept.
  assert.deepEqual(matchQueued(['a', 'typed there', 'b'], ['a', 'b']), ['a', undefined, 'b']);
  assert.deepEqual(matchQueued(['same'], ['same', 'other', 'same']), ['same']);
  assert.deepEqual(matchQueued(['b', 'a'], ['a', 'b']), [undefined, 'a'], 'not out of order');
});

test('agy withdraw: the box after Up checked against the text Lectern returns', () => {
  const box = (name: string) => parseAgyScreen(screen(name)).composer;
  assert.equal(withdrawnInBox('bravo first\nbravo second', box('withdraw-two-after-up')), true);
  assert.equal(withdrawnInBox('bravo first\nbravo other', box('withdraw-two-after-up')), false);
  // Soft wraps aside.
  const long = `oscar long ${Array.from({ length: 30 }, (_, i) => `word${i}`).join(' ')} end`;
  assert.equal(withdrawnInBox(`${long}\npapa short`, box('withdraw-long-after-up')), true);
  // Scrolled: the part it shows.
  const pasted = Array.from({ length: 40 }, (_, i) => `romeo pasted line ${i + 1}`).join('\n');
  assert.equal(withdrawnInBox(pasted, box('withdraw-paste-after-up')), true);
  assert.equal(withdrawnInBox(pasted.replace('line 33', 'line 99'), box('withdraw-paste-after-up')), false);
  assert.equal(withdrawnInBox('anything', parseAgyScreen(screen('withdraw-two-queued')).composer), false, 'an empty box holds nothing');
});

const session = '0f3c2a64-5d1e-4c8b-9a7f-2b6e1d0c9a31';
const workspace: Workspace = { id: 'w', name: 'w', kind: 'local', cwd: '/home/user/project', agent: 'agy' };
const paneRow = ['%7', '4242', '/home/user/project', `lectern-agy-${session.slice(0, 8)}`, 'agy', '0', session, '', '/home/user/project',
  '120', '40', '0', '39', '1', '', '', '', ''].join('|~lectern~|');
/** The screen with agy's box emptied (its rows, a scroll row among them, down to the bottom rule). */
const emptyBox = (text: string) => text.replace(/^> .*\n(?:(?: {2}.*| *↑ \d+ more lines?)\n)*(?=─{100,}\n)/mu, '>\n');
/** The target: the pane and its screen; the guarded key commands, what each does to the screen. */
function target(before: string, afterUp: string, { refuse = false, afterRefusal = before } = {}) {
  const state = { screen: before, keyScripts: [] as string[], refused: 0 };
  const run = async (_workspace: Workspace, script: string, options: { tag?: string; input?: string | Buffer } = {}) => {
    let out = '';
    if (options.tag === 'agy.locate') out = '/home/user/project\0/home/user/project\0tmux 3.4\0Linux\0';
    else if (options.tag === 'agy.panes') out = paneRow + '\n';
    else if (options.tag === 'agy.capture') out = state.screen;
    else if (options.tag === 'agy.input_observe') out = `${paneRow}\0%7\0${state.screen}`;
    else if (options.tag === 'agy.paste') {
      const text = String(options.input).replace(/\n/g, '\n  ');
      state.screen = state.screen.replace(/^> *$/mu, () => `> ${text}`);
    } else if (options.tag === 'agy.keys') {
      assert.ok(script.includes(q('Enter')));
      out = /LECTERN_AGY_SENT_[0-9a-f-]+/.exec(script)![0];
      state.screen = before;
    }
    else if (options.tag === 'agy.dialog_key') {
      if (refuse && !state.refused++) { state.screen = afterRefusal; out = /LECTERN_AGY_NOT_SENT_[0-9a-f-]+/.exec(script)![0]; }
      else {
        state.keyScripts.push(script);
        state.screen = script.includes(q('C-End')) ? emptyBox(state.screen) : afterUp;
        out = /LECTERN_AGY_SENT_[0-9a-f-]+/.exec(script)![0] + state.screen;
      }
    } else assert.fail(`no ${options.tag} expected`);
    return { stdout: Buffer.from(out), stderr: Buffer.alloc(0), code: 0 };
  };
  const backend = new AgyBackend({ run } as unknown as Transport, (...args) => ['tmux', ...args].map(q).join(' '));
  return { state, backend };
}
const withdraw = (backend: AgyBackend) => backend.turnAction(workspace, session, '%7', 4242, { kind: 'withdrawQueue' });
const noStop = (scripts: string[]) => assert.ok(scripts.every(script => !script.includes(q('Escape')) && !script.includes(q('C-c'))), 'never Esc or Ctrl+C');

test('agy withdraw: a letter and Up in one guarded command, then the box emptied, no Esc', async () => {
  const before = screen('withdraw-two-queued'), afterUp = screen('withdraw-two-after-up');
  const { state, backend } = target(before, afterUp);
  // Nothing Lectern queued itself: the box shows them whole, its text it is.
  assert.deepEqual(await withdraw(backend), { withdrawn: 'bravo first\nbravo second' });
  const [up, erase] = state.keyScripts;
  assert.equal(state.keyScripts.length, 2);
  assert.ok(up.includes(q(spanDigest(before, queueSpan(before)!))), 'bound to the queue rows through the box');
  if (process.platform !== 'win32') {
    assert.deepEqual(dispatched(up, before, afterUp), ['-l -t %7 x', '-t %7 Up']);
    assert.deepEqual(dispatched(up, before, afterUp, true), ['-l -t %7 x'], 'a failed first key cannot be followed by Up');
  }
  assert.ok(up.includes(`grep -qx ${q('> x')}`), 'waits while the letter alone is in the box');
  assert.ok(erase.includes(q(spanDigest(afterUp, composerSpan(afterUp)!))), 'the erase is bound to the box as read');
  if (process.platform !== 'win32') assert.deepEqual(dispatched(erase, afterUp, state.screen),
    ['-t %7 C-End', '-t %7 C-u BSpace C-u BSpace C-u BSpace', '-t %7 C-u']);
  noStop(state.keyScripts);
  assert.equal(parseAgyScreen(state.screen).composer?.empty, true);
});

test('agy withdraw: the turn ended as the keys came, agy sent the queue: the letter goes again, alreadySent', async () => {
  const { state, backend } = target(screen('withdraw-two-queued'), screen('withdraw-already-sent'));
  assert.deepEqual(await withdraw(backend), { alreadySent: true });
  assert.equal(state.keyScripts.length, 2);
  if (process.platform !== 'win32') assert.deepEqual(dispatched(state.keyScripts[1], screen('withdraw-already-sent'), state.screen),
    ['-t %7 C-End', '-t %7 C-u BSpace', '-t %7 C-u'], 'one line erased');
  noStop(state.keyScripts);
  assert.equal(parseAgyScreen(state.screen).composer?.empty, true);
});

test('agy withdraw: a refused guard reads again; the rows gone with the box empty means sent, nothing typed', async () => {
  const before = screen('withdraw-two-queued'), gone = emptyBox(screen('withdraw-two-after-up'));
  const late = target(before, screen('withdraw-two-after-up'), { refuse: true, afterRefusal: gone });
  assert.deepEqual(await withdraw(late.backend), { alreadySent: true });
  assert.deepEqual(late.state.keyScripts, [], 'no key went');
  // A Tip row came between the read and the key: refused, read again, the keys go with the new rows.
  const tip = before.replace(/^(⣯ {2}Generating\.\.\.)$/mu, '$1\n└ Tip: Use /help to see all commands.').replace(/\n\n$/u, '\n');
  assert.notEqual(tip, before);
  const moved = target(before, screen('withdraw-two-after-up'), { refuse: true, afterRefusal: tip });
  assert.deepEqual(await withdraw(moved.backend), { withdrawn: 'bravo first\nbravo second' });
  assert.ok(moved.state.keyScripts[0].includes(q(spanDigest(tip, queueSpan(tip)!))));
});

test('agy withdraw: nothing queued, a draft or a dialog: refused with no key', async () => {
  for (const shown of [emptyBox(screen('withdraw-two-after-up')), screen('withdraw-two-after-up'), screen('withdraw-dialog-hides-queue')]) {
    const { state, backend } = target(shown, shown);
    await assert.rejects(withdraw(backend));
    assert.deepEqual(state.keyScripts, []);
  }
});

test('agy withdraw: the text as Lectern queued it, where agy\'s box wraps or scrolls it; else left in agy\'s box', async () => {
  const long = `oscar long ${Array.from({ length: 30 }, (_, i) => `word${i}`).join(' ')} end`;
  const recorded = target(screen('withdraw-long-queued'), screen('withdraw-long-after-up'));
  for (const text of ['older message', long, 'papa short']) await recorded.backend.sendMessage(workspace, session, text);
  assert.deepEqual(await withdraw(recorded.backend), { withdrawn: `${long}\npapa short` }, 'not the wrapped rows');
  assert.equal(recorded.state.keyScripts.length, 2);
  // Taken back: the same truncated rows from another producer cannot reuse those records.
  recorded.state.screen = screen('withdraw-long-queued');
  await assert.rejects(withdraw(recorded.backend), /couldn't read them whole|读不全/u);
  assert.equal(recorded.state.keyScripts.length, 3, 'no erase without a current record');
  // Not queued by Lectern, and the box wraps it: left where it is, no erase.
  const unread = target(screen('withdraw-long-queued'), screen('withdraw-long-after-up'));
  // Another workspace can have the same pane id and PID. Its records cannot supply these rows.
  const remote = { ...workspace, id: 'other', kind: 'ssh' as const, host: 'other' };
  for (const text of [long, 'papa short']) await unread.backend.sendMessage(remote, session, text);
  await assert.rejects(withdraw(unread.backend), /couldn't read them whole|读不全/u);
  assert.equal(unread.state.keyScripts.length, 1);
  // Lectern's record that the box contradicts (another text with the same first line): the box, when whole.
  const other = target(screen('withdraw-two-queued').replace('▸ bravo first\n', '▸ bravo first...\n'), screen('withdraw-two-after-up'));
  await other.backend.sendMessage(workspace, session, 'bravo first\nsomething else');
  await other.backend.sendMessage(workspace, session, 'bravo second');
  assert.deepEqual(await withdraw(other.backend), { withdrawn: 'bravo first\nbravo second' });
});

test('agy withdraw: agy\'s own footer, a step checklist, and the Sending rows', () => {
  // Without a status line command agy hints under the box ("Press up to edit queued messages"): the same rows.
  assert.deepEqual(parseAgyScreen(screen('withdraw-native-two-queued')).queued, ['echo one', 'echo two']);
  assert.ok(queueSpan(screen('withdraw-native-two-queued')));
  // Up while a step checklist shows: it stays; the queue is in the box.
  const steps = parseAgyScreen(screen('withdraw-steps-after-up'));
  assert.equal(steps.steps, 3);
  assert.deepEqual(steps.queued, []);
  assert.equal(steps.composer?.text, 'juliet one\njuliet two');
  // Up after alt+m: the "Sending to agent..." row goes with them.
  const sending = parseAgyScreen(screen('withdraw-sending-after-up'));
  assert.equal(sending.queueSending, undefined);
  assert.equal(sending.composer?.text, 'delta first\ndelta second');
  assert.ok(sending.busy);
});

// Run the actual guard and shell control flow, substituting only tmux. No server or real keystrokes.
function dispatched(script: string, before: string, after: string, fail = false) {
  const run = spawnSync('sh', ['-c', `
    tmux() {
      case "$1" in
        display-message) printf '%s' '%7|4242|${session}|0|agy';;
        capture-pane) printf '%s' "$frame";;
        send-keys)
          shift
          echo "$*" >&2
          frame=${q(after)}
          return ${fail ? 1 : 0};;
        *) exit 98;;
      esac
    }
    frame=${q(before)}
    ${script}`], { encoding: 'utf8', timeout: 5000 });
  assert.equal(run.status, fail ? 1 : 0, run.stderr);
  assert.equal(run.stdout.includes('LECTERN_AGY_SENT_'), !fail);
  return run.stderr.trim().split('\n');
}
