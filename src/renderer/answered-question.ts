import type { QuestionAnswer, ToolBlock } from '../shared/types';

/** Each `"question"="answer"` pair of Claude Code's result text (2.1.300 on: "Your questions have been
 * answered: …", "The user answered: …"), with the notes it quotes after one. */
const PAIR = /"((?:[^"\\]|\\.)*)"="((?:[^"\\]|\\.)*)"(?:(?: selected preview:\n[\s\S]*?)? notes: ([^\n]*?)(?=, "|\. Read the answers|\. You can now|$))?/gu;

const unquote = (value: string) => value.replace(/\\(.)/gu, '$1');

/** The questions of an AskUserQuestion's input, in order, with their options' labels and whether several may be picked. */
function asked(tool: ToolBlock): { question: string; header?: string; options: string[]; multi: boolean }[] {
  try {
    const questions = (JSON.parse(tool.input) as { questions?: unknown }).questions;
    if (!Array.isArray(questions)) return [];
    return questions.flatMap(item => {
      const { question, header, options, multiSelect } = (item ?? {}) as Record<string, unknown>;
      const labels = Array.isArray(options) ? options.flatMap(option => typeof (option as { label?: unknown })?.label === 'string' ? [(option as { label: string }).label] : []) : [];
      return typeof question === 'string' && question ? [{ question, ...(typeof header === 'string' && header && { header }), options: labels, multi: multiSelect === true }] : [];
    });
  } catch { return []; }
}

/** Antigravity CLI's result: one "A<n>: <answer>" per question, in order ("User Skipped" for one skipped); undefined
 * for any other text. */
function agyAnswers(text: string): string[] | undefined {
  const answers: string[] = [];
  let rest = text;
  for (let n = 1; rest.startsWith(`A${n}: `); n++) {
    const body = rest.slice(`A${n}: `.length), next = body.indexOf(`\nA${n + 1}: `);
    answers.push((next < 0 ? body : body.slice(0, next)).trimEnd());
    rest = next < 0 ? '' : body.slice(next + 1);
  }
  return answers.length && !rest ? answers : undefined;
}

/** An agy answer as the options picked and what was typed in: agy joins the picks of a multi-select question, then the
 * typed text, with ", " (option labels may hold ", " themselves: the longest label that fits first). */
function agyPicks(answer: string, options: string[], multi: boolean): Pick<QuestionAnswer, 'written' | 'choices'> {
  if (options.includes(answer)) return {};
  if (!multi) return { written: answer };
  const longest = [...options].sort((a, b) => b.length - a.length), choices: string[] = [];
  let rest = answer;
  for (let option = longest.find(label => rest === label || rest.startsWith(label + ', ')); option && rest; option = longest.find(label => rest === label || rest.startsWith(label + ', '))) {
    choices.push(option);
    rest = rest.slice(option.length + 2);
  }
  return rest ? { written: rest, ...(choices.length && { choices }) } : {};
}

/** What the card shows for each question: Claude Code's record of the answers when the result has one,
 * else the questions asked with the answers read from the result text (none, for a cancelled one). */
export function questionAnswers(tool: ToolBlock): QuestionAnswer[] {
  if (tool.answers?.length) return tool.answers;
  const rows = asked(tool);
  const plain = rows.map(({ question, header }) => ({ question, ...(header && { header }) }));
  if (tool.isError || !tool.result) return plain;
  const agy = agyAnswers(tool.result);
  if (agy && rows.length) return rows.map(({ options, multi }, index) => {
    const answer = agy[index];
    if (answer === 'User Skipped') return { ...plain[index], skipped: true };
    return answer === undefined ? plain[index] : { ...plain[index], answer, ...agyPicks(answer, options, multi) };
  });
  const found = new Map<string, { answer: string; notes?: string }>();
  for (const match of tool.result.matchAll(PAIR)) {
    const notes = match[3]?.trim();
    found.set(unquote(match[1]), { answer: unquote(match[2]), ...(notes && { notes }) });
  }
  if (!rows.length) return [...found].map(([question, value]) => ({ question, ...value }));
  return plain.map(row => ({ ...row, ...found.get(row.question) }));
}
