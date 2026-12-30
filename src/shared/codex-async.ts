import type { ChatMessage, ToolBlock } from './types';

/**
 * Codex CLI's non-blocking questions (request_user_input_async) as Lectern answers them: their identity, the reply
 * envelope Codex writes for an answer, and what a card and the main process tell each other. Codex 0.177.4 (sandbox):
 * the call's questions go into the async question view over its box (tui/src/bottom_pane/async_questions/) while the
 * turn runs, and are dropped when the turn ends or any other message goes in (queued or sent); an answer is a user
 * message in the desktop app's envelope (context-fragments/src/answered_question.rs), one per question from the view.
 */

/** One question of a call: the call's id (the AgentMessage's id, Codex's call_id) and its place in the call. */
export interface AsyncQuestionRef { call: string; index: number }
/** What a reply envelope says of one question. */
export interface AsyncReply extends AsyncQuestionRef { question: string; answer: string }
/** The question a card answers, as the call asked it. */
export interface AsyncQuestionTarget extends AsyncQuestionRef { title: string; options: string[] }
/** A click on a card: one of the suggested answers, a written one ("Other"), or skip (Codex's ^]). */
export type AsyncQuestionAction = { kind: 'option'; label: string } | { kind: 'other'; text: string } | { kind: 'skip' };
/** What became of a question Lectern knows of beyond the transcript: answered through Lectern (the reply may still wait
 * for a tool call), skipped (Codex keeps no record of a skip), or gone: Codex no longer held it (skipped or answered in
 * the terminal, or dropped). */
export interface AsyncSettled { state: 'answered' | 'skipped' | 'gone'; answer?: string }
/** The live part of a Codex conversation's non-blocking questions, for its cards (SessionSnapshot.codexAsync). */
export interface CodexAsyncSnapshot {
  /** How many questions Codex's view holds now (0: none, the box shown without them); undefined: not known. */
  held?: number;
  /** By asyncQuestionKey. */
  settled: Record<string, AsyncSettled>;
  /** Replies waiting on screen to go in ("Messages to be submitted after next tool call"): question and answer. */
  waiting: { question: string; answer: string }[];
}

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

/** Recheck the active card in the main process. A click can arrive after another
 * window already answered, the pane was reattached or a new prompt replaced it.
 * Only the suffix since the last ordinary prompt can contain an open card. */
export function canAnswerAsync(messages: readonly ChatMessage[], live: CodexAsyncSnapshot | undefined, target: AsyncQuestionTarget): boolean {
  if (!target || typeof target.title !== 'string' || typeof target.call !== 'string'
    || !Array.isArray(target.options) || !Number.isSafeInteger(target.index)) return false;
  const key = asyncQuestionKey(target);
  if (live?.settled[key]) return false;
  const title = asyncWords(target.title);
  if (live?.waiting.some(({ question }) => {
    const shown = asyncWords(question);
    return shown && title.startsWith(shown);
  })) return false;
  for (let i = messages.length - 1; i >= 0; i--) {
    const row = messages[i];
    if (row.role === 'user' && (!row.asyncReplies?.length || row.asyncReplies.some(reply => asyncQuestionKey(reply) === key))) return false;
    const tool = row.tools.find(tool => tool.id === target.call && tool.name === 'AskUserQuestion');
    if (!tool) continue;
    const question = asyncAsked(tool)?.find(item => item.index === target.index);
    return question?.question === target.title && question.options.length === target.options.length
      && question.options.every((label, index) => label === target.options[index]);
  }
  return false;
}

