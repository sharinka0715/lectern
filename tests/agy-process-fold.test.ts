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
import { replyParts, processSummary, toolActivity, type ReplyPart } from '../src/renderer/reply-activities';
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

test('a large activity group fits in the summary without expanding it as function arguments', () => {
  const tool = (name: string) => ({ id: name, name, input: '{}', result: 'ok' });
  const command = toolActivity(tool('Bash'));
  const rows = Array(180_000).fill(command);
  rows.push(toolActivity(tool('TodoWrite')), toolActivity({ ...tool('thinking'), thought: {} }));
  const from = { textOffset: 0, toolsBefore: 0, notificationsBefore: 0 };
  const summary = processSummary({
    kind: 'process', key: 'large', index: 0, process: { from, to: { ...from, toolsBefore: rows.length + 1 } },
    parts: [{ kind: 'activities', key: 'body', offset: 0, rows },
      { kind: 'question', key: 'ask', tool: tool('AskUserQuestion') }],
  });
  assert.equal(summary.tools, 180_000);
  assert.equal(summary.questions, 1);
  assert.equal(summary.pending, 0);
});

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
  // /goal: continuations before completion stay in the single process fold; only the final reply that ends the goal sits outside.
  const goal = layout(replyTo(messages, '/goal GOALTOOL'));
  assert.deepEqual(goal.map(part => typeof part === 'object' && !Array.isArray(part) ? part : String(part).replace(/^notice: .*/u, 'notice')),
    [{ process: ['Goal step one.', ['Bash'], 'Not there yet.', 'notice: Goal not yet met: GOALTOOL finish', 'Goal step two.', ['Bash']] }, 'Goal reached.', 'notice']);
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

