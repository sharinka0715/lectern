/**
 * Codex CLI's asynchronous questions (request_user_input_async, offered to models whose catalog entry lists it, with
 * `tools.experimental_request_user_input` on by default): the call returns {"accepted":true} at once and the turn goes
 * on; the rollout holds an AgentMessage { phase: "final_answer", delivery: "async", questions: [{ title, options|null }] }
 * whose text is the questions as a list (sandbox, 0.177.3). Codex shows "? Pick a color?" with the options under it and
 * drops them when the turn ends; the user answers in a later message. Its own inline answer (the TUI's editor over the
 * box) goes in as a user message in the desktop app's envelope
 * `<send_user_message_question_reply>\n[{"answer","question","questionItemId"}]\n</send_user_message_question_reply>`
 * (context-fragments/src/answered_question.rs), shown here as Codex shows it: "> question" then the answer.
 */
const START = '<send_user_message_question_reply>', END = '</send_user_message_question_reply>';
/** The desktop's IDE context before a reply (tui/src/async_question_reply.rs). */
const IDE_PREFIX = '# Context from my IDE setup:\n', IDE_REQUEST = '\n## My request for Codex:\n';

/** A reply envelope as the text to show; undefined for any other message. A cut or malformed one shows what it says. */
export function asyncReplyText(text: string): string | undefined {
  let body = text.trim();
  if (body.startsWith(IDE_PREFIX) && body.includes(IDE_REQUEST)) body = body.slice(body.lastIndexOf(IDE_REQUEST) + IDE_REQUEST.length).trim();
  if (!body.startsWith(START)) return undefined;
  const inner = body.slice(START.length, body.endsWith(END) ? -END.length : undefined).trim();
  try {
    const parsed = JSON.parse(inner) as unknown;
    const replies = (Array.isArray(parsed) ? parsed : [parsed]).filter((reply): reply is { question?: unknown; answer?: unknown } => !!reply && typeof reply === 'object');
    const shown = replies.flatMap(reply => typeof reply.answer === 'string' ? [`> ${typeof reply.question === 'string' ? reply.question : ''}\n\n${reply.answer}`] : []);
    if (shown.length) return shown.join('\n\n');
  } catch { /* cut short (the turn rail reads a prefix): its text as it is */ }
  return inner || body;
}

/** An async question's AgentMessage as its questions (title, the options suggested); undefined when it is none. */
export function asyncQuestions(item: Record<string, unknown>): { question: string; options: string[] }[] | undefined {
  if (item.delivery !== 'async' || !Array.isArray(item.questions)) return undefined;
  const questions = item.questions.flatMap(entry => {
    const { title, options } = (entry ?? {}) as { title?: unknown; options?: unknown };
    return typeof title === 'string' && title.trim() ? [{ question: title, options: Array.isArray(options) ? options.filter((option): option is string => typeof option === 'string') : [] }] : [];
  });
  return questions.length ? questions : undefined;
}
