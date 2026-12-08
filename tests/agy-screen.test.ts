import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { agyLastTurn, parseAgyScreen } from '../src/agy/screen';

const screen = (name: string, styled = false) => readFileSync(new URL(`./fixtures/agy/screens/${name}.${styled ? 'ansi' : 'txt'}`, import.meta.url), 'utf8');

test('agy screen: the input box, empty or holding a draft', () => {
  assert.deepEqual(parseAgyScreen(screen('idle-empty')).composer, { text: '', empty: true, folded: false });
  assert.deepEqual(parseAgyScreen(screen('idle-draft')).composer, { text: 'a draft message', empty: false, folded: false });
  assert.equal(parseAgyScreen(screen('idle-draft-multiline')).composer?.text, 'line one\nline two\n\nline four');
  const idle = parseAgyScreen(screen('after-echo'));
  assert.equal(idle.busy, undefined);
  assert.equal(idle.dialog, undefined);
});

test('agy screen: the busy row, queued messages and an interrupted turn', () => {
  assert.deepEqual(parseAgyScreen(screen('streaming')).busy, { label: 'Generating...' });
  const queued = parseAgyScreen(screen('queued'));
  assert.deepEqual(queued.queued, ['queued while busy']);
  assert.equal(queued.busy?.label, 'Generating...');
  assert.match(parseAgyScreen(screen('tool-running')).busy?.label ?? '', /^Running command/);
  const stopped = parseAgyScreen(screen('interrupted'));
  assert.equal(stopped.interrupted, true);
  assert.equal(stopped.busy, undefined);
  assert.equal(parseAgyScreen(screen('after-tool')).interrupted, false);
});

test('agy screen: permission, question and trust dialogs', () => {
  const command = parseAgyScreen(screen('permission-command')).dialog!;
  assert.equal(command.kind, 'command');
  assert.equal(command.title, 'Command');
  assert.deepEqual(command.content, ['Requesting permission for:', '   echo hi-from-tool; sleep 4; touch made-by-tool.txt; echo bye']);
  assert.deepEqual(command.options.map(option => [option.number, option.focused]), [[1, true], [2, false], [3, false], [4, false]]);
  assert.equal(command.options[3].label, 'No, cancel');
  const create = parseAgyScreen(screen('permission-create')).dialog!;
  assert.equal(create.kind, 'create');
  assert.equal(create.title, 'Create file');
  assert.deepEqual(create.options.map(option => option.label), ['Yes, allow creation', 'No, deny creation']);
  const edit = parseAgyScreen(screen('permission-edit')).dialog!;
  assert.equal(edit.kind, 'edit');
  assert.ok(edit.content.some(line => /-\s+hello/u.test(line)));
  const question = parseAgyScreen(screen('question')).dialog!;
  assert.equal(question.kind, 'question');
  assert.equal(question.question, 'Question 1/1: Which color do you prefer?');
  assert.deepEqual(question.options.map(option => option.label), ['(Recommended) Blue', 'Green', 'Red', 'Write-in...']);
  const trust = parseAgyScreen(screen('trust-dialog')).dialog!;
  assert.equal(trust.kind, 'trust');
  assert.deepEqual(trust.options.map(option => [option.label, option.focused]), [['Yes, I trust this folder', true], ['No, exit', false]]);
  assert.equal(parseAgyScreen(screen('permission-command')).composer, undefined);
});

test('agy screen: the last turn and its streaming text, read with styles', () => {
  const streaming = agyLastTurn(screen('streaming', true))!;
  assert.equal(streaming.prompt, 'SLOW stream');
  assert.equal(streaming.text, '第一行流式输出');
  const chain = agyLastTurn(screen('after-chain', true))!;
  assert.equal(chain.prompt, 'CHAIN reads');
  assert.equal(chain.text, '第一步读完，再读一次。\n\n链式调用结束。');
  assert.equal(agyLastTurn(screen('after-think', true))!.text, '思考后的回答。');
  assert.equal(agyLastTurn(screen('interrupted', true))!.text, '开始一个很慢的回复……');
});

test('agy screen: the preview is the reply below the turn it was sent with, and dialogs become cards', async () => {
  const { agyPreview, agyPermissionScreen } = await import('../src/agy/screen');
  const streaming = parseAgyScreen(screen('streaming'));
  const turn = agyLastTurn(screen('streaming', true));
  assert.deepEqual(agyPreview(streaming, turn, 'SLOW stream'), { text: '第一行流式输出', anchored: true, status: 'working', reason: 'prompt-anchor' });
  assert.equal(agyPreview(streaming, turn, 'another prompt').text, '');
  const card = agyPermissionScreen(parseAgyScreen(screen('permission-command')).dialog!);
  assert.equal(card.kind, undefined);
  assert.equal(card.question, 'Run this command?');
  assert.deepEqual(card.options.map(option => option.number), [1, 2, 3, 4]);
  const question = agyPermissionScreen(parseAgyScreen(screen('question')).dialog!);
  assert.equal(question.kind, 'native-dialog');
  assert.equal(question.options[3].unavailable, true);
  assert.equal(question.escape, 'cancel');
  const trust = agyPermissionScreen(parseAgyScreen(screen('trust-dialog')).dialog!);
  assert.deepEqual(trust.options.map(option => [option.number, option.label]), [[1, 'Yes, I trust this folder'], [2, 'No, exit']]);
});

test('agy commands: messages and /compact, /clear go through; panel commands stay in the terminal', async () => {
  const { assertAgySendable } = await import('../src/agy/commands');
  for (const text of ['hello', '  /compact', '/clear', 'path /model in the middle']) assert.doesNotThrow(() => assertAgySendable(text));
  for (const text of ['/model', '/statusline x', '/rewind', '/resume']) assert.throws(() => assertAgySendable(text));
});
