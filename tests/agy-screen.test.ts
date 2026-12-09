import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { agyLastTurn, agyScreenStatus, parseAgyScreen } from '../src/agy/screen';

const screen = (name: string, styled = false) => readFileSync(new URL(`./fixtures/agy/screens/${name}.${styled ? 'ansi' : 'txt'}`, import.meta.url), 'utf8');

test('agy screen: the input box, empty or holding a draft', () => {
  assert.deepEqual(parseAgyScreen(screen('idle-empty')).composer, { text: '', empty: true, folded: false });
  assert.deepEqual(parseAgyScreen(screen('idle-draft')).composer, { text: 'a draft message', empty: false, folded: false });
  assert.equal(parseAgyScreen(screen('idle-draft-multiline')).composer?.text, 'line one\nline two\n\nline four');
  // A signed-in account's empty box shows the permission mode in grey: still empty.
  const rule = '─'.repeat(120);
  for (const hint of ['Auto mode: edits & safe commands auto-approved (shift+tab to cycle)', 'Plan mode: research & plan only (shift+tab to cycle)'])
    assert.deepEqual(parseAgyScreen(`${rule}\n> ${hint}\n${rule}\n`).composer, { text: '', empty: true, folded: false });
  const idle = parseAgyScreen(screen('after-echo'));
  assert.equal(idle.busy, undefined);
  assert.equal(idle.dialog, undefined);
});

test('agy screen: the busy row, queued messages and an interrupted turn', () => {
  assert.deepEqual(parseAgyScreen(screen('streaming')).busy, { label: 'Generating...' });
  const queued = parseAgyScreen(screen('queued'));
  assert.deepEqual(queued.queued, ['queued while busy']);
  assert.equal(queued.busy?.label, 'Generating...');
  assert.match(parseAgyScreen(screen('tool-running')).busy?.label ?? '', /^Running command/);
  const stopped = parseAgyScreen(screen('interrupted'));
  assert.equal(stopped.interrupted, true);
  assert.equal(stopped.busy, undefined);
  assert.equal(parseAgyScreen(screen('after-tool')).interrupted, false);
});

test('agy screen: permission, question and trust dialogs', () => {
  const command = parseAgyScreen(screen('permission-command')).dialog!;
  assert.equal(command.kind, 'command');
  assert.equal(command.title, 'Command');
  assert.deepEqual(command.content, ['Requesting permission for:', '   echo hi-from-tool; sleep 4; touch made-by-tool.txt; echo bye']);
  assert.deepEqual(command.options.map(option => [option.number, option.focused]), [[1, true], [2, false], [3, false], [4, false]]);
  assert.equal(command.options[3].label, 'No, cancel');
  const create = parseAgyScreen(screen('permission-create')).dialog!;
  assert.equal(create.kind, 'create');
  assert.equal(create.title, 'Create file');
  assert.deepEqual(create.options.map(option => option.label), ['Yes, allow creation', 'No, deny creation']);
  const edit = parseAgyScreen(screen('permission-edit')).dialog!;
  assert.equal(edit.kind, 'edit');
  assert.ok(edit.content.some(line => /-\s+hello/u.test(line)));
  const question = parseAgyScreen(screen('question')).dialog!;
  assert.equal(question.kind, 'question');
  assert.equal(question.question, 'Question 1/1: Which color do you prefer?');
  assert.deepEqual(question.options.map(option => option.label), ['(Recommended) Blue', 'Green', 'Red', 'Write-in...']);
  const trust = parseAgyScreen(screen('trust-dialog')).dialog!;
  assert.equal(trust.kind, 'trust');
  assert.deepEqual(trust.options.map(option => [option.label, option.focused]), [['Yes, I trust this folder', true], ['No, exit', false]]);
  assert.equal(parseAgyScreen(screen('permission-command')).composer, undefined);
});

test('agy screen: the last turn and its streaming text, read with styles', () => {
  const streaming = agyLastTurn(screen('streaming', true))!;
  assert.equal(streaming.prompt, 'SLOW stream');
  assert.equal(streaming.text, '第一行流式输出');
  const chain = agyLastTurn(screen('after-chain', true))!;
  assert.equal(chain.prompt, 'CHAIN reads');
  assert.equal(chain.text, '第一步读完，再读一次。\n\n链式调用结束。');
  assert.equal(agyLastTurn(screen('after-think', true))!.text, '思考后的回答。');
  assert.equal(agyLastTurn(screen('interrupted', true))!.text, '开始一个很慢的回复……');
});

