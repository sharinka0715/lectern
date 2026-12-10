import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { quoteShell } from '../src/backend/transport';
import { agyTurnIndexScript, parseAgyTurnIndex } from '../src/agy/turn-index';
import { MessageDisplay } from '../src/core/message-display';
import { recordRow } from '../src/core/transcript-store';
import type { JsonRecord } from '../src/core/jsonl';
import { translateLines, type TranscriptLine } from '../src/agy/transcript';
import { replyParts, processSummary, type ReplyPart } from '../src/renderer/reply-activities';
import { railTurns } from '../src/renderer/turn-rail';
import { answerText } from '../src/shared/reply-process';
import type { ChatMessage } from '../src/shared/types';

// An Antigravity CLI reply folds the work before its answer (ChatMessage.processes, MessageDisplay.processesOf): the
// steps that called tools, their results and the answer step's thinking, from agy's own records (agy/transcript.ts
// marks each step). Real agy transcripts recorded with the loopback fake gateway (tests/fixtures/agy/).
const conversation = 'd3d92d3d-e127-4caa-9b9a-0f8ea6113061';
function fileLines(name: string): TranscriptLine[] {
  const lines: TranscriptLine[] = [];
  let offset = 0;
  for (const text of readFileSync(new URL(`./fixtures/agy/${name}`, import.meta.url), 'utf8').split('\n')) {
    if (text) lines.push({ text, offset });
    offset += Buffer.byteLength(text) + 1;
  }
  return lines;
}
const encode = (records: object[]) => Buffer.from(records.map(record => JSON.stringify(record)).join('\n') + '\n');
const records = (name: string, agentId?: string) => translateLines(fileLines(name), { conversation: agentId ?? conversation, cwd: '/home/user/project',
  sessionId: conversation, ...(agentId && { agentId }) });
function read(name: string, agentId?: string) {
  const display = new MessageDisplay(conversation, agentId);
  display.ingestJsonl(encode(records(name, agentId)), true, false);
  return display.getMessages();
}
/** The reply to the prompt that starts with `prompt`. */
const replyTo = (messages: ChatMessage[], prompt: string) => {
  const at = messages.findIndex(message => message.role === 'user' && message.text.startsWith(prompt));
  assert.ok(at >= 0, `a prompt "${prompt}"`);
  return messages[at + 1];
};
/** The parts as shown: a process as { process: its parts }, text trimmed, a tool row by its tool's name. */
const shape = (part: ReplyPart): unknown => part.kind === 'text' ? (part.thought ? `thought: ${part.text.trim()}` : part.text.trim())
  : part.kind === 'activities' ? part.rows.map(row => row.kind === 'tool' ? (row.tool.thought ? 'Thinking' : row.tool.name) : 'peer')
  : part.kind === 'process' ? { process: part.parts.map(shape) } : part.kind === 'notice' ? `notice: ${part.notice.text.split('\n')[0]}`
  : part.kind === 'question' ? `question: ${part.tool.name}` : part.kind;
const layout = (message: ChatMessage, showThinkingAsText = false) => replyParts(message, true, showThinkingAsText).map(shape);

