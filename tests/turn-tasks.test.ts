import assert from 'node:assert/strict';
import test from 'node:test';
import type { ChatMessage, ConversationTask } from '../src/shared/types';
import { taskPlacement } from '../src/renderer/turn-tasks';

const tasks: ConversationTask[] = [{ id: '1', title: 'Step one', status: 'completed' }];
const user = (id: string) => ({ id, role: 'user', text: id, tools: [] }) as unknown as ChatMessage;
const reply = (id: string, steps = false) =>
  ({ id, role: 'assistant', text: id, tools: steps ? [{ id: `${id}-t`, name: 'TodoWrite', input: '{}' }] : [] }) as unknown as ChatMessage;

test('Claude Code: the list stays under the conversation', () => {
  assert.deepEqual(taskPlacement([user('u1'), reply('a1', true), user('u2'), reply('a2')], tasks, false, false), { bottom: tasks });
});

test('Antigravity: under the conversation while its turn runs, then at the end of that turn', () => {
  const running = [user('u1'), reply('a1', true)];
  assert.deepEqual(taskPlacement(running, tasks, true, true), { bottom: tasks });
  assert.deepEqual(taskPlacement(running, tasks, true, false), { after: { id: 'a1', tasks } });
  const later = [user('u1'), reply('a1', true), reply('a1b'), user('u2'), reply('a2')];
  assert.deepEqual(taskPlacement(later, tasks, true, true), { after: { id: 'a1b', tasks } }, 'the turn\'s last reply, while a later turn runs');
  const twice = [user('u1'), reply('a1', true), user('u2'), reply('a2', true)];
  assert.deepEqual(taskPlacement(twice, tasks, true, false), { after: { id: 'a2', tasks } }, 'the list is the last turn\'s that set it');
  assert.deepEqual(taskPlacement([user('u9'), reply('a9')], tasks, true, false), {}, 'its turn is not loaded: none');
  assert.deepEqual(taskPlacement(later, [], true, false), {});
  assert.deepEqual(taskPlacement(later, undefined, true, false), {});
});
