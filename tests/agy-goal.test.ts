import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { MessageDisplay } from '../src/core/message-display';
import { AGY_INDEX_AWK, AGY_STATE_AWK, decodeWindow } from '../src/agy/read';
import { AgyTopology, forkGoalClearedRecord, goalContinuation, goalSet, primeTopology, translateLines, type TranscriptLine } from '../src/agy/transcript';
import { applyFullTranscriptRestores, applyRestores, findTruncations, restorable } from '../src/agy/truncation';

// Recorded with agy 1.5.26 and the fake gateway: "/goal GOALX finish" (two continuations, then a reply with
// <!-- GOAL_COMPLETE -->); "/goal GOALSTOP x" stopped with Esc; "plain hello", after which agy's stop hook
// goes on with the paused goal.
const conversation = '0087414f-ed60-49bc-b0cd-ac7516585eea';
function fileLines(): TranscriptLine[] {
  const lines: TranscriptLine[] = [];
  let offset = 0;
  for (const text of readFileSync(new URL('./fixtures/agy/goal.transcript.jsonl', import.meta.url), 'utf8').split('\n')) {
    if (text) lines.push({ text, offset });
    offset += Buffer.byteLength(text) + 1;
  }
  return lines;
}
const jsonl = (records: object[]) => records.map(record => JSON.stringify(record)).join('\n') + '\n';
/** The display after the first `count` lines, read in one go or line by line (the live reads). */
function displayOf(count: number, oneByOne = false) {
  const display = new MessageDisplay(conversation), lines = fileLines().slice(0, count), topology = new AgyTopology(conversation);
  if (!oneByOne) display.ingestJsonl(jsonl(translateLines(lines, { conversation }, topology)), true, false);
  else lines.forEach((line, index) => display.ingestJsonl(jsonl(translateLines([line], { conversation }, topology)), index === 0, index === 0 ? false : undefined));
  return display;
}

test('agy goal: /goal sets it, each continuation is a check that was not met, the marked reply meets it', () => {
  const set = displayOf(2).goal?.current;
  assert.equal(set?.status, 'active');
  assert.equal(set?.condition, 'GOALX finish');
  const checked = displayOf(5).goal?.current;
  assert.equal(checked?.status, 'active');
  assert.equal(checked?.phase, 'not-met');
  assert.equal(checked?.checks, 2);
  for (const oneByOne of [false, true]) {
    const display = displayOf(6, oneByOne);
    assert.equal(display.goal?.current?.status, 'met', `read one by one: ${oneByOne}`);
    // The marker is for agy; the reply shows without it.
    const replies = display.getMessages().filter(m => m.role === 'assistant').map(m => m.text);
    assert.equal(replies.at(-1), 'working on it\n\nstill going\n\nall done');
  }
});

test('agy goal: Esc pauses it and the next message goes on with it', () => {
  const paused = displayOf(8).goal?.current;
  assert.equal(paused?.status, 'active');
  assert.equal(paused?.condition, 'GOALSTOP x');
  assert.equal(paused?.phase, 'paused');
  const resumed = displayOf(11).goal?.current;
  assert.equal(resumed?.status, 'active');
  assert.equal(resumed?.phase, 'not-met');
  const prompts = displayOf(16).getMessages().filter(m => m.role === 'user').map(m => m.text);
  assert.deepEqual(prompts, ['/goal GOALX finish', '/goal GOALSTOP x', 'plain hello']);
});

test('agy goal: a read that starts after /goal learns the goal from the next continuation', () => {
  const display = new MessageDisplay(conversation), topology = new AgyTopology(conversation);
  const lines = fileLines();
  // The index of the earlier lines places them, but carries no text (backend's reset read).
  translateLines(lines.slice(0, 2), { conversation }, topology);
  topology.goal = undefined;
  display.ingestJsonl(jsonl(translateLines(lines.slice(2, 6), { conversation }, topology)), true, true);
  assert.equal(display.goal?.current?.status, 'met');
  assert.equal(display.goal?.current?.condition, 'GOALX finish');
});

