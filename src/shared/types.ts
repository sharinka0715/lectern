import type { Locale, LocalePreference } from './i18n';
import type { SshConfigImport } from './ssh-config';
import type { UpdateState } from './update-check';
import type { HostCheck } from './host-tools';
import type { LaunchPreferences } from './prompt-cache';
import type { PetInfo, PetPreferences, PetSummary, PetTarget } from './pet';
import type { GlassOverride } from './glass';
import type { CliAgent } from './cli-kinds';
export type HostKind = 'local' | 'ssh';
export interface Workspace {
  id: string;
  name: string;
  kind: HostKind;
  cwd: string;
  /** SSH config alias or user@hostname. System OpenSSH owns authentication. */
  host?: string;
  port?: number;
  /** false: saved conversations are not scanned until the user asks (new folders start this way).
   * Running Lectern panes in the folder are still listed. Absent means scanning is on. */
  historyScan?: false;
  /** The CLI this folder's conversations run in (shared/cli-kinds.ts): 'agy' Antigravity CLI (src/agy), 'codex'
   * Codex CLI; absent: Claude Code. */
  agent?: CliAgent;
}
export type WorkspaceEndpoint = Pick<Workspace, 'kind' | 'host' | 'port'>;
/** An SSH machine to log in to; the alias or user@host as typed in the connection. */
export interface SshLoginTarget { host: string; port?: number }
export type SshLoginPromptKind = 'secret' | 'text' | 'hostkey' | 'confirm' | 'info';
/** One OpenSSH prompt during an in-app login (password, one-time code, new host key…). */
export interface SshLoginPrompt { loginId: string; promptId: string; kind: SshLoginPromptKind; text: string; context?: string }
export interface WorkspaceDirectoryPage { path: string; directories: string[]; nextOffset?: number }
/** A machine to discover conversations on, those of the CLI `agent` names (absent: Claude Code's). */
export type HistoryTarget = WorkspaceEndpoint & { agent?: CliAgent };
export interface HistoryProject {
  cwd: string;
  sessionCount: number;
  latestAt?: string;
  exists: boolean;
}
export interface HistoryScan {
  projects: HistoryProject[];
  scannedFiles: number;
  skippedFiles: number;
  truncated: boolean;
  claudeDir: string;
  diagnostic?: string;
}
export interface CompletionItem {
  /** Literal command name or cwd-relative path, without the trigger or quoting. */
  value: string;
  /** `skill`: one mentioned as `$name` (Codex CLI's skills, codex/skills.ts), not `/name`. */
  kind: 'command' | 'directory' | 'file' | 'skill';
  source: 'builtin' | 'user' | 'project' | 'plugin' | 'workspace';
}
/** `skill`: after a `$` (a CLI whose skills are mentioned so: Codex CLI). */
export interface CompletionQuery { kind: 'slash' | 'mention' | 'skill'; prefix: string }
export interface ArtifactEntry {
  name: string;
  /** Workspace-relative for project files, absolute for explicitly allowed external paths. */
  path: string;
  kind: 'file' | 'directory';
}
export interface ArtifactDirectory { path: string; entries: ArtifactEntry[]; truncated: boolean; nextOffset?: number }
/** 'outside' marks a privacy-sensitive path deferred until the user opens it. */
export type ArtifactResolution = { path: string } | 'outside' | 'missing' | null;
/** An incomplete search cannot establish whether a previously found target is still unique. */
export type ArtifactReferenceResult = ArtifactResolution | undefined;
/** A path as written, or with the directory Claude Code was in when it wrote it (the record's
 * `cwd`, absolute): a relative path is looked for there first. */
export type ArtifactReference = string | { path: string; cwd: string };
export type ArtifactPreview = {
  path: string;
  name: string;
  size: number;
  mime: string;
  truncated: boolean;
  notice?: string;
  text?: string;
  data?: Uint8Array;
  /** Cross-origin lectern-preview:// (HTML) or lectern-media:// (streamed large media/PDF) URL. */
  previewUrl?: string;
  /** Structured read-only preview for Office documents (.docx / .xlsx / .pptx). */
  office?: import('./office').OfficePreviewData;
  /** A text file too large to open at once: nothing was read, the user chooses to open or download it. */
  large?: boolean;
} & (
  | { kind: 'directory'; entries: ArtifactEntry[]; nextOffset?: number }
  | { kind: 'text' | 'markdown' | 'html' | 'code' | 'image' | 'pdf' | 'video' | 'audio' | 'document' | 'binary' }
);
export interface PaneInfo {
  id: string;
  sessionName: string;
  cwd: string;
  command: string;
  title: string;
  sessionId?: string;
  managed: boolean;
  /** Attached by an explicit Lectern binding to a user's existing tmux pane. */
  explicitlyBound?: boolean;
  active: boolean;
}
export interface TranscriptPosition { inode: string; offset: number }
export type ReplyBaselines = Record<string, TranscriptPosition>;

export interface SessionInfo {
  /** End of the observed file; completedThrough is a proven reply record end, not an mtime. */
  replyProgress?: TranscriptPosition & { completedThrough?: number; reset?: boolean };
  id: string;
  title: string;
  titleSource?: 'custom' | 'ai' | 'summary' | 'prompt';
  forkParentId?: string;
  historySegmentCount?: number;
  historySourceIds?: string[];
  path?: string;
  updatedAt?: string;
  paneId?: string;
  mapping: 'exact' | 'manual' | 'unbound';
  explicitlyBound?: boolean;
  status?: NavigationSessionStatus;
  statusDetail?: string;
  /** Codex CLI: Persistent turn currently paused in a timed wait (clock.sleep / ∞ Sleeping), not actively generating. */
  sleeping?: boolean;
  /** Live /goal loop is autonomously continuing (not met, failed, paused, or cleared); suppresses completion chimes. */
  goalActive?: boolean;
  /** The reply is done but background shells, subagents, monitors or workflows still run. */
  background?: string;
  /** When discovery read the screen `status` comes from (ms, this machine's clock; Codex CLI): the sidebar takes it over
   * an open reader's status observed before it (sidebar-status.ts). */
  statusAt?: number;
}
export interface ResumeOptions {
  /** Start Claude Code with --dangerously-skip-permissions ("full access"). */
  bypass?: boolean;
  /** Main process only (never from the renderer): the model and effort a CLI that takes them only at launch resumes
   * with (Antigravity CLI through a gateway). */
  launchChoices?: import('./model-catalog').LaunchChoices;
}
/** A resumed (or new) conversation, and what its start said beyond that: with full access asked for, its CLI
 * started in another mode (Claude Code's mode turned off by settings: `notice`, its own words; Codex CLI's sandbox
 * limited by the machine's requirements). */
export type ResumedSession = SessionInfo & { bypassUnavailable?: { mode?: string; notice?: string } };
export type NavigationSessionStatus = 'history' | 'idle' | 'working' | 'waiting' | 'error' | 'unknown';
export interface ToolBlock {
  /** 调用之前的正文长度，单位与 String.slice 一致。null 表示调用位于尚未加载的历史页。 */
  textOffset?: number | null;
  id: string;
  name: string;
  input: string;
  result?: string;
  editPatch?: import('./edit-patch').EditHunk[];
  cellEdit?: { before: string; after: string };
  /** An AskUserQuestion's answers, from Claude Code's record of the result (its `toolUseResult`). */
  answers?: QuestionAnswer[];
  isError?: boolean;
  /** Not a tool: reasoning Claude Code folds into "Thought for Ns". Its text is `result`. */
  thought?: { durationMs?: number };
  /** No result, and none will come: the subagent that called it was interrupted or stopped, or ended
   * (or its end is unknown) without one. Shown as such, not as in progress (subagent-reader.ts). */
  unfinished?: 'interrupted' | 'incomplete';
  /** Claude Code's working directory when it wrote the call, and when it wrote the result (a `cd` in
   * the command already shows in the result's). Relative paths in each are resolved from there. */
  cwd?: string;
  resultCwd?: string;
}
/** One question of an answered AskUserQuestion: what was chosen (several joined by ", "; none: not answered)
 * and the notes typed on it. */
