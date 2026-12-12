import { SearchCheck } from 'lucide-react';
import { t } from '../shared/i18n';
import type { ToolBlock } from '../shared/types';
import { toolDisplayState } from './reply-activities';
import './review-card.css';

/** What a Codex CLI /review card says (codex/transcript.ts reviewStarted/reviewEnded): what it reviews, and once it
 * ended how many findings Codex reported (their priorities), its verdict and confidence. */
interface ReviewInput { hint?: string; target?: { type?: string; branch?: string; sha?: string; title?: string } }
interface ReviewResult { interrupted?: boolean; findings?: number; priorities?: (number | null)[]; correctness?: string; confidence?: number }
const parse = <T,>(text: string | undefined): T => { try { return (text ? JSON.parse(text) : {}) as T; } catch { return {} as T; } };

function targetText(input: ReviewInput): string | undefined {
  const target = input.target;
  if (target?.type === 'uncommittedChanges') return t('codexCommands.reviewUncommitted');
  if (target?.type === 'baseBranch' && target.branch) return t('codexCommands.reviewBranch', { branch: target.branch });
  if (target?.type === 'commit' && target.sha) return t('codexCommands.reviewCommit', { commit: target.title || target.sha.slice(0, 12) });
  return input.hint || undefined;
}

/** A /review in the reply where it ran (Codex CLI's review mode, entered and left in one turn): the reply's text after
 * it is the reviewer's findings. */
export function ReviewCard({ tool }: { tool: ToolBlock }) {
  const state = toolDisplayState(tool), input = parse<ReviewInput>(tool.input), result = parse<ReviewResult>(tool.result);
  const ended = state === 'completed' || state === 'error';
  const stopped = result.interrupted || state === 'error' || state === 'interrupted' || state === 'incomplete';
  const priorities = new Map<string, number>();
  for (const priority of result.priorities ?? []) { const key = priority === null ? '?' : `P${priority}`; priorities.set(key, (priorities.get(key) ?? 0) + 1); }
  const what = targetText(input);
  return <section className="review-card" data-tool-id={tool.id} data-review-state={stopped ? 'stopped' : ended ? 'done' : 'running'}>
    <header><SearchCheck size={14} aria-hidden="true" /><span>{t(stopped ? 'codexCommands.reviewStopped' : ended ? 'codexCommands.reviewDone' : 'codexCommands.reviewRunning')}</span></header>
    {what && <div className="review-card-target">{what}</div>}
    {ended && !stopped && <div className="review-card-result">
      <span data-review-findings>{t('codexCommands.reviewFindings', { count: result.findings ?? 0 })}</span>
      {[...priorities].sort().map(([key, count]) => <span key={key} className="review-card-priority">{count > 1 ? `${key} × ${count}` : key}</span>)}
      {result.correctness && <span>{t('codexCommands.reviewVerdict', { verdict: result.correctness })}</span>}
      {result.confidence !== undefined && <span>{t('codexCommands.reviewConfidence', { confidence: result.confidence.toFixed(2) })}</span>}
    </div>}
  </section>;
}
