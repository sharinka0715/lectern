import test from 'node:test';
import assert from 'node:assert/strict';
import { SessionActivityStore } from '../src/core/session-activity';
import { liveShellDuration, liveShells, panelActivities, shellScreenLines } from '../src/shared/activity';
import { setLocale } from '../src/shared/i18n';

const sessionId = 'session-fg';
const at = (s: number) => new Date(Date.UTC(2026, 10, 20, 0, 0, s)).toISOString();
const use = (id: string, name: string, input: Record<string, unknown>, s: number) =>
  ({ type: 'assistant', sessionId, timestamp: at(s), message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] } });
const result = (id: string, s: number, toolUseResult: Record<string, unknown> = {}) =>
  ({ type: 'user', sessionId, timestamp: at(s), toolUseResult, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] } });

test('a running foreground shell is shown in the transcript, not in the activity panel', () => {
  const store = new SessionActivityStore(sessionId);
  store.ingest([{ ...use('fg', 'Bash', { command: 'npm test', description: 'Run tests', timeout: 600_000 }, 1), cwd: '/work/project' }]);
  const items = store.snapshot(true);
  assert.deepEqual(panelActivities(items), []);
  assert.deepEqual([...liveShells(items)], [['fg', { command: 'npm test', title: 'Run tests', cwd: '/work/project', startedAt: at(1), timeoutMs: 600_000 }]]);
  store.ingest([result('fg', 6, { stdout: 'ok' })]);
  assert.deepEqual(panelActivities(store.snapshot(true)), [], 'a finished foreground shell stays in the transcript only');
  assert.equal(liveShells(store.snapshot(true)).size, 0);
});

test('only positive finite Bash input timeouts are shown in the foreground card', () => {
  const store = new SessionActivityStore(sessionId);
  store.ingest([
    use('valid', 'Bash', { command: 'sleep 1\npwd', description: 'sleep 1', timeout: 61_500 }, 1),
    use('missing', 'Bash', { command: 'pwd' }, 2),
    ...[0, -1, Infinity, NaN, '60000', null].map((timeout, index) => use(`invalid-${index}`, 'Bash', { command: 'pwd', timeout }, 3)),
  ]);
  const shells = liveShells(store.snapshot(true));
  assert.deepEqual(shells.get('valid'), { command: 'sleep 1\npwd', title: undefined, cwd: undefined, startedAt: at(1), timeoutMs: 61_500 });
  for (const [id, shell] of shells) if (id !== 'valid') assert.equal(shell.timeoutMs, undefined, id);
});

test('foreground shell durations use whole minutes only for an exact minute limit', () => {
  assert.equal(liveShellDuration(600_000, true), '10 分钟');
  assert.equal(liveShellDuration(600_000), '10 分 0 秒');
  assert.equal(liveShellDuration(61_500, true), '1 分 1 秒');
  assert.equal(liveShellDuration(7_999, true), '7 秒');
  assert.equal(liveShellDuration(NaN), '');
  setLocale('en');
  try { assert.equal(liveShellDuration(600_000, true), '10 min'); }
  finally { setLocale('zh-CN'); }
});

test('retained shell output is kept out of the live card, and active entries survive activity pruning', () => {
  const store = new SessionActivityStore(sessionId);
  const command = `printf '%s' sample\npwd`, description = 'Check the recorded output';
  store.ingest([
    use('fg', 'Bash', { command, description }, 1),
    { type: 'progress', sessionId, parentToolUseID: 'fg', data: { type: 'bash_progress', output: 'sample' } },
    ...Array.from({ length: 129 }, (_, index) => [use(`done-${index}`, 'Bash', { command: 'pwd' }, 2), result(`done-${index}`, 3)]).flat(),
  ]);
  const items = store.snapshot(true);
  assert.equal(items.length, 128);
  assert.equal(items.find(item => item.id === 'fg')?.output, 'sample');
  assert.deepEqual([...liveShells(items)], [['fg', { command, title: description, startedAt: at(1), cwd: undefined, timeoutMs: undefined }]]);
  assert.equal(liveShells(store.snapshot(false)).size, 0);
});

test('background shells, shells moved to the background, agents and monitors stay in the panel', () => {
  const store = new SessionActivityStore(sessionId);
  store.ingest([
    use('bg', 'Bash', { command: 'npm run dev', run_in_background: true, timeout: 600_000 }, 1),
    use('moved', 'Bash', { command: 'sleep 600', timeout: 600_000 }, 2),
    use('agent', 'Agent', { description: 'Explore', prompt: 'look', subagent_type: 'Explore' }, 3),
    use('mon', 'Monitor', { command: 'tail -f log' }, 4),
  ]);
  assert.deepEqual(panelActivities(store.snapshot(true)).map(item => item.id).sort(), ['agent', 'bg', 'mon']);
  assert.deepEqual([...liveShells(store.snapshot(true)).keys()], ['moved']);
  assert.equal(liveShells(store.snapshot(true)).get('moved')?.timeoutMs, 600_000);
  // Ctrl+B (twice) moves a running command to the background.
  store.ingest([result('moved', 5, { backgroundTaskId: 'task_moved' }), result('bg', 5, { backgroundTaskId: 'task_bg', timeoutMs: 45_000 })]);
  const panel = panelActivities(store.snapshot(true));
  assert.deepEqual(panel.map(item => item.id).sort(), ['agent', 'bg', 'mon', 'moved']);
  assert.equal(panel.find(item => item.id === 'moved')?.timeoutMs, undefined);
  assert.equal(panel.find(item => item.id === 'bg')?.timeoutMs, 45_000);
  assert.equal(liveShells(store.snapshot(true)).size, 0);
});

test('the running command line count comes from Claude Code\'s own screen line', () => {
  const command = 'for i in 1 2 3 4 5; do echo fg-line-$i; sleep 1; done';
  // Claude Code 2.1.328, 4 s into the command.
  const screen = `⏺ Printing five lines slowly · 3s\n  ⎿  $ ${command} (4s · 5 lines)\n     (ctrl+b ctrl+b (twice) to run in background)\n`;
  assert.equal(shellScreenLines(screen, command), 5);
  assert.equal(shellScreenLines('  ⎿  $ npm run very-long-script-name --wi… (12s · 1 line)', 'npm run very-long-script-name --with flags'), 1);
  assert.equal(shellScreenLines(`  ⎿  $ ${command} (2s)`, command), undefined, 'no count before the first line');
  assert.equal(shellScreenLines(screen + screen, command), undefined, 'two matching rows are ambiguous');
  assert.equal(shellScreenLines(screen, 'npm test'), undefined);
});

test('the native line count can follow the final line of a multiline Bash command', () => {
  // Claude Code 2.1.334 renders each input line, with progress on the last one.
  const command = 'for i in 1 2 3; do echo fg-line-$i; sleep 1; done\nfor i in $(seq 1 100); do [ -f timed.release ] && break; sleep 1; done\n# End of the test command';
  const [first, middle, last] = command.split('\n');
  const screen = `● Printing three lines and waiting · 20s\n  ⎿  $ ${first}\n     ${middle}\n     ${last} (20s · 4 lines)\n     (ctrl+b ctrl+b (twice) to run in background)\n`;
  assert.equal(shellScreenLines(screen, command), 4);
  assert.equal(shellScreenLines(screen, `${first}\nsleep 1\n${last}`), undefined);
  assert.equal(shellScreenLines(screen + screen, command), undefined);
  assert.equal(shellScreenLines(screen.replace(' (20s · 4 lines)', ''), command), undefined);
});
