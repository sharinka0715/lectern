// Codex CLI rollouts as Lectern's records (src/codex/transcript.ts). The fixtures are real Codex CLI 0.177.3 rollouts from
// a sandbox against a fake model (research/fake; generator in scratch/codex/transcript-samples: plans.mjs, scenarios.mjs,
// sanitize.py; placeholders only): `main` is one TUI session in code mode (gpt-6.3-astra: exec cells) with thinking, a
// multi-command cell that adds and edits a file, a pure script, view_image, update_plan, clock.sleep, a `!` command, a
// message sent while a command ran (steer), Esc during a command (its late end), 64 KiB of output cut, a subagent, an
// async question, a failed request, /compact, a rewind (a second file) and a /fork (a third); `classic` uses a model
// without code mode (function_call tools, a command left running); `auto` compacts by itself before and during a turn;
// `modes` answers a Plan-mode question and runs a /goal to its end.
import test from 'node:test';
import assert from 'node:assert/strict';
import { MessageDisplay } from '../src/core/message-display';
import type { JsonRecord } from '../src/core/jsonl';
import { commandText, CodexTopology, isInjected, looksEncrypted, parentOf, parseRecordId, rolloutIdOf, translateLines } from '../src/codex/transcript';
import { isLegacyRollout, legacyId, translateLegacyLines } from '../src/codex/legacy';
import { encode, fixtures, lineageOf, linesOf, project, readAll } from './helpers/codex-fixtures';

const main = fixtures('main'), root = main.find(file => !file.meta.historyBase && file.meta.threadSource !== 'subagent')!;
const rootRecords = readAll(main, root);
const messages = project(rootRecords, root.meta.id);
const users = messages.filter(message => message.role === 'user');
const replies = messages.filter(message => message.role === 'assistant');
const tools = replies.flatMap(message => message.tools.filter(tool => !tool.thought));
const tool = (name: string, index = 0) => tools.filter(item => item.name === name)[index];
const input = (name: string, index = 0) => JSON.parse(tool(name, index).input);

test('codex transcript: the prompts are the UserMessage items, a steer and a `!` command among them', () => {
  assert.deepEqual(users.map(message => message.text), ['hello cx:think', 'do it cx:multi', 'compute cx:pure', 'look cx:image', 'plan cx:plan', 'rest cx:sleep',
    '! echo user-shell-ok', 'slow cx:steer', 'also check the docs', 'long cx:stop', 'big cx:bigout', 'agent cx:agent', 'pick cx:asyncask', 'boom cx:fail',
    'again cx:think', 'to be rewound cx:think']);
  // Codex's own user-role text (environment, AGENTS.md, permissions, the `!` command's report) is never a prompt.
  assert.ok(!rootRecords.some(record => record.type === 'user' && /<environment_context>|<user_shell_command>/.test(JSON.stringify(record.message))));
});

test('codex transcript: thinking folds, commentary is work and the final answer is the reply, each turn ends with its duration', () => {
  const first = replies[0];
  assert.equal(first.text, 'Hello! I thought about it first.');
  assert.equal(first.tools.filter(item => item.thought).length, 1);
  assert.equal(first.timing?.workMs, 213);
  const multi = replies.find(message => message.text.startsWith('I will look around'))!;
  assert.ok(multi.processes?.length, 'the commentary and the cells fold as the work before the answer');
  assert.match(multi.text, /Done\. The last command said:/);
});

test('codex transcript: a code-mode cell shows its nested commands and file changes, not the script', () => {
  assert.deepEqual(tools.filter(item => item.name === 'Bash').slice(0, 3).map(item => JSON.parse(item.input).command), ['echo one; echo two >&2', 'ls', 'cat notes.txt; exit 3']);
  assert.equal(tool('Bash').result, 'one\ntwo\n');
  assert.equal(tool('Bash', 2).isError, true);
  assert.match(tool('Bash', 2).result ?? '', /^Exit code 3\nfirst line\nsecond line, edited/);
  assert.deepEqual(input('Write'), { file_path: '/home/user/project/notes.txt', content: 'first line\nsecond line\n' });
  assert.deepEqual([input('Edit').old_string, input('Edit').new_string], ['first line\nsecond line', 'first line\nsecond line, edited']);
  assert.deepEqual(tool('Edit').editPatch?.[0]?.lines, [' first line', '-second line', '+second line, edited']);
  // A script that calls no tool is a card of its own: its code and what it printed.
  assert.deepEqual([input('exec').code, tool('exec').result], ['text(6 * 7);', '42']);
  assert.ok(!rootRecords.some(record => JSON.stringify(record.message ?? '').includes('await tools.exec_command')), 'no cell that calls tools shows');
});