test('agy fold: thinking, narration and calls fold, the answer\'s thinking with them; a goal folds each stretch of work', () => {
  const messages = read('process.transcript.jsonl');
  const tool = replyTo(messages, 'TOOLTURN');
  // (Compact rows: the command and the answer's thinking, at one place, are one group.)
  assert.deepEqual(layout(tool), [{ process: [['Thinking'], 'NARR-0 这是第 0 段。\nNARR-1 这是第 1 段。\nNARR-2 这是第 2 段。\nNARR-3 这是第 3 段。', ['Bash', 'Thinking']] },
    'ANSWER-0 这是第 0 段。\nANSWER-1 这是第 1 段。\nANSWER-2 这是第 2 段。\nANSWER-3 这是第 3 段。\nANSWER-4 这是第 4 段。']);
  // Thinking shown as text stays in the fold too.
  assert.deepEqual(layout(tool, true).map(part => typeof part === 'string' ? part.slice(0, 8) : part),
    [{ process: ['thought: Planning the command first.', 'NARR-0 这是第 0 段。\nNARR-1 这是第 1 段。\nNARR-2 这是第 2 段。\nNARR-3 这是第 3 段。', ['Bash'], 'thought: Deciding what to say.'] }, 'ANSWER-0']);
  const [fold] = replyParts(tool, true).filter(part => part.kind === 'process');
  const summary = fold.kind === 'process' && processSummary(fold);
  assert.ok(summary);
  assert.deepEqual([summary.tools, summary.labels.length, summary.failed], [1, 2, 0]);
  assert.ok(summary.durationMs! >= 0 && summary.durationMs! < 60_000, `${summary.durationMs} ms`);
  assert.deepEqual(layout(replyTo(messages, 'TWOCALLS')), [{ process: [['Bash'], 'MID-0 这是第 0 段。\nMID-1 这是第 1 段。\nMID-2 这是第 2 段。', ['Bash']] },
    'FINAL-0 这是第 0 段。\nFINAL-1 这是第 1 段。\nFINAL-2 这是第 2 段。\nFINAL-3 这是第 3 段。']);
  assert.equal(replyTo(messages, 'PLAIN').processes, undefined);
  // /goal: the stop hook's message (the goal not met yet) starts the next stretch, as a prompt starts a turn.
  const goal = layout(replyTo(messages, '/goal GOALTOOL'));
  assert.deepEqual(goal.map(part => typeof part === 'object' && !Array.isArray(part) ? part : String(part).replace(/^notice: .*/u, 'notice')),
    [{ process: ['Goal step one.', ['Bash']] }, 'Not there yet.', 'notice', { process: ['Goal step two.', ['Bash']] }, 'Goal reached.', 'notice']);
  // agy's error (shown on its screen only) and Esc while a command ran: no answer, the work stays.
  for (const prompt of ['ERRTURN', 'CANCEL']) assert.equal(replyTo(messages, prompt).processes, undefined, prompt);
  assert.equal(replyTo(messages, 'CANCEL').interrupted, true);
});

test('agy fold: the work before the answer folds; a reply with no tool call and a stopped one stay as they are', () => {
  const messages = read('basic.transcript.jsonl');
  const run = replyTo(messages, 'TOOL_RUN');
  assert.deepEqual(layout(run), [{ process: ['我先运行一个命令。', ['Bash']] }, '命令跑完了。']);
  assert.equal(answerText(run), '命令跑完了。');
  // A call with no narration, and two steps in a row.
  assert.deepEqual(layout(replyTo(messages, 'TOOL_WRITE')), [{ process: [['Write']] }, '文件写好了。']);
  assert.deepEqual(layout(replyTo(messages, 'CHAIN')), [{ process: [['Read'], '第一步读完，再读一次。', ['Read']] }, '链式调用结束。']);
  // No tool call: nothing to fold. Stopped (Esc): no answer, the reply as it was.
  for (const prompt of ['hello there', 'THINK first', 'SLOW stream', 'HOLD then stop', 'MULTI reads']) assert.equal(replyTo(messages, prompt).processes, undefined, prompt);
  assert.equal(replyTo(messages, 'HOLD then stop').interrupted, true);
  // The last turn asks a question no one answered: no answer yet.
  assert.equal(messages.at(-1)!.processes, undefined);
});

test('agy fold: a refused or cancelled tool, and an error, leave the work shown', () => {
  const timed = read('timed.transcript.jsonl');
  assert.deepEqual(timed.filter(message => message.processes).map(message => answerText(message)), ['after the tool, done.', 'Got it.']);
  const declined = replyTo(timed, 'TOOLSLOW decline');
  assert.equal(declined.processes, undefined);
  assert.equal(declined.interrupted, true);
});

test('agy fold: a notice that wakes agy stays out; work after it folds on its own, a notice during the work folds with it', () => {
  const messages = read('background-manage.transcript.jsonl');
  const reply = replyTo(messages, 'mtest');
  assert.equal(reply.processes?.length, 2);
  const shown = layout(reply);
  assert.deepEqual(shown.map(part => typeof part === 'object' && !Array.isArray(part) ? 'process' : part),
    ['process', 'Waiting.', shown[2], 'process', 'Killed.']);
  assert.match(String(shown[2]), /^notice: /);
  assert.equal(answerText(reply), 'Waiting.\n\nKilled.');
});

test('agy fold: the overview counts the tool calls (not the thinking) and the time from the first step to the answer', () => {
  const messages = read('steps-turn.transcript.jsonl');
  const folded = messages.filter(message => message.processes);
  assert.ok(folded.length >= 1);
  for (const message of folded) {
    const [process] = replyParts(message, true).filter(part => part.kind === 'process');
    assert.ok(process && process.kind === 'process');
    const summary = processSummary(process);
    const tools = message.tools.filter(tool => !tool.thought && tool.textOffset !== null
      && tool.textOffset! <= message.processes![0].to.textOffset).length;
    assert.ok(summary.tools > 0 && summary.tools <= tools, `${summary.tools} of ${tools}`);
    assert.ok(summary.durationMs !== undefined && summary.durationMs >= 0);
  }
});

