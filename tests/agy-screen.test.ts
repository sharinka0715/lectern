import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { agyLastTurn, agyScreenStatus, parseAgyBtw, parseAgyMenu, parseAgyRewindMenu, parseAgyScreen, queueSpan, writeInField } from '../src/agy/screen';
import { writeInSpan } from '../src/agy/dialog-keys';

const screen = (name: string, styled = false) => readFileSync(new URL(`./fixtures/agy/screens/${name}.${styled ? 'ansi' : 'txt'}`, import.meta.url), 'utf8');

test('agy screen: the input box, empty or holding a draft', () => {
  assert.deepEqual(parseAgyScreen(screen('idle-empty')).composer, { text: '', empty: true, folded: false, bare: true });
  assert.deepEqual(parseAgyScreen(screen('idle-draft')).composer, { text: 'a draft message', empty: false, folded: false });
  // A long paste folds: "+N lines" for many lines, and in agy 1.5.29 "N chars" for one long line (seen live; Lectern
  // used to take that for other text in the box and refused to press Enter).
  const line = '─'.repeat(120);
  for (const fold of ['[Pasted text #1 +30 lines]', '[Pasted text #1 2640 chars]'])
    assert.deepEqual(parseAgyScreen(`${line}\n> ${fold}\n${line}\n`).composer, { text: fold, empty: false, folded: true });
  assert.equal(parseAgyScreen(screen('idle-draft-multiline')).composer?.text, 'line one\nline two\n\nline four');
  // A signed-in account's empty box shows the permission mode in grey: still empty.
  const rule = '─'.repeat(120);
  for (const [hint, modeHint] of [['Auto mode: edits & safe commands auto-approved (shift+tab to cycle)', 'auto'], ['Plan mode: research & plan only (shift+tab to cycle)', 'plan']])
    assert.deepEqual(parseAgyScreen(`${rule}\n> ${hint}\n${rule}\n`).composer, { text: '', empty: true, folded: false, modeHint });
  const idle = parseAgyScreen(screen('after-echo'));
  assert.equal(idle.busy, undefined);
  assert.equal(idle.dialog, undefined);
});

test('agy screen: the busy row, queued messages and an interrupted turn', () => {
  assert.deepEqual(parseAgyScreen(screen('streaming')).busy, { label: 'Generating...' });
  // agy 1.6.2+ separates the braille spinner and label with a single space instead of two.
  const rule = '─'.repeat(120);
  assert.deepEqual(parseAgyScreen(['> hi', '', '  replying', '⣾ Generating...', rule, '>', rule, ''].join('\n')).busy, { label: 'Generating...' });
  const queued = parseAgyScreen(screen('queued'));
  assert.deepEqual(queued.queued, ['queued while busy']);
  assert.equal(queued.busy?.label, 'Generating...');
  assert.match(parseAgyScreen(screen('tool-running')).busy?.label ?? '', /^Running command/);
  const stopped = parseAgyScreen(screen('interrupted'));
  assert.equal(stopped.interrupted, true);
  assert.equal(stopped.busy, undefined);
  assert.equal(parseAgyScreen(screen('after-tool')).interrupted, false);
});

