import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { MessageDisplay } from '../src/core/message-display';
import { SessionActivityStore } from '../src/core/session-activity';
import { AgyTopology, lineId, toolArgs, translateLines, untimed, userRequest, type TranscriptLine } from '../src/agy/transcript';
import { compactReceipt } from '../src/core/turn-progress';
import type { JsonRecord } from '../src/core/jsonl';

const conversation = 'd3d92d3d-e127-4caa-9b9a-0f8ea6113061';
/** A fixture's lines with their byte offsets, as the backend reads them. */
function fileLines(name: string): TranscriptLine[] {
  const lines: TranscriptLine[] = [];
  let offset = 0;
  for (const text of readFileSync(new URL(`./fixtures/agy/${name}`, import.meta.url), 'utf8').split('\n')) {
    if (text) lines.push({ text, offset });
    offset += Buffer.byteLength(text) + 1;
  }
  return lines;
}
const lines = fileLines('basic.transcript.jsonl');
const jsonl = (records: object[]) => records.map(record => JSON.stringify(record)).join('\n') + '\n';

function project(source = lines) {
  const display = new MessageDisplay(conversation);
  display.ingestJsonl(jsonl(translateLines(source, { conversation, cwd: '/home/user/project' })), true, false);
  return display.getMessages();
}

test('agy transcript: prompts, replies, thinking and the interruption read as chat turns', () => {
  const messages = project();
  const users = messages.filter(m => m.role === 'user').map(m => m.text);
  assert.deepEqual(users.slice(0, 6), ['hello there', 'THINK first', 'SLOW stream', 'queued while busy', 'HOLD then stop', 'TOOL_RUN cmd']);
  const replies = messages.filter(m => m.role === 'assistant');
  assert.equal(replies[0].text, 'REPLY to: hello there');
  assert.equal(replies[2].text, '第一行流式输出\n第二行流式输出\n第三行流式输出\n最后一行。');
  const stopped = replies[4];
  assert.match(stopped.text, /开始一个很慢的回复/);
  assert.equal(stopped.interrupted, true);
});

test('agy transcript: tool calls become Bash, Write, Edit and Read cards with their results', () => {
  const messages = project();
  const tools = messages.filter(m => m.role === 'assistant').flatMap(m => m.tools.filter(tool => !tool.thought));
  const byName = (name: string) => tools.filter(tool => tool.name === name);
  const bash = byName('Bash')[0];
  assert.equal(JSON.parse(bash.input).command, 'echo hi-from-tool; sleep 4; touch made-by-tool.txt; echo bye');
  assert.equal(bash.result, 'Command exited with code 0.\n\nCommand output:\nhi-from-tool\nbye\n');
  assert.equal(bash.isError, false);
  assert.equal(JSON.parse(byName('Write')[0].input).file_path, '/home/user/project/hello.txt');
  assert.equal(byName('Write')[0].result, 'Created file.');
  assert.deepEqual([JSON.parse(byName('Edit')[0].input).old_string, JSON.parse(byName('Edit')[0].input).new_string], ['hello', 'HELLO']);
  assert.equal(byName('Read').length, 2);
  assert.match(byName('Read')[1].result ?? '', /HELLO from write_file/);
  // The chained reads stay in one reply, in order, with the text between them.
  const chain = messages.find(m => m.role === 'assistant' && m.text.includes('链式调用结束'))!;
  assert.deepEqual(chain.tools.map(tool => tool.name), ['Read', 'Read']);
  assert.equal(chain.text.indexOf('第一步读完') < chain.text.indexOf('链式调用结束'), true);
});

test('agy transcript: thinking folds, update_steps is the task list, ask_question waits as AskUserQuestion', () => {
  const messages = project();
  const think = messages.find(m => m.role === 'assistant' && m.text === '思考后的回答。')!;
  assert.equal(think.tools.filter(tool => tool.thought).length, 1);
  const todo = messages.flatMap(m => m.tools).find(tool => tool.name === 'TodoWrite')!;
  assert.deepEqual(JSON.parse(todo.input).todos.map((item: { status: string }) => item.status), ['completed', 'in_progress', 'pending']);
  const ask = messages.flatMap(m => m.tools).find(tool => tool.name === 'AskUserQuestion')!;
  assert.equal(ask.result, undefined);
  assert.equal(JSON.parse(ask.input).questions[0].options[0].label, '(Recommended) Blue');
});