export interface QuestionAnswer {
  question: string;
  header?: string;
  answer?: string;
  notes?: string;
  /** Antigravity CLI: the part of `answer` the user typed in ("Write-in…"), and the options picked with it. */
  written?: string;
  choices?: string[];
  /** Antigravity CLI: the user skipped this question (Esc), no answer. */
  skipped?: boolean;
}
/** One changed file of a git working tree (paths relative to its root). */
export interface GitChange {
  path: string;
  status: 'modified' | 'added' | 'deleted' | 'renamed' | 'untracked' | 'conflict';
  from?: string;
  added?: number;
  removed?: number;
  binary?: true;
}
export interface GitChanges { root: string; repo: string; branch?: string; files: GitChange[]; total: number; added: number; removed: number }
/** A folder's repository changes; `guarded`: a macOS privacy folder, read only when the user asks. */
export type GitChangesResult = { kind: 'repo'; changes: GitChanges } | { kind: 'none' } | { kind: 'guarded' };
export interface PeerMessage {
  id: string;
  sender?: string;
  source: 'session' | 'agent' | 'handback' | 'coordinator';
  unverified?: boolean;
  text: string;
}
export interface MessageAttachment {
  id: string;
  name: string;
  image?: true;
  revision?: string;
  /** Counts before an image: UTF-16 code units of reply text, tool calls, peer messages and notices. */
  textOffset?: number;
  toolsBefore?: number;
  peersBefore?: number;
  notificationsBefore?: number;
  /** Present for file-backed references. Embedded transcript bodies are fetched on demand by id. */
  path?: string;
  /** A folder Claude Code attached (an @-mentioned directory). */
  directory?: true;
}
/** One event of Claude Code's native /goal shown in the chat (core/goal-records.ts). */
export type GoalEventKind = 'set' | 'not-met' | 'met' | 'failed' | 'cleared' | 'paused' | 'resumed' | 'retry' | 'checkin';
export interface GoalEvent {
  kind: GoalEventKind;
  condition?: string;
  /** The evaluator's reason (not met, met, impossible). */
  reason?: string;
  /** Consecutive not-met checks shown as one row: how many, and their reasons oldest first. */
  count?: number;
  reasons?: string[];
  iterations?: number;
  durationMs?: number;
  tokens?: number;
  /** Claude Code's own words: a pause or retry notice, a check-in's summary, an error's clear. */
  notice?: string;
  /** A check-in: how long the evaluation has been deferred, and the background work it lists. */
  minutes?: number;
  tasks?: string[];
}
/** What Lectern knows of the session's goal (core/goal-status.ts, main/controller.ts). */
export type GoalPhase = 'set' | 'checking' | 'not-met' | 'deferred' | 'retrying' | 'paused';
export interface GoalObservation {
  status: 'active' | 'met' | 'failed' | 'cleared';
  /** While active: just set, being checked, last check not met, check deferred, retrying, paused. */
  phase?: GoalPhase;
  /** Empty when only the screen shows a goal whose records were not read. */
  condition: string;
  /** When it was set (its record's time); not after a /compact restated it without the setting. */
  setAt?: string;
  endedAt?: string;
  /** Not-met checks since it was set (in the records read), and the latest reason. */
  checks: number;
  lastReason?: string;
  lastCheckAt?: string;
  result?: { reason?: string; iterations?: number; durationMs?: number; tokens?: number };
  /** Claude Code's latest pause or retry notice while active; an error that cleared it. */
  notice?: string;
  deferred?: { at?: string; minutes?: number; tasks: string[]; summary: string };
  /** transcript: the records read; probe: the last record before them; screen: the indicator only. */
  source: 'transcript' | 'probe' | 'screen';
  /** The live indicator above the input box ("◎ /goal active (12s)"): its timer as shown. */
  screen?: { state: 'active' | 'paused'; elapsed?: string };
  /** No live Claude Code: an active goal comes back when the session is resumed. */
  history?: boolean;
}
export interface ReplyNotice {
  id: string;
  text: string;
  goal?: GoalEvent;
  textOffset?: number;
  toolsBefore?: number;
}
/** A place in a reply (replyParts): after this much of its text, this many of its tools and of its notices. */
export interface ReplyPosition { textOffset: number; toolsBefore: number; notificationsBefore: number }
/** Antigravity CLI: a stretch of a reply that is the work before an answer, folded under one row once that answer is
 * there: from the first step that called tools to the answer step (one that calls none; agy writes it once complete),
 * the answer's thinking included (agy/transcript.ts marks the steps, MessageDisplay.processesOf finds them). */
export interface ReplyProcess {
  from: ReplyPosition;
  /** Where the answer's text starts. */
  to: ReplyPosition;
  /** When its first step started and when the answer step started (agy's step times, whole seconds). */
  startedAt?: string;
  answeredAt?: string;
}
/** When a reply's turn ended, from its JSONL records. */
export interface TurnTiming {
  /** The turn_duration record's time, or the interruption record's. */
  at: string;
  /** Claude Code's own durationMs (summed over the turns in this reply): it leaves out
   * the time a permission prompt or question waited on the user. Absent when interrupted. */
  workMs?: number;
  /** From the prompt's record to `at`, waiting included. Absent without a recorded prompt. */
  wallMs?: number;
  stopped?: boolean;
}
/** One turn of a conversation not loaded yet: its prompt record, where it starts, and the openings of the
 * prompt and of the first reply text after it (the turn rail beside the conversation). */
export interface TurnIndexEntry {
  uuid: string;
  /** Byte offset of the prompt record in the conversation's history (logical over resumed segments). */
  offset: number;
  timestamp?: string;
  prompt: string;
  reply?: string;
}
/** The turns before the loaded messages back to the nearest compaction above them, or to the start
 * (`compaction` absent): its boundary record, where it is (logical offset) and when it was written. */