test('agy goal: parsing', () => {
  assert.equal(goalSet('/goal ship it'), 'ship it');
  assert.equal(goalSet('/goal'), undefined);
  assert.equal(goalSet('please /goal x'), undefined);
  const message = '<SYSTEM_MESSAGE>\nStop hook blocked termination: You are still working toward the user\'s goal. Do not stop.\n\nContinuation: #3\n\nOriginal request: two\nlines\n</SYSTEM_MESSAGE>';
  assert.deepEqual(goalContinuation(message), { condition: 'two\nlines', continuation: 3 });
  assert.equal(goalContinuation('<SYSTEM_MESSAGE>\n[Message] timestamp=x sender=system priority=y content=z\n</SYSTEM_MESSAGE>'), undefined);
});

const stepLine = (step_index: number, type: string, body: Record<string, unknown>, status = 'DONE', created_at?: string) =>
  JSON.stringify({ step_index, source: type === 'USER_INPUT' ? 'USER_EXPLICIT' : type === 'SYSTEM_MESSAGE' ? 'SYSTEM' : 'MODEL',
    type, status, created_at: created_at ?? `2026-12-27T05:00:${String(step_index).padStart(2, '0')}Z`, ...body });
const toLines = (raw: string[]): TranscriptLine[] => {
  let offset = 0;
  return raw.map(text => { const item = { text, offset }; offset += Buffer.byteLength(text) + 1; return item; });
};
const runSteps = (raw: string[], cid = conversation) => {
  const display = new MessageDisplay(cid);
  display.ingestJsonl(jsonl(translateLines(toLines(raw), { conversation: cid, sessionId: cid }, new AgyTopology(cid))), true, false);
  return display;
};

test('agy goal: 1-shot complete, cancel, marker edge cases (thinking/case/spaces/tool_calls), mid-message and bare /goal', () => {
  // 1-shot complete without any continuation
  const oneShot = runSteps([
    stepLine(0, 'USER_INPUT', { content: '<USER_REQUEST>\n/goal one shot\n</USER_REQUEST>' }),
    stepLine(1, 'PLANNER_RESPONSE', { content: 'All set.\n<!-- GOAL_COMPLETE -->' }),
  ]);
  assert.equal(oneShot.goal?.current?.status, 'met');
  assert.equal(oneShot.goal?.current?.condition, 'one shot');
  // Cancel marker
  const cancelled = runSteps([
    stepLine(0, 'USER_INPUT', { content: '<USER_REQUEST>\n/goal abort me\n</USER_REQUEST>' }),
    stepLine(1, 'PLANNER_RESPONSE', { content: 'Cancelled as requested. <!-- GOAL_CANCELLED -->' }),
  ]);
  assert.equal(cancelled.goal?.current?.status, 'cleared');
  assert.equal(cancelled.goal?.current?.condition, 'abort me');
  // Thinking-only / lowercase / no-space markers must NOT complete the goal
  const notDone = runSteps([
    stepLine(0, 'USER_INPUT', { content: '<USER_REQUEST>\n/goal strict marker\n</USER_REQUEST>' }),
    stepLine(1, 'PLANNER_RESPONSE', { thinking: 'Maybe <!-- GOAL_COMPLETE -->', content: '<!-- goal_complete --> <!--GOAL_COMPLETE-->' }),
  ]);
  assert.equal(notDone.goal?.current?.status, 'active');
  // Marker in a step that also calls a tool completes the goal
  const withTool = runSteps([
    stepLine(0, 'USER_INPUT', { content: '<USER_REQUEST>\n/goal with tool\n</USER_REQUEST>' }),
    stepLine(1, 'PLANNER_RESPONSE', { content: 'Done! <!-- GOAL_COMPLETE -->', tool_calls: [{ name: 'update_steps', args: { steps: '[]' } }] }),
  ]);
  assert.equal(withTool.goal?.current?.status, 'met');
  // Mid-message /goal (detected via slash command metadata) and bare /goal
  const mid = runSteps([
    stepLine(0, 'USER_INPUT', { content: '<USER_REQUEST>\nplease run /goal finish mid\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\n/goal is a [Slash Command]:\n</ADDITIONAL_METADATA>' }),
    stepLine(1, 'PLANNER_RESPONSE', { content: 'Finished. <!-- GOAL_COMPLETE -->' }),
  ]);
  assert.equal(mid.goal?.current?.status, 'met');
  assert.equal(mid.goal?.current?.condition, 'please run /goal finish mid');
  const bare = runSteps([
    stepLine(0, 'USER_INPUT', { content: '<USER_REQUEST>\n/goal\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\n/goal is a [Slash Command]:\n</ADDITIONAL_METADATA>' }),
    stepLine(1, 'PLANNER_RESPONSE', { content: 'Bare complete. <!-- GOAL_COMPLETE -->' }),
  ]);
  assert.equal(bare.goal?.current?.status, 'met');
});