test('agy transcript: every line links to the latest line of the step before it', () => {
  const records = translateLines(lines, { conversation });
  const ids = new Set(records.map(record => record.uuid));
  for (const record of records.slice(1)) assert.ok(ids.has(record.parentUuid as string), `parent of ${record.uuid}`);
  assert.equal(records.at(-1)!.uuid, lineId(conversation, lines.at(-1)!.offset));
  assert.equal(userRequest('<USER_REQUEST>\na\n\nb\n</USER_REQUEST>\n<ADDITIONAL_METADATA>x</ADDITIONAL_METADATA>'), 'a\n\nb');
  assert.deepEqual(toolArgs({ a: '"x"', b: '12', c: 'not json', d: 3 }), { a: 'x', b: 12, c: 'not json', d: 3 });
});

test('agy transcript: after a rewind agy reuses step indices; the new branch replaces the old one', () => {
  const id = 'b1b30285-7984-486f-92b4-e42bb7abdb24';
  const display = new MessageDisplay(id);
  display.ingestJsonl(jsonl(translateLines(fileLines('rewind.transcript.jsonl'), { conversation: id })), true, false);
  const users = display.getMessages().filter(m => m.role === 'user').map(m => m.text);
  assert.deepEqual(users, ['rewind test alpha', 'rewind test beta']);
  assert.deepEqual(display.getMessages().filter(m => m.role === 'assistant').map(m => m.text), ['REPLY to: rewind test alpha', 'REPLY to: rewind test beta']);
});

test('agy transcript: /compact is the native command and agy\'s checkpoint is the compaction', () => {
  const compact = fileLines('compact.transcript.jsonl');
  const id = '9927bf22-a3e5-481c-b584-c36e4c9a8020';
  const records = translateLines(compact, { conversation: id });
  const boundary = records.find(record => record.subtype === 'compact_boundary')!;
  assert.equal(boundary.parentUuid, null);
  assert.equal(boundary.logicalParentUuid, lineId(id, compact[6].offset));
  assert.equal(records.at(-1)!.isCompactSummary, true);
  const display = new MessageDisplay(id);
  display.ingestJsonl(jsonl(records), true, false);
  const messages = display.getMessages();
  // The three prompts stay; /compact is no prompt bubble; the summary is not shown as a message.
  assert.deepEqual(messages.filter(m => m.role === 'user').map(m => m.text), ['message one', 'message two', 'message three']);
  assert.ok(!messages.some(m => m.text.includes('Resuming from a compaction')));
  assert.equal(messages.filter(m => m.beforeCompact).length, 1);
  assert.equal(display.activity.compactRecords, 1);
});

test('agy transcript: a compaction\'s trigger, duration and own usage (Claude Code keeps no usage)', () => {
  const compact = fileLines('compact.transcript.jsonl');
  const id = '9927bf22-a3e5-481c-b584-c36e4c9a8020';
  // agy's database has the checkpoint's end: how long it took (the line has its start, 15:42:36Z).
  const timed = translateLines(compact, { conversation: id, endOf: step => step.type === 'CHECKPOINT' ? '2026-12-08T15:42:40.500Z' : undefined });
  const boundary = timed.find(record => record.subtype === 'compact_boundary')!;
  assert.equal(boundary.timestamp, '2026-12-08T15:42:40.500Z');
  const receipt = compactReceipt(boundary)!;
  assert.equal(receipt.trigger, 'manual', 'right after a typed /compact');
  assert.equal(receipt.durationMs, 4500);
  assert.deepEqual(receipt.usage, { inputTokens: 12000, outputTokens: 5, cacheReadTokens: 0 });
  // Its end not in the database yet (a live read): asked for again, then the same record with its time and duration.
  const unended: JsonRecord[] = [];
  const early = translateLines(compact, { conversation: id, unended: record => unended.push(record) }).find(record => record.subtype === 'compact_boundary')!;
  assert.equal(early.timestamp, '2026-12-08T15:42:36Z', 'its start meanwhile');
  assert.equal(compactReceipt(early)!.durationMs, undefined);
  assert.deepEqual(unended.filter(record => record.subtype === 'compact_boundary').map(record => record.uuid), [early.uuid]);
  assert.equal(compactReceipt(untimed(early, '2026-12-08T15:42:41Z'))!.durationMs, 5000);
  // The checkpoint read without the line before it: what started it is not known.
  assert.equal(compactReceipt(translateLines(compact.slice(7), { conversation: id }).find(record => record.subtype === 'compact_boundary')!)!.trigger, undefined);
  // In the middle of a turn, after a tool's result: automatic.
  const turn = fileLines('steps-turn.transcript.jsonl');
  const auto = translateLines(turn, { conversation: id }).filter(record => record.subtype === 'compact_boundary');
  assert.ok(auto.length >= 1);
  assert.ok(auto.every(record => compactReceipt(record)!.trigger === 'auto'));
});

