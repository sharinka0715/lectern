import { runStart, type ActivityKind, type ActivityState, type SessionActivity } from '../shared/activity';
import { joinList, t } from '../shared/i18n';
import type { JsonRecord } from './jsonl';
import { compactReceipt, summarizeDirection } from './turn-progress';
import { isTranscriptTurnStart } from './transcript-store';
import type { CompactReceipt } from '../shared/types';

export interface ActivityReadTarget { kind: ActivityKind; taskId: string; stamp?: string; running?: boolean; createdAt?: string }
/** `lines`: a foreground command's line count so far; such a sample names the command's tool_use id (Antigravity CLI,
 * agy/tasks.ts), not a task. `status`: an authoritative end state observed outside the transcript (Antigravity CLI's
 * conversation database, when agy cancels or ends a background task without writing a transcript notice). */
export interface ActivitySample { taskId: string; stamp: string; tail: string; clipped: boolean; lines?: number;
  status?: Exclude<ActivityState, 'running' | 'unobserved'>; endedAt?: string; summary?: string; exitCode?: number }
/** A shell's or monitor's recent output, as the activity card shows it: the sampled tail of its output file. */
export function outputTail(frame: ActivitySample): string {
  const text = frame.tail.replace(/\x1b\[[\d;?]*[a-zA-Z]/g, '').replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '');
  return (frame.clipped ? '…\n' : '') + text.slice(-4096);
}
export const activityTaskId = (v: unknown): v is string => typeof v === 'string' && /^[a-zA-Z0-9_-]{1,100}$/.test(v);
const object = (v: unknown): JsonRecord => v && typeof v === 'object' && !Array.isArray(v) ? v as JsonRecord : {};
const TRANSCRIPT_OUTPUT = 64 * 1024;
const string = (v: unknown, max = 4096) => typeof v === 'string' && v ? v.slice(0, max) : undefined;
const number = (v: unknown) => typeof v === 'number' && Number.isFinite(v) ? v : undefined;
const blocks = (v: unknown) => Array.isArray(v) ? v.map(object) : [];
const contentText = (v: unknown) => typeof v === 'string' ? v : blocks(v).filter(b => b.type === 'text').map(b => string(b.text)).filter(Boolean).join('\n');
const timestamp = (v: unknown) => typeof v === 'string' && Number.isFinite(Date.parse(v)) ? v : undefined;
const kindFor = (name: unknown): ActivityKind | undefined =>
  name === 'Bash' || name === 'PowerShell' ? 'shell' : name === 'Monitor' ? 'monitor' : name === 'Agent' || name === 'Task' ? 'agent'
    : name === 'Schedule' ? 'schedule' : undefined;
const statusFor = (v: unknown): ActivityState | undefined =>
  v === 'completed' || v === 'failed' || v === 'running' ? v : v === 'killed' || v === 'cancelled' || v === 'stopped' ? 'stopped' : undefined;
const xmlValue = (xml: string, tag: string) => {
  const raw = new RegExp('(?:^|\\n)<' + tag + '>([\\s\\S]*?)</' + tag + '>(?=\\n|$)').exec(xml)?.[1];
  return raw?.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&').trim();
};

// The re-arm advice changes across Claude Code versions, so match the shape of the notice.
const monitorExpiryNotice = /^\[Monitor (?:expired after [^\n]+? with (?:no events|\d+ events?) delivered\.|timed out\b)[^\n]*\b[Rr]e-arm\b[^\n]*\]$/;

/** A notification that says the subagent stopped while its own background work
 * still ran (Claude Code 2.1.329: status "completed", the result "may be interim").
 * It notifies again only if it goes on by itself; Claude Code marks it finished
 * (`finished` in its meta file) and no longer counts it as pending. */
const interimNotice = (summary?: string, note?: string) =>
  /\bwaiting on its own background work\b/i.test(summary ?? '') || /\bmay be interim\b/i.test(note ?? '');
/** The notices a record carries. Claude Code joins notices that arrive together (a blank line
 * between them) and, in a subagent's transcript, puts a preamble before them ("[SYSTEM
 * NOTIFICATION - NOT USER INPUT]…", 2.1.300–2.1.340). A queued command (`strict`) is notices
 * only: a prompt that merely quotes one is not. */
function notices(text: string, strict: boolean): string[] {
  const raw = text.trim(), start = raw.indexOf('<task-notification>');
  if (start < 0 || strict && start > 0 || !raw.endsWith('</task-notification>')) return [];
  return raw.slice(start).match(/<task-notification>[\s\S]*?<\/task-notification>/g) ?? [];
}
/** A notice about a task this transcript did not start, as first observed. */
export interface UnclaimedNotice { status: ActivityState; at?: string; summary?: string; exitCode?: number }
const exitCodeOf = (summary: string) => {
  const code = /\bexit(?:ed with)? code\s+(-?\d+)\)?\s*$/i.exec(summary);
  return code ? Number(code[1]) : undefined;
};
const parsed = (text: string): JsonRecord => {
  if (!text.trimStart().startsWith('{')) return {};
  try { return object(JSON.parse(text)); } catch { return {}; }
};

