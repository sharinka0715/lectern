import type { NewConversationOptions, SettingsInspection } from '../shared/conversation-settings';
import { normalizeSettingsPath } from '../backend/conversation-settings';
import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import type { TurnAction } from '../shared/turn-controls';
import { checkpointPosition, RewindRecordChanged, type NativeTurnAction, type RewindTarget } from '../backend/native-turn-controls';
import { boxHolds, canInterruptTurn, readRewind, turnComposer } from '../core/turn-controls';
import { Backend, validateWorkspace, type HistoryCursor, type HistoryPage } from '../backend';
import { parseGoalIndicator, runningStopHook } from '../core/goal-screen';
import { observeGoal, type GoalInputs } from './goal-observation';
import { repairSlices } from '../backend/transcript-pages';
import { observedSessionStatus } from '../core/observed-status';
import { backgroundCounts, backgroundNotice, countsSummary, endedWithEarlierProcess } from '../core/background-work';
import { runStart, type BackgroundCounts } from '../shared/activity';
import { MessageDisplay, reuseProjected, type StoppedPrompt } from '../core/message-display';
import { HandoffReader } from './handoff-reader';
import { SubagentReader, type SubagentRequest } from './subagent-reader';
import { TaskOutputReader } from './task-output-reader';
import type { ResumeOptions, TaskOutputRequest, TurnScan, WorkspaceEndpoint } from '../shared/types';
import { historyPageSizeMiB, MAX_HISTORY_PAGE_MIB } from '../shared/history-paging';
import { activityTaskId } from '../core/session-activity';
import { awaitingOwnWork, listsSubagents, mergeSubagents, metaTracked, runningSubagents, versionAtLeast, type SessionLiveness } from '../core/subagent-status';
import { mergeSubagentShells, SubagentShellSamples } from '../core/subagent-shells';
import { isValidViewSlot, type ChatMessage, type SessionStatus, type ViewSlot } from '../shared/types';
import { classifySessionScreen } from '../core/screen';
import { cliScreen } from '../backend/cli-screen';
import { agentField, cliOf, type CliKind } from '../shared/cli-kinds';
import { CLI_COMMANDS, sendableCommand } from '../shared/cli-commands';
import { agyGatewayLaunch, agyLaunchChoices } from '../agy/models';
import type { AgyLaunch } from '../agy/discovery';
import { btwMainWorking, readBtw, type BtwPanel } from '../core/btw-screen';
import { addBtw, btwFor, btwPending, btwState, observeBtw, type BtwMemory } from './btw-memory';
import type { BtwExchange } from '../shared/btw';
import { focusedSettingCommandHistory, isIdleEmptyComposer, observeUltracode } from '../core/settings-screen';
import { parseExecutionMode } from '../core/session-telemetry';
import { agentTaskRows, observeProgressLabels, withProgressLabels, type ProgressLabels } from '../core/agent-progress';
import { CompactSamples, parseTurnProgress, showsCompactCompletion } from '../core/turn-progress';
import { parseQuestionScreen } from '../core/question-screen';
import { readHookQuestion } from '../core/question-hook';
import { readHookPermission } from '../core/permission-hook';
import { dialogHookStatus, hookPermissionCall, hookQuestionCall } from './session-hooks';
import { permissionLayout } from '../core/permission-screen';
import { earlyPermission, observePermission, pendingToolId, permissionDialog, type WatchedPermission } from './session-permission';
import { PermissionInputUnconfirmed } from '../backend/native-permission-actions';
import type { PermissionAction } from '../shared/native-permission';
import type { QuestionAction } from '../shared/question-action';
import { asyncQuestionKey, canAnswerAsync, type AsyncQuestionAction, type AsyncQuestionTarget } from '../shared/codex-async';
import { QuestionFocusTranscriptChanged, QuestionInputUnconfirmed } from '../backend/native-question-actions';
import { TranscriptChangedNoKeys } from '../backend/native-settings';
import { answeredQuestionId, earlyQuestion, observeQuestion, ownQuestion, pendingQuestionId, type OwnedQuestion, type WatchedQuestion } from './session-question';
import { SessionSettingsCache, currentModelIndex, type SessionSettingsHandle } from './session-settings-cache';
import { ModelCatalogs } from './model-catalogs';
import { sightQuota, type QuotaSighting } from './quota-as-of';
import { effortsFor, isEffortLevel, isModelValue, type LaunchChoices, type ModelCatalogState } from '../shared/model-catalog';
import { sessionSettingsTarget } from '../shared/session-setting-ticket';
import type { SubagentFile, DirectoryTrustDecision, GoalObservation, ReplyBaselines, SessionSettingKind, SessionSettingSnapshot, SettingSwitchMode, SessionSnapshot, SubagentListing, SubagentShellListing, TerminalControl, TerminalInput, TerminalKey, Workspace } from '../shared/types';
import { WorkspaceStore } from './store';
import { samePrompt } from '../shared/native-prompt';
import type { TerminalLink } from '../backend/terminal-link';
import { diagnostic, errorDetails, getDiagnosticsInfo, summarize } from '../diagnostics';
import { JsonArrayDigest } from '../diagnostics/json-array-digest';
import { quietPolls, sessionPollMs } from './session-poll';
import { agentWords, t, type MessageKey } from '../shared/i18n';

type Watch = { id: string; polls: number; quiet?: number; workspace: Workspace; sessionId: string; display: MessageDisplay; snapshot: SessionSnapshot; failures: number;
  /** A read of this watch is in flight (poll()). */
  reading?: boolean;
  settingsHandle?: SessionSettingsHandle;
  catalogSubscription?: { file: string | null; stop(): void };
  compactSamples: CompactSamples;
  question?: WatchedQuestion;
  /** The question dialog last seen with its pending call or answered from a card, while it stays up (ownQuestion). */
  questionOwned?: OwnedQuestion;
  /** The current turn's newest answered AskUserQuestion as last read (answeredQuestionId). */
  questionAnswered?: string;
  permission?: WatchedPermission;
  /** The permission dialog last seen with its pending call (permissionLayout), while it stays up. */
  permissionOwned?: string;
  terminalVisible?: boolean;
  nativeTasks?: SessionSnapshot['tasks'];
  terminalEpoch?: number;
  sshPaused?: boolean;
  manualRecovery?: boolean;
  inactiveHistory?: boolean;
  /** The fast path while the user controls the terminal; absent or closed means per-command input. */
  terminalLink?: TerminalLink;
  older?: { cursor: HistoryCursor; ticket: string; extending?: boolean; reading?: Promise<SessionSnapshot> };
  /** The turns before `before` (turn-index.ts): still valid while the history cursor stays at or after it in the
   * same file and layout (pages read since only load some of them). `reading` is the scan in flight. */
  turnIndex?: { layout?: string; inode: string; before: number; tip: string } & TurnScan;
  turnIndexReading?: Promise<TurnScan>;
  /** The session's subagent folder as the poll last listed it, and when (core/subagent-status.ts). */
  subagents?: SubagentListing; subagentsAt?: number;
  /** The background shells the session's subagents started, as the poll last read them, and when (core/subagent-shells.ts). */
  subagentShells?: SubagentShellListing; shellsAt?: number; shellSamples?: SubagentShellSamples;
  /** Claude Code's own state of the process at the last read of a live pane ("idle": no background shells). */
  nativeStatus?: string;
  /** The rewind panel's stage as last read (diagnostics: controller.rewind.view). */
  rewindView?: string;
  /** Whether the latest read found the process that runs the session, and when that process started:
   * from a Lectern pane (`paneLive`), else from the native record of a process elsewhere. */
  live?: SessionLiveness; nativeStartedAt?: number; paneLive?: boolean;
  /** How Lectern started the running Antigravity CLI, as the latest read found (agy/discovery.ts AgyLaunch). */
  agyLaunch?: AgyLaunch;
  /** Running subagents' progress labels as the task rows below the input box last showed them (core/agent-progress.ts). */
  progressLabels?: ProgressLabels;
  /** The background work the latest read counted while the reply was over (core/background-work.ts): the banner's. */
  afterTurn?: BackgroundCounts;
  rewindInstance?: string;
  /** A previous sighting while the prefix is unknown, or a result waiting to be published. */
  goalProbe?: { previous?: GoalObservation; settled?: boolean };
  /** Reads in a row with the goal indicator above the input box, and with the input box but no indicator. */
  goalPresent?: number; goalAbsent?: number;
  /** The recording hooks' state as last logged (controller.hooks.status). */
  hookState?: string;
  screenHash?: string; screenCaptureId?: string; viewportHash?: string; viewportCaptureId?: string;
  checkpoint?: { runId: string; messages: JsonArrayDigest; state: JsonArrayDigest; sha256?: string; captureId?: string } };

interface TurnMemory {
  pane: string; pid: number;
  pickerOpen?: boolean; checkpointUuid?: string;
  restoredDraft?: string; restoredUuid?: string;
  /** The prompt Lectern's stop was about, and when: Claude Code may put it back into its box. */
  stopped?: StoppedPrompt & { at: number };
  /** A rewind's "Summarize from here": the prompt Claude Code puts back once the summary is written. */
  awaitDraft?: { text: string; at: number };
}
/** How long a summary may take before its prompt coming back no longer counts as the summary's. */
const SUMMARY_TAKE_BACK_MS = 10 * 60_000;
/** How long after a stop a prompt showing up in Claude Code's box counts as put back by it. */
const STOP_TAKE_BACK_MS = 15_000;
/** A status line showing a new model or effort reads the machine's lists again, unless a switch
 * from Lectern asked for that this recently (the same switch, seen on the status line). */
const SWITCH_REFRESH_QUIET_MS = 5_000;

/** Where Claude Code works now, when that is not where the conversation started (the folder). */
export function workingDirectory(current: string | undefined, folder: readonly string[] | undefined): SessionSnapshot['workingDirectory'] {
  const launch = folder?.[0];
  return current && launch && !folder.some(path => path.replace(/\/+$/, '') === current.replace(/\/+$/, '')) ? { current, launch } : undefined;
}

/** What the controller does differently per CLI, beyond reading its screen (backend/cli-screen.ts). */
interface CliTraits {
  /** Its background commands end when it exits, which writes no end for them (agy kills them). */
  shellsEndWithProcess: boolean;
  /** Every subagent of the session is listed with its state: its own index (agy/backend.ts subagentFile), or
   * Claude Code 2.1.310+'s meta files. */
  listsSubagents(cliVersion: string | undefined, files: readonly SubagentFile[]): boolean;
  /** The poll lists the session's subagents: always, or unless Claude Code's version predates meta states. */
  pollsSubagents(cliVersion: string | undefined): boolean;
}
/** A slash command that must be one of the machine's skills or commands: when that cannot be checked, or it is not. */
const SKILL_REFUSALS: Record<CliKind, { unverified: MessageKey; missing: MessageKey }> = {
  claude: { unverified: 'controller.skillUnverified', missing: 'controller.skillMissing' },
  agy: { unverified: 'agy.skillsUnverified', missing: 'agy.commandUnknown' },
  // Codex CLI's commands are never `installed` (shared/codex-commands.ts refuses those Lectern does not send).
  codex: { unverified: 'controller.skillUnverified', missing: 'controller.skillMissing' },
};
const CLI_TRAITS: Record<CliKind, CliTraits> = {
  claude: { shellsEndWithProcess: false, listsSubagents, pollsSubagents: version => versionAtLeast(version, [2, 1, 310]) !== false },
  agy: { shellsEndWithProcess: true, listsSubagents: () => true, pollsSubagents: () => true },
  // Lectern runs it with --no-daemon: quitting ends its background terminals and its subagents' turns; every subagent
  // of the session is listed with its state (codex/subagents.ts).
  codex: { shellsEndWithProcess: true, listsSubagents: () => true, pollsSubagents: () => true },
};

/** The conversation's activity for its snapshot. Claude Code 2.1.310+ (`listed`): every
 * subagent of the session's folder, each with the state its meta file and the process give
 * (core/subagent-status.ts); otherwise what the loaded transcript says. */
function activityOf(watch: Watch, cliVersion: string | undefined, viewport?: string) {
  const live = watch.live ?? 'unknown', snapshot = watch.display.activity.snapshot(live === 'alive'), traits = CLI_TRAITS[cliOf(watch.workspace)];
  const base = traits.shellsEndWithProcess ? endedWithEarlierProcess(snapshot, watch.nativeStartedAt) : snapshot;
  const files = watch.subagents?.files ?? [];
  const listed = traits.listsSubagents(cliVersion, files);
  const merged = listed ? mergeSubagents(base, files, { live, since: watch.nativeStartedAt }) : base;
  // A subagent whose own background shell or subagent still runs is not done (it resumes when that reports).
  const activity = awaitingOwnWork(mergeSubagentShells(merged, watch.subagentShells?.shells ?? [], { live, since: watch.nativeStartedAt, native: watch.nativeStatus,
    notice: taskId => watch.display.activity.unclaimedNotice(taskId), output: taskId => watch.shellSamples?.output(taskId), files }), files);
  // A fresh viewport of the live process: the task rows' labels; otherwise the last ones.
  if (viewport !== undefined) watch.progressLabels = observeProgressLabels(watch.progressLabels ?? new Map(), activity, agentTaskRows(viewport), Date.now());
  return { activity: withProgressLabels(activity, watch.progressLabels), listed };
}
/** The poll lists the subagent folder (at most once a second) unless the session's version predates meta states. */
const listsFolder = (watch: Watch, now: number) =>
  CLI_TRAITS[cliOf(watch.workspace)].pollsSubagents(watch.snapshot.cliVersion) && (watch.subagentsAt === undefined || now - watch.subagentsAt >= 900);
/** The poll follows the background shells of the session's subagents (at most once a second), every version. */
const scansShells = (watch: Watch, now: number) => watch.shellsAt === undefined || now - watch.shellsAt >= 900;
/** The subagents' shells as the last snapshot shows them (their output is sampled with the session's own). */
/** The question card that holds input back: not one answered and seen closed, kept only until a poll reads the screen
 * afresh (no snapshot shows it; refusing a send for it left "answer the card first" with no card, question-early-e2e). */
const pendingQuestion = (watch: Watch | undefined) => watch?.question?.closed ? undefined : watch?.question;
const shownSubagentShells = (watch: Watch) => (watch.snapshot.activity ?? []).filter(item => item.kind === 'shell' && item.subagent);
/** With the listing, look for a process of the session outside Lectern's panes (a terminal of its own) when
 * no pane ran it at the last read and a subagent's state depends on it (one not finished, or none listed yet). */
const looksElsewhere = (watch: Watch, listing: boolean) =>
  listing && watch.paneLive !== true && (!watch.subagents || watch.subagents.files.some(file => metaTracked(file) && !file.finished));

/** The notice above the conversation: the display's (skipped records, an incomplete history, an
 * interrupted preview), then the background agents and workflows still running after the reply. */
const noticeOf = (watch: Watch) => [watch.display.notice, backgroundNotice(watch.afterTurn)].filter(Boolean).join(' ') || undefined;
/** How often saved history with a tab is read while no pane shows it. */
const KEPT_HISTORY_POLL_MS = 30_000;

function historyPage(watch: Watch) {
  return { hasOlder: !!watch.older, cursor: watch.older?.ticket ?? '' };
}

function goalRecords(watch: Watch): Pick<GoalInputs, 'records' | 'source' | 'previous'> {
  const goal = watch.display.goal;
  return { records: goal?.current, source: goal?.source,
    previous: !goal && watch.older && !watch.goalProbe?.settled ? watch.goalProbe?.previous : undefined };
}

const statePrefix = '{"messages":';
function stateSuffix(state: Pick<SessionSnapshot, 'status' | 'paneId' | 'notice' | 'error'>): string {
  const rest = JSON.stringify({ status: state.status, paneId: state.paneId, notice: state.notice, error: state.error });
  return rest === '{}' ? '}' : ',' + rest.slice(1);
}
// Replay reads the original records and screens. A second copy of a large
// tool result can crowd those out of the write queue, even in a short chat.
const messageCopyLimit = 128 * 1024;
const oversized = new WeakSet<ChatMessage>();
function messageCopy(messages: ChatMessage[], bytes: number) {
  if (bytes <= messageCopyLimit) return { offset: 0, text: JSON.stringify(messages) };
  const items: string[] = [];
  let remaining = messageCopyLimit - 2;
  for (let i = messages.length - 1; i >= 0 && items.length < 8; i--) {
    const row = messages[i];
    if (oversized.has(row) || row.text.length > remaining) break;
    const text = JSON.stringify(row);
    const size = Buffer.byteLength(text);
    if (size > messageCopyLimit - 2) oversized.add(row);
    if (size > remaining) break;
    items.push(text);
    remaining -= size + 1;
  }
  if (items.length) return { offset: messages.length - items.length, text: '[' + items.reverse().join(',') + ']' };
}

function presentedMessages(watch: Watch) {
  const raw = watch.display.getMessages();
  // An archived unanswered turn has no live generation.
  if (!watch.inactiveHistory) return raw;
  const next = raw.filter(message => message.role !== 'assistant' || message.text || message.tools.length || message.peerMessages?.length || message.taskNotifications?.length || message.attachments?.length)
    .map(message => message.status === 'streaming' ? { ...message, status: 'complete' as const } : message);
  return reuseProjected(watch.snapshot?.messages, next);
}

