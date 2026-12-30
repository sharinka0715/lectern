// Codex CLI's non-blocking questions in the records and on their cards: the reply envelope exactly as Codex 0.177.4 wrote
// it (sandbox rollout), read back to the question it answers; what each question of a card shows (answered from the
// records, waiting, skipped, handled in the terminal, superseded by another prompt, open).
import test from 'node:test';
import assert from 'node:assert/strict';
import { asyncQuestionKey, canAnswerAsync, asyncReplyEnvelope, asyncReplyText, isAsyncAnswerText, parseAsyncReplies } from '../src/shared/codex-async';
import { asyncQuestionState, asyncRecords, type CodexAsyncScope } from '../src/renderer/codex-async-scope';
import type { ChatMessage } from '../src/shared/types';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { REPLY_AWK, REPLY_PROGRESS } from '../src/codex/backend';
import { quoteShell as q } from '../src/backend/transport';

const WRITTEN = '<send_user_message_question_reply>\n[{"answer":"large","question":"Pick a size?","questionItemId":"[\\"request_user_input_async\\",\\"cx_aq3_0_0\\",2]"}]\n</send_user_message_question_reply>';

test('codex async records: the envelope as Codex writes it, read back; a long question cut as Codex cuts it', () => {
  assert.equal(asyncReplyEnvelope([{ call: 'cx_aq3_0_0', index: 2, question: 'Pick a size?', answer: 'large' }]), WRITTEN);
  assert.deepEqual(parseAsyncReplies(WRITTEN), [{ call: 'cx_aq3_0_0', index: 2, question: 'Pick a size?', answer: 'large' }]);
  assert.equal(asyncReplyText(WRITTEN), '> Pick a size?\n\nlarge');
  assert.deepEqual(parseAsyncReplies(`# Context from my IDE setup:\nx\n## My request for Codex:\n${WRITTEN}`)?.[0].index, 2);
  assert.equal(parseAsyncReplies(WRITTEN.slice(0, -10)), undefined, 'cut short');
  assert.equal(parseAsyncReplies('> Pick a size?\n\nlarge'), undefined);
  const long = `${'é'.repeat(300)}\nend`;
  const [cut] = JSON.parse(asyncReplyEnvelope([{ call: 'c', index: 0, question: long, answer: 'a\nb' }]).split('\n')[1]);
  assert.equal(cut.question, 'é'.repeat(256), '512 bytes at a character');
  assert.equal(cut.answer, 'a\nb');
  assert.ok(isAsyncAnswerText('two\nlines') && !isAsyncAnswerText('  ') && !isAsyncAnswerText('tab\there') && !isAsyncAnswerText('x'.repeat(4097)));
});

const card = (id: string): ChatMessage => ({ id: `m-${id}`, role: 'assistant', text: '', source: 'jsonl', status: 'complete',
  tools: [{ id, name: 'AskUserQuestion', input: JSON.stringify({ async: true, questions: [{ question: 'Pick?', index: 0, options: [{ label: 'a' }] }, { question: 'Notes?', index: 1, options: [] }] }) }] });
const prompt = (text: string, replies?: ChatMessage['asyncReplies']): ChatMessage => ({ id: `u-${text}`, role: 'user', text, source: 'jsonl', status: 'complete', tools: [], ...(replies && { asyncReplies: replies }) });

test('stale Codex clicks cannot resubmit, change a question or outlive the next ordinary prompt', () => {
  const first = { call: 'pick', title: 'Pick?', index: 0, options: ['a'] };
  const other = { call: 'pick', title: 'Notes?', index: 1, options: [] };
  const rows = [prompt('start'), card('pick')];
  assert.equal(canAnswerAsync(rows, undefined, first), true);
  assert.equal(canAnswerAsync(rows, undefined, { ...first, options: ['b'] }), false);
  assert.equal(canAnswerAsync(rows, undefined, { ...first, title: 'Different?' }), false);
  assert.equal(canAnswerAsync(rows, undefined, { ...first, call: 'another' }), false);
  const live = { waiting: [{ question: 'Pick?', answer: 'a' }], settled: {} };
  assert.equal(canAnswerAsync(rows, live, first), false);
  assert.equal(canAnswerAsync(rows, live, other), true);
  for (const state of ['answered', 'skipped', 'gone'] as const)
    assert.equal(canAnswerAsync(rows, { waiting: [], settled: { 'pick#0': { state } } }, first), false);
  rows.push(prompt('reply', [{ call: 'pick', index: 0, answer: 'a' }]));
  assert.equal(canAnswerAsync(rows, undefined, first), false);
  assert.equal(canAnswerAsync(rows, undefined, other), true);
  rows.push(prompt('next'));
  assert.equal(canAnswerAsync(rows, undefined, other), false);
});

