import { backgroundParts, runStart, type BackgroundCounts, type SessionActivity } from '../shared/activity';
import { joinList, t } from '../shared/i18n';

export interface PendingBackground { agents: number; workflows: number; at?: string }

/**
 * What runs besides Claude's reply: background shells, subagents and monitors from
 * the transcript, and the subagents and workflows the last turn_duration record
 * left pending.
 *
 * Claude Code's own state cross-checks the transcript, which has no record of
 * work that died with an earlier process: "idle" means no background shells,
 * subagents or workflows (monitors are not part of it), "shell" means background
 * shells but no subagents or workflows. Work started before the current process
 * (`since`, its registration time) is not counted either; a subagent resumed in
 * this process counts from its resume.
 *
 * `listed` (Claude Code 2.1.310+, core/subagent-status.ts): the activity lists every
 * subagent with the state its meta file gives, already checked against the process;
 * the subagents counted are exactly the running ones it lists, as the activity card and
 * the task column show them.
 *
 * `nativeShells` (Antigravity CLI, agy/screen.ts `tasks`): how many background commands agy lists
 * under its box as running, its "shell" state; the count then, as a command started on a transcript
 * page not loaded yet is in it and one killed with an earlier agy process (no end record) is not.
 */
export function backgroundCounts(activity: readonly SessionActivity[], pending?: PendingBackground, native?: string, since?: number, listed = false,
  nativeShells?: number, nativeAgents?: number): BackgroundCounts {
  const current = (at?: string) => since === undefined || !at || Date.parse(at) >= since - 1000;
  const running = activity.filter(item => item.status === 'running' && (item.kind === 'monitor' || item.kind === 'schedule' || item.background === true) && (listed && item.kind === 'agent' || current(runStart(item))));
  const count = (kind: SessionActivity['kind']) => running.filter(item => item.kind === kind).length;
  const shellsAllowed = native !== 'idle', delegationAllowed = native !== 'idle' && native !== 'shell';
  const waiting = pending && current(pending.at) ? pending : undefined;
  const schedules = count('schedule');
  const shells = !shellsAllowed ? 0 : nativeShells !== undefined ? Math.max(0, nativeShells - schedules) : count('shell');
  const transcriptAgents = listed ? count('agent') : delegationAllowed ? Math.max(count('agent'), waiting?.agents ?? 0) : 0;
  const agents = Math.max(transcriptAgents, nativeAgents ?? 0);
  return {
    shells, monitors: count('monitor'),
    agents,
    workflows: delegationAllowed ? waiting?.workflows ?? 0 : 0,
    ...(schedules && { schedules }),
    ...(!shells && !schedules && native === 'shell' && { unknownShells: true }),
  };
}

/** Antigravity CLI ends its background commands when it exits and writes no end record for them: one of the
 * conversation's own started before the current agy process (`since`, its start, known to about a second) no longer
 * runs, its end unknown. One started within a second or two of a restart may be missed; the count is agy's list. */
export function endedWithEarlierProcess(activity: SessionActivity[], since: number | undefined): SessionActivity[] {
  if (since === undefined) return activity;
  return activity.map(item => (item.kind === 'shell' || item.kind === 'schedule') && item.background === true && !item.subagent && item.status === 'running'
    && Date.parse(runStart(item) ?? '') < since - 1000 ? { ...item, status: 'unobserved' } : item);
}

/** The sidebar and title bar show this detail after Claude's reply. */
export function backgroundSummary(activity: readonly SessionActivity[], pending?: PendingBackground, native?: string, since?: number, listed = false): string | undefined {
  return countsSummary(backgroundCounts(activity, pending, native, since, listed));
}
export function countsSummary(counts: BackgroundCounts): string | undefined {
  const parts = backgroundParts(counts);
  if (!parts.length) return;
  const text = joinList(parts);
  return t(/[A-Za-z]$/.test(text) ? 'core.stillRunningLatin' : 'core.stillRunning', { what: text });
}

/**
 * The banner above the conversation once its latest turn is over: the background subagents and
 * workflows still going, from the same counts as the sidebar (backgroundCounts), so with Claude Code
 * 2.1.310+ exactly the running background subagents of the activity card, now. Not turn_duration's
 * `pendingBackgroundAgentCount`, a count as of when that record was written: it takes in subagents
 * launched in any earlier turn, ended ones whose notice was not delivered yet, one whose own subagent
 * still runs (its report held), but not one that ended its turn while its own background shells run
 * (notified as waiting on them; it resumes when they report), which the card shows waiting and counts.
 */
export function backgroundNotice(counts: BackgroundCounts | undefined): string | undefined {
  const agents = counts?.agents ?? 0, workflows = counts?.workflows ?? 0;
  if (!agents && !workflows) return;
  const parts = [agents && t('core.backgroundAgents', { count: agents }), workflows && t('core.workflows', { count: workflows })]
    .filter((part): part is string => !!part);
  return t('core.turnEndedRunning', { what: joinList(parts), count: agents + workflows });
}
