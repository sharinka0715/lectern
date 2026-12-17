// Codex CLI's commands, waits and subagents as Lectern's activity (src/codex/transcript.ts, src/codex/activity.ts). The
// `activity` fixture is one real Codex CLI 0.177.3 TUI session in code mode (sandbox + scripts/codex-matrix fake; generator
// scratch/codex/impl/activity-probe/gen-activity.mjs, sanitize.py): a foreground command, two in one cell, a command left
// in the background whose session the script printed and one whose it did not, a cell stopped with Esc (its command
// ends later), clock.sleep, two `!` commands, a background subagent that ends while the parent is idle (its answer comes
// with the next turn), one the parent waits for, one it interrupts, update_plan, and /stop. `activity-classic` uses
// function tools: exec_command in front and in the background, multi_agent_v1 subagents waited for and not.
import test from 'node:test';
import assert from 'node:assert/strict';
import { MessageDisplay } from '../src/core/message-display';
import { SessionActivityStore } from '../src/core/session-activity';
import { liveShells, type SessionActivity } from '../src/shared/activity';
import type { JsonRecord } from '../src/core/jsonl';
import { CodexTopology, translateLines } from '../src/codex/transcript';
import { cellCommands, commandCardId, commandSessions, sessionIdsOf, wallTimeMs } from '../src/codex/activity';
import { encode, fixtures, lineageOf, linesOf, project, readAll } from './helpers/codex-fixtures';
import { processSummary, replyParts, toolActivity } from '../src/renderer/reply-activities';
import { taskPlacement } from '../src/renderer/turn-tasks';
import { CLI_DISPLAY } from '../src/renderer/agents';

const scenario = (name: string) => {
  const files = fixtures(name), root = files.find(file => file.meta.threadSource !== 'subagent')!;
  const records = readAll(files, root);
  return { files, root, records, messages: project(records, root.meta.id) };
};
const activityOf = (records: JsonRecord[], sessionId: string, live = true) => {
  const store = new SessionActivityStore(sessionId);
  store.ingest(records);
  return store.snapshot(live);
};
const code = scenario('activity'), classic = scenario('activity-classic');
const replies = code.messages.filter(message => message.role === 'assistant');
const reply = (text: string) => replies.find(message => message.text.includes(text))!;
const input = (tool: { input: string }) => JSON.parse(tool.input);

test('codex activity: a command shows from its cell on and gets its item’s output; two in one cell are two cards', () => {
  const front = reply('Front done.').tools.filter(tool => tool.name === 'Bash');
  assert.deepEqual(front.map(tool => [input(tool), tool.result]), [[{ command: 'for i in 1 2 3; do echo fg-$i; sleep 0.5; done' }, 'fg-1\nfg-2\nfg-3\n']]);
  assert.match(front[0].id, /^cxcmd-[0-9a-f]{16}$/);
  const two = reply('Two done.').tools.filter(tool => tool.name === 'Bash');
  assert.deepEqual(two.map(tool => [input(tool).command, tool.result]), [['echo one', 'one\n'], ['sleep 1; echo two', 'two\n']]);
  // No card of the script itself (it calls tools), and the commentary before it folds with it.
  assert.ok(!replies.some(message => message.tools.some(tool => tool.name === 'exec')));
  assert.equal(reply('Front done.').processes?.length, 1);
});

test('codex activity: a running command, read before its item, is a live foreground card with its command and start', () => {
  const lines = linesOf(code.root.bytes), cell = lines.findIndex(line => line.text.includes('"call_id":"cx_fg_0_0"') && line.text.includes('custom_tool_call"'));
  const { parts } = lineageOf(code.files, code.root);
  const records = translateLines(lines.slice(0, cell + 1), parts[0].context, new CodexTopology());
  const shells = liveShells(activityOf(records, code.root.meta.id));
  assert.equal(shells.size, 1);
  const [shell] = [...shells.values()];
  assert.equal(shell.command, 'for i in 1 2 3; do echo fg-$i; sleep 0.5; done');
  assert.equal(shell.cwd, '/home/user/project');
  assert.equal(shell.startedAt, JSON.parse(lines[cell].text).timestamp);
  // A wait is a Sleep card while it sleeps (its item comes when it ends).
  const nap = lines.findIndex(line => line.text.includes('"name":"sleep"'));
  const napping = project(translateLines(lines.slice(0, nap + 1), parts[0].context, new CodexTopology()), code.root.meta.id);
  const sleep = napping.flatMap(message => message.tools).find(tool => tool.name === 'Sleep')!;
  assert.deepEqual([input(sleep), sleep.result], [{ duration_ms: 1500 }, undefined]);
  assert.deepEqual([input(reply('Napped.').tools[0]), reply('Napped.').tools[0].result], [{ duration_ms: 1500 }, 'Slept 1.5 s']);
});