test('agy fold: waiting on a running background task never folds prematurely; folds once all non-daemon background work finishes', () => {
  // In background-manage.transcript.jsonl, task-2 (Slow counter) is still running at both "Waiting." and "Killed.".
  const messages = read('background-manage.transcript.jsonl');
  const reply = replyTo(messages, 'mtest');
  assert.equal(reply.processes, undefined, 'do not fold while a non-daemon background command from this turn is still running');
  const shown = layout(reply);
  assert.ok(shown.some(part => String(part).startsWith('notice: ')));
  assert.equal(answerText(reply), reply.text);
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

test('agy fold: schedule timer, background command, and subagent waits only fold after work finishes; daemons fold immediately', () => {
  const mk = () => {
    const raw: string[] = [];
    let idx = 0, sec = 0;
    const at = () => new Date(Date.UTC(2026, 11, 27, 3, 0, sec += 5)).toISOString().replace('.000Z', 'Z');
    const push = (type: string, status: string, body: object) => {
      raw.push(JSON.stringify({ step_index: idx++, source: type === 'USER_INPUT' ? 'USER_EXPLICIT' : type === 'SYSTEM_MESSAGE' ? 'SYSTEM' : 'MODEL',
        type, status, created_at: at(), ...body }));
    };
    const toLines = (): TranscriptLine[] => { let off = 0; return raw.map(text => { const l = { text, offset: off }; off += Buffer.byteLength(text) + 1; return l; }); };
    const show = () => {
      const d = new MessageDisplay(conversation);
      d.ingestJsonl(encode(translateLines(toLines(), { conversation, sessionId: conversation })), true, false);
      return d.getMessages();
    };
    return { push, show };
  };
  // 1) Schedule timer wait -> fire -> second wait -> fire -> final reply (mirrors CI polling turn)
  const s = mk();
  s.push('USER_INPUT', 'DONE', { content: '<USER_REQUEST>\npush and watch CI\n</USER_REQUEST>' });
  s.push('PLANNER_RESPONSE', 'DONE', { content: '', tool_calls: [{ name: 'run_command', args: { CommandLine: '"git push"' } }, { name: 'schedule', args: { DurationSeconds: 300, Prompt: '"check CI"' } }] });
  s.push('GENERIC', 'DONE', { content: 'Created At: 2026-12-27T11:00:05+08:00\nCompleted At: 2026-12-27T11:00:06+08:00\npushed' });
  s.push('GENERIC', 'RUNNING', { content: `Created At: 2026-12-27T11:00:06+08:00\nTool is running as a background task with task id: ${conversation}/task-3` });
  s.push('PLANNER_RESPONSE', 'DONE', { content: 'Pushed, checking CI in 5m.' });
  assert.equal(s.show().at(-1)!.processes, undefined, 'waiting on timer: must NOT fold yet');
  s.push('SYSTEM_MESSAGE', 'DONE', { content: `<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-27T03:05:00Z sender=${conversation}/task-3 priority=HIGH content=check CI\n</SYSTEM_MESSAGE>` });
  assert.equal(s.show().at(-1)!.processes, undefined, 'timer fired, waking agent: must NOT fold');
  s.push('PLANNER_RESPONSE', 'DONE', { content: '', tool_calls: [{ name: 'run_command', args: { CommandLine: '"gh run view"' } }] });
  s.push('GENERIC', 'DONE', { content: 'Created At: 2026-12-27T11:05:05+08:00\nCompleted At: 2026-12-27T11:05:06+08:00\n9/9 passed' });
  s.push('PLANNER_RESPONSE', 'DONE', { content: 'CI all green (9/9)!' });
  const done = s.show().at(-1)!;
  assert.equal(done.processes?.length, 1, 'folds once naturally ended waiting for user');
  assert.equal(answerText(done), 'CI all green (9/9)!');
  // 2) Intentional daemon (IsDaemon: true) folds immediately once reply ends
  const dm = mk();
  dm.push('USER_INPUT', 'DONE', { content: '<USER_REQUEST>\nstart dev server\n</USER_REQUEST>' });
  dm.push('PLANNER_RESPONSE', 'DONE', { content: '', tool_calls: [{ name: 'run_command', args: { CommandLine: '"npm run dev"', IsDaemon: true } }] });
  dm.push('GENERIC', 'RUNNING', { content: `Created At: 2026-12-27T11:00:05+08:00\nTool is running as a background task with task id: ${conversation}/task-2` });
  dm.push('PLANNER_RESPONSE', 'DONE', { content: 'Server running at 127.0.0.1:3000.' });
  assert.equal(dm.show().at(-1)!.processes?.length, 1, 'daemon command does not block natural turn folding');
});

test('agy fold & interrupt: subagent wait, preempted turn, and self-canceled tool recovery vs genuine Esc', () => {
  const mk = () => {
    const raw: string[] = [];
    let idx = 0, sec = 0;
    const at = () => new Date(Date.UTC(2026, 11, 27, 4, 0, sec += 5)).toISOString().replace('.000Z', 'Z');
    const push = (type: string, status: string, body: object) => {
      raw.push(JSON.stringify({ step_index: idx++, source: type === 'USER_INPUT' ? 'USER_EXPLICIT' : type === 'SYSTEM_MESSAGE' ? 'SYSTEM' : 'MODEL',
        type, status, created_at: at(), ...body }));
    };
    const toLines = (): TranscriptLine[] => { let off = 0; return raw.map(text => { const l = { text, offset: off }; off += Buffer.byteLength(text) + 1; return l; }); };
    const show = () => {
      const d = new MessageDisplay(conversation);
      d.ingestJsonl(encode(translateLines(toLines(), { conversation, sessionId: conversation })), true, false);
      return d.getMessages();
    };
    return { push, show };
  };
  // 1) Subagent wait: not folded while running; folds once subagent goes idle and final reply arrives
  const sub = mk(), agentId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  sub.push('USER_INPUT', 'DONE', { content: '<USER_REQUEST>\nresearch it\n</USER_REQUEST>' });
  sub.push('PLANNER_RESPONSE', 'DONE', { content: '', tool_calls: [{ name: 'invoke_subagent', args: { Role: '"Researcher"', TypeName: '"research"', Prompt: '"check"' } }] });
  sub.push('GENERIC', 'DONE', { content: `Created At: 2026-12-27T12:00:05+08:00\nCompleted At: 2026-12-27T12:00:06+08:00\nCreated the following subagent:\n{"conversationId":"${agentId}"}` });
  sub.push('PLANNER_RESPONSE', 'DONE', { content: 'Subagent started, waiting.' });
  assert.equal(sub.show().at(-1)!.processes, undefined, 'waiting on running subagent: must NOT fold');
  sub.push('SYSTEM_MESSAGE', 'DONE', { content: `<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-27T04:01:00Z sender=system priority=HIGH content=Subagent ${agentId} has gone idle. This was the subagent's most recent response: Found it.\n</SYSTEM_MESSAGE>` });
  sub.push('PLANNER_RESPONSE', 'DONE', { content: 'Final summary: Found it.' });
  assert.equal(sub.show().at(-1)!.processes?.length, 1);
  assert.equal(answerText(sub.show().at(-1)!), 'Final summary: Found it.');
  // 2) Turn 1 waiting on bg command preempted by user Turn 2: Turn 1 stays unfolded even after task ends in Turn 2; Turn 2 folds
  const pre = mk();
  pre.push('USER_INPUT', 'DONE', { content: '<USER_REQUEST>\nstart long job\n</USER_REQUEST>' });
  pre.push('PLANNER_RESPONSE', 'DONE', { content: '', tool_calls: [{ name: 'run_command', args: { CommandLine: '"sleep 60"' } }] });
  pre.push('GENERIC', 'RUNNING', { content: `Created At: 2026-12-27T12:00:05+08:00\nTool is running as a background task with task id: ${conversation}/task-2` });
  pre.push('PLANNER_RESPONSE', 'DONE', { content: 'Job running in background.' });
  pre.push('USER_INPUT', 'DONE', { content: '<USER_REQUEST>\nquick read meanwhile\n</USER_REQUEST>' });
  pre.push('SYSTEM_MESSAGE', 'DONE', { content: `<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-27T04:02:00Z sender=${conversation}/task-2 priority=HIGH content=Task id "${conversation}/task-2" finished with result:\nDuration: 60s\nCommand exited with code 0.\n</SYSTEM_MESSAGE>` });
  pre.push('PLANNER_RESPONSE', 'DONE', { content: '', tool_calls: [{ name: 'read_file', args: { Path: '"/tmp/a.txt"' } }] });
  pre.push('GENERIC', 'DONE', { content: 'Created At: 2026-12-27T12:02:05+08:00\nCompleted At: 2026-12-27T12:02:06+08:00\nok' });
  pre.push('PLANNER_RESPONSE', 'DONE', { content: 'Read complete.' });
  const preMsgs = pre.show();
  assert.equal(replyTo(preMsgs, 'start long job').processes, undefined, 'preempted waiting turn stays unfolded');
  assert.equal(replyTo(preMsgs, 'quick read meanwhile').processes?.length, 1, 'independent second turn folds cleanly');
  // 3) Single self-canceled tool (GENERIC CANCELED) followed by continuing work clears false "已中断"
  const rec = mk();
  rec.push('USER_INPUT', 'DONE', { content: '<USER_REQUEST>\ncleanup and finish\n</USER_REQUEST>' });
  rec.push('PLANNER_RESPONSE', 'DONE', { content: '', tool_calls: [{ name: 'run_command', args: { CommandLine: '"pkill -f probe"' } }] });
  rec.push('GENERIC', 'CANCELED', { content: 'Created At: 2026-12-27T12:00:05+08:00\nCompleted At: 2026-12-27T12:00:08+08:00\nStep was canceled' });
  assert.equal(rec.show().at(-1)!.interrupted, true, 'genuine Esc right after canceled tool shows interrupted');
  assert.equal(rec.show().at(-1)!.timing?.stopped, true);
  rec.push('PLANNER_RESPONSE', 'DONE', { content: 'Continuing after canceled command.', tool_calls: [{ name: 'read_file', args: { Path: '"/tmp/b.txt"' } }] });
  assert.equal(rec.show().at(-1)!.interrupted, undefined, 'continuing model reply clears stale interrupted state');
  assert.equal(rec.show().at(-1)!.timing, undefined, 'stale stopped timestamp is cleared while still working');
  rec.push('GENERIC', 'DONE', { content: 'Created At: 2026-12-27T12:00:15+08:00\nCompleted At: 2026-12-27T12:00:16+08:00\ndata' });
  rec.push('PLANNER_RESPONSE', 'DONE', { content: 'All finished.' });
  const recovered = rec.show().at(-1)!;
  assert.equal(recovered.interrupted, undefined);
  assert.equal(recovered.processes?.length, 1);
});

test('agy fold: multi-episode background & cron interleaving keeps substantive replies visible and absorbs waiting bridges', () => {
  const mk = () => {
    const raw: string[] = [];
    let idx = 0, sec = 0;
    const at = (advance = 5) => new Date(Date.UTC(2026, 11, 27, 5, 0, sec += advance)).toISOString().replace('.000Z', 'Z');
    const push = (type: string, status: string, body: object, createdAt?: string) => {
      raw.push(JSON.stringify({ step_index: idx++, source: type === 'USER_INPUT' ? 'USER_EXPLICIT' : type === 'SYSTEM_MESSAGE' ? 'SYSTEM' : 'MODEL',
        type, status, created_at: createdAt ?? at(), ...body }));
    };
    const toLines = (): TranscriptLine[] => { let off = 0; return raw.map(text => { const l = { text, offset: off }; off += Buffer.byteLength(text) + 1; return l; }); };
    const show = () => {
      const d = new MessageDisplay(conversation);
      d.ingestJsonl(encode(translateLines(toLines(), { conversation, sessionId: conversation })), true, false);
      return d.getMessages();
    };
    return { push, show, toLines };
  };
  // 1) Substantive submission report while non-daemon monitor runs -> monitor finishes -> short waiting bridge -> final report
  const m = mk();
  m.push('USER_INPUT', 'DONE', { content: '<USER_REQUEST>\nsubmit stage 1\n</USER_REQUEST>' });
  m.push('PLANNER_RESPONSE', 'DONE', { content: '', tool_calls: [{ name: 'run_command', args: { CommandLine: '"submit_job.sh"' } }, { name: 'run_command', args: { CommandLine: '"watch_job.py"' } }] });
  m.push('GENERIC', 'DONE', { content: 'Created At: 2026-12-27T13:00:05+08:00\nCompleted At: 2026-12-27T13:00:06+08:00\nsubmitted' });
  m.push('GENERIC', 'RUNNING', { content: `Created At: 2026-12-27T13:00:06+08:00\nTool is running as a background task with task id: ${conversation}/task-3` });
  m.push('PLANNER_RESPONSE', 'DONE', { content: 'Stage 1 submitted and monitor attached:\n\n- Job ID: `job-123`\n- Nodes: 20 CPU nodes' });
  assert.equal(m.show().at(-1)!.processes?.length, 1, 'substantive deliverable folds immediately even while non-daemon monitor runs');
  m.push('SYSTEM_MESSAGE', 'DONE', { content: `<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-27T05:20:00Z sender=${conversation}/task-3 priority=HIGH content=Task id "${conversation}/task-3" finished with result:\nDuration: 20m\nCommand exited with code 0.\n</SYSTEM_MESSAGE>` });
  m.push('PLANNER_RESPONSE', 'DONE', { content: '', tool_calls: [{ name: 'run_command', args: { CommandLine: '"verify_output.py"' } }] });
  m.push('GENERIC', 'RUNNING', { content: `Created At: 2026-12-27T13:20:05+08:00\nTool is running as a background task with task id: ${conversation}/task-7` });
  m.push('PLANNER_RESPONSE', 'DONE', { content: 'Running output verification, will report shortly.' });
  const mid = m.show().at(-1)!;
  assert.equal(mid.processes?.length, 1, 'first substantive report stays folded while trailing waiting bridge stays unfolded');
  m.push('SYSTEM_MESSAGE', 'DONE', { content: `<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-27T05:20:20Z sender=${conversation}/task-7 priority=HIGH content=Task id "${conversation}/task-7" finished with result:\nDuration: 15s\nCommand exited with code 0.\n</SYSTEM_MESSAGE>` });
  m.push('PLANNER_RESPONSE', 'DONE', { content: 'Stage 1 passed all checks:\n\n- Total rows: 54,000\n- Corrupted images: 0' });
  const end = m.show().at(-1)!;
  assert.equal(end.processes?.length, 2, 'both episodes fold independently; short waiting bridge absorbed into episode 2');
  assert.match(answerText(end), /Stage 1 submitted and monitor attached/);
  assert.match(answerText(end), /Stage 1 passed all checks/);
  assert.doesNotMatch(answerText(end), /Running output verification/);

  // 2) Direct user answer followed later by recurring cron wakeup + bg patrol (plus same-second completion notice)
  const cr = mk();
  cr.push('USER_INPUT', 'DONE', { content: '<USER_REQUEST>\nsetup patrol\n</USER_REQUEST>' });
  cr.push('PLANNER_RESPONSE', 'DONE', { content: '', tool_calls: [{ name: 'schedule', args: { CronExpression: '"*/8 * * * *"', Prompt: '"patrol GPUs"' } }] });
  cr.push('GENERIC', 'RUNNING', { content: `Created At: 2026-12-27T13:00:05+08:00\nTool is running as a background task with task id: ${conversation}/task-2` });
  cr.push('PLANNER_RESPONSE', 'DONE', { content: 'Recurring 8-minute GPU patrol armed.' });
  cr.push('USER_INPUT', 'DONE', { content: '<USER_REQUEST>\nhow long until done?\n</USER_REQUEST>' });
  cr.push('PLANNER_RESPONSE', 'DONE', { content: '', tool_calls: [{ name: 'read_file', args: { Path: '"/tmp/eta.txt"' } }] });
  cr.push('GENERIC', 'DONE', { content: 'Created At: 2026-12-27T13:01:05+08:00\nCompleted At: 2026-12-27T13:01:06+08:00\n20m' });
  cr.push('PLANNER_RESPONSE', 'DONE', { content: 'About 20 minutes remaining.' });
  cr.push('SYSTEM_MESSAGE', 'DONE', { content: `<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-27T05:08:00Z sender=${conversation}/task-2 priority=HIGH content=patrol GPUs\n</SYSTEM_MESSAGE>` });
  cr.push('PLANNER_RESPONSE', 'DONE', { content: '', tool_calls: [{ name: 'run_command', args: { CommandLine: '"gpu_watch.py"' } }] });
  cr.push('GENERIC', 'RUNNING', { content: `Created At: 2026-12-27T13:08:05+08:00\nTool is running as a background task with task id: ${conversation}/task-10` });
  cr.push('PLANNER_RESPONSE', 'DONE', { content: 'gpu_watch.py running in background, waiting for results.' });
  // Same-second completion notice and follow-up answer
  const sameSec = '2026-12-27T05:08:45Z';
  cr.push('SYSTEM_MESSAGE', 'DONE', { content: `<SYSTEM_MESSAGE>\n[Message] timestamp=${sameSec} sender=${conversation}/task-10 priority=HIGH content=Task id "${conversation}/task-10" finished with result:\nDuration: 40s\nCommand exited with code 0.\n</SYSTEM_MESSAGE>` }, sameSec);
  cr.push('PLANNER_RESPONSE', 'DONE', { content: 'Patrol all green (0 alerts).' }, sameSec);
  cr.push('SYSTEM_MESSAGE', 'DONE', { content: `<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-27T05:16:00Z sender=${conversation}/task-2 priority=HIGH content=patrol GPUs\n</SYSTEM_MESSAGE>` }, '2026-12-27T05:16:00Z');
  cr.push('PLANNER_RESPONSE', 'DONE', { content: '', tool_calls: [{ name: 'read_file', args: { Path: '"/tmp/status.txt"' } }] }, '2026-12-27T05:16:05Z');
  cr.push('GENERIC', 'DONE', { content: 'Created At: 2026-12-27T13:16:05+08:00\nCompleted At: 2026-12-27T13:16:06+08:00\nok' }, '2026-12-27T05:16:06Z');
  cr.push('PLANNER_RESPONSE', 'DONE', { content: '13:16 patrol healthy.' }, '2026-12-27T05:16:10Z');
  const crMsgs = cr.show();
  assert.equal(replyTo(crMsgs, 'setup patrol').processes?.length, 1, 'recurring cron does not block folding its setup episode');
  const eta = replyTo(crMsgs, 'how long until done?');
  assert.equal(eta.processes?.length, 3, 'user ETA answer + two patrol episodes each fold independently');
  assert.match(answerText(eta), /About 20 minutes remaining\./);
  assert.match(answerText(eta), /Patrol all green \(0 alerts\)\./);
  assert.match(answerText(eta), /13:16 patrol healthy\./);
  assert.doesNotMatch(answerText(eta), /gpu_watch\.py running in background/);

  // 3) Unrelated earlier-turn bg command finishing right after a short direct user answer never swallows the user answer
  const unrel = mk();
  unrel.push('USER_INPUT', 'DONE', { content: '<USER_REQUEST>\nstart build\n</USER_REQUEST>' });
  unrel.push('PLANNER_RESPONSE', 'DONE', { content: '', tool_calls: [{ name: 'run_command', args: { CommandLine: '"make all"' } }] });
  unrel.push('GENERIC', 'RUNNING', { content: `Created At: 2026-12-27T13:00:05+08:00\nTool is running as a background task with task id: ${conversation}/task-2` });
  unrel.push('PLANNER_RESPONSE', 'DONE', { content: 'Build running.' });
  unrel.push('USER_INPUT', 'DONE', { content: '<USER_REQUEST>\nwhat port?\n</USER_REQUEST>' });
  unrel.push('PLANNER_RESPONSE', 'DONE', { content: '', tool_calls: [{ name: 'read_file', args: { Path: '"/tmp/cfg.json"' } }] });
  unrel.push('GENERIC', 'DONE', { content: 'Created At: 2026-12-27T13:01:05+08:00\nCompleted At: 2026-12-27T13:01:06+08:00\n8080' });
  unrel.push('PLANNER_RESPONSE', 'DONE', { content: 'Port is 8080.' });
  unrel.push('SYSTEM_MESSAGE', 'DONE', { content: `<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-27T05:01:15Z sender=${conversation}/task-2 priority=HIGH content=Task id "${conversation}/task-2" finished with result:\nDuration: 70s\nCommand exited with code 0.\n</SYSTEM_MESSAGE>` });
  unrel.push('PLANNER_RESPONSE', 'DONE', { content: 'Earlier build succeeded.' });
  const portReply = replyTo(unrel.show(), 'what port?');
  assert.equal(portReply.processes?.length, 1);
  assert.equal(answerText(portReply), 'Port is 8080.\n\nEarlier build succeeded.');
});
