import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { JsonRecord } from '../src/core/jsonl';
import { MessageDisplay } from '../src/core/message-display';
import { recordRow } from '../src/core/transcript-store';
import { boxHolds, canInterruptTurn, turnComposer } from '../src/core/turn-controls';
import { classifySessionScreen } from '../src/core/screen';
import { paneNavigationStatus } from '../src/backend/session-status';
import { performTurnAction, type TurnDriver } from '../src/backend/native-turn-controls';
import { planStop } from '../src/renderer/stop-intent';
import { TranscriptPages } from '../src/backend/transcript-pages';
import { turnOpening } from '../src/shared/turn-opening';
import { Transport } from '../src/backend/transport';
import { ansiPlain, ansiRuns } from '../src/shared/ansi-runs';
import { bashInputCommand, bashOutputText, sameShellCommand } from '../src/shared/shell-command';
import type { ChatMessage, Workspace } from '../src/shared/types';

// Claude Code's bash mode (`!cmd`), sampled with scripts/cc-matrix/probe-bang.mjs on 2.1.300 and 2.1.340 (the same
// records): a command that runs 3 s; colours, stderr and exit 3; no output; 3000 lines; one typed while a reply ran
// (queued, run after it); three in a row; one followed by a prompt; a two-line one; one pasted whole; one with
// spaces after the `!`; `cd`. In the sandbox Claude Code then asks the model about every one, whose answer follows.
// One stopped while it ran (Esc) left only a caveat record and its command back in the box.
const VERSIONS = ['2.1.300', '2.1.340'];
const fixture = (version: string) => readFileSync(path.join(import.meta.dirname, 'fixtures', `bang-${version}`, 'session.jsonl'), 'utf8')
  .split('\n').filter(Boolean).map(line => JSON.parse(line) as JsonRecord);
const sessionOf = (rows: JsonRecord[]) => rows.find(row => typeof row.sessionId === 'string')!.sessionId as string;
const encode = (rows: JsonRecord[]) => rows.map(row => JSON.stringify(row)).join('\n') + '\n';
const read = (rows: JsonRecord[], sessionId = sessionOf(rows)) => { const display = new MessageDisplay(sessionId); display.ingestJsonl(encode(rows), true, false); return display; };
/** What the chat shows of each message (ids aside: they depend on the order the turns were made in). */
const shown = (messages: ChatMessage[]) => messages.map(m => ({ role: m.role, text: m.text, source: m.source, status: m.status,
  ...(m.shell && { shell: m.shell }), ...(m.interrupted && { interrupted: true }), ...(m.timing && { timing: m.timing }), ...(m.recordUuid && { record: m.recordUuid }) }));
const contentOf = (row: JsonRecord) => (row.message as { content?: unknown } | undefined)?.content;
const isBash = (row: JsonRecord, tag: string) => row.type === 'user' && typeof contentOf(row) === 'string' && (contentOf(row) as string).startsWith(`<bash-${tag}>`);

/** Claude Code's input box, idle. */
const rule = '─'.repeat(40);
const IDLE_SCREEN = [rule, '❯ ', rule, '  ⏵⏵ auto mode on (shift+tab to cycle)'].join('\n');

const COMMANDS = ['sleep 3; echo slow-done', "printf '\\033[31mred\\033[0m plain\\n'; echo to-stderr >&2; exit 3", 'true', 'seq 1 3000',
  '!sleep 30; echo never2', 'echo during-reply', 'echo one', 'echo two', 'echo three', 'echo context-line', 'echo a1', 'echo a2',
  'echo line1\necho line2', 'echo pasted-whole', '  echo spaced', 'cd /tmp && pwd'];