test('codex activity: commands left running are background terminals until their late items end them', () => {
  const activity = activityOf(code.records, code.root.meta.id);
  const shell = (command: string) => activity.find(item => item.kind === 'shell' && item.command === command)!;
  // The script printed exec_command's result: its session id; the item's process_id later is the same.
  const ticks = shell('for i in 1 2 3 4; do echo tick-$i; sleep 1; done');
  assert.deepEqual([ticks.background, ticks.taskId, ticks.status, ticks.summary], [true, '44278', 'completed', 'tick-1\ntick-2\ntick-3\ntick-4']);
  assert.deepEqual(input(reply('Left running.').tools[0]), { command: 'for i in 1 2 3 4; do echo tick-$i; sleep 1; done', run_in_background: true });
  // It did not: the cell ran past the command's yield. Its end (another turn) finds the card by its turn and text.
  const quiet = shell('sleep 3; echo quiet-done');
  assert.deepEqual([quiet.background, quiet.taskId, quiet.status, quiet.summary], [true, '57167', 'completed', 'quiet-done']);
  // Esc stopped the cell; its command went on and ended after the turn.
  const cut = shell('sleep 4; echo late-done');
  assert.deepEqual([cut.background, cut.status, cut.summary], [true, 'completed', 'late-done']);
  assert.equal(reply('Running something long.').interrupted, true);
  // /stop ends it with SIGTERM: stopped, not failed.
  const long = shell('sleep 60; echo never');
  assert.deepEqual([long.background, long.status], [true, 'stopped']);
  assert.match(reply('Long left.').taskNotifications?.[0]?.text ?? '', /^Background command "sleep 60; echo never" was stopped \(exit code 143\)/);
  // Foreground ones are no tasks of their own.
  assert.equal(shell('echo one').background, undefined);
  assert.ok(!activity.some(item => item.status === 'running'));
});

test('codex activity: a background command its cell did not print the id of is named by Codex\'s command_sessions note while it runs', () => {
  // Read up to the end of its turn (its item, the end, comes after): running in the background, with the session id the
  // note after its cell named (the turn's first note named only an older one), so the task column reads it by that.
  const lines = linesOf(code.root.bytes), end = lines.findIndex(line => line.text.includes('"last_agent_message":"Quiet left."'));
  const { parts } = lineageOf(code.files, code.root);
  const records = translateLines(lines.slice(0, end + 1), parts[0].context, new CodexTopology());
  const quiet = activityOf(records, code.root.meta.id).find(item => item.command === 'sleep 3; echo quiet-done')!;
  assert.deepEqual([quiet.background, quiet.taskId, quiet.status], [true, '57167', 'running']);
  // The same from that turn's start (a page from it), and with the cell output cut off before the note: no id yet.
  const start = lines.findIndex(line => line.text.includes('"type":"task_started"') && line.text.includes('01a269f2-2d72'));
  const page = translateLines(lines.slice(start, end + 1), parts[0].context, new CodexTopology());
  assert.equal(activityOf(page, code.root.meta.id).find(item => item.command === 'sleep 3; echo quiet-done')!.taskId, '57167');
  const note = lines.findIndex(line => line.text.includes('<command_sessions>running 57167'));
  const before = translateLines(lines.slice(start, note), parts[0].context, new CodexTopology());
  assert.deepEqual(activityOf(before, code.root.meta.id).filter(item => item.command === 'sleep 3; echo quiet-done').map(item => [item.background, item.taskId]), [[true, undefined]]);
});

