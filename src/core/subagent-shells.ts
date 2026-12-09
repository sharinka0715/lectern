import { runStart, type SessionActivity } from '../shared/activity';
import type { SubagentFile } from '../shared/types';
import { outputTail, type ActivityReadTarget, type ActivitySample, type UnclaimedNotice } from './session-activity';
import type { SessionLiveness } from './subagent-status';

export interface SubagentShellContext {
  live: SessionLiveness;
  /** When the running Claude Code process started (ms). */
  since?: number;
  /** The process's own state (`sessions/<pid>.json`): "idle" means no background shells run. */
  native?: string;
  /** How the main transcript's notices say a task it did not start ended (session-activity.ts). */
  notice?: (taskId: string) => UnclaimedNotice | undefined;
  /** The subagent folder's listing (2.1.310+): descriptions of subagents whose launch is not loaded. */
  files?: readonly SubagentFile[];
  /** The recent output the poll sampled (SubagentShellSamples). */
  output?: (taskId: string) => string | undefined;
}

const ms = (value?: string) => { const n = value ? Date.parse(value) : NaN; return Number.isNaN(n) ? undefined : n; };

/**
 * The activity with the background shells the session's subagents started (backend/subagent-shells.ts),
 * each naming its subagent. A shell runs until its notice reaches the subagent's transcript or the main
 * transcript's queue (where Claude Code records it at once, while the subagent may get it only after
 * its current step), under the rules of the session's own shells: not running once the process that
 * ran it is gone or unreadable (`unobserved`, as the activity's snapshot does), started before the
 * running process did (an earlier process took it along), or once Claude Code says no shell runs.
 * A shell whose ID the activity already has (from the main transcript) is left out.
 */
export function mergeSubagentShells(activity: readonly SessionActivity[], shells: readonly SessionActivity[], context: SubagentShellContext): SessionActivity[] {
  if (!shells.length) return [...activity];
  const ids = new Set(activity.map(item => item.id)), titles = new Map<string, string>();
  for (const file of context.files ?? []) if (file.description) titles.set(file.agentId, file.description);
  for (const item of activity) if (item.kind === 'agent' && item.taskId) titles.set(item.taskId, item.title);
  const added = shells.filter(shell => shell.subagent && !ids.has(shell.id)).map(shell => {
    const title = titles.get(shell.subagent!.id);
    const next: SessionActivity = { ...shell, events: [...shell.events], subagent: { id: shell.subagent!.id, ...(title && { title }) } };
    const output = next.taskId ? context.output?.(next.taskId) : undefined;
    if (output) next.output = output;
    if (next.status !== 'running') return next;
    const start = ms(runStart(next)), notice = next.taskId ? context.notice?.(next.taskId) : undefined;
    if (notice && (start === undefined || notice.at === undefined || (ms(notice.at) ?? 0) >= start - 1000)) {
      next.status = notice.status;
      if (notice.at) next.endedAt = next.updatedAt = notice.at;
      if (notice.summary) next.summary = notice.summary;
      if (notice.exitCode !== undefined) next.exitCode = notice.exitCode;
    } else if (context.live !== 'alive' || context.native === 'idle' ||
        context.since !== undefined && start !== undefined && start < context.since - 1000) next.status = 'unobserved';
    return next;
  });
  return [...activity, ...added];
}

/**
 * The recent output of the subagents' shells for the activity card, sampled like the session's own
 * (activity-files.ts, in the same poll): in the room the session's own leave, running ones in turn, and
 * once more after one ended. An unchanged file sends nothing (its stamp).
 */
export class SubagentShellSamples {
  private readonly held = new Map<string, { stamp: string; output?: string; settled?: boolean }>();
  private turn = 0;
  targets(shells: readonly SessionActivity[], room: number): ActivityReadTarget[] {
    if (room <= 0) return [];
    const running = shells.filter(shell => shell.status === 'running' && shell.taskId);
    const start = running.length ? this.turn % running.length : 0;
    const picked = [...running.slice(start), ...running.slice(0, start)].slice(0, room);
    this.turn = start + picked.length;
    for (const shell of shells) {
      const held = shell.taskId ? this.held.get(shell.taskId) : undefined;
      if (picked.length < room && shell.status !== 'running' && held && !held.settled) picked.push(shell);
    }
    return picked.map(shell => ({ kind: 'shell', taskId: shell.taskId!, stamp: this.held.get(shell.taskId!)?.stamp }));
  }
  apply(frames: readonly ActivitySample[], shells: readonly SessionActivity[]) {
    const byTask = new Map(shells.flatMap(shell => shell.taskId ? [[shell.taskId, shell] as const] : []));
    for (const frame of frames) {
      const shell = byTask.get(frame.taskId);
      if (!shell) continue;
      const previous = this.held.get(frame.taskId);
      this.held.set(frame.taskId, { stamp: frame.stamp, output: frame.tail ? outputTail(frame) : previous?.output, settled: shell.status !== 'running' });
    }
    // Only the shells still listed.
    for (const task of this.held.keys()) if (!byTask.has(task)) this.held.delete(task);
  }
  output(taskId: string) { return this.held.get(taskId)?.output; }
}
