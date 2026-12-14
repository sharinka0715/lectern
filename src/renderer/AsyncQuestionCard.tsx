import { useContext, useRef, useState } from 'react';
import { ListChecks, PencilLine } from 'lucide-react';
import { t } from '../shared/i18n';
import type { ToolBlock } from '../shared/types';
import { isAsyncAnswerText, type AsyncQuestionAction } from '../shared/codex-async';
import { CodexAsyncContext, asyncQuestionState, type AsyncQuestionState } from './codex-async-scope';
import { imeOwnsKey, isEnterKey } from './enter-key';
import { reportActionError } from './diagnostics';
import './question-card.css';
import './answered-question.css';

type Asked = { question: string; options: string[]; index: number };
const errorText = (failure: unknown) => failure instanceof Error ? failure.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/u, '') : String(failure);

/**
 * Questions Codex CLI asked without stopping (request_user_input_async; shared/codex-async.ts), in the reply that asked
 * them, as the answered question card shows Claude Code's: each question and its answer (read from the reply that
 * carried it; Lectern's own, or one in the terminal, until it goes in), skipped, or not answered. While Codex can still
 * take an answer (its pane runs, no later prompt dropped them) an open question offers its suggested answers, an answer
 * of one's own and skip; a click is keys in Codex's async question view, or after the turn a message (async-answer.ts).
 */
export function AsyncQuestionCard({ tool, asked }: { tool: ToolBlock; asked: Asked[] }) {
  const scope = useContext(CodexAsyncContext);
  const [acting, setActing] = useState<{ index: number; pending: boolean; error?: string }>();
  // Each question's own answer as typed, and the questions with suggested answers whose field is open.
  const [drafts, setDrafts] = useState<Record<number, string>>({});
  const [writing, setWriting] = useState<number[]>([]);
  const composing = useRef(false);
  const rows = asked.map(row => ({ ...row, shown: asyncQuestionState(scope, tool.id, row) }));
  const open = rows.filter(row => row.shown.state === 'open');
  const blocked = !scope || scope.busy || !!acting?.pending;
  // A second click before the card shows the first one under way is no second answer.
  const inFlight = useRef(false);
  async function act(row: Asked, action: AsyncQuestionAction) {
    if (blocked || inFlight.current) return;
    inFlight.current = true;
    setActing({ index: row.index, pending: true });
    try {
      await scope!.answer({ call: tool.id, index: row.index, title: row.question, options: row.options }, action);
      setActing(undefined);
      setDrafts(({ [row.index]: _, ...rest }) => rest);
      setWriting(previous => previous.filter(index => index !== row.index));
    } catch (failure) {
      reportActionError(failure, '作答 Codex 非阻塞提问失败');
      setActing({ index: row.index, pending: false, error: errorText(failure) || t('codexAsync.unconfirmed') });
    } finally { inFlight.current = false; }
  }
  /** An open question: its suggested answers (each sends at once), one's own answer, skip. */
  function controls(row: Asked) {
    const editing = row.options.length === 0 || writing.includes(row.index);
    const value = drafts[row.index] ?? '';
    // Codex's own field sends the answer trimmed: so does this one, by either way.
    const valid = isAsyncAnswerText(value.trim());
    const send = () => { if (valid) void act(row, { kind: 'other', text: value.trim() }); };
    return <div className="async-question-controls">
      {row.options.length > 0 && <ul className="question-options">{row.options.map((label, at) => <li key={at}>
        <button className="question-option" type="button" disabled={blocked} data-async-option={at + 1} title={t('cards.submitsDirectly')}
          onClick={() => void act(row, { kind: 'option', label })}>
          <span className="question-mark" aria-hidden="true">{at + 1}</span><span className="question-option-copy"><strong>{label}</strong></span>
        </button></li>)}
        <li><button className="question-option" type="button" disabled={blocked} data-async-write="" aria-expanded={editing}
          onClick={() => setWriting(previous => previous.includes(row.index) ? previous : [...previous, row.index])}>
          <span className="question-mark" aria-hidden="true"><PencilLine size={12} /></span><span className="question-option-copy"><strong>{t('codexAsync.write')}</strong></span>
        </button></li></ul>}
      {editing && <div className="question-editor">
        <label><span>{t('codexAsync.writeLabel')}</span><textarea rows={1} value={value} disabled={blocked} autoComplete="off" spellCheck={false}
          autoFocus={row.options.length > 0} aria-invalid={!!value && !valid}
          onChange={event => { const text = event.target.value; setDrafts(previous => ({ ...previous, [row.index]: text })); }}
          onCompositionStart={() => { composing.current = true; }} onCompositionEnd={() => { composing.current = false; }}
          onKeyDown={event => {
            // Enter sends, Shift+Enter starts a new line.
            if (!isEnterKey(event) || event.shiftKey || event.repeat || imeOwnsKey(event.nativeEvent, composing.current)) return;
            event.preventDefault(); send();
          }} /></label>
        <div className="question-editor-actions">
          <button type="button" className="primary-button" disabled={blocked || !valid} data-async-send="" onClick={send}>{t('codexAsync.send')}</button>
          {!!value && !valid && <small>{t('codexAsync.invalid')}</small>}
        </div>
      </div>}
      <div className="async-question-actions">
        <button type="button" className="question-link" disabled={blocked} data-async-skip="" onClick={() => void act(row, { kind: 'skip' })}>{t('codexAsync.skip')}</button>
        {acting?.pending && acting.index === row.index && <span role="status">{t('codexAsync.sending')}</span>}
      </div>
    </div>;
  }
  const title = t('codexDialogs.asyncTitle');
  return <section className="answered-question async-question" data-tool-id={tool.id} data-question-state={open.length ? 'async-open' : 'async'}
    aria-label={title} aria-busy={!!acting?.pending}>
    <header><ListChecks size={14} aria-hidden="true" /><span>{title}</span>
      {rows.length > 1 && <span className="async-question-progress">{t('codexAsync.progress', { done: rows.length - open.length, total: rows.length })}</span>}</header>
    {open.length > 0 && <p className="async-question-note">{t(scope?.running ? 'codexAsync.liveNote' : 'codexAsync.afterNote')}</p>}
    <ol>{rows.map(row => <li key={row.index} data-async-question={row.index} data-async-state={row.shown.state}>
      <div className="answered-question-ask"><span className="answered-question-text">{row.question}</span></div>
      {row.shown.state === 'open' ? controls(row) : <Outcome shown={row.shown} />}
      {acting?.index === row.index && acting.error && <p className="question-error" role="alert">{acting.error}</p>}
    </li>)}</ol>
  </section>;
}

/** A question no longer open: its answer (marked while it still waits to go in), or why there is none. */
function Outcome({ shown }: { shown: AsyncQuestionState }) {
  if (shown.state === 'answered') return <div className="answered-question-answer">{shown.answer}
    {shown.waiting && <span className="answered-question-written async-question-waiting" title={t('codexAsync.waitingHint')}>{t('codexAsync.waiting')}</span>}</div>;
  if (shown.state === 'handled') return <div className="answered-question-answer" data-unanswered="" title={t('codexAsync.handledHint')}>{t('codexAsync.handled')}</div>;
  return <div className="answered-question-answer" data-unanswered="">{t(shown.state === 'skipped' ? 'chat.questionSkipped' : 'chat.questionNotAnswered')}</div>;
}