test('codex activity: a command_sessions note names a command only when it is the one new id for the one unnamed command', () => {
  const sessions = (ordinal: number, body: string) => envelope(ordinal, 'response_item', { type: 'message', role: 'developer', content: [{ type: 'input_text', text: `<command_sessions>${body}</command_sessions>` }] });
  const quiet = (ordinal: number, call: string, command: string) => [cell(ordinal, call, `await tools.exec_command({cmd: ${JSON.stringify(command)}, yield_time_ms: 300});`),
    cellOutput(ordinal + 1, call, 'Script completed\nWall time 0.5 seconds\nOutput:\n')];
  const ids = (activity: SessionActivity[]) => activity.filter(item => item.kind === 'shell').map(item => [item.command, item.taskId ?? null]).sort((a, b) => String(a[0]).localeCompare(String(b[0])));
  // One after the other: each note names the newest (in use, exited and omitted ones parsed).
  assert.deepEqual(ids(synthetic([sessions(9, 'running 11'), ...quiet(10, 'c1', 'sleep 9; echo a'), sessions(12, 'running 11 22 (in use) | 3 omitted'),
    ...quiet(13, 'c2', 'sleep 9; echo b'), sessions(15, 'running 11 22 | exited; poll to collect 33')]).activity), [['sleep 9; echo a', '22'], ['sleep 9; echo b', '33']]);
  // An older one still running that this turn never named, or two unnamed at once: no id from the note.
  assert.deepEqual(ids(synthetic([...quiet(10, 'c1', 'sleep 9; echo a'), sessions(12, 'running 11 22')]).activity), [['sleep 9; echo a', null]]);
  assert.deepEqual(ids(synthetic([...quiet(10, 'c1', 'sleep 9; echo a'), ...quiet(12, 'c2', 'sleep 9; echo b'), sessions(14, 'running 22 33')]).activity),
    [['sleep 9; echo a', null], ['sleep 9; echo b', null]]);
  assert.deepEqual(commandSessions('<command_sessions>none</command_sessions>'), { running: [], exited: [] });
  assert.equal(commandSessions('no note'), undefined);
});

test('codex activity: `!` commands are shell turns with their output', () => {
  const shells = code.messages.filter(message => message.role === 'assistant' && message.shell);
  assert.deepEqual(shells.map(message => [message.shell?.command, message.shell?.stdout]), [['echo bang-ok', 'bang-ok\n'], ['echo line-a\necho line-b', 'line-a\nline-b\n']]);
  assert.ok(code.messages.some(message => message.role === 'user' && message.text === '! echo bang-ok'));
});

test('codex activity: subagents: a background one ends while the parent is idle, its answer comes with the next turn', () => {
  const agents = activityOf(code.records, code.root.meta.id).filter(item => item.kind === 'agent');
  const byTitle = (title: string) => agents.find(item => item.title === title)!;
  const child = (path: string) => code.files.find(file => file.meta.agentPath === path)!.meta.id;
  assert.deepEqual(agents.map(item => [item.title, item.status, item.background, item.taskId]),
    [['victim', 'stopped', true, child('/root/victim')], ['quick', 'completed', true, child('/root/quick')], ['helper', 'completed', true, child('/root/helper')]]);
  assert.deepEqual(reply('Spawned it.').taskNotifications?.map(entry => entry.text), ['Agent "/root/helper" completed']);
  assert.deepEqual(reply('[demo done]').taskNotifications?.map(entry => entry.text), ['Agent "/root/helper" finished\n\nChild result text.']);
  // Waited for: its answer is its end's result (one notice).
  assert.deepEqual(reply('The quick one is done.').taskNotifications?.map(entry => entry.text), ['Agent "/root/quick" completed\n\nQuick result.']);
  assert.equal(byTitle('quick').summary, 'Quick result.');
  assert.deepEqual(reply('Interrupted it.').taskNotifications?.map(entry => entry.text), ['Agent "/root/victim" was stopped']);
  assert.ok(!code.messages.some(message => message.peerMessages?.length));
});