interface Entry { item: SessionActivity; stamp?: string; settledRead?: boolean; attempts?: number;
  /** Output the transcript itself carries (a monitor's events, bash_progress, a TaskOutput
   * result): the task column's fallback when the task's output file cannot be read. */
  transcript?: string;
  /** Fingerprints of enqueued notifications whose delivery has not been seen yet. */
  notices?: string[];
  /** Its latest run ended with an interim notification: a later one replaces it. */
  waiting?: boolean;
  /** When its latest run first ended: a later interim notification moves `endedAt`, not this.
   * Claude Code stops counting a subagent as pending once the first one is delivered. */
  firstEnd?: string;
  /** When the background task step was created (its tool_result timestamp), for matching agy's database. */
  boundAt?: string;
  /** Antigravity schedule early-termination condition ('any' or a sender id): cancelled silently when a matching message arrives. */
  timerCondition?: string;
  /** Intentional long-running daemon (IsDaemon: true) not expected to finish before the reply ends. */
  daemon?: boolean;
  /** Ended by an out-of-band sample (agy's database) rather than a transcript record. */
  sampledEnd?: boolean;
  /** Retained lifecycle record for folding even after `entries` evicts older finished items at 128. */
  life: TaskLifecycle }
interface TaskLifecycle {
  kind: ActivityKind;
  taskId?: string;
  background?: boolean;
  daemon?: boolean;
  recurring?: boolean;
  status: ActivityState;
  startedAt?: string;
  resumedAt?: string;
  endedAt?: string;
  endedByNotice?: boolean;
}
interface NoticeEnd { taskId: string; finite: boolean; startedAt?: string }
type NoticeSource = 'enqueue' | 'remove' | 'delivery';
export class SessionActivityStore {
  private entries = new Map<string, Entry>();
  private byTask = new Map<string, Entry>();
  private lifecycles = new Map<string, TaskLifecycle>();
  private lifecycleByTask = new Map<string, TaskLifecycle>();
  private noticeEnds = new Map<string, NoticeEnd>();
  private controls = new Map<string, { tool: string; task?: string }>();
  /** SendMessage calls by tool_use id and the agent they address: the notification
   * that ends a resumed run names the call that resumed it, not the launch. */
  private messageCalls = new Map<string, string>();
  /** Notices for tasks this transcript did not start, by task ID: a subagent's background shells
   * (Claude Code queues their notices in the session's queue, which this transcript records). */
  private unclaimed = new Map<string, UnclaimedNotice>();
  private readStart = 0;
  // A historical operation receipt, never a claim that the current turn compacted.
  lastCompact?: CompactReceipt;
  /** A prompt or a reply followed the latest compaction: its receipt is history, as in the TUI.
   * An automatic compaction comes after the prompt that set it off and before its reply. */
  private promptAfterCompact = false;
  /** The latest compaction while it is still the latest event of the conversation. */
  get currentCompact(): CompactReceipt | undefined { return this.promptAfterCompact ? undefined : this.lastCompact; }
  private readonly compactIds = new Set<string>();
  get compactRecords() { return this.compactIds.size; }

  constructor(private readonly sessionId: string) {}

  /** Task-file observations live outside the JSONL. Replaying earlier records
   * must retain an already sampled tail and its cursor for the same tool/task. */
  retainSamples(previous: SessionActivityStore) {
    this.readStart = previous.readStart;
    // A foreground command's line count (sampled by its tool_use id, not a task).
    for (const [id, entry] of this.entries) {
      const lines = previous.entries.get(id)?.item.outputLines;
      if (lines !== undefined) entry.item.outputLines ??= lines;
    }
    for (const [id, entry] of this.byTask) {
      const old = previous.byTask.get(id);
      if (!old || old.item.id !== entry.item.id) continue;
      if (entry.item.status === 'running' && old.sampledEnd && old.item.status !== 'running' && this.finish(entry, old.item.status, old.item.endedAt)) {
        entry.sampledEnd = true;
        entry.item.summary ??= old.item.summary;
        entry.item.exitCode ??= old.item.exitCode;
      }
      // A run that is going again (resumed) is sampled again.
      if (entry.item.status !== 'running' || old.item.status === 'running') {
        entry.settledRead = old.settledRead;
        entry.attempts = old.attempts;
      }
      if (!old.stamp) continue;
      entry.stamp = old.stamp;
      entry.item.output = old.item.output ?? entry.item.output;
      entry.item.model = old.item.model ?? entry.item.model;
      if (old.item.updatedAt && (!entry.item.updatedAt || old.item.updatedAt > entry.item.updatedAt)) entry.item.updatedAt = old.item.updatedAt;
      const events = new Map([...entry.item.events, ...old.item.events].map(event => [event.key, event]));
      entry.item.events = [...events.values()].slice(-16);
    }
  }