export const asyncQuestionKey = (ref: AsyncQuestionRef) => `${ref.call}#${ref.index}`;
/** The id Codex gives a question: JSON of [tool name, call id, index] (async_questions/state.rs). */
export const asyncQuestionItemId = (ref: AsyncQuestionRef) => JSON.stringify(['request_user_input_async', ref.call, ref.index]);
const START = '<send_user_message_question_reply>', END = '</send_user_message_question_reply>';
/** The desktop's IDE context before a reply (tui/src/async_question_reply.rs). */
const IDE_PREFIX = '# Context from my IDE setup:\n', IDE_REQUEST = '\n## My request for Codex:\n';
/** Codex's own cut of a question in the envelope: 512 bytes at most (at a character), line breaks as spaces. */
function envelopeQuestion(title: string): string {
  const bytes = new TextEncoder().encode(title);
  let text = title;
  if (bytes.length > 512) {
    text = '';
    for (const char of title) { if (new TextEncoder().encode(text + char).length > 512) break; text += char; }
  }
  return text.replace(/[\n\r]/gu, ' ');
}
/** The user message Codex sends for these answers (its view sends one per question; the desktop app several in one). */
export function asyncReplyEnvelope(replies: readonly AsyncReply[]): string {
  // serde_json orders the keys (answer, question, questionItemId) and writes no spaces, as JSON.stringify here.
  const body = replies.map(reply => ({ answer: reply.answer, question: envelopeQuestion(reply.question), questionItemId: asyncQuestionItemId(reply) }));
  return `${START}\n${JSON.stringify(body)}\n${END}`;
}
/** The envelope's body (the IDE context before it dropped); undefined for any other message. */
function envelopeBody(text: string): { inner: string; whole: boolean } | undefined {
  let body = text.trim();
  if (body.startsWith(IDE_PREFIX) && body.includes(IDE_REQUEST)) body = body.slice(body.lastIndexOf(IDE_REQUEST) + IDE_REQUEST.length).trim();
  if (!body.startsWith(START)) return undefined;
  const whole = body.endsWith(END);
  return { inner: body.slice(START.length, whole ? -END.length : undefined).trim(), whole };
}
/** The answers a reply envelope holds, each to its question; undefined for any other message (or one cut short). */
export function parseAsyncReplies(text: string): AsyncReply[] | undefined {
  const body = envelopeBody(text);
  if (!body?.whole) return undefined;
  try {
    const parsed = JSON.parse(body.inner) as unknown;
    const replies = (Array.isArray(parsed) ? parsed : [parsed]).flatMap(entry => {
      const { answer, question, questionItemId } = (entry ?? {}) as Record<string, unknown>;
      if (typeof answer !== 'string' || typeof questionItemId !== 'string') return [];
      try {
        const [tool, call, index] = JSON.parse(questionItemId) as unknown[];
        return tool === 'request_user_input_async' && typeof call === 'string' && Number.isSafeInteger(index) && (index as number) >= 0
          ? [{ call, index: index as number, question: typeof question === 'string' ? question : '', answer }] : [];
      } catch { return []; }
    });
    return replies.length ? replies : undefined;
  } catch { return undefined; }
}
/** A reply envelope as the text to show (as Codex shows it: "> question", then the answer); undefined for any other
 * message. A cut or malformed one shows what it says. */
export function asyncReplyText(text: string): string | undefined {
  const body = envelopeBody(text);
  if (!body) return undefined;
  try {
    const parsed = JSON.parse(body.inner) as unknown;
    const replies = (Array.isArray(parsed) ? parsed : [parsed]).filter((reply): reply is { question?: unknown; answer?: unknown } => !!reply && typeof reply === 'object');
    const shown = replies.flatMap(reply => typeof reply.answer === 'string' ? [`> ${typeof reply.question === 'string' ? reply.question : ''}\n\n${reply.answer}`] : []);
    if (shown.length) return shown.join('\n\n');
  } catch { /* cut short (the turn rail reads a prefix): its text as it is */ }
  return body.inner || text.trim();
}
/** A written answer Lectern can type into Codex's answer field: text, line breaks allowed, no other control characters,
 * not blank, at most 4096 characters. */
export const isAsyncAnswerText = (value: unknown): value is string => typeof value === 'string' && !!value.trim() && value.length <= 4096
  // eslint-disable-next-line no-control-regex
  && !/[\x00-\x09\x0b-\x1f\x7f\u2028\u2029]/u.test(value);
/** Words of a question or an answer, for comparing what Codex shows (Markdown rendered, wrapped, cut) with what was asked. */
export const asyncWords = (text: string) => text.normalize('NFC').replace(/[^\p{L}\p{N}]+/gu, '').toLowerCase();