test('agy screen: the preview is the reply below the turn it was sent with, and dialogs become cards', async () => {
  const { agyPreview, agyPermissionScreen } = await import('../src/agy/screen');
  const streaming = parseAgyScreen(screen('streaming'));
  const turn = agyLastTurn(screen('streaming', true));
  assert.deepEqual(agyPreview(streaming, turn, 'SLOW stream'), { text: '第一行流式输出', anchored: true, status: 'working', reason: 'prompt-anchor' });
  assert.equal(agyPreview(streaming, turn, 'another prompt').text, '');
  const card = agyPermissionScreen(parseAgyScreen(screen('permission-command')).dialog!);
  assert.equal(card.kind, undefined);
  assert.equal(card.question, 'Run this command?');
  assert.deepEqual(card.options.map(option => option.number), [1, 2, 3, 4]);
  const question = agyPermissionScreen(parseAgyScreen(screen('question')).dialog!);
  assert.equal(question.kind, 'native-dialog');
  assert.equal(question.options[3].writeIn, true);
  assert.equal(question.escape, 'cancel');
  const trust = agyPermissionScreen(parseAgyScreen(screen('trust-dialog')).dialog!);
  assert.deepEqual(trust.options.map(option => [option.number, option.label]), [[1, 'Yes, I trust this folder'], [2, 'No, exit']]);
});

test('agy commands: messages and /compact, /clear go through; panel commands stay in the terminal', async () => {
  const { assertAgySendable } = await import('../src/agy/commands');
  const { agyCommandPolicy } = await import('../src/shared/agy-commands');
  for (const text of ['hello', '  /compact', '/clear', '/new', '/rename Better title', '/goal ship it', '/plan a refactor', '/antigravity-guide',
    'path /model in the middle']) assert.doesNotThrow(() => assertAgySendable(text), text);
  for (const text of ['/model', '/statusline x', '/rewind', '/undo', '/resume', '/fork', '/btw why', '/goal', '/goal clear', '/logout', '/exit'])
    assert.throws(() => assertAgySendable(text), text);
  assert.deepEqual(['/fork', '/branch', '/undo', '/goal', '/btw q', '/effort'].map(text => agyCommandPolicy(text)),
    [{ kind: 'route', name: 'fork', target: 'fork' }, { kind: 'route', name: 'branch', target: 'fork' }, { kind: 'route', name: 'undo', target: 'rewind' },
      { kind: 'route', name: 'goal', target: 'goal' }, { kind: 'route', name: 'btw', target: 'btw' }, { kind: 'route', name: 'effort', target: 'effort' }]);
  assert.equal(agyCommandPolicy('/goal stop').kind, 'block');
});

test('agy screen: the rewind list, its window line and matching a row to a prompt', async () => {
  const { parseAgyRewindMenu, rewindRowIs, rewindCommandRow } = await import('../src/agy/screen');
  const rule = '─'.repeat(120);
  const screen = [rule, '>', rule, 'Rewind Conversation', '  message one', '    (9m ago)', '  same words', '    (9m ago)',
    '  /compact', '    (9m ago)', '  last one', '    (1m ago)', '> (current)', '  [3-6 of 6 items]', 'Keyboard: ↑/↓ Navigate  enter Select  esc Cancel', 'SL'].join('\n');
  const menu = parseAgyRewindMenu(screen)!;
  assert.deepEqual(menu.rows.map(row => row.label), ['message one', 'same words', '/compact', 'last one', '(current)']);
  assert.equal(menu.rows.at(-1)!.focused, true);
  assert.equal(rewindRowIs('last one', 'last one\nsecond line'), true);
  assert.equal(rewindRowIs('a long prompt that agy cut…', 'a long prompt that agy cut short here'), true);
  assert.equal(rewindRowIs('same words', 'other words'), false);
  assert.equal(rewindCommandRow('/compact'), true);
  assert.equal(rewindCommandRow('/compact keep the tests'), true);
  // A typed /goal is a prompt in Lectern's list too (transcript.ts translates it as one).
  assert.equal(rewindCommandRow('/goal GOALX finish'), false);
  assert.equal(rewindCommandRow('/compactness check'), false);
  assert.equal(parseAgyRewindMenu(screen.replace('> (current)', '  (current)')), undefined);
});

test('agy screen: the completion list under a typed "/fork" is not a dialog; the box still reads', () => {
  const parsed = parseAgyScreen(screen('completion'));
  assert.equal(parsed.dialog, undefined);
  assert.equal(parsed.composer?.text, '/fork');
  assert.equal(parsed.completion, true);
  assert.equal(parseAgyScreen(screen('idle-empty')).completion, undefined);
});

test('agy screen: the write-in answer field', async () => {
  const { writeInField } = await import('../src/agy/screen');
  const field = (typed: string) => ['Question 1/1: Which color?', '  1. Blue', '> 2. Write-in...', '  Your answer:', ...(typed ? [`  ${typed}`] : []), '  enter Submit · esc Back'].join('\n');
  assert.equal(writeInField(field('')), '');
  assert.equal(writeInField(field('Purple with dots')), 'Purple with dots');
  assert.equal(writeInField(screen('question')), undefined);
});