test('agy screen: several queued messages, and "send now" (captured: agy 1.5.29, again 1.5.30)', () => {
  // Only the last queued row carries the alt+m hint; the ones above are bare. Read as idle (no busy row) before.
  const several = parseAgyScreen(screen('queued-several'));
  assert.equal(several.busy?.label, 'Generating...');
  assert.deepEqual(several.queued, ['first queued', 'second queued...',
    'third queued long words long words long words long words long words long words long wor...']);
  assert.equal(several.queueSending, undefined);
  assert.equal(several.composer?.empty, true);
  // The rows alt+m acts on: the queue through the box's bottom rule.
  const lines = screen('queued-several').replace(/\n$/, '').split('\n');
  const span = queueSpan(screen('queued-several'))!;
  assert.match(lines[span.top], /^▸ first queued$/u);
  assert.match(lines[span.footer], /^─{100,}$/u);
  assert.match(lines[span.footer - 1], /^>$/u);
  // After alt+m: no hint on any row, "Sending to agent..." under them, the reply still at work.
  const sending = parseAgyScreen(screen('queued-sending'));
  assert.equal(sending.busy?.label, 'Generating...');
  assert.equal(sending.queued.length, 3);
  assert.equal(sending.queueSending, true);
  // Under a step checklist.
  const steps = parseAgyScreen(screen('steps-queued-several'));
  assert.deepEqual(steps.queued, ['one while steps run', 'two while steps run']);
  assert.equal(steps.steps, 2);
  assert.match(steps.busy?.label ?? '', /^0\/2 steps · /u);
  const stepsSending = parseAgyScreen(screen('steps-queued-sending'));
  assert.deepEqual(stepsSending.queued, ['one while steps run', 'two while steps run']);
  assert.equal(stepsSending.queueSending, true);
  assert.equal(stepsSending.steps, 2);
  // The reply on screen ends above them all.
  assert.equal(agyLastTurn(screen('queued-sending', true))?.text, 'Starting a slow reply.');
  // A bare "▸ " row not under a hinted one is no queue: a collapsed thought right above an idle box.
  const rule = '─'.repeat(120);
  const thought = parseAgyScreen(['> hi', '', '  hello', '▸ Thought for 1s', rule, '>', rule, '  ? for shortcuts', ''].join('\n'));
  assert.deepEqual(thought.queued, []);
  assert.equal(queueSpan(['> hi', '▸ Thought for 1s', rule, '>', rule, ''].join('\n')), undefined);
  // Nothing queued, or a draft in the box (alt+m would send the draft): nothing for alt+m.
  assert.equal(queueSpan(screen('streaming')), undefined);
  assert.equal(queueSpan(screen('queued-several').replace(/^>$/mu, '> a draft')), undefined);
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
  // agy 1.5.29 (its own list, seen live): a prompt's lines joined with spaces (a blank line leaves two), a long one cut
  // with "...". Lectern used to miss both and could not rewind to them.
  assert.equal(rewindRowIs('第一行：说明 第二行：再说明一些内容  第四行：结尾', '第一行：说明\n第二行：再说明一些内容\n\n第四行：结尾'), true);
  assert.equal(rewindRowIs('请帮我检查一下这个项目里的测试脚本，请帮...', '请帮我检查一下这个项目里的测试脚本，请帮我检查一下这个项目里的测试脚本，最后告诉我结果。'), true);
  assert.equal(rewindRowIs('请帮我检查...', '请帮你检查一下'), false);
  assert.equal(rewindRowIs('...', 'anything'), false);
  // The window of a long list starts at item 3 here: its first row is not the conversation's first prompt.
  assert.equal(menu.from, 3);
  assert.equal(parseAgyRewindMenu(screen.replace('  [3-6 of 6 items]\n', ''))!.from, 1);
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
  assert.deepEqual(idle.composer, { text: '', empty: true, folded: false, bare: true });
  assert.equal(idle.busy, undefined);
  assert.equal(idle.dialog, undefined);
  const busy = parseAgyScreen(screen('background-busy'));
  assert.deepEqual(busy.composer, { text: '', empty: true, folded: false, bare: true });
  assert.match(busy.busy?.label ?? '', /^Running command\.\.\. 2s$/);
  // agy 1.5.30: both commands of the turn, the second also gone to the background after about 10 s (it asked for 60).
  assert.equal(idle.tasks, 2);
  assert.equal(agyLastTurn(screen('background-idle', true))?.text, 'BG first.\n\nRunning it.\n\nForeground done.');
  assert.equal(parseAgyScreen(screen('idle-empty')).tasks, undefined);
  // Past four tasks: "↓ 1 more".
  assert.deepEqual(parseAgyScreen(screen('background-more')).composer, { text: '', empty: true, folded: false, bare: true });
  assert.equal(parseAgyScreen(screen('background-more')).tasks, 5);
  // The last turn ends above the box, not above the task list.
  assert.equal(agyLastTurn(screen('background-busy', true))?.prompt, 'fgtest please');
  const tip = parseAgyScreen(screen('busy-tip'));
  assert.match(tip.busy?.label ?? '', /^Running command\.\.\. 2s$/);
  assert.deepEqual(tip.composer, { text: '', empty: true, folded: false, bare: true });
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

test('agy screen: wrapped ask_question prompts (Chinese, English, multi-select, no question mark) stay intact in question with no split notes', async () => {
  const { agyPermissionScreen } = await import('../src/agy/screen');
  // 1. Wrapped Chinese question ending with full-width "？": second row must join into question, not leak into notes above it.
  const zh = ['Question', '─'.repeat(80), '',
    'Question 1/3: 5 种 replay (原始 / 1/2 / 1/3 / rule-based keyframe 1/2 &',
    '1/3) 针对哪一层轨迹，以及下采样后如何在仿真器中执行？', '',
    '> 1. (Recommended) 底层控制帧 + 帧间插值', '  2. 高层运动原语层', '',
    '  ↑/↓ Navigate · → Next · enter Select · esc Skip', ''].join('\n');
  const d1 = parseAgyScreen(zh).dialog!;
  assert.equal(d1.kind, 'question');
  assert.equal(d1.question, 'Question 1/3: 5 种 replay (原始 / 1/2 / 1/3 / rule-based keyframe 1/2 & 1/3) 针对哪一层轨迹，以及下采样后如何在仿真器中执行？');
  assert.deepEqual(d1.notes, []);
  assert.deepEqual(d1.content, []);
  assert.equal(agyPermissionScreen(d1).notice, undefined);
  // 2. Wrapped English question ending with "?": first row must NOT spill into content or drop kind="question".
  const en = ['Question', '─'.repeat(80), '',
    'Question 2/3: Which parts of the long wrapped English question text that spans',
    'multiple terminal lines should be selected here?', '',
    '> 1. [ ] Option Alpha', '  2. [ ] Option Beta', '',
    '  ↑/↓ Navigate · ← Back · → Next · space Toggle · enter Submit · esc Skip', ''].join('\n');
  const d2 = parseAgyScreen(en).dialog!;
  assert.equal(d2.kind, 'question');
  assert.equal(d2.question, 'Question 2/3: Which parts of the long wrapped English question text that spans multiple terminal lines should be selected here?');
  assert.deepEqual(d2.notes, []);
  assert.deepEqual(d2.content, []);
  // 3. Multi-line Chinese prompt with no "?"/"？" and "Question 3/3:" alone on row 1 (5 wrapped rows, CJK joins without bogus space).
  const noMark = ['Question', '─'.repeat(80), '', 'Question 3/3:',
    '这是一个没有问号结尾且故意写得非常非常长会折成很多行用来验证边界解析的中文',
    '提示语请直接选择方案', '继续补充一行说明', '再补一行验证超出四行限制', '',
    '> 1. 方案 A', '  2. 方案 B', '',
    '  ↑/↓ Navigate · ← Back · enter Submit All · esc Skip', ''].join('\n');
  const d3 = parseAgyScreen(noMark).dialog!;
  assert.equal(d3.kind, 'question');
  assert.equal(d3.question, 'Question 3/3: 这是一个没有问号结尾且故意写得非常非常长会折成很多行用来验证边界解析的中文提示语请直接选择方案继续补充一行说明再补一行验证超出四行限制');
  assert.deepEqual(d3.notes, []);
  // 4. Non-Question dialog whose preview happens to contain a "Question 1/1:" line stays its own kind.
  const edit = ['Pending edit', '─'.repeat(80), '', 'file.txt +1 -0', 'Question 1/1: literal line in file',
    'Accept this file edit?', '> 1. Yes, accept this change', '  2. No, reject this change',
    '  ↑/↓ Navigate · f full diff', ''].join('\n');
  const d4 = parseAgyScreen(edit).dialog!;
  assert.equal(d4.kind, 'edit');
  assert.equal(d4.question, 'Accept this file edit?');
});

test('agy screen: what the screen says agy is doing (the status after a terminal takeover)', () => {
  assert.deepEqual(['idle-empty', 'streaming', 'permission-command', 'background-idle', 'busy-tip', 'tasks-panel'].map(name => agyScreenStatus(parseAgyScreen(screen(name)))),
    ['idle', 'working', 'waiting', 'idle', 'working', 'unknown']);
});

test('agy screen: the step checklist under the busy row (update_steps) leaves agy busy, and is no reply text', async () => {
  const { agyPreview } = await import('../src/agy/screen');
  // agy 1.5.27: "N/M steps" on the busy row, then up to seven steps ("⋮ 3 more", "⋮ 2 earlier" for the rest) above the box.
  const cases: [string, string, number][] = [['steps-busy', '0/9 steps · Running command... 1s', 7], ['steps-window', '2/8 steps · 1 skipped · 1 failed · Running command...', 7],
    ['steps-streaming', '7/8 steps · 1 skipped · 1 failed · Running command... 4s', 7], ['steps-long', '0/3 steps · Running command... 1s', 3]];
  for (const [name, label, rows] of cases) {
    const parsed = parseAgyScreen(screen(name));
    assert.equal(parsed.busy?.label, label, name);
    assert.equal(parsed.steps, rows, name);
    assert.deepEqual(parsed.composer, { text: '', empty: true, folded: false, bare: true }, name);
    assert.equal(agyScreenStatus(parsed), 'working', name);
    assert.equal(parsed.interrupted, false, name);
  }
  // The reply's text ends above the busy row: no step in it; the text still streaming under the checklist reads.
  assert.equal(agyLastTurn(screen('steps-busy', true))?.text, 'Planning.');
  assert.equal(agyLastTurn(screen('steps-long', true))?.text, 'Long titles.');
  const streaming = agyLastTurn(screen('steps-streaming', true))!;
  assert.equal(streaming.prompt, 'PLANWORK please');
  assert.match(streaming.text, /Thinking more\. Still thinking\.\n\nAll steps$/u);
  // Whether or not the prompt is still on screen, the preview says agy works (an idle one let the turn end early).
  assert.equal(agyPreview(parseAgyScreen(screen('steps-busy')), agyLastTurn(screen('steps-busy', true)), 'PLANWORK please').status, 'working');
  assert.deepEqual(agyPreview(parseAgyScreen(screen('steps-window')), undefined, 'PLANWORK please'),
    { text: '', anchored: false, status: 'working', reason: 'missing-anchor-and-overlap' });
  // A message queued meanwhile sits under the checklist; background tasks still list under the box.
  const queued = parseAgyScreen(screen('steps-queued'));
  assert.deepEqual(queued.queued, ['queued while steps run']);
  assert.match(queued.busy?.label ?? '', /^1\/9 steps · /u);
  const tasks = parseAgyScreen(screen('steps-tasks'));
  assert.equal(tasks.tasks, 1);
  assert.equal(tasks.steps, 3);
  assert.equal(agyScreenStatus(tasks), 'working');
  assert.equal(agyLastTurn(screen('steps-tasks', true))?.text, 'Background first.');
  // Once every step is done the checklist goes; the reply over, agy is idle.
  const done = parseAgyScreen(screen('steps-done'));
  assert.equal(done.busy, undefined);
  assert.equal(done.steps, undefined);
  assert.equal(agyScreenStatus(done), 'idle');
  assert.match(agyLastTurn(screen('steps-done', true))?.text ?? '', /All steps finished\.$/u);
});

test('agy screen: running subagents listed under the box leave the box readable (sending went "native input in use")', () => {
  // agy 1.5.27: "  ● Agent(self: Slow Helper) · Fake Model  Generating · 9s" between the box and a rule of its own, for a
  // moment even after the main agent's reply to the subagent going idle.
  for (const name of ['subagent-running', 'subagent-lingering']) {
    const parsed = parseAgyScreen(screen(name));
    assert.deepEqual(parsed.composer, { text: '', empty: true, folded: false, bare: true }, name);
    assert.equal(parsed.subagents, 1, name);
    assert.equal(parsed.tasks, undefined, name);
    assert.equal(parsed.dialog, undefined, name);
    assert.equal(agyScreenStatus(parsed), 'idle', name);
  }
  assert.match(agyLastTurn(screen('subagent-lingering', true))?.text ?? '', /Main agent waits\.\n\n\[SUBSLOW done\]$/u);
  // Tasks and subagents in lists of their own, one under the other.
  const rule = '─'.repeat(120);
  const both = parseAgyScreen(['> go', '  Working on it.', rule, '>', rule, '  ● [10:00:01] sleep 30 running', rule,
    '  ● Agent(self: Helper) · Fake Model  Generating · 3s', rule, '? for shortcuts'].join('\n'));
  assert.deepEqual([both.composer?.empty, both.tasks, both.subagents], [true, 1, 1]);
  // Mixed schedule + wrapped continuation row + subagent in one box (agy 1.6.4) + footer fallback.
  const wrapped = parseAgyScreen(['> go', '  Scheduled.', rule, '>', rule,
    '  ● [23:02:41] cron (30 9 * * 1-5) running', '    continued description line',
    '  ● Agent(research: Slow Worker) · Fake Model  Working · 1s', rule,
    '? for shortcuts   Fake Model · 1 subagent · /agents · 2 task(s) · /tasks'].join('\n'));
  assert.deepEqual([wrapped.composer?.empty, wrapped.tasks, wrapped.subagents], [true, 2, 1]);
  // Footer-only task/subagent counts still report background work when rows under the box are not rendered yet.
  const footerOnly = parseAgyScreen(['> go', '  Timer set.', rule, '>', rule,
    '? for shortcuts   Fake Model · 1 subagent · /agents · 1 task(s) · /tasks'].join('\n'));
  assert.deepEqual([footerOnly.composer?.empty, footerOnly.tasks, footerOnly.subagents], [true, 1, 1]);
});

test('agy screen: the empty box\'s permission mode hint, or nothing at all (the default mode)', () => {
  const lines = screen('idle-empty').replace(/\n+$/u, '').split('\n');
  const box = lines.map(line => /^>( |$)/u.test(line)).lastIndexOf(true);
  assert.deepEqual(parseAgyScreen(lines.join('\n')).composer, { text: '', empty: true, folded: false, bare: true });
  for (const [hint, mode] of [['Auto mode: edits & safe commands auto-approved (shift+tab to cycle)', 'auto'],
    ['Plan mode: research and plan before changes (shift+tab to cycle)', 'plan'], ['Accept-edits mode: edits auto-approved (shift+tab to cycle)', 'accept-edits']]) {
    const composer = parseAgyScreen([...lines.slice(0, box), `> ${hint}`, ...lines.slice(box + 1)].join('\n')).composer;
    assert.deepEqual(composer, { text: '', empty: true, folded: false, modeHint: mode });
  }
});

test('agy screen: the feedback survey as agy 1.5.27 shows it (real screen)', () => {
  // Seen in 2 of 20 sandboxes after about 6 minutes of turns: two rows in place of the box, above the hint row.
  const lines = screen('survey').replace(/\n+$/u, '').split('\n');
  const parsed = parseAgyScreen(lines.join('\n'));
  assert.ok(parsed.survey);
  assert.equal(parsed.composer, undefined);
  assert.equal(parsed.dialog, undefined);
  assert.equal(parsed.busy, undefined);
  assert.match(lines[parsed.survey!.span.top], /^ How's the CLI experience so far\? Help us improve:$/u);
  assert.match(lines[parsed.survey!.span.top + 1], /^ \[1\] Good {2}\[2\] Fine {2}\[3\] Bad {2}\[0\] Skip$/u);
  assert.equal(agyScreenStatus(parsed), 'idle');
  // After Lectern's 0 (a real AgyBackend poll): the box is back, empty.
  const after = parseAgyScreen(screen('survey-dismissed'));
  assert.equal(after.survey, undefined);
  assert.equal(after.composer?.empty, true);
});

/** The last row of rules as wide as agy's box. */
const lastWide = (lines: string[]) => lines.map(line => /^─{100,}$/u.test(line)).lastIndexOf(true);
/** A screen with agy's feedback survey in place of the box, in other layouts than agy 1.5.27's (the test above). */
function surveyScreen(...rows: string[]) {
  const top = screen('idle-empty').replace(/\n+$/u, '').split('\n');
  const box = lastWide(top) - 2;
  return [...top.slice(0, box), ...rows, ''].join('\n');
}
test('agy screen: the feedback survey over the box, and the same words elsewhere', () => {
  const rule = '─'.repeat(120);
  const question = "How's the CLI experience so far? Help us improve:";
  for (const rows of [[rule, `${question}  1 Good · 2 Fine · 3 Bad · 0 Dismiss`, rule, ''], [question, '  1. Good   2. Fine   3. Bad   0. Dismiss'],
    [rule, `  ${question.replace("'", '’')}`, '  [1] Good  [2] Fine  [3] Bad', '  [0] Dismiss', rule]]) {
    const lines = surveyScreen(...rows).replace(/\n+$/u, '').split('\n');
    const parsed = parseAgyScreen(lines.join('\n'));
    assert.equal(parsed.composer, undefined);
    assert.equal(parsed.dialog, undefined);
    assert.ok(parsed.survey, rows.join(' / '));
    assert.match(lines[parsed.survey!.span.top], /How.s the CLI experience so far\?/u);
    assert.equal(parsed.survey!.span.footer, lines.length - 1);
    assert.equal(agyScreenStatus(parsed), 'idle');
  }
  // Over a reply still running: the busy row above it says so.
  const busy = parseAgyScreen(surveyScreen('⣾  Generating...', rule, `${question}  1 Good  2 Fine  3 Bad  0 Dismiss`));
  assert.ok(busy.survey);
  assert.equal(busy.busy?.label, 'Generating...');
  assert.equal(agyScreenStatus(busy), 'working');
  // The words in the conversation, with the box there, a dialog open, or a panel at the bottom: no survey.
  const said = `  ${question} 1 Good 2 Fine 3 Bad 0 Dismiss`;
  const idle = screen('idle-empty').replace(/\n+$/u, '').split('\n');
  const boxAt = lastWide(idle) - 2;
  assert.equal(parseAgyScreen([...idle.slice(0, boxAt), said, ...idle.slice(boxAt)].join('\n')).survey, undefined);
  const dialog = screen('permission-command').replace(/\n+$/u, '').split('\n');
  assert.equal(parseAgyScreen([...dialog.slice(0, -12), said, ...dialog.slice(-12)].join('\n')).survey, undefined);
  // agy's /tasks panel under the box: the box does not read, the words above it are close to the bottom.
  const panel = screen('tasks-panel').replace(/\n+$/u, '').split('\n');
  const panelBox = lastWide(panel) - 2;
  for (const cut of [panelBox, panel.findIndex(line => line.startsWith('Keyboard: '))])
    assert.equal(parseAgyScreen([...panel.slice(0, cut), said, ...panel.slice(cut)].join('\n')).survey, undefined);
  // Not the survey without its keys.
  assert.equal(parseAgyScreen(surveyScreen(rule, question, rule)).survey, undefined);
});

test('agy screen: compatible with both <=1.6.6 capitalized and 1.6.7+ lowercase key hints', () => {
  const rule = '─'.repeat(120);
  for (const [label, hints] of [
    ['legacy <=1.6.6', {
      comp: '  ↑/↓ Navigate · enter Select · tab Complete',
      dlg: '  ↑/↓ Navigate · enter Confirm · esc Cancel',
      writeIn: '  enter Submit · esc Back',
      menu: 'Keyboard: ↑/↓ Navigate  enter Select  esc Go Back',
      btwWait: '⣾ Answering... (Enter/Esc to cancel)',
      btwShort: 'Tab to expand · Enter/Esc to dismiss',
      btwTrunc: '... (truncated) — Tab to expand · Enter/Esc to dismiss',
      btwScroll: '↑/↓ to scroll (1-10 of 40) — Tab to collapse · Enter/Esc to dismiss',
      btwErr: 'Press Enter/Esc to dismiss',
    }],
    ['agy 1.6.7+', {
      comp: '  ↑/↓ navigate · enter select · tab complete',
      dlg: '  ↑/↓ navigate · enter confirm · esc cancel',
      writeIn: '  enter submit · esc back',
      menu: 'Keyboard: ↑/↓ navigate  enter select  esc go back',
      btwWait: '⣾ Answering... (enter/esc to cancel)',
      btwShort: 'tab to expand · enter/esc to dismiss',
      btwTrunc: '... (truncated) — tab to expand · enter/esc to dismiss',
      btwScroll: '↑/↓ to scroll (1-10 of 40) — tab to collapse · enter/esc to dismiss',
      btwErr: 'press enter/esc to dismiss',
    }],
  ] as const) {
    // 1. Completion popup below the box
    const comp = parseAgyScreen([rule, '> /model', rule, '> /model  Set a model', '', hints.comp, 'esc to cancel   Fake Model'].join('\n'));
    assert.equal(comp.composer?.text, '/model', label);
    assert.equal(comp.completion, true, label);
    // 2. Permission / question dialog
    const dlg = parseAgyScreen(['Command', rule, 'echo hi', 'Run this command?', '> 1. Allow once', '  2. Deny', '', hints.dlg].join('\n'));
    assert.equal(dlg.dialog?.kind, 'command', label);
    assert.equal(dlg.dialog?.options.length, 2, label);
    // 3. Write-in dialog + writeInField + writeInSpan
    const wiText = ['Question', rule, 'Question 1/1: What name?', '  1. Alpha', '> 2. Write-in...', '', 'Your answer:', 'custom-value', hints.writeIn].join('\n');
    const wi = parseAgyScreen(wiText);
    assert.equal(wi.dialog?.writeInOpen, true, label);
    assert.equal(wi.dialog?.writeInText, 'custom-value', label);
    assert.equal(writeInField(wiText), 'custom-value', label);
    assert.ok(writeInSpan(wiText, 'Question 1/1: What name?'), label);
    // 4. Switch Model & Rewind Conversation menus
    const modelMenu = parseAgyMenu(['Switch Model', '', '> Fake Model (current)', '  Other Model', '', hints.menu].join('\n'), 'Switch Model');
    assert.equal(modelMenu?.rows.length, 2, label);
    const rewindMenu = parseAgyRewindMenu(['Rewind Conversation', '', '> first prompt', '  (current)', '', hints.menu].join('\n'));
    assert.equal(rewindMenu?.rows.length, 2, label);
    // 5. /btw answering, short, truncated, scrolled, and error states
    assert.equal(parseAgyBtw([' ┃ /btw q', ' ┃ ' + hints.btwWait].join('\n'))?.answering, true, label);
    assert.deepEqual(parseAgyBtw([' ┃ /btw q', ' ┃', ' ┃   ok', ' ┃ ' + hints.btwShort].join('\n'))?.complete, true, label);
    const trunc = parseAgyBtw([' ┃ /btw q', ' ┃', ' ┃   long', ' ┃ ' + hints.btwTrunc].join('\n'));
    assert.equal(trunc?.truncated, true, label);
    const scrolled = parseAgyBtw([' ┃ /btw q', ' ┃', ' ┃   line 1', ' ┃ ' + hints.btwScroll].join('\n'));
    assert.deepEqual([scrolled?.expanded, scrolled?.scroll], [true, { start: 1, end: 10, total: 40 }], label);
    assert.equal(parseAgyBtw([' ┃ /btw q', ' ┃', ' ┃ Error: boom', ' ┃ ' + hints.btwErr].join('\n'))?.error, 'boom', label);
  }
});