test('the records of a `!` command: its command, then what it printed; a typed look-alike stays a prompt', () => {
  assert.equal(bashInputCommand('<bash-input>ls -la</bash-input>'), 'ls -la');
  assert.equal(bashInputCommand('<bash-input>a</bash-input><bash-input>b</bash-input>'), undefined);
  assert.deepEqual(bashOutputText('<bash-stdout>a\nb</bash-stdout><bash-stderr>oops</bash-stderr>'), { stdout: 'a\nb', stderr: 'oops' });
  assert.deepEqual(bashOutputText('<bash-stdout></bash-stdout><bash-stderr></bash-stderr>'), { stdout: '', stderr: '' });
  assert.equal(bashOutputText('<bash-stdout>x</bash-stdout> and more'), undefined);
  assert.equal(bashOutputText(''), undefined);
  const row = (content: string, extra: object = {}) => recordRow({ type: 'user', uuid: 'u', parentUuid: null, message: { role: 'user', content }, ...extra });
  assert.deepEqual([row('<bash-input>ls</bash-input>').kind, row('<bash-input>ls</bash-input>').shell, row('<bash-input>ls</bash-input>').text], ['command', 'ls', '! ls']);
  assert.deepEqual(row('<bash-stdout>a</bash-stdout><bash-stderr></bash-stderr>').shellOutput, { stdout: 'a', stderr: '' });
  const typed = row('<bash-input>ls</bash-input>', { origin: { kind: 'human' }, promptSource: 'typed' });
  assert.deepEqual([typed.kind, typed.shell], ['user', undefined]);
  assert.equal(row('<bash-stdout>a</bash-stdout><bash-stderr></bash-stderr>', { origin: { kind: 'human' } }).kind, 'user');
  // A `!` message sent from the chat ("!ls") is the command Claude Code recorded ("ls"); outer spaces do not count.
  assert.ok(sameShellCommand('!ls -la', 'ls -la'));
  assert.ok(sameShellCommand('!  echo spaced', '  echo spaced'));
  assert.ok(sameShellCommand('!echo a\r\necho b', 'echo a\necho b'));
  assert.ok(!sameShellCommand('ls -la', 'ls -la'), 'not without its `!`');
  assert.ok(!sameShellCommand('!ls', 'ls -la'));
});

