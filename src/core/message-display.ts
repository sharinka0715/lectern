import { SessionActivityStore } from './session-activity';
import { GoalTracker } from './goal-status';
import { goalStatusOf } from './goal-records';
import { adoptSidechain } from './subagent-records';
import { ConversationTasks } from './conversation-tasks';
import type { RewindMenu } from '../shared/turn-controls';
import type { ChatMessage, GoalObservation, MessageAttachment, ReplyPosition, ReplyProcess, SessionStatus, ShellRun, ToolBlock, TurnTiming } from '../shared/types';
import type { TranscriptAttachment } from './transcript-attachments';
import { JsonlDecoder, type JsonRecord } from './jsonl';
import { isTranscriptTurnStart, recordRow, TranscriptStore, type TranscriptChange, type TranscriptRow } from './transcript-store';
import { TranscriptUsage } from './session-telemetry';
import { alignPreview, extractPreview, matchText, viewportStatus, type ScreenPreview } from './screen';
import { diagnostic, getDiagnosticsInfo, summarize } from '../diagnostics';
import { isDeepStrictEqual } from 'node:util';
import { JsonArrayDigest } from '../diagnostics/json-array-digest';
import { t } from '../shared/i18n';
import { samePrompt } from '../shared/native-prompt';
import { sameShellCommand, sentShellCommand } from '../shared/shell-command';
import { queuedNotice, queuedText } from './queued-input';

