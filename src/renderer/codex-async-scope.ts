import { createContext } from 'react';
import type { ChatMessage, ToolBlock } from '../shared/types';
import { asyncQuestionKey, asyncWords, type AsyncQuestionAction, type AsyncQuestionTarget, type CodexAsyncSnapshot } from '../shared/codex-async';

/** What the cards of Codex CLI's non-blocking questions (AnsweredQuestionCard.tsx) need beyond their own call: the
 * conversation's answers, the live state, and a way to answer. App.tsx provides it for the conversation shown. */
export interface CodexAsyncScope {
  /** Answers the records hold (reply envelopes, shared/codex-async.ts), by asyncQuestionKey. */
  answers: ReadonlyMap<string, string>;
  /** Cards (by call id) with a prompt after them that answers nothing: Codex dropped their questions with it. */
  superseded: ReadonlySet<string>;
  live?: CodexAsyncSnapshot;
  /** Keys can go to Codex now: its pane runs, the terminal is not taken over, the conversation is the snapshot's. */
  usable: boolean;
  /** A turn runs (answers go in as steers). */
  running: boolean;
  /** Something else uses Codex's input now (another answer, a send, a setting). */
  busy: boolean;
  answer(target: AsyncQuestionTarget, action: AsyncQuestionAction): Promise<void>;
}
export const CodexAsyncContext = createContext<CodexAsyncScope | undefined>(undefined);

/** A card's call: its questions (title, suggested answers, place in the call); undefined for any other tool. */
export function asyncAsked(tool: Pick<ToolBlock, 'input'>): { question: string; options: string[]; index: number }[] | undefined {
  try {
    const input = JSON.parse(tool.input) as { async?: unknown; questions?: unknown };
    if (input.async !== true || !Array.isArray(input.questions)) return undefined;
    return input.questions.flatMap((item, at) => {
      const { question, options, index } = (item ?? {}) as { question?: unknown; options?: unknown; index?: unknown };
      return typeof question === 'string' ? [{ question, index: Number.isSafeInteger(index) ? index as number : at,
        options: Array.isArray(options) ? options.flatMap(option => typeof option?.label === 'string' ? [option.label as string] : []) : [] }] : [];
    });
  } catch { return undefined; }
}
const asyncCard = (tool: ToolBlock) => tool.name === 'AskUserQuestion' && tool.input.includes('"async":true') && !!asyncAsked(tool);

/** The answers the conversation's prompts carry, and the cards a later prompt (not an answer) superseded. */
export function asyncRecords(messages: readonly ChatMessage[]): Pick<CodexAsyncScope, 'answers' | 'superseded'> {
  const answers = new Map<string, string>(), superseded = new Set<string>();
  let asked: string[] = [];
  for (const message of messages) {
    if (message.role === 'user') {
      if (message.asyncReplies?.length) for (const reply of message.asyncReplies) answers.set(asyncQuestionKey(reply), reply.answer);
      else { for (const id of asked) superseded.add(id); asked = []; }
    }
    for (const tool of message.tools) if (asyncCard(tool)) asked.push(tool.id);
  }
  return { answers, superseded };
}

export type AsyncQuestionState = { state: 'answered'; answer: string; waiting?: boolean } | { state: 'skipped' | 'handled' | 'unanswered' | 'open' };
/** What a question of card `call` shows: answered (by the records; else by Lectern or the terminal, the answer still to
 * go in), skipped by Lectern, not answered (a later prompt superseded it), handled in the terminal (Codex dropped it while
 * its turn ran), not answered (no Codex to answer in), or open to answer. */
export function asyncQuestionState(scope: CodexAsyncScope | undefined, call: string, question: { question: string; index: number }): AsyncQuestionState {
  const key = asyncQuestionKey({ call, index: question.index });
  const recorded = scope?.answers.get(key);
  if (recorded !== undefined) return { state: 'answered', answer: recorded };
  const settled = scope?.live?.settled[key];
  if (settled?.state === 'answered' && settled.answer !== undefined) return { state: 'answered', answer: settled.answer, waiting: true };
  // An answer on screen still to go in, to a question of the same words (not of a card a later prompt dropped).
  const words = asyncWords(question.question);
  const waiting = scope?.superseded.has(call) ? undefined : scope?.live?.waiting.find(reply => { const shown = asyncWords(reply.question); return !!shown && words.startsWith(shown); });
  if (waiting) return { state: 'answered', answer: waiting.answer, waiting: true };
  if (settled?.state === 'skipped') return { state: 'skipped' };
  // A later prompt dropped it (Lectern's own queued message too: Codex drops its questions with any other message).
  if (!scope || scope.superseded.has(call)) return { state: 'unanswered' };
  if (settled?.state === 'gone') return { state: 'handled' };
  if (!scope.usable) return { state: 'unanswered' };
  return { state: 'open' };
}
/** The same scope as before when nothing in it changed (the context under every message stays the same object). */
export function sameScope(a: Omit<CodexAsyncScope, 'answer'> | undefined, b: Omit<CodexAsyncScope, 'answer'>): boolean {
  return !!a && a.usable === b.usable && a.running === b.running && a.busy === b.busy && JSON.stringify(a.live) === JSON.stringify(b.live)
    && JSON.stringify([...a.answers]) === JSON.stringify([...b.answers]) && JSON.stringify([...a.superseded]) === JSON.stringify([...b.superseded]);
}