for (const version of VERSIONS) test(`each \`!\` command is a turn on ${version}: the command as its prompt, what it printed as its result, the model's answer after it`, () => {
  const rows = fixture(version), display = read(rows), messages = display.getMessages();
  const prompts = messages.filter(m => m.role === 'user');
  assert.deepEqual(prompts.filter(m => m.shell).map(m => m.shell!.command), COMMANDS);
  for (const [i, m] of messages.entries()) if (m.role === 'user' && m.shell) {
    assert.equal(m.text, `! ${m.shell.command}`, 'its text as the rewind list and the terminal show it');
    assert.equal(m.rewindUuid, undefined, 'no prompt to rewind to from the chat');
    const reply = messages[i + 1];
    assert.equal(reply.role, 'assistant');
    assert.equal(reply.shell?.command, m.shell.command);
    assert.equal(typeof reply.shell?.stdout, 'string', `${m.shell.command}: its output`);
    assert.ok(reply.timing?.at, 'ended');
  }
  const reply = (command: string) => messages[messages.findIndex(m => m.role === 'user' && m.shell?.command === command) + 1];
  assert.deepEqual([reply(COMMANDS[0]).shell?.stdout, reply(COMMANDS[0]).shell?.stderr, reply(COMMANDS[0]).text], ['slow-done', '', 'OK.']);
  // A failing command: Claude Code put all it printed under stderr, colour codes kept.
  const failed = reply(COMMANDS[1]).shell!;
  assert.equal(failed.stdout, '');
  assert.match(failed.stderr!, /\u001b\[31mred\u001b\[0m plain\nto-stderr/u);
  assert.equal(ansiPlain(failed.stderr!), 'red plain\nto-stderr\n');
  assert.equal(reply('true').shell?.stdout, '(Bash completed with no output)');
  assert.equal(reply('seq 1 3000').shell?.stdout?.split('\n').length, 3000, 'all of a long output');
  assert.equal(reply('echo line1\necho line2').shell?.stdout, 'line1\nline2');
  assert.match(reply('cd /tmp && pwd').shell!.stderr!, /Shell cwd was reset to /u);
  // Queued behind a reply, it ran (and shows) after that reply.
  const order = prompts.map(m => m.text);
  assert.equal(order.indexOf('! echo during-reply'), order.indexOf('Gated prompt ccm:bg1') + 1);
  // A prompt after `!` commands pairs with its own answer.
  for (const [prompt, answer] of [['Prompt after bang ccm:af1', 'Reply after bang.'], ['Prompt after two bangs ccm:af2', 'Reply after two.']]) {
    const at = messages.findIndex(m => m.role === 'user' && m.text === prompt);
    assert.deepEqual([messages[at + 1].role, messages[at + 1].text, messages[at + 1].shell, !!messages[at].rewindUuid], ['assistant', answer, undefined, true]);
  }
  assert.equal(display.status, 'idle');
  assert.ok(messages.every(m => m.status === 'complete' && m.source === 'jsonl' && !m.interrupted));
  assert.ok(messages.every(m => !/<bash-(?:input|stdout|stderr)>/u.test(m.text)));
  // The rewind list as before: the prompts, and each `!` command as "! command" in its place (19 rows, as Claude Code lists).
  const points = display.rewindPoints()!.map(point => point.text);
  assert.equal(points.length, 19);
  assert.deepEqual(points.filter(text => text.startsWith('! ')), COMMANDS.map(command => `! ${command}`));
  assert.equal(points.at(-1), '! cd /tmp && pwd');
});

/** Opens at record `cut` and loads older pages of `size` records, as Controller does; `check` after each. */
function paged(rows: JsonRecord[], cut: number, size: number, check?: (display: MessageDisplay, start: number) => void) {
  const display = new MessageDisplay(sessionOf(rows));
  display.ingestJsonl(encode(rows.slice(cut)), true, cut > 0);
  check?.(display, cut);
  for (let end = cut; end > 0;) {
    const start = Math.max(0, end - size);
    display.prependJsonl(Buffer.from(encode(rows.slice(start, end))), start > 0, true, true);
    check?.(display, start);
    end = start;
  }
  return display;
}

for (const version of VERSIONS) test(`on ${version} the chat is the same read at once, record by record as it is written, or from the end paging back`, () => {
  const rows = fixture(version), whole = shown(read(rows).getMessages());
  const live = new MessageDisplay(sessionOf(rows));
  live.ingestJsonl('', true, false);
  for (const row of rows) live.ingestJsonl(JSON.stringify(row) + '\n');
  assert.deepEqual(shown(live.getMessages()), whole, 'record by record');
  // Paging back from cuts that fall between a command and its output, and between the output and the model's answer.
  const output = rows.findIndex(row => isBash(row, 'stdout')), input = output - 1;
  for (const cut of [input, output, output + 1, rows.length - 20]) for (const size of [3, 7, 40]) {
    const display = paged(rows, cut, size, (display, start) => {
      // A loaded `!` turn shows its command and output whatever has been read before it: never a waiting reply.
      const messages = display.getMessages();
      for (const [i, m] of messages.entries()) if (m.role === 'assistant' && m.shell) {
        assert.equal(m.status, 'complete', `cut ${cut}, page from ${start}`);
        if (messages[i - 1]?.role === 'user') assert.equal(messages[i - 1].shell?.command, m.shell.command);
      }
    });
    assert.deepEqual(shown(display.getMessages()), whole, `cut ${cut}, pages of ${size}`);
  }
});

for (const version of VERSIONS) test(`on ${version} a \`!\` command no model answer follows (yet) is finished once its output is read`, () => {
  const rows = fixture(version), output = rows.findIndex(row => isBash(row, 'stdout'));
  // Read up to its output: the moment before Claude Code asks the model, or a Claude Code that does not.
  const display = read(rows.slice(0, output + 1));
  const [prompt, reply] = display.getMessages().slice(-2);
  assert.deepEqual([prompt.role, prompt.shell?.command, prompt.source], ['user', COMMANDS[0], 'jsonl']);
  assert.deepEqual([reply.role, reply.text, reply.shell?.stdout, reply.status, reply.interrupted], ['assistant', '', 'slow-done', 'complete', undefined]);
  assert.equal(display.status, 'idle');
  // Ended with its output, after the time it ran (only a wall-clock time: no turn_duration).
  const started = Date.parse(rows[output - 1].timestamp as string), ended = Date.parse(rows[output].timestamp as string);
  assert.deepEqual(reply.timing, { at: rows[output].timestamp, wallMs: ended - started });
  assert.ok(ended - started >= 3000);
  // The screen says Claude Code is working (asking the model): the reply is under way, and its answer joins it.
  display.ingestScreen(['✻ Beaming… (esc to interrupt)', '', rule, '❯ ', rule, '  ⏵⏵ auto mode on · esc to interrupt'].join('\n'));
  assert.deepEqual([display.status, display.getMessages().at(-1)?.status], ['working', 'streaming']);
  const answer = rows.findIndex((row, i) => i > output && row.type === 'assistant');
  display.ingestJsonl(encode(rows.slice(output + 1, answer + 3)));
  assert.deepEqual(display.getMessages().slice(-2).map(m => [m.role, m.text, m.shell?.stdout]), [['user', `! ${COMMANDS[0]}`, undefined], ['assistant', 'OK.', 'slow-done']]);
});

for (const version of VERSIONS) test(`on ${version} a \`!\` command sent from the chat runs in its bubble until its record claims it`, () => {
  const rows = fixture(version);
  for (const [sent, command] of [['!sleep 3; echo slow-done', COMMANDS[0]], ['!  echo spaced', '  echo spaced']]) {
    const input = rows.findIndex(row => isBash(row, 'input') && bashInputCommand(contentOf(row) as string) === command);
    const display = read(rows.slice(0, input));
    const before = display.getMessages().length;
    display.optimisticUser(sent);
    // Nothing is written while it runs: the bubble, and a reply that says it runs (no "waiting for Claude").
    let [prompt, reply] = display.getMessages().slice(-2);
    assert.deepEqual([prompt.source, prompt.text, prompt.shell], ['pending', sent, { command: sent.slice(1) }]);
    assert.deepEqual([reply.role, reply.text, reply.shell, reply.status], ['assistant', '', { command: sent.slice(1) }, 'streaming']);
    assert.equal(display.status, 'working');
    // Its records come once it ended: the same bubble, now its record's, with what it printed.
    display.ingestJsonl(encode(rows.slice(input, input + 2)));
    display.ingestScreen(IDLE_SCREEN);
    const messages = display.getMessages();
    assert.equal(messages.length, before + 2, 'one bubble, not a second one for the record');
    [prompt, reply] = messages.slice(-2);
    assert.deepEqual([prompt.source, prompt.text, prompt.shell?.command, prompt.recordUuid], ['jsonl', `! ${command}`, command, rows[input].uuid]);
    assert.deepEqual([reply.status, typeof reply.shell?.stdout], ['complete', 'string']);
    assert.equal(display.status, 'idle');
  }
});

test('a running `!` command stopped from the chat: Claude Code puts it back, so its bubble goes; else it shows interrupted', () => {
  const rows = fixture('2.1.340'), caveat = rows.findIndex(row => row.isMeta === true && /local-command-caveat/u.test(JSON.stringify(contentOf(row))));
  const display = read(rows.slice(0, caveat));
  const before = shown(display.getMessages());
  display.optimisticUser('!sleep 30; echo never');
  const stop = display.stoppedPrompt()!;
  assert.deepEqual([stop.text, stop.uuid], ['!sleep 30; echo never', undefined]);
  display.takeBack(stop);
  // All Claude Code writes of it is a caveat record (meta): nothing of the command in the chat.
  display.ingestJsonl(encode([rows[caveat]]));
  assert.deepEqual(shown(display.getMessages()), before);
  assert.equal(display.status, 'idle');
  // Not put back (a Claude Code that keeps it): the reply says interrupted, no longer running.
  const kept = read(rows.slice(0, caveat));
  kept.optimisticUser('!sleep 30; echo never');
  kept.markStopped();
  const reply = kept.getMessages().at(-1)!;
  assert.deepEqual([reply.interrupted, reply.status, reply.shell], [true, 'complete', { command: 'sleep 30; echo never' }]);
  assert.equal(kept.status, 'idle');
});

// Claude Code's box in bash mode (probe-bang.mjs, 2.1.300 and 2.1.340 alike): `!` in place of ❯, "! for shell mode" below.
const shellBox = (rows: string[], footer = '  ! for shell mode') => [rule, ...rows, rule, footer].join('\n');
const runningBox = ['! sleep 30; echo never', '  ⎿  Running… (1s)', '', rule, '❯ ', rule, '  ⏵⏵ auto mode on (shift+tab to cycle) · esc to interrupt'].join('\n');

test('a `!` command running is a turn running, with no spinner nor "esc to interrupt" (2.1.300 in Lectern\'s pane)', () => {
  // 2.1.300 as the matrix captured it in Lectern's pane: the command, "⎿ Running…", an idle-looking footer.
  const quiet = ['✻ Churned for 0s · done 2:52 PM', '', '! sleep 20; echo ccm:bang5', '  ⎿  Running…', '                    ◐ medium · /effort',
    rule, '❯ ', rule, '', '  ⏵⏵ auto mode on (shift+tab to cycle) · ← for agents'].join('\n');
  // 2.1.340, a command of two lines: "(1s)" after it, and the hint.
  const timed = ['! sleep 30', '  echo two', '  ⎿  Running… (1s)', rule, '❯ ', rule, '  ⏵⏵ auto mode on (shift+tab to cycle) · esc to interrupt'].join('\n');
  for (const view of [quiet, timed, runningBox]) {
    assert.equal(classifySessionScreen(view).status, 'working');
    assert.ok(canInterruptTurn(view, 'busy'), 'the stop button works');
    const pane = { id: '%1', active: true, dead: false, native: { sessionId: 's', procStart: '1', status: 'busy' as const } };
    assert.equal(paneNavigationStatus(pane, { screen: view }).status, 'working', 'not "replied, background work running"');
  }
  // Ended: its output in place of "Running…", the box idle.
  const ended = ['! sleep 20; echo ccm:bang5', '  ⎿  ccm:bang5', '', rule, '❯ ', rule, '  ⏵⏵ auto mode on (shift+tab to cycle)'].join('\n');
  assert.equal(classifySessionScreen(ended).status, 'idle');
  // A reply quoting such rows is no command running.
  assert.equal(classifySessionScreen(['● Run it like this:', '  ! sleep 20', '  ⎿  Running…', '', rule, '❯ ', rule, '  ⏵⏵ auto mode on'].join('\n')).status, 'idle');
});

test('the box in bash mode is read as such: its draft with the `!`, never empty', () => {
  const back = turnComposer(shellBox(['! sleep 30; echo never']));
  assert.deepEqual([back?.shell, back?.text, back?.empty, back?.running], [true, '!sleep 30; echo never', false, false]);
  assert.ok(boxHolds(back, '!sleep 30; echo never'), 'the command a stop put back');
  assert.ok(!boxHolds(back, 'sleep 30; echo never'));
  const two = turnComposer(shellBox(['! echo line1', '  echo line2']));
  assert.deepEqual([two?.shell, two?.text], [true, '!echo line1\necho line2']);
  // Cleared with Ctrl+C or Ctrl+U it stays in bash mode: a message typed there would run as a command.
  const cleared = turnComposer(shellBox(['! '], '  ctrl+c again to exit'));
  assert.deepEqual([cleared?.shell, cleared?.text, cleared?.empty], [true, '!', false]);
  // While the command runs the box is the usual empty one, and the turn can be stopped.
  const running = turnComposer(runningBox);
  assert.deepEqual([running?.shell, running?.empty, running?.running], [undefined, true, true]);
  assert.ok(canInterruptTurn(runningBox, 'busy', running));
});

/** A pane where a `!` command runs; a stop puts it back into the box in bash mode, Ctrl+C empties that box, Esc leaves bash mode. */
function shellPane() {
  let view = runningBox;
  const keys: string[] = [], pasted: string[] = [];
  const frame = () => ({ paneId: '%3', panePid: 7, viewport: view, nativeStatus: view === runningBox ? 'busy' : 'idle' });
  const driver: TurnDriver = {
    frame: async () => frame(),
    pasteForTurn: async text => { pasted.push(text); view = text.startsWith('!') ? shellBox([`! ${text.slice(1)}`]) : [rule, `❯ ${text}`, rule, '  ⏵⏵ auto mode on'].join('\n'); },
    keyForTurn: async (key, _footer, observe) => {
      keys.push(key);
      if (key === 'stop') view = shellBox(['! sleep 30; echo never']);
      else if (key === 'clear') view = shellBox(['! '], '  ctrl+c again to exit');
      else if (key === 'cancel' && turnComposer(view)?.text === '!') view = IDLE_SCREEN;
      return observe ? frame() : undefined;
    },
  };
  return { driver, keys, pasted };
}

test('stopping a running `!` command reads it back from the box; sent again changed, bash mode is left first', async () => {
  const { driver, keys, pasted } = shellPane();
  assert.deepEqual(await performTurnAction(driver, '%3', 7, { kind: 'stop' }), { restoredDraft: '!sleep 30; echo never' });
  // Sent unchanged: Enter in the box as it is.
  const again = shellPane();
  await performTurnAction(again.driver, '%3', 7, { kind: 'stop' });
  await performTurnAction(again.driver, '%3', 7, { kind: 'sendRestored', text: '!sleep 30; echo never', original: '!sleep 30; echo never' });
  assert.deepEqual([again.keys, again.pasted], [['stop', 'submit'], []]);
  // Changed (another command, or a prompt): cleared, Esc out of bash mode, then the new text.
  for (const text of ['!echo other', 'a prompt instead']) {
    const pane = shellPane();
    await performTurnAction(pane.driver, '%3', 7, { kind: 'stop' });
    await performTurnAction(pane.driver, '%3', 7, { kind: 'sendRestored', text, original: '!sleep 30; echo never' });
    assert.deepEqual([pane.keys, pane.pasted], [['stop', 'clear', 'cancel', 'submit'], [text]]);
  }
  assert.deepEqual(keys, ['stop']);
  assert.deepEqual(pasted, []);
});

test('the stop button shows at once that a running `!` command goes back to the box, not one that printed', () => {
  const message = (id: string, role: 'user' | 'assistant', text: string, shell?: ChatMessage['shell']) =>
    ({ id, role, text, tools: [], source: 'jsonl', status: 'streaming', ...(shell && { shell }) }) as ChatMessage;
  const running = [message('u1', 'user', '!sleep 30', { command: 'sleep 30' }), message('r1', 'assistant', '', { command: 'sleep 30' })];
  assert.equal(planStop(running, 's', { draft: '', queued: 0, sending: false }).takeBack, true);
  const printed = [running[0], message('r1', 'assistant', '', { command: 'sleep 30', stdout: 'done', stderr: '' })];
  assert.equal(planStop(printed, 's', { draft: '', queued: 0, sending: false }).takeBack, false);
});

test('what a command printed: colours as the theme\'s colour families, a progress bar as it ends, control codes dropped', () => {
  assert.deepEqual(ansiRuns('\u001b[31mred\u001b[0m plain\n'), [{ text: 'red', tone: 'red' }, { text: ' plain\n' }]);
  assert.deepEqual(ansiRuns('\u001b[1;32mok\nstill\u001b[39m done'), [{ text: 'ok\nstill', bold: true, tone: 'green' }, { text: ' done', bold: true }]);
  assert.equal(ansiPlain('10%\r50%\r100%\r\nab\bc'), '100%\nac');
  assert.equal(ansiPlain('\u001b[32m 10%\u001b[0m\r\u001b[32m100%\u001b[0m'), '100%');
  assert.equal(ansiPlain('\u001b]8;;https://example.com\u0007link\u001b]8;;\u0007 \u001b[38;5;208morange\u001b[0m\u0007'), 'link orange');
  assert.deepEqual(ansiRuns('\u001b[38;2;40;200;60mrgb\u001b[90m grey'), [{ text: 'rgb', tone: 'green' }, { text: ' grey' }]);
});

/** The turn rail's scan of the turns before the loaded ones (backend/turn-index.ts), back from `tip`. */
async function scanned(rows: JsonRecord[], tip: string) {
  const sessionId = sessionOf(rows), dir = await mkdtemp(path.join(tmpdir(), 'lectern-bang-index-'));
  const file = path.join(dir, sessionId + '.jsonl');
  await writeFile(file, encode(rows));
  const { ino, size } = await stat(file);
  const transport = new Transport();
  try {
    const workspace: Workspace = { id: 'w', name: 'w', kind: 'local', cwd: dir };
    return await new TranscriptPages(transport, workspace, sessionId, [file]).turnIndex({ before: size, size, inode: String(ino) }, tip);
  } finally {
    await transport.dispose();
    await rm(dir, { recursive: true, force: true });
  }
}

for (const version of VERSIONS) test(`on ${version} the turn rail's scan lists the \`!\` commands as the chat does, answered by the model or not`, { skip: process.platform === 'win32' }, async () => {
  const rows = fixture(version);
  const tipOf = (rows: JsonRecord[]) => [...rows].reverse().find(row => typeof row.uuid === 'string' && !row.isSidechain)!.uuid as string;
  // Whole, cut right after the last command's output (no answer after it yet), and with a command longer than
  // the head of a record the scan reads, and its output, after it.
  const last = rows.length - 1 - [...rows].reverse().findIndex(row => isBash(row, 'stdout'));
  const long = { ...rows[last - 1], uuid: '00000000-0000-4000-8000-00000000b001', parentUuid: tipOf(rows), message: { role: 'user', content: `<bash-input>echo ${'x'.repeat(6000)}</bash-input>` } };
  const output = { ...rows[last], uuid: '00000000-0000-4000-8000-00000000b002', parentUuid: long.uuid, message: { role: 'user', content: '<bash-stdout>xx</bash-stdout><bash-stderr></bash-stderr>' } };
  for (const part of [rows, rows.slice(0, last + 1), [...rows, long, output]]) {
    const messages = read(part).getMessages().filter(m => m.role === 'user');
    const { entries } = await scanned(part, tipOf(part));
    assert.deepEqual(entries.map(entry => entry.uuid), messages.map(m => m.recordUuid));
    assert.deepEqual(entries.map(entry => entry.prompt), messages.map(m => turnOpening(m.text)));
  }
});