/** Structured markdown, multi-paragraph, or substantial prose: a user-facing deliverable rather than a brief waiting bridge. */
const STRUCTURED_ANSWER = /(?:^|\n)[ \t]*(?:#{1,6}\s|[-*+]\s|\d+[.)]\s|\|.*\|)|```/;
function isSubstantiveAnswer(text: string): boolean {
  const trimmed = text.trim();
  return !!trimmed && (trimmed.length >= 260 || /\n\s*\n/.test(trimmed) || STRUCTURED_ANSWER.test(trimmed));
}

interface Part { text: string; tools: ToolBlock[]; cwd?: string;
  /** Antigravity CLI: the step's role (TranscriptRow.agyStep), when it started, and how many notices came before it. */
  agyStep?: 'process' | 'answer'; at?: string; noticesBefore?: number }
interface Turn {
  index: number;
  user?: ChatMessage;
  /** Codex CLI: its prompt was a steer (TranscriptRow.steer). */
  steer?: boolean;
  /** Codex CLI: its prompt answers non-blocking questions (TranscriptRow.asyncReplies). */
  asyncReplies?: ChatMessage['asyncReplies'];
  userUuid?: string;
  archivedUser?: boolean;
  attachments?: MessageAttachment[];
  taskNotifications?: ChatMessage['taskNotifications'];
  peerMessages?: ChatMessage['peerMessages'];
  optimistic: boolean;
  parts: Map<string, Part>;
  results: Map<string, Pick<ToolBlock, 'result' | 'isError' | 'editPatch' | 'cellEdit' | 'resultCwd' | 'answers'>>;
  preview: string;
  finished: boolean;
  responseId?: string;
  responseComplete?: boolean;
  durationComplete?: boolean;
  durationAt?: string;
  /** durationMs of each turn_duration record in this reply, by record key (a re-read row replaces itself). */
  durations?: Map<string, number>;
  /** When Claude Code recorded the interruption. */
  stoppedAt?: string;
  backgroundAgents?: number;
  backgroundWorkflows?: number;
  interrupted: boolean;
  /** A compaction boundary was read after this turn (its last message is ChatMessage.beforeCompact): `compactAfter`. */
  beforeCompact?: boolean;
  compactAfter?: { uuid: string; at?: string };
  /** Claude Code recorded that the user interrupted this turn (Esc, or a refused tool). */
  stopped?: boolean;
  /** Lectern's stop button ended it and Claude Code kept the prompt: marked before the record comes. */
  userStopped?: boolean;
  timestamp?: string;
  /** A bash-mode command's turn: the command, and once its output record is read what it printed and when. */
  shell?: ShellRun & { at?: string };
}

/** The prompt a stop was about (`MessageDisplay.stoppedPrompt`). */
export interface StoppedPrompt { text: string; uuid?: string; since: number }

/** The end of a reply that finished (its turn_duration) or was interrupted; nothing while it runs. A `!`
 * command no model reply followed ends with its output record (only a wall-clock time). */
function timingOf(turn: Turn): { timing?: TurnTiming } {
  const stopped = !turn.durationComplete && !!turn.stopped;
  const at = turn.durationComplete ? turn.durationAt : stopped ? turn.stoppedAt : !turn.parts.size ? turn.shell?.at : undefined;
  const end = Date.parse(at ?? ''), start = Date.parse(turn.user?.timestamp ?? '');
  if (!at || !Number.isFinite(end)) return {};
  const work = !stopped && turn.durations?.size ? [...turn.durations.values()].reduce((sum, ms) => sum + ms, 0) : undefined;
  return { timing: { at, ...(work !== undefined && { workMs: work }), ...(Number.isFinite(start) && end >= start && { wallMs: end - start }), ...(stopped && { stopped }) } };
}

/** next is a fresh projection. Reuse immutable edges on append or history pagination. */
export function reuseProjected(previous: ChatMessage[] | undefined, next: ChatMessage[]) {
  if (!previous) return next;
  let i = 0;
  for (; i < previous.length && i < next.length; i++) {
    if (previous[i] === next[i]) continue;
    if (!isDeepStrictEqual(previous[i], next[i])) break;
    next[i] = previous[i];
  }
  if (i === previous.length && i === next.length) return previous;
  // A history rebuild creates new objects for the loaded tail. A repaired
  // partial row or changed metadata must still cross the wire. In the hot
  // append path the end IDs differ, so no second deep comparison is needed.
  if (previous.length < next.length && previous.at(-1)?.id === next.at(-1)?.id) {
    const offset = next.length - previous.length;
    for (let j = previous.length - 1; j >= i; j--) {
      if (previous[j] === next[offset + j]) continue;
      if (!isDeepStrictEqual(previous[j], next[offset + j])) break;
      next[offset + j] = previous[j];
    }
  }
  return next;
}

function digestMessage(message: ChatMessage) {
  return { id: message.id, role: message.role, source: message.source, status: message.status,
    text: summarize(message.text), tools: summarize(JSON.stringify(message.tools)) };
}

/**
 * One stable assistant bubble per human turn. JSONL is the authoritative store;
 * screen captures are provisional and are never written back to its transcript.
 */
export class MessageDisplay {
  private transcript: TranscriptStore;
  activity: SessionActivityStore;
  /** Claude Code's native /goal from the records read (goal-status.ts), rebuilt with the activity. */
  goals: GoalTracker;
  /** An active goal in the last goal record before the first page (seedGoal), going on with the records read. */
  private probe?: { record: JsonRecord; tracker: GoalTracker };
  tasks = new ConversationTasks();
  private attachments = new Map<string, TranscriptAttachment>();
  private usage = new TranscriptUsage();
  private command?: TranscriptRow;
  /** A goal's set record, written before its `/goal <condition>` command: it belongs to that
   * command's turn (`command` is the command row's key once it came). A compaction restates an
   * active goal with the same record and no command: `compacted` drops it. */
  private goalSet?: { row: TranscriptRow; command?: string; restated: boolean };
  private compacted = false;
  /** A compaction read before any turn: the loaded history starts there (ChatMessage.afterCompact). */
  private leadingCompaction?: { uuid: string; at?: string };
  // After compaction Claude Code re-attaches recently read files (`file`
  // attachment records) before the next prompt. They are model context, not
  // files the user attached to the prompt before the compaction.
  private restoring = false;
  private decoder = new JsonlDecoder();
  // Until we reach byte zero, keep decoded records for chronological replay on
  // an explicit page request. Live polls still append only their new records.
  private pages?: JsonRecord[][];
  // Only needed after the first page from another native UUID. A predecessor
  // can supply archived prompts, never entries in the current CLI rewind menu.
  private tipUsers?: Set<string>;
  private rewindStartedAt?: number;
  private rewindArchiveUsers = new Set<string>();
  private rememberTipUsers(rows: JsonRecord[]) {
    if (!this.tipUsers) return;
    for (const r of rows) if (r.type === 'user' && typeof r.uuid === 'string' && (!r.sessionId || r.sessionId === this.sessionId)) this.tipUsers.add(r.uuid);
  }
  // A `!` command is a row of Claude Code's /rewind list, but no prompt to rewind to from the chat.
  private rewindable(turn: Turn) {
    return !!turn.userUuid && !turn.shell && (!turn.archivedUser || this.rewindArchiveUsers.has(turn.userUuid))
      && (!this.tipUsers || this.tipUsers.has(turn.userUuid));
  }

  setRewindProcess(startedAt?: number) {
    if (startedAt === this.rewindStartedAt) return;
    this.rewindStartedAt = startedAt;
    this.settledMessages = new WeakMap();
    const active = this.transcript.activeRows();
    this.updateRewindArchive(active, this.transcript.archivedBefore(active));
  }

  private updateRewindArchive(active: TranscriptRow[], archive: TranscriptRow[]) {
    this.rewindArchiveUsers.clear();
    if (!archive.length || this.rewindStartedAt === undefined) return;
    const allowed = new Set(this.transcript.rewindRows(this.rewindStartedAt, active, archive).map(row => row.key));
    for (const row of archive) if (allowed.has(row.key)) this.rewindArchiveUsers.add(row.key);
  }
  private olderInvalid = 0;
  private turns: Turn[] = [];
  private settledMessages = new WeakMap<Turn, ChatMessage[]>();
  private messageDigests = new WeakMap<ChatMessage, ReturnType<typeof digestMessage>>();
  private current?: Turn;
  private pendingCount = 0;
  private seenPeerMessages = new Set<string>();
  /** Claude Code's pending queue as its records say, oldest first, contents as written (null: written without one). */
  private queuedInputs: (string | null)[] = [];
  private terminalStatus?: SessionStatus;
  private nextTurnIndex = 0;
  private usedTurnIndices = new Set<number>();
  private lastMessageSummaryHash?: string;
  private summaryDigest = new JsonArrayDigest();
  private projected?: ChatMessage[];
  private summarized?: { runId: string; messages: ChatMessage[] };

  /** Message IDs: the session's, or one subagent's within it. */
  private readonly idBase: string;

  /** With `agentId`, the display shows that subagent's own transcript (see subagent-records.ts). */
  constructor(private readonly sessionId: string, private readonly agentId?: string) {
    this.idBase = agentId ? `${sessionId}:agent:${agentId}` : sessionId;
    this.transcript = new TranscriptStore(sessionId);
    this.activity = new SessionActivityStore(sessionId);
    this.goals = new GoalTracker();
    diagnostic.event('display.created', { sessionId });
  }

  private adopt(records: JsonRecord[]): JsonRecord[] {
    const agent = this.agentId;
    return agent ? records.flatMap((record): JsonRecord[] => { const row = adoptSidechain(record, agent); return row ? [row] : []; }) : records;
  }

  getAttachment(id: string) {
    const attachment = this.attachments.get(id);
    if (!attachment || attachment.ref.path) throw new Error(t('core.attachmentMissing'));
    return attachment;
  }

  /** 此入口仅供只读源段查看器使用；正常会话始终遵循原生分支选择。 */
  otherHistoryRows() { return this.transcript.otherHistoryRows(); }

  get contextUsage() { return this.usage.context; }
  /** The Claude Code version that wrote this session's latest record. */
  get cliVersion() { return this.version; }
  private version?: string;
  /** The newest model reply of this conversation in the records read (ms, its `timestamp`):
   * any branch, not synthetic or API error records (main/quota-as-of.ts). */
  get lastReplyAt() { return this.lastReply; }
  private lastReply?: number;
  /** Claude Code's working directory as of the newest record read (it changes after a `cd`). */
  get workingDirectory() { return this.cwd; }
  private cwd?: string;

  private get foreground() { return this.pendingCount ? this.turns.at(-1) : this.current; }

  get diagnosticState() { return this.describeTurns(this.turns); }

  private describeTurns(turns: Turn[]) {
    return { sessionId: this.sessionId, turnCount: this.turns.length, currentTurn: this.current?.index,
      status: this.status, terminalStatus: this.terminalStatus, decoder: this.decoder.stats,
      turns: turns.map(turn => ({ index: turn.index, userUuid: turn.userUuid, optimistic: turn.optimistic,
        finished: turn.finished, responseComplete: turn.responseComplete, durationComplete: turn.durationComplete,
        backgroundAgents: turn.backgroundAgents, backgroundWorkflows: turn.backgroundWorkflows, interrupted: turn.interrupted, partCount: turn.parts.size,
        canonical: summarize(this.canonicalText(turn)), preview: summarize(turn.preview) })) };
  }

  get status(): SessionStatus {
    if (this.terminalStatus === 'error') return 'error';
    if (this.terminalStatus === 'waiting') return 'waiting';
    const turn = this.foreground;
    if (!turn) return this.terminalStatus ?? 'idle';
    if (turn.interrupted) return 'idle';
    // Claude Code recorded that the user stopped it (Esc, a refused call): over, even with a live
    // preview left that the transcript never matched (a reply stopped at a dialog before its call was written).
    if (turn.finished || turn.stopped) return this.terminalStatus === 'working' ? 'working' : 'idle';
    if (turn.optimistic || turn.preview || this.terminalStatus === 'working') return 'working';
    return this.terminalStatus ?? 'idle';
  }

  /** Records were skipped, or parents are missing or cyclic: the branch shown may be incomplete. */
  get historyIncomplete(): boolean {
    return this.olderInvalid + this.decoder.invalidLines + this.decoder.oversizedLines > 0 || (!this.pages && this.transcript.incomplete);
  }

  get notice(): string | undefined {
    const invalid = this.olderInvalid + this.decoder.invalidLines + this.decoder.oversizedLines;
    const skipped = invalid ? t('core.skippedRecords', { count: invalid }) : undefined;
    return [skipped, this.projectionNotice].filter(Boolean).join(' ') || undefined;
  }

  noteSkippedHistoryRecords(count: number) {
    if (Number.isSafeInteger(count) && count > 0) this.olderInvalid += count;
  }

  private get projectionNotice(): string | undefined {
    if (!this.pages && this.transcript.incomplete) return t('core.incompleteHistory');
    const turn = this.foreground;
    if (turn?.interrupted && turn.preview) return t('core.interruptedPreview');
  }

  /** Background agents and workflows the latest finished turn left running, from
   * its turn_duration record (agents that have since ended are not counted). The banner
   * about them is the controller's (core/background-work.ts backgroundNotice): it counts
   * what runs now, as the activity card lists it. */
  get pendingBackground(): { agents: number; workflows: number; at?: string } | undefined {
    const turn = this.foreground;
    if (!turn?.durationComplete || !(turn.backgroundAgents || turn.backgroundWorkflows)) return;
    const agents = Math.max(0, (turn.backgroundAgents ?? 0) - this.activity.endedAgentsSince(turn.durationAt));
    const workflows = turn.backgroundWorkflows ?? 0;
    return agents || workflows ? { agents, workflows, at: turn.durationAt } : undefined;
  }

  reset(): void {
    diagnostic.event('display.reset', { sessionId: this.sessionId, turns: this.turns.length });
    this.queuedInputs = [];
    this.transcript = new TranscriptStore(this.sessionId);
    this.activity = new SessionActivityStore(this.sessionId);
    this.goals = new GoalTracker();
    this.probe = undefined;
    this.attachments.clear();
    this.tasks = new ConversationTasks();
    this.seenPeerMessages.clear();
    this.usage.reset();
    this.decoder.reset();
    this.lastReply = undefined;
    this.cwd = undefined;
    this.command = undefined;
    this.goalSet = undefined;
    this.compacted = false;
    this.leadingCompaction = undefined;
    this.restoring = false;
    this.turns = [];
    this.settledMessages = new WeakMap();
    this.current = undefined;
    this.pendingCount = 0;
    this.terminalStatus = undefined;
    this.pages = undefined;
    this.tipUsers = undefined;
    this.rewindArchiveUsers.clear();
    this.olderInvalid = 0;
    this.nextTurnIndex = 0;
    this.usedTurnIndices.clear();
    this.lastMessageSummaryHash = undefined;
    this.summaryDigest = new JsonArrayDigest();
    this.projected = this.summarized = undefined;
  }

  ingestJsonl(chunk: Buffer | string, reset = false, hasOlder?: boolean): void {
    // A truncate/replace rebuilds from the source, including removal of old turns.
    if (reset) {
      // The first poll can observe no file at all; the first user record then
      // creates a new inode. Preserve pending UI identity across that reset.
      // Pending turns stay after canonical replay, including multi-chunk reads.
      const pending = this.turns.filter(turn => turn.optimistic);
      this.reset();
      this.turns = pending;
      this.pendingCount = pending.length;
      this.usedTurnIndices = new Set(pending.map(turn => turn.index));
      diagnostic.event('display.reset.pending_preserved', { pendingTurns: pending.map(turn => turn.index) });
    }
    if (hasOlder !== undefined) {
      this.transcript.showCompacted = true;
      this.transcript.partialStart = hasOlder;
      if (hasOlder) this.pages ??= [];
      else this.pages = undefined;
    }
    if (!chunk.length) return;
    const records = this.adopt(this.decoder.push(chunk));
    for (const record of records) {
      if (!record.isSidechain && (!record.sessionId || record.sessionId === this.sessionId) && typeof record.cwd === 'string' && record.cwd.startsWith('/')) this.cwd = record.cwd;
    }
    this.rememberTipUsers(records);
    if (records.length) this.pages?.push(records);
    this.ingestActivity(records);
    this.applyChange(this.transcript.append(records));
    if (getDiagnosticsInfo().enabled) diagnostic.event('display.jsonl.applied', { incoming: summarize(chunk), reset,
      invalid: this.decoder.invalidLines + this.decoder.oversizedLines, state: this.describeTurns(this.turns.slice(-3)) });
  }

  /** Pages start and end at record boundaries. The forward decoder may already
   * hold part of a newly appended UTF-8 line and belongs exclusively to live IO. */
  prependJsonl(chunk: Buffer | string, hasOlder: boolean, deferUntilPrompt = false, requireNewTurn?: boolean, sourceSessionId?: string): boolean | undefined {
    if (!this.pages) return;
    const older = this.recordOlderPage(chunk, sourceSessionId);
    // 一轮可能有数十页工具输出。先保留各页，遇到候选提问或文件开头再一起重建分支。
    if (hasOlder && deferUntilPrompt && !older.some(row => isTranscriptTurnStart(row, this.sessionId))) return;
    return this.rebuildHistory(hasOlder, requireNewTurn);
  }

  /** Rewind needs the entire history before it can select a native ordinal.
   * Pages are newest first, with the last one reaching the start of the history. */
  prependCompleteHistory(pages: readonly { jsonl: Buffer; sourceSessionId?: string; skippedHistoryRecords?: number }[]) {
    if (!this.pages) return;
    for (const page of pages) {
      this.recordOlderPage(page.jsonl, page.sourceSessionId);
      if (page.skippedHistoryRecords) this.noteSkippedHistoryRecords(page.skippedHistoryRecords);
    }
    this.rebuildHistory(false);
  }

  private recordOlderPage(chunk: Buffer | string, sourceSessionId?: string) {
    const pages = this.pages!;
    const decoder = new JsonlDecoder();
    const recordsOnDisk = this.adopt(decoder.push(chunk));
    if (sourceSessionId && !this.tipUsers) {
      this.tipUsers = new Set();
      for (const page of pages) this.rememberTipUsers(page);
    }
    if (!sourceSessionId) this.rememberTipUsers(recordsOnDisk);
    // Only the verified predecessor owns this page. Re-home the top-level
    // session field at the projection boundary, never text, tool IDs or UUIDs.
    const older = sourceSessionId ? recordsOnDisk.filter(r => r.sessionId === sourceSessionId).map(r => ({ ...r, sessionId: this.sessionId })) : recordsOnDisk;
    this.olderInvalid += decoder.invalidLines + decoder.oversizedLines;
    if (older.length) pages.unshift(older);
    return older;
  }

  private rebuildHistory(hasOlder: boolean, requireNewTurn?: boolean) {
    const records = this.pages!.flat();
    const transcript = new TranscriptStore(this.sessionId, true, true);
    transcript.partialStart = hasOlder;
    const change = transcript.append(records, true);
    if (hasOlder && requireNewTurn !== undefined) {
      // A raw candidate can belong to a discarded fork, or follow the orphan
      // at the start of this page. Test the actual projection before changing
      // live state: a poll during the next read must not publish a half-turn.
      const probe = new MessageDisplay(this.sessionId, this.agentId);
      probe.transcript = transcript;
      const archive = transcript.archivedBefore(change.rows);
      const rows = archive.length ? probe.applyArchive(archive, change.rows) : change.rows;
      for (const row of rows) {
        probe.applyRow(row);
        if (!archive.length && probe.turns.length > 1) break;
      }
      const first = probe.answeredHistoryHead;
      if (!first || requireNewTurn && this.turns.some(turn => turn.userUuid === first)) return false;
    }
    const previousActivity = this.activity;
    this.activity = new SessionActivityStore(this.sessionId);
    this.queuedInputs = [];
    this.ingestActivity(records);
    this.activity.retainSamples(previousActivity);
    this.transcript = transcript;
    this.applyChange(change, true);
    if (!hasOlder) this.pages = undefined;
    return true;
  }

  private seeded(record: JsonRecord) {
    const tracker = new GoalTracker();
    tracker.ingest([recordRow(record)]);
    return { record, tracker };
  }
  /** The rows applied since the last rebuild, in the order applyChange applied them: the archive, then the branch. */
  private projectedRows(): TranscriptRow[] {
    const active = this.transcript.activeRows(), archive = this.transcript.archivedBefore(active);
    const shown = new Set(archive.map(row => row.key));
    return [...archive, ...active.filter(row => !shown.has(row.key))];
  }
  /**
   * The last goal record before the first page read (Backend.readGoalBefore). An active goal there is
   * the session's goal as long as no goal record was read: the records read after it (Claude Code's
   * pause and retry notices, check-ins) go on from it, as they would in a complete read.
   */
  seedGoal(record: JsonRecord | undefined) {
    const status = record && goalStatusOf(record);
    if (!record || !status || status.met || status.failed || record.sessionId !== this.sessionId) { this.probe = undefined; return; }
    this.probe = this.seeded(record);
    this.probe.tracker.ingest(this.projectedRows());
  }
  /** The session's goal: from the records read, else from the record before them (seedGoal). */
  get goal(): { current?: Omit<GoalObservation, 'source'>; source: 'transcript' | 'probe' } | undefined {
    if (this.goals.seen) return { current: this.goals.current, source: 'transcript' };
    if (this.probe) return { current: this.probe.tracker.current, source: 'probe' };
  }

  // A pending bubble or thinking-only record isn't a recovered reply. An
  // image, tool call, or native task/peer activity can be the whole reply.
  get answeredHistoryHead(): string | undefined {
    const turn = this.turns[0];
    if (!turn?.userUuid || turn.optimistic) return;
    if (turn.attachments?.length || turn.taskNotifications?.length || turn.peerMessages?.length || turn.shell?.stdout !== undefined) return turn.userUuid;
    for (const part of turn.parts.values()) if (part.text || part.tools.length) return turn.userUuid;
  }

  private ingestActivity(records: JsonRecord[]) {
    this.activity.ingest(records);
    for (const record of records) {
      if (!record.isSidechain && record.sessionId === this.sessionId && typeof record.version === 'string' && /^\d+\.\d+\.\d+[\w.+-]{0,24}$/.test(record.version)) this.version = record.version;
      if (record.type === 'assistant' && !record.isSidechain && record.sessionId === this.sessionId && !record.isApiErrorMessage && record.isUnmetered !== true
        && (record.message as JsonRecord | undefined)?.model !== '<synthetic>' && typeof record.timestamp === 'string') {
        const at = Date.parse(record.timestamp);
        if (Number.isFinite(at) && at > (this.lastReply ?? 0)) this.lastReply = at;
      }
      if (record.type !== 'queue-operation' || record.isSidechain || record.sessionId !== this.sessionId) continue;
      // While /compact runs Claude Code writes enqueue and popAll without content (2.1.332–2.1.345): a slot keeps the
      // queue in step. `remove` is a message absorbed mid-turn; `popAll` one per message the native Up took back into
      // its box. Matched by content, so a page starting after its enqueue leaves the queue as a whole read does.
      if (record.operation === 'enqueue') {
        this.queuedInputs.push(typeof record.content === 'string' ? record.content : null);
        if (this.queuedInputs.length > 256) this.queuedInputs.shift();
      } else if (record.operation === 'dequeue') this.queuedInputs.shift();
      else if (record.operation === 'remove' || record.operation === 'popAll') {
        const index = this.queuedInputs.indexOf(typeof record.content === 'string' ? record.content : null);
        if (index >= 0) this.queuedInputs.splice(index,1);
      }
    }
  }

  private applyChange(change: TranscriptChange, prepend = false): void {
    this.usage.apply(change);
    this.tasks.apply(change);
    const rewind = change.rewind && !prepend;
    const previous = change.replace && !rewind ? this.current : undefined;
    const previousTurns = this.transcript.showCompacted && change.replace ? this.turns : undefined;
    // Identical text in a replayed *existing* turn cannot acknowledge a pending send.
    const existingUsers = change.replace && this.pendingCount ? new Set(this.turns.map(turn => turn.userUuid)) : undefined;
    if (change.replace) {
      this.attachments.clear();
      this.seenPeerMessages.clear();
      // Preserve unsaved input on a topology repair. A native rewind explicitly
      // abandons the old tip, including any preview still attached to it.
      this.turns = rewind ? [] : this.turns.filter(turn => turn.optimistic);
      this.current = undefined;
      this.command = undefined;
      this.goalSet = undefined;
      // The goal is rebuilt from the same rows as its events (goal-status.ts), seeded by the probe's record.
      this.goals = new GoalTracker();
      if (this.probe) this.probe = this.seeded(this.probe.record);
      this.compacted = false;
      this.leadingCompaction = undefined;
      this.restoring = false;
      this.pendingCount = this.turns.length;
      this.nextTurnIndex = 0;
      this.usedTurnIndices = new Set(this.turns.map(turn => turn.index));
      if (rewind) this.terminalStatus = undefined;
    }
    const archive = change.replace ? this.transcript.archivedBefore(change.rows) : [];
    if (change.replace) this.updateRewindArchive(change.rows, archive);
    const rows = archive.length ? this.applyArchive(archive, change.rows) : change.rows;
    // Older pages cannot acknowledge a pending send, except the newest prompt of the
    // whole transcript: a new chat whose opening records (system prompt snapshot,
    // tool lists, …) outgrow the first page reaches its only prompt by paging back.
    const newestUser = prepend && this.pendingCount ? [...rows].reverse().find(row => row.kind === 'user')?.key : undefined;
    for (const row of rows) this.applyRow(row, existingUsers, !prepend || (!!newestUser && row.key === newestUser));
    if (previousTurns?.length) this.restoreIndices(previousTurns);
    // A late timing record for an older turn must not erase the live suffix of
    // the current turn. Never transplant a preview to a different user/branch.
    if (previous && this.current && (previous.userUuid ? previous.userUuid === this.current.userUuid : previous.parts.size > 0) && !this.current.durationComplete &&
        [...previous.parts.keys()].every(key => this.current!.parts.has(key))) {
      const canonical = matchText(this.canonicalText(this.current));
      const preview = matchText(previous.preview);
      if (!this.current.finished || (canonical && preview.startsWith(canonical) && preview.length > canonical.length)) {
        this.current.preview = previous.preview;
        this.current.interrupted = previous.interrupted;
        this.current.finished = false;
      }
    }
  }

  private applyArchive(archive: TranscriptRow[], active: TranscriptRow[]): TranscriptRow[] {
    for (const row of archive) this.applyRow(row, undefined, false);
    const activeKeys = new Set(active.map(row => row.key));
    const owners = new Map<string, Turn>();
    for (const turn of this.turns) {
      if (turn.optimistic) continue;
      turn.archivedUser = !!turn.userUuid && !activeKeys.has(turn.userUuid);
      const retained = [...turn.parts.keys(), turn.userUuid].filter((key): key is string => !!key && activeKeys.has(key));
      if (!retained.length) turn.finished = true;
      for (const key of retained) owners.set(key, turn);
    }
    // The last retained turn in native context can receive more model blocks.
    // Fully archived turns own neither the live screen nor new tool results.
    this.current = undefined;
    this.command = undefined;
    this.goalSet = undefined;
    this.restoring = false;
    for (const row of active) if (owners.has(row.key)) this.current = owners.get(row.key);
    const shown = new Set(archive.map(row => row.key));
    return active.filter(row => !shown.has(row.key));
  }

  private restoreIndices(previous: Turn[]) {
    // The leading half-turn may gain its user and earlier assistant blocks when
    // the next page arrives. Its already rendered bubble still owns the same ID.
    const users = new Map<string, number>();
    const parts = new Map<string, number>();
    const results = new Map<string, number>();
    const pending = new Map<Turn, number>();
    let next = 0;
    for (const turn of previous) {
      next = Math.max(next, turn.index + 1);
      if (turn.userUuid) users.set(turn.userUuid, turn.index);
      else {
        pending.set(turn, turn.index);
        for (const key of turn.parts.keys()) parts.set(key, turn.index);
        for (const item of turn.taskNotifications ?? []) parts.set(item.id, turn.index);
        for (const id of turn.results.keys()) results.set(id, turn.index);
      }
    }
    this.usedTurnIndices.clear();
    this.settledMessages = new WeakMap();
    for (const turn of this.turns) {
      const key = [...turn.parts.keys(), ...(turn.taskNotifications ?? []).map(item => item.id)].find(key => parts.has(key));
      const result = [...turn.results.keys()].find(id => results.has(id));
      const known = pending.get(turn) ?? (turn.userUuid && users.get(turn.userUuid)) ?? (key && parts.get(key)) ?? (result && results.get(result));
      const index = typeof known === 'number' && !this.usedTurnIndices.has(known) ? known : next++;
      this.usedTurnIndices.add(index);
      turn.index = index;
      if (turn.user) turn.user.id = `${this.idBase}:turn:${index}:user`;
    }
    this.nextTurnIndex = next;
  }

  nativeQueue(visible: string[]) {
    if (!visible.length) return [];
    // The native TUI labels only the final queued row. Earlier ordinary user
    // prompts may be adjacent. Match only entries observed in its enqueue log.
    // The screen wraps long lines: compare visible characters, and show the text as queued (a folded
    // paste unwrapped). A tall message shows its first rows and "… +N lines": those rows start it.
    const plain = (text: string) => text.replace(/\s+/gu, '');
    const known = this.queuedInputs.filter((input): input is string => input !== null).map(queuedText);
    const confirmed = visible.flatMap(text => {
      const rows = text.split('\n'), cut = /^… \+\d+ lines?$/u.test(rows.at(-1)?.trim() ?? '');
      const shown = plain(cut ? rows.slice(0, -1).join('\n') : text);
      const i = known.findIndex(input => cut ? !!shown && plain(input).startsWith(shown) : plain(input) === shown);
      return i < 0 ? [] : known.splice(i,1);
    });
    return confirmed.length ? confirmed : visible.slice(-1);
  }

  /** The messages Claude Code holds queued by its records, oldest first, as written (task notifications left out):
   * what its Up takes back into the box (withdrawQueue checks the box against them). */
  queuedOriginals() {
    return this.queuedInputs.filter((input): input is string => input !== null && !queuedNotice(input));
  }

  /**
   * Claude Code's /rewind list for the current branch, oldest first: every prompt Lectern
   * offers to rewind to, and between them the local commands it lists too, for which Lectern
   * shows no message, and the `!` commands ("! ls", shown as turns but not offered to rewind to).
   * A one-step `/model sonnet` or `/effort low` (how Lectern switches) and an
   * `/effort` slider closed with Esc write a `<command-name>` user record that no reply follows;
   * Claude Code lists it as "/model sonnet", "/effort low", "/effort" (2.1.300–2.1.330), while
   * /rename, /context and a /model picker closed with Esc write system records it does not list.
   * Their texts are the labels the native list shows. Undefined when a rewindable prompt is not
   * on the branch read, so the list cannot be vouched for.
   */
  rewindPoints(): { uuid: string; text: string }[] | undefined {
    const prompts = new Map(this.turns.filter(turn => turn.user && this.rewindable(turn)).map(turn => [turn.userUuid!, turn.user!.text]));
    // A `!` command's turn is listed as its command row (it is no rewindable prompt).
    const turnUsers = new Set(this.turns.filter(turn => !turn.shell).map(turn => turn.userUuid));
    const points: { uuid: string; text: string }[] = [];
    for (const row of this.transcript.rewindRows(this.rewindStartedAt)) {
      const prompt = prompts.get(row.key);
      if (prompt !== undefined) {
        points.push({ uuid: row.key, text: prompt });
        prompts.delete(row.key);
      } else if (row.kind === 'command' && !turnUsers.has(row.key) && (!this.tipUsers || this.tipUsers.has(row.key))) {
        points.push({ uuid: row.key, text: row.text ?? '' });
      }
    }
    return prompts.size ? undefined : points;
  }
  /** The last /rewind row is a prompt with nothing after it on the branch: no reply, tool result, interruption
   * or other prompt. Claude Code may have taken it back into its box (a stop before any output); the
   * transcript does not say, so the native list may or may not show it (RewindTarget.withdrawable). */
  rewindTipUnanswered(): boolean {
    const last = this.rewindPoints()?.at(-1);
    if (!last) return false;
    const rows = this.transcript.rewindRows(this.rewindStartedAt);
    const at = rows.findIndex(row => row.key === last.uuid);
    return at >= 0 && rows[at].kind === 'user'
      && !rows.slice(at + 1).some(row => ['assistant', 'result', 'interruption', 'user', 'command', 'compact', 'companion', 'notification'].includes(row.kind));
  }
  checkpointUuid(menu: RewindMenu, index: number) {
    const users = this.turns.filter(turn => turn.user && this.rewindable(turn));
    const rows = menu.rows.filter(row => row.label !== '(current)');
    const candidates = users.flatMap((turn, i) => turn.user!.text === rows[index]?.label ? [i] : []);
    if (candidates.length === 1) return users[candidates[0]].userUuid;
    // With duplicate prompts, require a unique alignment of the entire visible
    // native page against the canonical branch, including its end if shown.
    const matches = candidates.filter(i => {
      const start = i - index;
      return start >= 0 && (!menu.rows.some(row => row.label === '(current)') || start + rows.length === users.length)
        && rows.every((row, pos) => users[start + pos]?.user?.text === row.label);
    });
    return matches.length === 1 ? users[matches[0]].userUuid : undefined;
  }
  confirmNativeRewind(draft: string, checkpointUuid?: string) {
    const matches = this.turns.filter(turn => turn.user?.text === draft && this.rewindable(turn));
    const uuid = checkpointUuid ?? (matches.length === 1 ? matches[0].userUuid : undefined);
    if (!uuid || !this.rewindPoints()?.some(point => point.uuid === uuid)) {
      const last = this.turns.at(-1);
      if (last?.optimistic && last.user?.text === draft) {
        this.turns.pop();
        this.pendingCount--;
      }
      return;
    }
    const change = this.transcript.rewindBefore(uuid);
    if (!change) return;
    this.pages?.push([{ type: 'last-prompt', explicit: true, rewound: true, cutUuid: uuid, leafUuid: this.transcript.leafUuid }]);
    this.applyChange(change);
    this.terminalStatus = 'idle';
    return uuid;
  }

  /** The prompt a stop is about: the newest human prompt, by its record once read. `since` is
   * how many records were read then, so a record read later with the same words is this one. */
  stoppedPrompt(): StoppedPrompt | undefined {
    const turn = this.foreground;
    if (!turn?.user) return;
    return { text: turn.user.text, ...(!turn.optimistic && turn.userUuid && { uuid: turn.userUuid }), since: this.transcript.recordCount };
  }
  /**
   * Claude Code took the stopped prompt back into its input box (nothing was answered yet): out of
   * the chat by its record, never by its words alone (an earlier prompt can have the same ones),
   * and its bubble if still unsaved. Called again on each read while the box holds it, since the
   * record can be read after the stop. Returns the record's UUID once known.
   */
  takeBack(stop: StoppedPrompt): string | undefined {
    const uuid = stop.uuid ?? [...this.turns].reverse().find(turn => !turn.optimistic && !!turn.userUuid && samePrompt(turn.user?.text ?? '', stop.text)
      && (this.transcript.orderOf(turn.userUuid) ?? -1) >= stop.since)?.userUuid;
    const pending = this.turns.slice(this.turns.length - this.pendingCount).reverse().find(turn => samePrompt(turn.user?.text ?? '', stop.text));
    if (pending) { this.turns.splice(this.turns.indexOf(pending), 1); this.pendingCount--; }
    let cut = false;
    if (uuid && this.turns.some(turn => turn.userUuid === uuid)) {
      const change = this.transcript.rewindBefore(uuid);
      if (change) {
        cut = true;
        this.pages?.push([{ type: 'last-prompt', explicit: true, rewound: true, cutUuid: uuid, leafUuid: this.transcript.leafUuid }]);
        this.applyChange(change);
      }
    }
    if (pending || uuid) this.terminalStatus = 'idle';
    if (pending || cut) diagnostic.event('display.taken_back', { uuid, pending: !!pending, text: summarize(stop.text) });
    return uuid;
  }
  /** Lectern stopped the turn and Claude Code kept the prompt: marked interrupted at once. */
  markStopped(): void {
    const turn = this.foreground;
    if (turn && !turn.finished) turn.userStopped = true;
    this.markInterrupted();
  }

  optimisticUser(text: string): void {
    const turn = this.newTurn(text, true);
    const command = sentShellCommand(text);
    if (command !== undefined) turn.shell = { command };
    this.terminalStatus = 'working';
    // Keep current pointing to the last canonical turn until the user's JSONL
    // arrives, so a delayed previous answer cannot populate this new bubble.
    turn.finished = false;
    diagnostic.event('display.optimistic_user', { turn: turn.index, text: summarize(text), currentCanonicalTurn: this.current?.index });
  }

  /** Explicit interrupt or loss of a previously active pane; never inferred from a pause. */
  markInterrupted(): void {
    const turn = this.foreground;
    if (turn && !turn.finished) turn.interrupted = true;
    this.terminalStatus = 'idle';
    diagnostic.event('display.interrupted', { turn: turn?.index, finished: turn?.finished, preview: summarize(turn?.preview ?? '') });
  }

  ingestScreen(screen: string, viewport?: string): void {
    const turn = this.foreground;
    if (viewport !== undefined && (!turn || turn.finished || turn.interrupted)) {
      const status = viewportStatus(viewport);
      // A working viewport can reopen a finished answer (stop hooks). Only that
      // case still needs a prompt anchor in the full, potentially very long capture.
      if (!turn?.finished || turn.durationComplete || turn.shell || status !== 'working') {
        this.terminalStatus = status;
        diagnostic.event('display.preview.skipped', { reason: !turn ? 'no-turn' : turn.finished ? 'canonical-finished' : 'interrupted',
          turn: turn?.index, status, extraction: 'viewport-only' });
        return;
      }
    }
    this.ingestPreview((userText, known) => extractPreview(screen, userText, known, viewport));
  }
  /** A screen read some other way (Antigravity CLI's, agy/screen.ts): `extract` gets the current
   * turn's prompt and the text known so far and returns what the screen shows of its reply. */
  ingestPreview(extract: (userText: string, known: string) => ScreenPreview): void {
    const turn = this.foreground;
    const canonical = turn ? this.canonicalText(turn) : '';
    const preview = extract(turn?.user?.text ?? '', turn?.preview || canonical);
    this.terminalStatus = preview.status;
    if (turn?.finished && !turn.durationComplete && !turn.shell && preview.status === 'working' && canonical && preview.anchored) {
      // A stop hook or continuation can produce a new response in the same
      // human turn. Admit only a fresh suffix aligned to the durable answer.
      const durable = matchText(canonical);
      const candidate = matchText(preview.text);
      if (candidate.length > durable.length && candidate.startsWith(durable)) turn.finished = false;
    }
    if (!turn || turn.finished || turn.interrupted) {
      diagnostic.event('display.preview.skipped', { reason: !turn ? 'no-turn' : turn.finished ? 'canonical-finished' : 'interrupted', turn: turn?.index, status: preview.status, extraction: preview.reason });
      return;
    }
    // A `!` command's screen (its "⎿ Running…", then its output) is no reply: what it printed comes from its record.
    if (preview.text && !turn.shell) {
      // Repaints can expose a shorter prefix for one capture. Keep the already
      // observed suffix until disk supplies the canonical correction.
      const older = matchText(turn.preview);
      const newer = matchText(preview.text);
      if (!(older.length > newer.length && older.startsWith(newer))) {
        turn.preview = preview.anchored ? preview.text : alignPreview(turn.preview || canonical, preview.text);
        diagnostic.event('display.preview.updated', { turn: turn.index, anchored: preview.anchored, extraction: preview.reason, canonical: summarize(canonical), previousNormalizedLength: older.length, candidate: summarize(preview.text), preview: summarize(turn.preview) });
      } else {
        diagnostic.event('display.preview.retained', { turn: turn.index, reason: 'transient-prefix-shrink', previousNormalizedLength: older.length, candidateNormalizedLength: newer.length });
      }
    }
    if (preview.status === 'idle' && canonical && (!turn.preview || matchText(canonical).includes(matchText(turn.preview)))) {
      // Some Claude versions persist stop_reason:null. An idle prompt plus a
      // fully reconciled answer can settle without inventing missing text.
      turn.finished = true;
      turn.preview = '';
      diagnostic.event('display.turn.settled', { turn: turn.index, reason: 'idle-canonical-covers-preview', canonical: summarize(canonical) });
    }
  }

  /** Where the turns older than the loaded ones are listed from (TranscriptStore.unreadAncestor). */
  unreadAncestor(): string | undefined { return this.transcript.unreadAncestor(); }
  /** A persisted prompt record of this uuid starts a loaded turn. */
  hasTurn(uuid: string): boolean { return this.turns.some(turn => turn.userUuid === uuid && !turn.optimistic && !!turn.user); }

  /** Immutable rows, shared by snapshots, diagnostics, subagent and handoff readers. */
  getMessages(): ChatMessage[] {
    const messages = this.projectMessages();
    // Not on a cached message: the next page read may load a turn before the compaction.
    if (this.leadingCompaction && messages.length) messages[0] = { ...messages[0], afterCompact: this.leadingCompaction };
    // Rebuilding the most recent turn or its compaction marker need not change
    // the data. Settle reference identity before computing any diagnostic text.
    this.projected = reuseProjected(this.projected, messages);
    this.recordMessages(this.projected);
    return this.projected;
  }
  private projectMessages(): ChatMessage[] {
    const messages: ChatMessage[] = [];
    const foreground = this.foreground;
    let following = 1;
    for (let i = 0; i < this.turns.length; i++) {
      const turn = this.turns[i];
      const isLast = turn === foreground;
      // Never copy the remaining history to find the next persisted timestamp.
      following = Math.max(following, i + 1);
      while (this.turns[following]?.optimistic) following++;
      const nextTurn = this.turns[following];
      const nextTurnAt = nextTurn ? (nextTurn.user?.timestamp ?? nextTurn.timestamp) : undefined;
      const cached = !isLast && nextTurn && this.settledMessages.get(turn);
      if (cached) { messages.push(...cached); continue; }
      const start = messages.length;
      if (turn.user) messages.push({ ...turn.user, tools: [],
        ...(turn.shell && { shell: { command: turn.shell.command } }),
        ...(this.rewindable(turn) && !turn.optimistic && { rewindUuid: turn.userUuid }),
        ...(turn.steer && { steer: true }),
        ...(turn.asyncReplies && { asyncReplies: turn.asyncReplies }),
        ...(turn.userUuid && !turn.optimistic && { recordUuid: turn.userUuid }),
      });
      const canonical = this.canonicalText(turn);
      // An interrupted turn keeps only what Claude Code saved.
      const text = turn.finished || turn.stopped ? canonical : alignPreview(canonical, turn.preview);
      const tools = this.toolsInOrder(turn);
      const processes = this.processesOf(turn, tools, nextTurnAt);
      // Stopped before any answer and kept (a message was queued behind it, say): Claude Code shows
      // "Interrupted" under the prompt, and so does an empty reply marked interrupted.
      const stopped = !!turn.user && (!!turn.stopped || !!turn.userStopped);
      if (!text && !tools.length && !turn.shell && !turn.attachments?.length && !turn.taskNotifications?.length && !turn.peerMessages?.length && !(isLast && turn.user && !turn.finished && !turn.stopped) && !stopped) {
        // Nothing of this turn shows: the compaction after it comes after the message before it.
        if (turn.beforeCompact && messages.length) messages[messages.length - 1] = { ...messages[messages.length - 1], beforeCompact: true, ...(turn.compactAfter && { compactAfter: turn.compactAfter }) };
        continue;
      }
      // A running `!` command shows as running, not as a reply on its way.
      const provisional = !turn.finished && !turn.stopped && (text !== canonical || (!turn.userStopped && !canonical && !tools.length && !turn.shell && !turn.peerMessages?.length && !turn.taskNotifications?.length));
      // Its output read, the model may still be asked about it (Claude Code is working then): its answer comes in this reply.
      const answering = !!turn.shell && turn.shell.stdout !== undefined && !turn.durationComplete && !turn.stopped && !turn.interrupted && this.status === 'working';
      const cwds = this.textCwds(turn);
      messages.push({
        id: `${this.idBase}:turn:${turn.index}:assistant`,
        role: 'assistant',
        // These three lists grow in place (a repeated goal check also replaces the last entry).
        // A published message is an immutable IPC and diagnostic base, never a live view of Turn.
        ...(turn.taskNotifications?.length ? { taskNotifications: turn.taskNotifications.slice() } : {}),
        ...(turn.peerMessages?.length ? { peerMessages: turn.peerMessages.slice() } : {}),
        ...(turn.attachments?.length ? { attachments: turn.attachments.slice() } : {}),
        ...(stopped ? { interrupted: true } : {}),
        text,
        tools,
        ...(processes && { processes }),
        ...(cwds && { cwds }),
        source: provisional ? 'preview' : 'jsonl',
        ...(turn.shell && { shell: { command: turn.shell.command, ...(turn.shell.stdout !== undefined && { stdout: turn.shell.stdout, stderr: turn.shell.stderr ?? '' }) } }),
        status: this.status !== 'error' && isLast && (answering || !turn.finished && !turn.interrupted && !turn.stopped && (provisional || this.status === 'working' || this.status === 'waiting')) ? 'streaming' : 'complete',
        timestamp: turn.timestamp,
        ...timingOf(turn),
        ...(turn.beforeCompact && { beforeCompact: true, ...(turn.compactAfter && { compactAfter: turn.compactAfter }) }),
      });
      if (!isLast && nextTurn) this.settledMessages.set(turn, messages.slice(start));
    }
    return messages;
  }

  private recordMessages(messages: ChatMessage[]) {
    const { enabled, runId } = getDiagnosticsInfo();
    if (!enabled) { this.summarized = undefined; return; }
    if (this.summarized?.messages === messages && this.summarized.runId === runId) return;
    if (this.summarized?.runId !== runId) this.lastMessageSummaryHash = undefined;
    this.summarized = { runId, messages };
    const state = messages.map(message => {
      const digest = this.messageDigests.get(message) ?? digestMessage(message);
      this.messageDigests.set(message, digest);
      return digest;
    });
    const stateHash = this.summaryDigest.measure(state).sha256;
    if (this.lastMessageSummaryHash !== stateHash) {
      diagnostic.event('display.messages.changed', { messages: state.slice(-8), stateHash,
        messageCount: state.length, messageSummaryOffset: Math.max(0, state.length - 8) });
      this.lastMessageSummaryHash = stateHash;
    }
  }

  private toolsInOrder(turn: Turn): ToolBlock[] {
    const calls = new Map<string, ToolBlock>();
    let textLength = 0;
    for (const part of turn.parts.values()) {
      const separator = textLength && part.text ? '\n\n'.length : 0;
      for (const tool of part.tools) {
        const offset = tool.textOffset ?? part.text.length;
        // 段首工具位于前一段正文之后、下一段的分隔符之前。
        const textOffset = calls.get(tool.id)?.textOffset ?? textLength + (offset ? separator + offset : 0);
        calls.set(tool.id, { ...tool, ...turn.results.get(tool.id), textOffset });
      }
      textLength += separator + part.text.length;
    }
    const tools: ToolBlock[] = [];
    if (this.transcript.partialStart && !turn.userUuid) {
      // 只加载了结果时，调用来自更早的一页。补页后相同 ID 的卡片会获得原始位置。
      for (const [id, result] of turn.results) {
        if (!calls.has(id)) tools.push({ id, name: t('core.toolResult'), input: '', ...result, textOffset: null });
      }
    }
    return tools.concat([...calls.values()]);
  }

  /** Antigravity / Codex CLI: fold the execution work before each substantive/completed answer (multiple episodes
   * per turn when background tasks or schedules interleave). Brief single-paragraph waiting handoffs while a finite
   * background task/timer/subagent is still running stay unfolded at a live tail and absorb into their episode's fold
   * once the task finishes; substantive answers and completed episodes stay visible and never get swallowed by later
   * wakeups or unrelated long-running background commands. */
  private processesOf(turn: Turn, tools: ToolBlock[], nextTurnAt?: string): ReplyProcess[] | undefined {
    const parts = [...turn.parts.values()];
    if (!parts.length) return;
    const notices = turn.taskNotifications ?? [], peers = turn.peerMessages ?? [];
    let textLength = 0, toolCount = 0;
    while (toolCount < tools.length && tools[toolCount].textOffset === null) toolCount++;
    const seen = new Set<string>();
    let processes: ReplyProcess[] | undefined;
    let open: { from: ReplyPosition; startedAt?: string; work: boolean; toolIds: string[] } | undefined;
    let opened = false;
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      const at: ReplyPosition = { textOffset: textLength, toolsBefore: toolCount, notificationsBefore: part.noticesBefore ?? 0 };
      const newTools = part.tools.filter(tool => !seen.has(tool.id));
      if (part.agyStep === 'process') {
        const first = !opened && !at.textOffset && !at.notificationsBefore;
        open ??= { from: first ? { textOffset: 0, toolsBefore: 0, notificationsBefore: 0 } : at, ...(part.at && { startedAt: part.at }), work: false, toolIds: [] };
        open.work ||= part.tools.some(tool => !tool.thought && tool.name !== 'TodoWrite');
        for (const tool of newTools) if (!tool.thought) open.toolIds.push(tool.id);
        opened = true;
      } else if (part.agyStep === 'answer') {
        const isLast = i === parts.length - 1, nb = part.noticesBefore ?? 0;
        const nextNb = isLast ? notices.length : (parts[i + 1].noticesBefore ?? notices.length);
        const noticesAfter = notices.slice(nb, nextNb);
        const noticesAfterIds = noticesAfter.map(notice => notice.id);
        const goalNotMet = noticesAfter.some(notice => notice.goal?.kind === 'not-met');
        const substantive = isSubstantiveAnswer(part.text);
        const completedBefore = new Set(notices.slice(0, nb).map(notice => notice.id));
        const ownPendingAtPart = open ? this.activity.hasPendingFiniteBackground(open.toolIds, part.at, completedBefore) : false;
        const ownPending = isLast ? (open ? this.activity.hasPendingFiniteBackground(open.toolIds, nextTurnAt) : false) : ownPendingAtPart;
        const nextWakeup = this.activity.isFiniteBackgroundWakeup(noticesAfterIds, part.at);
        const wokeByNotice = notices.slice(0, nb).some(notice => !notice.goal);
        if (goalNotMet || (!isLast && !substantive && (ownPending || (wokeByNotice && nextWakeup)))) {
          open ??= { from: at, ...(part.at && { startedAt: part.at }), work: false, toolIds: [] };
          opened = true;
        } else if (!isLast) {
          if (open?.work) {
            const to: ReplyPosition = { ...at, toolsBefore: at.toolsBefore + newTools.length };
            (processes ??= []).push({ from: open.from, to, ...(open.startedAt && { startedAt: open.startedAt }), ...(part.at && { answeredAt: part.at }) });
          }
          open = undefined;
        } else {
          const stopped = !turn.durationComplete && (turn.stopped || turn.userStopped || turn.interrupted);
          const peerAfter = peers.some(peer => peer.textOffset > at.textOffset || peer.textOffset === at.textOffset && peer.toolsBefore > at.toolsBefore + newTools.length);
          const tailNotice = noticesAfter.some(notice => !notice.goal);
          const waitingTail = !substantive && (ownPending || (tailNotice && nextWakeup && (ownPendingAtPart || wokeByNotice)));
          if (!stopped && !peerAfter && !waitingTail && open?.work) {
            const to: ReplyPosition = { ...at, toolsBefore: at.toolsBefore + newTools.length };
            (processes ??= []).push({ from: open.from, to, ...(open.startedAt && { startedAt: open.startedAt }), ...(part.at && { answeredAt: part.at }) });
          }
          open = undefined;
        }
      }
      for (const tool of newTools) { seen.add(tool.id); toolCount++; }
      if (part.text) textLength += (textLength ? '\n\n'.length : 0) + part.text.length;
    }
    return processes;
  }

  /** Where each record's text starts in canonicalText (at the separator before it, where a call
   * between the two records sits), with the directory it was written in. The live preview's text
   * past the records continues in the last one. */
  private textCwds(turn: Turn): ChatMessage['cwds'] {
    const cwds: NonNullable<ChatMessage['cwds']> = [];
    let length = 0;
    for (const part of turn.parts.values()) {
      if (!part.text) continue;
      if (part.cwd && part.cwd !== cwds.at(-1)?.cwd) cwds.push({ textOffset: length, cwd: part.cwd });
      length += (length ? '\n\n'.length : 0) + part.text.length;
    }
    return cwds.length ? cwds : undefined;
  }

  private canonicalText(turn: Turn): string {
    return [...turn.parts.values()].map(part => part.text).filter(Boolean).join('\n\n');
  }

  private replyPosition(turn: Turn) {
    return { textOffset: this.canonicalText(turn).length, toolsBefore: this.toolsInOrder(turn).length };
  }

  private newTurn(text?: string, optimistic = false, uuid?: string, timestamp?: string): Turn {
    while (this.usedTurnIndices.has(this.nextTurnIndex)) this.nextTurnIndex++;
    const index = this.nextTurnIndex++;
    this.usedTurnIndices.add(index);
    const turn: Turn = { index, parts: new Map(), results: new Map(), preview: '', finished: false, interrupted: false, optimistic, timestamp };
    if (text !== undefined) turn.user = {
      id: `${this.idBase}:turn:${index}:user`, role: 'user', text, tools: [],
      source: optimistic ? 'pending' : 'jsonl', status: 'complete', timestamp,
    };
    turn.userUuid = uuid;
    if (!optimistic && this.pendingCount) this.turns.splice(this.turns.length - this.pendingCount, 0, turn);
    else this.turns.push(turn);
    if (optimistic) this.pendingCount++;
    diagnostic.event('display.turn.created', { turn: index, optimistic, userUuid: uuid, hasUser: text !== undefined, turnCount: this.turns.length });
    return turn;
  }

  private appendReplyAttachments(turn: Turn, refs: MessageAttachment[], partText?: string) {
    const { textOffset: prefix, toolsBefore: tools } = refs.some(ref => ref.image)
      ? this.replyPosition(turn) : { textOffset: 0, toolsBefore: 0 };
    for (const ref of refs) {
      const offset = partText === undefined ? 0 : ref.textOffset ?? 0;
      (turn.attachments ??= []).push(ref.image ? { ...ref,
        textOffset: prefix + (prefix && offset ? 2 : 0) + offset,
        toolsBefore: tools + (partText === undefined ? 0 : ref.toolsBefore ?? 0), peersBefore: turn.peerMessages?.length ?? 0,
        notificationsBefore: turn.taskNotifications?.length ?? 0,
      } : ref);
    }
  }

  private applyRow(row: TranscriptRow, existingUsers?: Set<string | undefined>, allowPending = true): void {
    if (this.current) this.settledMessages.delete(this.current);
    this.goals.ingest([row]);
    this.probe?.tracker.ingest([row]);
    if (row.goal) { this.applyGoal(row); return; }
    const set = this.goalSet;
    if (set && row.kind !== 'hidden' && row.kind !== 'attachment') {
      if (row.kind === 'command' && !set.command && /^\/goal\s+\S/u.test(row.text ?? '')) set.command = row.key;
      else if (!set.command || set.command !== this.command?.key || row.kind !== 'companion' && row.kind !== 'assistant') this.flushGoalSet();
    }
    if (row.kind === 'compact') {
      this.compacted = true;
      // The turn before the boundary: an automatic compaction can cut into a reply, whose prompt stays before it.
      let before: Turn | undefined;
      for (let i = this.turns.length - 1; i >= 0 && !before; i--) if (!this.turns[i].optimistic) before = this.turns[i];
      const compaction = { uuid: row.key, ...(row.timestamp && { at: row.timestamp }) };
      if (before && before.compactAfter?.uuid !== row.key) {
        before.beforeCompact = true;
        before.compactAfter = compaction;
        this.settledMessages.delete(before);
      }
      if (!before) this.leadingCompaction = compaction;
    }
    else if (row.kind === 'user' || row.kind === 'assistant') this.compacted = false;
    const refs = row.attachments?.map(attachment => {
      this.attachments.set(attachment.ref.id, attachment);
      return attachment.ref;
    });
    if (row.kind === 'compact' || row.kind === 'command' && /^\/compact(?:\s|$)/.test(row.text ?? '')) this.restoring = true;
    else if (row.kind !== 'attachment' && row.kind !== 'hidden' && row.kind !== 'command' && row.kind !== 'shellOutput' && row.kind !== 'duration') this.restoring = false;
    if (row.kind === 'attachment' && this.restoring) return;
    if (row.kind === 'attachment' && refs) {
      const turn = this.current;
      const inReply = !turn?.user || turn.parts.size > 0 || turn.results.size > 0 || !!turn.peerMessages?.length;
      const inputs = refs.filter(ref => !inReply || !ref.image);
      if (inputs.length && turn?.user) {
        const textOffset = turn.user.text.length;
        turn.user.attachments = [...turn.user.attachments ?? [], ...inputs.map(ref => ref.image ? { ...ref, textOffset } : ref)];
      }
      const images = inReply ? refs.filter(ref => ref.image) : [];
      if (images.length) this.appendReplyAttachments(this.current ??= this.newTurn(), images);
      return;
    }
    if (row.kind === 'command' && row.shell !== undefined) {
      // A `!` command is a turn of its own at once: its output is its result, a model reply may follow.
      this.command = undefined;
      this.applyUser(row, existingUsers, allowPending);
      return;
    }
    if (row.kind === 'command') {
      this.command = row;
      return;
    }
    if (row.kind === 'shellOutput') {
      // The page read may start at the output, its command on an older page (as a tool result can).
      if (!this.current && this.transcript.partialStart) this.current = this.newTurn(undefined, false, undefined, row.timestamp);
      const turn = this.current;
      if (!turn || turn.parts.size || turn.shell?.stdout !== undefined || turn.user && !turn.shell) return;
      turn.shell = { command: turn.shell?.command ?? '', stdout: row.shellOutput?.stdout ?? '', stderr: row.shellOutput?.stderr ?? '', ...(row.timestamp && { at: row.timestamp }) };
      // Written once the command ended: whatever a stop marked, it ran to the end.
      turn.finished = true;
      turn.interrupted = turn.userStopped = false;
      turn.preview = '';
      return;
    }
    if (row.kind === 'interruption') {
      if (this.current) { this.current.stopped = true; this.current.stoppedAt = row.timestamp; }
      return;
    }
    if (row.kind === 'compact') {
      this.command = undefined;
      return;
    }
    if (row.kind === 'user') {
      this.command = undefined;
      this.applyUser(row, existingUsers, allowPending);
      if (refs && this.current?.user) this.current.user.attachments = refs;
      return;
    }
    if (this.command && (row.kind === 'companion' || row.kind === 'assistant')) {
      this.applyUser(this.command, existingUsers, allowPending);
      // "/goal <condition>" became the turn its set record belongs to.
      if (this.goalSet?.command === this.command.key) this.flushGoalSet();
      this.command = undefined;
    }
    if (row.kind === 'notification') {
      const turn = this.current ??= this.newTurn();
      const position = this.replyPosition(turn);
      if (row.text) (turn.taskNotifications ??= []).push({ id: row.key, text: row.text, ...position });
      if (row.peers?.length) {
        for (const peer of row.peers) {
          const identity = JSON.stringify([peer.sender, peer.id]);
          if (this.seenPeerMessages.has(identity)) continue;
          this.seenPeerMessages.add(identity);
          (turn.peerMessages ??= []).push({ ...peer, ...position, notificationsBefore: turn.taskNotifications?.length ?? 0 });
        }
      }
      return;
    }
    if (row.kind === 'duration') {
      if (this.current) {
        this.current.durationComplete = true;
        this.current.durationAt = row.timestamp;
        this.current.stopped = false;
        this.current.stoppedAt = undefined;
        this.current.userStopped = false;
        this.current.interrupted = false;
        if (row.durationMs !== undefined) (this.current.durations ??= new Map()).set(row.key, row.durationMs);
        this.current.backgroundAgents = row.backgroundAgents;
        this.current.backgroundWorkflows = row.backgroundWorkflows;
        // A timing row may be visible while the final text is still queued.
        if (this.current.parts.size || !this.current.preview) {
          this.current.finished = true;
          this.current.preview = '';
        }
      }
      return;
    }
    if (row.kind === 'result') {
      if (!this.current && this.transcript.partialStart) this.current = this.newTurn(undefined, false, undefined, row.timestamp);
      for (const item of row.results ?? []) this.current?.results.set(item.id, { result: item.result, isError: item.isError, ...(item.editPatch && { editPatch: item.editPatch }), ...(item.cellEdit && { cellEdit: item.cellEdit }), ...(item.answers && { answers: item.answers }), ...(item.resultCwd && { resultCwd: item.resultCwd }) });
      if (refs && this.current) this.appendReplyAttachments(this.current, refs);
      return;
    }
    if (row.kind !== 'assistant') return;
    const turn = this.current ??= this.newTurn();
    // Subsequent model output in the same turn means an earlier canceled step (e.g. a single self-killed tool)
    // did not stop the turn: clear stale interrupted state and timestamp.
    turn.stopped = false;
    turn.stoppedAt = undefined;
    turn.userStopped = false;
    turn.interrupted = false;
    if (refs) this.appendReplyAttachments(turn, refs, row.text);
    const sameResponse = !!row.responseId && turn.responseId === row.responseId;
    // Where an Antigravity step starts among the notices stays where it was first read (a re-read row keeps its place).
    const agy = row.agyStep && { agyStep: row.agyStep, at: row.timestamp,
      noticesBefore: turn.parts.get(row.key)?.noticesBefore ?? turn.taskNotifications?.length ?? 0 };
    turn.parts.set(row.key, { text: row.text ?? '', tools: row.tools ?? [], ...(row.cwd && { cwd: row.cwd }), ...agy });
    turn.timestamp ??= row.timestamp;
    turn.responseId = row.responseId;
    turn.responseComplete = !!row.responseComplete || (sameResponse && !!turn.responseComplete);
    turn.durationComplete = false;
    if (turn.responseComplete) {
      // A response can finish before a second response in the same turn has
      // reached disk. Keep an observed, aligned suffix across that interval.
      const canonical = matchText(this.canonicalText(turn));
      const preview = matchText(turn.preview);
      turn.finished = !(canonical && preview.length > canonical.length && preview.startsWith(canonical));
      if (turn.finished) turn.preview = '';
      turn.interrupted = false;
    } else {
      turn.finished = false;
    }
  }

  private applyGoal(row: TranscriptRow) {
    if (row.goalEcho) {
      // "Goal set: …" right after its command: the set record before the command already stands for it,
      // unless the page read began after that record. Then the echo does, in the command's turn.
      if (this.goalSet?.row.goal?.condition === row.goal!.condition) return;
      this.flushGoalSet();
      const command = this.command && /^\/goal\s+\S/u.test(this.command.text ?? '') ? this.command.key : undefined;
      this.goalSet = { row, restated: false, command };
      return;
    }
    this.flushGoalSet();
    if (row.goal!.kind === 'set') this.goalSet = { row, restated: this.compacted };
    else this.pushGoal(row);
  }
  private flushGoalSet() {
    const set = this.goalSet;
    this.goalSet = undefined;
    // A compaction's restatement of the goal already going on is no new setting.
    if (set && (set.command || !set.restated)) this.pushGoal(set.row);
  }
  /** Consecutive not-met checks of one goal are one row (with each reason); an error's notice
   * and the cleared record of one clearing are one row; a check-in delivered twice is one. */
  private pushGoal(row: TranscriptRow) {
    const turn = this.current ??= this.newTurn();
    const list = turn.taskNotifications ??= [], goal = row.goal!, last = list.at(-1), previous = last?.goal;
    if (last && previous?.kind === goal.kind && (previous.condition === goal.condition || goal.kind === 'cleared' && (!previous.condition || !goal.condition))) {
      if (goal.kind === 'not-met') {
        const reasons = [...previous.reasons ?? [previous.reason ?? ''], goal.reason ?? ''];
        list[list.length - 1] = { ...last, text: row.text ?? last.text, goal: { ...previous, ...goal, count: (previous.count ?? 1) + 1, reasons } };
        return;
      }
      if (goal.kind === 'cleared') {
        list[list.length - 1] = { ...last, goal: { ...previous, ...goal, condition: previous.condition ?? goal.condition, notice: previous.notice ?? goal.notice } };
        return;
      }
      if (goal.kind === 'checkin' && JSON.stringify(previous) === JSON.stringify(goal)) return;
    }
    list.push({ id: row.key, text: row.text ?? '', goal, ...this.replyPosition(turn) });
  }

  /**
   * Claude Code saves prompts in the order it receives them. Once a later send
   * is saved, earlier sends still unmatched were saved under a text the match
   * does not know, or never submitted. Kept, such a bubble stays below every
   * later turn, takes the live screen as its preview and can never settle.
   */
  private retireUnmatched(stale: Turn[], matchedBy: string) {
    if (!stale.length) return;
    this.turns = this.turns.filter(turn => !stale.includes(turn));
    this.pendingCount -= stale.length;
    diagnostic.event('display.pending.retired', { matchedBy, turns: stale.map(turn => ({ turn: turn.index,
      text: summarize(turn.user?.text ?? ''), preview: summarize(turn.preview), interrupted: turn.interrupted })) });
  }

  private applyUser(row: TranscriptRow, existingUsers: Set<string | undefined> | undefined, allowPending: boolean): void {
    const text = row.text ?? '';
    const sent = allowPending && this.pendingCount && !existingUsers?.has(row.key) ? this.turns.slice(-this.pendingCount) : [];
    // A `!` command sent from the chat ("!ls") is recorded as its command ("ls", shown "! ls").
    const shell = row.shell;
    const pending = sent.find(turn => shell !== undefined ? sameShellCommand(turn.user?.text ?? '', shell) : samePrompt(turn.user?.text ?? '', text));
    const turn = pending ?? this.newTurn(text, false, row.key, row.timestamp);
    if (pending) {
      this.retireUnmatched(sent.slice(0, sent.indexOf(pending)), row.key);
      this.turns.splice(this.turns.indexOf(pending), 1);
      this.pendingCount--;
      this.turns.splice(this.turns.length - this.pendingCount, 0, pending);
    }
    turn.optimistic = false;
    turn.userUuid = row.key;
    turn.timestamp ??= row.timestamp;
    if (shell !== undefined) turn.shell = { command: shell };
    else delete turn.shell;
    if (row.steer) turn.steer = true; else delete turn.steer;
    if (row.asyncReplies?.length) turn.asyncReplies = row.asyncReplies; else delete turn.asyncReplies;
    if (turn.user) {
      turn.user.source = 'jsonl'; turn.user.text = text; turn.user.timestamp = row.timestamp;
      // Claude Code reads the prompt's @-mentions from this directory.
      if (row.cwd) turn.user.cwds = [{ textOffset: 0, cwd: row.cwd }]; else delete turn.user.cwds;
    }
    this.current = turn;
  }
}

export { JsonlDecoder } from './jsonl';
export { extractPreview } from './screen';
