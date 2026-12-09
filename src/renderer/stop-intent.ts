import type { ChatMessage } from '../shared/types';

/**
 * A stop under way, shown at once rather than when Claude Code's answer comes back (its own Esc
 * repaints in some 0.1 s). With nothing answered yet after the prompt (thinking aside), nothing
 * queued and Lectern's box empty, Claude Code puts the prompt back into its input box and out of
 * the conversation (`takeBack`); otherwise the prompt stays and the reply is marked interrupted.
 * Lectern undoes the guess if Claude Code did otherwise.
 */
export interface StopIntent {
  scope: string;
  takeBack: boolean;
  /** Lectern's box holds a draft: the prompt stays, as with a draft in Claude Code's box. */
  keepPrompt: boolean;
  /** The prompt stopped, and its bubble; the reply after it, if shown. */
  text?: string;
  userId?: string;
  replyId?: string;
  /** Clicked while the prompt was still being typed in: sent once its turn can be stopped. */
  afterSend: boolean;
  at: number;
}

export function planStop(messages: readonly ChatMessage[] | undefined, scope: string,
  input: { draft: string; queued: number; sending: boolean }, now = Date.now()): StopIntent {
  const list = messages ?? [];
  let index = list.length - 1;
  while (index >= 0 && list[index].role !== 'user') index--;
  const user = index >= 0 ? list[index] : undefined;
  const replies = list.slice(index + 1).filter(message => message.role === 'assistant');
  // A `!` command still running is no answer either (Claude Code puts it back); its output is.
  const answered = replies.some(message => !!message.text.trim() || message.tools.some(tool => !tool.thought) || message.shell?.stdout !== undefined);
  const keepPrompt = !!input.draft.trim();
  return {
    scope, keepPrompt, takeBack: !!user && !answered && !keepPrompt && !input.queued,
    ...(user && { text: user.text, userId: user.id }), ...(replies.length && { replyId: replies.at(-1)!.id }),
    afterSend: input.sending, at: now,
  };
}

/** The chat as the stop will leave it: the prompt (and its empty reply) gone, or the reply interrupted. */
export function stopShown(messages: ChatMessage[] | undefined, intent: StopIntent | undefined, scope: string): ChatMessage[] | undefined {
  if (!messages || !intent || intent.scope !== scope) return messages;
  if (intent.takeBack) {
    const index = messages.findIndex(message => message.id === intent.userId);
    return index < 0 ? messages : [...messages.slice(0, index), ...messages.slice(index + 1).filter(message => message.role !== 'assistant')];
  }
  return messages.map(message => message.id === intent.replyId ? { ...message, interrupted: true, status: 'complete' } : message);
}