export interface TurnScan {
  entries: TurnIndexEntry[];
  compaction?: { uuid: string; offset: number; timestamp?: string };
}
export interface ChatMessage {
  /** Active-branch, persisted human checkpoint; never a GUI turn index. */
  rewindUuid?: string;
  /** Codex CLI: sent while its turn ran (a steer): listed among the prompts, but Codex rewinds to none of these. */
  steer?: boolean;
  /** Codex CLI: this prompt answers non-blocking questions (shared/codex-async.ts): which ones, and what. */
  asyncReplies?: { call: string; index: number; answer: string }[];
  /** A persisted prompt: the uuid of its record (TurnIndexEntry.uuid). */
  recordUuid?: string;
  /** A compaction comes after this message on the selected branch (the last message of the turn before it),
   * the turn rail (TurnRail.tsx) draws a line there. */
  beforeCompact?: boolean;
  /** That compaction: its boundary record and when it was written. */
  compactAfter?: { uuid: string; at?: string };
  /** The loaded history starts with a compaction before this message (none of the turns before it is
   * loaded): the rail draws its line above the first turn. */
  afterCompact?: { uuid: string; at?: string };
  taskNotifications?: ReplyNotice[];
  peerMessages?: (PeerMessage & { textOffset: number; toolsBefore: number; notificationsBefore?: number })[];
  attachments?: MessageAttachment[];
  /** The user interrupted this reply (Esc, or a refused tool permission). */
  interrupted?: boolean;
  /** Antigravity CLI: the reply's work before each answer that is there, in order (never in a Claude Code reply). */
  processes?: ReplyProcess[];
  /** A bash-mode command (`!cmd`, shared/shell-command.ts): on the prompt, the command; on its reply, also
   * what it printed (none yet: it still runs). The model's answer to it, if any, is the reply's text. */
  shell?: ShellRun;
  id: string;
  role: 'user' | 'assistant' | 'system';
  text: string;
  tools: ToolBlock[];
  /** The working directory along a message's text: from each `textOffset` on, the `cwd` Claude Code
   * recorded with that text (it changes after a `cd`). Relative paths in the text are resolved from there;
   * a prompt has one, where Claude Code read its @-mentions. */
  cwds?: { textOffset: number; cwd: string }[];
  source: 'jsonl' | 'preview' | 'pending';
  status: 'streaming' | 'complete';
  timestamp?: string;
  timing?: TurnTiming;
}
/** A command Claude Code ran itself in bash mode, as recorded (ANSI codes kept). */
export interface ShellRun { command: string; stdout?: string; stderr?: string }
export type SessionStatus = 'connecting' | 'idle' | 'working' | 'waiting' | 'offline' | 'error';
export type { ExecutionModeObservation, ContextUsageObservation } from '../core/session-telemetry';
export type EndpointBilling = 'subscription' | 'api' | 'third-party' | 'signed-out' | 'unknown';
export interface SubscriptionWindow {
  usedPercentage: number;
  /** Unix epoch seconds, never a relative duration. */
  resetsAt?: number;
}
/** A limit window of a CLI that names its windows by length (Codex CLI: its primary is not always the 5-hour one). */
export interface QuotaWindow extends SubscriptionWindow {
  /** The window's length (token_count's window_minutes: 300, 10080); absent when only the status line named it. */
  minutes?: number;
  /** The CLI's name for it: "5h", "daily", "weekly", "monthly", "annual", or "usage" / "secondary usage" for others. */
  label: string;
}
/** Antigravity CLI's quota groups: Google's models ("gemini", Orchestrator included) and the others ("3p": Claude, GPT). */
export type AgyQuotaGroup = 'gemini' | '3p';
export interface NativeStatusLineObservation {
  promptCache?: { ttl?: '5m' | '1h'; expiresAt?: number; warm?: boolean; cachingObserved?: boolean };
  /** The current model's windows (Antigravity CLI: its group's). */
  fiveHour?: SubscriptionWindow;
  sevenDay?: SubscriptionWindow;
  /** Antigravity CLI signed in with a Google account: every group's windows, each group counted on its own, and the
   * current model's group (the one `fiveHour` and `sevenDay` are of). */
  agyQuota?: { current: AgyQuotaGroup; groups: Partial<Record<AgyQuotaGroup, { fiveHour?: SubscriptionWindow; sevenDay?: SubscriptionWindow }>> };
  /** Codex CLI signed in with ChatGPT: every limit window it reports, in its order (primary, secondary), each with its
   * length; `fiveHour` and `sevenDay` stay unset (the controller's quota-as-of rules are Claude Code's). */
  quotaWindows?: QuotaWindow[];
  /** The plan the quota is of, as the CLI names it (Codex CLI's rate_limits.plan_type: "plus", "pro"…). */
  quotaPlan?: string;
  /** Unix epoch seconds: the 5h and 7d figures are at least this recent (main/quota-as-of.ts). Absent: not known. */
  quotaAsOf?: number;
  /** Native gateway spend_limit or custom route observed in the live callback environment. */
  nonSubscriptionRoute?: 'gateway' | 'custom';
  sessionId: string;
  modelId: string;
  modelName?: string;
  /** Antigravity CLI: the model without its effort suffix ("Gemini 4 Neon" for "Gemini 4 Neon (High)"), or
   * "Orchestrator" for one of its variants ("Orchestrator (Neon)"), as Lectern's model menu lists it. */
  modelFamily?: string;
  effort?: string;
  /** Antigravity CLI through an enterprise model gateway, which reports no effort and can't change it mid-conversation:
   * the model and effort Lectern started this process with (the menus work out the level from them). */
  agyGateway?: { model?: string; effort?: import('./model-catalog').EffortLevel };
  contextWindowSize?: number;
  usedPercentage?: number;
  /** Current request's input, including cache reads and writes, when supplied. */
  inputTokens?: number;
  /** The running CLI's version, from the status line callback. */
  version?: string;
  /** Antigravity CLI: where it compacts on its own (Claude Code's is worked out from the shares above). */
  compactThreshold?: import('./compact-threshold').CompactThreshold;
}
export interface ConversationTask {
  id: string;
  title: string;
  status: 'pending' | 'in_progress' | 'completed';
}
/** A live native progress line, not JSONL usage or a billing counter. Keep
 * abbreviated values at their original precision (e.g. 1.5k, not 1500). */
export interface TurnProgressObservation {
  activity: string;
  compactPhase?: 'before' | 'compacting' | 'after';
  elapsed?: string;
  tokens?: { display: string; direction?: 'up' | 'down' };
  detail?: string;
}
/** Last completed compaction recorded in this session's loaded main history. */
export interface CompactReceipt {
  id: string;
  timestamp?: string;
  trigger?: 'auto' | 'manual';
  durationMs?: number;
  /** Optional last live counter observed for this exact operation; not persisted request usage. */
  lastObservedTokens?: TurnProgressObservation['tokens'];
  /** Native estimates of context size on each side, NOT compaction request usage. */
  preTokens?: number;
  postTokens?: number;
  /** Claude Code wrote the summary ahead of time (compactMetadata.precomputed): its duration is only the swap. */
  precomputed?: boolean;
  /** The compaction request's own tokens, where the CLI records them (Antigravity CLI's checkpoint; Claude Code does not). */
  usage?: { inputTokens: number; outputTokens: number; cacheReadTokens?: number };
  /** A rewind's summary ("Summarize from here" / "up to here"): which way, how many messages, the context typed. */
  summarize?: 'from' | 'up_to';
  messagesSummarized?: number;
  userContext?: string;
}
export interface HandoffHistorySnapshot {
  messages: ChatMessage[];
  /** 原文件内已脱离所选路径的记录，单独按落盘顺序展示。 */
  otherRecords?: ChatMessage[];
  cursor?: string;
  notice?: string;
}

/** A subagent transcript file of a session (`<session>/subagents/agent-<id>.jsonl`). */
export interface SubagentFile {
  agentId: string;
  /** Its transcript's size (listSubagents; the poll's listing leaves it out). */
  size?: number;
  modifiedAt?: string;
  /** From its `.meta.json`, when Claude Code wrote one. */
  agentType?: string;
  description?: string;
  /** The Agent call that launched it. */
  toolUseId?: string;
  /** Claude Code 2.1.310+: the subagent's last run has ended. */
  finished?: boolean;
  /** Claude Code 2.1.310+ (absent from 2.1.300 meta files). */
  isBuiltIn?: boolean;
  /** Claude Code 2.1.310+: its latest resume (written with `finished` cleared). */
  revivedAt?: string;
  /** Stopped from the UI (kept across a later resume). TaskStop by the main agent does not set it. */
  stoppedByUser?: boolean;
  /** Its transcript ends with "[Request interrupted by user]" (TaskStop, a stop from the UI):
   * that record's time. Claude Code writes no `finished` for such a stop (2.1.310–2.1.337). */
  interruptedAt?: string;
  /** `requestShape` "foreground": a call that waited for the subagent. */
  foreground?: boolean;
  /** Claude Code 2.1.330+: the subagent's model. */
  model?: string;
  /** A subagent's own subagent: the agent ID of the one that launched it (2.1.332–2.1.341). */
  parentAgentId?: string;
  /** When its meta file was last written: its launch, resume or end. */
  metaModifiedAt?: string;
  /** The time of its transcript's first record (its launch), when read. */
  startedAt?: string;
}

/** Every subagent of a session as the poll lists them (subagent-files.ts): changes only when a meta file or the set of transcripts does. */
export interface SubagentListing { revision: number; files: SubagentFile[] }
/** The background shells the session's subagents started, as their own transcripts record them
 * (backend/subagent-shells.ts): changes only when one of them does. */
export interface SubagentShellListing { revision: number; shells: import('./activity').SessionActivity[] }

/** One subagent's own conversation, read incrementally like the main transcript. */
export interface SubagentTranscript {
  agentId: string;
  /** Grows whenever the messages change; a caller already at it gets no messages. */
  revision: number;
  messages?: ChatMessage[];
  historyPage: { hasOlder: boolean; cursor: string };
  notice?: string;
  /** Claude Code has not written its transcript (yet), or it is gone. */
  missing?: boolean;
}

/** Where a background shell's or monitor's shown output comes from. */
export interface TaskOutputSource {
  /** 'task' (its own output file), 'file:<n>' (a file its command wrote to) or 'transcript'. */
  key: string;
  kind: 'task' | 'file' | 'transcript';
  /** A redirect file as resolved: absolute, or under `~`. */
  path?: string;
  stream?: 'stdout' | 'stderr' | 'both';
}
/** A background shell's or monitor's output for the task column. */
export interface TaskOutput {
  toolId: string;
  /** Grows whenever anything below changes; a caller already at it gets no text. */
  revision: number;
  sources: TaskOutputSource[];
  /** The key of the source shown. */
  source: string;
  text?: string;
  /** Bytes before the shown text that were not read (0: it starts at the beginning). */
  omitted: number;
  /** More can be read before the shown text. */
  hasOlder: boolean;
  /** missing: the file is not there (yet); privacy: a macOS privacy folder, read only on request. */
  state: 'ok' | 'missing' | 'privacy' | 'error';
  error?: string;
  /** From the end of the task's own output file. */
  exitCode?: number;
  killed?: boolean;
  /** The task's own output file exists and holds no output. */
  ownEmpty?: boolean;
}
export interface TaskOutputRequest { revision?: number; source?: string; older?: boolean; explicit?: boolean }

