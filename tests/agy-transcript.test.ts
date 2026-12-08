import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { MessageDisplay } from '../src/core/message-display';
import { lineId, toolArgs, translateLines, userRequest, type TranscriptLine } from '../src/agy/transcript';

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