  get active() { return [...this.entries.values()].some(e => e.item.status === 'running'); }

  /** Whether any tool in `toolIds` started or resumed a finite (non-daemon, non-recurring) background
   * task/subagent still running at `at` (or still running now when `at` is undefined). When `completedNoticeIds`
   * is given (intra-turn check), tasks whose completion notice already arrived before `at` are treated as ended. */
  hasPendingFiniteBackground(toolIds: Iterable<string>, at?: string, completedNoticeIds?: ReadonlySet<string>): boolean {
    const atMs = at ? Date.parse(at) : NaN;
    const completedTasks = completedNoticeIds ? new Set<string>() : undefined;
    if (completedNoticeIds && completedTasks) {
      for (const nid of completedNoticeIds) {
        const end = this.noticeEnds.get(nid);
        if (end?.taskId) completedTasks.add(end.taskId);
      }
    }
    for (const id of toolIds) {
      const life = this.lifecycles.get(id) ?? (this.messageCalls.has(id) ? this.lifecycleByTask.get(this.messageCalls.get(id)!) : undefined);
      if (!life || !life.background || life.daemon || life.recurring) continue;
      if (life.kind !== 'shell' && life.kind !== 'schedule' && life.kind !== 'agent') continue;
      if (life.taskId && completedTasks?.has(life.taskId)) continue;
      if (life.status === 'running') {
        const resumedMs = life.resumedAt ? Date.parse(life.resumedAt) : NaN;
        if (Number.isFinite(atMs) && Number.isFinite(resumedMs) && resumedMs >= atMs) continue;
        return true;
      }
      const endMs = life.endedAt ? Date.parse(life.endedAt) : NaN;
      if (completedTasks) {
        if (life.endedByNotice) {
          if (!Number.isFinite(atMs) || !Number.isFinite(endMs) || endMs >= atMs) return true;
        } else if (Number.isFinite(atMs) && Number.isFinite(endMs) && endMs > atMs) return true;
      } else if (Number.isFinite(atMs) && Number.isFinite(endMs) && endMs >= atMs) return true;
    }
    return false;
  }

  /** Whether any delivery notice in `noticeIds` ended/fired a finite (non-daemon, non-recurring) background task
   * that started at or before `beforeAt` (or an unclaimed task with a terminal status from an earlier page). */
  isFiniteBackgroundWakeup(noticeIds: Iterable<string>, beforeAt?: string): boolean {
    const beforeMs = beforeAt ? Date.parse(beforeAt) : NaN;
    for (const nid of noticeIds) {
      const end = this.noticeEnds.get(nid);
      if (!end?.finite) continue;
      const startMs = end.startedAt ? Date.parse(end.startedAt) : NaN;
      if (!Number.isFinite(beforeMs) || !Number.isFinite(startMs) || startMs <= beforeMs) return true;
    }
    return false;
  }

  /** Whether any tool in `toolIds` started or resumed a non-daemon background task/subagent that had not
   * ended before `nextTurnAt` (or is still running when `nextTurnAt` is undefined). */
  pendingBackgroundFor(toolIds: Iterable<string>, nextTurnAt?: string): boolean {
    return this.hasPendingFiniteBackground(toolIds, nextTurnAt);
  }

  /** Background agents whose run was going at `at` and has ended since. A resumed
   * agent counts from its resume, so the run before it never offsets a later turn; one that
   * reported while its own background work ran ended then, whatever later notices say. */
  endedAgentsSince(at?: string) {
    if (!at) return 0;
    return [...this.byTask.values()].filter(({ item, firstEnd }) => {
      const start = runStart(item), end = firstEnd ?? item.endedAt;
      return item.kind === 'agent' && item.background && start && start <= at && end && end >= at;
    }).length;
  }

  snapshot(live: boolean): SessionActivity[] {
    return [...this.entries.values()].reverse().map(({ item }) =>
      !live && item.status === 'running' ? { ...item, status: 'unobserved' } : { ...item, events: [...item.events] });
  }