test('codex activity: a subagent\'s answer in a later turn than its end names its thread when the listing knows its path', () => {
  // /root/helper ended while the parent was idle; its FINAL_ANSWER came with the next turn: a notice of its own.
  const helper = code.files.find(file => file.meta.agentPath === '/root/helper')!.meta.id, sessionId = code.root.meta.id;
  const { parts } = lineageOf(code.files, code.root);
  const asked: [string, string | undefined][] = [];
  const context = { ...parts[0].context, agentThread: (path: string, at?: string) => { asked.push([path, at]); return path === '/root/helper' ? helper : undefined; } };
  const records = translateLines(linesOf(code.root.bytes), context, new CodexTopology());
  const notice = project(records, sessionId).flatMap(message => message.taskNotifications ?? []).find(entry => entry.text.startsWith('Agent "/root/helper" finished'))!;
  assert.equal(notice.text, 'Agent "/root/helper" finished\n\nChild result text.');
  const content = (record: JsonRecord) => String((record.message as { content?: unknown } | undefined)?.content ?? '');
  assert.ok(records.some(record => content(record).includes(`<task-id>${helper}</task-id>`) && content(record).includes('Agent "/root/helper" finished</summary>')));
  assert.deepEqual(asked.map(([path]) => path), ['/root/helper']);
  assert.match(asked[0][1] ?? '', /^2026-12-12T11:10:28/);
  // Its card's result is the answer (without the thread it stayed "completed"), the same paged from that turn's start.
  assert.equal(activityOf(records, sessionId).find(item => item.taskId === helper)!.summary, 'Child result text.');
});

test('codex activity: a later answer finds its card by the spawn read before when the listing has no answer yet', () => {
  // A live read gets the answer's line before the subagent listing: the spawn's path and thread, read earlier, name it.
  // (Before, the notice had no task-id and the card no result for good: by chance of timing, codex-reads-e2e.)
  const helper = code.files.find(file => file.meta.agentPath === '/root/helper')!.meta.id, sessionId = code.root.meta.id;
  const { parts } = lineageOf(code.files, code.root);
  const context = { ...parts[0].context, agentThread: () => undefined };
  const topology = new CodexTopology(), lines = linesOf(code.root.bytes), cut = Math.floor(lines.length / 2);
  const records = [...translateLines(lines.slice(0, cut), context, topology), ...translateLines(lines.slice(cut), context, topology)];
  assert.equal(topology.agents.get('/root/helper'), helper.toLowerCase());
  assert.equal(activityOf(records, sessionId).find(item => item.taskId === helper)!.summary, 'Child result text.');
  assert.equal(activityOf(code.records, sessionId).find(item => item.taskId === helper)!.summary, 'Child result text.');
});

test("codex activity: a subagent's own conversation: its task first (encrypted: its name and that it is), then its work", () => {
  const helper = code.files.find(file => file.meta.agentPath === '/root/helper')!;
  const context = { ...lineageOf(code.files, helper).parts[0].context, sessionId: code.root.meta.id };
  const display = new MessageDisplay(code.root.meta.id, helper.meta.id);
  display.ingestJsonl(encode(translateLines(linesOf(helper.bytes), context, new CodexTopology())), true, false);
  const shown = display.getMessages();
  assert.equal(shown[0].role, 'user');
  assert.equal(shown[0].text, 'Do the slow task. cx:slowchild', "the fake's task is plain text");
  assert.deepEqual(shown.flatMap(message => message.tools).map(tool => [tool.name, input(tool).command, tool.result]), [['Bash', 'sleep 1; echo child-cmd', 'child-cmd\n']]);
  // A real model's task is ciphertext: the name, and that its content is encrypted.
  const sealed = helper.bytes.toString('utf8').replace('"encrypted_content":"Do the slow task. cx:slowchild"', `"encrypted_content":"${'gAAAAB'.padEnd(120, 'x9Z')}"`);
  const again = new MessageDisplay(code.root.meta.id, helper.meta.id);
  again.ingestJsonl(encode(translateLines(linesOf(Buffer.from(sealed)), context, new CodexTopology())), true, false);
  assert.equal(again.getMessages()[0].text, '〔子代理 /root/helper 的任务：任务内容已加密，Codex CLI 只保存了密文〕');
});