test('codex async records: each question of a card, from the records, Lectern and the screen', () => {
  const messages = [card('one'), prompt('> Pick?\n\na', [{ call: 'one', index: 0, answer: 'a' }]), card('two'), prompt('another request'), card('three')];
  const records = asyncRecords(messages);
  assert.deepEqual([...records.answers], [[asyncQuestionKey({ call: 'one', index: 0 }), 'a']]);
  assert.deepEqual([...records.superseded], ['one', 'two'], 'a prompt that answers nothing drops the cards before it');
  const scope: CodexAsyncScope = { ...records, usable: true, running: true, busy: false, answer: async () => {},
    live: { held: 1, waiting: [{ question: 'Notes?', answer: 'typed there' }], settled: { [asyncQuestionKey({ call: 'three', index: 0 })]: { state: 'skipped' } } } };
  const shown = (call: string, index: number, question: string) => asyncQuestionState(scope, call, { question, index });
  assert.deepEqual(shown('one', 0, 'Pick?'), { state: 'answered', answer: 'a' });
  assert.deepEqual(shown('one', 1, 'Notes?'), { state: 'unanswered' }, 'superseded: no answer waiting is its');
  assert.deepEqual(shown('three', 0, 'Pick?'), { state: 'skipped' });
  assert.deepEqual(shown('three', 1, 'Notes?'), { state: 'answered', answer: 'typed there', waiting: true });
  scope.live!.settled[asyncQuestionKey({ call: 'three', index: 1 })] = { state: 'gone' };
  scope.live!.waiting = [];
  assert.deepEqual(shown('three', 1, 'Notes?'), { state: 'handled' });
  assert.deepEqual(asyncQuestionState({ ...scope, live: undefined }, 'three', { question: 'Notes?', index: 1 }), { state: 'open' });
  assert.deepEqual(asyncQuestionState({ ...scope, usable: false, live: undefined }, 'three', { question: 'Notes?', index: 1 }), { state: 'unanswered' });
});

// The sidebar's unread mark (CodexBackend replyProgress, REPLY_AWK): the questions' async final answer is no reply (the
// turn works on, the card is in it); the turn's end is. Lines of a real 0.177.4 rollout (sandbox).
const ASKED = "{\"timestamp\":\"2026-12-14T13:08:33.018Z\",\"ordinal\":11,\"type\":\"event_msg\",\"payload\":{\"type\":\"item_completed\",\"thread_id\":\"01a274ab-4af5-7373-94d5-f94d148926ac\",\"turn_id\":\"01a274ab-4c2f-7ef1-9f1e-fc105ad6c76a\",\"item\":{\"type\":\"AgentMessage\",\"id\":\"cx_aq3_0_0\",\"content\":[{\"type\":\"Text\",\"text\":\"Pick a color?\\n- red\\n- blue\\n\\nAny notes?\\n\\nPick a size?\\n- small\\n- large\"}],\"phase\":\"final_answer\",\"delivery\":\"async\",\"questions\":[{\"title\":\"Pick a color?\",\"options\":[\"red\",\"blue\"]},{\"title\":\"Any notes?\",\"options\":null},{\"title\":\"Pick a size?\",\"options\":[\"small\",\"large\"]}]},\"started_at_ms\":1797253713018,\"completed_at_ms\":1797253713018}}";
const ENDED = "{\"timestamp\":\"2026-12-14T13:08:42.149Z\",\"ordinal\":22,\"type\":\"event_msg\",\"payload\":{\"type\":\"task_complete\",\"root_turn_id\":\"01a274ab-4c2f-7ef1-9f1e-fc105ad6c76a\",\"turn_id\":\"01a274ab-4c2f-7ef1-9f1e-fc105ad6c76a\",\"last_agent_message\":\"Got 2 replies\",\"started_at\":1797253712,\"completed_at\":1797253722,\"duration_ms\":9204,\"time_to_first_token_ms\":70}}";
test('codex async records: the questions mark no reply done for the sidebar; the turn\'s end does', { skip: process.platform === 'win32' }, () => {
  const ends = (text: string) => spawnSync('/bin/sh', ['-c', `LC_ALL=C awk -v o=0 -v skip=0 ${q(REPLY_AWK)}`], { input: text, encoding: 'utf8' }).stdout.trim();
  assert.equal(ends(`${ASKED}\n`), '-');
  assert.equal(Number(ends(`${ASKED}\n${ENDED}\n`)), Buffer.byteLength(`${ASKED}\n${ENDED}\n`));
});

test('codex async records: REPLY_PROGRESS refreshes file size when a final answer lands between wc -c and tail|awk', { skip: process.platform === 'win32' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'lectern-rp-'));
  try {
    const file = join(dir, 'rollout.jsonl'), bin = join(dir, 'bin'), mark = join(dir, 'grew');
    const finalLine = '{"timestamp":"2026-12-14T13:08:41.000Z","ordinal":21,"type":"event_msg","payload":{"type":"item_completed","item":{"type":"AgentMessage","phase":"final_answer","content":[{"type":"Text","text":"Done."}]}}}';
    writeFileSync(file, `${ASKED}\n`);
    mkdirSync(bin);
    writeFileSync(join(bin, 'wc'), `#!/bin/sh
real=$(PATH="$REAL_PATH" command -v wc)
out=$("$real" "$@")
if [ ! -f "$GROW_MARK" ]; then
  : > "$GROW_MARK"
  printf '%s\\n' "$GROW_LINE" >> "$GROW_FILE"
fi
printf '%s\\n' "$out"
`);
    chmodSync(join(bin, 'wc'), 0o755);
    const id = '01a274ab-4af5-7373-94d5-f94d148926ac';
    const res = spawnSync('/bin/sh', ['-c', `${REPLY_PROGRESS}\nlectern_progress ${id} ${q(file)} 0`], {
      encoding: 'utf8',
      env: { ...process.env, REAL_PATH: process.env.PATH ?? '/usr/bin:/bin', PATH: `${bin}:${process.env.PATH ?? '/usr/bin:/bin'}`, GROW_MARK: mark, GROW_FILE: file, GROW_LINE: finalLine },
    });
    assert.equal(res.status, 0, res.stderr);
    const [gotId, inode, size, done] = res.stdout.trim().split(' ');
    const expected = Buffer.byteLength(`${ASKED}\n${finalLine}\n`);
    assert.equal(gotId, id);
    assert.match(inode, /^\d+$/);
    assert.equal(Number(size), expected, 'size refreshed after file grew mid-scan');
    assert.equal(Number(done), expected, 'completedThrough not clamped to stale pre-scan size');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
