/**
 * Codex CLI's asynchronous questions (request_user_input_async, offered to models whose catalog entry lists it, with
 * `tools.experimental_request_user_input` on by default): the call returns {"accepted":true} at once and the turn goes
 * on; the rollout holds an AgentMessage { phase: "final_answer", delivery: "async", questions: [{ title, options|null }] }
 * whose text is the questions as a list (sandbox, 0.177.3). Codex shows "? Pick a color?" with the options under it and
 * holds them in its async question view until the turn ends (async-view.ts; Lectern answers there: async-answer.ts). An
 * answer goes in as a user message in the desktop app's envelope
 * `<send_user_message_question_reply>\n[{"answer","question","questionItemId"}]\n</send_user_message_question_reply>`
 * (context-fragments/src/answered_question.rs), shown here as Codex shows it: "> question" then the answer.
 */
export { asyncReplyText, parseAsyncReplies } from '../shared/codex-async';

/** An async question's AgentMessage as its questions (title, the options suggested, its place in the call: Codex's
 * question id counts every one); undefined when it is none. */
export function asyncQuestions(item: Record<string, unknown>): { question: string; options: string[]; index: number }[] | undefined {
  if (item.delivery !== 'async' || !Array.isArray(item.questions)) return undefined;
  const questions = item.questions.flatMap((entry, index) => {
    const { title, options } = (entry ?? {}) as { title?: unknown; options?: unknown };
    return typeof title === 'string' && title.trim() ? [{ question: title, index,
      options: Array.isArray(options) ? options.filter((option): option is string => typeof option === 'string') : [] }] : [];
  });
  return questions.length ? questions : undefined;
}