export class Controller extends EventEmitter {
  private watch?: Watch;
  private readonly handoffs = new Map<ViewSlot, HandoffReader>();
  private readonly subagents = new Map<ViewSlot, Map<string, SubagentReader>>();
  private readonly taskOutputs = new Map<ViewSlot, Map<string, TaskOutputReader>>();
  private subagentClock = 0;
  private timer?: ReturnType<typeof setTimeout>;
  // A cached conversation outside both panes. It keeps its parsed history and
  // read cursor; a running pane keeps being read so reopening is immediate.
  private background = false;
  private windowsHidden = false;
  /** The conversation has a tab (SessionViews.setOpenChats): off screen its saved history is still read now and then. */
  private kept = false;
  private polling = false;
  private inFlight?: Promise<void>;
  private pollSoon = false;
  // A read asked for during another one wants a fresh viewport too (see poll()).
  private pollSoonFresh = false;
  private sending = false;
  private turnBusy = false;
  private settingOperation?: { workspaceId: string; sessionId: string; finished: Promise<void> };
  private trustOperation?: { workspaceId: string; sessionId: string };
  private settingRevision = 0;
  private readonly manualRecoveries = new Set<string>();
  private executionModes = new WeakMap<SessionSettingsHandle, SessionSnapshot['executionMode']>();
  private readonly statusLines = new WeakMap<SessionSettingsHandle, NonNullable<SessionSnapshot['statusLine']>>();
  private readonly statusLineManaged = new WeakSet<SessionSettingsHandle>();
  constructor(readonly store: WorkspaceStore, readonly backend: Backend, private readonly settingsCache = new SessionSettingsCache(),
    private readonly turnMemory = new Map<string,TurnMemory>(), private readonly catalogs = new ModelCatalogs(backend),
    // What was seen of each Claude Code process's 5h/7d figures (quota-as-of.ts), shared with
    // siblings so that a conversation reopened in another reader keeps it.
    private readonly quotaSightings = new WeakMap<SessionSettingsHandle, QuotaSighting>(),
    // Side questions (/btw) by conversation, shared with siblings like the turn memory.
    private readonly btwMemory = new Map<string, BtwMemory>()) {
    super();
  }
  private followCatalog(watch: Watch) {
    const file = this.settingsFile(watch);
    if (this.watch === watch && (!watch.settingsHandle || watch.catalogSubscription?.file !== file)) {
      watch.catalogSubscription?.stop();
      watch.catalogSubscription = watch.settingsHandle
        ? { file, stop: this.catalogs.subscribe(watch.workspace, file, () => this.hydrateSettings(watch)) }
        : undefined;
    }
    return file;
  }
  /** Local folders need no connection: read their model lists at startup.
   * An SSH machine's list is read after its first successful discovery. */
  warmModelCatalogs() { for (const workspace of this.store.list()) if (workspace.kind !== 'ssh') this.catalogs.warm(workspace); }
  /** The model and effort lists for a folder's machine, for a new chat's pickers. */
  async modelCatalog(workspaceId: string, retry = false, file: string | null = null): Promise<ModelCatalogState> {
    const workspace = this.store.get(workspaceId);
    const entry = this.catalogs.get(workspace, file);
    // Wait for a read in flight too (a retry started elsewhere), so the picker
    // always gets a settled list or error.
    if (retry || !entry?.error || entry.loading) await this.catalogs.read(workspace, file).catch(() => {});
    return this.catalogs.state(workspace, file);
  }
  private settingsFile({ workspace, sessionId }: Pick<Watch, 'workspace' | 'sessionId'>) {
    return this.backend.conversationSettings?.(workspace, sessionId)?.settingsFile ?? null;
  }
  getConversationSettings(workspaceId: string, sessionId: string) {
    return this.backend.conversationSettings(this.store.get(workspaceId), sessionId);
  }
  inspectConversationSettings(workspaceId: string, file: string | null, options?: SettingsInspection) {
    return this.backend.inspectConversationSettings(this.store.get(workspaceId), file, options);
  }
  async validateConversationSettings(workspaceId: string, file: string | null) {
    const workspace = this.store.get(workspaceId);
    const { validation, catalog } = await this.backend.validateConversationSettings(workspace, file);
    if (catalog) this.catalogs.remember(workspace, validation.settingsFile, catalog);
    return { ...validation, catalog };
  }
  recentSettingsFiles(workspaceId: string) {
    return this.backend.recentSettingsFiles(this.store.get(workspaceId));
  }
  rememberSettingsFile(workspaceId: string, file: string, remove = false) {
    return this.backend.rememberSettingsFile(this.store.get(workspaceId), file, remove);
  }
  defaultSettingsFiles() {
    return this.backend.defaultSettingsFiles();
  }
  setDefaultSettingsFiles(target: WorkspaceEndpoint, files: unknown) {
    return this.backend.setDefaultSettingsFiles(target, files);
  }
  recentSettingsFilesForMachine(target: WorkspaceEndpoint) {
    return this.backend.recentSettingsFilesForMachine(target);
  }
  async saveConversationSettings(workspaceId: string, sessionId: string, file: string | null) {
    await this.backend.saveConversationSettings(this.store.get(workspaceId), sessionId, file);
    if (this.watch?.workspace.id === workspaceId && this.watch.sessionId === sessionId) this.hydrateSettings(this.watch);
  }
  /** Dynamic workflows decide Ultracode's availability: read the lists again. */
  refreshModelCatalogs() { this.catalogs.refreshAll(); }
  /** Calls `listener` whenever a machine's model list is read (again): a new chat's pickers ask anew. */
  onModelCatalogUpdated(listener: () => void): () => void {
    const updated = () => listener();
    this.catalogs.on('updated', updated);
    return () => { this.catalogs.off('updated', updated); };
  }
  get currentSnapshot() { return this.watch?.snapshot; }
  setSshDisconnected(disconnected: boolean) {
    const watch = this.watch;
    if (!watch || !!watch.sshPaused === disconnected) return;
    if (!disconnected) {
      // The last read may still be unwinding from cancellation. Let it finish before resuming.
      void (async () => {
        if (watch.reading) await this.inFlight?.catch(() => {});
        if (this.watch !== watch || this.backend.isSshDisconnected(watch.workspace)) return;
        watch.sshPaused = false;
        this.schedulePoll(watch, 0, true);
      })();
      return;
    }
    watch.sshPaused = true;
    clearTimeout(this.timer);
    this.timer = undefined;
    watch.terminalEpoch = (watch.terminalEpoch ?? 0) + 1;
    this.revokeTerminalControl(watch, 'ssh-disconnected');
    watch.question = watch.permission = undefined;
    watch.snapshot = { ...watch.snapshot, status: 'offline', nativeInputReady: false, settingsInputReady: false, error: undefined,
      question: undefined, questionBusy: undefined, permission: undefined, permissionBusy: undefined, directoryTrust: undefined,
      turnControls: undefined, turnProgress: undefined, statusLine: undefined, endpointBilling: undefined };
    this.publish(watch, 'ssh-disconnected');
  }
  // Hiding a window is independent of switching away from a tab. Keep publishing
  // to the tray and notification listeners, and leave any terminal lease intact.
  setWindowsHidden(hidden: boolean) {
    if (hidden === this.windowsHidden) return;
    this.windowsHidden = hidden;
    const watch = this.watch;
    if (hidden || this.background || !watch || watch.sshPaused) return;
    if (watch.reading) this.pollSoon = this.pollSoonFresh = true;
    else if (this.timer) this.schedulePoll(watch, 0, true);
  }
  get isBackground() { return this.background; }
  /** Background reads never publish. Foreground publishes the cached state at
   * once and reads again immediately, without discarding loaded history. */
  setBackground(value: boolean) {
    if (this.background === value) return;
    this.background = value;
    const watch = this.watch;
    if (!watch) return;
    if (value) {
      watch.terminalVisible = false;
      if (watch.snapshot.terminalControl) this.revokeTerminalControl(watch, 'background');
      if (!this.readsInBackground(watch)) {
        clearTimeout(this.timer); this.timer = undefined;
        if (this.keptReading(watch) && !this.polling) this.schedulePoll(watch, KEPT_HISTORY_POLL_MS);
      }
      return;
    }
    watch.quiet = 0;
    this.publish(watch, 'foreground', watch.inactiveHistory);
    if (this.polling) this.pollSoon = true;
    else this.schedulePoll(watch, 0);
  }
  /** After a language switch: show the texts this reader composed in the new
   * language now; the next read rebuilds the rest. */
  relocalize() {
    const watch = this.watch;
    if (!watch || this.background) return;
    watch.snapshot = { ...watch.snapshot, notice: noticeOf(watch) };
    this.publish(watch, 'locale');
    if (this.polling) this.pollSoon = true;
    else this.schedulePoll(watch, 0);
  }
  private readsInBackground(watch: Watch) { return !!watch.snapshot.paneId && !watch.failures; }
  /** Off screen, saved history of a conversation with a tab: read now and then (it may be resumed elsewhere). */
  private keptReading(watch: Watch) { return this.kept && !watch.failures; }
  /** Whether the conversation has a tab (shown or not): see `kept`. */
  setKept(value: boolean) {
    if (this.kept === value) return;
    this.kept = value;
    const watch = this.watch;
    if (!watch || !this.background || this.polling || this.readsInBackground(watch)) return;
    if (value) this.schedulePoll(watch, KEPT_HISTORY_POLL_MS);
    else { clearTimeout(this.timer); this.timer = undefined; }
  }
  /** Its machine answers again (a folder there was just read): a read that failed (the network
   * dropped) is tried now. Off screen a failed reader otherwise stops until it is shown, and on
   * screen it waits out its back-off (up to 15 s); either way its chat kept the stale
   * "offline" state after the connection was back. */
  revive(): void {
    const watch = this.watch;
    if (!watch || !watch.failures || watch.sshPaused || watch.snapshot.status !== 'offline' || watch.reading) return;
    diagnostic.event('controller.poll.revived', { watchId: watch.id, failures: watch.failures, background: this.background });
    this.schedulePoll(watch, 0);
  }
  sibling() { return new Controller(this.store, this.backend, this.settingsCache, this.turnMemory, this.catalogs, this.quotaSightings, this.btwMemory); }
  async saveWorkspace(workspace: Workspace) {
    validateWorkspace(workspace);
    const previous = this.store.find(workspace.id);
    if (previous && sessionSettingsTarget(previous) !== sessionSettingsTarget(workspace)) this.settingsCache.invalidateTarget(sessionSettingsTarget(previous));
    if (this.watch?.workspace.id === workspace.id) this.unwatchSession();
    this.folderReads.delete(workspace.id);
    this.backend.invalidateWorkspace(workspace.id);
    // Whitelist persisted fields; do not retain caller supplied extra properties.
    const { id, name, kind, cwd, host, port, historyScan, agent } = workspace;
    return this.store.save({ id, name, kind, cwd, host, port, ...(historyScan === false && { historyScan }), ...agentField(cliOf({ agent })) });
  }
  /** Only the scan flag changes: open conversations and cached locations stay as they are. */
  async enableHistoryScan(id: string) {
    const { historyScan: _, ...workspace } = this.store.get(id);
    return this.store.save(workspace);
  }
  async removeWorkspace(id: string) {
    this.settingsCache.invalidateTarget(sessionSettingsTarget(this.store.get(id)));
    if (this.watch?.workspace.id === id) this.unwatchSession();
    this.folderReads.delete(id);
    this.backend.invalidateWorkspace(id);
    await this.store.remove(id);
  }
  // Multiple windows may ask for the same sidebar at once. Share only an in-flight
  // observation with the same endpoint, project options and unread baselines.
  private readonly folderReads = new Map<string, {
    workspace: Workspace; baselines?: ReplyBaselines; read: ReturnType<Backend['discover']>;
  }>();
  /** A second window can follow an announced survey. A missed announcement or a
   * different baseline never starts a second scan or serves a stored result. */
  joinFolderRead(id: string, baselines?: ReplyBaselines, expected?: Workspace) {
    const current = this.folderReads.get(id);
    if (current && (!expected || isDeepStrictEqual(current.workspace, expected))
      && isDeepStrictEqual(current.workspace, this.store.get(id)) && isDeepStrictEqual(current.baselines, baselines))
      return current.read;
  }
  async discover(id: string, baselines?: ReplyBaselines, started?: () => void) {
    const existing = this.joinFolderRead(id, baselines);
    if (existing) return existing;
    const workspace = this.store.get(id);
    const read = this.backend.discover(workspace, baselines);
    this.folderReads.set(id, { workspace, baselines, read });
    try {
      started?.();
      const discovery = await read;
      this.catalogs.warm(workspace);
      return discovery;
    } finally {
      if (this.folderReads.get(id)?.read === read) this.folderReads.delete(id);
    }
  }
  /** A new conversation. Model and effort apply to this launch only and must be
   * rows of the machine's model list; the first message, when given, is checked
   * before anything starts so a refused message leaves no running Claude behind. */
  async createSession(id: string, options: NewConversationOptions = {}) {
    const workspace = this.store.get(id);
    if (!options || typeof options !== 'object' || options.bypass !== undefined && typeof options.bypass !== 'boolean') throw new Error(t('controller.invalidNewChatOptions'));
    if (options.validateMessage !== undefined) {
      if (typeof options.validateMessage !== 'string') throw new Error(t('controller.invalidMessage'));
      await this.assertSendable(id, options.validateMessage);
    }
    const file = normalizeSettingsPath(options.settingsFile ?? null);
    const choices: LaunchChoices = {};
    if (options.model !== undefined || options.effort !== undefined) {
      if (options.model !== undefined && !isModelValue(options.model)) throw new Error(t('controller.invalidModel'));
      if (options.effort !== undefined && !isEffortLevel(options.effort)) throw new Error(t('controller.invalidEffort'));
      // A list being read again after a switch: the choices are checked against the new defaults.
      const catalog = await this.catalogs.settled(workspace, file);
      if (!catalog) throw new Error(t('controller.catalogPending'));
      // "default" is what a new session starts with anyway: no --model.
      const model = options.model === 'default' && !catalog.models.some(row => row.value === 'default') ? undefined : options.model;
      if (model !== undefined && !catalog.models.some(row => row.value === model)) throw new Error(t('controller.modelGone'));
      if (options.effort !== undefined && !effortsFor(catalog, model).includes(options.effort)) throw new Error(t('controller.effortUnsupported'));
      if (options.model !== undefined && options.model !== 'default') choices.model = options.model;
      if (options.effort !== undefined) choices.effort = options.effort;
    }
    // Antigravity CLI through an enterprise model gateway: the model and effort are given at launch, defaults too,
    // so the conversation's pane says what it runs at and a restart or resume keeps it. Signed in: a chosen model or
    // level names one variant (a level alone the default model's, a model alone the level its draft shows).
    const catalog = workspace.agent === 'agy' ? this.catalogs.get(workspace, file)?.catalog : undefined;
    const launch = catalog ? agyLaunchChoices(catalog, choices) : choices;
    // Full access: as a resume with it (a refusal throws; another mode taken comes back as bypassUnavailable).
    const session = await this.backend.createSession(workspace, launch, file, options.launch, options.bypass === true);
    if (catalog?.gateway) await this.backend.saveLaunchChoices?.(workspace, session.id, launch);
    return session;
  }
  async renameSession(workspaceId: string, sessionId: string, title: string) {
    const watch = this.watch;
    if (!watch || watch.workspace.id !== workspaceId || watch.sessionId !== sessionId)
      return this.backend.renameSession(this.store.get(workspaceId), sessionId, title);
    if (this.sending || this.turnBusy || this.settingOperation || this.trustOperation || watch.snapshot.terminalControl)
      throw new Error(t('controller.renameWhileTerminal'));
    this.sending = true;
    try {
      return await this.backend.renameSession(watch.workspace, sessionId, title);
    } finally {
      this.sending = false;
      if (this.watch === watch) this.schedulePoll(watch, 0, true);
    }
  }
  async resumeSession(id: string, sessionId: string, nonce?: string, options: ResumeOptions = {}) {
    const workspace = this.store.get(id);
    // An Antigravity CLI gateway conversation resumes on the model and effort it last ran with (agy would take its
    // default model), as far as the machine's list still offers them.
    const remembered = workspace.agent === 'agy' ? this.backend.launchChoices?.(workspace, sessionId) : undefined;
    const file = this.settingsFile({ workspace, sessionId });
    const catalog = remembered && this.catalogs.get(workspace, file)?.catalog;
    const launchChoices = remembered && (!catalog || catalog.gateway) ? catalog ? agyGatewayLaunch(catalog, remembered, true) : remembered : undefined;
    const session = await this.backend.resumeSession(workspace, sessionId, nonce, { ...options, ...(launchChoices && { launchChoices }) });
    if (launchChoices) await this.backend.saveLaunchChoices?.(workspace, sessionId, launchChoices);
    this.catalogs.warm(workspace, file);
    return session;
  }
  async forkSession(workspaceId: string, sessionId: string, paneId: string, panePid: number) {
    const watch = this.watch;
    const pending = watch && this.backend.pendingFork(watch.workspace, sessionId);
    const recovery = pending?.paneId === paneId && pending.panePid === panePid;
    if (!watch || watch.workspace.id !== workspaceId || watch.sessionId !== sessionId || watch.snapshot.terminalControl ||
        !recovery && (watch.failures || watch.snapshot.paneId !== paneId || watch.snapshot.panePid !== panePid || !watch.snapshot.nativeInputReady || watch.snapshot.directoryTrust))
      throw new Error(t('controller.needIdleEmptySession'));
    if (this.sending || this.turnBusy || this.settingOperation || this.trustOperation) throw new Error(t('controller.nativeInputBusyWait'));
    this.sending = this.turnBusy = true;
    this.settingRevision++;
    const target = sessionSettingsTarget(watch.workspace);
    const invalidate = () => {
      this.settingsCache.observe(target, sessionId, undefined, false);
      this.turnMemory.delete(this.recoveryKey(watch.workspace, sessionId));
      watch.settingsHandle = undefined;
      watch.snapshot = { ...watch.snapshot, settings: undefined, statusLine: undefined, statusLineManaged: undefined, executionMode: undefined, nativeInputReady: false, settingsInputReady: false };
    };
    invalidate();
    try { return await this.backend.forkSession(watch.workspace, sessionId, paneId, panePid); }
    finally {
      invalidate();
      watch.snapshot.pendingFork = this.backend.pendingFork(watch.workspace, sessionId);
      if (this.watch === watch) this.publish(watch, 'fork-finished');
      this.settingRevision++;
      this.sending = this.turnBusy = false;
      if (this.watch === watch) this.schedulePoll(watch, 0, true);
    }
  }
  async closeSession(workspaceId: string, sessionId: string, paneId: string, panePid: number) {
    const watch = this.watch;
    if (!watch || watch.workspace.id !== workspaceId || watch.sessionId !== sessionId
      || watch.snapshot.paneId !== paneId || watch.snapshot.panePid !== panePid || watch.failures) {
      throw new Error(t('controller.terminalChangedRefresh'));
    }
    if (this.sending || this.settingOperation || this.trustOperation) throw new Error(t('controller.typingWaitToClose'));
    this.sending = true;
    let history: Awaited<ReturnType<Backend['closeSession']>>;
    try {
      history = await this.backend.closeSession(watch.workspace, sessionId, paneId, panePid);
      this.manualRecoveries.delete(this.recoveryKey(watch.workspace, sessionId));
      this.settingsCache.observe(sessionSettingsTarget(watch.workspace), sessionId, undefined, false);
    } finally { this.sending = false; }
    if (this.watch !== watch) return history;
    // Nothing was saved: the conversation is gone and its pane returns to a new chat.
    if (!history) { this.unwatchSession(); return history; }
    // Saved history stays in this watch, like after a resume: one read now finds the
    // pane gone and publishes the same transcript as history, so the open chat never
    // blanks or reloads. Its JSONL cursor continues with what Claude wrote on exit.
    watch.manualRecovery = false;
    // The close itself succeeded; a failed read shows on the chat and retries like any poll.
    await this.refresh(workspaceId, sessionId).catch(error => diagnostic.event('controller.close.refresh_failed', { error: errorDetails(error) }, 'warn'));
    return history;
  }
  async bindSession(id: string, sessionId: string, paneId: string) {
    const workspace = this.store.get(id);
    await this.backend.bindSession(workspace, sessionId, paneId);
    this.catalogs.warm(workspace);
  }
  async watchSession(workspaceId: string, sessionId: string, previousGoal?: GoalObservation): Promise<SessionSnapshot> {
    this.unwatchSession();
    const workspace = this.store.get(workspaceId);
    this.backend.resetRead(workspaceId, sessionId);
    const watchId = randomUUID();
    return diagnostic.operation('controller.watch.open', { workspaceId, sessionId, watchId }, async () => {
      const watch: Watch = {
        id: watchId, polls: 0, workspace, sessionId, display: new MessageDisplay(sessionId), compactSamples: new CompactSamples(), failures: 0,
        manualRecovery: this.manualRecoveries.has(this.recoveryKey(workspace, sessionId)),
        snapshot: { workspaceId, sessionId, messages: [], screen: '', status: 'connecting', goal: previousGoal },
      };
      this.watch = watch;
      diagnostic.event('controller.watch.start', { watchId, workspaceId, sessionId });
      if (workspace.kind === 'ssh' && this.backend.isSshDisconnected(workspace)) this.setSshDisconnected(true);
      else await this.poll(watch);
      return watch.snapshot;
    });
  }
  readHandoffHistory(workspaceId: string, tipId: string, sourceId: string, cursor?: string, sizeMiB?: number, view: ViewSlot = 'primary') {
    const watch = this.watch;
    if (!watch || watch.workspace.id !== workspaceId || watch.sessionId !== tipId || !isValidViewSlot(view)) throw new Error(t('controller.conversationSwitched'));
    let reader = this.handoffs.get(view);
    if (cursor === undefined) {
      reader = new HandoffReader(sourceId);
      this.handoffs.set(view, reader);
    }
    if (!reader || reader.sourceId !== sourceId) throw new Error(t('controller.handoffSwitched'));
    return reader.read(this.backend, watch.workspace, tipId, cursor, sizeMiB, () => this.watch === watch && this.handoffs.get(view) === reader);
  }
  releaseHandoffHistory(view: ViewSlot = 'primary') { this.handoffs.delete(view); }
  private shownWatch(workspaceId: string, sessionId: string, view: ViewSlot = 'primary') {
    const watch = this.watch;
    if (!watch || watch.workspace.id !== workspaceId || watch.sessionId !== sessionId || !isValidViewSlot(view)) throw new Error(t('controller.conversationSwitched'));
    return watch;
  }
  listSubagents(workspaceId: string, sessionId: string) {
    const watch = this.shownWatch(workspaceId, sessionId);
    return this.backend.listSubagents(watch.workspace, sessionId);
  }
  /** A pane's subagent column: one reader per subagent it showed recently. */
  readSubagent(workspaceId: string, sessionId: string, agentId: string, request: SubagentRequest = {}, view: ViewSlot = 'primary') {
    const watch = this.shownWatch(workspaceId, sessionId, view);
    if (!activityTaskId(agentId) || !request || typeof request !== 'object') throw new Error(t('main.subagentSwitched'));
    const readers = this.subagents.get(view) ?? new Map<string, SubagentReader>();
    this.subagents.set(view, readers);
    let reader = readers.get(agentId);
    if (!reader) {
      reader = new SubagentReader(sessionId, agentId);
      readers.set(agentId, reader);
      const idle = [...readers.values()].sort((a, b) => a.usedAt - b.usedAt);
      for (let excess = readers.size - 6; excess > 0; excess--) readers.delete(idle.shift()!.agentId);
    }
    reader.usedAt = ++this.subagentClock;
    const current = reader;
    // The subagent's state is the one the activity card shows (session-activity.ts).
    // A launch without a reported agent ID yet is named by its Agent call (the meta file's toolUseId).
    const launch = typeof request.toolUseId === 'string' ? request.toolUseId : undefined;
    const status = watch.snapshot.activity?.find(item => item.kind === 'agent' && (item.taskId ? item.taskId === agentId : item.id === launch))?.status;
    const older = typeof request.older === 'string' ? request.older : undefined;
    const sizeMiB = typeof request.sizeMiB === 'number' ? request.sizeMiB : undefined;
    const revision = typeof request.revision === 'number' ? request.revision : undefined;
    return current.read(this.backend, watch.workspace, { older, sizeMiB, revision }, status,
      () => this.watch === watch && this.subagents.get(view)?.get(agentId) === current);
  }
  releaseSubagents(view: ViewSlot = 'primary') { this.subagents.delete(view); }
  /** A pane's task column: the output of a background shell, monitor or schedule (its firings), named by its tool call. The
   * command, working directory and task ID come from this conversation's activity, not the caller. */
  readTaskOutput(workspaceId: string, sessionId: string, toolId: string, request: TaskOutputRequest = {}, view: ViewSlot = 'primary') {
    const watch = this.shownWatch(workspaceId, sessionId, view);
    if (!activityTaskId(toolId) || !request || typeof request !== 'object') throw new Error(t('main.taskOutputSwitched'));
    const item = watch.snapshot.activity?.find(entry => entry.id === toolId && (entry.kind === 'shell' || entry.kind === 'monitor' || entry.kind === 'schedule'));
    if (!item) throw new Error(t('main.taskNotFound'));
    const readers = this.taskOutputs.get(view) ?? new Map<string, TaskOutputReader>();
    this.taskOutputs.set(view, readers);
    let reader = readers.get(toolId);
    if (!reader) {
      reader = new TaskOutputReader(sessionId, toolId);
      readers.set(toolId, reader);
      const idle = [...readers.values()].sort((a, b) => a.usedAt - b.usedAt);
      for (let excess = readers.size - 6; excess > 0; excess--) readers.delete(idle.shift()!.toolId);
    }
    reader.usedAt = ++this.subagentClock;
    const current = reader;
    const clean: TaskOutputRequest = {
      revision: typeof request.revision === 'number' ? request.revision : undefined,
      source: typeof request.source === 'string' ? request.source.slice(0, 32) : undefined,
      older: request.older === true, explicit: request.explicit === true,
    };
    return current.read(this.backend, watch.workspace, item, watch.display.activity.transcriptOutput(toolId), clean,
      () => this.watch === watch && this.taskOutputs.get(view)?.get(toolId) === current);
  }
  releaseTaskOutputs(view: ViewSlot = 'primary') { this.taskOutputs.delete(view); }
  messageAttachment(workspaceId: string, sessionId: string, id: string) {
    const watch = this.watch;
    if (!watch || watch.workspace.id !== workspaceId || watch.sessionId !== sessionId) throw new Error(t('controller.attachmentSwitched'));
    for (const reader of this.handoffs.values()) {
      const attachment = reader.attachment(id);
      if (attachment) return attachment;
    }
    for (const readers of this.subagents.values()) for (const reader of readers.values()) {
      const attachment = reader.attachment(id);
      if (attachment) return attachment;
    }
    if (!watch.snapshot.messages.some(message => message.attachments?.some(ref => ref.id === id))) {
      throw new Error(t('controller.attachmentSwitched'));
    }
    return watch.display.getAttachment(id);
  }
  /** The path of an image this chat attached by path (an @ mention), as its transcript records it; undefined for embedded ones. */
  attachedImagePath(workspaceId: string, sessionId: string, id: string) {
    const watch = this.watch;
    if (!watch || watch.workspace.id !== workspaceId || watch.sessionId !== sessionId) throw new Error(t('controller.attachmentSwitched'));
    for (const message of watch.snapshot.messages) {
      const ref = message.attachments?.find(item => item.id === id);
      if (ref) return ref.path && ref.image ? ref.path : undefined;
    }
  }
  async loadEarlierMessages(workspaceId: string, sessionId: string, ticket: string, sizeMiB?: number): Promise<SessionSnapshot> {
    const watch = this.watch;
    if (!watch || watch.workspace.id !== workspaceId || watch.sessionId !== sessionId)
      throw new Error(t('controller.loadInOwnConversation'));
    const older = watch.older;
    if (!older || older.ticket !== ticket) return watch.snapshot;
    if (older.reading) return older.reading;

    older.reading = diagnostic.operation('controller.history.previous', { watchId: watch.id, workspaceId, sessionId }, async () => {
      if (!await this.readHistory(watch, older, true, sizeMiB)) return watch.snapshot;
      return this.publishEarlierMessages(watch);
    });
    try { return await older.reading; }
    finally { older.reading = undefined; }
  }
  /** The turns of the selected branch before the loaded messages, back to the nearest compaction above them
   * (or the start), oldest first (backend/turn-index.ts): one scan on the target, kept while later pages only
   * load some of those turns; read again once the pages loaded reach that compaction and go past it. */
  async turnIndex(workspaceId: string, sessionId: string): Promise<TurnScan> {
    const watch = this.watch;
    if (!watch || watch.workspace.id !== workspaceId || watch.sessionId !== sessionId) throw new Error(t('controller.loadInOwnConversation'));
    const cursor = watch.older?.cursor;
    if (!cursor) return { entries: [] };
    // None once the loaded pages start at a compaction or at the start (the rail stops there).
    const tip = watch.display.unreadAncestor();
    if (!tip) return { entries: [] };
    const cached = watch.turnIndex;
    // The same stretch as the scan (from its tip back to its compaction): the pages read since loaded some of it.
    if (cached && cached.layout === cursor.layout && cached.inode === cursor.inode && cursor.before <= cached.before
        && (cached.tip === tip || !cached.compaction || cursor.before > cached.compaction.offset)) return { entries: cached.entries, ...(cached.compaction && { compaction: cached.compaction }) };
    if (watch.turnIndexReading) return watch.turnIndexReading;
    const reading = diagnostic.operation('controller.turn_index', { watchId: watch.id, before: cursor.before }, async () => {
      const scan = await this.backend.turnIndex(watch.workspace, watch.sessionId, cursor, tip);
      if (this.watch === watch) watch.turnIndex = { layout: cursor.layout, inode: cursor.inode, before: cursor.before, tip, ...scan };
      diagnostic.event('controller.turn_index.read', { watchId: watch.id, before: cursor.before, turns: scan.entries.length, compaction: !!scan.compaction });
      return scan;
    });
    watch.turnIndexReading = reading;
    try { return await reading; }
    finally { if (watch.turnIndexReading === reading) watch.turnIndexReading = undefined; }
  }
  /** Read older pages until the turn of the prompt record `uuid` is loaded (a dot of the turn rail beside the
   * conversation): at once when its start is within the largest page, else largest pages until it is; never
   * past its start (a turn the conversation does not show stops there). */
  async loadThroughTurn(workspaceId: string, sessionId: string, uuid: string, sizeMiB?: number): Promise<SessionSnapshot> {
    const watch = this.watch;
    if (!watch || watch.workspace.id !== workspaceId || watch.sessionId !== sessionId) throw new Error(t('controller.loadInOwnConversation'));
    const target = watch.turnIndex?.entries.find(entry => entry.uuid === uuid);
    for (;;) {
      if (this.watch !== watch) throw new Error(t('controller.conversationSwitched'));
      const older = watch.older;
      if (!older || watch.display.hasTurn(uuid) || target && older.cursor.before <= target.offset) return watch.snapshot;
      if (older.reading) { await older.reading.catch(() => {}); continue; }
      const gap = target ? (older.cursor.before - target.offset) / 1048576 + 1 / 16 : 0;
      const size = Math.min(MAX_HISTORY_PAGE_MIB, Math.max(historyPageSizeMiB(sizeMiB), gap));
      older.reading = diagnostic.operation('controller.history.through_turn', { watchId: watch.id, sizeMiB: size, known: target ? 1 : 0 }, async () => {
        if (!await this.readHistory(watch, older, true, size)) return watch.snapshot;
        return this.publishEarlierMessages(watch);
      });
      try { await older.reading; }
      finally { older.reading = undefined; }
    }
  }
  private publishEarlierMessages(watch: Watch) {
    const { activity, listed } = activityOf(watch, watch.snapshot.cliVersion);
    watch.snapshot = {
      ...watch.snapshot, messages: presentedMessages(watch), tasks: watch.nativeTasks ?? watch.display.tasks.list, historyPage: historyPage(watch),
      contextUsage: watch.display.contextUsage, notice: noticeOf(watch),
      lastCompact: watch.compactSamples.receipt(watch.display.activity.currentCompact),
      activity, subagentsListed: listed || undefined,
      // The records now reach further back; the screen part is the last poll's.
      goal: observeGoal({ ...goalRecords(watch),
        live: !!watch.snapshot.paneId && !watch.inactiveHistory, indicator: watch.snapshot.goal?.screen, present: watch.goalPresent ?? 0,
        absent: watch.goalAbsent ?? 0, checking: watch.snapshot.goal?.phase === 'checking' }),
    };
    this.publish(watch, 'history-prepend', watch.inactiveHistory);
    return watch.snapshot;
  }

