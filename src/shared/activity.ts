import { t } from './i18n';

/** `schedule`: Antigravity CLI's schedule tool, a timer or cron that sends the agent its prompt each time it fires. */
export type ActivityKind = 'agent' | 'shell' | 'monitor' | 'schedule';
/** `interrupted`: a subagent whose meta file never said it finished, while the process that ran it
 * is gone (it exited or crashed mid-run; Claude Code 2.1.310+, core/subagent-status.ts). */
export type ActivityState = 'running' | 'completed' | 'failed' | 'stopped' | 'interrupted' | 'unobserved';

export interface SessionActivity {
  id: string;
  kind: ActivityKind;
  status: ActivityState;
  title: string;
  taskId?: string;
  command?: string;
  /** Where a shell or monitor ran: Claude Code's working directory when it was called. */
  cwd?: string;
  prompt?: string;
  agentType?: string;
  model?: string;
  background?: boolean;
  startedAt?: string;
  updatedAt?: string;
  /** The end of the latest run; absent while running again after a resume. */
  endedAt?: string;
  /** A subagent whose turn ended while background work of its own runs (a background shell it started,
   * a subagent it launched): Claude Code resumes it when that work reports, so it is still running
   * (shown as waiting for it; core/subagent-status.ts awaitingOwnWork). */
  awaitingOwnWork?: boolean;
  /** A finished or stopped subagent resumed with SendMessage: when its latest run began. */
  resumedAt?: string;
  /** How many times it was resumed. */
  resumes?: number;
  /** Time spent running before the latest resume, without the gaps between runs. */
  priorRunMs?: number;
  timeoutMs?: number;
  /** Bash input timeout for the inline card; background tasks use the result's timeoutMs. */
  foregroundTimeoutMs?: number;
  exitCode?: number;
  toolUses?: number;
  tokens?: number;
  output?: string;
  /** A foreground command's line count so far, where the CLI's screen does not show it (Antigravity CLI). */
  outputLines?: number;
  /** A schedule's rule: a one-shot timer's delay, or a cron's expression and how many times it may fire; `daemon`: it
   * keeps firing after the task that set it is done. `runs`: how many times it fired so far. */
  schedule?: { delaySeconds?: number; cron?: string; maxRuns?: number; daemon?: boolean; runs?: number };
  summary?: string;
  /** A running subagent: Claude Code's progress label ("正在编辑 hp.py"), read off the task rows
   * below the input box, where it updates about every 30 s (core/agent-progress.ts). */
  progress?: string;
  /** A background shell a subagent started (its own transcript records it, not the main one):
   * that subagent's agent ID and, where known, its description (core/subagent-shells.ts). */
  subagent?: { id: string; title?: string };
  events: { key: string; text: string; at?: string }[];
}

/** Background work of a live conversation (see core/background-work.ts). */
export interface BackgroundCounts {
  shells: number; agents: number; monitors: number; workflows: number;
  /** Running scheduled timers or crons (Antigravity CLI's schedule tool). */
  schedules?: number;
  /** Claude Code reports background shells the transcript has no record of. */
  unknownShells?: boolean;
}

/** "1 个终端", "2 个子代理", …: the parts with a count, in a fixed order. */
export function backgroundParts(counts: BackgroundCounts | undefined): string[] {
  if (!counts) return [];
  const parts = [counts.shells && t('core.backgroundShells', { count: counts.shells }), counts.agents && t('core.subagents', { count: counts.agents }),
    counts.monitors && t('core.monitors', { count: counts.monitors }), counts.workflows && t('core.workflows', { count: counts.workflows }),
    counts.schedules && t('core.schedules', { count: counts.schedules })]
    .filter((part): part is string => !!part);
  if (counts.unknownShells) parts.unshift(t('core.backgroundShell'));
  return parts;
}

/** When the current (or last) run began: the launch, or the latest resume. */
export const runStart = (item: Pick<SessionActivity, 'startedAt' | 'resumedAt'>) => item.resumedAt ?? item.startedAt;

/** `list` newest first by when its latest run began (`runStart`). Entries without a
 * readable time keep their places and the others fill the rest; equal times keep their order. */
function newestRunFirst<T extends Pick<SessionActivity, 'startedAt' | 'resumedAt'>>(list: readonly T[]): T[] {
  const timed = list.flatMap((entry, index) => {
    const start = runStart(entry), ms = start ? Date.parse(start) : NaN;
    return Number.isNaN(ms) ? [] : [{ entry, index, ms }];
  });
  const sorted = [...timed].sort((a, b) => b.ms - a.ms || a.index - b.index), result = [...list];
  timed.forEach((slot, rank) => { result[slot.index] = sorted[rank].entry; });
  return result;
}

/** The order of the activity card's sections and the task column's groups: running ones
 * first, then ended ones, each newest first by its latest start (the launch or the latest resume). */
export function runOrder<T extends Pick<SessionActivity, 'status' | 'startedAt' | 'resumedAt'>>(list: readonly T[]): T[] {
  return [...newestRunFirst(list.filter(entry => entry.status === 'running')), ...newestRunFirst(list.filter(entry => entry.status !== 'running'))];
}