test('agy screen: background tasks listed under the box, and a tip under the busy row', () => {
  // Idle, with a running task: its row and a rule of its own sit between the box and the hint row.
  const idle = parseAgyScreen(screen('background-idle'));
  assert.deepEqual(idle.composer, { text: '', empty: true, folded: false });
  assert.equal(idle.busy, undefined);
  assert.equal(idle.dialog, undefined);
  const busy = parseAgyScreen(screen('background-busy'));
  assert.deepEqual(busy.composer, { text: '', empty: true, folded: false });
  assert.match(busy.busy?.label ?? '', /^Running command\.\.\. 2s$/);
  assert.equal(idle.tasks, 1);
  assert.equal(parseAgyScreen(screen('idle-empty')).tasks, undefined);
  // Past four tasks: "↓ 1 more".
  assert.deepEqual(parseAgyScreen(screen('background-more')).composer, { text: '', empty: true, folded: false });
  assert.equal(parseAgyScreen(screen('background-more')).tasks, 5);
  // The last turn ends above the box, not above the task list.
  assert.equal(agyLastTurn(screen('background-busy', true))?.prompt, 'fgtest please');
  const tip = parseAgyScreen(screen('busy-tip'));
  assert.match(tip.busy?.label ?? '', /^Running command\.\.\. 2s$/);
  assert.deepEqual(tip.composer, { text: '', empty: true, folded: false });
  // agy's /tasks panel in place of the hint row is neither the box nor a dialog.
  const panel = parseAgyScreen(screen('tasks-panel'));
  assert.equal(panel.composer, undefined);
  assert.equal(panel.dialog, undefined);
});

test('agy screen: where a dialog is on the screen, from its title to its key hints', () => {
  for (const name of ['permission-command', 'question', 'trust-dialog']) {
    const dialog = parseAgyScreen(screen(name)).dialog!;
    const lines = screen(name).split('\n');
    assert.equal(lines[dialog.span.top].trim(), dialog.title || lines[dialog.span.top].trim(), name);
    assert.match(lines[dialog.span.footer], /↑\/↓ Navigate/u, name);
  }
  const command = parseAgyScreen(screen('permission-command')).dialog!;
  assert.equal(screen('permission-command').split('\n')[command.span.top], 'Command');
  assert.equal(command.span.footer - command.span.top, 12);
});

test('agy screen: a long command\'s options wrap onto rows of their own and still read as a dialog', () => {
  // agy 1.5.27, a 120-column pane: options 2 and 3 name the command and wrap at the left edge.
  const rows = ['> FGRUN now', '  Counting rows.', '● Ran (for i in $(seq 1 7); do echo row $i; sleep 1; done) (ctrl+o to expand)', 'Command', '─'.repeat(120),
    'Requesting permission for:', '   for i in $(seq 1 7); do echo row $i; sleep 1; done', 'Run this command?', '> 1. Yes, run command',
    "  2. Yes, and always allow in this conversation for commands that start with 'for i in $(seq 1 7); do echo row $i; sleep", "1; done'",
    "  3. Yes, and always allow for commands that start with 'for i in $(seq 1 7); do echo row $i; sleep 1; done' (Persist to", 'settings.json)',
    '  4. No, cancel', '  ↑/↓ Navigate · tab Amend · ctrl+g edit/expand command', ''];
  const dialog = parseAgyScreen(rows.join('\n')).dialog!;
  assert.equal(dialog.kind, 'command');
  assert.equal(dialog.question, 'Run this command?');
  assert.deepEqual(dialog.content, ['Requesting permission for:', '   for i in $(seq 1 7); do echo row $i; sleep 1; done']);
  assert.deepEqual(dialog.options.map(option => [option.number, option.focused]), [[1, true], [2, false], [3, false], [4, false]]);
  assert.equal(dialog.options[1].label, "Yes, and always allow in this conversation for commands that start with 'for i in $(seq 1 7); do echo row $i; sleep 1; done'");
  assert.match(dialog.options[2].label, /\(Persist to settings\.json\)$/u);
  assert.deepEqual(dialog.span, { top: 3, footer: 14 });
});

test('agy screen: what the screen says agy is doing (the status after a terminal takeover)', () => {
  assert.deepEqual(['idle-empty', 'streaming', 'permission-command', 'background-idle', 'busy-tip', 'tasks-panel'].map(name => agyScreenStatus(parseAgyScreen(screen(name)))),
    ['idle', 'working', 'waiting', 'idle', 'working', 'unknown']);
});