  private async loadRewindHistory(watch: Watch) {
    while (watch.older) {
      if (this.watch !== watch) throw new Error(t('controller.rewindSwitched'));
      const older = watch.older;
      if (older.reading) { await older.reading; continue; }
      older.reading = diagnostic.operation('controller.history.rewind', {
        watchId: watch.id, workspaceId: watch.workspace.id, sessionId: watch.sessionId,
      }, async () => {
        // Rewind drains the cursor. Stage its pages so a failed read or a live
        // reset cannot leave a half-applied batch in the projection.
        const pages: HistoryPage[] = [];
        let cursor: HistoryCursor | undefined = older.cursor;
        while (cursor) {
          const page: HistoryPage = await this.backend.readOlderHistory(watch.workspace, watch.sessionId, cursor, 16);
          if (this.watch !== watch) throw new Error(t('controller.conversationSwitched'));
          if (watch.older !== older) return watch.snapshot;
          const next = page.olderCursor;
          if (next && (next.before <= 0 || next.before >= cursor.before)) throw new Error(t('controller.historyCursorStuck'));
          pages.push(page);
          cursor = next;
        }
        if (getDiagnosticsInfo().enabled) diagnostic.event('controller.history.rewind_pages', { pages: pages.map(page => ({
          jsonlCaptureId: diagnostic.capture('jsonl', page.jsonl, { direction: 'older' }), jsonl: summarize(page.jsonl),
          sourceSessionId: page.sourceSessionId, skippedHistoryRecords: page.skippedHistoryRecords,
        })) });
        watch.display.prependCompleteHistory(pages);
        watch.older = undefined;
        return this.publishEarlierMessages(watch);
      });
      try { await older.reading; }
      finally { older.reading = undefined; }
    }
  }
  private async readHistory(watch: Watch, older: NonNullable<Watch['older']>, requireNewTurn: boolean, sizeMiB?: number) {
    let repairStep = 0;
    for (;;) {
      // Completing the first page's leading turn needs only its prompt. Start
      // small and grow instead of transferring a full configured page (3 MiB
      // by default, seconds through a slow SSH relay) before the first paint.
      const size = requireNewTurn ? sizeMiB : Math.min(16, 0.25 * 4 ** repairStep++);
      const page = await this.backend.readOlderHistory(watch.workspace, watch.sessionId, older.cursor, size);
      if (this.watch !== watch) throw new Error(t('controller.conversationSwitched'));
      if (watch.older !== older) return false;
      // The explicit first batch is always the full configured range. Only
      // the extra reads needed to complete its leading turn may stop early.
      for (const part of (!requireNewTurn || older.extending) ? repairSlices(page, older.cursor, watch.sessionId) : [page]) {
        const next = part.olderCursor;
        if (next && (next.before <= 0 || next.before >= older.cursor.before)) throw new Error(t('controller.historyCursorStuck'));
        const jsonlCaptureId = diagnostic.capture('jsonl', part.jsonl, { direction: 'older', before: older.cursor.before });
        diagnostic.event('controller.history.prepend', { jsonlCaptureId, jsonl: summarize(part.jsonl),
          hasOlder: !!next, deferUntilPrompt: true, requireNewTurn, sourceSessionId: part.sourceSessionId, skippedHistoryRecords: part.skippedHistoryRecords });
        const complete = watch.display.prependJsonl(part.jsonl, !!next, true, requireNewTurn, part.sourceSessionId);
        if (part.skippedHistoryRecords) watch.display.noteSkippedHistoryRecords(part.skippedHistoryRecords);
        if (!next || complete) {
          watch.older = next && { cursor: next, ticket: randomUUID() };
          return true;
        }
        older.cursor = next;
        older.extending = true;
      }
    }
  }
  /** A goal set before the first page read is still the session's goal if nothing after it ended it:
   * read its last record once, in the background (goal-observation.ts). */
  private probeGoal(watch: Watch, cursor: HistoryCursor) {
    if (typeof this.backend.readGoalBefore !== 'function') return;
    const previous = watch.snapshot.goal;
    const probe: NonNullable<Watch['goalProbe']> = { previous: previous?.status === 'active' ? previous : undefined };
    watch.goalProbe = probe;
    this.backend.readGoalBefore(watch.workspace, watch.sessionId, cursor).then(record => {
      if (this.watch !== watch || watch.goalProbe !== probe) return;
      probe.settled = true;
      watch.display.seedGoal(record);
      diagnostic.event('controller.goal.probe', { watchId: watch.id, sessionId: watch.sessionId, found: !!record });
      if (this.timer || !watch.reading) this.schedulePoll(watch, 0);
    }, error => {
      // A failed lookup tells us nothing about the known goal. The screen and loaded records still take priority.
      diagnostic.event('controller.goal.probe_failed', { watchId: watch.id, error: errorDetails(error) }, 'warn');
    });
  }
  setTerminalVisible(workspaceId: string, sessionId: string, visible: boolean): void {
    if (typeof visible !== 'boolean') return;
    const watch = this.watch;
    if (!watch || watch.workspace.id !== workspaceId || watch.sessionId !== sessionId) return;
    const opening = visible && !watch.terminalVisible;
    watch.terminalVisible = visible;
    if (opening) {
      watch.quiet = 0;
      if (this.polling) this.pollSoon = this.pollSoonFresh = true;
      else this.schedulePoll(watch, 0, true);
    }
    if (!visible) {
      watch.terminalEpoch = (watch.terminalEpoch ?? 0) + 1;
      if (watch.snapshot.terminalControl) {
        this.revokeTerminalControl(watch, 'terminal-hidden');
        this.publish(watch, 'terminal-control-end');
      }
    }
  }
  unwatchSession(): void {
    this.handoffs.clear();
    this.subagents.clear();
    this.taskOutputs.clear();
    clearTimeout(this.timer);
    this.timer = undefined;
    if (this.watch) {
      this.revokeTerminalControl(this.watch, 'watch-stopped');
      this.watch.catalogSubscription?.stop();
      this.backend.resetRead(this.watch.workspace.id, this.watch.sessionId);
      diagnostic.event('controller.watch.stop', { watchId: this.watch.id, workspaceId: this.watch.workspace.id, sessionId: this.watch.sessionId });
      this.emit('sidebar-status', { ...this.watch.snapshot, paneId: undefined });
    }
    this.watch = undefined;
  }
  private publish(watch: Watch, reason: string, inactiveFilter = false): void {
    this.emit('sidebar-status', watch.snapshot);
    if (this.background) return;
    const info = getDiagnosticsInfo();
    if (info.enabled) this.recordSnapshot(watch, reason, inactiveFilter, info);
    this.emit('snapshot', watch.snapshot);
  }
  /** A stop's outcome at once, not at the next read: the reply stops, and its prompt is either out
   * of the chat and back in the box (`restoredDraft`) or marked interrupted. */
  private publishStop(watch: Watch, restoredDraft?: string): void {
    if (this.watch !== watch) return;
    const controls = watch.snapshot.turnControls;
    watch.snapshot = { ...watch.snapshot, messages: presentedMessages(watch), status: 'idle', notice: noticeOf(watch), turnProgress: undefined,
      ...(controls && { turnControls: { ...controls, running: false, canStop: false, restoredDraft, draftOccupied: false } }) };
    this.publish(watch, 'turn-stop');
  }
  private readonly messageSummaries = new WeakMap<ChatMessage, { text: ReturnType<typeof summarize>; tools: ReturnType<typeof summarize> }>();
  private recordSnapshot(watch: Watch, reason: string, inactiveFilter: boolean, info: ReturnType<typeof getDiagnosticsInfo>): void {
    const { messages } = watch.snapshot;
    if (watch.checkpoint?.runId !== info.runId) {
      watch.checkpoint = { runId: info.runId, messages: new JsonArrayDigest(), state: new JsonArrayDigest(statePrefix) };
    }
    const checkpoint = watch.checkpoint;
    const messagesDigest = checkpoint.messages.measure(messages);
    const changed = checkpoint.sha256 !== messagesDigest.sha256;
    checkpoint.sha256 = messagesDigest.sha256;
    if (!info.captureContent) checkpoint.captureId = undefined;
    else if (changed || !checkpoint.captureId) {
      const copy = messageCopy(messages, messagesDigest.bytes);
      checkpoint.captureId = copy && diagnostic.capture(copy.offset ? 'messages.tail' : 'messages', copy.text, {
        watchId: watch.id, sessionId: watch.sessionId, reason, messageOffset: copy.offset, messageCount: messages.length,
      });
    }
    diagnostic.event('controller.snapshot', { watchId: watch.id, sessionId: watch.sessionId, workspaceId: watch.workspace.id,
      reason, inactiveFilter, status: watch.snapshot.status, paneId: watch.snapshot.paneId, notice: watch.snapshot.notice,
      navigationStatus: watch.snapshot.navigationStatus, navigationStatusDetail: watch.snapshot.navigationStatusDetail,
      settingBusy: watch.snapshot.settingBusy, trustBusy: watch.snapshot.trustBusy, nativeInputReady: watch.snapshot.nativeInputReady, settingsInputReady: watch.snapshot.settingsInputReady, terminalControl: watch.snapshot.terminalControl, manualRecovery: watch.manualRecovery,
      settings: watch.snapshot.settings ? { initialization: watch.snapshot.settings.initialization, loading: watch.snapshot.settings.loading,
        error: watch.snapshot.settings.error, model: watch.snapshot.settings.menus.model?.options.find(option => option.current)?.label ?? watch.snapshot.settings.observed?.model?.label,
        effort: watch.snapshot.settings.menus.effort?.options.find(option => option.current)?.label ?? watch.snapshot.settings.observed?.effort?.label } : undefined,
      statusLineManaged: watch.snapshot.statusLineManaged, statusLine: watch.snapshot.statusLine,
      executionMode: watch.snapshot.executionMode, contextUsage: watch.snapshot.contextUsage,
      goal: watch.snapshot.goal && { status: watch.snapshot.goal.status, phase: watch.snapshot.goal.phase, source: watch.snapshot.goal.source,
        history: watch.snapshot.goal.history, screen: watch.snapshot.goal.screen?.state },
      directoryTrust: watch.snapshot.directoryTrust ? { cwd: watch.snapshot.directoryTrust.cwd, scope: watch.snapshot.directoryTrust.scope,
        paneId: watch.snapshot.directoryTrust.paneId, token: watch.snapshot.directoryTrust.token } : undefined,
      error: watch.snapshot.error, messagesCaptureId: checkpoint.captureId, messagesDigest,
      messagesCopyOmitted: info.captureContent && !checkpoint.captureId || undefined,
      // Same bytes as JSON.stringify({ messages, status, paneId, notice, error }), without serializing the messages twice.
      fullStateDigest: checkpoint.state.measure(messages, stateSuffix(watch.snapshot)),
      messageCount: messages.length, messageSummaryOffset: changed ? Math.max(0, messages.length - 8) : undefined,
      messages: changed ? messages.slice(-8).map(message => {
        let summary = this.messageSummaries.get(message);
        if (!summary) this.messageSummaries.set(message, summary = { text: summarize(message.text), tools: summarize(JSON.stringify(message.tools)) });
        return { id: message.id, role: message.role, source: message.source, status: message.status, ...summary };
      }) : undefined });
  }
  private schedulePoll(watch: Watch, delay: number, freshViewport = false): void {
    if (watch.sshPaused) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => { void this.poll(watch, freshViewport); }, delay);
    diagnostic.event('controller.poll.scheduled', { delayMs: delay, failures: watch.failures, freshViewport });
  }
  private async poll(watch: Watch, freshViewport = false): Promise<void> {
    this.timer = undefined;
    if (watch.sshPaused) return;
    // One read of a conversation at a time. A second read from the same cursor hands the
    // display the same bytes twice, and when the first one stopped inside a record Claude
    // Code was still writing, the second copy of that record is dropped and never read
    // again (a question then has no card). The read in flight reads again when it ends.
    if (watch.reading) {
      this.pollSoon = true;
      this.pollSoonFresh ||= freshViewport;
      diagnostic.event('controller.poll.coalesced', { watchId: watch.id, freshViewport });
      return;
    }
    this.polling = watch.reading = true;
    const run = this.pollOnce(watch, freshViewport);
    this.inFlight = run;
    try { return await run; }
    finally { this.polling = watch.reading = false; }
  }
  /** Read once more now, keeping the parsed history and cursor. After a resume
   * the new pane is found by this read, so the open transcript never blanks. */
  async refresh(workspaceId: string, sessionId: string): Promise<SessionSnapshot | undefined> {
    const watch = this.watch;
    if (!watch || watch.workspace.id !== workspaceId || watch.sessionId !== sessionId) return;
    while ((this.polling || watch.reading) && this.watch === watch) await this.inFlight?.catch(() => {});
    if (this.watch !== watch) return;
    clearTimeout(this.timer);
    await this.poll(watch, true);
    return this.watch === watch ? watch.snapshot : undefined;
  }
  private async pollOnce(watch: Watch, freshViewport = false): Promise<void> {
    const pollId = `${watch.id}:${++watch.polls}`;
    const before = watch.snapshot;
    return diagnostic.operation('controller.poll', { watchId: watch.id, pollId, workspaceId: watch.workspace.id, sessionId: watch.sessionId }, async () => {
    let inactiveFilter = false;
    const settingRevisionAtRead = this.settingRevision;
    const operationAtRead = (this.settingOperation?.workspaceId === watch.workspace.id && this.settingOperation.sessionId === watch.sessionId)
      || (this.trustOperation?.workspaceId === watch.workspace.id && this.trustOperation.sessionId === watch.sessionId)
      || !!watch.snapshot.terminalControl || this.turnBusy;
    const settingBusyAtRead = operationAtRead || !!watch.manualRecovery;
    try {
      const forceViewport = !!(freshViewport || watch.terminalVisible || watch.snapshot.terminalControl || settingBusyAtRead || watch.snapshot.status === 'working');
      const listing = listsFolder(watch, Date.now()), elsewhere = looksElsewhere(watch, listing), shellScan = scansShells(watch, Date.now());
      // Before the read: figures it returns are no newer than they were then (quota-as-of.ts).
      const readAt = Date.now();
      const ownTargets = watch.display.activity.targets(), samples = watch.shellSamples ??= new SubagentShellSamples();
      const targets = [...ownTargets, ...samples.targets(shownSubagentShells(watch), 8 - ownTargets.length)];
      // During takeover the persistent link already delivers physical frames and cursor
      // updates. The ordinary read still checks pane identity, viewport and transcript.
      const readFrame = !!watch.terminalVisible && (!watch.terminalLink || watch.terminalLink.closed);
      const result = await this.backend.readSession(watch.workspace, watch.sessionId, forceViewport, targets, true, readFrame, true, listing, elsewhere, shellScan);
      if (watch.sshPaused) return;
      const applied = this.watch === watch;
      // Incremental chunks must not be deduplicated by hash: two equal byte
      // windows may be separate portions of a large record. Empty reads can be.
      const jsonlCaptureId = result.jsonl.length || result.reset || watch.polls === 1
        ? diagnostic.capture('jsonl', result.jsonl, { reset: result.reset, hasMore: result.hasMore, applied }) : undefined;
      const compactRecordsBefore = watch.display.activity.compactRecords;
      let repair = false;
      if (applied) {
        watch.rewindInstance = result.runtimeInstanceId;
        watch.display.setRewindProcess(result.rewindStartedAt);
        if (result.reset) {
          watch.older = result.olderCursor ? { cursor: result.olderCursor, ticket: randomUUID() } : undefined;
          watch.goalProbe = undefined;
          if (result.olderCursor) this.probeGoal(watch, result.olderCursor);
        }
        watch.display.ingestJsonl(result.jsonl, result.reset, result.reset ? !!result.olderCursor : undefined);
        if (result.skippedHistoryRecords) watch.display.noteSkippedHistoryRecords(result.skippedHistoryRecords);
        if (result.reset && watch.older && !watch.display.answeredHistoryHead) {
          repair = true;
          diagnostic.event('controller.history.initial', { jsonlCaptureId, jsonl: summarize(result.jsonl), skippedHistoryRecords: result.skippedHistoryRecords });
          try { if (!await this.readHistory(watch, watch.older, false) || this.watch !== watch || watch.sshPaused) return; }
          catch (error) {
            // The forward cursor already reached EOF. Retry a fresh guarded tail
            // rather than publishing an unpaired partial page on the next poll.
            if (this.watch === watch) this.backend.resetRead(watch.workspace.id, watch.sessionId);
            throw error;
          }
        }
      }
      // A previous selection may still be closing its native menu. The input
      // lock is global, so the new selection must also reflect that busy state.
      const settingBusy = !!this.settingOperation;
      const trustBusy = this.trustOperation?.workspaceId === watch.workspace.id && this.trustOperation.sessionId === watch.sessionId;
      // A tmux capture can be in flight while the settings transaction closes.
      // Never feed that delayed menu frame into the conversation reducer.
      const composerOverlap = operationAtRead || settingBusy || trustBusy || !!watch.snapshot.terminalControl || settingRevisionAtRead !== this.settingRevision;
      // After a terminal takeover the rest of the turn stays JSONL-only, but the
      // composer state below is read from the composer's own frame: queue and
      // steer must not stay disabled until the next regular chat send.
      const settingsOverlap = composerOverlap || !!watch.manualRecovery;
      const turnKey = this.recoveryKey(watch.workspace, watch.sessionId);
      let memory = this.turnMemory.get(turnKey);
      if (memory && (!result.active || memory.pane !== result.session.paneId || memory.pid !== result.panePid)) {
        this.turnMemory.delete(turnKey);
        memory = undefined;
      }
      const rewind = result.active && memory?.pickerOpen ? readRewind(result.viewport ?? '') : undefined;
      // What the rewind panel shows (its stage), each time it changes: a panel that stops following the native menu shows here.
      const rewindView = memory?.pickerOpen ? rewind?.stage ?? 'unread' : undefined;
      if (rewindView !== watch.rewindView) {
        diagnostic.event('controller.rewind.view', { watchId: watch.id, sessionId: watch.sessionId, from: watch.rewindView, to: rewindView, hasMore: result.hasMore });
        watch.rewindView = rewindView;
      }
      // Another CLI's screen as it read it (backend/cli-screen.ts); Claude Code's is read here from its viewport.
      const cli = cliScreen(result.cli);
      const editor = result.active ? turnComposer(result.viewport ?? '', result.styledViewport) : undefined;
      // Claude Code's /btw panel in place of the input box: the reply, if any, runs on above it.
      const btwPanel = result.active && result.viewport ? readBtw(result.viewport) : undefined;
      const btwMain = !!btwPanel && btwMainWorking(result.viewport!, btwPanel);
      const btw = result.active && result.session.paneId && result.panePid
        ? this.observeBtwFrame(watch, result.session.paneId, result.panePid, btwPanel, composerOverlap) : undefined;
      // Several questions: the current tab is told by its highlight (the old tab strip, or 2.1.340's "Ask … Submit" row).
      const tabbed = !!result.viewport && (result.viewport.includes('✔ Submit  →') || /^ {2}Ask {2,}\S.* {2,}Submit *$/mu.test(result.viewport));
      const questionViewport = tabbed ? result.styledViewport ?? result.viewport : result.viewport;
      // Another CLI reads its own question dialogs (Codex CLI's adapter); Claude Code's is read here.
      const questionScreen = cli ? result.active && !result.hasMore ? cli.question?.() : undefined
        : result.active && questionViewport && !result.directoryTrust && !result.hasMore ? parseQuestionScreen(questionViewport) : undefined;
      const applyScreen = !questionScreen && !rewind && !btwPanel && !result.hasMore && !settingsOverlap && result.nativeStatus !== 'waiting';
      // The preview reads the coloured capture (reply-rows.ts); diagnostics keep it for replay.
      const previewScreen = result.styledScreen ?? result.screen;
      const screenDigest = diagnostic.enabled ? summarize(previewScreen) : undefined;
      const viewportDigest = diagnostic.enabled && result.viewport !== undefined ? summarize(result.viewport) : undefined;
      if (screenDigest && (watch.screenHash !== screenDigest.sha256 || !watch.screenCaptureId)) {
        watch.screenCaptureId = diagnostic.capture('screen', previewScreen, { applied: applied && applyScreen, hasMore: result.hasMore });
        watch.screenHash = screenDigest.sha256;
      }
      if (viewportDigest && result.viewport !== undefined) {
        if (watch.viewportHash !== viewportDigest.sha256 || !watch.viewportCaptureId) {
          watch.viewportCaptureId = diagnostic.capture('viewport', result.viewport, { applied: applied && applyScreen });
          watch.viewportHash = viewportDigest.sha256;
        }
      }
      if (!applied) { diagnostic.event('controller.poll.discarded', { reason: 'stale-watch', jsonlCaptureId, screenCaptureId: watch.screenCaptureId }); return; }
      const subagentsChanged = !!result.subagents && result.subagents.revision !== watch.subagents?.revision;
      if (result.subagents) { watch.subagentsAt = Date.now(); watch.subagents = result.subagents; }
      if (subagentsChanged) diagnostic.event('controller.subagents.listed', { files: result.subagents!.files.length, revision: result.subagents!.revision });
      const shellsChanged = !!result.subagentShells && result.subagentShells.revision !== watch.subagentShells?.revision;
      if (result.subagentShells) { watch.shellsAt = Date.now(); watch.subagentShells = result.subagentShells; }
      if (shellsChanged) diagnostic.event('controller.subagent_shells', { shells: result.subagentShells!.shells.length,
        running: result.subagentShells!.shells.filter(item => item.status === 'running').length, revision: result.subagentShells!.revision });
      watch.nativeStatus = result.active ? result.nativeStatus : undefined;
      // No pane: a process found elsewhere (a terminal of the user's own) is not Lectern's to follow, so its subagents
      // and shells read as of unknown end, never as running (user 2026-12-15: only what Lectern runs shows a state);
      // none found, they were cut off. Not looked for this time, the last finding stands while no pane has run it since.
      const found = result.sessionProcess, kept = !result.active && !found && watch.paneLive === false;
      const live: SessionLiveness = result.active ? 'alive' : found?.alive || found?.uncertain ? 'unknown' : kept && watch.live ? watch.live : 'gone';
      const since = result.active ? result.nativeStartedAt : found ? found.startedAt : kept ? watch.nativeStartedAt : undefined;
      if (found) diagnostic.event('controller.session_process', { alive: found.alive, uncertain: found.uncertain, startedAt: found.startedAt });
      const liveChanged = watch.live !== live || watch.nativeStartedAt !== since;
      watch.live = live;
      watch.nativeStartedAt = since;
      watch.paneLive = result.active;
      watch.agyLaunch = result.cli?.kind === 'agy' ? result.cli.read.launch : undefined;
      if (watch.inactiveHistory && !result.active && !result.reset && !result.hasMore && !result.jsonl.length && !subagentsChanged && !shellsChanged && !liveChanged && !watch.goalProbe?.settled &&
          !watch.failures && watch.snapshot.endpointBilling === result.endpointBilling && watch.snapshot.status === 'idle' && watch.snapshot.settingBusy === settingBusy &&
          watch.snapshot.trustBusy === trustBusy && watch.snapshot.navigationStatus === result.session.status &&
          watch.snapshot.navigationStatusDetail === result.session.statusDetail && watch.snapshot.screen === result.screen) {
        // Avoid reprojecting and sending every opened history page over IPC on idle polls.
        if (!this.background || this.pollSoon) this.schedulePoll(watch, this.pollSoon ? 0 : 5000, this.pollSoon && this.pollSoonFresh);
        else if (this.keptReading(watch)) this.schedulePoll(watch, KEPT_HISTORY_POLL_MS);
        this.pollSoon = this.pollSoonFresh = false;
        return;
      }
      const previousHandle = watch.settingsHandle;
      const handle = this.settingsCache.observe(sessionSettingsTarget(watch.workspace), watch.sessionId, result.session.paneId, result.active, result.panePid, result.runtimeInstanceId);
      if (watch.snapshot.terminalControl && (!result.active || result.session.paneId !== watch.snapshot.terminalControl.paneId
        || (previousHandle && previousHandle !== handle))) {
        this.revokeTerminalControl(watch, 'pane-changed-or-inactive');
      }
      watch.settingsHandle = handle;
      if (handle && result.statusLineManaged) this.statusLineManaged.add(handle);
      const statusLineManaged = !!handle && this.statusLineManaged.has(handle);
      let statusLine: SessionSnapshot['statusLine'];
      if (handle && statusLineManaged && result.statusLine?.sessionId === watch.sessionId) {
        if (settingRevisionAtRead === this.settingRevision && !settingBusy) {
          const sighting = sightQuota(this.quotaSightings.get(handle), result.statusLine,
            { lastReply: watch.display.lastReplyAt, processStart: result.nativeStartedAt }, readAt);
          this.quotaSightings.set(handle, sighting);
          statusLine = sighting.asOf !== undefined && (result.statusLine.fiveHour || result.statusLine.sevenDay)
            ? { ...result.statusLine, quotaAsOf: Math.floor(sighting.asOf / 1000) } : result.statusLine;
          const previous = this.statusLines.get(handle);
          if (previous && previous.modelId !== statusLine.modelId) this.settingsCache.invalidateSelection(handle, 'model');
          else if (previous && previous.effort !== statusLine.effort) this.settingsCache.invalidateSelection(handle, 'effort');
          // Switched in the terminal too (a switch from Lectern has asked already): new defaults.
          if (previous && (previous.modelId !== statusLine.modelId || previous.effort !== statusLine.effort))
            this.catalogs.refreshMachineSoon(watch.workspace, { unlessWithinMs: SWITCH_REFRESH_QUIET_MS });
          this.statusLines.set(handle, statusLine);
        } else statusLine = this.statusLines.get(handle);
      }
      // The recording hooks of this conversation's process (session-hooks.ts), logged when that changes.
      const dialogHooks = dialogHookStatus((this.backend.dialogHooksEnabled?.() ?? false), result.dialogHooks, result.active);
      const hookState = JSON.stringify([dialogHooks.state, 'reason' in dialogHooks ? dialogHooks.reason : undefined, result.dialogHooks?.started?.source]);
      if (watch.hookState !== hookState) {
        watch.hookState = hookState;
        diagnostic.event('controller.hooks.status', { ...dialogHooks, enabled: (this.backend.dialogHooksEnabled?.() ?? false), records: result.dialogHooks?.records.length,
          rejected: result.dialogHooks?.rejected, started: result.dialogHooks?.started });
      }
      const executionMode = !result.active ? undefined : cli ? cli.executionMode() : parseExecutionMode(result.viewport ?? result.screen);
      if (executionMode && watch.settingsHandle) this.executionModes.set(watch.settingsHandle, executionMode);
      // The composer border shows Ultracode; a named session's title hides it (undefined).
      const ultracode = result.active && result.viewport && !result.directoryTrust ? observeUltracode(result.viewport) : undefined;
      if (ultracode !== undefined && watch.settingsHandle) this.settingsCache.rememberUltracode(watch.settingsHandle, ultracode);
      // After a takeover the screen still says what the CLI is doing (another CLI's own layout: its viewport here is empty).
      const observedStatus = questionScreen ? 'waiting' : watch.manualRecovery || watch.snapshot.terminalControl
        ? cli ? cli.status() : classifySessionScreen(result.viewport ?? result.screen).status : undefined;
      if (diagnostic.enabled) diagnostic.event('controller.poll.apply', { jsonlCaptureId, jsonl: summarize(result.jsonl), initialAlreadyApplied: !!repair, screenCaptureId: watch.screenCaptureId,
        manualRecovery: !!watch.manualRecovery, terminalControlActive: !!watch.snapshot.terminalControl, questionScreen: !!questionScreen,
        nativeStatus: result.nativeStatus, navigationError: result.session.status === 'error',
        observedStatus, observedStatusSource: observedStatus ? result.viewport !== undefined ? 'viewport' : 'screen' : undefined,
        viewportCaptureId: result.viewport !== undefined ? watch.viewportCaptureId : undefined,
        viewport: viewportDigest,
        viewportApplied: applyScreen && result.viewport !== undefined,
        screen: screenDigest, screenApplied: applyScreen, reset: result.reset, hasOlder: result.reset ? !!result.olderCursor : undefined,
        hasMore: result.hasMore, skippedHistoryRecords: result.skippedHistoryRecords,
        active: result.active, paneId: result.session.paneId, panePid: result.panePid, rewindStartedAt: result.rewindStartedAt });
      if (!applyScreen) diagnostic.event('controller.screen.skipped', { reason: settingsOverlap ? 'native-input-transaction' : 'history-draining', screenCaptureId: watch.screenCaptureId });
      // Another CLI's taken-over turn is over: control released, its backend and its screen both say idle at the box, the
      // records read through. The screen is the conversation's again (an idle box holds no dialog to mistake for prose),
      // so a turn whose records are not found (a Codex thread not identified yet) does not stay a streaming preview until
      // the next chat send. Claude Code's panes keep recovery until then (their idle box is read more loosely).
      if (watch.manualRecovery && cli && !watch.snapshot.terminalControl && !composerOverlap && observedStatus === 'idle'
          && result.nativeStatus === 'idle' && result.active && !result.hasMore) {
        watch.manualRecovery = false; this.manualRecoveries.delete(turnKey); this.settingRevision++;
        diagnostic.event('controller.manual_recovery.settled', { watchId: watch.id, sessionId: watch.sessionId });
        // The screen of this read was skipped: the next one applies it at once.
        this.pollSoon = true;
      }
      watch.display.activity.samples(result.activitySamples ?? []);
      watch.shellSamples?.apply(result.activitySamples ?? [], shownSubagentShells(watch));
      // A viewport belongs to the latest turn. Do not attach it to an older history page.
      if (applyScreen && cli) watch.display.ingestPreview((userText, known) => cli.preview(userText, known));
      else if (applyScreen) watch.display.ingestScreen(previewScreen, result.viewport);
      if (!result.active && watch.snapshot.paneId && (watch.snapshot.status === 'working' || watch.snapshot.status === 'waiting')) {
        // The pane may be closed from a normal terminal rather than our key bar.
        // Keep unsaved screen text visibly provisional, but stop its animation.
        // Initial history reads and not-yet-started panes have no prior activity.
        watch.display.markInterrupted();
        diagnostic.event('controller.interrupt', { reason: 'pane-inactive' });
      }
      watch.failures = 0;
      const stopped = memory?.stopped, summary = memory?.awaitDraft;
      // Claude Code put the prompt back after the action had looked: a stop's slow repaint, a summary
      // written. The box shows it wrapped, or only its end.
      const awaiting = stopped ?? summary;
      if (memory && awaiting && !memory.restoredDraft && !this.turnBusy && editor && !editor.running && !editor.empty
          && Date.now() - awaiting.at < (stopped ? STOP_TAKE_BACK_MS : SUMMARY_TAKE_BACK_MS) && boxHolds(editor, awaiting.text)) memory.restoredDraft = awaiting.text;
      const restoredDraft = memory?.restoredDraft && editor && !editor.running && boxHolds(editor, memory.restoredDraft) ? memory.restoredDraft : undefined;
      if (restoredDraft && !result.hasMore) {
        if (stopped) stopped.uuid = watch.display.takeBack(stopped) ?? stopped.uuid;
        else if (!summary) watch.display.confirmNativeRewind(restoredDraft,memory?.restoredUuid);
      }
      // A stop that kept the prompt still waits a moment for Claude Code to put one back; a summary, until written.
      const awaitingTakeBack = !memory?.restoredDraft && (!!stopped && Date.now() - stopped.at < 5000 || !!summary && Date.now() - summary.at < SUMMARY_TAKE_BACK_MS);
      if (memory && !this.turnBusy && !settingsOverlap && !rewind && !restoredDraft && editor?.empty && !awaitingTakeBack) this.turnMemory.delete(turnKey);
      // Another CLI: a prompt a rewind put back is gone from its box once sent or cleared. Not by a read begun during the
      // rewind (the box still empty then): applied after it, it dropped what the rewind had put back.
      if (memory && cli && !this.turnBusy && !settingsOverlap && cli.composerEmpty()) this.turnMemory.delete(turnKey);
      watch.inactiveHistory = inactiveFilter = !result.active && !result.hasMore;
      watch.nativeTasks = result.active && !result.hasMore ? result.nativeTasks : undefined;
      const messages = presentedMessages(watch);
      // 接管后的 JSONL-only 模式仍可识别新问题。跨越一次输入的旧轮询不能恢复已消费的按钮。
      const questionReadCurrent = settingRevisionAtRead === this.settingRevision && !this.turnBusy && !watch.snapshot.terminalControl;
      if (previousHandle !== handle || result.reset || !result.active || watch.snapshot.terminalControl || result.directoryTrust)
        watch.question = watch.questionOwned = undefined;
      if (questionReadCurrent) {
        const waiting = result.nativeStatus === 'waiting' && (!result.nativeWaitingFor || result.nativeWaitingFor === 'input needed');
        let owner = (questionScreen || waiting) && pendingQuestionId(messages) || undefined;
        // Before the transcript has the call, Claude Code's own record of waiting for an answer
        // vouches for a complete question dialog in place of the input box (earlyQuestion).
        const asking = result.nativeStatus === 'waiting' && result.nativeWaitingFor === 'input needed';
        // With the recording hooks on: the pending call's own input reads the dialog (its text from the
        // input, the user's state from the screen, its top possibly out of the pane), and names its call.
        const hooked = hookQuestionCall(result.dialogHooks, messages);
        const hookScreen = hooked && (asking || owner === hooked.toolUseId && (!result.nativeStatus || waiting)) && result.active
          && !result.directoryTrust && !result.hasMore && questionViewport ? readHookQuestion(questionViewport, hooked.asked) : undefined;
        if (hookScreen) owner = hooked!.toolUseId;
        const screen = hookScreen ?? (questionScreen || ((owner && waiting || asking) && result.active && !result.directoryTrust && !result.hasMore && questionViewport
          ? parseQuestionScreen(questionViewport, {pendingToolUse:true}) : undefined));
        // Claude Code writes a deferred call together with its result: a newly answered question
        // means the card shown so far was answered; its frames still on screen are late (ownQuestion).
        const answered = answeredQuestionId(messages), newlyAnswered = answered !== undefined && answered !== watch.questionAnswered;
        watch.questionAnswered = answered;
        const now = Date.now();
        watch.questionOwned = ownQuestion(watch.questionOwned, screen, owner, newlyAnswered ? watch.question?.screen : undefined, now);
        const early = !!screen && !owner && earlyQuestion(screen, result.nativeStatus, result.nativeWaitingFor, watch.questionOwned, now);
        const before = watch.question, beforeOwner = before?.owner;
        watch.question = screen && (owner && (!result.nativeStatus || waiting) || early) && handle?.panePid && !settingBusy && !trustBusy &&
          result.session.status !== 'error'
          ? observeQuestion(watch.question, screen, handle, owner, result.transcriptPosition) : undefined;
        // The driver reads every frame the way this card was read.
        if (watch.question) watch.question.asked = hookScreen ? hooked!.asked : undefined;
        if (watch.question && (watch.question.snapshot.interactionId !== before?.snapshot.interactionId || watch.question.owner !== beforeOwner))
          diagnostic.event('controller.question.card', { cardId: watch.question.snapshot.interactionId, toolUseId: watch.question.owner,
            adopted: watch.question === before, nativeWaitingFor: result.nativeWaitingFor, hooks: !!hookScreen });
      }
      const question = watch.question?.closed ? undefined : watch.question?.snapshot;
      if (previousHandle !== handle || result.reset || !result.active || watch.snapshot.terminalControl || result.directoryTrust || question) watch.permission = watch.permissionOwned = undefined;
      if (questionReadCurrent && !question) {
        // A dialog replaces the input box. The current turn's pending call owns it; menu-like
        // text in the reply cannot. Before the transcript has the call, Claude Code's own record
        // of waiting for it vouches for it (earlyPermission); while it waits, a native dialog
        // Lectern does not know is read by its common layout (permissionDialog).
        const dialog = cli ? result.active && !result.hasMore ? cli.dialog() : undefined
          : (!result.nativeStatus || result.nativeStatus === 'waiting') && result.active && !result.directoryTrust && !result.hasMore && result.viewport
          ? permissionDialog(result.viewport, result.nativeStatus) : undefined;
        // With the recording hooks on: a tool's dialog shows the call's whole input from its
        // PermissionRequest hook, and reads by its bottom rows when its top is out of the pane.
        const hooked = !dialog?.kind && result.nativeStatus === 'waiting' && result.nativeWaitingFor === 'permission prompt' && result.active
          && !result.directoryTrust && !result.hasMore && result.viewport ? hookPermissionCall(result.dialogHooks, messages) : undefined;
        const hookScreen = hooked && readHookPermission(result.viewport!, hooked);
        const screen = hookScreen || dialog;
        const owner = screen && (hookScreen && hooked!.toolUseId || pendingToolId(messages));
        const layout = screen && permissionLayout(screen);
        if (owner) watch.permissionOwned = layout;
        else if (layout !== watch.permissionOwned) watch.permissionOwned = undefined;
        const early = !!screen && !owner && earlyPermission(screen, result.nativeStatus, result.nativeWaitingFor, watch.permissionOwned);
        const before = watch.permission, beforeOwner = before?.owner;
        watch.permission = screen && (owner || early) && handle?.panePid && !settingBusy && !trustBusy && result.session.status !== 'error'
          ? observePermission(watch.permission, screen, handle, owner || undefined, result.transcriptPosition) : undefined;
        if (watch.permission) watch.permission.call = hookScreen ? { toolName: hooked!.toolName, input: hooked!.input } : undefined;
        if (watch.permission && (watch.permission !== before || watch.permission.owner !== beforeOwner))
          diagnostic.event('controller.permission.card', { cardId: watch.permission.snapshot.cardId, toolUseId: watch.permission.owner,
            adopted: watch.permission === before, nativeWaitingFor: result.nativeWaitingFor, kind: watch.permission.screen.kind, hooks: !!hookScreen });
      }
      const permission = watch.permission?.closed ? undefined : watch.permission?.snapshot;
      // Progress never falls back to scrollback. Keep at most one live sample
      // for a newly appended boundary in this same watch, pane and turn.
      const progressFrame = result.active && !result.hasMore && !rewind && !settingBusy && !trustBusy && !this.turnBusy &&
        settingRevisionAtRead === this.settingRevision && !result.directoryTrust && result.nativeStatus !== 'waiting' &&
        result.session.status !== 'waiting' && result.session.status !== 'error' && result.nativeStatus !== 'shell' ? result.viewport : undefined;
      const turnProgress = progressFrame ? parseTurnProgress(progressFrame, editor, result.nativeStatus === 'busy') : undefined;
      // Claude Code's native /goal: the records read, the record before them, the live indicator (goal-observation.ts).
      const goalLive = result.active && !result.hasMore && !result.directoryTrust;
      // Another CLI that shows its goal (Codex CLI's hint row: CliScreenAdapter.goal) reads it from its own screen.
      const cliGoal = goalLive ? cli?.goal?.() : undefined;
      const indicator = cliGoal ? cliGoal.indicator : goalLive && result.viewport ? parseGoalIndicator(result.viewport) : undefined;
      const goalPage = goalRecords(watch);
      if (goalLive && (result.viewport || cliGoal)) {
        // A goal just set may not show its indicator yet, even if the records already have it.
        const running = (goalPage.records ?? goalPage.previous)?.status === 'active';
        watch.goalPresent = indicator ? (watch.goalPresent ?? 0) + 1 : 0;
        watch.goalAbsent = indicator || !running ? 0 : (cliGoal ? cliGoal.shown : editor) ? (watch.goalAbsent ?? 0) + 1 : watch.goalAbsent ?? 0;
      }
      const goal = observeGoal({ ...goalPage,
        live: goalLive, indicator, present: watch.goalPresent ?? 0, absent: watch.goalAbsent ?? 0,
        checking: !!turnProgress?.detail && runningStopHook.test(turnProgress.detail) });
      if (watch.goalProbe?.settled) watch.goalProbe = undefined;
      if (result.reset) watch.compactSamples = new CompactSamples();
      else if (!progressFrame || previousHandle !== handle) watch.compactSamples.interrupt();
      if (progressFrame && (turnProgress?.compactPhase || watch.compactSamples.awaitingReceipt)) {
        let latestUser: string | undefined;
        for (let i = messages.length - 1; i >= 0; i--) if (messages[i].role === 'user') { latestUser = messages[i].id; break; }
        watch.compactSamples.observe(turnProgress, latestUser, result.reset ? 0 : watch.display.activity.compactRecords - compactRecordsBefore,
          watch.display.activity.lastCompact, !turnProgress && showsCompactCompletion(progressFrame, editor));
      }
      const paneCanAcceptInput = result.active && !result.hasMore && result.nativeStatus !== 'waiting' && result.nativeStatus !== 'busy';
      // Claude Code also reports busy after its reply while background subagents or workflows
      // run; the screen then shows the empty prompt again (session-status.ts makes that idle with
      // background). /model and /effort are typed into that box like into an idle one; a reply
      // still in progress (spinner or "esc to interrupt" at the box) never qualifies. Forking and
      // rewinding (nativeInputReady) still wait for the background work.
      const busyInBackground = result.nativeStatus === 'busy' && result.session.status === 'idle' && !!result.session.background;
      const settingsPaneReady = paneCanAcceptInput || (result.active && !result.hasMore && busyInBackground && !editor?.running);
      const settingsInputReady = cli ? paneCanAcceptInput && cli.settingsReady()
        : settingsPaneReady && isIdleEmptyComposer(result.viewport ?? result.screen, result.styledViewport);
      const nativeInputReady = paneCanAcceptInput && settingsInputReady;
      // The machine answered: read its model list once (cached until the app quits).
      this.catalogs.warm(watch.workspace, this.followCatalog(watch));
      const cliVersion = statusLine?.version ?? watch.display.cliVersion ?? watch.snapshot.cliVersion;
      const { activity, listed } = activityOf(watch, cliVersion, result.active && !result.hasMore ? result.viewport : undefined);
      const pendingBackground = watch.display.pendingBackground;
      // Background subagents or workflows of this process keep Claude Code busy
      // after its reply; an earlier process's records do not.
      const current = (at?: string) => result.nativeStartedAt === undefined || !at || Date.parse(at) >= result.nativeStartedAt - 1000;
      const delegated = (!!pendingBackground && current(pendingBackground.at)) ||
        (listed ? runningSubagents(activity) > 0 : activity.some(item => item.kind === 'agent' && item.background === true && item.status === 'running' && current(runStart(item)))) ||
        // No transcript record, but busy with the empty prompt on screen (session-status.ts).
        busyInBackground;
      const status: SessionStatus = result.hasMore ? 'connecting' : result.active
        ? observedSessionStatus(observedStatus && observedStatus !== 'unknown' ? observedStatus : watch.display.status,
          result.nativeStatus, result.session.status === 'error', delegated) : 'idle';
      // What closing this conversation would stop, during or after a reply; after it, the sidebar's and the banner's.
      const counts = result.active && !result.hasMore ? backgroundCounts(activity, pendingBackground, result.nativeStatus, result.nativeStartedAt, listed,
        cli ? cli.tasks() : undefined, cli?.subagents?.()) : undefined;
      watch.afterTurn = status === 'idle' ? counts : undefined;
      // Codex CLI clock.sleep / ∞ Sleeping: paused in a timed wait (neither actively generating nor in the background).
      const lastAssistant = messages.at(-1)?.role === 'assistant' ? messages.at(-1) : undefined;
      const pendingTools = lastAssistant?.tools.filter(tool => !tool.thought && tool.result === undefined) ?? [];
      const pendingSleep = pendingTools.length > 0 && pendingTools.every(tool => tool.name === 'Sleep') ? pendingTools.at(-1) : undefined;
      let sleepDurationMs: number | undefined;
      if (pendingSleep) {
        try { const ms = (JSON.parse(pendingSleep.input) as { duration_ms?: unknown })?.duration_ms; if (typeof ms === 'number' && ms > 0) sleepDurationMs = ms; } catch { /* ignore */ }
      }
      const sleeping = status === 'working' && (!!result.session.sleeping || !!pendingSleep);
      const display = cli?.display();
      watch.snapshot = {
        workspaceId: watch.workspace.id, sessionId: watch.sessionId, paneId: result.session.paneId, panePid: result.panePid,
        transcriptPosition: result.transcriptPosition,
        pendingFork: this.backend.pendingFork?.(watch.workspace, watch.sessionId),
        activity, subagentsListed: listed || undefined,
        // The reply is done; background work Claude Code started still runs.
        background: watch.afterTurn ? countsSummary(watch.afterTurn) ?? result.session.background : undefined,
        backgroundWork: counts,
        ...(sleeping && { sleeping: true, ...(sleepDurationMs !== undefined && { sleepDurationMs }) }),
        lastCompact: result.hasMore ? undefined : watch.compactSamples.receipt(watch.display.activity.currentCompact), turnProgress, goal,
        tasks: watch.nativeTasks ?? watch.display.tasks.list,
        messages, historyPage: historyPage(watch), screen: display ?? result.screen, viewport: display ?? result.viewport,
        // While the fast link runs, its captures are newer than this poll's.
        terminalFrame: !watch.terminalVisible ? undefined
          : watch.terminalLink && !watch.terminalLink.closed ? watch.snapshot.terminalFrame : result.terminalFrame,
        screenCapturedAt: (display ?? result.screen) ? result.screenCapturedAt ?? new Date().toISOString() : undefined,
        navigationStatus: result.session.status, navigationStatusDetail: result.session.statusDetail,
        nativeInputReady: !question && nativeInputReady, settingsInputReady: !question && settingsInputReady,
        promptSuggestion: status === 'idle' && settingsInputReady && !this.sending && !composerOverlap && !question && !permission && !result.directoryTrust
          ? editor?.suggestion : undefined,
        question, questionBusy: !!question && !!watch.question?.consumed && !watch.question.unconfirmed, questionUnconfirmed: question && watch.question?.unconfirmed,
        codexAsync: result.active && !result.hasMore && cli ? cli.asyncQuestions?.() : undefined, codexAsyncBusy: watch.snapshot.codexAsyncBusy,
        permission, permissionBusy: !!permission && !!watch.permission?.consumed && !watch.permission.unconfirmed, permissionUnconfirmed: permission && watch.permission?.unconfirmed,
        turnControls: result.active && cli && !question ? cli.turnControls(memory, {
          running: !result.hasMore && !composerOverlap && cli.busy(),
          canStop: !settingBusy && !trustBusy && !watch.snapshot.terminalControl && !this.turnBusy && cli.busy(),
          queued: result.hasMore ? [] : cli.queued(),
        }) : result.active && !result.directoryTrust && !question ? {
          running: !result.hasMore && !composerOverlap && result.nativeStatus !== 'waiting' && (btwPanel ? btwMain : !!editor?.running && editor.empty),
          // The box holds the prompt a stop put back: no turn runs (Claude Code may stay busy with background work).
          canStop: !settingBusy && !trustBusy && !watch.snapshot.terminalControl && !this.turnBusy && !rewind && !restoredDraft &&
            settingRevisionAtRead === this.settingRevision && (btwPanel ? btwMain : canInterruptTurn(result.viewport ?? '', result.nativeStatus, editor)),
          queued: result.hasMore ? [] : watch.display.nativeQueue(editor?.queued ?? []),
          rewind: result.hasMore ? undefined : rewind, restoredDraft: result.hasMore ? undefined : restoredDraft,
          draftOccupied: !result.hasMore && !composerOverlap && !!result.nativeStatus && !!editor && !editor.empty && !restoredDraft && !nativeInputReady && !editor.running,
          compacting: !!turnProgress?.compactPhase || undefined,
        } : undefined,
        // Registered Claude can report idle while its composer contains the slash draft.
        pendingSettingCommand: settingsPaneReady && !settingsInputReady && !settingsOverlap && !result.directoryTrust &&
          (result.session.status === 'unknown' || result.session.status === 'idle') && result.viewport ?
          (['model', 'effort'] as const).find(kind => focusedSettingCommandHistory(result.viewport!, `/${kind}`) !== undefined) : undefined,
        settingBusy,
        trustBusy, terminalControl: watch.snapshot.terminalControl,
        statusLineManaged, statusLine, endpointBilling: result.endpointBilling, accountStamp: result.accountStamp, dialogHooks,
        settings: handle ? this.settingsCache.state(handle, this.catalogs.get(watch.workspace, this.settingsFile(watch)), statusLine) : undefined,
        executionMode: watch.settingsHandle ? this.executionModes.get(watch.settingsHandle) : undefined,
        executionModeLastObserved: !!watch.settingsHandle && !executionMode && this.executionModes.has(watch.settingsHandle),
        contextUsage: result.hasMore ? watch.snapshot.contextUsage : watch.display.contextUsage,
        cliVersion, workingDirectory: workingDirectory(watch.display.workingDirectory, result.folderPaths),
        directoryTrust: watch.manualRecovery || watch.snapshot.terminalControl ? result.directoryTrust : settingsOverlap ? watch.snapshot.directoryTrust : result.directoryTrust,
        status, notice: noticeOf(watch), btw,
      };
      watch.quiet = quietPolls(watch.quiet ?? 0, before, watch.snapshot, freshViewport || settingBusyAtRead
        || !!watch.terminalVisible || !!this.sending || result.reset || !!result.jsonl.length || result.hasMore);
    } catch (error) {
      watch.quiet = 0;
      if (watch.sshPaused) return;
      if (this.watch !== watch) { diagnostic.event('controller.poll.discarded', { reason: 'stale-watch-error', error: errorDetails(error) }); return; }
      if (this.trustOperation?.workspaceId === watch.workspace.id && this.trustOperation.sessionId === watch.sessionId) {
        // Selecting No can remove a startup pane before any JSONL exists. The
        // owning trust transaction verifies its exit; do not flash a disconnect.
        diagnostic.event('controller.poll.deferred', { reason: 'directory-trust-operation', error: errorDetails(error) }, 'warn');
      } else {
        watch.failures++;
        watch.question = undefined;
        watch.compactSamples.interrupt();
        this.revokeTerminalControl(watch, 'read-failed');
        const mapping = error instanceof Error && error.name === 'SessionMappingError';
        // SessionGoneError: no transcript and no live pane (Claude exited before
        // writing anything), so the pane binding goes too; a new chat waiting for
        // its first message then sees that Claude exited.
        if (mapping || (error instanceof Error && error.name === 'SessionGoneError')) {
          if (watch.settingsHandle) {
            this.settingsCache.invalidate(watch.settingsHandle);
            this.executionModes.delete(watch.settingsHandle);
            watch.settingsHandle = undefined;
          }
          watch.snapshot = { ...watch.snapshot, paneId: undefined, panePid: undefined,
            settings: undefined, executionMode: undefined, statusLine: undefined, statusLineManaged: undefined, nativeInputReady: false, settingsInputReady: false,
            directoryTrust: undefined, ...(mapping ? { navigationStatus: 'error' as const, navigationStatusDetail: (error as Error).message } : {}) };
        }
        watch.permission = undefined;
        // Unread, the process may still run: its subagents are not called interrupted.
        watch.live = error instanceof Error && error.name === 'SessionGoneError' ? 'gone' : 'unknown';
        const { activity, listed } = activityOf(watch, watch.snapshot.cliVersion);
        watch.snapshot = { ...watch.snapshot, question: undefined, questionBusy: undefined, questionUnconfirmed: undefined, permission: undefined, permissionBusy: undefined, permissionUnconfirmed: undefined, activity, subagentsListed: listed || undefined, sleeping: undefined, sleepDurationMs: undefined, turnProgress: undefined, turnControls: undefined, statusLine: undefined, endpointBilling: undefined, status: error instanceof Error && error.name === 'SessionMappingError' ? 'error' : 'offline', error: error instanceof Error ? error.message : String(error) };
        diagnostic.event('controller.poll.failed', { failures: watch.failures, error: errorDetails(error) }, 'warn');
      }
    }
    if (this.watch !== watch) return;
    this.publish(watch, 'poll', inactiveFilter);
    const soon = this.pollSoon, soonFresh = soon && this.pollSoonFresh;
    this.pollSoon = this.pollSoonFresh = false;
    const offscreen = this.background || (this.windowsHidden && !watch.snapshot.terminalControl);
    const cadence = sessionPollMs(watch.snapshot, watch.quiet ?? 0, offscreen, !!watch.terminalVisible, watch.display.activity.active, !!watch.terminalLink && !watch.terminalLink.closed);
    if (this.background && !soon) {
      // Off screen: a running pane is read often enough to stay current; saved history of a tab now and then
      // (resumed elsewhere it becomes running), other saved history not until it is shown again.
      if (this.readsInBackground(watch)) this.schedulePoll(watch, cadence);
      else if (this.keptReading(watch)) this.schedulePoll(watch, KEPT_HISTORY_POLL_MS);
      return;
    }
    const delay = soon ? 0 : watch.failures ? Math.min(15000, 1000 * 2 ** Math.min(watch.failures, 4))
      : watch.snapshot.status === 'connecting' ? 30 : btwPending(this.btwMemory.get(this.recoveryKey(watch.workspace, watch.sessionId))) ? 250
      : cadence;
    // A poll that started inside a picker can finish after the native menu closed.
    // Verify that waiting frame now so an actionable chooser needn't wait an idle interval.
    const stalePicker = settingRevisionAtRead !== this.settingRevision && !this.settingOperation && this.pickerMayStillBeVisible(watch);
    this.schedulePoll(watch, stalePicker ? 0 : delay, stalePicker || soonFresh);
    });
  }
  /** A permission refused before dispatch can use a newer position on the same card. */
  private async rereadOnPermissionRefusal(workspaceId: string, sessionId: string, answer: () => Promise<void>): Promise<void> {
    const before = this.watch?.permission;
    try { return await answer(); }
    catch (error) {
      if (!(error instanceof TranscriptChangedNoKeys) || !before || before.consumed) throw error;
      await this.refresh(workspaceId, sessionId);
      const same = this.watch?.permission === before && !before.consumed;
      diagnostic.event('controller.card.reread', { sessionId, toolUseId: before.owner, same });
      if (!same) throw error;
      return answer();
    }
  }
  async answerQuestion(workspaceId: string, sessionId: string, paneId: string, panePid: number, token: string, action: QuestionAction) {
    const watch = this.watch, before = watch?.question;
    const answer = (currentToken: string) => this.answerQuestionOnce(workspaceId, sessionId, paneId, panePid, currentToken, action);
    try { return await answer(token); }
    catch (error) {
      if (!(error instanceof TranscriptChangedNoKeys) || !watch || !before || before.consumed) throw error;
      const ready = await this.questionAfterRecordChange(watch, before, error);
      if (!ready) throw error;
      return answer(ready.snapshot.token);
    }
  }
  private async questionAfterRecordChange(watch: Watch, before: WatchedQuestion, error: TranscriptChangedNoKeys) {
    const checkpoint = error instanceof QuestionFocusTranscriptChanged ? error.screen : undefined;
    const { owner, position } = before;
    const revision = this.settingRevision;
    let previous: WatchedQuestion | undefined, previousOffset: number | undefined;
    let same = false;
    // A hook can offer the question while the reply and call are still being written.
    // Rebind once after two matching reads, with the full transcript and pane guards.
    for (let read = 0; read < 3; read++) {
      if (read) await delay(50);
      if (this.watch !== watch || this.turnBusy || this.settingRevision !== revision) break;
      await this.refresh(watch.workspace.id, watch.sessionId);
      const card = watch.question;
      same = this.watch === watch && this.settingRevision === revision && !watch.failures && !!card && !card.consumed && !card.unconfirmed
        && (checkpoint ? !!owner && card.owner === owner && card.handle === before.handle
          && card.snapshot.interactionId === before.snapshot.interactionId
          && isDeepStrictEqual(card.asked, before.asked) && isDeepStrictEqual(card.screen, checkpoint) : card === before);
      if (!same || !card?.position || !position || card.position.inode !== position.inode || card.position.inode === 'missing'
          || card.position.offset < (previousOffset ?? position.offset)) break;
      // The new card points at the last verified row. The driver starts there
      // and sends only the moves and confirmation that remain.
      if (card === previous && card.position.offset === previousOffset) {
        diagnostic.event('controller.card.reread', { sessionId: watch.sessionId, toolUseId: card.owner, same, stable: true, movedFocus: !!checkpoint });
        return card;
      }
      previous = card;
      previousOffset = card.position.offset;
    }
    diagnostic.event('controller.card.reread', { sessionId: watch.sessionId, toolUseId: owner, same, stable: false, movedFocus: !!checkpoint });
  }
  private async answerQuestionOnce(workspaceId: string, sessionId: string, paneId: string, panePid: number, token: string, action: QuestionAction) {
    const watch = this.watch;
    const current = watch?.question;
    if (!watch || watch.workspace.id !== workspaceId || watch.sessionId !== sessionId || !current || current.consumed ||
        current.snapshot.token !== token || current.handle.paneId !== paneId || current.handle.panePid !== panePid || watch.failures)
      throw new Error(t('controller.questionUpdated'));
    if (this.sending || watch.snapshot.terminalControl || this.trustOperation || this.settingOperation) throw new Error(t('controller.nativeInputBusy'));
    const assertCurrent = () => {
      if (this.watch !== watch || watch.failures || watch.settingsHandle !== current.handle || watch.question !== current || watch.snapshot.terminalControl)
        throw new Error(t('controller.questionOwnerChanged'));
    };
    assertCurrent();
    current.consumed = true;
    this.sending = this.turnBusy = true;
    this.settingRevision++;
    watch.snapshot = { ...watch.snapshot, questionBusy: true };
    this.publish(watch, 'question-start');
    try {
      const closed = await this.backend.answerQuestion(watch.workspace, sessionId, paneId, panePid, current.screen, action, current.handle, current.position, assertCurrent, current.asked);
      // The driver saw the input box back: the card goes now, not after the next poll (two round
      // trips over SSH), and stays gone (`closed`) through a poll read before the answer. The next one
      // that reads the screen afresh replaces it (a next question gets its own card); until then it
      // stays known (late frames of it are not a new question).
      if (closed === true && this.watch === watch && watch.question === current) {
        current.closed = true;
        watch.snapshot = { ...watch.snapshot, question: undefined, questionBusy: undefined, questionUnconfirmed: undefined };
        this.publish(watch, 'question-closed');
      }
    } catch (error) {
      if (error instanceof QuestionInputUnconfirmed) current.unconfirmed = true;
      // The refused key was never sent. Recovery verifies any earlier focus change separately.
      if (error instanceof TranscriptChangedNoKeys) current.consumed = false;
      throw error;
    } finally {
      this.sending = this.turnBusy = false;
      this.settingRevision++;
      // 只有重新读取目标的原屏后，才为下一次点击签发 token。
      if (this.watch === watch) this.schedulePoll(watch, 0, true);
    }
  }
  /** Codex CLI: a click on a card of its non-blocking questions (CodexBackend.answerAsyncQuestion). The input is Lectern's
   * meanwhile, as for a question card; the question settles in the snapshot at once (the card shows what became of it
   * before the next poll, as `question-closed` does for a question card), the poll right after reads the rest. */
  async answerAsyncQuestion(workspaceId: string, sessionId: string, paneId: string, panePid: number, target: AsyncQuestionTarget, action: AsyncQuestionAction) {
    const watch = this.watch;
    if (!watch || watch.workspace.id !== workspaceId || watch.sessionId !== sessionId || watch.snapshot.paneId !== paneId || watch.snapshot.panePid !== panePid || watch.failures
      || watch.sshPaused || !canAnswerAsync(watch.snapshot.messages, watch.snapshot.codexAsync, target))
      throw new Error(t('codexAsync.changed'));
    if (this.sending || watch.snapshot.terminalControl || this.trustOperation || this.settingOperation || watch.snapshot.codexAsyncBusy) throw new Error(t('codexAsync.busy'));
    this.sending = this.turnBusy = true;
    this.settingRevision++;
    watch.snapshot = { ...watch.snapshot, codexAsyncBusy: true };
    this.publish(watch, 'async-question-start');
    try {
      const settled = await this.backend.answerAsyncQuestion(watch.workspace, sessionId, paneId, panePid, target, action);
      const live = watch.snapshot.codexAsync;
      if (this.watch === watch) watch.snapshot = { ...watch.snapshot, codexAsync: { held: live?.held, waiting: live?.waiting ?? [], settled: { ...live?.settled, [asyncQuestionKey(target)]: settled } } };
      return settled;
    } finally {
      this.sending = this.turnBusy = false;
      this.settingRevision++;
      if (this.watch === watch) {
        watch.snapshot = { ...watch.snapshot, codexAsyncBusy: undefined };
        this.publish(watch, 'async-question-done');
        this.schedulePoll(watch, 0, true);
      }
    }
  }
  async answerPermission(workspaceId: string, sessionId: string, paneId: string, panePid: number, token: string, action: PermissionAction) {
    return this.rereadOnPermissionRefusal(workspaceId, sessionId,
      () => this.answerPermissionOnce(workspaceId, sessionId, paneId, panePid, token, action));
  }
  private async answerPermissionOnce(workspaceId: string, sessionId: string, paneId: string, panePid: number, token: string, action: PermissionAction) {
    const watch = this.watch;
    const current = watch?.permission;
    if (!watch || watch.workspace.id !== workspaceId || watch.sessionId !== sessionId || !current || current.consumed ||
        current.snapshot.token !== token || current.handle.paneId !== paneId || current.handle.panePid !== panePid || watch.failures)
      throw new Error(t('controller.permissionUpdated'));
    if (this.sending || watch.snapshot.terminalControl || this.trustOperation || this.settingOperation) throw new Error(t('controller.nativeInputBusy'));
    const assertCurrent = () => {
      if (this.watch !== watch || watch.failures || watch.settingsHandle !== current.handle || watch.permission !== current || watch.snapshot.terminalControl)
        throw new Error(t('controller.permissionOwnerChanged'));
    };
    assertCurrent();
    current.consumed = true;
    this.sending = this.turnBusy = true;
    this.settingRevision++;
    watch.snapshot = { ...watch.snapshot, permissionBusy: true };
    this.publish(watch, 'permission-start');
    try {
      const closed = await this.backend.answerPermission(watch.workspace, sessionId, paneId, panePid, current.screen, action, current.handle, current.position, assertCurrent, current.call);
      // As for a question (answerQuestionOnce): the dialog is gone, so is the card, before the next poll.
      if (closed === true && this.watch === watch && watch.permission === current) {
        current.closed = true;
        watch.snapshot = { ...watch.snapshot, permission: undefined, permissionBusy: undefined, permissionUnconfirmed: undefined };
        this.publish(watch, 'permission-closed');
      }
    } catch (error) {
      if (error instanceof PermissionInputUnconfirmed) current.unconfirmed = true;
      if (error instanceof TranscriptChangedNoKeys) current.consumed = false;
      throw error;
    } finally {
      this.sending = this.turnBusy = false;
      this.settingRevision++;
      // A new token is issued only after the target screen is read again.
      if (this.watch === watch) this.schedulePoll(watch, 0, true);
    }
  }
  /** Another CLI's rewind (Antigravity CLI's) is one step in its own menu: the prompt (and the prompts after it, to
   * find its row) goes back into its box, and from there into Lectern's (turnControls.restoredDraft). */
  private async promptRewind(watch: Watch, sessionId: string, pane: string, pid: number, uuid: string, turnKey: string) {
    // Codex CLI does not list a `!` command among the prompts it rewinds to.
    const prompts = watch.display.getMessages().filter(message => message.role === 'user' && message.source === 'jsonl' && !(message.shell && cliOf(watch.workspace) === 'codex'));
    const at = prompts.findIndex(message => message.rewindUuid === uuid);
    if (at < 0 || prompts.filter(message => message.rewindUuid === uuid).length !== 1) throw new Error(t('controller.rewindTargetUnverified'));
    // Codex CLI lists a steer but refuses to rewind to it: no keys for one (the chat offers none).
    if (prompts[at].steer) throw new Error(t('codexCommands.rewindSteer'));
    const texts = prompts.slice(at).map(message => message.text);
    this.sending = this.turnBusy = true;
    this.settingRevision++;
    try {
      await this.backend.rewindToPrompts(watch.workspace, sessionId, pane, pid, texts);
      const restoredUuid = watch.display.confirmNativeRewind(texts[0], uuid);
      this.turnMemory.set(turnKey, { pane, pid, restoredDraft: texts[0], restoredUuid });
      diagnostic.event('controller.agy.rewind', { watchId: watch.id, sessionId, rewound: !!restoredUuid });
      return {};
    } finally {
      this.sending = this.turnBusy = false;
      this.settingRevision++;
      if (this.watch === watch) this.schedulePoll(watch, 0, true);
    }
  }
  async turnAction(workspaceId: string, sessionId: string, pane: string, pid: number, action: TurnAction) {
    const watch = this.watch;
    // Content-free: the action's kind (a rewind choice is a native label), and what the panel showed when it came.
    diagnostic.event('controller.turn.action', { sessionId, kind: typeof action?.kind === 'string' ? action.kind : typeof action,
      ...(action?.kind === 'restore' && { choice: action.choice }), panel: watch?.snapshot.turnControls?.rewind?.stage, busy: this.sending || this.turnBusy });
    if (!watch || watch.workspace.id !== workspaceId || watch.sessionId !== sessionId || watch.failures ||
        watch.snapshot.paneId !== pane || watch.snapshot.panePid !== pid) throw new Error(t('controller.sessionOrTerminalChanged'));
    if (!action || typeof action !== 'object') throw new Error(t('controller.invalidTurnAction'));
    // Showing or hiding Lectern's side panel needs no input (closing Claude Code's waits for its turn).
    if (action.kind === 'btwOpen' || action.kind === 'btwClose') return this.btwAction(watch, pane, pid, action);
    if (this.sending || this.trustOperation || this.settingOperation || watch.snapshot.terminalControl || watch.snapshot.directoryTrust || pendingQuestion(watch)) throw new Error(t('controller.nativeInputBusyWait'));
    if (action.kind === 'btw' || action.kind === 'btwFork' || action.kind === 'btwClear') return this.btwAction(watch, pane, pid, action);
    // Claude Code's /btw panel holds its input box while it answers; a stop closes it first.
    if (action.kind !== 'stop' && btwPending(this.btwMemory.get(this.recoveryKey(watch.workspace, sessionId)))) throw new Error(t('controller.btwAnswering', agentWords(watch.workspace.agent)));
    if ('text' in action) await this.assertSendable(workspaceId, action.text);
    const turnKey = this.recoveryKey(watch.workspace, sessionId);
    const currentMemory = this.turnMemory.get(turnKey);
    const memory: TurnMemory = currentMemory?.pane === pane && currentMemory.pid === pid ? currentMemory : {pane,pid};
    const menu = watch.snapshot.turnControls?.rewind;
    // A close only needs the panel open; the other choices are bound to the list they were made on.
    if ('signature' in action && (!memory.pickerOpen || action.kind !== 'cancelRewind' && menu?.signature !== action.signature)) throw new Error(t('controller.rewindMenuUpdated'));
    if (action.kind === 'sendRestored' && (!watch.snapshot.turnControls?.restoredDraft || watch.snapshot.turnControls.restoredDraft !== action.original)) throw new Error(t('controller.nativeDraftChanged'));
    // Claude Code's rewind is checked against its records below (a native turn action); another CLI rewinds by prompts.
    if (cliOf(watch.workspace) !== 'claude' && action.kind === 'rewindTo') return this.promptRewind(watch, sessionId, pane, pid, action.uuid, turnKey);
    this.sending = this.turnBusy = true;
    this.settingRevision++;
    // The prompt a stop is about, as Lectern knows it before the key.
    const stopping = action.kind === 'stop' ? watch.display.stoppedPrompt() : undefined;
    // Taking the queue back: Claude Code's box is read against its queue as the records say, and that text handed back.
    const native: NativeTurnAction = action.kind === 'withdrawQueue' ? { kind: 'withdrawQueue', expected: watch.display.queuedOriginals() } : action;
    try {
      let selectedUuid: string | undefined, target: RewindTarget | undefined, result: Awaited<ReturnType<Backend['turnAction']>>;
      for (let attempt = 1; ; attempt++) {
        let assertCurrent: (() => void) | undefined;
        const instance = watch.rewindInstance;
        if (action.kind === 'rewindTo' || action.kind === 'checkpoint' || action.kind === 'restore') {
          // Claude Code's list: the prompts, and the local commands it lists between them (rewindPoints),
          // counted from its bottom. The rows from the chosen prompt down are all a rewind needs, and the
          // pages read so far have them: reading a long history back to its start took seconds and froze
          // the chat. Only a row in the panel above what was read reads it all first.
          let partial = !!watch.older, branch = watch.display.rewindPoints();
          const pick = () => action.kind === 'rewindTo' ? action.uuid : action.kind === 'restore' ? memory.checkpointUuid
            : menu && branch && Number.isInteger(action.index) ? branch[(menu.before ?? 0) + action.index!
              - (partial ? (menu.before ?? 0) + menu.rows.length + (menu.after ?? 0) - 1 - branch.length : 0)]?.uuid : undefined;
          selectedUuid = pick();
          if (partial && (!branch || !selectedUuid || !branch.some(point => point.uuid === selectedUuid))) {
            await this.loadRewindHistory(watch);
            partial = false; branch = watch.display.rewindPoints(); selectedUuid = pick();
          }
          const index = branch?.findIndex(point => point.uuid === selectedUuid) ?? -1;
          if (!branch || !selectedUuid || index < 0 || branch.filter(point => point.uuid === selectedUuid).length !== 1 || watch.display.historyIncomplete)
            throw new Error(t('controller.rewindTargetUnverified'));
          const known = branch;
          const chosen = target = { index, prompts: known.map(point => point.text), ...(partial && { partial: true }),
            ...(watch.display.rewindTipUnanswered() && { withdrawable: true }) };
          const position = watch.snapshot.transcriptPosition;
          assertCurrent = () => {
            if (this.watch !== watch || watch.failures || watch.rewindInstance !== instance || watch.snapshot.paneId !== pane || watch.snapshot.panePid !== pid ||
                (position && (position.inode !== watch.snapshot.transcriptPosition?.inode || position.offset !== watch.snapshot.transcriptPosition?.offset) &&
                  JSON.stringify(watch.display.rewindPoints()?.slice(-known.length)) !== JSON.stringify(known)))
              throw new Error(t('controller.rewindBranchChanged'));
          };
          assertCurrent();
          if (action.kind === 'checkpoint' && menu) checkpointPosition(menu, chosen);
        }
        if (action.kind === 'openRewind' || action.kind === 'rewindTo') { memory.pickerOpen = true; memory.checkpointUuid = undefined; this.turnMemory.set(turnKey,memory); }
        try {
          if (action.kind === 'stop') await this.closeBtwForInput(watch, pane, pid);
          result = await this.backend.turnAction(watch.workspace,sessionId,pane,pid,native,target,assertCurrent,watch.snapshot.transcriptPosition, target ? instance : undefined);
          break;
        } catch (error) {
          // Claude Code wrote to the transcript after the message was chosen (a rename's records
          // some 250 ms after its title, say), and the terminal is back as it was: nothing was
          // rewound. Read the transcript again and choose the same message once more.
          if (action.kind !== 'rewindTo' || attempt > 1 || !(error instanceof RewindRecordChanged) || this.watch !== watch) throw error;
          diagnostic.event('controller.rewind.reread', { watchId: watch.id, sessionId });
          await new Promise(resolve => setTimeout(resolve, 250));
          await this.refresh(workspaceId, sessionId);
          if (this.watch !== watch) throw error;
        }
      }
      if (action.kind === 'checkpoint' || action.kind === 'rewindTo') memory.checkpointUuid = selectedUuid;
      if (action.kind === 'stop') {
        watch.compactSamples.interrupt();
        // Nothing answered yet: Claude Code put the prompt back into its box and out of the conversation.
        const back = !!stopping && result?.restoredDraft !== undefined && boxHolds({ text: result.restoredDraft, partial: result.partial }, stopping.text);
        if (back) {
          const uuid = watch.display.takeBack(stopping!);
          this.turnMemory.set(turnKey, { pane, pid, restoredDraft: stopping!.text, stopped: { ...stopping!, uuid: uuid ?? stopping!.uuid, at: Date.now() } });
        } else {
          watch.display.markStopped();
          // Kept, or not put back yet: a slow repaint can still put it back (not with a placeholder typed).
          if (stopping && !action.keepPrompt) this.turnMemory.set(turnKey, { pane, pid, stopped: { ...stopping, at: Date.now() } });
        }
        diagnostic.event('controller.interrupt', { watchId: watch.id, sessionId, reason: 'turn-stop', key: 'Escape', takenBack: back, keepPrompt: action.keepPrompt === true });
        this.publishStop(watch, back ? stopping!.text : undefined);
        // Codex CLI puts the queue back into its box on a stop: Lectern took it from there for its own box.
        return { takenBack: back, ...(result?.withdrawn !== undefined && { withdrawn: result.withdrawn }) };
      }
      if (action.kind === 'withdrawQueue') {
        diagnostic.event('controller.queue.withdrawn', { watchId: watch.id, sessionId, length: result?.withdrawn?.length, alreadySent: result?.alreadySent === true });
        return { ...(result?.withdrawn !== undefined && { withdrawn: result.withdrawn }), ...(result?.alreadySent && { alreadySent: true }) };
      }
      if (action.kind === 'restore') {
        const choice = action.choice ?? 'Restore conversation', prompt = target?.prompts[target.index];
        if (choice === 'Restore code and conversation' || choice === 'Restore conversation') {
          // The prompt is back in the box (wrapped there, or only its end shown): Lectern's box gets its text.
          if (!result?.restoredDraft || prompt === undefined || !boxHolds({ text: result.restoredDraft, partial: result.partial }, prompt))
            throw new Error(t('controller.restoreDraftUnchecked'));
          const uuid = watch.display.confirmNativeRewind(prompt, memory.checkpointUuid);
          this.turnMemory.set(turnKey, { pane, pid, restoredDraft: prompt, restoredUuid: uuid });
        } else if (choice === 'Summarize from here' && prompt !== undefined) {
          // The prompt comes back once the summary is written; its records bring the summary itself.
          this.turnMemory.set(turnKey, { pane, pid, awaitDraft: { text: prompt, at: Date.now() } });
        } else if (choice !== 'Never mind') this.turnMemory.delete(turnKey);
        diagnostic.event('controller.rewind.choice', { watchId: watch.id, sessionId, choice, context: !!action.context?.trim() });
      } else if (result?.restoredDraft) {
        const draft = result.restoredDraft;
        const uuid = watch.display.confirmNativeRewind(draft);
        this.turnMemory.set(turnKey,{pane,pid,restoredDraft:draft,restoredUuid:uuid});
      }
      if (action.kind === 'sendRestored') this.turnMemory.delete(turnKey);
    } finally {
      this.sending = this.turnBusy = false;
      this.settingRevision++;
      if (this.watch === watch) this.schedulePoll(watch,0,true);
    }
  }
  /** A poll's look at the /btw side question waited for (btw-memory.ts); its answer is read off once shown. */
  private observeBtwFrame(watch: Watch, pane: string, pid: number, panel: BtwPanel | undefined, overlap: boolean) {
    const key = this.recoveryKey(watch.workspace, watch.sessionId);
    // Lectern's own steps, a frame from before one, or the terminal taken over: only show what is known.
    const quiet = overlap || this.sending || !!watch.snapshot.terminalControl;
    const memory = btwFor(this.btwMemory, key, pane, pid, !quiet && !!panel);
    if (!memory) return;
    if (!quiet) {
      const { exchange, next } = observeBtw(memory, panel);
      if (exchange && next === 'read') void this.readBtwAnswer(watch, memory, exchange);
    }
    return btwState(memory);
  }
  private async readBtwAnswer(watch: Watch, memory: BtwMemory, exchange: BtwExchange) {
    memory.reading = true;
    this.sending = this.turnBusy = true;
    this.settingRevision++;
    try {
      const read = await this.backend.btwStep(watch.workspace, watch.sessionId, memory.pane, memory.pid, { kind: 'read', question: exchange.question });
      if (read.lines) Object.assign(exchange, { status: 'done', answer: read.lines, native: true });
      else if (read.gone) exchange.status = 'cancelled';
      diagnostic.event('controller.btw.read', { watchId: watch.id, sessionId: watch.sessionId, lines: read.lines?.length, gone: read.gone, answering: read.answering });
    } catch (error) {
      memory.failures = (memory.failures ?? 0) + 1;
      diagnostic.event('controller.btw.readFailed', { watchId: watch.id, sessionId: watch.sessionId, failures: memory.failures, error: errorDetails(error) }, 'warn');
      if (memory.failures >= 3) {
        Object.assign(exchange, { status: 'failed', error: error instanceof Error ? error.message : String(error) });
        await this.backend.btwStep(watch.workspace, watch.sessionId, memory.pane, memory.pid, { kind: 'close' }).catch(() => {});
      }
    } finally {
      memory.reading = false;
      this.sending = this.turnBusy = false;
      this.settingRevision++;
      this.publishBtw(watch, memory);
    }
  }
  private publishBtw(watch: Watch, memory: BtwMemory | undefined) {
    if (this.watch !== watch) return;
    watch.snapshot = { ...watch.snapshot, btw: btwState(memory) };
    this.publish(watch, 'btw');
    this.schedulePoll(watch, 0, true);
  }
  /** Claude Code's /btw panel still answers in place of the input box: it closes first (dropping that answer). */
  private async closeBtwForInput(watch: Watch, pane: string, pid: number) {
    const memory = btwFor(this.btwMemory, this.recoveryKey(watch.workspace, watch.sessionId), pane, pid, false);
    const pending = btwPending(memory);
    if (!memory || !pending) return;
    await this.backend.btwStep(watch.workspace, watch.sessionId, pane, pid, { kind: 'close' });
    pending.status = 'cancelled';
    if (this.watch === watch) watch.snapshot = { ...watch.snapshot, btw: btwState(memory) };
    diagnostic.event('controller.btw.closedForInput', { watchId: watch.id, sessionId: watch.sessionId });
  }
  /** The /btw actions (TurnAction): ask, show or close the panel, fork the newest answer, clear the earlier ones. */
  private async btwAction(watch: Watch, pane: string, pid: number, action: Extract<TurnAction, { kind: 'btw' | 'btwOpen' | 'btwClose' | 'btwFork' | 'btwClear' }>) {
    const memory = btwFor(this.btwMemory, this.recoveryKey(watch.workspace, watch.sessionId), pane, pid, action.kind === 'btw');
    const pending = btwPending(memory);
    if (action.kind === 'btwOpen' || action.kind === 'btwClose') {
      if (!memory) return;
      memory.open = action.kind === 'btwOpen';
      // Closed while still answering: cancel an in-flight agy/codex askBtw, or close Claude Code's panel.
      if (action.kind === 'btwClose' && memory.abort) {
        memory.abort.abort();
      } else if (action.kind === 'btwClose' && pending?.status === 'answering' && !memory.reading && !this.sending) {
        this.sending = this.turnBusy = true;
        try { await this.closeBtwForInput(watch, pane, pid); }
        finally { this.sending = this.turnBusy = false; }
      }
      this.publishBtw(watch, memory);
      return;
    }
    if (this.sending || memory?.reading) throw new Error(t('controller.nativeInputBusyWait'));
    if (pending) throw new Error(t('controller.btwAnswering', agentWords(watch.workspace.agent)));
    let exchange = memory?.exchanges.at(-1);
    if (action.kind === 'btw' && typeof action.question !== 'string') throw new Error(t('controller.invalidTurnAction'));
    const question = action.kind === 'btw' ? action.question.replace(/\s+/gu, ' ').trim() : exchange?.question;
    if (action.kind === 'btw' && !question) throw new Error(t('controller.btwEmpty'));
    if (action.kind !== 'btw' && (!exchange || exchange.status !== 'done' || !exchange.native || exchange.forked)) throw new Error(t('controller.btwNoAnswer'));
    if (action.kind === 'btw') exchange = addBtw(memory!, question!, 'asking');
    else memory!.busy = action.kind === 'btwFork' ? 'fork' : 'clear';
    this.publishBtw(watch, memory);
    this.sending = this.turnBusy = true;
    this.settingRevision++;
    try {
      const restored = watch.snapshot.turnControls?.restoredDraft;
      if (cliOf(watch.workspace) !== 'claude') {
        // Another CLI (agy / codex) answers in one request; wire an AbortController so btwClose cancels it.
        if (action.kind !== 'btw') throw new Error(t('backend.notSupported', agentWords(watch.workspace.agent)));
        const abort = new AbortController();
        memory!.abort = abort;
        Object.assign(exchange!, { status: 'answering' });
        this.publishBtw(watch, memory);
        try {
          const answer = await this.backend.askBtw(watch.workspace, watch.sessionId, pane, pid, question!, abort.signal);
          Object.assign(exchange!, { status: 'done', answer: answer.map(text => ({ indent: /^ */u.exec(text)![0].length, runs: [{ text: text.trimStart() }] })) });
          diagnostic.event('controller.btw.step', { watchId: watch.id, sessionId: watch.sessionId, kind: action.kind, agy: true });
          return;
        } finally {
          if (memory!.abort === abort) memory!.abort = undefined;
        }
      }
      await this.backend.btwStep(watch.workspace, watch.sessionId, pane, pid, action.kind === 'btw' ? { kind: 'ask', question: question!, ...(restored !== undefined && { restored }) }
        : { kind: action.kind === 'btwFork' ? 'fork' : 'clear', question: question! });
      // The prompt put back is gone from Claude Code's box (Lectern's box had the question instead).
      if (action.kind === 'btw' && restored !== undefined) this.turnMemory.delete(this.recoveryKey(watch.workspace, watch.sessionId));
      if (action.kind === 'btw') Object.assign(exchange!, { status: 'answering', native: true });
      else if (action.kind === 'btwFork') { exchange!.forked = true; memory!.open = false; }
      else memory!.exchanges = [exchange!];
      diagnostic.event('controller.btw.step', { watchId: watch.id, sessionId: watch.sessionId, kind: action.kind });
    } catch (error) {
      if (action.kind !== 'btw') throw error;
      if (error instanceof Error && error.message === t('composer.btwCancelled')) {
        Object.assign(exchange!, { status: 'cancelled', error: undefined });
      } else {
        Object.assign(exchange!, { status: 'failed', error: error instanceof Error ? error.message : String(error) });
      }
      diagnostic.event('controller.btw.askFailed', { watchId: watch.id, sessionId: watch.sessionId, error: errorDetails(error) }, 'warn');
    } finally {
      memory!.busy = undefined;
      this.sending = this.turnBusy = false;
      this.settingRevision++;
      this.publishBtw(watch, memory);
    }
  }
  /** Native slash commands by allow-list; installed skills and commands pass. */
  private async assertSendable(workspaceId: string, text: unknown) {
    if (typeof text !== 'string') return;
    const workspace = this.store.get(workspaceId), kind = cliOf(workspace);
    // Each CLI's own commands (shared/cli-commands.ts); a name that must be one of the machine's skills is checked.
    const name = sendableCommand(kind, text);
    if (!name) return;
    let installed = false;
    try { installed = await this.backend.completions.isInstalled(workspace, name); }
    catch { throw new Error(t(SKILL_REFUSALS[kind].unverified, { name })); }
    if (!installed) throw new Error(t(SKILL_REFUSALS[kind].missing, { name }));
  }
  async sendMessage(workspaceId: string, sessionId: string, text: string): Promise<void> {
    if (this.watch?.snapshot.terminalControl) throw new Error(t('controller.endTakeoverFirst'));
    await this.assertSendable(workspaceId, text);
    if (pendingQuestion(this.watch)) throw new Error(t('controller.answerQuestionFirst'));
    if (this.sending) throw new Error(t('controller.previousInputSending'));
    const watch = this.watch;
    if (watch?.workspace.id === workspaceId && watch.sessionId === sessionId && btwPending(this.btwMemory.get(this.recoveryKey(watch.workspace, sessionId))))
      throw new Error(t('controller.btwAnswering', agentWords(watch.workspace.agent)));
    if (watch?.workspace.id === workspaceId && watch.sessionId === sessionId &&
        (watch.snapshot.turnControls?.rewind || watch.snapshot.turnControls?.restoredDraft || watch.snapshot.turnControls?.draftOccupied)) {
      throw new Error(t('controller.nativeComposerEditing'));
    }
    const recovering = watch?.workspace.id === workspaceId && watch.sessionId === sessionId && watch.snapshot.status === 'error';
    if (recovering && (!watch.snapshot.nativeInputReady || watch.snapshot.navigationStatus !== 'error' || !watch.snapshot.paneId)) {
      throw new Error(t('controller.errorPageNotReady'));
    }
    this.sending = true;
    const beforeUser = watch?.display.getMessages().filter(m => m.role === 'user').at(-1)?.id;
    const terminalResponse = watch?.snapshot.status === 'waiting';
    return diagnostic.operation('controller.send', { workspaceId, sessionId, watchId: watch?.id }, async () => {
    const inputCaptureId = diagnostic.capture('input', text, { terminalResponse });
    diagnostic.event('controller.input', { inputCaptureId, text: summarize(text), terminalResponse });
    try {
      const target = this.store.get(workspaceId);
      if (watch?.workspace.id === workspaceId && watch.sessionId === sessionId) watch.compactSamples.interrupt();
      // Typed native commands can change the selection outside the GUI pickers.
      // Evict before input so quitting between Enter and the next poll is safe.
      if (typeof text === 'string' && /^\/(?:model|effort|config|settings|resume|clear)(?:\s|$)/i.test(text.trimStart())) {
        this.settingsCache.observe(sessionSettingsTarget(target), sessionId, undefined, false);
        if (watch?.workspace.id === workspaceId && watch.sessionId === sessionId) {
          watch.settingsHandle = undefined;
          this.settingRevision++;
          watch.snapshot = { ...watch.snapshot, statusLine: undefined, settings: undefined };
        }
      }
      await this.backend.sendMessage(target, sessionId, text, recovering ? watch.snapshot.paneId : undefined);
      // Only reflect a successful transport. Failed SSH commands are never replayed automatically.
      if (!terminalResponse && watch && this.watch === watch && watch.workspace.id === workspaceId && watch.sessionId === sessionId) {
        // /goal: a clear (or a setting Claude Code refuses) starts no turn, and a setting shows at
        // once as the goal pill; its "/goal <condition>" bubble comes with Claude's first answer.
        // Another CLI's own (Codex CLI's /clear, /stop…: CliCommands.promptless) neither.
        const nativeCommand = /^\/(compact|rename|goal)(?:\s|$)/.exec(text.trimStart())
          ?? (CLI_COMMANDS[cliOf(target)].promptless?.(text) ? [text, cliOf(target)] : null);
        if (nativeCommand) {
          // Local command feedback cannot acknowledge an optimistic chat turn.
          diagnostic.event('controller.optimistic_user.skipped', { reason: 'native-' + nativeCommand[1], inputCaptureId });
          if (watch.snapshot.promptSuggestion) {
            watch.snapshot = { ...watch.snapshot, promptSuggestion: undefined };
            this.publish(watch, 'send');
          }
          if (this.timer) this.schedulePoll(watch, 0, true);
          return;
        }
        if (watch.manualRecovery) {
          watch.manualRecovery = false; this.manualRecoveries.delete(this.recoveryKey(watch.workspace, watch.sessionId)); this.settingRevision++;
        }
        const afterUser = watch.display.getMessages().filter(m => m.role === 'user').at(-1);
        if (!(afterUser && afterUser.id !== beforeUser && samePrompt(text, afterUser.text))) {
          watch.display.optimisticUser(text);
          diagnostic.event('controller.optimistic_user', { inputCaptureId, text: summarize(text) });
        } else diagnostic.event('controller.optimistic_user.skipped', { reason: 'canonical-user-already-arrived', userId: afterUser.id, inputCaptureId });
        watch.snapshot = { ...watch.snapshot, messages: watch.display.getMessages(), status: 'working', promptSuggestion: undefined, turnProgress: undefined, error: undefined };
        this.publish(watch, 'send');
        if (this.timer) this.schedulePoll(watch, 0);
      } else diagnostic.event('controller.optimistic_user.skipped', { reason: terminalResponse ? 'terminal-response' : 'watch-changed', inputCaptureId });
    } finally { this.sending = false; }
    });
  }
  async sendKey(workspaceId: string, sessionId: string, key: TerminalKey) {
    if (pendingQuestion(this.watch)) throw new Error(t('controller.useQuestionCard'));
    if (this.watch?.snapshot.terminalControl) throw new Error(t('controller.takeoverFocusTerminal'));
    const words = agentWords(this.store.get(workspaceId).agent);
    if (this.settingOperation || this.trustOperation) throw new Error(t('controller.settingOrTrustBusy', words));
    if (this.sending || this.turnBusy) throw new Error(t('controller.nativeInputOperating', words));
    return diagnostic.operation('controller.key', { workspaceId, sessionId, watchId: this.watch?.id, key }, async () => {
    await this.backend.sendKey(this.store.get(workspaceId), sessionId, key);
    const watch = this.watch;
    if ((key === 'Escape' || key === 'C-c') && watch?.workspace.id === workspaceId && watch.sessionId === sessionId) {
      watch.display.markInterrupted();
      watch.compactSamples.interrupt();
      diagnostic.event('controller.interrupt', { watchId: watch.id, reason: 'explicit-key', key });
      watch.snapshot = { ...watch.snapshot, turnProgress: undefined, messages: watch.display.getMessages(), status: watch.display.status, notice: noticeOf(watch) };
      this.publish(watch, 'key');
    }
    });
  }
  private pickerMayStillBeVisible(watch: Watch): boolean {
    return !watch.failures && !!watch.snapshot.paneId && (watch.snapshot.status === 'waiting' || watch.snapshot.navigationStatus === 'waiting');
  }
  private async withSessionSetting<T>(workspaceId: string, sessionId: string, action: () => Promise<T>): Promise<T> {
    const watch = this.watch;
    if (watch?.snapshot.terminalControl) throw new Error(t('controller.endTakeoverFirst'));
    if (this.sending) throw new Error(t('controller.previousInputOrSetting'));
    const canRecoverNativeError = watch?.snapshot.status === 'error' && watch.snapshot.navigationStatus === 'error';
    if (!watch || watch.workspace.id !== workspaceId || watch.sessionId !== sessionId || !watch.snapshot.paneId || (watch.snapshot.status !== 'idle' && !canRecoverNativeError)) {
      throw new Error(t('controller.needIdleConnected', agentWords(watch?.workspace.agent)));
    }
    this.sending = true;
    let finish!: () => void;
    const finished = new Promise<void>(resolve => { finish = resolve; });
    this.settingOperation = { workspaceId, sessionId, finished };
    this.settingRevision++;
    watch.snapshot = { ...watch.snapshot, settingBusy: true };
    this.publish(watch, 'settings-start');
    // A read of the machine's lists waits for this switch to end (ModelCatalogs.hold).
    const release = this.catalogs.hold();
    return diagnostic.operation('controller.settings', { workspaceId, sessionId, watchId: watch.id }, async () => {
      try { return await action(); }
      finally {
        release();
        this.sending = false;
        this.settingOperation = undefined;
        finish();
        this.settingRevision++;
        if (this.watch === watch) {
          watch.snapshot = { ...watch.snapshot, settingBusy: false };
          this.publish(watch, 'settings-end');
          if (this.timer && this.pickerMayStillBeVisible(watch)) this.schedulePoll(watch, 0, true);
        } else if (this.watch?.snapshot.settingBusy) {
          this.watch.snapshot = { ...this.watch.snapshot, settingBusy: false };
          this.publish(this.watch, 'settings-end');
        }
      }
    });
  }
  private hydrateSettings(watch: Watch): void {
    if (this.watch !== watch || !watch.settingsHandle) return;
    watch.snapshot = { ...watch.snapshot, settings: this.settingsCache.state(watch.settingsHandle, this.catalogs.get(watch.workspace, this.followCatalog(watch)), watch.snapshot.statusLine) };
    this.publish(watch, 'settings-cache');
  }
  async getSessionSetting(workspaceId: string, sessionId: string, kind: SessionSettingKind): Promise<SessionSettingSnapshot> {
    const watch = this.watch, handle = watch?.settingsHandle;
    if (!watch || !handle || watch.workspace.id !== workspaceId || watch.sessionId !== sessionId)
      throw new Error(t('controller.reopenMenu'));
    // An explicit open means this renderer still needs a snapshot. It may
    // have missed the original warmup publication while attaching its view.
    const alreadyPublished = watch.snapshot.settings?.menus[kind]?.token;
    await this.catalogs.read(watch.workspace, this.settingsFile(watch));
    if (this.watch !== watch || watch.settingsHandle !== handle) throw new Error(t('controller.reopenMenu'));
    const settings = this.settingsCache.state(handle, this.catalogs.get(watch.workspace, this.settingsFile(watch)), watch.snapshot.statusLine);
    const menu = settings?.menus[kind];
    if (!menu) throw new Error(t('controller.reopenMenu'));
    if (alreadyPublished === menu.token || watch.snapshot.settings?.menus[kind]?.token !== menu.token) {
      watch.snapshot = { ...watch.snapshot, settings };
      this.publish(watch, 'settings-cache');
    }
    return menu;
  }
  async setSessionSetting(workspaceId: string, sessionId: string, token: string, optionId: string, mode: SettingSwitchMode = 'inline') {
    const watch = this.watch, handle = watch?.settingsHandle;
    // A gateway effort restarts Antigravity CLI: say what it waits for, in its own words.
    const restart = watch?.workspace.id === workspaceId && watch.sessionId === sessionId && watch.snapshot.settings?.menus.effort;
    if (restart && restart.relaunch && restart.token === token && (watch!.snapshot.status !== 'idle' || !watch!.snapshot.settingsInputReady))
      throw new Error(t('agy.relaunchBusy'));
    return this.withSessionSetting(workspaceId, sessionId, async () => {
      if (!watch || !handle || watch.failures || watch.snapshot.directoryTrust || !watch.snapshot.settingsInputReady)
        throw new Error(t('controller.confirmIdleEmpty'));
      const catalog = this.catalogs.get(watch.workspace, this.settingsFile(watch));
      const menus = this.settingsCache.state(handle, catalog, watch.snapshot.statusLine)?.menus;
      const menu = Object.values(menus ?? {}).find(item => item.token === token);
      const index = menu?.options.findIndex(option => option.id === optionId && !option.disabled) ?? -1;
      const list = catalog?.catalog;
      if (!list || !menu || index < 0) throw new Error(t('controller.nativeMenuChanged'));
      if (menu.kind === 'effort' && menu.relaunch) return this.relaunchAgy(watch, handle, menu, menu.options[index].label);

      // A GUI menu survives idle time. The short-lived native write ticket is
      // issued locally only when the user selects a choice, then consumed once.
      // The rows are this menu's rows in order, with the values Claude takes.
      const rows = menu.kind === 'model'
        ? list.models.map(row => ({ label: row.label, description: row.description, value: row.value }))
        : menu.options.map(option => ({ label: option.label, value: option.label }));
      const bound = this.backend.bindSettingChoices(watch.workspace, sessionId, handle.paneId, { kind: menu.kind, command: menu.command, complete: true, options: rows });
      const chosen = bound.options[index];
      if (!chosen || chosen.disabled || chosen.label !== menu.options[index].label) throw new Error(t('controller.choiceAmbiguous'));
      this.settingsCache.invalidateSelection(handle, menu.kind);
      try {
        const result = await this.backend.setSessionSetting(watch.workspace, sessionId, bound.token, chosen.id,
          { panePid: handle.panePid, instanceId: handle.instanceId }, mode);
        if (result.kind !== menu.kind || !this.settingsCache.rememberApplied(handle, result)) throw new Error(t('controller.processChangedConfirm'));
        // Claude Code saves a one-step model switch and every effort switch as the default of new
        // sessions: the machine's lists say what a new chat starts with.
        this.catalogs.refreshMachineSoon(watch.workspace);
        // An Antigravity CLI gateway conversation resumes on the model it switched to (at that model's own level).
        if (menu.kind === 'model' && watch.agyLaunch?.gateway) await this.backend.saveLaunchChoices?.(watch.workspace, sessionId, { model: rows[index].value });
        // Reproject the verified acknowledgement so even a caller reusing the
        // returned menu gets the current GUI handles, never the native ticket.
        return this.settingsCache.state(handle, catalog, this.watch === watch ? watch.snapshot.statusLine : undefined)!.menus[menu.kind]!;
      } finally { this.hydrateSettings(watch); }
    });
  }
  /** Antigravity CLI through an enterprise model gateway can't change the effort mid-conversation: once it is idle
   * with nothing running in the background, Lectern restarts it on the same conversation, model, full access and
   * settings file at the new level (agy/backend.ts relaunch); the transcript read goes on. */
  private async relaunchAgy(watch: Watch, handle: SessionSettingsHandle, menu: SessionSettingSnapshot, level: string): Promise<SessionSettingSnapshot> {
    const launch = watch.agyLaunch, work = watch.snapshot.backgroundWork, catalog = this.catalogs.get(watch.workspace, this.settingsFile(watch))?.catalog;
    if (!launch?.gateway || !isEffortLevel(level) || handle.panePid === undefined || !catalog) throw new Error(t('controller.nativeMenuChanged'));
    if (watch.snapshot.turnControls?.queued.length || work && (work.shells || work.agents || work.monitors || work.workflows || work.schedules || work.unknownShells))
      throw new Error(t('agy.relaunchBusy'));
    const index = currentModelIndex(catalog, undefined, watch.snapshot.statusLine);
    const model = index !== undefined ? catalog.models[index].value : launch.model;
    const choices: LaunchChoices = { ...(model && { model }), effort: level };
    diagnostic.event('controller.agy.relaunch', { watchId: watch.id, sessionId: watch.sessionId, model, effort: level, bypass: launch.bypass });
    await this.backend.relaunchSession(watch.workspace, watch.sessionId, handle.paneId, handle.panePid, choices, launch.bypass);
    // The old process's menus are done with; the read below binds the new one's.
    this.settingsCache.invalidate(handle);
    if (watch.settingsHandle === handle) watch.settingsHandle = undefined;
    await this.backend.saveLaunchChoices?.(watch.workspace, watch.sessionId, choices);
    if (this.watch === watch) await this.refresh(watch.workspace.id, watch.sessionId).catch(error => diagnostic.event('controller.agy.relaunch.read_failed', { error: errorDetails(error) }, 'warn'));
    const next = watch.settingsHandle && this.settingsCache.state(watch.settingsHandle, this.catalogs.get(watch.workspace, this.settingsFile(watch)), watch.snapshot.statusLine)?.menus.effort;
    return next ?? { ...menu, options: menu.options.map(option => ({ ...option, current: option.label === level })), currentOptionId: menu.options.find(option => option.label === level)?.id };
  }
  setUltracode(workspaceId: string, sessionId: string, on: boolean) {
    const watch = this.watch, handle = watch?.settingsHandle;
    return this.withSessionSetting(workspaceId, sessionId, async () => {
      if (!watch || !handle || watch.failures || watch.snapshot.directoryTrust || !watch.snapshot.settingsInputReady)
        throw new Error(t('controller.confirmIdleEmpty'));
      try {
        const result = await this.backend.setUltracode(watch.workspace, sessionId, on, { panePid: handle.panePid, instanceId: handle.instanceId });
        this.settingsCache.rememberUltracode(handle, result.ultracode);
        return result.ultracode;
      } finally { this.hydrateSettings(watch); }
    });
  }
  getDirectoryTrust(workspaceId: string, sessionId: string) {
    return this.backend.getDirectoryTrust(this.store.get(workspaceId), sessionId);
  }
  async respondDirectoryTrust(workspaceId: string, sessionId: string, token: string, decision: DirectoryTrustDecision) {
    const watch = this.watch;
    if (watch?.snapshot.terminalControl) throw new Error(t('controller.takeoverUseNative'));
    if (this.sending) throw new Error(t('controller.previousInputOrNative'));
    if (!watch || watch.workspace.id !== workspaceId || watch.sessionId !== sessionId || watch.snapshot.status !== 'waiting'
      || watch.snapshot.directoryTrust?.token !== token || !watch.snapshot.paneId) {
      throw new Error(t('controller.trustPromptChanged'));
    }
    this.sending = true;
    this.trustOperation = { workspaceId, sessionId };
    this.settingRevision++;
    watch.snapshot = { ...watch.snapshot, trustBusy: true };
    this.publish(watch, 'trust-start');
    let completed = false;
    return diagnostic.operation('controller.directory_trust', { workspaceId, sessionId, watchId: watch.id, decision }, async () => {
      try {
        const result = await this.backend.respondDirectoryTrust(this.store.get(workspaceId), sessionId, token, decision);
        completed = true;
        if (decision === 'exit' && this.watch === watch) this.unwatchSession();
        return result;
      } finally {
        this.sending = false;
        this.trustOperation = undefined;
        this.settingRevision++;
        if (this.watch === watch) {
          watch.snapshot = { ...watch.snapshot, trustBusy: false, directoryTrust: completed ? undefined : watch.snapshot.directoryTrust };
          this.publish(watch, 'trust-end');
        }
      }
    });
  }
  private recoveryKey(workspace: Workspace, sessionId: string): string {
    return JSON.stringify([sessionSettingsTarget(workspace), sessionId]);
  }
  /** Typing goes straight to tmux over one persistent shell; frames come back on it. */
  private async openTerminalLink(watch: Watch, control: TerminalControl) {
    const pid = watch.snapshot.panePid;
    if (!pid) return;
    try {
      const link = await this.backend.openTerminalLink(watch.workspace, control.paneId, pid, {
        onFrame: frame => {
          if (this.watch !== watch || watch.terminalLink !== link || watch.snapshot.terminalControl?.token !== control.token) return;
          watch.snapshot = { ...watch.snapshot, terminalFrame: frame };
          this.emit('terminal-frame', { workspaceId: watch.workspace.id, sessionId: watch.sessionId, frame });
        },
        onClosed: reason => {
          if (watch.terminalLink !== link) return;
          watch.terminalLink = undefined;
          // A changed pane ends the takeover; anything else falls back to per-command input.
          if (reason === 'pane' && this.watch === watch && watch.snapshot.terminalControl?.token === control.token) {
            this.revokeTerminalControl(watch, 'link-pane-changed');
            this.publish(watch, 'terminal-input-failed');
          }
          if (this.watch === watch && watch.terminalVisible) {
            if (this.polling) this.pollSoon = this.pollSoonFresh = true;
            else this.schedulePoll(watch, 0, true);
          }
        },
      });
      if (this.watch !== watch || watch.snapshot.terminalControl?.token !== control.token) { link.close(); return; }
      watch.terminalLink = link;
    } catch (error) {
      diagnostic.event('controller.terminal_link.unavailable', { watchId: watch.id, error: errorDetails(error) }, 'warn');
    }
  }
  private revokeTerminalControl(watch: Watch, reason: string): void {
    const link = watch.terminalLink;
    watch.terminalLink = undefined;
    link?.close();
    const control = watch.snapshot.terminalControl;
    if (!control) return;
    this.settingRevision++;
    if (watch.settingsHandle) {
      this.settingsCache.invalidate(watch.settingsHandle);
      this.executionModes.delete(watch.settingsHandle);
      watch.settingsHandle = undefined;
    }
    watch.snapshot = { ...watch.snapshot, terminalControl: undefined, settings: undefined, statusLine: undefined, executionMode: undefined };
    diagnostic.event('controller.terminal_control.revoked', { watchId: watch.id, workspaceId: watch.workspace.id,
      sessionId: watch.sessionId, paneId: control.paneId, token: control.token, reason });
  }
  async setTerminalControl(workspaceId: string, sessionId: string, enabled: boolean, token?: string): Promise<TerminalControl | undefined> {
    if (typeof enabled !== 'boolean') throw new Error(t('controller.invalidTakeover'));
    const watch = this.watch;
    if (!watch || watch.workspace.id !== workspaceId || watch.sessionId !== sessionId) throw new Error(t('controller.takeoverSwitched'));
    if (this.sending || this.settingOperation || this.trustOperation) throw new Error(t('controller.previousInputOrNative'));
    if (!enabled) {
      if (!token || token !== watch.snapshot.terminalControl?.token) throw new Error(t('controller.takeoverExpired'));
      this.revokeTerminalControl(watch, 'user-release');
      this.publish(watch, 'terminal-control-end');
      return;
    }
    if (!watch.snapshot.paneId || watch.failures || watch.snapshot.status === 'connecting' || watch.snapshot.status === 'offline') {
      throw new Error(t('controller.needConnectedTerminal', agentWords(watch.workspace.agent)));
    }
    if (watch.snapshot.terminalControl) return watch.snapshot.terminalControl;
    if (watch.terminalVisible === false) throw new Error(t('controller.terminalHidden'));
    const paneId = watch.snapshot.paneId, handle = watch.settingsHandle, epoch = watch.terminalEpoch;
    this.sending = true;
    return diagnostic.operation('controller.terminal_control.acquire', { workspaceId, sessionId, watchId: watch.id, paneId }, async () => {
      try {
        await this.backend.verifyTerminalPane(watch.workspace, sessionId, paneId, handle);
        if (this.watch !== watch || watch.failures || watch.terminalEpoch !== epoch || watch.snapshot.paneId !== paneId || watch.settingsHandle !== handle) throw new Error(t('controller.terminalChangedRetake'));
        // Keep the lifecycle handle so replacement of even a reused tmux pane
        // ID can revoke manual ownership on the first subsequent poll.
        if (watch.settingsHandle) this.settingsCache.invalidateSelection(watch.settingsHandle, 'model');
        const control = { token: randomUUID(), paneId };
        // Keep this turn JSONL-only even after release: unknown native dialogs
        // must not become assistant prose. A new regular chat send clears it, and
        // for another CLI (Codex) also its idle box once released (pollOnce).
        watch.manualRecovery = true;
        this.manualRecoveries.add(this.recoveryKey(watch.workspace, sessionId));
        this.settingRevision++;
        watch.question = undefined;
        watch.permission = undefined;
        watch.snapshot = { ...watch.snapshot, question: undefined, questionBusy: undefined, questionUnconfirmed: undefined, permission: undefined, permissionBusy: undefined, permissionUnconfirmed: undefined, terminalControl: control, statusLine: undefined,
          settings: handle ? this.settingsCache.state(handle, this.catalogs.get(watch.workspace, this.settingsFile(watch)), watch.snapshot.statusLine) : undefined };
        diagnostic.event('controller.terminal_control.acquired', { watchId: watch.id, sessionId, ...control });
        this.publish(watch, 'terminal-control-start');
        void this.openTerminalLink(watch, control);
        return control;
      } finally { this.sending = false; }
    });
  }
  async sendTerminalInput(workspaceId: string, sessionId: string, token: string, input: TerminalInput): Promise<void> {
    const watch = this.watch;
    const control = watch?.snapshot.terminalControl;
    if (!watch || watch.workspace.id !== workspaceId || watch.sessionId !== sessionId || !control || typeof token !== 'string' || token !== control.token) {
      throw new Error(t('controller.takeoverExpiredRetype'));
    }
    const link = watch.terminalLink;
    if (link && !link.closed) {
      // The fast path: validated, written in order, no round trip per key.
      this.backend.validateTerminalInput(input);
      link.send(input);
      return;
    }
    if (this.sending || this.settingOperation || this.trustOperation) throw new Error(t('controller.previousInputOrNative'));
    this.sending = true;
    return diagnostic.operation('controller.terminal_input', { workspaceId, sessionId, watchId: watch.id, token, paneId: control.paneId }, async () => {
      try {
        await this.backend.sendTerminalInput(watch.workspace, sessionId, input, control.paneId, watch.settingsHandle, () => {
          if (this.watch !== watch || watch.snapshot.terminalControl?.token !== token) throw new Error(t('controller.takeoverExpiredStale'));
        });
        // No optimistic user turn: this may be a menu response, slash command,
        // draft edit or tool approval. Only Claude's JSONL establishes a turn.
      } catch (error) {
        this.revokeTerminalControl(watch, 'input-failed');
        if (this.watch === watch) this.publish(watch, 'terminal-input-failed');
        throw error;
      } finally { this.sending = false; }
    });
  }
  async detach() {
    this.unwatchSession();
    if (this.settingOperation) await this.settingOperation.finished;
    this.executionModes = new WeakMap();
    this.removeAllListeners();
  }
  async dispose() {
    await this.detach();
    this.settingsCache.dispose();
    await this.catalogs.dispose();
    await this.backend.dispose();
  }
}

