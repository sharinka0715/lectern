// Antigravity CLI conversations: when each reply's turn ended and how long it took (agy records only when each step
// starts), and the answered question card (agy's ask_question result). Fixtures: real agy 1.5.27 runs against the
// fake gateway (scripts/agy-matrix), see agy-turn-index.test.ts.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { completeLines } from '../src/agy/read';
import { AgyTopology, toolResultText, translateLines, type AgyStep, type TranscriptLine } from '../src/agy/transcript';
import { parseStepTimes, stepEnd, stepTime, type StepTime } from '../src/agy/step-times';
import { MessageDisplay } from '../src/core/message-display';
import { questionAnswers } from '../src/renderer/answered-question';
import { answeredQuestion, toolDisplayState } from '../src/renderer/reply-activities';
import type { ChatMessage, ToolBlock } from '../src/shared/types';

const conversation = '882ccff4-1487-42c5-b3e9-ae949a6e2774';
const fixture = (name: string) => readFileSync(new URL(`./fixtures/agy/${name}`, import.meta.url));
const linesOf = (name: string) => completeLines(fixture(name), true, 0).lines;
/** The rows agy's database had for the timed sample's steps (`select idx, hex(metadata) as m from steps`). */
const timedSteps = () => parseStepTimes(fixture('timed.steps.json').toString('utf8'))!;
/** The conversation's messages, its lines read in one go or one at a time (as the live read gets them while agy appends);
 * `times`: what agy's database says about when steps ended. */
function messages(lines: TranscriptLine[], live = false, times?: Map<number, StepTime>): ChatMessage[] {
  const display = new MessageDisplay(conversation), topology = new AgyTopology(conversation);
  const context = { conversation, sessionId: conversation, ...(times && { endOf: (step: AgyStep) => stepEnd(times, step) }) };
  const jsonl = (part: TranscriptLine[]) => translateLines(part, context, topology).map(record => JSON.stringify(record) + '\n').join('');
  if (!live) display.ingestJsonl(jsonl(lines), true, false);
  else lines.forEach((line, index) => display.ingestJsonl(jsonl([line]), index === 0, index === 0 ? false : undefined));
  return display.getMessages();
}
/** The reply after the prompt `prompt`. */
const replyTo = (all: ChatMessage[], prompt: string) => all[all.findIndex(message => message.role === 'user' && message.text === prompt) + 1];

test('agy timing: a reply ends when agy\'s database says its last step completed; a stopped one when agy stopped it', () => {
  const lines = linesOf('timed.transcript.jsonl'), all = messages(lines, false, timedSteps());
  const timing = (prompt: string) => replyTo(all, prompt).timing;
  // Streamed for about 7 seconds (2 s to the first chunk); the transcript says only when the step started (…:04Z).
  assert.deepEqual(timing('SLOWX please'), { at: '2026-12-09T11:02:11.122Z', wallMs: 7122 });
  // A command (2 s, after its permission) and the slow reply after it; a question answered, then a slow reply.
  assert.deepEqual(timing('TOOLSLOW go'), { at: '2026-12-09T11:02:38.034Z', wallMs: 9034 });
  assert.deepEqual(timing('ASKONE now'), { at: '2026-12-09T11:02:48.040Z', wallMs: 6040 });
  // After a rewind to /compact: the new branch's step 12 and 13 (the rows replaced); the abandoned lines are not shown.
  // (The rewind put "/compact" back in agy's box, and the prompt was typed after it.)
  assert.deepEqual(timing('/compactSLOWX after rewind'), { at: '2026-12-09T11:03:42.419Z', wallMs: 7419 });
  assert.equal(all.some(message => message.text === 'after compact'), false);
  // Esc while it streamed: when agy cancelled the step. A refused command: the tool step's "Completed At".
  assert.deepEqual(timing('HOLDX now'), { at: '2026-12-09T11:02:27.049Z', wallMs: 5049, stopped: true });
  assert.deepEqual(timing('TOOLSLOW decline'), { at: '2026-12-09T11:04:41.000Z', wallMs: 5000, stopped: true });
  assert.equal(all.filter(message => message.role === 'assistant' && !message.timing).length, 0, 'every turn has its time');
  // Read a line at a time (as agy appends them): the same.
  assert.deepEqual(messages(lines, true, timedSteps()).map(message => message.timing), all.map(message => message.timing));
});

