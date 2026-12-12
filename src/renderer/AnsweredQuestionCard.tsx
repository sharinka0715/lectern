import { ListChecks } from 'lucide-react';
import { t } from '../shared/i18n';
import type { ToolBlock } from '../shared/types';
import { questionAnswers } from './answered-question';
import { toolDisplayState } from './reply-activities';
import './answered-question.css';

/** An AskUserQuestion the user is done with, in the reply where Claude asked it: each question and what
 * was answered (or that it was not), with the notes typed on it; or that it was cancelled, or put to a
 * discussion first. The live dialog is the question card above the input box (QuestionCard.tsx). */
export function AnsweredQuestionCard({ tool }: { tool: ToolBlock }) {
  const asked = asyncAsked(tool);
  if (asked) return <AsyncQuestionCard tool={tool} asked={asked} />;
  const state = toolDisplayState(tool);
  const answered = state === 'completed';
  const rows = questionAnswers(tool);
  const title = t(answered ? 'chat.questionAnswered' : state === 'cancelled' ? 'chat.questionCancelled' : 'chat.questionDiscussion');
  return <section className="answered-question" data-tool-id={tool.id} data-question-state={state} aria-label={title}>
    <header><ListChecks size={14} aria-hidden="true" /><span>{title}</span></header>
    {rows.length ? <ol>{rows.map((row, index) => <li key={index}>
      <div className="answered-question-ask">
        {row.header && <span className="answered-question-header">{row.header}</span>}
        <span className="answered-question-text">{row.question}</span>
      </div>
      {answered && (row.written === undefined
        ? <div className="answered-question-answer" data-unanswered={!row.answer || undefined}>{row.answer ?? t(row.skipped ? 'chat.questionSkipped' : 'chat.questionNotAnswered')}</div>
        // Antigravity CLI: the options picked, then what was typed in, marked as such.
        : <>{row.choices?.length ? <div className="answered-question-answer">{row.choices.join(', ')}</div> : null}
          <div className="answered-question-answer" data-written=""><span className="answered-question-written">{t('chat.questionWritten')}</span>{row.written}</div></>)}
      {answered && row.notes && <div className="answered-question-notes">{t('chat.questionNotes', { notes: row.notes })}</div>}
    </li>)}</ol> : answered && tool.result ? <p className="answered-question-raw">{tool.result}</p> : null}
  </section>;
}

/** Codex CLI's asynchronous questions (request_user_input_async; codex/async-questions.ts): the call's input with
 * `async: true`. */
function asyncAsked(tool: ToolBlock): { question: string; options: string[] }[] | undefined {
  try {
    const input = JSON.parse(tool.input) as { async?: unknown; questions?: unknown };
    if (input.async !== true || !Array.isArray(input.questions)) return undefined;
    return input.questions.flatMap(item => {
      const { question, options } = (item ?? {}) as { question?: unknown; options?: unknown };
      return typeof question === 'string' ? [{ question, options: Array.isArray(options) ? options.flatMap(option => typeof option?.label === 'string' ? [option.label as string] : []) : [] }] : [];
    });
  } catch { return undefined; }
}
/** Questions Codex asked without waiting: read only, the user answers in a later message. */
function AsyncQuestionCard({ tool, asked }: { tool: ToolBlock; asked: { question: string; options: string[] }[] }) {
  const title = t('codexDialogs.asyncTitle');
  return <section className="answered-question" data-tool-id={tool.id} data-question-state="async" aria-label={title}>
    <header><ListChecks size={14} aria-hidden="true" /><span>{title}</span></header>
    <ol>{asked.map((row, index) => <li key={index}>
      <div className="answered-question-ask"><span className="answered-question-text">{row.question}</span></div>
      {row.options.length > 0 && <div className="answered-question-notes">{t('codexDialogs.asyncOptions', { options: row.options.join(' · ') })}</div>}
    </li>)}</ol>
    <p className="answered-question-raw">{t('codexDialogs.asyncNote')}</p>
  </section>;
}