/** Turns written as agy writes them: keeping its step list only (update_steps) is no work, so nothing folds; with other
 * work it folds with that work and is not counted. */
function stepLists() {
  const lines: string[] = [];
  let index = 0;
  const at = () => new Date(Date.UTC(2026, 11, 10, 2, 0, lines.length * 3)).toISOString().replace('.000Z', 'Z');
  const steps = (status: string) => ({ name: 'update_steps', args: { steps: JSON.stringify([{ title: 'One', status }, { title: 'Two', status: 'pending' }]) } });
  const read = { name: 'read_file', args: { Path: '"/home/user/project/notes.txt"' } };
  const push = (type: string, status: string, body: object) => lines.push(JSON.stringify({ step_index: index++, source: type === 'USER_INPUT' ? 'USER_EXPLICIT' : 'MODEL',
    type, status, created_at: at(), ...body }));
  const prompt = (text: string) => push('USER_INPUT', 'DONE', { content: `<USER_REQUEST>\n${text}\n</USER_REQUEST>` });
  const reply = (content: string, calls?: object[]) => push('PLANNER_RESPONSE', 'DONE', { model: 'gemini-fake', content, ...(calls && { tool_calls: calls }) });
  const result = () => push('GENERIC', 'DONE', { content: 'Created At: 2026-12-10T10:00:00+08:00\nCompleted At: 2026-12-10T10:00:01+08:00\ndone' });
  prompt('STEPS only');
  reply('Planning the steps.', [steps('in_progress')]); result();
  reply('Plan ready.');
  prompt('STEPS and work');
  reply('Listing the steps.', [steps('in_progress')]); result();
  reply('Reading the notes.', [read]); result();
  reply('', [steps('done')]); result();
  reply('Notes read.');
  return lines.join('\n') + '\n';
}