/** Time spent running across the launch and every resume, up to `now` while running. */
/** A schedule's rule in words: "5 秒后触发一次", or "按 0 9 * * * 重复 · 最多 3 次 · 已触发 1 次". */
export function scheduleRule(schedule: NonNullable<SessionActivity['schedule']>, runs = true): string {
  const span = (seconds: number) => seconds % 3600 === 0 ? t('activity.scheduleHours', { count: seconds / 3600 })
    : seconds % 60 === 0 ? t('activity.scheduleMinutes', { count: seconds / 60 }) : t('activity.scheduleSeconds', { count: seconds });
  return [schedule.cron ? t('activity.scheduleCron', { cron: schedule.cron }) : schedule.delaySeconds !== undefined ? t('activity.scheduleOnce', { time: span(schedule.delaySeconds) }) : '',
    schedule.maxRuns !== undefined && t('activity.scheduleMaxRuns', { count: schedule.maxRuns }), schedule.daemon && t('activity.scheduleDaemon'),
    runs && schedule.cron && schedule.runs ? t('activity.scheduleRuns', { count: schedule.runs }) : ''].filter(Boolean).join(' · ');
}

export function runningMs(item: SessionActivity, now: number): number | undefined {
  const start = runStart(item);
  if (!start || (!item.endedAt && item.status !== 'running')) return;
  return (item.priorRunMs ?? 0) + Math.max(0, (item.endedAt ? Date.parse(item.endedAt) : now) - Date.parse(start));
}

/** The parts of a section header's tally: "2 运行中", "3 完成" (a resumed subagent runs again);
 * failed and interrupted ones are named: "3 结束（1 失败）", "3 结束（1 中断）". */
export function activityTallyParts(items: readonly Pick<SessionActivity, 'status'>[]): string[] {
  const running = items.filter(item => item.status === 'running').length;
  const failed = items.filter(item => item.status === 'failed').length, ended = items.length - running;
  const interrupted = items.filter(item => item.status === 'interrupted').length;
  const endedPart = failed && interrupted ? t('activity.endedFailedInterrupted', { ended, failed, interrupted })
    : failed ? t('activity.endedFailed', { ended, failed }) : interrupted ? t('activity.endedInterrupted', { ended, interrupted }) : t('activity.completed', { count: ended });
  return [running && t('activity.running', { count: running }), ended && endedPart].filter((part): part is string => !!part);
}

/** A section header of the activity card: "2 运行中 · 3 完成". */
export const activityTally = (items: readonly Pick<SessionActivity, 'status'>[]) => activityTallyParts(items).join(' · ');

/** Claude Code shows a foreground shell inline in the transcript; only background
 * shells (run_in_background, or moved there with Ctrl+B) are tasks of their own. */
export function panelActivities(items: readonly SessionActivity[]): SessionActivity[] {
  return items.filter(item => item.kind !== 'shell' || item.background === true);
}

export interface LiveShell { command?: string; title?: string; cwd?: string; startedAt?: string; timeoutMs?: number; lines?: number;
  /** The session waits for a permission or other native prompt: the command has not run yet. */
  waiting?: boolean }
/** Foreground shells still running, keyed by tool_use id. */
export function liveShells(items: readonly SessionActivity[]): ReadonlyMap<string, LiveShell> {
  return new Map(items.filter(item => item.kind === 'shell' && item.background !== true && item.status === 'running')
    .map(item => {
      const first = item.command?.split('\n', 1)[0];
      return [item.id, { command: item.command, title: item.title === first || item.title === first?.slice(0, 200) ? undefined : item.title,
        cwd: item.cwd, startedAt: item.startedAt, timeoutMs: item.foregroundTimeoutMs, ...(item.outputLines !== undefined && { lines: item.outputLines }) }];
    }));
}

export function liveShellDuration(ms: number, wholeMinutes = false): string {
  if (!Number.isFinite(ms)) return '';
  if (wholeMinutes && ms % 60_000 === 0) return t('chat.minutes', { m: ms / 60_000 });
  const seconds = Math.floor(ms / 1000);
  return seconds >= 60 ? t('chat.minutesSeconds', { m: Math.floor(seconds / 60), s: seconds % 60 }) : t('chat.seconds', { s: seconds });
}

/** Claude Code's own progress for a running foreground command, from its screen.
 * The count follows the last displayed command line, which may end in "…". */
export function shellScreenLines(viewport: string, command: string): number | undefined {
  const [first, ...continuation] = command.split('\n').map(line => line.trim());
  const rows = viewport
    .replace(/\x1b\](?:[^\x07\x1b\x9c]|\x1b(?!\\))*(?:\x07|\x1b\\|\x9c)/g, '')
    .replace(/\x1b\[[0-9;]*m/g, '')
    .split('\n');
  const countAt = (row: string, expected: string) => {
    const match = /^(.+?) \([^()]*· (\d+) lines?\)$/u.exec(row);
    if (!match) return;
    const text = match[1].trim();
    const clipped = text.endsWith('…');
    const shown = clipped ? text.slice(0, -1).trimEnd() : text;
    if (shown && (clipped ? expected.startsWith(shown) : expected === shown)) return Number(match[2]);
  };
  let found: number | undefined;
  for (const [index, line] of rows.entries()) {
    const start = /^\s*(?:⎿\s+)?\$ (.+)$/u.exec(line);
    if (!start) continue;
    const shown = start[1].trim();
    let count = countAt(shown, first);
    if (count === undefined && shown === first && continuation.length && index + continuation.length < rows.length &&
        continuation.slice(0, -1).every((expected, offset) => rows[index + offset + 1].trim() === expected)) {
      count = countAt(rows[index + continuation.length].trim(), continuation.at(-1)!);
    }
    if (count === undefined) continue;
    if (found !== undefined) return; // ambiguous: two such commands on screen
    found = count;
  }
  return found;
}
