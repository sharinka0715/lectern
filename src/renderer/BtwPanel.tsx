import { memo, useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight, Copy, Eraser, GitFork, Loader2, MessageCircleQuestion, X } from 'lucide-react';
import { btwText, type BtwLine, type BtwRun, type BtwState } from '../shared/btw';
import type { TurnAction } from '../shared/turn-controls';
import { copyWithToast } from './ContextMenu';
import { t } from '../shared/i18n';
import { useAgent, useAgentWords } from './agents';
import './btw-panel.css';

const runClass = (run: BtwRun) => ['btw-run', run.bold && 'b', run.italic && 'i', run.underline && 'u', run.dim && 'dim', run.code && 'code',
  run.tone && `tone-${run.tone}`].filter(Boolean).join(' ');

/** A line of the answer: its indent kept, a list item's continuation lined up after its marker. */
function AnswerLine({ line }: { line: BtwLine }) {
  if (!line.runs.length) return <div className="btw-line btw-blank" aria-hidden="true"/>;
  const hang = line.hang ?? 0;
  return <div className="btw-line" style={{ paddingInlineStart: `${line.indent + hang}ch`, textIndent: hang ? `-${hang}ch` : undefined }}>
    {line.runs.map((run, i) => <span key={i} className={runClass(run)}>{run.text}</span>)}
  </div>;
}

// A busy main conversation can refresh several times a second. Answers
// arrive as immutable line arrays independent of the main transcript.
const AnswerLines = memo(function AnswerLines({ lines }: { lines?: BtwLine[] }) {
  return <div className="btw-lines">{lines?.map((line, i) => <AnswerLine key={i} line={line}/>)}</div>;
});

/**
 * Claude Code's /btw side question over the input box, like its own panel: the question, its answer
 * (Claude Code's rendering), the earlier ones to browse, copy, fork into a background agent, clear
 * the earlier ones. The conversation goes on meanwhile; nothing of this goes into it.
 */
export function BtwPanel({ state, busy, act }: { state?: BtwState; busy: boolean; act: (action: TurnAction) => void }) {
  const agent = useAgent(), words = useAgentWords();
  const exchanges = state?.exchanges ?? [];
  const [index, setIndex] = useState(exchanges.length - 1);
  // A new side question shows at once.
  useEffect(() => setIndex(exchanges.length - 1), [exchanges.length, exchanges.at(-1)?.id]);
  if (!state?.open || !exchanges.length) return null;
  const at = Math.min(Math.max(index, 0), exchanges.length - 1), exchange = exchanges[at];
  const newest = at === exchanges.length - 1;
  const working = !!state.busy || exchanges.some(e => e.status === 'asking' || e.status === 'answering');
  const canFork = newest && exchange.status === 'done' && !!exchange.native && !exchange.forked && !working;
  const canClear = newest && exchanges.length > 1 && exchange.status === 'done' && !!exchange.native && !working;
  const browse = (step: number) => setIndex(Math.min(Math.max(at + step, 0), exchanges.length - 1));
  return <section className="btw-panel" aria-label={t('composer.btwTitle')} data-btw-status={exchange.status}
    onKeyDown={event => {
      if (event.key === 'Escape' && !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey) { event.preventDefault(); act({ kind: 'btwClose' }); return; }
      if (!event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return;
      if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') { event.preventDefault(); browse(event.key === 'ArrowLeft' ? -1 : 1); }
    }}>
    <header>
      <MessageCircleQuestion size={15}/><strong>{t('composer.btwTitle')}</strong>
      {exchanges.length > 1 && <span className="btw-browse">
        <button type="button" disabled={at === 0} aria-label={t('composer.btwEarlier')} onClick={() => browse(-1)}><ChevronLeft size={14}/></button>
        <span data-btw-position>{at + 1}/{exchanges.length}</span>
        <button type="button" disabled={newest} aria-label={t('composer.btwLater')} onClick={() => browse(1)}><ChevronRight size={14}/></button>
      </span>}
      <button type="button" className="btw-close" aria-label={t('composer.btwClose')} title={t('composer.btwCloseTip')}
        disabled={busy && !working} onClick={() => act({ kind: 'btwClose' })}><X size={15}/></button>
    </header>
    <blockquote className="btw-question" data-btw-question>{exchange.question}</blockquote>
    <div className="btw-answer" data-btw-answer aria-live="polite">
      {exchange.status === 'asking' || exchange.status === 'answering' ? <p className="btw-note"><Loader2 size={13} className="rotating"/>{t(exchange.status === 'asking' ? 'composer.btwAsking' : 'composer.btwAnswering', words)}</p>
        : exchange.status === 'failed' ? <p className="btw-note btw-error">{exchange.error ?? t('composer.btwFailed')}</p>
        : exchange.status === 'cancelled' ? <p className="btw-note">{t('composer.btwCancelled')}</p>
        : <AnswerLines lines={exchange.answer}/>}
    </div>
    <footer>
      <span className="btw-hint">{exchange.forked ? t('composer.btwForked') : t(agent === 'agy' ? 'composer.btwHintAgy' : agent === 'codex' ? 'composer.btwHintCodex' : 'composer.btwHint')}</span>
      {exchange.status === 'done' && <button type="button" onClick={() => void copyWithToast(btwText(exchange.answer ?? []))}><Copy size={13}/>{t('composer.btwCopy')}</button>}
      {canFork && <button type="button" disabled={busy} title={t('composer.btwForkTip')} onClick={() => act({ kind: 'btwFork' })}>
        {state.busy === 'fork' ? <Loader2 size={13} className="rotating"/> : <GitFork size={13}/>}{t('composer.btwFork')}</button>}
      {canClear && <button type="button" disabled={busy} title={t('composer.btwClearTip')} onClick={() => act({ kind: 'btwClear' })}>
        {state.busy === 'clear' ? <Loader2 size={13} className="rotating"/> : <Eraser size={13}/>}{t('composer.btwClear')}</button>}
    </footer>
  </section>;
}