test('codex activity: function tools: exec_command in front and in the background; v1 subagents and their notifications', () => {
  const cards = classic.messages.flatMap(message => message.tools);
  const bash = cards.filter(tool => tool.name === 'Bash');
  assert.deepEqual(bash.map(tool => [tool.id, input(tool)]), [['cx_shfg_0_0', { command: 'sleep 1; echo cl-fg' }],
    ['cx_shbg_0_0', { command: 'for i in 1 2 3; do echo cl-$i; sleep 1; done', run_in_background: true }]]);
  const activity = activityOf(classic.records, classic.root.meta.id);
  const background = activity.find(item => item.id === 'cx_shbg_0_0')!;
  assert.deepEqual([background.background, background.status, background.summary], [true, 'completed', 'cl-1\ncl-2\ncl-3']);
  // v1: the nickname names the card; the end is `<subagent_notification>` (completed, with the answer).
  const agents = activity.filter(item => item.kind === 'agent');
  assert.deepEqual(agents.map(item => [item.status, item.summary]), [['completed', 'V1 child result.'], ['completed', 'Quick child result.']]);
  assert.ok(agents.every(item => /^[A-Z][a-z]+$/.test(item.title)), 'the nickname from spawn_agent’s output');
  assert.ok(classic.messages.some(message => message.taskNotifications?.some(entry => /completed\n\nV1 child result\.$/.test(entry.text))));
});