test('agy timing: without agy\'s database no end time or duration is made up; a tool step\'s own end still counts', () => {
  for (const [name, stopped] of [['timed.transcript.jsonl', ['TOOLSLOW decline']], ['turns.transcript.jsonl', ['HOLDTOOL now', 'ASKONE cancel test', 'TOOLSLOW decline']]] as const) {
    const all = messages(linesOf(name));
    const timed = all.filter(message => message.timing).map(message => all[all.indexOf(message) - 1].text);
    assert.deepEqual(timed, stopped, `${name}: only the turns a cancelled or refused tool step ended`);
    assert.equal(replyTo(all, 'HOLDX now').interrupted, true, 'still interrupted, with no time');
  }
  assert.deepEqual(replyTo(messages(linesOf('turns.transcript.jsonl')), 'HOLDTOOL now').timing, { at: '2026-12-09T10:11:20.000Z', wallMs: 16000, stopped: true });
  // A database row at a line's index that is another step (created at another time: a rewind) gives no end.
  const times = timedSteps(), rewound = linesOf('timed.transcript.jsonl').map(line => JSON.parse(line.text) as AgyStep).filter(step => step.step_index === 13);
  assert.deepEqual(rewound.map(step => stepEnd(times, step)), [undefined, '2026-12-09T11:03:42.419Z']);
  // The line's second and the row's may be a second apart (read across a second's turn); more is another step.
  const row = times.get(13)!, at = (ms: number) => ({ step_index: 13, created_at: new Date(Math.floor((row.created + ms) / 1000) * 1000).toISOString() });
  assert.deepEqual([-1000, 1000, -2000, 2000].map(ms => stepEnd(times, at(ms))), ['2026-12-09T11:03:42.419Z', '2026-12-09T11:03:42.419Z', undefined, undefined]);
});

test('agy timing: while a goal runs its replies do not end the turn; the one that meets it does', () => {
  const lines = linesOf('goal.transcript.jsonl');
  // Each step ended 2 seconds after it started (the sample has no database rows).
  const times = new Map<number, StepTime>(lines.map(line => JSON.parse(line.text) as AgyStep)
    .map(step => [step.step_index, { created: Date.parse(step.created_at!), ended: Date.parse(step.created_at!) + 2000 }]));
  const done = messages(lines, false, times);
  assert.deepEqual(replyTo(done, '/goal GOALX finish').timing, { at: '2026-12-08T18:15:03.000Z', wallMs: 2000 }, 'the reply that met it');
  assert.equal(replyTo(done, '/goal GOALSTOP x').timing?.stopped, true, 'Esc pauses it: interrupted');
  assert.equal(replyTo(done, 'plain hello').timing, undefined, 'the paused goal goes on in this turn and is not met yet (the sample ends there)');
  // Before its continuation comes: agy's stop hook will send it back to work, so no end yet.
  assert.equal(replyTo(messages(lines.slice(0, 2), false, times), '/goal GOALX finish').timing, undefined);
});

test('agy timing: step metadata (protobuf) gives when a step was created and completed', () => {
  const rows = JSON.parse(fixture('timed.steps.json').toString('utf8')) as { idx: number; m: string }[];
  const reply = rows.find(row => row.idx === 1)!, prompt = rows.find(row => row.idx === 0)!, tool = rows.find(row => row.idx === 6)!;
  assert.deepEqual(stepTime(reply.m), { created: Date.parse('2026-12-09T11:02:04.116Z'), ended: Date.parse('2026-12-09T11:02:11.122Z') });
  assert.deepEqual(stepTime(prompt.m), { created: Date.parse('2026-12-09T11:02:04.098Z') }, 'a prompt has no completion');
  assert.equal(stepTime(tool.m)?.ended, Date.parse('2026-12-09T11:02:29.029Z'), 'a tool step: field 7 (its result is timed by its own header)');
  for (const bad of ['', 'zz', '0a', '0aff', reply.m.slice(0, 30)]) assert.equal(stepTime(bad)?.ended, undefined, bad);
  assert.equal(parseStepTimes('none'), undefined);
  assert.equal(parseStepTimes('garbage'), undefined);
  assert.deepEqual(parseStepTimes(''), new Map());
});