export interface SessionSnapshot {
  turnProgress?: TurnProgressObservation;
  lastCompact?: CompactReceipt;
  /** Claude Code's native /goal: active, or how the latest one ended until the next prompt. */
  goal?: GoalObservation;
  tasks?: ConversationTask[];
  /** A branch command was submitted; retry only verification and recovery. */
  pendingFork?: { paneId: string; panePid: number };
  /** How far this view has actually consumed the transcript. */
  transcriptPosition?: TranscriptPosition;
  activity?: import('./activity').SessionActivity[];
  workspaceId: string;
  sessionId: string;
  paneId?: string;
  panePid?: number;
  messages: ChatMessage[];
  /** An opaque ticket for the previous page of this particular transcript view. */
  historyPage?: { hasOlder: boolean; cursor: string };
  screen: string;
  /** Current tmux viewport, without scrollback, when available. */
  viewport?: string;
  /** Styled physical rows and cursor, only requested by an open terminal view. */
  terminalFrame?: TerminalFrame;
  /** Local observation time; retained on read failures to identify a stale frame. */
  screenCapturedAt?: string;
  /** Fresh pane evidence, separate from the message reducer's pending-turn state. */
  navigationStatus?: NavigationSessionStatus;
  navigationStatusDetail?: string;
  /** Codex CLI: turn is paused in a timed wait (clock.sleep / ∞ Sleeping), neither generating nor in the background. */
  sleeping?: boolean;
  /** Planned duration of the active Sleep wait tool (ms), when known from the transcript. */
  sleepDurationMs?: number;
  /** The reply is done but background shells, subagents, monitors or workflows still run. */
  background?: string;
  /** Background shells, subagents, monitors and workflows of the live process, also during a reply. */
  backgroundWork?: import('./activity').BackgroundCounts;
  /** Fresh, strictly recognized empty native composer; recovery sends recheck before paste. */
  nativeInputReady?: boolean;
  /** Current suggestion in the idle native composer of this pane. */
  promptSuggestion?: string;
  /** The same empty composer takes /model and /effort: also while the reply is over and
   * only background subagents or workflows keep Claude Code busy (never during a reply). */
  settingsInputReady?: boolean;
  turnControls?: import('./turn-controls').TurnControls;
  /** Claude Code's /btw side questions asked in this process (btw.ts). */
  btw?: import('./btw').BtwState;
  /** A legacy pane with unknown navigation shows this exact focused slash completion. */
  pendingSettingCommand?: SessionSettingKind;
  /** A native model/effort menu transaction owns this session's input. */
  settingBusy?: boolean;
  question?: import('./question-action').QuestionSnapshot;
  questionBusy?: boolean;
  /** Codex CLI's non-blocking questions: what their cards need beyond the records (shared/codex-async.ts). */
  codexAsync?: import('./codex-async').CodexAsyncSnapshot;
  /** A card of them is being answered (keys in Codex). */
  codexAsyncBusy?: boolean;
  questionUnconfirmed?: boolean;
  /** Claude Code's tool permission dialog, when one is shown and owned by a pending tool call. */
  permission?: import('./native-permission').PermissionSnapshot;
  permissionBusy?: boolean;
  permissionUnconfirmed?: boolean;
  /** A directory trust choice is awaiting native acknowledgement. */
  trustBusy?: boolean;
  /** Explicit manual ownership of this watch's exact native pane. */
  terminalControl?: TerminalControl;
  /** Native model/effort catalog cached for this exact live pane. */
  settings?: SessionSettingsState;
  /** The live Claude process was launched with the Lectern status line callback. */
  statusLineManaged?: boolean;
  /** Whether Lectern's recording hooks deliver this conversation's dialogs (Settings → Session). */
  dialogHooks?: import('./dialog-hooks').DialogHookStatus;
  statusLine?: NativeStatusLineObservation;
  /** Current connection's CLI login category, not the historical conversation's payer. */
  endpointBilling?: EndpointBilling;
  /** Codex, Antigravity: the fingerprint of the machine's sign-in file at this read (accounts-service.ts observe). */
  accountStamp?: string;
  executionMode?: import('../core/session-telemetry').ExecutionModeObservation;
  executionModeLastObserved?: boolean;
  contextUsage?: import('../core/session-telemetry').ContextUsageObservation;
  /** Claude Code version of the running process (status line), else of the latest record. */
  cliVersion?: string;
  /** Only while Claude Code works elsewhere than where the conversation started (the newest record's
   * `cwd` after a `cd`): that directory, and the folder's absolute path (`launch`) its files are relative to. */
  workingDirectory?: { current: string; launch: string };
  /** Claude Code 2.1.310+: `activity` lists every subagent of the session, each with its state
   * from its meta file (core/subagent-status.ts), whatever part of the transcript is loaded. */
  subagentsListed?: boolean;
  /** Only a strictly recognized prompt for this exact workspace can populate this. */
  directoryTrust?: DirectoryTrustSnapshot;
  status: SessionStatus;
  error?: string;
  /** Recoverable parser/mapping notices. */
  notice?: string;
}
/** The sidebar can use a live reader without sending an off-screen transcript. */
export type SidebarStatusObservation = Pick<SessionSnapshot, 'status' | 'paneId' |
  'navigationStatus' | 'navigationStatusDetail' | 'sleeping' | 'background' | 'backgroundWork' | 'error'> & {
  /** When the reader read the screen that gave this status (ms; it is sent again only when the status changes). */
  at?: number;
  /** True when the latest assistant message was interrupted by the user (Esc / refused permission). */
  interrupted?: boolean;
  /** True while a /goal loop is autonomously continuing (not met, failed, paused, or cleared). */
  goalActive?: boolean;
  /** True when a /goal explicitly ended or paused and needs user attention (met, failed, or paused). */
  goalNeedsAttention?: boolean;
  /** True when idle resulted from a non-reply action (rewind/stop restored draft, compact, model switch, trust, takeover). */
  nonReplyIdle?: boolean;
  /** Stable identity of the newest completed non-interrupted assistant reply (prevents false chimes on rewind/bookkeeping). */
  replyKey?: string;
  /** Completed assistant reply keys already on the snapshot when first attached/resumed (seeds rewind & resume dedupe). */
  knownReplyKeys?: string[];
  /** True on the first non-connecting observation of a freshly created/resumed reader (not a live state transition). */
  initial?: boolean;
  /** Transcript EOF offset of a proven finished, non-interrupted reply (aligned with unread receipts & completion chimes). */
  completedReplyOffset?: number;
  /** Latest transcript position observed at this status transition (for completion sound deduplication). */
  transcriptPosition?: TranscriptPosition };
export interface SidebarStatusUpdate {
  workspaceId: string;
  sessionId: string;
  observation?: SidebarStatusObservation;
}
export interface WorkspaceDiscovery {
  workspace: Workspace;
  sessions: SessionInfo[];
  panes: PaneInfo[];
  diagnostic?: string;
}
export const TERMINAL_KEYS = ['Enter', 'Escape', 'Space', 'C-c', 'Up', 'Down', 'Left', 'Right', 'Tab', 'BTab',
  'Backspace', 'Delete', 'Home', 'End', 'PageUp', 'PageDown', 'C-a', 'C-b', 'C-d', 'C-e', 'C-f', 'C-g', 'C-k', 'C-l', 'C-n', 'C-p', 'C-r', 'C-u', 'C-w', 'C-y'] as const;
export type TerminalKey = typeof TERMINAL_KEYS[number];
export type TerminalInput = { type: 'text'; text: string } | { type: 'literal'; text: string } | { type: 'key'; key: TerminalKey };
export interface TerminalControl { token: string; paneId: string }
export interface TerminalFrame { paneId: string; ansi: string; cols: number; rows: number; cursorX: number; cursorY: number; cursorVisible: boolean;
  /** Increases with each capture from a takeover's fast link; poll captures have none. */
  seq?: number }
