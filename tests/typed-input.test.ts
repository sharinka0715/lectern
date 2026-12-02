import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inputSteps, tmuxLiteral, type InputStep } from '../src/backend/typed-input';

/** What the steps put into the box: pastes and typed keys in order, Ctrl+J as a line break. */
const replay = (steps: InputStep[]) => steps.map(step => step.kind === 'newline' ? '\n' : step.text).join('');
const kinds = (steps: InputStep[]) => steps.map(step => step.kind);
const texts = (steps: InputStep[], kind: 'type' | 'paste') => steps.flatMap(step => step.kind === kind ? [step.text] : []);

test('a short single line is pasted whole, as before; very long text too', () => {
  assert.equal(inputSteps('hello'), undefined);
  assert.equal(inputSteps('/goal finish the tests'), undefined);
  assert.equal(inputSteps('!ls -la'), undefined);
  assert.equal(inputSteps('x'.repeat(600)), undefined);
  assert.equal(inputSteps('a\n'.repeat(10_001)), undefined);
});

test('multi-line text is typed, Ctrl+J between its lines, never one paste of several lines', () => {
  const text = '第一行\n\nthird line';
  const steps = inputSteps(text)!;
  assert.deepEqual(kinds(steps), ['type', 'newline', 'newline', 'type']);
  assert.equal(replay(steps), text);
  const long = 'x'.repeat(450);
  assert.deepEqual(texts(inputSteps(long + '\nend')!, 'type').map(text => text.length), [200, 200, 50, 3]);
});

test('a leading / or ! line is pasted on its own (one line, never collapsed), the rest typed', () => {
  const goal = '/goal 我要去睡觉了，请你依次完成以下事情：\n1. 完成评测。\n2. 拿到结论。\n3. 启动训练。';
  const steps = inputSteps(goal)!;
  assert.deepEqual(kinds(steps), ['paste', 'newline', 'type', 'newline', 'type', 'newline', 'type']);
  assert.equal(replay(steps), goal);
  assert.deepEqual(kinds(inputSteps('!echo one\necho two')!), ['paste', 'newline', 'type']);
  // A first line longer than one paste goes in pieces of one line each.
  const wide = '/goal ' + '长'.repeat(1300);
  const pieces = texts(inputSteps(wide + '\nnext')!, 'paste');
  assert.deepEqual(pieces.map(text => text.length), [600, 600, 106]);
  assert.ok(pieces.every(text => !text.includes('\n') && text.length <= 600));
  // Not leading: a slash further on is typed like any text.
  assert.deepEqual(kinds(inputSteps('see\n/tmp/a')!), ['type', 'newline', 'type']);
});

test('a line with a tab is pasted on its own; carriage returns become line breaks', () => {
  const code = 'Code ccm:x\ndef f():\n\tif True:\n\t\treturn 1;';
  const steps = inputSteps(code)!;
  assert.deepEqual(kinds(steps), ['type', 'newline', 'type', 'newline', 'paste', 'newline', 'paste']);
  assert.equal(replay(steps), code);
  assert.equal(replay(inputSteps('one\r\ntwo\rthree')!), 'one\ntwo\nthree');
  assert.ok(!texts(inputSteps('one\r\ntwo')!, 'type').some(text => /[\r\n]/.test(text)));
});

test('an argument ending in ";" reaches tmux as it is', () => {
  assert.equal(tmuxLiteral('int x = 1;'), 'int x = 1\\;');
  assert.equal(tmuxLiteral(';'), '\\;');
  assert.equal(tmuxLiteral('find . -exec rm {} \\;'), 'find . -exec rm {} \\\\;');
  assert.equal(tmuxLiteral('no semicolon'), 'no semicolon');
  assert.equal(tmuxLiteral('a; b'), 'a; b');
});