test('codex transcript: view_image, update_plan, clock.sleep and an async question', () => {
  assert.deepEqual(input('Read'), { file_path: '/home/user/project/dot.png' });
  const look = replies.find(message => message.text === 'I see a dot.')!;
  assert.equal(look.attachments?.length, 1, "the cell's image (the model's view of the file) shows in the reply");
  assert.deepEqual(input('TodoWrite').todos.map((todo: { content: string; status: string }) => [todo.content, todo.status]),
    [['Look around', 'completed'], ['Write notes', 'in_progress'], ['Review', 'pending']]);
  assert.deepEqual([input('Sleep'), tool('Sleep').result], [{ duration_ms: 1200 }, 'Slept 1.2 s']);
  // request_user_input_async: a read-only question card (AskUserQuestion with `async`), not the list as reply text.
  const asked = messages.flatMap(message => message.tools).find(item => item.name === 'AskUserQuestion' && JSON.parse(item.input).async === true)!;
  assert.deepEqual(JSON.parse(asked.input).questions.map((question: { question: string; options: { label: string }[] }) => [question.question, question.options.map(option => option.label)]),
    [['Pick a size?', ['small', 'large']]]);
  assert.ok(asked.result !== undefined && !asked.isError);
  assert.ok(!replies.some(message => message.text.startsWith('Pick a size?\n- small')), 'not shown again as reply text');
});

test("codex transcript: the user's `!` command is a shell turn of its own, not a prompt", () => {
  const shell = messages.find(message => message.role === 'assistant' && message.shell?.command === 'echo user-shell-ok')!;
  assert.deepEqual([shell.shell?.stdout, shell.shell?.stderr], ['user-shell-ok\n', '']);
  assert.ok(!users.some(message => message.text.includes('<user_shell_command>')));
  assert.ok(!rootRecords.some(record => record.type === 'user' && (record.origin as { kind?: string } | undefined)?.kind === 'human' && /echo user-shell-ok/.test(JSON.stringify(record.message))));
});

