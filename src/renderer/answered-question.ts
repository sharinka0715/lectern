import type { QuestionAnswer, ToolBlock } from '../shared/types';

/** Each `"question"="answer"` pair of Claude Code's result text (2.1.300 on: "Your questions have been
 * answered: …", "The user answered: …"), with the notes it quotes after one. */
const PAIR = /"((?:[^"\\]|\\.)*)"="((?:[^"\\]|\\.)*)"(?:(?: selected preview:\n[\s\S]*?)? notes: ([^\n]*?)(?=, "|\. Read the answers|\. You can now|$))?/gu;

const unquote = (value: string) => value.replace(/\\(.)/gu, '$1');

/** The questions of an AskUserQuestion's input, in order. */
function asked(tool: ToolBlock): { question: string; header?: string }[] {
  try {
    const questions = (JSON.parse(tool.input) as { questions?: unknown }).questions;
    if (!Array.isArray(questions)) return [];
    return questions.flatMap(item => {
      const { question, header } = (item ?? {}) as Record<string, unknown>;
      return typeof question === 'string' && question ? [{ question, ...(typeof header === 'string' && header && { header }) }] : [];
    });
  } catch { return []; }
}

/** What the card shows for each question: Claude Code's record of the answers when the result has one,
 * else the questions asked with the answers read from the result text (none, for a cancelled one). */
export function questionAnswers(tool: ToolBlock): QuestionAnswer[] {
  if (tool.answers?.length) return tool.answers;
  const rows = asked(tool);
  if (tool.isError || !tool.result) return rows;
  const found = new Map<string, { answer: string; notes?: string }>();
  for (const match of tool.result.matchAll(PAIR)) {
    const notes = match[3]?.trim();
    found.set(unquote(match[1]), { answer: unquote(match[2]), ...(notes && { notes }) });
  }
  if (!rows.length) return [...found].map(([question, value]) => ({ question, ...value }));
  return rows.map(row => ({ ...row, ...found.get(row.question) }));
}