/** A takeover frame pushed between snapshots. */
export interface TerminalFrameEvent { workspaceId: string; sessionId: string; frame: TerminalFrame }
export type DirectoryTrustDecision = 'trust' | 'exit' | 'continue';
export interface DirectoryTrustSnapshot {
  /** Claude Code's consent to --dangerously-skip-permissions, not a folder (`cwd` empty): the card asks to
   * accept the mode ("trust") or to let Claude Code exit ("exit"). */
  kind?: 'bypass';
  token: string;
  sessionId: string;
  paneId: string;
  cwd: string;
  observedAt: string;
  acceptLabel: string;
  cancelLabel: string;
  cancelDecision?: 'exit' | 'continue';
  warnings?: string[];
  /** Native "Trusting this folder loads …" sentence naming the files trust loads. */
  disclosure?: string;
  /** Yes trusts more than `cwd`, in Claude Code's own words. */
  reach?: TrustReach;
  /** The terminal window is too short for the whole prompt (2.1.347 then names the folder below it, and
   * under about ten rows offers no Yes): the card explains and offers only No. `acceptLabel` is empty. */
  blocked?: 'window-too-short';
  /** Only native text can establish session-only scope. */
  scope: 'session' | 'unspecified';
}
/** What Claude Code 2.1.345+ trusts on Yes when that is more than the folder: the whole git repository
 * the folder is in ("This folder is part of the repository at:", Yes = "Yes, I trust this folder and its
 * repository"; the trust is recorded for `root`), the same for a repository that holds the home folder
 * (every folder in it, not other repositories). A short window shows only a heading ("Trust the whole
 * repository:"), without `note`. */
export interface TrustReach {
  kind: 'repository' | 'home-repository';
  /** The repository's path, verbatim (a wrapped or relative one is never accepted). */
  root: string;
  /** The native sentence on what Yes covers, verbatim and unwrapped. */
  note?: string;
}
export interface DirectoryTrustResult {
  decision: DirectoryTrustDecision;
  sessionId: string;
  paneId: string;
  closed: true;
}
export type SessionSettingKind = 'model' | 'effort';
export interface SessionSettingsState {
  initialization: 'pending' | 'loading' | 'ready' | 'failed';
  menus: Partial<Record<SessionSettingKind, SessionSettingSnapshot>>;
  /** Last native selections restored for this CLI instance, for display only. */
  observed?: Partial<Record<SessionSettingKind, Pick<SessionSettingOption, 'label' | 'description'>>>;
  loading?: SessionSettingKind;
  errors?: Partial<Record<SessionSettingKind, string>>;
  error?: string;
  /** Ultracode in this CLI instance: its composer border, or Lectern's verified switch. */
  ultracode?: boolean;
  /** The Claude Code version that reported the machine's model list. */
  cliVersion?: string;
  /** Antigravity CLI running its Orchestrator: the Planner and Executor the machine's model list read as saved. */
  orchestrator?: import('./model-catalog').AgyOrchestrator;
}
export interface SessionSettingOption { id: string; label: string; description?: string; current: boolean; disabled?: boolean }
export type SettingSwitchMode = 'inline' | 'menu';
export interface SessionSettingSnapshot {
  /** Choices read in the dedicated machine pane, then bound to this business session. */
  source?: 'catalog';
  kind: SessionSettingKind;
  token: string;
  sessionId: string;
  paneId: string;
  observedAt: string;
  command: string;
  options: SessionSettingOption[];
  currentOptionId?: string;
  complete: boolean;
  /** Effort menus: whether the native slider offers Ultracode (dynamic workflows on). */
  ultracodeAvailable?: boolean;
  /** A later native read failed. The previous rows are display-only until refreshed. */
  refreshRequired?: boolean;
  detail?: string;
  /** Exact override or cap acknowledgement for this native effort selection. */
  nativeFeedback?: string;
  /** Antigravity CLI through an enterprise model gateway: choosing an effort restarts the conversation with it
   * (agy can't change it mid-conversation; agy/backend.ts relaunch). */
  relaunch?: boolean;
}
export interface AppInfo {
  platform: string; version: string; demo: boolean;
  /** Whether stable VS Code is installed on this computer (for "Open in VS Code" buttons). */
  vscode?: boolean;
  /** Chromium composites on the GPU, as confirmed by its GPU process (false until then); later changes come through
   * DesktopAPI.onGpuCompositing (a crashed GPU process can leave software compositing). */
  gpuCompositing: boolean;
  /** Glass on or off whatever the GPU (shared/glass.ts): LECTERN_GLASS=1, or an automated run. */
  glass?: GlassOverride;
  /** The sidebar layout chosen before launch (LECTERN_SIDEBAR_LAYOUT, as LECTERN_LOCALE picks the language): taken as the
   * answer to the first-launch question when the preferences have none. The desktop tests' launcher sets it
   * (scripts/fixtures/electron.mjs); the tests of the question itself leave it out. */
  sidebarLayout?: 'separate' | 'merged';
}
/** The app language: what is shown, what the user picked and what the OS asks for. */
export interface LocaleState { locale: Locale; preference: LocalePreference; system: Locale }
export interface DiagnosticsInfo {
  enabled: boolean;
  captureContent: boolean;
  directory: string;
  runId: string;
  maxFileBytes: number;
  maxFiles: number;
  droppedEvents: number;
  lastError?: string;
}
export interface RendererDiagnostic {
  kind: 'error' | 'unhandledrejection' | 'render' | 'action';
  message: string;
  stack?: string;
  workspaceId?: string;
  sessionId?: string;
  data?: Record<string, string | number | boolean | undefined>;
}
export type ChatView = 'primary' | 'secondary';
export type ViewSlot = ChatView | `${string}:${ChatView}`;
export function isValidViewSlot(value: unknown): value is ViewSlot {
  return typeof value === 'string' && (value === 'primary' || value === 'secondary' || /^[\w-]{1,64}:(?:primary|secondary)$/.test(value));
}
export type MenuAction = "preferences" | "help" | "checkForUpdates" | "togglePet" | "hidePet" | "petSettings" | "closeTab" | "newWindow";

export interface WindowTabSummary {
  workspaceId: string;
  sessionId: string;
  title: string;
  draft?: true;
  special?: 'settings' | 'usage';
}

export interface SavedReadingPosition {
  message: string;
  turn?: string;
  after: number;
  offset: number;
}

export interface DetachedTabPayload {
  tab: WindowTabSummary;
  sidePanel?: unknown;
  readingPosition?: SavedReadingPosition;
  screenX?: number;
  screenY?: number;
  sidebarOpen?: boolean;
  /** True when initiated by an interactive dragend (allows merging into another window's tab bar). */
  fromDrag?: boolean;
  /** True when this is the sole tab in the source window (merges into another window; empty-space drop is a no-op). */
  singleTab?: boolean;
}

export interface DetachTabResult {
  action: 'detached' | 'merged' | 'noop';
  windowId?: string;
}

export interface TabDragPreviewInfo {
  workspaceId: string;
  sessionId: string;
  title: string;
  agent?: string;
  special?: 'settings' | 'usage';
  draft?: true;
  tabWidth?: number;
}

export interface TabDragHoverEvent {
  active: boolean;
  sourceWindowId?: string;
  tab?: TabDragPreviewInfo;
  clientX?: number;
  tabWidth?: number;
}

export interface TabDragStartPayload {
  tab: WindowTabSummary;
  sidePanel?: unknown;
  readingPosition?: SavedReadingPosition;
  singleTab: boolean;
  agent?: string;
  tabWidth: number;
  grabOffsetX: number;
  grabOffsetY: number;
  screenX?: number;
  screenY?: number;
}

export interface TabDragMovePayload {
  screenX?: number;
  screenY?: number;
}

export interface TabDragEndResult {
  action: 'detached' | 'merged' | 'reattached' | 'moved' | 'canceled';
  windowId?: string;
  clientX?: number;
}

export interface WindowRosterEntry {
  windowId: string;
  index: number;
  focused: boolean;
  tabs: WindowTabSummary[];
}

