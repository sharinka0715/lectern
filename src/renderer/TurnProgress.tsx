import { useEffect, useRef, useState } from 'react';
import { Clock } from 'lucide-react';
import type { CompactReceipt, SessionSnapshot } from '../shared/types';
import { liveShellDuration } from '../shared/activity';
import { tip } from './Tooltip';
import { useAgentWords } from './agents';
import './turn-progress.css';
import { dateTimeText, formatNumber, t } from '../shared/i18n';

const numbers = { format: (value: number) => formatNumber(value) };
function tokenText(tokens: NonNullable<CompactReceipt['lastObservedTokens']>) {
  return `${tokens.direction === 'up' ? '↑ ' : tokens.direction === 'down' ? '↓ ' : ''}${tokens.display} tokens`;
}
function duration(ms: number) {
  if (ms < 1000) return `${ms}ms`;
  const seconds = Math.floor(ms / 1000);
  return [seconds >= 3600 && `${Math.floor(seconds / 3600)}h`, seconds >= 60 && `${Math.floor(seconds / 60) % 60}m`, `${seconds % 60}s`].filter(Boolean).join(' ');
}

/** A token count in short: 1,234,567 → 1.2M, 387,230 → 387.2k, 980 → 980. */
function shortTokens(tokens: number) {
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1).replace(/\.0$/u, '')}M`;
  if (tokens >= 1000) return `${(tokens / 1000).toFixed(1).replace(/\.0$/u, '')}k`;
  return String(tokens);
}

/** The last compaction, closed: what it was, how long it took, the context on each side and (where the CLI records
 * it) its own usage; open: the exact figures and where they come from. Nothing is shown that the records lack. */
function CompactSummary({ receipt }: { receipt: CompactReceipt }) {
  const { preTokens, postTokens, durationMs, trigger, timestamp, usage } = receipt, words = useAgentWords();
  const input = usage && usage.inputTokens + (usage.cacheReadTokens ?? 0);
  return <details className="turn-progress turn-progress-receipt" data-compact-receipt={receipt.id}>
    <summary>
      {/* A rewind's summary says what it summarized, as Claude Code's "Summarized N messages from this point". */}
      <span>{receipt.summarize ? t('telemetry.summarizeDone', { direction: receipt.summarize, count: receipt.messagesSummarized ?? -1 }) : t('telemetry.compactDone')}</span>
      {receipt.precomputed ? <span {...tip(t('telemetry.compactPrecomputed'), t('telemetry.compactPrecomputedTip', words))}>{t('telemetry.compactPrecomputed')}</span>
        : durationMs !== undefined && <span title={t('telemetry.nativeDuration', { ms: numbers.format(durationMs) })}>{t('telemetry.compactTook', { duration: duration(durationMs) })}</span>}
      {preTokens !== undefined && <span data-compact-context>{postTokens !== undefined
        ? t('telemetry.compactContext', { before: shortTokens(preTokens), after: shortTokens(postTokens) }) : t('telemetry.compactBefore', { before: shortTokens(preTokens) })}</span>}
      {usage && input !== undefined && <span data-compact-usage>{t('telemetry.compactUsage', { input: shortTokens(input), output: shortTokens(usage.outputTokens) })}</span>}
      {receipt.lastObservedTokens && <span>{t('telemetry.lastEstimate', { tokens: tokenText(receipt.lastObservedTokens) })}</span>}
    </summary>
    <div className="turn-progress-facts">
      {receipt.userContext && <p data-summary-context>{t('telemetry.summarizeContext', { context: receipt.userContext })}</p>}
      <p>{t(trigger === 'auto' ? 'telemetry.compactAuto' : trigger === 'manual' ? 'telemetry.compactManual' : 'telemetry.compactSession')}{timestamp && <>{t('telemetry.compactAt')}<time dateTime={timestamp}>{dateTimeText(timestamp)}</time></>}{t('telemetry.compactSource')}</p>
      {(preTokens !== undefined || postTokens !== undefined) && <p>{t('telemetry.contextScale', {
        before: preTokens === undefined ? t('telemetry.beforeUnknown') : t('telemetry.beforeTokens', { tokens: numbers.format(preTokens) }),
        after: postTokens === undefined ? t('telemetry.afterUnknown') : t('telemetry.afterTokens', { tokens: numbers.format(postTokens) }) })}</p>}
      <p>{usage && input !== undefined ? t('telemetry.compactUsageDetail', { input: numbers.format(input), cached: numbers.format(usage.cacheReadTokens ?? 0), output: numbers.format(usage.outputTokens) })
        : t('telemetry.compactNoUsage', words)}</p>
    </div>
  </details>;
}

const dots = <svg viewBox="0 0 16 16" width="16" height="16" focusable="false" aria-hidden="true" className="turn-progress-dots">
  <circle cx="8" cy="2.5" r="1.6" /><circle cx="4" cy="4.3" r="1.35" opacity=".7" /><circle cx="2.6" cy="8.3" r="1" opacity=".48" />
</svg>;

/** How long a reply runs with no progress row read before the 正在回复 stand-in comes up in an empty spot. */
export const STAND_IN_AFTER_MS = 800;
/** Whether the 正在回复 stand-in shows: at once where a pill was showing (a progress row missed for a read keeps
 * the pill in place), otherwise only once the reply has run STAND_IN_AFTER_MS with no row. Shown at once, it popped
 * in as an answered card left and out again as the reply ended: the input area eased twice (content-fade-e2e). */
function useStandIn(wanted: boolean, pill: boolean) {
  const [late, setLate] = useState(false), shown = useRef(false);
  useEffect(() => {
    if (!wanted) { setLate(false); return; }
    const timer = setTimeout(() => setLate(true), STAND_IN_AFTER_MS);
    return () => clearTimeout(timer);
  }, [wanted]);
  const show = wanted && (late || shown.current);
  useEffect(() => { shown.current = pill || show; });
  return show;
}

/** The pill above the input box: the native progress row while a reply runs (verb, time, tokens), or, while one
 * runs with no such row read (Antigravity's screen, a catch-up read, a settings menu in the way), the same pill
 * saying 正在回复: the breadcrumbs keep that state quiet, so it is always written near the input box. */
export function TurnProgress({ snapshot, working }: { snapshot?: Pick<SessionSnapshot, 'sessionId' | 'turnProgress' | 'lastCompact' | 'sleeping' | 'sleepDurationMs'> | null; working?: boolean }) {
  const live = snapshot?.turnProgress, words = useAgentWords(), sleeping = !live && !!working && !!snapshot?.sleeping;
  const standIn = useStandIn(!live && !sleeping && !!working, !!live || sleeping);
  if (sleeping) {
    const wait = snapshot?.sleepDurationMs ? liveShellDuration(snapshot.sleepDurationMs) : '';
    return <div className="turn-progress turn-progress-live turn-progress-sleeping" data-turn-progress="sleeping"
      {...tip(t('telemetry.sleeping'), t('telemetry.sleepingHelp', words))}>
      <Clock size={13} className="turn-progress-sleep-icon" aria-hidden="true" />
      <span role="status" className="turn-progress-label">{t('app.statusSleeping')}</span>
      {wait && <span className="turn-progress-count">{wait}</span>}
    </div>;
  }
  if (!live && standIn) return <div className="turn-progress turn-progress-live" data-turn-progress="working">
    {dots}<span role="status" className="turn-progress-label">{t('app.statusWorking')}</span>
  </div>;
  if (!live) return snapshot?.lastCompact ? <CompactSummary key={`${snapshot.sessionId}:${snapshot.lastCompact.id}`} receipt={snapshot.lastCompact} /> : null;
  const { activity, compactPhase, elapsed, tokens, detail } = live;
  const label = compactPhase === 'compacting' ? 'Compacting session' : activity;
  const title = [t('telemetry.screenActivity', { activity }), elapsed ? t('telemetry.screenElapsed', { elapsed }) : t('telemetry.noScreenElapsed'),
    t(tokens ? 'telemetry.tokensEstimated' : 'telemetry.noScreenTokens')].join('\n');
  return <div className="turn-progress turn-progress-live" data-turn-progress={compactPhase ?? 'running'}
    {...tip(t(compactPhase === 'compacting' ? 'telemetry.compacting' : 'telemetry.turnProgress'),
      `${t(compactPhase === 'compacting' ? 'telemetry.compactingHelp' : 'telemetry.progressHelp', words)}\n${title}`)}>
    {dots}
    <span role="status" className="turn-progress-label">{label}</span>
    {elapsed && <span className="turn-progress-count" aria-label={t('telemetry.screenElapsed', { elapsed })}>{elapsed}</span>}
    {tokens && <span className="turn-progress-count" aria-label={t('telemetry.screenEstimate', { tokens: tokenText(tokens) })}>{tokenText(tokens)}</span>}
    {detail && <span className="turn-progress-detail">{detail}</span>}
  </div>;
}