  // Rotate a fixed-size batch so a session with many simultaneous tasks still
  // updates every task. Read one final sample after native completion.
  targets(): ActivityReadTarget[] {
    const available = [...this.byTask.values()].filter(e => !e.settledRead);
    const live = available.filter(e => e.item.status === 'running');
    const start = live.length ? this.readStart % live.length : 0;
    const selected = [...live.slice(start), ...live.slice(0, start)].slice(0, 8);
    this.readStart = start + selected.length;
    if (selected.length < 8) selected.push(...available.filter(e => e.item.status !== 'running').reverse().slice(0, 8 - selected.length));
    for (const entry of selected) {
      if (entry.item.status !== 'running' && (entry.attempts = (entry.attempts ?? 0) + 1) >= 3) entry.settledRead = true;
    }
    return selected.map(({ item, stamp, boundAt }) => ({ kind: item.kind, taskId: item.taskId!, stamp,
      ...(item.status === 'running' && { running: true }), ...((boundAt ?? item.startedAt) && { createdAt: boundAt ?? item.startedAt }) }));
  }

  ingest(records: JsonRecord[]) {
    for (const r of records) {
      if (r.isSidechain || r.sessionId !== undefined && r.sessionId !== this.sessionId) continue;
      if (r.type === 'system' && r.subtype === 'compact_boundary') {
        const receipt = compactReceipt(r);
        if (receipt && (!this.compactIds.has(receipt.id) || this.lastCompact?.id === receipt.id)) {
          if (!this.compactIds.has(receipt.id)) this.promptAfterCompact = false;
          this.compactIds.add(receipt.id);
          this.lastCompact = receipt;
        }
      } else if (this.lastCompact && summarizeDirection(r)) {
        // A rewind's summary: its record after the boundary says which way.
        this.lastCompact = { ...this.lastCompact, summarize: summarizeDirection(r) };
      } else if (this.lastCompact && !this.promptAfterCompact && (isTranscriptTurnStart(r, this.sessionId)
          && !/<command-name>\/compact<\/command-name>/u.test(JSON.stringify(object(r.message).content ?? ''))
          || r.type === 'assistant' && object(r.message).model !== '<synthetic>' && !r.isApiErrorMessage)) {
        this.promptAfterCompact = true;
      }
      const at = timestamp(r.timestamp);
      const message = object(r.message);
      if (typeof r.agyMessageSender === 'string' && r.agyMessageSender) {
        this.cancelTimersForMessage(r.agyMessageSender, at);
      }
      if (r.type === 'queue-operation' && (r.operation === 'enqueue' || r.operation === 'remove')) {
        for (const notice of notices(contentText(r.content), true)) this.notification(notice, at, r.operation);
      }
      if (r.type === 'user' && object(r.origin).kind === 'task-notification') {
        const noticeId = string(r.uuid);
        for (const notice of notices(contentText(message.content), false)) this.notification(notice, at, 'delivery', noticeId);
      }
      // Absorbed into a running turn: some versions keep only this record (with the enqueue time).
      const attached = object(r.attachment);
      if (r.type === 'attachment' && attached.type === 'queued_command' &&
          (attached.commandMode === 'task-notification' || object(attached.origin).kind === 'task-notification')) {
        const noticeId = string(r.uuid);
        for (const notice of notices(contentText(attached.prompt), false)) this.notification(notice, timestamp(attached.timestamp) ?? at, 'delivery', noticeId);
      }
      if (r.type === 'progress') {
        const data = object(r.data);
        const entry = this.entries.get(String(r.parentToolUseID)) ?? this.entries.get(String(r.toolUseID));
        if (entry && data.type === 'agent_progress' && entry.item.kind === 'agent') {
          this.bind(entry, data.agentId);
          this.agentMessage(entry.item, object(object(data.message).message), at);
        } else if (entry && data.type === 'bash_progress' && entry.item.kind === 'shell') {
          this.bind(entry, data.taskId);
          const full = typeof data.fullOutput === 'string' ? data.fullOutput : data.output;
          if (typeof full === 'string' && full.length) { entry.item.output = full.slice(-4096); this.record(entry, full, false); }
          entry.item.updatedAt = at ?? entry.item.updatedAt;
        }
      }
      if (r.type === 'assistant') for (const b of blocks(message.content)) {
        if (b.type !== 'tool_use' || typeof b.id !== 'string') continue;
        const input = object(b.input), kind = kindFor(b.name);
        if (kind && !this.entries.has(b.id)) {
          const foregroundShell = kind === 'shell' && input.run_in_background !== true;
          const command = string(input.command, 32768) || string(input.url) || string(object(input.ws).url);
          const timeout = foregroundShell && b.name === 'Bash' ? number(input.timeout) : undefined;
          const item: SessionActivity = { id: b.id, kind, command, status: 'running', startedAt: at, updatedAt: at, events: [],
            ...(kind !== 'agent' && string(r.cwd) && { cwd: string(r.cwd) }),
            ...(timeout !== undefined && timeout > 0 && { foregroundTimeoutMs: timeout }),
            prompt: string(input.prompt), agentType: string(input.subagent_type, 160), model: string(input.model, 160),
            title: (kind === 'schedule' ? string(input.prompt, 240) : undefined) || string(input.description, 240) || string(input.name, 240) || command?.split('\n')[0].slice(0, 200)
              || (kind === 'agent' ? t('core.subagent') : String(b.name)),
            background: kind === 'monitor' || kind === 'schedule' || input.run_in_background === true || undefined,
            ...(kind === 'schedule' && { schedule: Object.fromEntries(Object.entries({ delaySeconds: number(input.delay_seconds), cron: string(input.cron, 120),
              maxRuns: number(input.max_runs), daemon: input.daemon === true || undefined, runs: 0 }).filter(([, value]) => value !== undefined)) }) };
          const timerCondition = kind === 'schedule' ? string(input.timer_condition, 160) : undefined;
          const daemon = (kind === 'shell' || kind === 'schedule') && input.daemon === true;
          const life: TaskLifecycle = { kind, background: item.background, daemon: daemon || undefined,
            recurring: kind === 'schedule' && !!item.schedule?.cron || undefined, status: 'running', startedAt: at };
          this.lifecycles.set(b.id, life);
          if (this.lifecycles.size > 4096) this.lifecycles.delete(this.lifecycles.keys().next().value!);
          this.entries.set(b.id, { item, life, ...(timerCondition && { timerCondition }), ...(daemon && { daemon }) });
        } else if (kind === 'agent' && this.entries.get(b.id)?.item.title === t('core.subagent') && string(input.description, 240)) {
          // The same call again, now with what names it (Codex CLI's function-tools subagent: its nickname comes with its start).
          this.entries.get(b.id)!.item.title = string(input.description, 240)!;
        } else if ((b.name === 'TaskStop' || b.name === 'KillShell' || b.name === 'TaskOutput') && activityTaskId(input.task_id ?? input.shell_id)) {
          this.controls.set(b.id, { tool: b.name, task: String(input.task_id ?? input.shell_id) });
        } else if (b.name === 'SendMessage') {
          // A message to a finished or stopped subagent resumes it (the result names it).
          this.controls.set(b.id, { tool: b.name, task: activityTaskId(input.to) ? input.to : undefined });
          if (activityTaskId(input.to)) this.messageCall(b.id, input.to);
        }
      }
      if (r.type === 'user') {
        const results = blocks(message.content).filter(b => b.type === 'tool_result' && typeof b.tool_use_id === 'string');
        const detail = object(results.length === 1 ? r.toolUseResult : undefined);
        for (const b of results) this.result(b, detail, at);
      }
    }
    // The global transcript remains the source for older history. Keep live
    // tasks and a bounded recent activity panel, even in multi-day sessions.
    // Subagents stay: SendMessage can resume one at any later time, and an
    // evicted one would miss that depending on how the records were chunked
    // (live polls ingest many small reads, a page rebuild one large one).
    if (this.entries.size > 128) {
      let excess = this.entries.size - 128;
      for (const [id, entry] of this.entries) {
        if (!excess) break;
        if (entry.item.status === 'running' || entry.item.kind === 'agent') continue;
        this.entries.delete(id);
        if (entry.item.taskId && this.byTask.get(entry.item.taskId) === entry) this.byTask.delete(entry.item.taskId);
        excess--;
      }
    }
  }