export interface WindowBootstrap {
  windowId: string;
  primary: boolean;
  initialTab?: WindowTabSummary;
  initialSidePanel?: unknown;
  initialSnapshot?: SessionSnapshot;
  initialReadingPosition?: SavedReadingPosition;
  initialSidebarOpen?: boolean;
}

export type WindowColors = Record<'light' | 'dark', { background: string; caption: string; symbol: string }>;

export interface DesktopAPI {
  onMenuAction(callback: (action: MenuAction) => void): () => void;
  onOpenSession(callback: (target: PetTarget) => void): () => void;
  onPetFallback(callback: (missingKey: string) => void): () => void;
  listPets(): Promise<PetInfo[]>;
  importPet(): Promise<PetInfo | null>;
  exportPet(key: string): Promise<string | null>;
  removePet(key: string): Promise<void>;
  setPetPreferences(prefs: PetPreferences): Promise<void>;
  setPetSummary(summary: PetSummary): Promise<void>;
  resetPetPosition(): Promise<void>;
  /** Includes initial state. Unfocused windows can be shown without marking messages read. */
  onWindowReadable(callback: (readable: boolean, shown: boolean) => void): () => void;
  info(): Promise<AppInfo>;
  /** GPU compositing became available or went away (AppInfo.gpuCompositing). */
  onGpuCompositing(callback: (enabled: boolean) => void): () => void;
  localeState(): Promise<LocaleState>;
  /** Saves the choice and switches every window and the application menu to it. */
  setLocalePreference(preference: LocalePreference): Promise<LocaleState>;
  onLocaleChange(callback: (state: LocaleState) => void): () => void;
  setWindowTheme(theme: 'system' | 'light' | 'dark'): Promise<void>;
  setWindowColors(colors: WindowColors): Promise<void>;
  exportThemeFile(suggestedName: string, content: string): Promise<string | null>;
  importThemeFile(): Promise<string | null>;
  diagnosticsInfo(): Promise<DiagnosticsInfo>;
  setDiagnosticContent(enabled: boolean): Promise<DiagnosticsInfo>;
  openDiagnosticsDirectory(): Promise<void>;
  markDiagnosticIncident(note: string): Promise<string>;
  reportRendererDiagnostic(report: RendererDiagnostic): Promise<void>;
  listWorkspaces(): Promise<Workspace[]>;
  discoverHistoryProjects(target: HistoryTarget): Promise<HistoryScan>;
  saveWorkspace(workspace: Workspace): Promise<Workspace>;
  removeWorkspace(id: string): Promise<void>;
  /** Start scanning a folder's saved conversations (see Workspace.historyScan). */
  enableHistoryScan(id: string): Promise<Workspace>;
  listWorkspaceDirectories(target: WorkspaceEndpoint, path: string, offset?: number): Promise<WorkspaceDirectoryPage>;
  createWorkspaceDirectory(target: WorkspaceEndpoint, parentPath: string, name: string): Promise<string>;
  /** `/effort ultracode on|off` in this session only; resolves to the verified state. */
  setUltracode(workspaceId: string, sessionId: string, on: boolean): Promise<boolean>;
  /** Options for Claude processes Lectern starts later (dynamic workflows for Ultracode,
   * prompt-cache lifetimes). */
  setLaunchPreferences(preferences: LaunchPreferences): Promise<void>;
  /** Concrete Host aliases from this computer's ~/.ssh/config (and its Includes). */
  listSshConfigHosts(): Promise<SshConfigImport>;
  /** Show a local (this computer) folder in Finder / Explorer / the file manager. */
  revealWorkspace(workspaceId: string): Promise<void>;
  /** Log in once with prompts shown in the app; resolves when a reusable connection exists. */
  sshLogin(loginId: string, target: SshLoginTarget): Promise<'existing' | 'connected'>;
  /** Non-interactive reachability check (BatchMode): ok, or the SSH error to classify. */
  checkSshConnection(target: SshLoginTarget): Promise<{ ok: true } | { ok: false; message: string; disconnected?: true }>;
  connectSsh(target: SshLoginTarget): Promise<{ ok: true } | { ok: false; message: string }>;
  sshMasterState(target: SshLoginTarget): Promise<import('./ssh-connections').SshMasterState>;
  disconnectSsh(target: SshLoginTarget, confirmed?: boolean): Promise<import('./ssh-connections').SshDisconnectResult>;
  /** Whether tmux and Claude Code are usable on the machine (one probe, kept until `force`): the tools found, or why the check could not run. */
  checkHost(target: WorkspaceEndpoint, force?: boolean): Promise<HostCheck>;
  /** Settings → CLI locations: each machine's paths as saved (none in the demo). */
  cliPaths(): Promise<import('./cli-paths').CliPathsEntry[]>;
  /** Saves a machine's paths (an empty one: back to what is found) and uses them from now on; a check with `force`
   * then verifies them. Invalid paths are refused. */
  setCliPaths(target: WorkspaceEndpoint, paths: import('./cli-paths').CliPaths): Promise<import('./cli-paths').CliPaths>;
  /** Current usage totals. An open pane requests them once per data revision. */
  usageReport(): Promise<import('./usage').UsageReport>;
  /** Read the machines' new transcript bytes (those read within the last minute only with `force`). */
  refreshUsage(endpoints: WorkspaceEndpoint[], force?: boolean): Promise<void>;
  onUsageChanged(callback: (progress: import('./usage').UsageProgress) => void): () => void;
  /** Codex and Antigravity accounts (shared/accounts.ts): what Lectern knows, pushed again on every change. */
  accountsState(): Promise<import('./accounts').AccountsState>;
  onAccountsChanged(callback: (state: import('./accounts').AccountsState) => void): () => void;
  onAccountsProgress(callback: (update: import('./accounts').AccountStepProgress) => void): () => void;
  /** Check machines' CLIs (who they are signed in as, the accounts kept there). */
  refreshAccounts(endpoints: WorkspaceEndpoint[], clis?: import('./accounts').AccountCli[]): Promise<import('./accounts').AccountsState>;
  /** Claude Code per-account subscription quota observed from running sessions. */
  claudeQuotaState?(): Promise<import('./claude-quota').ClaudeQuotaState>;
  onClaudeQuotaChanged?(callback: (state: import('./claude-quota').ClaudeQuotaState) => void): () => void;
  refreshClaudeQuota?(endpoints: WorkspaceEndpoint[]): Promise<import('./claude-quota').ClaudeQuotaState>;
  accountConversations(target: WorkspaceEndpoint, cli: import('./accounts').AccountCli): Promise<import('./accounts').AccountConversation[]>;
  /** Close one listed conversation (checked first); the conversation to resume it as. */
  closeAccountConversation(conversation: import('./accounts').AccountConversation): Promise<{ workspaceId: string; sessionId: string }>;
  scanAccountProcesses(target: WorkspaceEndpoint, cli: import('./accounts').AccountCli): Promise<import('./accounts').AccountProcess[]>;
  switchAccount(op: string, target: WorkspaceEndpoint, cli: import('./accounts').AccountCli, key: string): Promise<import('./accounts').AccountSwitchResult>;
  beginAccountLogin(op: string, target: WorkspaceEndpoint, cli: import('./accounts').AccountCli): Promise<import('./accounts').AccountSwitchResult>;
  checkAccountLogin(target: WorkspaceEndpoint, cli: import('./accounts').AccountCli): Promise<import('./accounts').AccountLoginCheck>;
  cancelAccountLogin(op: string, target: WorkspaceEndpoint, cli: import('./accounts').AccountCli, keep: boolean): Promise<import('./accounts').AccountSwitchResult>;
  recoverAccountSwitch(op: string, target: WorkspaceEndpoint, cli: import('./accounts').AccountCli): Promise<import('./accounts').AccountSwitchResult>;
  forgetAccount(target: WorkspaceEndpoint, cli: import('./accounts').AccountCli, key: string): Promise<import('./accounts').AccountsState>;
  /** Reply to a prompt; null cancels the login. */
  answerSshLogin(loginId: string, promptId: string, answer: string | null): Promise<void>;
  cancelSshLogin(loginId: string): Promise<void>;
  onSshLoginPrompt(callback: (prompt: SshLoginPrompt) => void): () => void;
  onTerminalFrame(callback: (event: TerminalFrameEvent) => void): () => void;
  copyText(text: string): Promise<void>;
  copyImage(png: Uint8Array): Promise<void>;
  /** The working changes of the git repository the folder is in (`explicit`: the user asked, so a guarded folder is read too). */
  gitChanges(workspaceId: string, explicit?: boolean): Promise<GitChangesResult>;
  /** The path of a file dropped or pasted from disk; empty for clipboard data such as screenshots. */
  pathForFile(file: File): string;
  /** Copies a pasted or dropped file into the temporary directory of the folder's machine; its path there. */
  uploadAttachment(workspaceId: string, name: string, data: Uint8Array): Promise<string>;
  /** `document`: the Markdown file (as previewed) whose own image this is: read below its directory, even outside the folder. */
  previewInlineImage(workspaceId: string, path: string, document?: string): Promise<ArtifactPreview>;
  previewInlineImageThumbnail(workspaceId: string, path: string, document?: string): Promise<ArtifactPreview>;
  completeComposer(workspaceId: string, view: ChatView, requestId: string, query: CompletionQuery): Promise<CompletionItem[]>;
  cancelComposerCompletion(view: ChatView, requestId: string): Promise<void>;
  /** A conversation in this workspace is shown: index its files for `@` in the background. */
  prefetchFileIndex(workspaceId: string): Promise<void>;
  /** A file index scan for this workspace finished; an open `@` list may ask again. */
  onFileIndexUpdated(callback: (workspaceId: string) => void): () => void;
  /** A machine's model list was read again (a model or effort switch saved new defaults). */
  onModelCatalogUpdated(callback: () => void): () => void;
  previewMessageAttachment(workspaceId: string, sessionId: string, id: string): Promise<ArtifactPreview>;
  /** Embedded images are encoded on this computer; images attached by path, on the machine they are on. */
  previewMessageAttachmentThumbnail(workspaceId: string, sessionId: string, id: string): Promise<ArtifactPreview>;
  downloadMessageAttachment(workspaceId: string, sessionId: string, id: string, options?: import('./downloads').DownloadOptions): Promise<boolean>;
  resolveArtifactReferences(workspaceId: string, references: ArtifactReference[], workspaceIdentity?: string): Promise<ArtifactReferenceResult[]>;
  listArtifactDirectory(workspaceId: string, path?: string, offset?: number): Promise<ArtifactDirectory>;
  /** `whole`: a text file over the open-at-once bound (`large`) is read anyway, up to its own bound. */
  previewArtifact(workspaceId: string, path: string, whole?: boolean): Promise<ArtifactPreview>;
  downloadArtifact(workspaceId: string, path: string, options?: import('./downloads').DownloadOptions): Promise<boolean>;
  /** Open a local workspace file directly with the system's default application. */
  openArtifactExternal(workspaceId: string, path: string): Promise<void>;
  /** Current & recent file downloads with live progress. */
  getDownloads(): Promise<import('./downloads').DownloadItem[]>;
  onDownloads(callback: (items: import('./downloads').DownloadItem[]) => void): () => void;
  cancelDownload(id: string): Promise<void>;
  openDownloadedFile(id: string): Promise<void>;
  revealDownloadedFile(id: string): Promise<void>;
  openDownloadsFolder(): Promise<void>;
  dismissDownload(id: string): Promise<void>;
  clearDownloads(): Promise<void>;
  /** Show a local (this computer) file or folder in Finder / Explorer / the file manager. */
  revealArtifact(workspaceId: string, path: string): Promise<void>;
  /** Open a local or SSH file/folder in VS Code (only offered when VS Code is installed). */
  openArtifactInVsCode(workspaceId: string, path: string, options?: { kind?: 'file' | 'directory'; line?: number }): Promise<void>;
  /** Undefined means the scan was superseded by a change to this folder or its bindings. */
  discover(workspaceId: string, baselines?: ReplyBaselines): Promise<WorkspaceDiscovery | undefined>;
  /** Only a workspace id and start time are broadcast. A join never starts new work. */
  onFolderReadStarted(callback: (workspaceId: string, startedAt: number) => void): () => void;
  joinFolderRead(workspace: Workspace, baselines: ReplyBaselines): Promise<WorkspaceDiscovery | undefined>;
  /** A new conversation. Model and effort apply to this session only; validateMessage is checked, never sent. */
  createSession(workspaceId: string, options?: import("./conversation-settings").NewConversationOptions): Promise<ResumedSession>;
  /** The models and effort levels Claude Code offers on this folder's machine (read once per run). */
  modelCatalog(workspaceId: string, retry?: boolean, file?: string | null): Promise<import('./model-catalog').ModelCatalogState>;
  renameSession(workspaceId: string, sessionId: string, title: string): Promise<SessionInfo>;
  setTerminalVisible(workspaceId: string, sessionId: string, visible: boolean, view?: ChatView): Promise<void>;
  closeSession(workspaceId: string, sessionId: string, paneId: string, panePid: number): Promise<SessionInfo | null>;
  getConversationSettings(workspaceId: string, sessionId: string): Promise<import('./conversation-settings').ConversationSettingsRecord | undefined>;
  inspectConversationSettings(workspaceId: string, file: string | null, options?: import('./conversation-settings').SettingsInspection): Promise<import('./conversation-settings').SettingsFileValidation>;
  validateConversationSettings(workspaceId: string, file: string | null): Promise<import('./conversation-settings').SettingsFileValidation>;
  saveConversationSettings(workspaceId: string, sessionId: string, file: string | null): Promise<void>;
  /** The settings files applied before on the folder's machine for its CLI, newest first (paths only). */
  recentSettingsFiles(workspaceId: string): Promise<string[]>;
  /** `file` applied from the settings dialog: first in that list (at most 12); `remove`: taken off it. The list after it. */
  rememberSettingsFile(workspaceId: string, file: string, remove?: boolean): Promise<string[]>;
  /** Default settings files for new chats, per machine and CLI (Settings → Session). */
  defaultSettingsFiles(): Promise<import('./launch-defaults').DefaultSettingsFilesEntry[]>;
  /** Replaces `target` machine's default settings files for new chats (empty values clear them). */
  setDefaultSettingsFiles(target: WorkspaceEndpoint, files: import('./launch-defaults').DefaultSettingsFiles): Promise<import('./launch-defaults').DefaultSettingsFiles>;
  /** Recent settings files on `target` machine, grouped by CLI (Settings → Session). */
  recentSettingsFilesForMachine(target: WorkspaceEndpoint): Promise<Partial<Record<import('./cli-kinds').CliKind, string[]>>>;
  /** `bypass`: start Claude Code with --dangerously-skip-permissions ("full access"). */
  resumeSession(workspaceId: string, sessionId: string, nonce?: string, options?: ResumeOptions): Promise<ResumedSession>;
  forkSession(workspaceId: string, sessionId: string, paneId: string, panePid: number): Promise<{ original: SessionInfo; fork: SessionInfo }>;
  bindSession(workspaceId: string, sessionId: string, paneId: string): Promise<void>;
  /** Subscribed views can request 'events' to omit a duplicate IPC reply.
   * Use readWatchedSnapshot if no snapshot was delivered to that view. */
  watchSession(workspaceId: string, sessionId: string, view?: ChatView): Promise<SessionSnapshot>;
  watchSession(workspaceId: string, sessionId: string, view: ChatView, delivery: 'events'): Promise<SessionSnapshot | undefined>;
  /** Show the conversation in `view` read afresh: what Lectern read of it is dropped (its pane and session stay). */
  reloadSession(workspaceId: string, sessionId: string, view?: ChatView): Promise<SessionSnapshot>;
  reloadSession(workspaceId: string, sessionId: string, view: ChatView, delivery: 'events'): Promise<SessionSnapshot | undefined>;
  readWatchedSnapshot(workspaceId: string, sessionId: string, view: ChatView): Promise<SessionSnapshot>;
  /** Read a conversation's first page in the background before it is opened (e.g. on hover). */
  prefetchSession(workspaceId: string, sessionId: string): Promise<void>;
  /** Keep background readers for open tabs and release them after the last window lets go. */
  setOpenChats(chats: { workspaceId: string; sessionId: string }[]): Promise<void>;
  loadEarlierMessages(workspaceId: string, sessionId: string, cursor: string, sizeMiB?: number): Promise<SessionSnapshot>;
  loadEarlierMessages(workspaceId: string, sessionId: string, cursor: string, sizeMiB: number, delivery: 'events'): Promise<SessionSnapshot | undefined>;
  /** The turns of the selected branch older than the loaded messages, oldest first (backend/turn-index.ts). */
  turnIndex(workspaceId: string, sessionId: string): Promise<TurnScan>;
  /** Read older pages until the turn whose prompt record is `uuid` is loaded. */
  loadThroughTurn(workspaceId: string, sessionId: string, uuid: string, sizeMiB?: number): Promise<SessionSnapshot>;
  loadThroughTurn(workspaceId: string, sessionId: string, uuid: string, sizeMiB: number, delivery: 'events'): Promise<SessionSnapshot | undefined>;
  readHandoffHistory(workspaceId: string, tipId: string, sourceId: string, cursor?: string, sizeMiB?: number, view?: ChatView): Promise<HandoffHistorySnapshot>;
  releaseHandoffHistory(workspaceId: string, tipId: string, view?: ChatView): Promise<void>;
  /** The subagent transcripts Claude Code wrote for this conversation. */
  listSubagents(workspaceId: string, sessionId: string): Promise<SubagentFile[]>;
  /** A subagent's conversation: new records since the last read, or an older page with `older`. */
  readSubagent(workspaceId: string, sessionId: string, agentId: string, request?: { revision?: number; older?: string; sizeMiB?: number; toolUseId?: string }, view?: ChatView): Promise<SubagentTranscript>;
  releaseSubagents(workspaceId: string, sessionId: string, view?: ChatView): Promise<void>;
  /** A background shell's or monitor's output, named by its tool call (the main process finds its command and task). */
  readTaskOutput(workspaceId: string, sessionId: string, toolId: string, request?: TaskOutputRequest, view?: ChatView): Promise<TaskOutput>;
  releaseTaskOutputs(workspaceId: string, sessionId: string, view?: ChatView): Promise<void>;
  unwatchSession(view?: ChatView): Promise<void>;
  answerQuestion(workspaceId: string, sessionId: string, paneId: string, panePid: number, token: string, action: import('./question-action').QuestionAction): Promise<void>;
  /** Codex CLI: answer (or skip) one of its non-blocking questions (shared/codex-async.ts); what became of it. */
  answerAsyncQuestion(workspaceId: string, sessionId: string, paneId: string, panePid: number, target: import('./codex-async').AsyncQuestionTarget,
    action: import('./codex-async').AsyncQuestionAction): Promise<import('./codex-async').AsyncSettled>;
  answerPermission(workspaceId: string, sessionId: string, paneId: string, panePid: number, token: string, action: import('./native-permission').PermissionAction): Promise<void>;
  turnAction(workspaceId: string, sessionId: string, paneId: string, panePid: number, action: import('./turn-controls').TurnAction): Promise<import('./turn-controls').TurnActionResult | void>;
  sendMessage(workspaceId: string, sessionId: string, text: string): Promise<void>;
  sendKey(workspaceId: string, sessionId: string, key: TerminalKey): Promise<void>;
  setTerminalControl(workspaceId: string, sessionId: string, enabled: boolean, token?: string): Promise<TerminalControl | undefined>;
  sendTerminalInput(workspaceId: string, sessionId: string, token: string, input: TerminalInput): Promise<void>;
  getDirectoryTrust(workspaceId: string, sessionId: string): Promise<DirectoryTrustSnapshot | undefined>;
  respondDirectoryTrust(workspaceId: string, sessionId: string, token: string, decision: DirectoryTrustDecision): Promise<DirectoryTrustResult>;
  getSessionSetting(workspaceId: string, sessionId: string, kind: SessionSettingKind): Promise<SessionSettingSnapshot>;
  /** 'inline' types `/model <alias>` or `/effort <level>` (saved as the default for new
   * sessions); 'menu' picks in the native menu for this session only. */
  setSessionSetting(workspaceId: string, sessionId: string, token: string, optionId: string, mode?: SettingSwitchMode): Promise<SessionSettingSnapshot>;
  onSnapshot(callback: (snapshot: SessionSnapshot) => void): () => void;
  /** Compact snapshot stream omitting unchanged `messages` across IPC and contextBridge (snapshot-wire.ts). */
  onSnapshotWire?(callback: (packet: import('./snapshot-wire').SnapshotWireEvent) => void): () => void;
  onSidebarStatus(callback: (update: SidebarStatusUpdate) => void): () => void;
  /** Update check (src/main/updates.ts): state, actions and pushed changes. */
  updateState(): Promise<UpdateState>;
  checkForUpdates(): Promise<UpdateState>;
  downloadUpdate(): Promise<UpdateState>;
  cancelUpdateDownload(): Promise<UpdateState>;
  dismissUpdate(mode: 'later' | 'skip'): Promise<UpdateState>;
  setUpdatePreferences(preferences: { autoCheck: boolean }): Promise<UpdateState>;
  openDownloadedUpdate(): Promise<void>;
  revealDownloadedUpdate(): Promise<void>;
  openUpdatePage(): Promise<void>;
  onUpdateState(callback: (state: UpdateState) => void): () => void;
  /** The quit dialog while one is up (src/shared/quit.ts), else null. */
  quitPrompt(): Promise<import('./quit').QuitPrompt | null>;
  onQuitPrompt(callback: (prompt: import('./quit').QuitPrompt | null) => void): () => void;
  /** The dialog is on screen; otherwise the main process falls back to a native one. */
  quitPromptShown(id: number): Promise<void>;
  /** `remember` applies to "leave" only. */
  answerQuit(id: number, answer: import('./quit').QuitAnswer, remember?: boolean): Promise<void>;
  quitPreferences(): Promise<import('./quit').QuitPreferences>;
  setQuitPreferences(preferences: import('./quit').QuitPreferences): Promise<import('./quit').QuitPreferences>;
  sshConnectionPreferences(): Promise<import('./ssh-connections').SshConnectionPreferences>;
  /** Saved, then applied to SSH connections made from now on. */
  setSshConnectionPreferences(preferences: import('./ssh-connections').SshConnectionPreferences): Promise<import('./ssh-connections').SshConnectionPreferences>;
  /** Multi-window lifecycle and cross-window tab transfer. */
  windowBootstrap(): Promise<WindowBootstrap>;
  reportWindowTabs(tabs: WindowTabSummary[]): Promise<void>;
  listWindows(): Promise<WindowRosterEntry[]>;
  onWindowsChanged(callback: (roster: WindowRosterEntry[]) => void): () => void;
  detachTabToWindow(payload: DetachedTabPayload): Promise<DetachTabResult>;
  tabDragStart(payload: TabDragStartPayload): Promise<{ windowId: string } | null>;
  tabDragMove(payload?: TabDragMovePayload): Promise<void>;
  tabDragEnd(payload?: { cancel?: boolean; screenX?: number; screenY?: number }): Promise<TabDragEndResult>;
  onTabDragHover(callback: (event: TabDragHoverEvent) => void): () => void;
  holdTabTransfer(workspaceId: string, sessionId: string): Promise<void>;
  openNewWindow(options?: { sidebarOpen?: boolean }): Promise<{ windowId: string }>;
  focusWindowTab(windowId: string, workspaceId: string, sessionId: string): Promise<boolean>;
  moveTabToWindow(targetWindowId: string, payload: { tab: WindowTabSummary; sidePanel?: unknown; readingPosition?: SavedReadingPosition; insertIndex?: number; clientX?: number }): Promise<boolean>;
  removeTabFromWindow(sourceWindowId: string, target: { workspaceId: string; sessionId: string; special?: 'settings' | 'usage' }): Promise<boolean>;
  closeCurrentWindow(): Promise<void>;
  onActivateTab(callback: (target: { workspaceId: string; sessionId: string }) => void): () => void;
  onReceiveTab(callback: (payload: { tab: WindowTabSummary; sidePanel?: unknown; readingPosition?: SavedReadingPosition; insertIndex?: number; clientX?: number }) => void): () => void;
  onRemoveTab(callback: (target: { workspaceId: string; sessionId: string; special?: 'settings' | 'usage' }) => void): () => void;
  onWorkspacesChanged(callback: () => void): () => void;
}