test('codex activity: the activity is the same however the rollout is read (one read, live chunks, pages from the end)', () => {
  for (const { files, root, records } of [code, classic]) {
    const { parts } = lineageOf(files, root), sessionId = root.meta.id;
    // Every read has the session's subagent listing, as the backend's (live reads and older pages alike): a later turn's
    // answer from a subagent then names its thread however the turn with its spawn was read.
    const part = { ...parts[0], context: { ...parts[0].context, agentThread: (path: string) => files.find(file => file.meta.agentPath === path)?.meta.id } };
    const expected = activityOf(translateLines(linesOf(part.file.bytes, 0, part.end), part.context, new CodexTopology()), sessionId);
    assert.deepEqual(strip(activityOf(records, sessionId)), strip(expected), 'the scenario read whole as the other tests read it');
    for (const size of [997, 4096, 65536]) {
      const display = new MessageDisplay(sessionId), topology = new CodexTopology();
      display.ingestJsonl(Buffer.alloc(0), true, false);
      let pending = Buffer.alloc(0), base = 0;
      for (let at = 0; at < part.end; at += size) {
        const data = Buffer.concat([pending, part.file.bytes.subarray(at, Math.min(part.end, at + size))]), lines = linesOf(data);
        const consumed = lines.length ? lines.at(-1)!.offset + Buffer.byteLength(lines.at(-1)!.text) + 1 : 0;
        display.ingestJsonl(encode(translateLines(lines.map(line => ({ ...line, offset: base + line.offset })), part.context, topology)));
        pending = data.subarray(consumed); base += consumed;
      }
      assert.deepEqual(strip(display.activity.snapshot(true)), strip(expected), `live reads of ${size} bytes`);
    }
    // Pages of one turn each, newest first.
    const starts = [0, ...linesOf(part.file.bytes).filter(line => /"type":"event_msg","payload":\{"type":"(?:task_complete|turn_aborted)"/.test(line.text))
      .map(line => line.offset + Buffer.byteLength(line.text) + 1).filter(offset => offset < part.end)];
    const paged = new MessageDisplay(sessionId);
    for (let index = starts.length - 1, end = part.end, first = true; index >= 0; index--, first = false) {
      const page = encode(translateLines(linesOf(part.file.bytes, starts[index], end), part.context, new CodexTopology()));
      if (first) paged.ingestJsonl(page, true, true); else paged.prependJsonl(page, index > 0, true, true);
      end = starts[index];
    }
    assert.deepEqual(strip(paged.activity.snapshot(true)), strip(expected), 'paged from the end');
  }
});
const strip = (items: SessionActivity[]) => items.map(({ updatedAt: _u, ...item }) => item).sort((a, b) => a.id.localeCompare(b.id));

// Shapes the sandbox did not give (placeholders only).
const R = '01a26950-0000-7000-8000-000000000001', T = '01a26950-0000-7000-8000-0000000000aa';
const envelope = (ordinal: number, type: string, payload: object) => JSON.stringify({ timestamp: `2026-12-12T09:00:${String(ordinal).padStart(2, '0')}.000Z`, ordinal, type, payload });
function synthetic(body: string[]) {
  let at = 0;
  const lines = [envelope(0, 'session_meta', { id: R, history_mode: 'paginated' }),
    envelope(1, 'event_msg', { type: 'task_started', turn_id: T, turn_attribution: { turn_id: T, turn_trigger: 'user' } }),
    envelope(2, 'event_msg', { type: 'item_completed', turn_id: T, item: { type: 'UserMessage', id: 'u1', content: [{ type: 'text', text: 'go' }] } }), ...body,
    envelope(89, 'event_msg', { type: 'item_completed', turn_id: T, item: { type: 'AgentMessage', id: 'm1', content: [{ type: 'Text', text: 'Done.' }], phase: 'final_answer' } }),
    envelope(90, 'event_msg', { type: 'task_complete', turn_id: T, duration_ms: 1500, last_agent_message: null })]
    // Ordinals in order (a line hangs off the one before it).
    .map((text, ordinal) => JSON.stringify({ ...JSON.parse(text), ordinal }))
    .map(text => { const line = { text, offset: at }; at += Buffer.byteLength(text) + 1; return line; });
  const records = translateLines(lines, { rollout: R, sessionId: R, cwd: '/home/user/project' });
  return { records, messages: project(records, R), activity: activityOf(records, R) };
}
const cell = (ordinal: number, call: string, script: string) => envelope(ordinal, 'response_item', { type: 'custom_tool_call', call_id: call, name: 'exec', input: script });
const cellOutput = (ordinal: number, call: string, head: string, body = '') => envelope(ordinal, 'response_item', { type: 'custom_tool_call_output', call_id: call,
  output: [{ type: 'input_text', text: head }, ...(body ? [{ type: 'input_text', text: body }] : [])] });

test('codex activity: a literal command a cell never ran (a branch it did not take) ends saying so; a computed one shows by its item', () => {
  const { messages, activity } = synthetic([
    cell(10, 'c1', 'if (false) await tools.exec_command({cmd: "rm -rf build", yield_time_ms: 5000});\nconst r = await tools.exec_command({cmd: "ls " + dir});'),
    envelope(11, 'event_msg', { type: 'item_completed', turn_id: T, item: { type: 'CommandExecution', id: 'exec-aaaa', command: ['/bin/bash', '-lc', 'ls src'], cwd: 'file:///home/user/project',
      source: 'unified_exec_startup', status: 'completed', aggregated_output: 'a.ts\n', exit_code: 0, process_id: '7' } }),
    cellOutput(12, 'c1', 'Script completed\nWall time 0.1 seconds\nOutput:\n', 'a.ts\n')]);
  const tools = messages.flatMap(message => message.tools);
  assert.deepEqual(tools.map(tool => [input(tool).command, tool.result]), [['rm -rf build', 'Codex CLI 没有这条命令运行的记录。'], ['ls src', 'a.ts\n']]);
  assert.ok(!activity.some(item => item.status === 'running'));
});

test('codex activity: a turn that ends with a command still running leaves it in the background', () => {
  const { activity, messages } = synthetic([cell(10, 'c1', 'await tools.exec_command({cmd: "npm run watch"});')]);
  assert.deepEqual(activity.map(item => [item.command, item.status, item.background]), [['npm run watch', 'running', true]]);
  assert.equal(messages.flatMap(message => message.tools)[0].result, '命令转到后台继续运行。');
});

test('codex activity: v1 notifications for an agent that failed or was stopped; an answer whose end was not read', () => {
  const note = (ordinal: number, status: unknown) => envelope(ordinal, 'response_item', { type: 'message', role: 'user',
    content: [{ type: 'input_text', text: `<subagent_notification>\n${JSON.stringify({ agent_path: '01a26950-0000-7000-8000-0000000000bb', status })}\n</subagent_notification>` }] });
  const { messages } = synthetic([note(10, { errored: 'boom' }), note(11, 'interrupted'), note(12, 'running'),
    envelope(13, 'response_item', { type: 'agent_message', author: '/root/w', recipient: '/root', content: [{ type: 'input_text', text: 'Message Type: FINAL_ANSWER\nTask name: /root\nSender: /root/w\nPayload:\nAll done.' }] })]);
  assert.deepEqual(messages.flatMap(message => message.taskNotifications ?? []).map(entry => entry.text), [
    'Agent "01a26950-0000-7000-8000-0000000000bb" failed\n\nboom', 'Agent "01a26950-0000-7000-8000-0000000000bb" was stopped', 'Agent "/root/w" finished\n\nAll done.']);
});

test('codex activity: helpers: the commands a script names, card ids, session ids, wall time', () => {
  assert.deepEqual(cellCommands(`const a = await tools.exec_command({cmd: "echo \\"hi\\"\\n", workdir: '/x', yield_time_ms: 2_500});
const b = await tools . exec_command ( { "cmd": 'it\\'s', opts: { cmd: "nested" } } );
await tools.exec_command({cmd: \`ls \${dir}\`}); await tools.exec_command({cmd: \`multi
line\`, yield_time_ms: 300});`), [{ command: 'echo "hi"\n', yieldMs: 2500 }, { command: "it's", yieldMs: 10_000 }, { yieldMs: 10_000 }, { command: 'multi\nline', yieldMs: 300 }]);
  assert.equal(commandCardId(T, 'ls'), commandCardId(T, 'ls'));
  assert.notEqual(commandCardId(T, 'ls'), commandCardId(R, 'ls'));
  assert.match(commandCardId(T, 'ls', 2), /^cxcmd-[0-9a-f]{16}-2$/);
  assert.deepEqual(sessionIdsOf('{"chunk_id":"x","session_id":80481,"output":""} {"session_id": 7}'), ['80481', '7']);
  assert.deepEqual(sessionIdsOf('Chunk ID: 2c\nWall time: 0.5 seconds\nProcess running with session ID 15440\n'), ['15440']);
  assert.equal(wallTimeMs('Script completed\nWall time 0.6 seconds\nOutput:\n'), 600);
  assert.equal(wallTimeMs('aborted by user after 1.5s'), undefined);
});

test('codex activity: the work before an answer folds, its row with how long it took and how many tools; the plan stays with its turn', () => {
  const two = reply('Two done.'), process = replyParts(two, true).find(part => part.kind === 'process')!;
  assert.ok(process && process.kind === 'process');
  const summary = processSummary(process);
  assert.equal(summary.tools, 2);
  assert.equal(summary.durationMs, Date.parse(two.processes![0].answeredAt!) - Date.parse(two.processes![0].startedAt!));
  assert.ok(summary.durationMs! > 1000, 'the cell ran about a second');
  // A wait is a row of its own: "Wait 1.5 s".
  const wait = toolActivity(reply('Napped.').tools[0]);
  assert.deepEqual([wait.verb, wait.subject], ['等待', '1 秒']);
  // update_plan's list (the user turned it on): after the turn that made it, once it ended.
  const display = new MessageDisplay(code.root.meta.id);
  display.ingestJsonl(encode(code.records), true, false);
  const shown = display.getMessages(), placed = taskPlacement(shown, display.tasks.list, CLI_DISPLAY.codex.turnTasks, false);
  assert.equal(placed.after?.id, shown.find(message => message.text === 'Planned.')!.id);
  assert.deepEqual(placed.after?.tasks.map(task => [task.title, task.status]), [['Read the code', 'completed'], ['Write the fix', 'in_progress']]);
});

test('codex activity: mid-turn unaligned read keeps exec calls and foreground commands out of background notices', () => {
  const T_OLD = '01a26950-0000-7000-8000-000000000099';
  const raw = [
    cell(10, 'exec-helper-1', 'await runBatch()'),
    envelope(11, 'event_msg', { type: 'item_completed', turn_id: T, item: { type: 'CommandExecution', id: 'exec-1111', command: ['/bin/bash', '-lc', 'mkdir -p out'], cwd: 'file:///home/user/project',
      source: 'unified_exec_startup', status: 'completed', aggregated_output: '', exit_code: 0, duration: { secs: 0, nanos: 15_000_000 } } }),
    envelope(12, 'turn_context', { turn_id: T, cwd: 'file:///home/user/project' }),
    cellOutput(13, 'exec-helper-1', 'Script completed\nWall time 0.2 seconds\nOutput:\n', 'ok'),
    envelope(14, 'event_msg', { type: 'item_completed', turn_id: T_OLD, item: { type: 'CommandExecution', id: 'exec-old', command: ['/bin/bash', '-lc', 'sleep 60'], cwd: 'file:///home/user/project',
      source: 'unified_exec_startup', status: 'completed', aggregated_output: 'late\n', exit_code: 0, duration: { secs: 60, nanos: 0 } } }),
    envelope(15, 'event_msg', { type: 'item_completed', turn_id: T, item: { type: 'AgentMessage', id: 'm1', content: [{ type: 'Text', text: 'All done.' }], phase: 'final_answer' } }),
    envelope(16, 'event_msg', { type: 'task_complete', turn_id: T, duration_ms: 500, last_agent_message: null }),
  ];
  let at = 0;
  const lines = raw.map(text => { const line = { text, offset: at }; at += Buffer.byteLength(text) + 1; return line; });
  const records = translateLines(lines, { rollout: R, sessionId: R, cwd: '/home/user/project' }, new CodexTopology(true));
  const messages = project(records, R);
  const tools = messages.flatMap(message => message.tools);
  const execTool = tools.find(tool => tool.name === 'exec')!;
  assert.equal(execTool.result, 'ok', 'exec receives its tool_result and does not stay pending');
  assert.ok(tools.some(tool => tool.name === 'Bash' && input(tool).command === 'mkdir -p out'), 'mid-turn foreground command stays a normal Bash card');
  const notices = messages.flatMap(message => message.taskNotifications ?? []).map(entry => entry.text);
  assert.equal(notices.length, 1, 'only the genuinely cross-turn command becomes a task notification');
  assert.match(notices[0], /^Background command "sleep 60" completed \(exit code 0\)/);
});

test('codex activity: short same-turn parallel commands backfill their Bash card; long, failed and post-turn commands stay notices', () => {
  const { messages, activity } = synthetic([
    cell(10, 'c-short', 'await tools.exec_command({cmd: "echo fast-bg", yield_time_ms: 500});'),
    cellOutput(11, 'c-short', 'Script completed\nWall time 0.6 seconds\nOutput:\n', '{"session_id":101}'),
    cell(12, 'c-long', 'await tools.exec_command({cmd: "echo slow-bg", yield_time_ms: 500});'),
    cellOutput(13, 'c-long', 'Script completed\nWall time 0.6 seconds\nOutput:\n', '{"session_id":102}'),
    cell(14, 'c-fail', 'await tools.exec_command({cmd: "false", yield_time_ms: 500});'),
    cellOutput(15, 'c-fail', 'Script completed\nWall time 0.6 seconds\nOutput:\n', '{"session_id":103}'),
    envelope(16, 'event_msg', { type: 'item_completed', turn_id: T, item: { type: 'CommandExecution', id: 'exec-s1', process_id: '101', command: ['/bin/bash', '-lc', 'echo fast-bg'],
      cwd: 'file:///home/user/project', source: 'unified_exec_startup', status: 'completed', aggregated_output: 'fast-bg\n', exit_code: 0, duration: { secs: 3, nanos: 0 } } }),
    envelope(17, 'event_msg', { type: 'item_completed', turn_id: T, item: { type: 'CommandExecution', id: 'exec-s2', process_id: '102', command: ['/bin/bash', '-lc', 'echo slow-bg'],
      cwd: 'file:///home/user/project', source: 'unified_exec_startup', status: 'completed', aggregated_output: 'slow-bg\n', exit_code: 0, duration: { secs: 25, nanos: 0 } } }),
    envelope(18, 'event_msg', { type: 'item_completed', turn_id: T, item: { type: 'CommandExecution', id: 'exec-s3', process_id: '103', command: ['/bin/bash', '-lc', 'false'],
      cwd: 'file:///home/user/project', source: 'unified_exec_startup', status: 'failed', aggregated_output: 'boom\n', exit_code: 2, duration: { secs: 2, nanos: 0 } } }),
  ]);
  const fastCard = messages.flatMap(message => message.tools).find(tool => tool.name === 'Bash' && input(tool).command === 'echo fast-bg')!;
  assert.equal(fastCard.result, 'fast-bg\n', 'short same-turn parallel command backfills its Bash card');
  assert.equal(input(fastCard).run_in_background, undefined, 'short same-turn parallel command drops run_in_background once backfilled');
  const fastActivity = activity.find(item => item.taskId === '101')!;
  assert.deepEqual([fastActivity.status, fastActivity.exitCode], ['completed', 0]);
  const notices = messages.flatMap(message => message.taskNotifications ?? []).map(entry => entry.text.split('\n')[0]);
  assert.deepEqual(notices, [
    'Background command "echo slow-bg" completed (exit code 0)',
    'Background command "false" failed with exit code 2',
  ]);
});