test('agy goal: /rewind branch-aware tracking, /fork goal clear, Esc during tool, truncated >4KB fallback, and >16KB state scan', () => {
  // 1) /rewind past an earlier GOAL_COMPLETE: new branch must still recognize GOAL_COMPLETE and reach status "met"
  const rewound = runSteps([
    stepLine(0, 'USER_INPUT', { content: '<USER_REQUEST>\n/goal finish rewind\n</USER_REQUEST>' }),
    stepLine(1, 'PLANNER_RESPONSE', { content: 'Attempt 1 done. <!-- GOAL_COMPLETE -->' }),
    stepLine(1, 'PLANNER_RESPONSE', { content: 'Attempt 2 working.' }, 'DONE', '2026-12-27T05:01:01Z'),
    stepLine(2, 'SYSTEM_MESSAGE', { content: '<SYSTEM_MESSAGE>\nStop hook blocked termination: You are still working toward the user\'s goal.\n\nContinuation: #1\n\nOriginal request: finish rewind\n</SYSTEM_MESSAGE>' }, 'DONE', '2026-12-27T05:01:02Z'),
    stepLine(3, 'PLANNER_RESPONSE', { content: 'Attempt 2 truly done. <!-- GOAL_COMPLETE -->' }, 'DONE', '2026-12-27T05:01:03Z'),
  ]);
  assert.equal(rewound.goal?.current?.status, 'met', 'rewound branch must complete instead of staying on "set"');
  assert.equal(rewound.goal?.current?.condition, 'finish rewind');
  // 2) /fork boundary cancels inherited active goal
  const forkTopo = new AgyTopology(conversation);
  const ancestor = translateLines(toLines([
    stepLine(0, 'USER_INPUT', { content: '<USER_REQUEST>\n/goal parent goal\n</USER_REQUEST>' }),
    stepLine(1, 'PLANNER_RESPONSE', { content: 'Halfway.' }),
  ]), { conversation, sessionId: conversation }, forkTopo);
  assert.equal(forkTopo.goal, 'parent goal');
  const cleared = forkGoalClearedRecord('child-conv', conversation, ancestor.at(-1)!.uuid as string, forkTopo.goal!, '2026-12-27T05:00:05Z');
  forkTopo.goal = undefined;
  forkTopo.redirectLatest(ancestor.at(-1)!.uuid as string, cleared.uuid as string);
  const child = translateLines(toLines([
    stepLine(2, 'USER_INPUT', { content: '<USER_REQUEST>\nnormal follow-up\n</USER_REQUEST>' }),
    stepLine(3, 'PLANNER_RESPONSE', { content: 'Normal reply.' }),
  ]), { conversation: 'child-conv', sessionId: conversation }, forkTopo);
  const forkDisplay = new MessageDisplay(conversation);
  forkDisplay.ingestJsonl(jsonl([...ancestor, cleared]), true, false);
  assert.equal(forkDisplay.goal?.current?.status, 'cleared', 'fork boundary clears inherited parent goal');
  forkDisplay.ingestJsonl(jsonl(child));
  assert.equal(forkDisplay.goal?.current, undefined, 'after child follow-up prompt, cleared parent goal is history');
  // 3) Esc during tool (GENERIC CANCELED) pauses goal; self-canceled tool that immediately keeps working un-pauses it
  const toolEsc = [
    stepLine(0, 'USER_INPUT', { content: '<USER_REQUEST>\n/goal run checks\n</USER_REQUEST>' }),
    stepLine(1, 'PLANNER_RESPONSE', { content: '', tool_calls: [{ name: 'run_command', args: { CommandLine: '"sleep 10"' } }] }),
    stepLine(2, 'GENERIC', { content: 'Created At: 2026-12-27T13:00:01+08:00\nCompleted At: 2026-12-27T13:00:02+08:00\nStep was canceled' }, 'CANCELED'),
  ];
  assert.equal(runSteps(toolEsc).goal?.current?.phase, 'paused');
  assert.equal(runSteps([...toolEsc, stepLine(3, 'PLANNER_RESPONSE', { content: 'Kept going.', tool_calls: [{ name: 'read_file', args: { Path: '"/tmp/x"' } }] })]).goal?.current?.phase, 'set');
  // 4) Truncated >4KB reply with <!-- GOAL_COMPLETE --> in the middle recovered from transcript_full.jsonl fallback
  const fullContent = `${'A'.repeat(2500)} <!-- GOAL_COMPLETE --> ${'B'.repeat(2500)}`;
  const truncatedStep = stepLine(1, 'PLANNER_RESPONSE', { content: `${'A'.repeat(2000)}\n<truncated 1024 bytes>\n${'B'.repeat(2000)}`, truncated_fields: ['content'] });
  const fullStep = stepLine(1, 'PLANNER_RESPONSE', { content: fullContent });
  const lines = toLines([stepLine(0, 'USER_INPUT', { content: '<USER_REQUEST>\n/goal big reply\n</USER_REQUEST>' }), truncatedStep]);
  const found = findTruncations(lines);
  const partial = applyRestores(lines, found, restorable(found), undefined);
  assert.equal(partial.unresolved.length, 1);
  const restored = applyFullTranscriptRestores(partial.lines, found, fullStep + '\n', new Set(partial.unresolved));
  assert.equal(restored.restored, 1);
  const bigDisplay = new MessageDisplay(conversation);
  bigDisplay.ingestJsonl(jsonl(translateLines(restored.lines, { conversation, sessionId: conversation }, new AgyTopology(conversation))), true, false);
  assert.equal(bigDisplay.goal?.current?.status, 'met');
  // 5) >16KB PLANNER_RESPONSE with <!-- GOAL_COMPLETE --> before window: AGY_STATE_AWK emits compact G row and clears topology.goal
  const hugePrefix = [
    stepLine(0, 'USER_INPUT', { content: '<USER_REQUEST>\n/goal huge complete\n</USER_REQUEST>' }),
    stepLine(1, 'PLANNER_RESPONSE', { content: `${'X'.repeat(18000)} <!-- GOAL_COMPLETE -->`, thinking: 'T'.repeat(5000) }),
  ].join('\n') + '\n';
  const scanned = execFileSync('/bin/sh', ['-c', `LC_ALL=C awk '${`${AGY_INDEX_AWK}\n${AGY_STATE_AWK}`.replace(/'/g, `'"'"'`)}'`], { input: hugePrefix }).toString('utf8');
  const win = decodeWindow(Buffer.from(`1 100 100 0\n\n@index\n${scanned}\n@ends\n`));
  const primed = new AgyTopology(conversation);
  primeTopology(primed, win.state);
  assert.equal(primed.goal, undefined, '>16KB completion before window must clear primed topology.goal');
});