  private messageCall(id: string, agent: string) {
    this.messageCalls.set(id, agent);
    if (this.messageCalls.size > 256) this.messageCalls.delete(this.messageCalls.keys().next().value!);
  }
  private bind(entry: Entry, id: unknown, at?: string) {
    if (activityTaskId(id) && (!entry.item.taskId || entry.item.taskId === id)) {
      entry.item.taskId = id;
      entry.life.taskId = id;
      if (at) entry.boundAt ??= at;
      this.byTask.set(id, entry);
      this.lifecycleByTask.set(id, entry.life);
      if (this.lifecycleByTask.size > 4096) this.lifecycleByTask.delete(this.lifecycleByTask.keys().next().value!);
    }
  }
  /** Antigravity timers with TimerCondition ('any' or a sender id) cancel silently when a matching system message arrives. */
  private cancelTimersForMessage(sender: string, at?: string) {
    for (const entry of this.entries.values()) {
      const cond = entry.timerCondition;
      if (!cond || entry.item.kind !== 'schedule' || entry.item.status !== 'running' || entry.item.taskId === sender) continue;
      if (cond !== 'any' && cond !== sender) continue;
      const created = entry.boundAt ?? entry.item.startedAt;
      if (at && created && at < created) continue;
      this.finish(entry, 'stopped', at);
    }
  }
  private event(item: SessionActivity, text: string, key: string, at?: string) {
    if (!text || item.events.some(e => e.key === key)) return false;
    item.events = [...item.events.slice(-15), { key, text: text.slice(0, 1024), at }];
    if (at && (!item.updatedAt || at > item.updatedAt)) item.updatedAt = at;
    return true;
  }
  /** Keeps the newest TRANSCRIPT_OUTPUT characters of what the transcript recorded. */
  private record(entry: Entry, text: string, append: boolean) {
    const all = (append ? (entry.transcript ?? '') : '') + text;
    entry.transcript = all.length > TRANSCRIPT_OUTPUT ? all.slice(-TRANSCRIPT_OUTPUT) : all;
  }
  /** What the transcript recorded of a shell's or monitor's output (not the sampled tail of its file). */
  transcriptOutput(id: string): string | undefined {
    return this.entries.get(id)?.transcript || undefined;
  }
  /** How a task this transcript did not start ended, as its first notice here says (core/subagent-shells.ts). */
  unclaimedNotice(taskId: string): UnclaimedNotice | undefined {
    return this.unclaimed.get(taskId);
  }
  private unclaim(task: string, raw: string, at: string | undefined) {
    const status = statusFor(xmlValue(raw, 'status')), summary = xmlValue(raw, 'summary');
    const known = this.unclaimed.get(task);
    if (!status || status === 'running' || known && (!at || !known.at || known.at <= at)) return;
    const exitCode = summary ? exitCodeOf(summary) : undefined;
    this.unclaimed.set(task, { status, ...(at && { at }), ...(summary && { summary: summary.slice(0, 3072) }), ...(exitCode !== undefined && { exitCode }) });
    if (this.unclaimed.size > 256) this.unclaimed.delete(this.unclaimed.keys().next().value!);
  }
  private finish(entry: Entry, status: ActivityState, at?: string, byNotice = false) {
    if (status === 'running' || entry.item.status !== 'running') return false;
    // Observed before the latest resume: it ended the run before that one.
    if (at && entry.item.resumedAt && at < entry.item.resumedAt) return false;
    entry.item.status = status;
    entry.item.endedAt = at;
    entry.item.updatedAt = at ?? entry.item.updatedAt;
    // Ending again after an interim notification: the run ended at the first.
    if (!entry.waiting) entry.firstEnd = at;
    entry.waiting = false;
    entry.life.status = status;
    entry.life.endedAt = entry.firstEnd ?? at;
    entry.life.endedByNotice = byNotice || undefined;
    return true;
  }
  /** SendMessage to a finished or stopped subagent starts a new run of it. A
   * message queued for a running one ("Message queued for delivery") changes nothing. */
  private resume(entry: Entry, at?: string) {
    const item = entry.item;
    if (item.kind !== 'agent' || item.status === 'running') return;
    const start = runStart(item);
    if (at) {
      // Without a time the new run cannot be told apart: it continues the last one.
      if (start && item.endedAt) item.priorRunMs = (item.priorRunMs ?? 0) + Math.max(0, Date.parse(item.endedAt) - Date.parse(start));
      item.resumedAt = at;
    }
    item.status = 'running';
    item.endedAt = undefined;
    entry.waiting = false;
    entry.life.status = 'running';
    entry.life.resumedAt = item.resumedAt;
    entry.life.endedAt = undefined;
    entry.life.endedByNotice = undefined;
    item.resumes = (item.resumes ?? 0) + 1;
    item.updatedAt = at ?? item.updatedAt;
    // Its transcript grows again: sample it like any running task.
    entry.settledRead = false;
    entry.attempts = 0;
  }
  private result(b: JsonRecord, detail: JsonRecord, at?: string) {
    const id = String(b.tool_use_id), text = contentText(b.content);
    const control = this.controls.get(id);
    if (control) {
      this.controls.delete(id);
      if (b.is_error) return;
      if (control.tool === 'SendMessage') {
        // Several results in one record carry no toolUseResult: read the result text.
        const reply = detail.success !== undefined || detail.message !== undefined ? detail : parsed(text);
        if (reply.success === false) return;
        const named = [reply.resumedAgentId, reply.revivedAgentId].find(activityTaskId);
        const prefix = /^Resuming agent ([A-Za-z0-9_-]+)/.exec(string(reply.message) ?? text)?.[1];
        const agent = named ?? (prefix && control.task?.startsWith(prefix) ? control.task : undefined);
        const target = agent && this.byTask.get(agent);
        if (!target) return;
        this.messageCall(id, agent);
        this.resume(target, at);
        return;
      }
      const target = control.task && this.byTask.get(control.task);
      if (!target) return;
      if (control.tool === 'TaskOutput') {
        const task = object(detail.task);
        const status = statusFor(task.status);
        if (task.task_id === control.task && typeof task.output === 'string' && task.output) this.record(target, task.output, false);
        if (status && task.task_id === control.task) {
          // Running again after its last notification: resumed without a record of it here.
          if (status === 'running' && target.item.endedAt && at && at > target.item.endedAt) this.resume(target, at);
          else this.finish(target, status, at);
        }
      } else this.finish(target, 'stopped', at);
      return;
    }
    const entry = this.entries.get(id);
    if (!entry) return;
    const item = entry.item;
    const backgroundId = item.kind === 'shell' || item.kind === 'schedule' ? detail.backgroundTaskId : item.kind === 'monitor' ? detail.taskId : detail.agentId;
    this.bind(entry, backgroundId, at);
    item.model = string(detail.resolvedModel, 160) ?? item.model;
    item.timeoutMs = number(detail.timeoutMs) ?? item.timeoutMs;
    item.updatedAt = at ?? item.updatedAt;
    const usage = object(detail.usage);
    item.toolUses = number(detail.totalToolUseCount) ?? item.toolUses;
    item.tokens = number(detail.totalTokens) ?? number(usage.total_tokens) ?? item.tokens;
    if (!b.is_error && (item.kind !== 'agent' && activityTaskId(backgroundId) || detail.isAsync === true || detail.status === 'async_launched')) {
      item.background = true;
      entry.life.background = true;
      return;
    }
    if (text) item.summary = text.slice(0, 3072);
    if (typeof detail.exitCode === 'number') item.exitCode = detail.exitCode;
    this.finish(entry, detail.interrupted === true ? 'stopped' : b.is_error ? 'failed' : 'completed', at);
  }