test('agy transcript: a command that failed is an error by its exit code, a long output too (agy 1.5.30)', () => {
  // `exit 3` after one line, then `exit 4` after 2000 lines: agy 1.5.30 writes exit_code on the result, and a long
  // output's result opens with its note on where the whole output is, "Command exited with code 4." only after it
  // (read as success before).
  const records = translateLines(fileLines('exit-code.transcript.jsonl'), { conversation });
  const results = records.flatMap(record => {
    const content = (record.message as { content?: unknown } | undefined)?.content;
    return Array.isArray(content) ? content.filter(block => block.type === 'tool_result') : [];
  });
  assert.deepEqual(results.map(block => [/exited with code (\d)/.exec(block.content)?.[1], block.is_error]), [['3', true], ['4', true]]);
  assert.match(results[1].content, /^The tool's output was truncated/);
  // agy before 1.5.30 (no exit_code): by its words, after that note too; an exit code of 0 is none.
  const step = (exit: number | undefined, content: string) => JSON.stringify({ step_index: 1, source: 'MODEL', type: 'GENERIC', status: 'DONE',
    ...(exit !== undefined && { exit_code: exit }), content: `Created At: 2026-12-12T21:34:18+08:00\nCompleted At: 2026-12-12T21:34:19+08:00\n${content}` });
  const failed = (text: string) => (translateLines([{ text, offset: 0 }], { conversation })[0].message as { content: { is_error: boolean }[] }).content[0].is_error;
  const note = "The tool's output was truncated due to being too long. You can find the full output in a file at file:///x.\n\nHere is a preview with the middle of the output truncated:\n";
  assert.deepEqual([failed(step(undefined, `${note}Command exited with code 4.\n\nCommand output:\n1\n`)), failed(step(undefined, 'Command exited with code 0.\n')),
    failed(step(0, 'Command exited with code 0.\n\nCommand output:\nCommand exited with code 1.\n')), failed(step(2, 'Command exited with code 2.\n'))], [true, false, false, true]);
});

/** A fixture's records as the activity store sees them (the conversation's own id is in the file name's transcript). */
function background(name: string, id: string, count?: number) {
  const records = translateLines(fileLines(name).slice(0, count), { conversation: id, cwd: '/home/user/project' });
  const store = new SessionActivityStore(id);
  store.ingest(records);
  const display = new MessageDisplay(id);
  display.ingestJsonl(jsonl(records), true, false);
  return { records, activity: store.snapshot(true), messages: display.getMessages() };
}

test('agy transcript: a command that went on in the background is a background shell until its notification', () => {
  const { activity, messages, records } = background('background.transcript.jsonl', 'f3a7ea42-fb1d-41c3-a411-ed9bd88b072e');
  const shell = activity.find(item => item.kind === 'shell')!;
  assert.equal(shell.background, true);
  assert.equal(shell.taskId, 'task-2');
  assert.equal(shell.title, 'Counting lines');
  assert.equal(shell.status, 'completed');
  assert.equal(shell.exitCode, 0);
  // The end reads as Claude Code's notification, with the command's name from its call.
  const notices = messages.flatMap(message => message.taskNotifications ?? []).map(notice => notice.text);
  assert.deepEqual(notices, ['Background command "Counting lines" completed (exit code 0)']);
  const notice = records.find(record => (record.origin as { kind?: string } | undefined)?.kind === 'task-notification')!;
  assert.match(JSON.stringify(notice), /<tool-use-id>toolu_agy_[0-9a-f]{16}_0<\/tool-use-id>/);
  // Before the notification it runs in the background.
  const early = background('background.transcript.jsonl', 'f3a7ea42-fb1d-41c3-a411-ed9bd88b072e', 4).activity;
  assert.deepEqual(early.map(item => [item.kind, item.background, item.status, item.taskId]), [['shell', true, 'running', 'task-2']]);
});

test('agy transcript: background commands that fail, are killed, or outlast their wait', () => {
  const killed = background('background-killed.transcript.jsonl', '066b5107-4ac4-4940-8625-7c5417c5c257').activity;
  assert.deepEqual(killed.filter(item => item.kind === 'shell').map(item => [item.taskId, item.status]), [['task-9', 'running'], ['task-2', 'stopped']]);
  const managed = background('background-manage.transcript.jsonl', '724f0e01-17f4-4212-92bd-9edf7440f81c');
  const byTask = new Map(managed.activity.map(item => [item.taskId, item]));
  assert.equal(byTask.get('task-2')?.status, 'running');
  assert.equal(byTask.get('task-4')?.status, 'failed');
  assert.equal(byTask.get('task-4')?.exitCode, 3);
  assert.ok(managed.messages.some(message => message.taskNotifications?.some(notice => notice.text === 'Background command "Failing job" failed with exit code 3')));
  // manage_task status and kill are Claude Code's TaskOutput and TaskStop on the task.
  const tools = managed.records.flatMap(record => record.type === 'assistant' ? (record.message as { content: { type: string; name?: string; input?: unknown }[] }).content : [])
    .filter(block => block.type === 'tool_use').map(block => [block.name, block.input]);
  assert.deepEqual(tools.slice(2), [['manage_task', { Action: 'list' }], ['TaskOutput', { task_id: 'task-4' }], ['TaskStop', { task_id: 'task-4' }]]);
  // A foreground command past WaitMsBeforeAsync (10 s at most) goes on as a task too.
  const promoted = background('background-promoted.transcript.jsonl', '030ed156-09bd-45f8-8a98-cfad2d86a4f4').activity;
  assert.deepEqual(promoted.filter(item => item.kind === 'shell').map(item => [item.title, item.background, item.status]),
    [['Row printing', true, 'completed'], ['Bg counter', true, 'running']]);
});

test('agy transcript: a long turn that tracks its steps runs on through tool rounds, background ends and an automatic compaction', () => {
  // The shape of a real turn (placeholders only): update_steps four times, ~150 tool calls, six background commands and
  // their end messages, an automatic compaction (CHECKPOINT) in the middle; only its last reply has no tool call.
  const id = 'a7c41e52-0b6d-4f3e-9d28-5e1f7c3b9a60';
  const source = fileLines('steps-turn.transcript.jsonl');
  const display = new MessageDisplay(id);
  const topology = new AgyTopology(id);
  const ends: number[] = [];
  source.forEach((line, index) => {
    const records = translateLines([line], { conversation: id, sessionId: id }, topology);
    if (records.some(record => record.subtype === 'turn_duration')) ends.push(index);
    display.ingestJsonl(jsonl(records), index === 0, false);
    // agy's screen while it works (the busy row over the step checklist, screen.ts); idle once the last reply is in.
    if (index >= 4) display.ingestPreview(() => ({ status: index === source.length - 1 ? 'idle' : 'working', text: '', anchored: false, reason: 'missing-anchor-and-overlap' }));
    if (index >= 4 && index < source.length - 1) assert.equal(display.status, 'working', `still working after line ${index} (${JSON.parse(line.text).type})`);
  });
  assert.deepEqual(ends, [1, 3, source.length - 1], 'only replies with no tool call end a turn');
  assert.equal(display.status, 'idle');
  const messages = display.getMessages();
  // No prompt bubble from the compaction or the background ends: one reply for the one prompt.
  assert.deepEqual(messages.map(message => message.role), ['user', 'assistant', 'user', 'assistant', 'user', 'assistant']);
  const reply = messages.at(-1)!;
  assert.equal(reply.status, 'complete');
  assert.equal(reply.taskNotifications?.length, 6);
  assert.equal(reply.tools.filter(tool => tool.name === 'TodoWrite').length, 4);
  assert.deepEqual(display.tasks.list.map(task => task.status), ['completed', 'completed', 'completed', 'completed', 'completed']);
  assert.equal(display.activity.compactRecords, 1);
});

test('agy transcript: short same-turn parallel commands backfill their Bash card; long, daemon, reminded, failed and post-turn commands stay notices', () => {
  const id = '55555555-0b6d-4f3e-9d28-5e1f7c3b9a60';
  const step = (step_index: number, type: string, created_at: string, rest: Record<string, unknown>) =>
    JSON.stringify({ step_index, type, status: 'DONE', created_at, ...rest });
  const sys = (step_index: number, created_at: string, sender: string, content: string) =>
    step(step_index, 'SYSTEM_MESSAGE', created_at, { source: 'SYSTEM', content: `<SYSTEM_MESSAGE>\n[Message] timestamp=${created_at} sender=${id}/${sender} priority=MESSAGE_PRIORITY_HIGH content=${content}\n</SYSTEM_MESSAGE>` });
  const raw = [
    step(0, 'USER_INPUT', '2026-12-17T10:00:00Z', { source: 'USER_EXPLICIT', content: '<USER_REQUEST>\nrun batch\n</USER_REQUEST>' }),
    step(1, 'PLANNER_RESPONSE', '2026-12-17T10:00:01Z', { content: 'Starting.', tool_calls: [
      { name: 'run_command', args: { CommandLine: '"echo fast"', toolSummary: '"Fast check"', WaitMsBeforeAsync: '500' } },
      { name: 'run_command', args: { CommandLine: '"echo slow"', toolSummary: '"Slow build"', WaitMsBeforeAsync: '500' } },
      { name: 'run_command', args: { CommandLine: '"echo daemon"', toolSummary: '"Dev server"', WaitMsBeforeAsync: '500', IsDaemon: 'true' } },
      { name: 'run_command', args: { CommandLine: '"false"', toolSummary: '"Bad cmd"', WaitMsBeforeAsync: '500' } },
      { name: 'schedule', args: { DurationSeconds: '600', TimerCondition: `"${id}/task-2"`, Prompt: '"wait fast"' } },
    ] }),
    step(2, 'GENERIC', '2026-12-17T10:00:01Z', { content: `Tool is running as a background task with task id: ${id}/task-2` }),
    step(3, 'GENERIC', '2026-12-17T10:00:01Z', { content: `Tool is running as a background task with task id: ${id}/task-3` }),
    step(4, 'GENERIC', '2026-12-17T10:00:01Z', { content: `Tool is running as a background task with task id: ${id}/task-4` }),
    step(5, 'GENERIC', '2026-12-17T10:00:01Z', { content: `Tool is running as a background task with task id: ${id}/task-5` }),
    step(6, 'GENERIC', '2026-12-17T10:00:01Z', { content: `Tool is running as a background task with task id: ${id}/task-6` }),
    sys(7, '2026-12-17T10:00:04Z', 'task-2', `Task id "${id}/task-2" finished with result:\nDuration: 3s\nCommand exited with code 0.\n\nCommand output:\nfast-ok\n`),
    sys(8, '2026-12-17T10:00:26Z', 'task-3', `Task id "${id}/task-3" finished with result:\nDuration: 25s\nCommand exited with code 0.\n\nCommand output:\nslow-ok\n`),
    sys(9, '2026-12-17T10:00:03Z', 'task-4', `Task id "${id}/task-4" finished with result:\nDuration: 2s\nCommand exited with code 0.\n`),
    sys(10, '2026-12-17T10:00:03Z', 'task-5', `Task id "${id}/task-5" finished with result:\nDuration: 2s\nCommand exited with code 1.\n`),
    step(11, 'PLANNER_RESPONSE', '2026-12-17T10:00:30Z', { content: 'Done.' }),
  ];
  let at = 0;
  const lines = raw.map(text => { const line = { text, offset: at }; at += Buffer.byteLength(text) + 1; return line; });
  const records = translateLines(lines, { conversation: id, cwd: '/home/user/project' });
  const store = new SessionActivityStore(id);
  store.ingest(records);
  const display = new MessageDisplay(id);
  display.ingestJsonl(jsonl(records), true, false);
  const reply = display.getMessages().at(-1)!;
  const fastTool = reply.tools.find(tool => tool.name === 'Bash' && JSON.parse(tool.input).command === 'echo fast')!;
  assert.match(fastTool.result ?? '', /fast-ok/, 'short same-turn parallel command backfills its Bash card');
  assert.doesNotMatch(fastTool.result ?? '', /Tool is running as a background task/);
  const activity = store.snapshot(true);
  assert.equal(activity.find(item => item.taskId === 'task-2')?.status, 'completed');
  assert.equal(activity.find(item => item.taskId === 'task-2')?.exitCode, 0);
  assert.equal(activity.find(item => item.taskId === 'task-6')?.status, 'stopped', 'TimerCondition waiting on backfilled task-2 still cancels');
  const notices = (reply.taskNotifications ?? []).map(entry => entry.text);
  assert.deepEqual(notices, [
    'Background command "Slow build" completed (exit code 0)',
    'Background command "Dev server" completed (exit code 0)',
    'Background command "Bad cmd" failed with exit code 1',
  ]);
});