test('agy fold: keeping the step list is no work: alone it folds nothing, with other work it folds along uncounted', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-fold-steps-')), path = join(dir, 'transcript.jsonl');
  try {
    writeFileSync(path, stepLists());
    const lines: TranscriptLine[] = [];
    let offset = 0;
    for (const text of readFileSync(path, 'utf8').split('\n')) { if (text) lines.push({ text, offset }); offset += Buffer.byteLength(text) + 1; }
    const display = new MessageDisplay(conversation);
    display.ingestJsonl(encode(translateLines(lines, { conversation, sessionId: conversation })), true, false);
    const messages = display.getMessages();
    const only = replyTo(messages, 'STEPS only');
    assert.equal(only.processes, undefined, 'as a reply with no tool call: no fold, the narration shows');
    assert.deepEqual(layout(only), ['Planning the steps.', ['TodoWrite'], 'Plan ready.']);
    const work = replyTo(messages, 'STEPS and work');
    assert.deepEqual(layout(work), [{ process: ['Listing the steps.', ['TodoWrite'], 'Reading the notes.', ['Read', 'TodoWrite']] }, 'Notes read.']);
    const [fold] = replyParts(work, true).filter(part => part.kind === 'process');
    const summary = fold.kind === 'process' && processSummary(fold);
    assert.ok(summary);
    assert.deepEqual([summary.tools, summary.questions, summary.labels], [1, 0, ['读取 1 个文件']]);
    // The rail's scan opens each the same way: the narration of the first, the answer of the second.
    const out = execFileSync('sh', ['-c', agyTurnIndexScript(quoteShell(path), { before: statSync(path).size, inode: String(statSync(path).ino) }, lines.at(-1)!.offset)]).toString('utf8');
    const scanned = parseAgyTurnIndex(out.slice(3), { conversation, sessionId: conversation }).entries.map(entry => entry.reply);
    assert.deepEqual(scanned, ['Planning the steps.', 'Notes read.']);
    assert.deepEqual(railTurns(messages, { entries: [] }).turns.map(turn => turn.reply), ['Planning the steps. Plan ready.', 'Notes read.']);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('agy fold: a subagent conversation folds its work too', () => {
  const messages = read('basic.transcript.jsonl', 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee');
  assert.ok(messages.some(message => message.processes?.length));
});

/** Messages without their ids (a turn's number depends on the order its records were read in). */
const unnumbered = (messages: ChatMessage[]) => messages.map(({ id: _id, ...message }) => message);
/** Opens at record `cut` and reads older pages of `size` records (Controller), then all of it. */
function paged(all: JsonRecord[], cut: number, size: number) {
  const display = new MessageDisplay(conversation);
  display.ingestJsonl(encode(all.slice(cut)), true, cut > 0);
  for (let end = cut; end > 0;) {
    const start = Math.max(0, end - size);
    display.prependJsonl(encode(all.slice(start, end)), start > 0, true, true);
    end = start;
  }
  return unnumbered(display.getMessages());
}

test('agy fold: the same folds whether read at once, newest page first, or in live chunks', () => {
  for (const name of ['process.transcript.jsonl', 'basic.transcript.jsonl', 'background-manage.transcript.jsonl', 'timed.transcript.jsonl', 'steps-turn.transcript.jsonl']) {
    const all = records(name), whole = unnumbered(read(name));
    for (const cut of [1, Math.floor(all.length / 3), all.length - 3]) for (const size of [2, 7])
      assert.deepEqual(paged(all, cut, size), whole, `${name}: from record ${cut}, pages of ${size}`);
    const data = encode(all);
    for (const step of [53, 700, 4096]) {
      const live = new MessageDisplay(conversation);
      live.ingestJsonl(Buffer.alloc(0), true, false);
      for (let offset = 0; offset < data.length; offset += step) live.ingestJsonl(data.subarray(offset, offset + step));
      assert.deepEqual(unnumbered(live.getMessages()), whole, `${name}: reads of ${step} bytes`);
    }
  }
});

test('agy fold: the turn rail opens a folded reply with its answer', () => {
  const messages = read('basic.transcript.jsonl');
  const turns = railTurns(messages, { entries: [] }).turns;
  assert.equal(turns.find(turn => turn.prompt === 'TOOL_RUN cmd')?.reply, '命令跑完了。');
  assert.equal(turns.find(turn => turn.prompt === 'CHAIN reads')?.reply, '链式调用结束。');
  assert.equal(turns.find(turn => turn.prompt === 'HOLD then stop')?.reply, '开始一个很慢的回复……');
});

/** Every Claude Code transcript among the fixtures (all but Antigravity's). */
function claudeFixtures(dir = new URL('./fixtures/', import.meta.url)): URL[] {
  return readdirSync(dir).flatMap(name => {
    const url = new URL(name, dir);
    if (statSync(url).isDirectory()) return name === 'agy' ? [] : claudeFixtures(new URL(`${name}/`, dir));
    return name.endsWith('.jsonl') ? [url] : [];
  });
}

test('agy fold: Claude Code replies are untouched (no process, no fold, the same text to copy, quote and open the rail)', () => {
  const files = claudeFixtures();
  assert.ok(files.length > 30, `${files.length} Claude Code transcripts`);
  for (const file of files) {
    const text = readFileSync(file, 'utf8');
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      let record: JsonRecord;
      try { record = JSON.parse(line); } catch { continue; }
      if (record && typeof record === 'object') assert.equal(recordRow(record).agyStep, undefined);
    }
    const display = new MessageDisplay('claude-fixture');
    display.ingestJsonl(text, true, false);
    for (const message of display.getMessages()) {
      assert.equal('processes' in message, false, `${file.pathname}: ${message.id}`);
      assert.equal(answerText(message), message.text);
      assert.ok(!replyParts(message, true).some(part => part.kind === 'process'));
    }
  }
  // A Claude Code turn shaped like agy's (a tool call, its result, a closing answer) has no fold either.
  const at = (n: number) => `2026-12-10T10:00:0${n}.000Z`;
  const turn = [
    { type: 'user', uuid: 'u1', parentUuid: null, sessionId: 'S', timestamp: at(0), promptSource: 'typed', message: { role: 'user', content: 'run it' } },
    { type: 'assistant', uuid: 'a1', parentUuid: 'u1', sessionId: 'S', timestamp: at(1), message: { id: 'm1', role: 'assistant', stop_reason: 'tool_use',
      content: [{ type: 'text', text: 'Running.' }, { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'echo hi' } }] } },
    { type: 'user', uuid: 'r1', parentUuid: 'a1', sessionId: 'S', timestamp: at(2), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'hi' }] } },
    { type: 'assistant', uuid: 'a2', parentUuid: 'r1', sessionId: 'S', timestamp: at(3), message: { id: 'm2', role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: 'Done.' }] } },
    { type: 'system', subtype: 'turn_duration', uuid: 'd1', parentUuid: 'a2', sessionId: 'S', timestamp: at(4), durationMs: 4000 },
  ];
  const display = new MessageDisplay('S');
  display.ingestJsonl(encode(turn), true, false);
  const reply = display.getMessages()[1];
  assert.equal(reply.processes, undefined);
  assert.deepEqual(layout(reply), ['Running.', ['Bash'], 'Done.']);
});
