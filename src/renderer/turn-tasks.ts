import type { ChatMessage, ConversationTask } from '../shared/types';

export interface TaskPlacement {
  /** Under the conversation, as a live list. */
  bottom?: ConversationTask[];
  /** At the end of a turn: after this message, the turn's last. */
  after?: { id: string; tasks: ConversationTask[] };
}

/**
 * Where the conversation's task list shows. Claude Code keeps its list across turns (its task panel), so it stays under
 * the conversation. Antigravity CLI shows a turn's steps (update_steps, read as TodoWrite) only while that turn runs: the
 * list stays under the conversation while its turn runs, then goes to the end of that turn. A turn not loaded shows none.
 */
export function taskPlacement(messages: readonly ChatMessage[] | undefined, tasks: ConversationTask[] | undefined,
  turnScoped: boolean, running: boolean): TaskPlacement {
  if (!tasks?.length) return {};
  if (!turnScoped || !messages) return { bottom: tasks };
  let owner = messages.length - 1;
  while (owner >= 0 && !(messages[owner].role === 'assistant' && messages[owner].tools.some(tool => tool.name === 'TodoWrite'))) owner--;
  if (owner < 0) return {};
  // The turn goes on up to the next prompt.
  let end = owner;
  while (end + 1 < messages.length && messages[end + 1].role !== 'user') end++;
  if (end === messages.length - 1 && running) return { bottom: tasks };
  return { after: { id: messages[end].id, tasks } };
}