  private recordNoticeEnd(noticeId: string, task: string, raw: string, life?: TaskLifecycle) {
    const nativeStatus = statusFor(xmlValue(raw, 'status'));
    const summary = xmlValue(raw, 'summary') ?? '';
    let finite: boolean;
    if (life) {
      const finiteKind = (life.kind === 'shell' || life.kind === 'schedule' || life.kind === 'agent') && !life.daemon && !life.recurring;
      const onceFired = nativeStatus === undefined && life.kind === 'schedule' && !life.recurring && !!xmlValue(raw, 'event');
      finite = finiteKind && (onceFired || nativeStatus !== undefined && nativeStatus !== 'running');
    } else {
      finite = nativeStatus !== undefined && nativeStatus !== 'running' && !/^Scheduled prompt finished\b/.test(summary);
    }
    this.noticeEnds.set(noticeId, { taskId: task, finite, ...(life?.startedAt && { startedAt: life.startedAt }) });
    if (this.noticeEnds.size > 4096) this.noticeEnds.delete(this.noticeEnds.keys().next().value!);
  }

  /**
   * One native notification can be written up to three times: enqueued when
   * Claude Code observes it, then delivered as a user record, or absorbed into a
   * running turn (removed from the queue, sometimes followed by an attachment that
   * carries the enqueue time). It applies once, at its first observation, so a
   * late delivery never ends a run that a resume started meanwhile.
   */
  private notification(xml: string, at: string | undefined, source: NoticeSource, noticeId?: string) {
    const raw = xml.trim();
    if (!raw.startsWith('<task-notification>') || !raw.endsWith('</task-notification>')) return;
    const task = xmlValue(raw, 'task-id'), tool = xmlValue(raw, 'tool-use-id');
    if (!activityTaskId(task)) return;
    if (source !== 'remove') this.cancelTimersForMessage(task, at);
    const entry = this.byTask.get(task) ?? (tool ? this.entries.get(tool) : undefined);
    const life = entry?.life ?? this.lifecycleByTask.get(task) ?? (tool ? this.lifecycles.get(tool) : undefined);
    if (source === 'delivery' && noticeId) this.recordNoticeEnd(noticeId, task, raw, life);
    if (!entry) { if (source !== 'remove') this.unclaim(task, raw, at); return; }
    if (tool && tool !== entry.item.id && this.messageCalls.get(tool) !== task || entry.item.taskId && entry.item.taskId !== task) return;
    const fingerprint = raw.length + ':' + raw.slice(0, 2048);
    const pending = entry.notices ??= [];
    if (source === 'enqueue') {
      pending.push(fingerprint);
      if (pending.length > 32) pending.shift();
    } else {
      const index = pending.indexOf(fingerprint);
      if (index >= 0) { pending.splice(index, 1); return; }
      if (source === 'remove') return;
    }
    this.bind(entry, task);
    const item = entry.item, event = xmlValue(raw, 'event'), summary = xmlValue(raw, 'summary'), result = xmlValue(raw, 'result');
    const nativeStatus = xmlValue(raw, 'status');
    const expiry = nativeStatus === undefined && item.kind === 'monitor' && event && monitorExpiryNotice.test(event) ? event : undefined;
    // Two identical native events at different times are still two events.
    if (event && !expiry && this.event(item, event, 'notice:' + at + ':' + event.slice(0, 1024), at) && (item.kind === 'monitor' || item.kind === 'schedule')) {
      this.record(entry, event + '\n', true);
      // A schedule's events are its firings.
      if (item.schedule) item.schedule = { ...item.schedule, runs: (item.schedule.runs ?? 0) + 1 };
    }
    const onceFired = nativeStatus === undefined && item.kind === 'schedule' && !!event && !!item.schedule && !item.schedule.cron;
    const status = expiry || onceFired ? 'completed' : statusFor(nativeStatus);
    if (!status) return;
    const interim = item.kind === 'agent' && interimNotice(summary, xmlValue(raw, 'note'));
    if (interim && summary) this.event(item, summary, 'notice:' + at + ':' + summary.slice(0, 1024), at);
    // Observed before the latest resume, or before the end of the latest run:
    // it reports on an earlier state. The later notification always wins.
    if (at && item.resumedAt && at < item.resumedAt) return;
    if (at && item.status !== 'running' && !entry.sampledEnd && item.endedAt && at < item.endedAt) return;
    if ((entry.waiting || entry.sampledEnd) && item.status !== 'running' && status !== 'running') {
      // It stopped while its own background work ran and went on by itself:
      // this notification replaces the interim one (the run lasted until now).
      item.status = 'running';
      entry.settledRead = false;
      entry.attempts = 0;
    }
    if (this.finish(entry, status, at, true)) { entry.waiting = interim; entry.sampledEnd = false; }
    item.summary = expiry ?? (result || summary)?.slice(0, 3072) ?? item.summary;
    const exitCode = summary && item.kind !== 'agent' ? exitCodeOf(summary) : undefined;
    if (exitCode !== undefined) item.exitCode = exitCode;
    const usage = xmlValue(raw, 'usage');
    if (usage) {
      item.toolUses = number(Number(/<tool_uses>(\d+)<\/tool_uses>/.exec(usage)?.[1])) ?? item.toolUses;
      item.tokens = number(Number(/<(?:total|subagent)_tokens>(\d+)<\/(?:total|subagent)_tokens>/.exec(usage)?.[1])) ?? item.tokens;
    }
  }