/** The AskUserQuestion calls of a conversation, by their first question. */
function questions(all: ChatMessage[]) {
  return new Map(all.flatMap(message => message.tools ?? []).filter(tool => tool.name === 'AskUserQuestion')
    .map(tool => [(JSON.parse(tool.input) as { questions: { question: string }[] }).questions[0].question + (tool.result?.includes('A2: User Skipped') ? ' (skip)' : '')
      + (tool.isError ? ' (cancelled)' : ''), tool]));
}

test('agy questions: answered ones show each question with what was picked or typed in; a skipped one is not answered; a cancelled one is a card too', () => {
  const asked = questions(messages(linesOf('turns.transcript.jsonl')));
  const card = (key: string) => { const tool = asked.get(key)!; assert.ok(answeredQuestion(tool), key); return { state: toolDisplayState(tool), rows: questionAnswers(tool) }; };
  assert.deepEqual(card('Which color?'), { state: 'completed', rows: [{ question: 'Which color?', answer: 'Green' }] }, 'the "Duration" line agy adds is no answer');
  assert.deepEqual(card('Which fruits?'), { state: 'completed', rows: [{ question: 'Which fruits?', answer: 'Apple, Cherry' }] });
  assert.deepEqual(card('Which size?'), { state: 'completed', rows: [{ question: 'Which size?', answer: 'Small' },
    { question: 'Which shape?', answer: 'A hexagon, please', written: 'A hexagon, please' }] });
  assert.deepEqual(card('Which size? (skip)'), { state: 'completed', rows: [{ question: 'Which size?', answer: 'Large' }, { question: 'Which shape?', skipped: true }] });
  assert.deepEqual(card('Skip me?'), { state: 'completed', rows: [{ question: 'Skip me?', skipped: true }] });
  assert.deepEqual(card('Which tea?'), { state: 'completed', rows: [{ question: 'Which tea?', answer: '(Recommended) Green tea' }] });
  // agy quit with the question open: its step was cancelled.
  assert.deepEqual(card('Which color? (cancelled)'), { state: 'cancelled', rows: [{ question: 'Which color?' }] });
  // Still open: the tool row it was, no card.
  const open = [...messages(linesOf('basic.transcript.jsonl')).flatMap(message => message.tools ?? [])].find(tool => tool.name === 'AskUserQuestion')!;
  assert.equal(open.result, undefined);
  assert.equal(answeredQuestion(open), false);
});

test('agy questions: a multi-select answer with picks and typed text (picks first, ", " between, labels may hold ", ")', () => {
  const tool = (options: string[], result: string, multiSelect = true): ToolBlock => ({ id: 'q', name: 'AskUserQuestion', result,
    input: JSON.stringify({ questions: [{ question: 'Which fruits?', header: '', multiSelect, options: options.map(label => ({ label, description: '' })) }] }) });
  // Captured from agy 1.5.27: Apple toggled, then "Mango, ripe" typed in.
  const captured = toolResultText('Created At: 2026-12-09T18:17:18+08:00\nCompleted At: 2026-12-09T18:17:29+08:00\nDuration: 11s\nA1: Apple, Mango, ripe');
  assert.equal(captured, 'A1: Apple, Mango, ripe');
  assert.deepEqual(questionAnswers(tool(['Apple', 'Banana', 'Cherry'], captured)), [{ question: 'Which fruits?', answer: 'Apple, Mango, ripe', choices: ['Apple'], written: 'Mango, ripe' }]);
  assert.deepEqual(questionAnswers(tool(['Red, ripe', 'Red', 'Green'], 'A1: Red, ripe, Green')), [{ question: 'Which fruits?', answer: 'Red, ripe, Green' }]);
  assert.deepEqual(questionAnswers(tool(['Red', 'Green'], 'A1: Red, Green', false)), [{ question: 'Which fruits?', answer: 'Red, Green', written: 'Red, Green' }],
    'one pick only: an answer that is no option was typed in');
  assert.deepEqual(questionAnswers(tool(['Red'], 'A1: line one\nline two')), [{ question: 'Which fruits?', answer: 'line one\nline two', written: 'line one\nline two' }]);
  assert.deepEqual(questionAnswers(tool(['Red'], 'something else')), [{ question: 'Which fruits?' }], 'not agy\'s answers: as Claude Code\'s text, none here');
});