test('codex transcript: a steer is a prompt of its own; commands that end after their turn are task notifications', () => {
  const steer = messages.findIndex(message => message.text === 'also check the docs');
  assert.equal(messages[steer - 1].text, 'Starting a slow command.');
  assert.equal(messages[steer + 1].text, 'I saw your note and the command finished.');
  // The steered turn's command ended during the next turn, the stopped turn's after it was stopped.
  const stopped = replies.find(message => message.text === 'Running something long.')!;
  assert.equal(stopped.interrupted, true);
  assert.deepEqual(stopped.taskNotifications?.map(entry => entry.text.split('\n')[0]),
    ['Background command "sleep 4; echo slow-done" completed (exit code 0)', 'Background command "sleep 6; echo late-done" completed (exit code 0)']);
  // Both show from their cell on, then in the background (the steered cell yielded, the stopped one was cut), and their
  // ends' notices name their cards.
  const cards = tools.filter(item => item.name === 'Bash' && /sleep [46]/.test(item.input));
  assert.deepEqual(cards.map(item => JSON.parse(item.input)), [{ command: 'sleep 4; echo slow-done', run_in_background: true }, { command: 'sleep 6; echo late-done', run_in_background: true }]);
  const notices = rootRecords.map(record => (record.message as { content?: unknown } | undefined)?.content).filter((content): content is string => typeof content === 'string');
  const ends = notices.filter(content => /^<task-notification>[\s\S]*Background command "sleep [46]/.test(content));
  assert.deepEqual(ends.map(content => /<tool-use-id>([^<]+)</.exec(content)?.[1]), cards.map(item => item.id));
});

test('codex transcript: output Codex cut for its rollout ends in a note, not its marker', () => {
  const big = tools.find(item => item.name === 'Bash' && /seq 1 40000/.test(item.input))!;
  assert.ok(!big.result?.includes('truncated for persistence'));
  assert.match(big.result ?? '', /〔Codex CLI 写入会话记录时省去了这里的一段输出/);
  assert.ok((big.result ?? '').startsWith('line-1\nline-2\n') && /line-40000\n$/.test(big.result ?? ''));
});

test('codex transcript: a subagent: its card (task name, thread id), its end with its answer (the parent waited for it)', () => {
  const agent = tool('Agent');
  assert.deepEqual(JSON.parse(agent.input), { description: 'child_one', subagent_type: 'default', prompt: 'Do the child task. cx:agent', run_in_background: true });
  const spawned = rootRecords.find(record => (record.toolUseResult as { agentId?: string } | undefined)?.agentId)!;
  assert.equal((spawned.toolUseResult as { agentId: string }).agentId, main.find(file => file.meta.threadSource === 'subagent')!.meta.id);
  const reply = replies.find(message => message.tools.some(item => item.name === 'Agent'))!;
  // Its FINAL_ANSWER, read in the turn that waited for it, is the result of its end's notice (one notice, as Claude Code's).
  assert.deepEqual(reply.taskNotifications?.map(entry => entry.text), ['Agent "/root/child_one" completed\n\nChild task done again.']);
  assert.equal(reply.peerMessages, undefined);
  assert.ok(tools.some(item => item.name === 'collaboration.wait_agent'), 'wait_agent is a card of its own (no item shows it)');
});

test('codex transcript: a failed request, and /compact as a boundary with what Codex recorded about it', () => {
  assert.ok(replies.some(message => message.text.startsWith('API Error: We’re currently experiencing high demand')));
  const boundary = rootRecords.find(record => record.subtype === 'compact_boundary')!;
  const meta = boundary.compactMetadata as Record<string, unknown>;
  assert.equal(meta.trigger, 'manual');
  assert.equal(meta.preTokens, 1220);
  // After: Codex's count of the new history (the token_count after the compacted line, with no input of its own).
  assert.equal(meta.postTokens, 11974);
  assert.ok(typeof meta.durationMs === 'number' && meta.durationMs >= 0);
  assert.deepEqual(meta.usage, { inputTokens: 1200, outputTokens: 20, cacheReadTokens: 0 });
  const summary = rootRecords[rootRecords.indexOf(boundary) + 1];
  assert.equal(summary.isCompactSummary, true);
  assert.match(String((summary.message as { content: string }).content), /Fake compaction summary\./);
  // The /compact turn shows nothing of its own: no duration added to the turn before it.
  const failed = replies.find(message => message.text.startsWith('API Error'))!;
  assert.equal(failed.timing?.workMs, 608);
});

test('codex transcript: records are named <rollout>:<ordinal> and each hangs off the one before it', () => {
  const lines = linesOf(root.bytes), ids = new Set(rootRecords.map(record => record.uuid));
  assert.equal(rootRecords[0].parentUuid, null);
  for (const record of rootRecords.slice(1)) {
    const parent = (record.subtype === 'compact_boundary' ? record.logicalParentUuid : record.parentUuid) as string;
    assert.ok(ids.has(parent), `parent of ${record.uuid}`);
  }
  assert.equal(rootRecords.at(-1)!.uuid, `${root.rollout}:${JSON.parse(lines.at(-1)!.text).ordinal}`);
  // A line read again (a command's card with its outcome, a subagent's end with its answer) is the same record ids under
  // the same parents: TranscriptStore replaces them in place.
  const first = new Map<string, unknown>();
  for (const record of rootRecords) {
    const parent = record.subtype === 'compact_boundary' ? record.logicalParentUuid : record.parentUuid;
    if (first.has(record.uuid as string)) assert.equal(parent, first.get(record.uuid as string), `revision of ${record.uuid}`);
    else first.set(record.uuid as string, parent);
  }
  assert.ok(rootRecords.every(record => /^[0-9a-f-]{36}:\d+(?::\d+)?$/.test(record.uuid as string)));
});

test('codex transcript: a rewind and a fork read on from the file they continue (history_base)', () => {
  const rewound = main.find(file => file.name.includes('_'))!, fork = main.find(file => file.meta.forkedFrom && file.meta.threadSource !== 'subagent')!;
  const { lineage } = lineageOf(main, fork);
  assert.deepEqual(lineage.segments.map(segment => segment.rollout), [root.rollout, rewound.rollout, fork.rollout]);
  assert.deepEqual(lineage.segments.map(segment => segment.end), [rewound.meta.historyBase!.endByte, fork.meta.historyBase!.endByte, undefined]);
  const shown = project(readAll(main, fork), fork.meta.id).filter(message => message.role === 'user').map(message => message.text);
  // The rewound prompt is gone (it was after the cut), the one sent after the rewind and the fork's own are there.
  assert.deepEqual(shown.slice(-3), ['again cx:think', 'redo cx:after', 'in fork cx:forked']);
  assert.ok(!shown.includes('to be rewound cx:think'));
  const records = readAll(main, fork), first = records.find(record => (record.uuid as string).startsWith(`${rewound.rollout}:`))!;
  assert.equal(first.parentUuid, `${root.rollout}:${rewound.meta.historyBase!.endOrdinal - 1}`, "the rewind's first line hangs off the last line of the part it keeps");
});

test("codex transcript: a subagent's own file starts at its history, its task first", () => {
  const child = main.find(file => file.meta.threadSource === 'subagent')!;
  const { parts } = lineageOf(main, child);
  const context = { ...parts[0].context, sessionId: root.meta.id };
  const records = translateLines(linesOf(child.bytes), context, new CodexTopology());
  assert.ok(records.every(record => Number((record.uuid as string).split(':')[1]) >= child.meta.subagentStart!), 'the parent history copied in gives nothing');
  assert.ok(records.every(record => record.isSidechain === true && record.agentId === child.meta.id));
  const display = new MessageDisplay(root.meta.id, child.meta.id);
  display.ingestJsonl(encode(records), true, false);
  const shown = display.getMessages();
  assert.ok(shown.some(message => message.role === 'user' && message.text.includes('Do the child task. cx:agent')), "the parent's task is the prompt");
  assert.ok(shown.some(message => message.role === 'assistant' && message.text === 'Child task done again.'));
});

const scenario = (name: string) => {
  const files = fixtures(name), file = files[0], records = readAll(files, file);
  return { file, records, messages: project(records, file.meta.id) };
};

test('codex transcript: function tools (a model without code mode): exec_command, apply_patch, a command left running', () => {
  const { messages: shown, records } = scenario('classic');
  const cards = shown.flatMap(message => message.tools);
  assert.deepEqual(cards.map(card => card.name), ['Bash', 'Write', 'Bash', 'TodoWrite']);
  assert.equal(cards[0].result, 'classic-out\n', "the item's output, not the model's (Chunk ID…)");
  assert.deepEqual(JSON.parse(cards[2].input), { command: 'sleep 3; echo bg-done', run_in_background: true });
  const running = records.find(record => (record.toolUseResult as { backgroundTaskId?: string } | undefined)?.backgroundTaskId)!;
  const done = shown.flatMap(message => message.taskNotifications ?? []).find(entry => /bg-done/.test(entry.text))!;
  assert.match(done.text, /^Background command "sleep 3; echo bg-done" completed \(exit code 0\)\n\nbg-done$/);
  const raw = records.find(record => typeof (record.message as { content?: unknown } | undefined)?.content === 'string' && /<task-id>/.test((record.message as { content: string }).content))!;
  assert.match((raw.message as { content: string }).content, new RegExp(`<task-id>${(running.toolUseResult as { backgroundTaskId: string }).backgroundTaskId}</task-id>`));
  assert.ok(shown.some(message => message.shell?.command === 'ls'));
});

test('codex transcript: automatic compactions, before a prompt and during a turn', () => {
  const { records, messages: shown } = scenario('auto');
  const boundaries = records.filter(record => record.subtype === 'compact_boundary').map(record => record.compactMetadata as Record<string, unknown>);
  assert.deepEqual(boundaries.map(meta => [meta.trigger, meta.preTokens, meta.postTokens]), [['auto', 180500, 11764], ['auto', 30050, 11772]]);
  assert.deepEqual(shown.filter(message => message.role === 'user').map(message => message.text), ['first cx:huge', 'second cx:think', 'third cx:midbig']);
  const order = records.filter(record => record.subtype === 'compact_boundary' || record.promptSource === 'typed').map(record => record.subtype ?? 'prompt');
  assert.deepEqual(order, ['prompt', 'compact_boundary', 'prompt', 'prompt', 'compact_boundary'], 'the first written before the prompt it made room for');
});

test('codex transcript: an answered Plan-mode question is a card with its answer; /goal is the turn that works toward it', () => {
  const { messages: shown } = scenario('modes');
  const ask = shown.flatMap(message => message.tools).find(card => card.name === 'AskUserQuestion')!;
  assert.deepEqual(ask.answers, [{ question: 'Which color do you prefer?', header: 'Color', answer: 'Blue' }]);
  assert.equal(JSON.parse(ask.input).questions[0].options[1].label, 'Blue');
  const goal = shown.findIndex(message => message.text === '/goal finish the fake task cx:goal');
  assert.ok(goal > 0, 'the goal is a command turn');
  assert.equal(shown[goal + 1].text, 'Working on the goal.\n\nGoal complete.');
  assert.deepEqual(shown[goal + 1].taskNotifications?.map(entry => entry.text), ['Goal set: finish the fake task cx:goal', 'Goal achieved: finish the fake task cx:goal']);
  assert.ok(!shown.some(message => message.text.includes('codex_internal_context')));
});

/** Where a read can start in a file: after each turn's end (CODEX_TURN_STARTS_AWK finds the same on the target). */
const turnStarts = (bytes: Buffer, end = bytes.length) => linesOf(bytes, 0, end).filter(line => /"type":"event_msg","payload":\{"type":"(?:task_complete|turn_aborted)"/.test(line.text))
  .map(line => line.offset + Buffer.byteLength(line.text) + 1).filter(offset => offset < end);
/** What a conversation shows, without the per-read message ids. */
const shownOf = (display: MessageDisplay) => display.getMessages().map(({ id: _, ...message }) => message);

test('codex transcript: one read, live reads in chunks, and the newest page first with older ones after it all show the same', () => {
  for (const [name, pick] of [['main', (files: ReturnType<typeof fixtures>) => files.find(file => file.meta.forkedFrom && file.meta.threadSource !== 'subagent')!],
    ['classic', (files: ReturnType<typeof fixtures>) => files[0]], ['auto', (files: ReturnType<typeof fixtures>) => files[0]], ['modes', (files: ReturnType<typeof fixtures>) => files[0]],
    // Commands and waits shown from their calls on, changed when they end (codex-activity.test.ts).
    ['activity', (files: ReturnType<typeof fixtures>) => files[0]], ['activity-classic', (files: ReturnType<typeof fixtures>) => files[0]]] as const) {
    const files = fixtures(name), current = pick(files), { parts } = lineageOf(files, current), sessionId = current.meta.id;
    const whole = new MessageDisplay(sessionId);
    whole.ingestJsonl(encode(readAll(files, current)), true, false);
    const expected = shownOf(whole);
    // Live: each file's bytes in pieces of varying size (a piece can end mid-line: the rest waits for the next one).
    for (const size of [997, 4096, 65536]) {
      const live = new MessageDisplay(sessionId);
      live.ingestJsonl(Buffer.alloc(0), true, false);
      for (const part of parts) {
        const topology = new CodexTopology();
        let pending = Buffer.alloc(0), base = 0;
        for (let at = 0; at < part.end; at += size) {
          const data = Buffer.concat([pending, part.file.bytes.subarray(at, Math.min(part.end, at + size))]), lines = linesOf(data);
          const consumed = lines.length ? lines.at(-1)!.offset + Buffer.byteLength(lines.at(-1)!.text) + 1 : 0;
          live.ingestJsonl(encode(translateLines(lines.map(line => ({ ...line, offset: base + line.offset })), part.context, topology)));
          pending = data.subarray(consumed); base += consumed;
        }
      }
      assert.deepEqual(shownOf(live), expected, `${name}: live reads of ${size} bytes`);
    }
    // Paged: the newest page from after a turn's end, then older pages of two turns each, each read on its own.
    const pages: { part: (typeof parts)[number]; start: number; end: number }[] = [];
    for (const part of parts.slice().reverse()) {
      const starts = [0, ...turnStarts(part.file.bytes, part.end).filter(offset => offset > 0)];
      let end = part.end;
      for (let index = starts.length - 1; index >= 0; index -= 2) { const start = starts[Math.max(0, index - 1)]; pages.push({ part, start, end }); end = start; if (!start) break; }
    }
    const paged = new MessageDisplay(sessionId);
    pages.forEach((page, index) => {
      const records = encode(translateLines(linesOf(page.part.file.bytes, page.start, page.end), page.part.context, new CodexTopology()));
      if (!index) paged.ingestJsonl(records, true, pages.length > 1);
      else paged.prependJsonl(records, index < pages.length - 1, true, true);
    });
    assert.deepEqual(shownOf(paged), expected, `${name}: newest page first, then ${pages.length - 1} older ones`);
  }
});

// Shapes no sandbox run here produces (the source's structs, protocol/src/items.rs; placeholders only): MCP, web search,
// review, a repeated item snapshot, a prompt with an image, text Codex injects as a user's.
const R = '01a26950-0000-7000-8000-000000000001', T = '01a26950-0000-7000-8000-0000000000aa';
let at = 0;
const envelope = (ordinal: number, type: string, payload: object) => JSON.stringify({ timestamp: `2026-12-12T09:00:${String(ordinal).padStart(2, '0')}.000Z`, ordinal, type, payload });
const item = (ordinal: number, value: object) => envelope(ordinal, 'event_msg', { type: 'item_completed', thread_id: R, turn_id: T, item: value, completed_at_ms: 1797066000000 + ordinal });
function synthetic(lines: string[]) {
  const source = lines.map(text => { const line = { text, offset: at }; at += Buffer.byteLength(text) + 1; return line; });
  const records = translateLines(source, { rollout: R, sessionId: R, cwd: '/home/user/project' });
  return { records, messages: project(records, R) };
}
const turn = (body: string[]) => [envelope(0, 'session_meta', { id: R, history_mode: 'paginated' }),
  envelope(1, 'event_msg', { type: 'task_started', turn_id: T, turn_attribution: { turn_id: T, turn_trigger: 'user' } }), ...body,
  envelope(90, 'event_msg', { type: 'task_complete', turn_id: T, duration_ms: 1500, last_agent_message: null })];

test('codex transcript: MCP, web search and an unknown item show as cards with what they did', () => {
  const { messages: shown } = synthetic(turn([
    item(2, { type: 'UserMessage', id: 'u1', content: [{ type: 'text', text: 'use the tools', text_elements: [] }] }),
    item(3, { type: 'McpToolCall', id: 'mcp1', server: 'docs', tool: 'lookup', arguments: { q: 'x' }, status: 'completed', result: { content: [{ type: 'text', text: 'found x' }] } }),
    item(4, { type: 'McpToolCall', id: 'mcp2', server: 'docs', tool: 'big', arguments: null, status: 'failed', error: { message: 'head\n... MCP error truncated for persistence ...\ntail' } }),
    item(5, { type: 'Extension', kind: 'web.search', id: 'ws1', query: 'lectern codex', action: { type: 'search', query: 'lectern codex' }, results: [{ title: 'A page', url: 'https://example.com/a' }] }),
    item(6, { type: 'SomethingNew', id: 'n1', detail: 1 }),
  ]));
  const cards = shown.flatMap(message => message.tools);
  assert.deepEqual(cards.map(card => card.name), ['mcp__docs__lookup', 'mcp__docs__big', 'WebSearch', 'SomethingNew']);
  assert.deepEqual([cards[0].result, cards[0].isError], ['found x', false]);
  assert.equal(cards[1].isError, true);
  assert.match(cards[1].result ?? '', /^head\n\n〔Codex CLI/);
  assert.match(JSON.parse(cards[1].input).note, /参数太长/);
  assert.equal(cards[2].result, 'A page — https://example.com/a');
  assert.deepEqual(JSON.parse(cards[3].input), { type: 'SomethingNew', id: 'n1', detail: 1 });
});

test('codex transcript: a /review is a card (what it reviews, then its verdict), its findings the reply; the reviewer\'s prompt is none', () => {
  // As Codex 0.177.3 writes it (sandbox): the reviewer's thread's items copied in, its rendered findings as an AgentMessage.
  const review = (output: unknown, at: number) => [
    item(at, { type: 'EnteredReviewMode', id: `r${at}`, target: { type: 'uncommittedChanges' }, user_facing_hint: 'current changes' }),
    item(at + 1, { type: 'UserMessage', id: `u${at}`, content: [{ type: 'text', text: 'Review the current code changes (staged, unstaged, and untracked files) and provide prioritized findings.', text_elements: [] }] }),
    item(at + 2, { type: 'ExitedReviewMode', id: `x${at}`, review_output: output }),
  ];
  const { messages: shown } = synthetic(turn([
    ...review({ overall_correctness: 'patch is incorrect', overall_confidence_score: 0.8, overall_explanation: 'One issue.',
      findings: [{ title: '[P1] Off by one', priority: 1, body: 'The loop ends early.', code_location: { absolute_file_path: '/home/user/project/a.ts', line_range: { start: 3, end: 4 } } }] }, 2),
    item(5, { type: 'AgentMessage', id: 'm5', content: [{ type: 'Text', text: 'One issue.\n\nReview comment:\n\n- [P1] Off by one — /home/user/project/a.ts:3-4' }] }),
    ...review(null, 6),
    item(9, { type: 'AgentMessage', id: 'm9', content: [{ type: 'Text', text: 'Review was interrupted. Please re-run /review and wait for it to complete.' }] }),
  ]));
  assert.deepEqual(shown.filter(message => message.role === 'user').map(message => message.text), []);
  const cards = shown.flatMap(message => message.tools).filter(card => card.name === 'CodexReview');
  assert.deepEqual(cards.map(card => JSON.parse(card.input)), [{ hint: 'current changes', target: { type: 'uncommittedChanges' } }, { hint: 'current changes', target: { type: 'uncommittedChanges' } }]);
  assert.deepEqual(JSON.parse(cards[0].result!), { findings: 1, priorities: [1], correctness: 'patch is incorrect', confidence: 0.8 });
  assert.deepEqual([JSON.parse(cards[1].result!), cards[1].isError], [{ interrupted: true }, true]);
  const reply = shown.find(message => message.role === 'assistant')!;
  // Once: the reply's text, not the review's output again.
  assert.equal(reply.text.match(/Off by one/g)?.length, 1);
  assert.match(reply.text, /Review was interrupted/);
});

test('codex transcript: a later snapshot of an item replaces the first where it was; injected text is no prompt; a prompt keeps its image', () => {
  const image = 'data:image/png;base64,iVBORw0KGgo=';
  const { records, messages: shown } = synthetic(turn([
    envelope(2, 'response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text: '<image name=[Image #1]>' }, { type: 'input_image', image_url: image }, { type: 'input_text', text: '</image>' }, { type: 'input_text', text: 'what is this' }] }),
    item(3, { type: 'UserMessage', id: 'u1', content: [{ type: 'local_image', path: 'shot.png' }, { type: 'text', text: 'what is this', text_elements: [] }] }),
    item(4, { type: 'AgentMessage', id: 'm1', content: [{ type: 'Text', text: 'first draft' }], phase: 'final_answer' }),
    item(5, { type: 'UserMessage', id: 'u2', content: [{ type: 'text', text: '<codex_internal_context source="goal">\nContinue', text_elements: [] }] }),
    item(6, { type: 'AgentMessage', id: 'm1', content: [{ type: 'Text', text: 'final text' }], phase: 'final_answer' }),
  ]));
  const prompt = shown.find(message => message.role === 'user')!;
  assert.equal(prompt.text, 'what is this');
  assert.equal(prompt.attachments?.length, 1);
  assert.equal(records.find(record => record.promptSource === 'typed')!.message && JSON.stringify(records.find(record => record.promptSource === 'typed')!.message).includes('iVBORw0KGgo='), true);
  assert.deepEqual(shown.filter(message => message.role === 'user').map(message => message.text), ['what is this']);
  assert.deepEqual(shown.filter(message => message.role === 'assistant').map(message => message.text), ['final text']);
  assert.equal(records.filter(record => record.uuid === `${R}:4`).length, 2, 'the snapshot is written again under the first one\'s id');
});

test('codex transcript: a legacy rollout (no ordinals) shows its prompts, replies and tools, and says it is reduced', () => {
  const legacy = [
    { type: 'session_meta', payload: { id: R, history_mode: 'legacy', cwd: '/home/user/project' } },
    { type: 'event_msg', payload: { type: 'task_started', turn_id: T } },
    { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '<environment_context>…</environment_context>' }] } },
    { type: 'event_msg', payload: { type: 'user_message', message: '<environment_context>…</environment_context>' } },
    { type: 'event_msg', payload: { type: 'user_message', message: 'list the files', images: [] } },
    { type: 'event_msg', payload: { type: 'agent_reasoning', text: 'Looking.' } },
    { type: 'response_item', payload: { type: 'function_call', name: 'shell', arguments: JSON.stringify({ command: ['bash', '-lc', 'ls'] }), call_id: 'c1' } },
    { type: 'response_item', payload: { type: 'function_call_output', call_id: 'c1', output: 'a.txt\nb.txt' } },
    { type: 'response_item', payload: { type: 'custom_tool_call', name: 'exec', input: 'text(1)', call_id: 'c2' } },
    { type: 'response_item', payload: { type: 'custom_tool_call_output', call_id: 'c2', output: [{ type: 'input_text', text: 'Script completed\nWall time 0.0 seconds\nOutput:\n' }, { type: 'input_text', text: '1' }] } },
    { type: 'event_msg', payload: { type: 'agent_message', message: 'Two files.' } },
    { type: 'event_msg', payload: { type: 'task_complete', turn_id: T, last_agent_message: 'Two files.' } },
  ].map((value, index) => JSON.stringify({ timestamp: `2026-06-01T10:00:0${index % 10}.000Z`, ...value }));
  assert.equal(isLegacyRollout(legacy[0]), true);
  assert.equal(isLegacyRollout(main[0].bytes.toString('utf8', 0, main[0].bytes.indexOf(10))), false);
  let offset = 0;
  const lines = legacy.map(text => { const line = { text, offset }; offset += Buffer.byteLength(text) + 1; return line; });
  const records = translateLegacyLines(lines, { rollout: R, sessionId: R });
  assert.ok(records.every((record, index) => index === 0 ? record.parentUuid === null : record.parentUuid === records[index - 1].uuid));
  assert.equal(records.at(-1)!.uuid, legacyId(R, lines.at(-1)!.offset));
  // Read in two parts, the second hanging off the first's last record: the same records.
  const split = [...translateLegacyLines(lines.slice(0, 6), { rollout: R, sessionId: R }),
    ...translateLegacyLines(lines.slice(6), { rollout: R, sessionId: R, previous: legacyId(R, lines[5].offset) })];
  assert.deepEqual(split, records);
  const shown = project(records, R);
  assert.deepEqual(shown.filter(message => message.role === 'user').map(message => message.text), ['list the files']);
  const reply = shown.filter(message => message.role === 'assistant').at(-1)!;
  assert.equal(reply.text, 'Two files.');
  assert.deepEqual(reply.tools.filter(card => !card.thought).map(card => [card.name, card.result]), [['Bash', 'a.txt\nb.txt'], ['exec', '1']]);
  assert.match(shown[0].taskNotifications?.[0]?.text ?? '', /旧版 Codex CLI/);
});

test('codex transcript: helpers: rollout ids, record ids, commands, injected text, encrypted text', () => {
  assert.equal(rolloutIdOf('/x/rollout-2026-12-12T08-10-31-01a2694d-4df8-7723-9a5f-60beb52cad81_01a2694d-bb26-79e1-88fa-ad7371b7bab6.jsonl.zst'), '01a2694d-bb26-79e1-88fa-ad7371b7bab6');
  assert.deepEqual(parseRecordId(`${R}:12:3`), { rollout: R, ordinal: 12 });
  assert.equal(parseRecordId('not-an-id'), undefined);
  assert.equal(parentOf({ rollout: R }, 0), null);
  assert.equal(parentOf({ rollout: R, base: { rollout: T, end: 9 } }, 9), `${T}:8`);
  assert.equal(parentOf({ rollout: R, historyStart: 91 }, 91), null);
  assert.equal(commandText(['/bin/bash', '-lc', 'echo "a b"']), 'echo "a b"');
  assert.equal(commandText(['git', 'commit', '-m', 'two words']), "git commit -m 'two words'");
  for (const injected of ['<user_shell_command>\n<command>ls</command>', '# AGENTS.md instructions for /home/user/project', '<skill>\n<name>x</name>', '<subagent_notification>{}</subagent_notification>', 'Side conversation boundary.'])
    assert.equal(isInjected(injected), true, injected);
  assert.equal(isInjected('please read <skill> docs'), false);
  assert.equal(looksEncrypted('gAAAAABm' + 'x'.repeat(80)), true);
  assert.equal(looksEncrypted('Do the child task.'), false);
});

test('codex transcript: a multi-megabyte line (an image a cell returned) reads whole however the bytes come', () => {
  const png = Buffer.alloc(3 * 1024 * 1024, 7).toString('base64');
  const lines = turn([item(2, { type: 'UserMessage', id: 'u1', content: [{ type: 'text', text: 'shot', text_elements: [] }] }),
    envelope(3, 'response_item', { type: 'custom_tool_call', name: 'exec', input: 'image(await tools.view_image({path: "a.png"}))', call_id: 'cell' }),
    item(4, { type: 'ImageView', id: 'v1', path: 'file:///home/user/project/a.png' }),
    envelope(5, 'response_item', { type: 'custom_tool_call_output', call_id: 'cell', output: [{ type: 'input_text', text: 'Script completed\nWall time 0.0 seconds\nOutput:\n' }, { type: 'input_image', image_url: `data:image/png;base64,${png}` }] }),
    item(6, { type: 'AgentMessage', id: 'm1', content: [{ type: 'Text', text: 'A grey square.' }], phase: 'final_answer' })]);
  const bytes = Buffer.from(lines.join('\n') + '\n'), whole = translateLines(linesOf(bytes), { rollout: R, sessionId: R });
  const pieces: JsonRecord[] = [], topology = new CodexTopology();
  let pending = Buffer.alloc(0), base = 0;
  for (let at = 0; at < bytes.length; at += 512 * 1024) {
    const data = Buffer.concat([pending, bytes.subarray(at, at + 512 * 1024)]), complete = linesOf(data);
    const used = complete.length ? complete.at(-1)!.offset + Buffer.byteLength(complete.at(-1)!.text) + 1 : 0;
    pieces.push(...translateLines(complete.map(line => ({ ...line, offset: base + line.offset })), { rollout: R, sessionId: R }, topology));
    pending = data.subarray(used); base += used;
  }
  assert.deepEqual(pieces, whole);
  const reply = project(whole, R).find(message => message.role === 'assistant')!;
  assert.equal(reply.attachments?.length, 1);
  assert.deepEqual(reply.tools.map(card => card.name), ['Read']);
});

test('codex transcript: token_count lines go to the caller (context, window, quota), none into the records', () => {
  const samples: { contextTokens?: number; windowTokens?: number; rateLimits?: JsonRecord; record: string }[] = [];
  const { parts } = lineageOf(main, root);
  const records = translateLines(linesOf(root.bytes), { ...parts[0].context, tokens: sample => samples.push(sample) }, new CodexTopology());
  const counted = linesOf(root.bytes).filter(line => line.text.includes('"payload":{"type":"token_count"')).length;
  assert.equal(samples.length, counted);
  assert.ok(samples.every(sample => sample.record.startsWith(`${root.rollout}:`)));
  const last = samples.at(-1)!;
  assert.deepEqual([last.contextTokens, last.windowTokens], [9040, 258400]);
  assert.equal((last.rateLimits?.primary as { used_percent?: number } | undefined)?.used_percent, 25);
  assert.ok(!records.some(record => (record.message as { usage?: unknown } | undefined)?.usage), 'no request usage on the replies: the context comes from token_count');
});