  samples(frames: ActivitySample[]) {
    for (const frame of frames) {
      const foreground = frame.lines !== undefined ? this.entries.get(frame.taskId) : undefined;
      const entry = this.byTask.get(frame.taskId)
        ?? (foreground?.item.kind === 'shell' && !foreground.item.background && foreground.item.status === 'running' ? foreground : undefined);
      if (!entry) continue;
      if (frame.status && entry.item.status === 'running' && (entry.item.kind === 'schedule' || entry.item.kind === 'shell')
          && this.finish(entry, frame.status, frame.endedAt)) {
        entry.sampledEnd = true;
        if (frame.summary && !entry.item.summary) entry.item.summary = frame.summary.slice(0, 3072);
        if (frame.exitCode !== undefined && entry.item.exitCode === undefined) entry.item.exitCode = frame.exitCode;
      }
      if (frame.lines !== undefined) entry.item.outputLines = frame.lines;
      if (frame.stamp) entry.stamp = frame.stamp;
      if ((frame.stamp || entry.item.kind === 'schedule') && entry.item.status !== 'running') entry.settledRead = true;
      if (!frame.tail) continue;
      if (entry.item.kind !== 'agent') {
        entry.item.output = outputTail(frame);
        continue;
      }
      for (const line of frame.tail.split('\n')) {
        if (!line.startsWith('{')) continue;
        try {
          const row = JSON.parse(line);
          if (row.sessionId === this.sessionId && row.agentId === frame.taskId && row.type === 'assistant') {
            this.agentMessage(entry.item, object(row.message), timestamp(row.timestamp), string(row.uuid));
          }
        } catch { /* A bounded tail can start or end within a native record. */ }
      }
    }
  }
  private agentMessage(item: SessionActivity, message: JsonRecord, at?: string, uuid?: string) {
    item.model = string(message.model, 160) ?? item.model;
    for (const b of blocks(message.content)) {
      if (b.type === 'tool_use') {
        const input = object(b.input), description = string(input.description) || string(input.file_path) || string(input.command) || string(input.pattern);
        this.event(item, [string(b.name), description].filter(Boolean).join(' · '), String(b.id), at);
      } else if (b.type === 'text' && typeof b.text === 'string' && b.text.trim()) {
        this.event(item, b.text.trim(), uuid || at + b.text.slice(0, 64), at);
      }
    }
  }
}
