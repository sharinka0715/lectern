import { readActivityFiles, decodeActivityFiles } from './activity-files';
import { decodeTaskList, taskListFrame } from './native-task-list';
import { nativeTaskPanel, taskRowsStart } from '../core/native-task-screen';
import type { ConversationTask } from '../shared/types';
import type { ActivityReadTarget, ActivitySample } from '../core/session-activity';
import type { JsonRecord } from '../core/jsonl';
import { HistoryIndex } from './history-index';
import { physicalStamp, selectPhysicalHistory } from './physical-history';
import { PhysicalHistoryPages } from './physical-history-pages';
import type { HistoryIndexDiskStore } from './history-index-disk-store';
import { TranscriptPages, decodeFileWindow, liveTranscriptScript, receiptOnFailure, transcriptVersionGuard, type HistoryCursor, type HistoryPage, type LiveCursor } from './transcript-pages';
export type { HistoryCursor, HistoryPage, LiveCursor } from './transcript-pages';
import { WorkspaceArtifacts } from './artifacts';
import { ComposerCompletions } from './composer-completions';
import { EndpointBillingCache } from './endpoint-billing';
import { AccountOps } from './accounts';
import type { EndpointBilling, GitChangesResult, SubagentFile, SubagentListing, SubagentShellListing } from '../shared/types';
import { applySubagentPoll, decodeSubagentList, subagentListScript, subagentPaths, subagentPollScript, subagentPollState, type SubagentPollState } from './subagent-files';
import { applySubagentShells, subagentShellListing, subagentShellScript, subagentShellState, type SubagentShellState } from './subagent-shells';
import { decodeTaskOutput, taskOutputScript, type TaskOutputRead, type TaskOutputWindow } from './task-output-files';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { basename, posix } from 'node:path';
import { promisify } from 'node:util';
import { gunzip } from 'node:zlib';
import type { ResumeOptions, ResumedSession, SettingSwitchMode, DirectoryTrustDecision, DirectoryTrustResult, DirectoryTrustSnapshot, HistoryScan, HistoryTarget, ReplyBaselines, TranscriptPosition, NativeStatusLineObservation, PaneInfo, SessionInfo, SessionSettingKind, SessionSettingSnapshot, TerminalFrame, TerminalInput, TerminalKey, TurnScan, Workspace, WorkspaceDirectoryPage, WorkspaceDiscovery, WorkspaceEndpoint } from '../shared/types';
import { TERMINAL_KEYS } from '../shared/types';
import type { SshConnectionPreferences, SshDisconnectResult } from '../shared/ssh-connections';
import { sessionSettingsTarget } from '../shared/session-setting-ticket';
import { Transport, quoteShell as q, quoteTargetPath as expandPath, validateWorkspace, type TransportOptions } from './transport';
import { loginShellScript, parseLoginShell, searchDirectories, type LoginShellLookup } from './login-shell';
import type { CliPaths } from '../shared/cli-paths';
import { uploadAttachment } from './attachment-upload';
import { gitChanges, privacyGuarded } from './git-changes';
import type { AnswerPrompt } from './ssh-login';
import { linkScript, startTerminalLink, type TerminalLink } from './terminal-link';
import { inputSteps, tmuxLiteral } from './typed-input';
import { checkedBufferLoad } from './paste-buffer';
import { stoppedPaneLookup } from './stopped-pane';
import { AgyBackend } from '../agy/backend';
import { CodexBackend } from '../codex/backend';
import type { CliBackend, CliRead } from './cli-backend';
import { CLI_AGENTS, CLI_INFO, cliOf, isCliAgent, type CliAgent } from '../shared/cli-kinds';
import { diagnostic, errorDetails, getDiagnosticsInfo, summarize } from '../diagnostics';
import { missingCwdNotice, projectSlug, scanHistoryProjects } from './history';
import { listUsageFiles, readUsageFiles, type UsageReadPlan } from './usage-scan';
import { readClaudeAccountProfile } from './claude-profile';
import type { UsageCli } from '../shared/usage';
import { normalizeSessionTitle } from '../shared/session-title';
import { compareFileNames, LISTING_BYTES, LISTING_CHUNK, listingChunk, listingPage } from '../shared/file-order';
import { readRecentCustomTitle } from './session-title';
import { renameInactiveSession } from './history-rename';
import { SESSION_UUID, decodePresence, matchPresence, presenceReadScript, presenceUnchangedGuard, sessionPresenceScript, sessionProcess, tornPresence, type NativePresence, type NativeStatus } from './native-presence';
import { decodeStatusLineSample, readStatusLineSample, statusLineLaunch, statusLineMarker, statusLineRegistration } from './native-status-line';
import { btwPresence, paneNavigationStatus, type NavigationStatus, type ViewportObservation } from './session-status';
import { KeybindingUnconfirmed, NativeKeybindings } from './native-keybindings';
import { effortFrameGuard, keysNotSent, NativeSettings, NavigationKeyNotSent, SessionSettingError, SettingPasteNotSent, TranscriptChangedNoKeys, type SettingChoices, type SettingDriver } from './native-settings';
import { launchChoiceArgs, modelProbeSettingsErrors, parseModelProbe, PROBE_ARGS, PROBE_INPUT } from './model-probe';
import { launchSettings, type DefaultPermissionMode } from './launch-settings';
import { parseExecutionMode } from '../core/session-telemetry';
import { inspectSettingsFiles, mergeSettings, normalizeSettingsPath, writePrivateSettings, type PrivateSettingsFile } from './conversation-settings';
import type { ConversationSettingsRecord, SettingsFileValidation } from '../shared/conversation-settings';
import type { ConversationSettingsStore } from '../main/conversation-settings-store';
import type { DialogHookObservation } from '../shared/dialog-hooks';
import { DialogHookStore, dialogHookDir, dialogHookOption, dialogHookPrefix, dialogHookSettings, readDialogHooks, removeDialogHookDir } from './dialog-hooks';
import type { LaunchChoices, ModelCatalog } from '../shared/model-catalog';
import { composerFrameGuard, animatedLabelText, goalRowText, guardWindow, turnContentsGuard } from './composer-frame-guard';
import { performBtwStep, type BtwStep } from './native-btw';
import { btwGuardLines } from '../core/btw-screen';
import { MAX_ERASE_BATCH, MAX_REWIND_BATCH, notRunError, performTurnAction, RewindRecordChanged, sendGuarded, withdrawCommand, type NativeTurnAction, type TurnDriver, type RewindTarget } from './native-turn-controls';
import { performQuestionAction, type QuestionDriver } from './native-question-actions';
import { performPermissionAction } from './native-permission-actions';
import type { NativePermissionScreen, PermissionAction } from '../shared/native-permission';
import type { QuestionAction } from '../shared/question-action';
import type { NativeQuestionScreen } from '../shared/native-question';
import type { AskedQuestion } from '../core/question-hook';
import type { PermissionCall } from '../core/permission-hook';
import { forkReceipt, hasForkLineage, submitNativeFork } from './native-fork';
import { boxHolds, turnComposer, rewindGuardLines } from '../core/turn-controls';
import { parseAutoModeNudge, stripTerminalEscapes } from '../core/screen';
import { BYPASS_FLAG, bypassRefusal, bypassStartMode } from './bypass-launch';
import { hasPendingSettingCommand, isIdleEmptyComposer } from '../core/settings-screen';
import { NativeDirectoryTrust, DirectoryTrustError, TrustKeyNotSent, type TrustDriver, type TrustObservation } from './native-trust';
import { agentWords, t } from '../shared/i18n';
import { hostProbeScript, HostToolsError, parseHostProbe } from './host-probe';
import { missingTools, missingToolsMessage, PROBED_CLIS, type HostCheck, type HostTool } from '../shared/host-tools';
import { launchPreferences, type LaunchPreferences } from '../shared/prompt-cache';
export { quoteShell, validateWorkspace, runCommand, commandInvocation } from './transport';
export { HostToolsError } from './host-probe';

const UUID = SESSION_UUID;
const DIRECTORY_PAGE_SIZE = 250;
// The scrollback with colours (capture-pane -e): about an eighth larger than without.
const unpack = promisify(gunzip);
const STYLED_LIMIT = 3 * 1024 * 1024;
const KEYS = new Set<string>(TERMINAL_KEYS);
// Unrecognized tmux key names are silently typed as literal words.
const tmuxKey = (key: TerminalKey) => key === 'Backspace' ? 'BSpace' : key === 'Delete' ? 'DC' : key;
// tmux under a remote C locale replaces control-byte separators with underscores.
const SEP = '|~lectern~|';
// Suffix of an input's not-sent receipt when the transcript revision guard (not the screen) refused it.
const RECORD_CHANGED = '_RECORD';
const TOPOLOGY_CHANGED = '_TOPOLOGY';
/** A dialog key may rely on the discovery of a read at most this old (the same operation's). */
const RECENT_DISCOVERY_MS = 2_000;
/** After a dialog key, the same command reads the screen again once it changed: every 20 ms, at most this often. */
const REDRAW_POLLS = 40;
const PANE_FORMAT = ['#{pane_id}', '#{pane_pid}', '#{pane_current_path}', '#{session_name}', '#{pane_current_command}', '#{pane_dead}', '#{@lectern_session_id}', '#{@lectern_mapping}', '#{@lectern_cwd}', '#{@lectern_claude_dir}', '#{pane_width}', '#{pane_height}', '#{cursor_x}', '#{cursor_y}', '#{pane_dead_status}', '#{pane_dead_signal}', '#{window_id}', '#{pid}:#{start_time}', `#{=255:${statusLineMarker}}`, '#{@lectern_settings_file}', '#{@lectern_fork_origin}', `#{=1024:${dialogHookOption}}`, '#{@lectern_bypass}', '#{pane_title}'].join(SEP);
interface ProcessRow { pid: number; ppid: number; pgid: number; tpgid: number; args: string }
const VIEWPORT_TTL_MS = 2500;
// Start a guarded SSH refresh on the last half second of the lease. A poll
// dispatched just before expiry can otherwise require a second round trip.
const VIEWPORT_SSH_LEAD_MS = 500;
interface CachedScreen {
  identity: string; checksum: string; screen: string; styledScreen?: string;
  viewport: string; styledViewport?: string; nativeTasks?: ConversationTask[]; capturedAt: number; scrollbackAt: number;
}
interface InternalPane extends PaneInfo { processSettings?: ConversationSettingsRecord; bypass?: boolean; previousSessionId?: string; forkOrigin?: string; /** The launch's recording-hook folder as the pane option names it (dialog-hooks.ts). */ hooksDir?: string; pid: number; claudePid?: number; native?: NativePresence; presenceFingerprint?: string; presenceTorn?: boolean; boundSessionId?: string; identityError?: string; nativeTarget: string; serverInstance?: string; statusMarker?: string; dead: boolean; deadStatus?: number; deadSignal?: string; boundCwd?: string; boundClaudeDir?: string; width: number; height: number; cursorX: number; cursorY: number }
interface Location { tmuxVersion: string; cwd: string; cwdAliases: string[]; claudeDir: string; projectDirs: string[]; /** `uname -s` of the target. */ os?: string }
interface SettingRuntime { panePid?: number; instanceId?: string }
interface PaneSample { location: Location; stdout: Buffer }
function runtimeIdentity(workspace: Workspace, location: Location, pane?: InternalPane): string | undefined {
  if (pane?.active && pane.native?.registrationId && pane.serverInstance) {
    return createHash('sha256').update(JSON.stringify([workspace.kind, workspace.host, workspace.port,
      location.cwd, location.claudeDir, pane.serverInstance, pane.pid, pane.native.registrationId])).digest('hex');
  }
}
export type { LaunchPreferences } from '../shared/prompt-cache';
export interface BackendOptions { conversationSettings?: Pick<ConversationSettingsStore, 'get' | 'save'> & Partial<Pick<ConversationSettingsStore, 'agyLaunch' | 'saveAgyLaunch' | 'inherit' | 'agyConversations' | 'saveAgyConversation' | 'codexConversations' | 'saveCodexConversation' | 'recentFiles' | 'rememberFile' | 'defaultFilesList' | 'setDefaultFiles' | 'recentFilesForMachine' | 'flush'>>; historyIndexStore?: HistoryIndexDiskStore; tmuxSocket?: string; claudeCommand?: string; claudeArgs?: string[]; /** The agy executable (tests). */ agyCommand?: string; /** The codex executable (tests). */ codexCommand?: string; /** Tests (macOS): the keychain file account switching uses instead of the default one. */ accountsKeychain?: string; /** Optional local OpenSSH config, primarily for isolated integration tests. */ sshConfigPath?: string; /** Demo mode only: a slower or failing target (see TransportOptions). */ rehearsal?: TransportOptions['rehearsal'];
  /** Reach a machine over the master its ssh_config already runs (default), or only over Lectern's own connections. */
  reuseSshConnections?: boolean; sshUserData?: string; sshKeepAliveSeconds?: number; sshControlRoot?: string;
  /** Ask each machine's login shell where the CLIs are, with its host check (login-shell.ts). Off unless the app turns
   * it on (tests and the demo never run a real profile). */
  shellLookup?: boolean;
  /** Where Settings → CLI locations says a machine's CLIs are (main/cli-paths-store.ts): those win over any lookup. */
  cliPaths?: (machine: WorkspaceEndpoint) => CliPaths }
export interface SubagentRead { jsonl: Buffer; reset: boolean; missing: boolean; hasMore: boolean; cursor: LiveCursor; olderCursor?: HistoryCursor; skippedHistoryRecords?: number }
export interface ReadResult { /** Asked for with `listSubagents`: every subagent of the session (subagent-files.ts). */ subagents?: SubagentListing;
  /** What this launch's recording hooks delivered, when it has them (dialog-hooks.ts). */
  dialogHooks?: DialogHookObservation;
  /** Asked for with `findSessionProcess`: whether a Claude Code process runs the session anywhere (its native record). */
  sessionProcess?: { alive: boolean; startedAt?: number; uncertain?: boolean };
  /** The verified registration time of a process launched for this transcript. */
  rewindStartedAt?: number;
  /** The folder's absolute paths on the target (physical first, then as written): where its conversations start. */
  folderPaths?: string[]; nativeTasks?: ConversationTask[]; endpointBilling?: EndpointBilling; /** Codex, Antigravity: the sign-in file's fingerprint (accounts). */ accountStamp?: string; transcriptPosition?: TranscriptPosition; olderCursor?: HistoryCursor; skippedHistoryRecords?: number; activitySamples?: ActivitySample[]; subagentShells?: SubagentShellListing; statusLineManaged?: boolean; statusLine?: NativeStatusLineObservation; session: SessionInfo; screen: string; styledScreen?: string; viewport?: string; styledViewport?: string; terminalFrame?: TerminalFrame; jsonl: Buffer; reset: boolean; active: boolean; hasMore: boolean; panePid?: number; runtimeInstanceId?: string; screenCapturedAt?: string; nativeStatus?: NativeStatus; nativeWaitingFor?: string; nativeStartedAt?: number; directoryTrust?: DirectoryTrustSnapshot;
  /** A conversation of a CLI other than Claude Code (cli-backend.ts): its screen as that CLI reads it, which the
   * controller reads through the CLI's screen adapter (cli-screen.ts); Claude Code's is in the fields above. */
  cli?: CliRead }
export class SessionMappingError extends Error {
  constructor(message: string) { super(message); this.name = 'SessionMappingError'; }
}
/** What a folder's sessions, bindings and caches depend on: its machine and directory. Its
 * name and history-scan choice are not: enabling the scan keeps open conversations, which
 * still hold the folder as it was, and those must not count as an edit (invalidateWorkspace). */
function workspaceSignature({ id, kind, host, port, cwd, agent }: Workspace): string {
  return JSON.stringify({ id, kind, host, port, cwd, ...(agent && { agent }) });
}
export class WorkspaceChangedError extends Error {
  constructor() { super('Workspace changed while scanning; refresh to use the current session bindings'); }
}
/** The session has no transcript and no live pane: Claude exited before writing
 * anything (a refused trust prompt, a crash), so no pane is bound any more. */
export class SessionGoneError extends Error {
  constructor(message: string) { super(message); this.name = 'SessionGoneError'; }
}

export { projectSlug };
/** One machine for host checks: this computer, or an SSH host and port. */
const hostKey = (machine: WorkspaceEndpoint) => JSON.stringify([machine.kind, machine.kind === 'ssh' ? machine.host : null, machine.kind === 'ssh' ? machine.port ?? null : null]);
function assertSessionId(value: string): void { if (!UUID.test(value)) throw new Error('Invalid Claude session UUID'); }
function assertPaneId(value: string): void { if (!/^%\d+$/.test(value)) throw new Error('Invalid tmux pane ID'); }
function parseProcesses(raw: string): ProcessRow[] {
  return raw.split('\n').flatMap(line => {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(-?\d+)\s+(.*)$/.exec(line);
    return m ? [{ pid: +m[1], ppid: +m[2], pgid: +m[3], tpgid: +m[4], args: m[5] }] : [];
  });
}

/** The foreground Claude processes in a pane. Claude Code forks helpers (git, rg, the
 * statusLine command) in its own process group, and between fork and exec such a child
 * still shows Claude's command line: only the outermost Claude counts, otherwise a
 * probe in that window reads two Claudes and drops the session's identity. */
export function foregroundClaudePids(panePid: number, rows: ProcessRow[], options: BackendOptions = {}): number[] {
  const descendants = new Set([panePid]);
  for (let changed = true; changed;) { changed = false; for (const row of rows) if (descendants.has(row.ppid) && !descendants.has(row.pid)) { descendants.add(row.pid); changed = true; } }
  const claudes = rows.filter(row => {
    if (!descendants.has(row.pid) || row.tpgid <= 0 || row.pgid !== row.tpgid) return false;
    if (options.claudeCommand) {
      const expected = options.claudeCommand;
      const starts = row.args === expected || row.args.startsWith(expected + ' ') || row.args.startsWith(basename(expected) + ' ');
      return starts && (options.claudeArgs ?? []).every(arg => row.args.includes(arg));
    }
    return /^(?:\S*\/)?claude(?:\s|$)/.test(row.args) || /^(?:\S*\/)?node(?:\s+.*)?\s+\S*(?:@anthropic-ai\/claude-code\/cli\.js|\/claude-code\/cli\.js)(?:\s|$)/.test(row.args);
  });
  const matched = new Set(claudes.map(row => row.pid)), parent = new Map(rows.map(row => [row.pid, row.ppid]));
  const nested = (pid: number) => {
    for (let at = parent.get(pid), depth = 0; at !== undefined && at > 1 && depth < 256; at = parent.get(at), depth++) if (matched.has(at)) return true;
    return false;
  };
  return claudes.filter(row => !nested(row.pid)).map(row => row.pid);
}

// A tagged session keeps its original project after native /cd. Accept the
// process's new cwd only when tmux currently reports it for that exact binding.
function presenceDirectories(location: Location, pane: { cwd: string; boundCwd?: string; boundClaudeDir?: string }): string[] {
  if (pane.boundCwd && location.cwdAliases.includes(pane.boundCwd) && pane.boundClaudeDir === location.claudeDir && pane.cwd.startsWith('/')) {
    return [...location.cwdAliases, pane.cwd];
  }
  return location.cwdAliases;
}

export function isClaudeForeground(panePid: number, rows: ProcessRow[], options: BackendOptions = {}): boolean {
  return foregroundClaudePids(panePid, rows, options).length > 0;
}

// tmux preserves OSC-8 links in the styled capture used for guarded input.
// Remove the link delimiters individually so native trust's "Security guide"
// link text remains visible to the strict dialog parser.
function withoutOscLinks(viewport: string) {
  return viewport.replace(/\x1b\](?:[^\x07\x1b]|\x1b(?!\\))*(?:\x07|\x1b\\)/g, '');
}
/** Inline switches Claude Code applies without a menu (see inlineSettingArgument). */
const inlineSettingCommand = /^\/(?:model [A-Za-z0-9][A-Za-z0-9._:\/@\[\]+-]{0,127}|effort (?:low|medium|high|xhigh|max|auto|ultracode (?:on|off)))$/;
export class Backend {
  private readonly transport: Transport;
  private readonly endpointBilling?: EndpointBillingCache;
  readonly artifacts: WorkspaceArtifacts;
  readonly completions: ComposerCompletions;
  private readonly locations = new Map<string, Location>();
  private readonly workspaceSignatures = new Map<string, string>();
  private readonly workspaceRevisions = new Map<string, number>();
  // Session-list mutations invalidate discovery, but must not invalidate an
  // unrelated UUID's in-flight trust confirmation. Only config changes do so.
  private readonly workspaceConfigRevisions = new Map<string, number>();
  private readonly historyIndexes = new Map<string, HistoryIndex>();
  private readonly runningHistoryIndexes = new Map<string, HistoryIndex>();
  private readonly physicalPages = new Map<string, PhysicalHistoryPages>();
  private readonly sessions = new Map<string, SessionInfo>();
  private readonly cursors = new Map<string, LiveCursor>();
  /** What the session polls have read of each session's subagent folder (at most 64 sessions). */
  private readonly subagentPolls = new Map<string, SubagentPollState>();
  private readonly subagentShells = new Map<string, SubagentShellState>();
  private readonly readGenerations = new Map<string, { generation: number; controller: AbortController }>();
  private nextGeneration = 0;
  private readonly screens = new Map<string, { pane: InternalPane; sample?: CachedScreen }>();
  // Once a pane publishes native identity, a torn/missing record cannot
  // silently restore the static tag's write authority, even following /clear.
  private readonly registeredPanes = new Map<string, Map<string, string | undefined>>();
  private readonly navigationCache = new Map<string, { session: string; identity: string; time: number; observed: NavigationStatus }>();
  private inputEpoch = 0;
  private readonly inputGuards = new Map<string, { script: string; pane: InternalPane }>();
  private readonly sending = new Set<string>();
  // A lost reply after Enter is ambiguous. Retries of the same source process
  // may finish verification/resume but may never submit a second slash command.
  private readonly forks = new Map<string, { source: InternalPane; known: Set<string>; scope: string; bypass?: boolean; permissionMode?: DefaultPermissionMode; forkId?: string; completed?: boolean }>();
  private readonly settings = new NativeSettings();
  private readonly dialogHooks = new DialogHookStore();
  private readonly directoryTrust = new NativeDirectoryTrust();
  private readonly autoModeNudges = new Map<string, { attempts: number; running: boolean }>();
  private readonly loggedRuntimes = new Set<string>();
  // A simultaneous Git read from another window can reuse the pending
  // command. Do not retain a result or let an automatic refresh block a click.
  private readonly gitReads = new Map<string, ReturnType<typeof gitChanges>>();
  // One host check per machine (kind, host, port); a definite answer stays until a recheck.
  private readonly hostChecks = new Map<string, Promise<HostCheck>>();
  /** Each machine's last login shell lookup (hostKey), for its PATH when Settings change before the next check. */
  private readonly shellLookups = new Map<string, LoginShellLookup>();
  // When each folder's discovery last succeeded or failed: quitting trusts a failure
  // instead of waiting on the machine again (knownRunning).
  private readonly discoveries = new Map<string, { okAt?: number; failedAt?: number; error?: string }>();
  /** The backend of each CLI other than Claude Code, which this class runs itself (cli-backend.ts): its folders'
   * operations go there (cli). A CLI without one is refused. */
  private readonly cliBackends: { readonly [K in CliAgent]?: CliBackend };
  /** For Settings → Session's per-CLI options (setLaunchPreferences). */
  private readonly agyBackend: AgyBackend;
  private readonly codexBackend: CodexBackend;
  /** Codex and Antigravity account switching on a machine (backend/accounts.ts). */
  readonly accounts: AccountOps;
  constructor(private readonly options: BackendOptions = {}) {
    this.transport = new Transport(options.sshConfigPath, { rehearsal: options.rehearsal, reuseUserMasters: options.reuseSshConnections,
      userData: options.sshUserData, keepAliveSeconds: options.sshKeepAliveSeconds, controlRoot: options.sshControlRoot });
    if (!options.claudeCommand) this.endpointBilling = new EndpointBillingCache(this.transport);
    this.artifacts = new WorkspaceArtifacts(this.transport);
    this.completions = new ComposerCompletions(this.transport, this.artifacts, async workspace => {
      const cli = this.cli(workspace);
      if (!cli) return [];
      await this.pathSettled(workspace);
      return cli.skillCatalog(workspace);
    });
    if (options.tmuxSocket && !/^[A-Za-z0-9_.-]{1,80}$/.test(options.tmuxSocket)) throw new Error('Invalid tmux socket name');
    const memory = options.conversationSettings;
    const agy = new AgyBackend(this.transport, (...args) => this.tmux(...args), options.tmuxSocket, options.agyCommand,
      (workspace, needs) => this.requireTools(workspace, needs), memory?.agyConversations && memory.saveAgyConversation
        ? { agyConversations: () => memory.agyConversations!(), saveAgyConversation: (session, conversation) => memory.saveAgyConversation!(session, conversation),
          // A conversation's settings file, kept as Claude Code's are (saved with a new chat; a conversation the pane moves to inherits it).
          settingsFile: (workspace, session) => memory.get(workspace, session)?.settingsFile,
          saveSettingsFile: (workspace, session, file, inherit) => memory.save(workspace, session, file, inherit),
          agyLaunch: (workspace, session) => memory.agyLaunch?.(workspace, session),
          inherit: (workspace, from, to) => memory.inherit?.(workspace, from, to) ?? Promise.resolve() } : undefined);
    const codex = new CodexBackend(this.transport, (...args) => this.tmux(...args), options.codexCommand,
      (workspace, needs) => this.requireTools(workspace, needs), memory?.codexConversations && memory.saveCodexConversation
        ? { codexConversations: () => memory.codexConversations!(), saveCodexConversation: (session, thread) => memory.saveCodexConversation!(session, thread),
          // A conversation's settings file, kept as Claude Code's are (saved with a new chat; a thread the pane moves to inherits it).
          settingsFile: (workspace, session) => memory.get(workspace, session)?.settingsFile,
          saveSettingsFile: (workspace, session, file, inherit) => memory.save(workspace, session, file, inherit) } : undefined);
    this.cliBackends = { agy, codex };
    this.agyBackend = agy;
    this.codexBackend = codex;
    this.accounts = new AccountOps(this.transport, { codex: options.codexCommand ?? 'codex', agy: options.agyCommand ?? 'agy' }, options.accountsKeychain);
  }
  /** The backend of the folder's CLI; none for Claude Code, which this class runs. A CLI Lectern has no backend for
   * is refused here, before anything runs on its machine. */
  private cli(workspace: Pick<Workspace, 'agent'>): CliBackend | undefined {
    if (workspace.agent !== undefined && !isCliAgent(workspace.agent)) throw new Error('Invalid CLI');
    const kind = cliOf(workspace);
    if (kind === 'claude') return undefined;
    const backend = this.cliBackends[kind];
    if (!backend) throw new Error(t('backend.cliUnsupported', agentWords(kind)));
    return backend;
  }
  /** Refuse what only Claude Code conversations do (binding a terminal, a handoff's history, Ultracode…). */
  private claudeOnly(workspace: Pick<Workspace, 'agent'>): void {
    if (this.cli(workspace)) throw new Error(t('backend.notSupported', agentWords(workspace.agent)));
  }
  /** The folder's CLI backend for what only such a CLI does (a gateway relaunch, its own /btw and rewind). */
  private cliOnly(workspace: Pick<Workspace, 'agent'>): CliBackend {
    const cli = this.cli(workspace);
    if (!cli) throw new Error(t('backend.notSupported', agentWords(workspace.agent)));
    return cli;
  }
  // Force UTF-8 output even without a UTF-8 locale (macOS GUI launch, C/POSIX SSH hosts);
  // otherwise tmux replaces non-ASCII characters in list-panes paths and titles with underscores.
  private tmux(...args: string[]): string { return ['tmux', '-u', ...(this.options.tmuxSocket ? ['-L', this.options.tmuxSocket] : []), ...args].map(q).join(' '); }
  private launchPreferences = launchPreferences(undefined);
  /** Applies to processes Lectern starts from now on; running ones keep theirs. */
  setLaunchPreferences(preferences: Partial<LaunchPreferences>): void {
    this.launchPreferences = launchPreferences(preferences);
    this.agyBackend.setCompactThreshold(this.launchPreferences.autoCompactThresholds.agy);
    this.codexBackend.setAsyncQuestions(this.launchPreferences.codexAsyncQuestions);
    this.codexBackend.setCompactThreshold(this.launchPreferences.autoCompactThresholds.codex);
  }
  /** Whether processes started from now on get the recording hooks (dialog-hooks.ts). */
  dialogHooksEnabled(): boolean { return this.launchPreferences.dialogHooks; }
  private key(workspace: Workspace, sessionId: string): string { return `${workspace.id}:${sessionId}`; }
  private revision(workspaceId: string): number { return this.workspaceRevisions.get(workspaceId) ?? 0; }
  private configRevision(workspaceId: string): number { return this.workspaceConfigRevisions.get(workspaceId) ?? 0; }
  private touchWorkspace(workspaceId: string): void { this.workspaceRevisions.set(workspaceId, this.revision(workspaceId) + 1); }
  private assertCurrentWorkspace(workspace: Workspace, revision: number): void {
    if (this.revision(workspace.id) !== revision || this.workspaceSignatures.get(workspace.id) !== workspaceSignature(workspace)) throw new WorkspaceChangedError();
  }
  private assertCurrentWorkspaceConfiguration(workspace: Workspace, revision: number): void {
    if (this.configRevision(workspace.id) !== revision || this.workspaceSignatures.get(workspace.id) !== workspaceSignature(workspace)) throw new DirectoryTrustError(t('backend.workspaceConfigChanged'));
  }
  private async locate(workspace: Workspace, verifyTools = true): Promise<Location> {
    validateWorkspace(workspace);
    const signature = workspaceSignature(workspace);
    if (this.workspaceSignatures.has(workspace.id) && this.workspaceSignatures.get(workspace.id) !== signature) this.invalidateWorkspace(workspace.id);
    this.workspaceSignatures.set(workspace.id, signature);
    const revision = this.revision(workspace.id);
    // Session lists and everything after them need tmux: say so before trying.
    if (verifyTools) await this.requireTools(workspace, ['tmux']);
    const cached = this.locations.get(signature); if (cached) return cached;
    const configDirectory = '"${CLAUDE_CONFIG_DIR:-$HOME/.claude}"';
    const script = `command -v tmux >/dev/null 2>&1 || { printf '%s\\n' ${q(this.toolsMessage(workspace, ['tmux']))} >&2; exit 1; }\ncd ${expandPath(workspace.cwd)} || exit 1\nprintf '%s\\0%s\\0%s\\0%s\\0%s\\0' "$(pwd -P)" ${configDirectory} "$PWD" "$(tmux -V)" "$(uname -s)"`;
    const { stdout } = await this.transport.run(workspace, script);
    const [cwd, claudeDir, logicalCwd, tmuxVersion, os] = stdout.toString('utf8').split('\0');
    if (!cwd?.startsWith('/') || !claudeDir?.startsWith('/')) throw new Error('Could not resolve target directories');
    const cwdAliases = [...new Set([cwd, logicalCwd].filter(Boolean))];
    const slugs = new Set(cwdAliases.flatMap(alias => [projectSlug(alias), alias.replace(/[/.]/g, '-')]));
    const location = { cwd, cwdAliases, claudeDir, tmuxVersion, os, projectDirs: [...slugs].map(slug => `${claudeDir}/projects/${slug}`) };
    // An older lookup must not repopulate state cleared by a concurrent edit.
    this.assertCurrentWorkspace(workspace, revision);
    this.locations.set(signature, location);
    diagnostic.event('backend.workspace.located', { workspaceId: workspace.id, kind: workspace.kind, host: workspace.host, cwd, cwdAliases, claudeDir, tmuxVersion, os });
    return location;
  }
  private probePanes(): string {
    const paneList = this.tmux('list-panes', '-a', '-F', PANE_FORMAT);
    // Only panes Lectern started (tmux sessions named lectern-…) and panes the user
    // explicitly bound are considered. Windows the user opened are never read.
    // The other CLIs' sessions are theirs (cli-kinds.ts sessionPrefix).
    const others = CLI_AGENTS.map(kind => ` && $4 !~ /^${CLI_INFO[kind].sessionPrefix}/`).join('');
    return `{ ${paneList} 2>/dev/null || true; } | awk -F '[|]~lectern~[|]' '($4 ~ /^lectern-/${others}) || $8 == "manual"'`;
  }
  private probeScript(location: Location): string {
    // Keep unrelated process arguments on the target. One remote command
    // returns panes, only their descendant processes, and bounded PID records.
    return `lectern_panes=$(${this.probePanes()})
printf '%s\\0' "$lectern_panes"
[ -n "$lectern_panes" ] || exit 0
lectern_roots=$(printf '%s\\n' "$lectern_panes" | awk -F '[|]~lectern~[|]' '$2 ~ /^[1-9][0-9]*$/ {printf "%s ",$2}')
lectern_rows=$(ps -eo pid=,ppid=,pgid=,tpgid=,args= | awk -v roots="$lectern_roots" '
BEGIN {n=split(roots,a); for(i=1;i<=n;i++) root[a[i]]=1}
$1 ~ /^[0-9]+$/ { parent[$1]=$2; row[$1]=$0 }
END {for(pid in row) {p=pid; for(d=0; d<256 && p>1; d++){if(p in root){print row[pid]; break} p=parent[p]}}}')
printf '%s\\0' "$lectern_rows"
lectern_foreground=$(printf '%s\\n' "$lectern_rows" | awk '$3==$4 && $4>0 {print $1}')
${presenceReadScript(location.claudeDir)}`;
  }
  /** Run one input step, then take the next pane sample on the same trip.
   * Never put the step in probe's retry loop, even when its reply is torn. */
  private async inputThenProbe(workspace: Workspace, command: string, input?: string): Promise<PaneSample> {
    const location = await this.locate(workspace);
    const tag = input === undefined ? 'tmux.paste_probe' : 'tmux.stage_probe';
    const { stdout } = await this.transport.run(workspace, `${command} || exit 1
${this.probeScript(location)}`, { tag, input });
    return { location, stdout };
  }
  private async probe(workspace: Workspace, sample?: PaneSample): Promise<InternalPane[]> {
    const location = await this.locate(workspace);
    // A torn native record (see tornPresence) is read again shortly, at most twice.
    for (let attempt = 0; ; attempt++) {
      const { stdout } = attempt === 0 && sample?.location === location
        ? sample : await this.transport.run(workspace, this.probeScript(location), { tag: 'tmux.probe' });
      const panes = this.parseProbe(workspace, location, stdout);
      if (attempt >= 2 || !panes.some(pane => pane.presenceTorn)) { await this.inheritSettings(workspace, location, panes); return panes; }
      await new Promise(resolve => setTimeout(resolve, 30));
    }
  }
  private parseProbe(workspace: Workspace, location: Location, stdout: Buffer): InternalPane[] {
    const [rawPanes, rawPs, ...records] = stdout.toString('utf8').split('\0');
    const rows = parseProcesses(rawPs ?? ''), { frames, unsafe } = decodePresence(records);
    let registered = this.registeredPanes.get(workspace.id);
    if (!registered) this.registeredPanes.set(workspace.id, registered = new Map());
    const panes: InternalPane[] = rawPanes.split('\n').filter(Boolean).flatMap(line => {
      const parts = line.split(SEP); if (parts.length < 23 || !/^%\d+$/.test(parts[0])) return [];
      const [id, pid, cwd, sessionName, command, dead, rawId, mapping, boundCwd, boundClaudeDir, width, height, cursorX, cursorY, deadStatus, deadSignal, windowId, server, statusMarker, settingsFile, forkOrigin, hooksDir, bypassFlag, ...title] = parts;
      const pids = dead === '1' ? [] : foregroundClaudePids(+pid, rows, this.options);
      const claudePid = pids.length === 1 ? pids[0] : undefined;
      const nativeTarget = `${sessionName}:${windowId}.${id}`, registration = `${nativeTarget}:${pid}`;
      const frame = claudePid ? frames.get(claudePid) : undefined;
      const native = frame ? matchPresence(frame, nativeTarget, presenceDirectories(location, { cwd, boundCwd, boundClaudeDir })) : undefined;
      const boundSessionId = UUID.test(rawId) ? rawId : undefined;
      const previousSessionId = registered.get(registration);
      if (native || (frame && !registered.has(registration))) registered.set(registration, native?.sessionId);
      const lastNativeId = registered.get(registration);
      let identityError: string | undefined;
      if (pids.length > 1) identityError = t('backend.multipleClaude');
      else if (claudePid && !native && (unsafe || frame || UUID.test(forkOrigin) || registered.has(registration))) identityError = t('backend.identityUnverified');
      let processSettings: ConversationSettingsRecord | undefined;
      if (settingsFile) {
        try { processSettings = { settingsFile: normalizeSettingsPath(JSON.parse(Buffer.from(settingsFile, 'base64').toString('utf8'))) }; }
        catch { /* Only Lectern's valid launch paths are carried across UUID changes. */ }
      }
      return [{ id, pid: +pid, claudePid, processSettings, ...(bypassFlag === '1' && { bypass: true }), previousSessionId, cwd, forkOrigin: UUID.test(forkOrigin) ? forkOrigin : undefined, hooksDir: hooksDir || undefined, explicitlyBound: mapping === 'manual', sessionName, command, nativeTarget, native, statusMarker, serverInstance: /^[1-9]\d*:[1-9]\d*$/.test(server) ? server : undefined, presenceFingerprint: native && frame?.fingerprint, presenceTorn: !!frame && !native && tornPresence(frame), boundSessionId, identityError,
        dead: dead === '1', deadStatus: /^\d+$/.test(deadStatus) ? +deadStatus : undefined, deadSignal: deadSignal || undefined, title: title.join(SEP),
        sessionId: native?.sessionId ?? lastNativeId ?? boundSessionId, managed: mapping === 'exact', boundCwd: boundCwd || undefined, boundClaudeDir: boundClaudeDir || undefined,
        width: +width, height: +height, cursorX: +cursorX, cursorY: +cursorY, active: !!claudePid && !identityError }];
    });
    diagnostic.event('backend.panes.probed', { workspaceId: workspace.id, paneCount: panes.length, activeClaudeCount: panes.filter(p => p.active).length, mappedCount: panes.filter(p => p.sessionId).length }, 'debug');
    return panes;
  }
  private paneBelongs(pane: InternalPane, location: Location, hasHistory = false): boolean {
    if (pane.boundClaudeDir && pane.boundClaudeDir !== location.claudeDir) return false;
    if (pane.boundCwd) return location.cwdAliases.includes(pane.boundCwd);
    // Without a recorded cwd, a pane whose session is known can be checked against
    // the transcript's original cwd even if the live process moved. Panes without
    // a session only match their own cwd.
    return location.cwdAliases.includes(pane.cwd) || (!!pane.sessionId && hasHistory);
  }
  private currentPane(panes: InternalPane[], session: SessionInfo, location: Location, forRead = false): InternalPane | undefined {
    const mapped = panes.filter(p => (p.sessionId === session.id || p.identityError && p.boundSessionId === session.id) && this.paneBelongs(p, location, !!session.path));
    const active = mapped.filter(p => p.active);
    if (active.length > 1) throw new SessionMappingError('Multiple live Claude panes claim this session; resolve the conflicting tmux bindings before sending');
    const selected = active[0] ?? (mapped.length === 1 ? mapped[0] : undefined);
    if (!forRead && selected?.identityError) throw new SessionMappingError(selected.identityError);
    if (!forRead && !selected && panes.some(p => p.boundSessionId === session.id && p.native && p.native.sessionId !== session.id)) {
      throw new SessionMappingError(t('backend.newUuidChoose'));
    }
    return selected;
  }
  private async navigationViewports(workspace: Workspace, panes: InternalPane[], styled = false): Promise<Map<string, ViewportObservation>> {
    const observations = new Map<string, ViewportObservation>();
    const live = panes.filter(pane => !pane.dead && !pane.identityError), selected = live.slice(0, 64);
    for (const pane of live.slice(64)) observations.set(pane.id, { error: t('backend.paneLimit') });
    for (let start = 0; start < selected.length; start += 16) {
      const batch = selected.slice(start, start + 16), marker = `\n__LECTERN_VIEWPORT_${randomUUID()}__:`;
      // Default capture-pane bounds are the current visible viewport, not history.
      // A bounded pipe also prevents unusually large panes from growing our buffers.
      const script = batch.map(pane => `printf '%s\\0' ${q(pane.id)}\n{ ${this.tmux('capture-pane', '-p', '-J', ...(styled ? ['-e'] : []), '-t', pane.id)} 2>&1; result=$?; printf '%s%s' ${q(marker)} "$result"; } | head -c 16512 | base64\nprintf '\\0'`).join('\n');
      try {
        const result = await this.transport.run(workspace, script, { tag: 'tmux.navigation_status', timeoutMs: 5000, maxBytes: batch.length * 23000 });
        const fields = result.stdout.toString('utf8').split('\0');
        for (let index = 0; index + 1 < fields.length; index += 2) {
          const paneId = fields[index];
          if (!batch.some(pane => pane.id === paneId)) continue;
          const output = Buffer.from(fields[index + 1], 'base64').toString('utf8');
          const markerAt = output.lastIndexOf(marker);
          if (markerAt < 0 || Buffer.byteLength(output.slice(0, markerAt)) > 16384) observations.set(paneId, { error: t('backend.screenTooLarge') });
          else if (output.slice(markerAt + marker.length) !== '0') observations.set(paneId, { error: t('backend.captureFailed') });
          else observations.set(paneId, { screen: output.slice(0, markerAt) });
        }
        for (const pane of batch) if (!observations.has(pane.id)) observations.set(pane.id, { error: t('backend.noScreen') });
      } catch (error) {
        diagnostic.event('backend.navigation_status.failed', { workspaceId: workspace.id, paneIds: batch.map(pane => pane.id), error: errorDetails(error) }, 'warn');
        for (const pane of batch) observations.set(pane.id, { error: t('backend.statusReadFailed') });
      }
    }
    return observations;
  }
  private navIdentity(pane: InternalPane): string | undefined {
    return pane.active && pane.native?.status ? JSON.stringify([pane.nativeTarget, pane.claudePid, pane.presenceFingerprint, pane.width, pane.height, pane.cursorX, pane.cursorY]) : undefined;
  }
  private rememberNavigation(workspace: Workspace, pane: InternalPane, observed: NavigationStatus, time: number): void {
    const identity = this.navIdentity(pane);
    const session = pane.sessionId?.toLowerCase();
    if (identity && session && !this.sending.has(session)) {
      this.navigationCache.set(this.key(workspace, pane.id), { session, identity, observed, time });
    }
  }
  private async applyNavigationStatuses(workspace: Workspace, sessions: SessionInfo[], panes: InternalPane[]): Promise<void> {
    // Match panes once, including the newest retained exit. Two live matches
    // are ambiguous even if a later row for this session is inactive.
    const bySession = new Map<string, InternalPane | null>();
    for (const pane of panes) {
      if (!pane.sessionId) continue;
      const old = bySession.get(pane.sessionId);
      if (old === null) continue;
      if (old?.active && pane.active) bySession.set(pane.sessionId, null);
      else if (!old || !old.active && (pane.active || Number(pane.id.slice(1)) > Number(old.id.slice(1))))
        bySession.set(pane.sessionId, pane);
    }
    const selections = new Map<string, InternalPane>();
    for (const session of sessions) {
      const pane = bySession.get(session.id);
      if (pane === null) { session.status = 'error'; session.statusDetail = t('backend.multiplePanes'); }
      else if (pane) selections.set(session.id, pane);
    }
    const now = Date.now(), fresh = new Map<string, NavigationStatus>(), toCapture: InternalPane[] = [];
    for (const [key, entry] of this.navigationCache) if (now - entry.time >= 2500) this.navigationCache.delete(key);
    for (const pane of selections.values()) {
      const entry = this.navigationCache.get(this.key(workspace, pane.id));
      if (entry && entry.session === pane.sessionId?.toLowerCase() && entry.identity === this.navIdentity(pane)
        && !this.sending.has(entry.session)) fresh.set(pane.id, entry.observed);
      else toCapture.push(pane);
    }
    const epoch = this.inputEpoch;
    const viewports = await this.navigationViewports(workspace, toCapture);
    for (const session of sessions) {
      if (bySession.get(session.id) === null) continue;
      const pane = selections.get(session.id), cached = pane && fresh.get(pane.id);
      const observed = cached ?? paneNavigationStatus(pane, pane ? viewports.get(pane.id) : undefined);
      Object.assign(session, { background: undefined, goalActive: undefined }, observed);
      if (pane && !cached && epoch === this.inputEpoch && viewports.get(pane.id)?.screen !== undefined) this.rememberNavigation(workspace, pane, observed, now);
    }
    diagnostic.event('backend.navigation_status.result', { workspaceId: workspace.id, sessionCount: sessions.length, states: sessions.map(session => ({ sessionId: session.id, paneId: session.paneId, status: session.status, statusDetail: session.statusDetail, background: session.background })) }, 'debug');
  }
  /** Applies to SSH connections made from now on; see Transport.setReuseUserMasters. */
  setSshConnectionPreferences(preferences: SshConnectionPreferences): Promise<void> {
    this.transport.setKeepAliveSeconds(preferences.keepAliveSeconds);
    return this.transport.setReuseUserMasters(preferences.reuseConnections !== false);
  }
  initializeSsh() { return this.transport.initializeSsh(); }
  isSshDisconnected(workspace: Workspace) { return this.transport.isSshDisconnected(workspace); }
  withSshInput<T>(workspace: Workspace, input: () => Promise<T>) { return this.transport.withSshInput(workspace, input); }
  sshMasterState(workspace: Workspace) { return this.transport.sshMasterState(workspace); }
  disconnectSsh(workspace: Workspace, confirm: () => Exclude<SshDisconnectResult, string> | undefined) {
    return this.transport.disconnectSsh(workspace, confirm);
  }
  /** Interactive SSH login that leaves a reusable master; see Transport.login. */
  sshLogin(target: { host?: string; port?: number }, answer: AnswerPrompt, signal?: AbortSignal) {
    return this.transport.login(target, answer, signal);
  }
  /** Whether everyday (non-interactive) commands reach this SSH machine now. Never prompts. */
  async checkSshConnection(target: { host?: string; port?: number }, reconnect = false): Promise<{ ok: true } | { ok: false; message: string; disconnected?: true }> {
    const workspace = validateWorkspace({ id: 'ssh-check', name: 'SSH check', kind: 'ssh', cwd: '/', host: target?.host, port: target?.port });
    if (!reconnect && this.isSshDisconnected(workspace)) return { ok: false, message: t('backend.sshDisconnected'), disconnected: true };
    try {
      const check = () => this.transport.run(workspace, 'exit 0', { tag: 'ssh.check', timeoutMs: 20_000, maxBytes: 4096 });
      await (reconnect ? this.transport.reconnectSsh(workspace, check) : check());
      return { ok: true };
    } catch (error) {
      return { ok: false, message: (error instanceof Error ? error.message : String(error)).slice(0, 2000) };
    }
  }
  /**
   * Whether tmux and Claude Code can run on this machine, looked up with the PATH
   * sessions launch with: one command (host-probe.ts). A completed check is kept per
   * machine until `force` (Recheck); a check that could not run is never kept and
   * never reads as a missing tool.
   */
  checkHost(target: WorkspaceEndpoint, force = false): Promise<HostCheck> {
    let machine: Workspace;
    try { machine = validateWorkspace({ id: 'host-check', name: 'Host check', kind: target?.kind, host: target?.host, port: target?.port, cwd: '~' }); }
    catch (error) { return Promise.reject(error); }
    const key = hostKey(machine);
    let check = force ? undefined : this.hostChecks.get(key);
    if (!check) {
      const started = this.probeHost(machine);
      check = started;
      this.hostChecks.set(key, started);
      void started.then(result => { if (!result.ok && this.hostChecks.get(key) === started) this.hostChecks.delete(key); });
    }
    return check;
  }
  private probeHost(machine: Workspace): Promise<HostCheck> {
    return diagnostic.operation('backend.host_check', { kind: machine.kind, host: machine.host, port: machine.port }, async (): Promise<HostCheck> => {
      try {
        // First where the CLIs are: the paths set in Settings, then the login shell's finds for the rest. Their
        // directories lead this machine's PATH from now on, and each CLI found that way must run with it (verify).
        const configured = this.configuredPaths(machine);
        const asked = this.shellLookupFor(machine) && PROBED_CLIS.some(kind => !configured[kind]) ? await this.lookUpLoginShell(machine) : undefined;
        // A shell that did not answer this time (slow, or the connection dropped) keeps what it found before.
        const before = this.shellLookups.get(hostKey(machine));
        const lookup = asked && (asked.state === 'timeout' || asked.state === 'failed') && before && Object.keys(before.paths).length
          ? { ...before, state: asked.state } : asked;
        if (lookup) this.shellLookups.set(hostKey(machine), lookup); else this.shellLookups.delete(hostKey(machine));
        this.transport.setSearchPath(machine, searchDirectories(configured, lookup));
        const verify = PROBED_CLIS.filter(kind => configured[kind] || lookup?.paths[kind]);
        // A test double for claude may not answer --version; only the real CLI is asked. An SSH machine's time zone is
        // read here, once per machine (the window shows its conversations' times in it); this computer's is the window's own.
        const script = hostProbeScript({ claude: this.options.claudeCommand ?? 'claude', agy: this.options.agyCommand ?? 'agy', codex: this.options.codexCommand ?? 'codex',
          version: !this.options.claudeCommand, timeZone: machine.kind === 'ssh', configured, verify });
        const { stdout } = await this.transport.run(machine, script, { tag: 'host.tools', timeoutMs: 20_000, maxBytes: 64 * 1024 });
        const tools = parseHostProbe(stdout.toString('utf8'));
        if (lookup) {
          tools.shell = { ...(lookup.shell && { path: lookup.shell }), state: lookup.state };
          for (const kind of PROBED_CLIS) { const found = lookup.paths[kind], state = tools[kind]; if (found && state) state.shellPath = found; }
          diagnostic.event('backend.host_check.shell', { kind: machine.kind, host: machine.host, shell: lookup.shell?.split('/').pop(), state: lookup.state,
            found: Object.keys(lookup.paths), directories: this.transport.searchPath(machine).length });
        }
        diagnostic.event('backend.host_check.result', { kind: machine.kind, host: machine.host, system: tools.system, distro: tools.distro, managers: tools.managers,
          tmux: tools.tmux.path ? tools.tmux.version ?? 'found' : 'missing', claude: tools.claude.path ? tools.claude.version ?? 'found' : 'missing' });
        return { ok: true, tools };
      } catch (error) {
        diagnostic.event('backend.host_check.failed', { kind: machine.kind, host: machine.host, error: errorDetails(error) }, 'warn');
        return { ok: false, message: (error instanceof Error ? error.message : String(error)).slice(0, 2000) };
      }
    });
  }
  private configuredPaths(machine: WorkspaceEndpoint): CliPaths {
    return this.options.claudeCommand ? {} : this.options.cliPaths?.(machine) ?? {};
  }
  /** LECTERN_LOCAL_PATH (tests) fixes this computer's PATH: nothing is looked up there. */
  private shellLookupFor(machine: Workspace): boolean {
    return !!this.options.shellLookup && !this.options.claudeCommand && !(machine.kind === 'local' && process.env.LECTERN_LOCAL_PATH);
  }
  private async lookUpLoginShell(machine: Workspace): Promise<LoginShellLookup> {
    const marker = `lectern-shell-${randomBytes(12).toString('hex')}`;
    try {
      const { stdout } = await this.transport.run(machine, loginShellScript(marker), { tag: 'host.shell', timeoutMs: 25_000, maxBytes: 64 * 1024 });
      return parseLoginShell(stdout.toString('utf8'), marker);
    } catch (error) {
      // Then only Lectern's own PATH is searched; the probe that follows tells a connection failure.
      diagnostic.event('backend.host_check.shell_failed', { kind: machine.kind, host: machine.host, error: errorDetails(error) }, 'warn');
      return { state: 'failed', paths: {}, ranks: {} };
    }
  }
  /** Before a CLI runs by its name outside the operations that check the machine first (requireTools): the machine's
   * check has set its PATH (where the login shell or Settings put the CLIs). Only when either is in use. */
  private async pathSettled(workspace: Workspace): Promise<void> {
    if (this.options.shellLookup || this.options.cliPaths) await this.checkHost(workspace).catch(() => {});
  }
  /** Settings → CLI locations changed for this machine: its PATH from now on, and its next check probes again (the
   * window rechecks it, which also verifies the paths). */
  cliPathsChanged(target: WorkspaceEndpoint): void {
    const machine = validateWorkspace({ id: 'host-check', name: 'Host check', kind: target?.kind, host: target?.host, port: target?.port, cwd: '~' });
    this.transport.setSearchPath(machine, searchDirectories(this.configuredPaths(machine), this.shellLookups.get(hostKey(machine))));
    this.hostChecks.delete(hostKey(machine));
  }
  /** Refuse with an explanation when the machine lacks a tool `needs` lists. A check that
   * could not connect fails as that connection error; one that merely ran out of time
   * says nothing about the tools, so the operation goes ahead as before. */
  private async requireTools(workspace: Workspace, needs: readonly HostTool[]): Promise<void> {
    const check = await this.checkHost(workspace);
    if (!check.ok) {
      if (/timed out; no input is retried/.test(check.message)) return;
      throw new Error(check.message);
    }
    const missing = missingTools(check.tools, [cliOf(workspace)]);
    if (missing.some(tool => needs.includes(tool))) throw new HostToolsError(this.toolsMessage(workspace, missing), missing);
  }
  private toolsMessage(workspace: Workspace, missing: readonly HostTool[]) {
    return missingToolsMessage(workspace.kind === 'ssh' ? `${workspace.host}${workspace.port ? `:${workspace.port}` : ''}` : undefined, missing);
  }
  async listWorkspaceDirectories(target: WorkspaceEndpoint, path: string, offset = 0): Promise<WorkspaceDirectoryPage> {
    if (!target || typeof target !== 'object') throw new Error('Invalid workspace endpoint');
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > Number.MAX_SAFE_INTEGER - DIRECTORY_PAGE_SIZE) throw new Error(t('backend.invalidFolderPage'));
    const { kind, host, port } = target;
    const workspace = validateWorkspace({ id: 'directory-browser', name: 'Directory browser', cwd: path === '' ? '~' : path, kind, host, port });
    // Shell globbing in a fixed locale gives each read the same entries; one read holds the
    // whole chunk the page is in, sorted here, and one extra directory tells there are more.
    const start = listingChunk(offset);
    const script = `export LC_ALL=C
cd -L ${expandPath(workspace.cwd)} || exit 1
[ -r . ] && [ -x . ] || { printf '%s\\n' ${q(t('backend.noFolderPermission'))} >&2; exit 1; }
printf '%s\\0' "$PWD"
count=0
for item in ./* ./.*; do
  name=\${item#./}
  case "$name" in (.|..|*[[:cntrl:]]*|*'${SEP}'*) continue;; esac
  [ -d "$item" ] && [ -r "$item" ] && [ -x "$item" ] || continue
  count=$((count + 1))
  [ "$count" -gt ${start} ] || continue
  printf '%s\\0' "$name"
  [ "$count" -le ${start + LISTING_CHUNK} ] || break
done
exit 0`;
    const { stdout } = await this.transport.run(workspace, script, { tag: 'workspace.directories', maxBytes: LISTING_BYTES });
    const [resolvedPath, ...directories] = stdout.toString('utf8').split('\0');
    if (!resolvedPath.startsWith('/') || directories.pop() !== '') throw new Error(t('backend.cannotReadFolder'));
    validateWorkspace({ ...workspace, cwd: resolvedPath });
    const { items, nextOffset } = listingPage(directories.slice(0, LISTING_CHUNK).sort((a, b) => compareFileNames(a, b)), offset, DIRECTORY_PAGE_SIZE,
      directories.length > LISTING_CHUNK);
    return { path: resolvedPath, directories: items, ...(nextOffset !== undefined ? { nextOffset } : {}) };
  }
  async createWorkspaceDirectory(target: WorkspaceEndpoint, parentPath: string, name: string): Promise<string> {
    if (!target || typeof target !== 'object') throw new Error('Invalid workspace endpoint');
    if (typeof parentPath !== 'string' || !parentPath.startsWith('/')) throw new Error(t('backend.invalidFolderParent'));
    if (typeof name !== 'string' || !name.trim() || name === '.' || name === '..' || /[/\x00-\x1f\x7f]/.test(name)
        || name.includes(SEP) || Buffer.byteLength(name) > 255) throw new Error(t('backend.invalidFolderName'));
    const { kind, host, port } = target;
    const workspace = validateWorkspace({ id: 'directory-browser', name: 'Directory browser', cwd: parentPath, kind, host, port });
    const path = `${workspace.cwd.replace(/\/+$/, '')}/${name}`;
    validateWorkspace({ ...workspace, cwd: path });
    // Use a single mkdir in the chosen parent. Existing entries are never replaced.
    const child = q(`./${name}`);
    const script = `cd -L ${q(workspace.cwd)} || exit 1
if message=$(mkdir ${child} 2>&1); then exit 0; fi
if [ -e ${child} ] || [ -L ${child} ]; then
  message=${q(t('backend.folderNameExists'))}
fi
printf '%s\\n' "$message" >&2
exit 1`;
    await this.transport.run(workspace, script, { tag: 'workspace.create_directory' });
    return path;
  }
  /** Settings → Usage: a CLI's transcripts on the machine (usage-scan.ts), then the requests in their new bytes. */
  listUsage(target: HistoryTarget, cli: UsageCli) { return listUsageFiles(this.transport, target, cli); }
  readUsage(target: HistoryTarget, plans: UsageReadPlan[], cli: UsageCli) { return readUsageFiles(this.transport, target, plans, cli); }
  readClaudeProfile(endpoint: WorkspaceEndpoint) { return readClaudeAccountProfile(this.transport, endpoint); }
  async discoverHistoryProjects(target: HistoryTarget): Promise<HistoryScan> {
    return diagnostic.operation('backend.history_projects', { targetKind: target?.kind, agent: target?.agent }, async () => {
      const cli = this.cli(target ?? {});
      return cli ? cli.scanHistory(validateWorkspace({ id: 'history-discovery', name: 'History discovery', cwd: '~', kind: target.kind, host: target.host, port: target.port }))
        : scanHistoryProjects(target, this.transport);
    });
  }
  async discover(workspace: Workspace, baselines?: ReplyBaselines): Promise<WorkspaceDiscovery> {
    const cli = this.cli(workspace);
    if (cli) return cli.discover(workspace, baselines);
    const outcome = (patch: { okAt?: number; failedAt?: number; error?: string }) =>
      this.discoveries.set(workspace.id, { ...this.discoveries.get(workspace.id), ...patch });
    return this.discoverNow(workspace, baselines).then(result => { outcome({ okAt: Date.now() }); return result; }, error => {
      if (!(error instanceof WorkspaceChangedError)) {
        outcome({ failedAt: Date.now(), error: String(error instanceof Error ? error.message : error).split('\n')[0].slice(0, 300) });
      }
      throw error;
    });
  }
  private async discoverNow(workspace: Workspace, baselines?: ReplyBaselines): Promise<WorkspaceDiscovery> {
    return diagnostic.operation('backend.discover', { workspaceId: workspace.id }, async () => {
    const locating = this.locate(workspace);
    const revision = this.revision(workspace.id);
    const location = await locating;
    this.endpointBilling?.observe(workspace, location.claudeDir);
    this.assertCurrentWorkspace(workspace, revision);
    let index = this.historyIndexes.get(workspace.id);
    if (!index) { index = new HistoryIndex(this.options.historyIndexStore?.forWorkspace(workspace, location)); this.historyIndexes.set(workspace.id, index); }
    // A folder whose history the user has not asked for lists only running Lectern panes,
    // titled from their own transcripts: a separate index of just those, never saved.
    let history: Awaited<ReturnType<HistoryIndex['scan']>>, machinePanes: InternalPane[];
    if (workspace.historyScan === false) {
      machinePanes = await this.probe(workspace);
      const running = [...new Set(machinePanes.flatMap(p => p.active || p.identityError ? [p.sessionId, p.boundSessionId] : []))]
        .filter((id): id is string => !!id);
      let runningIndex = this.runningHistoryIndexes.get(workspace.id);
      if (!runningIndex) { runningIndex = new HistoryIndex(); this.runningHistoryIndexes.set(workspace.id, runningIndex); }
      history = running.length ? await runningIndex.scan(this.transport, workspace, location.projectDirs, location.cwdAliases, running)
        : { files: [], truncated: false, limited: false };
    } else [history, machinePanes] = await Promise.all([index.scan(this.transport, workspace, location.projectDirs, location.cwdAliases), this.probe(workspace)]);
    const allPanes = machinePanes;
    const found = new Map<string, SessionInfo>();
    const unknownDirectories = history.files.filter(f => !f.metadata.cwd).length;
    const live = new Set(allPanes.flatMap(p => p.active || p.identityError ? [p.sessionId,p.boundSessionId].filter((id): id is string => !!id) : []));
    const physical = selectPhysicalHistory(history.files, location.cwdAliases, live);
    const layouts = new Map<string, PhysicalHistoryPages>();
    for (const selected of physical.sessions) {
      const {id, file:{path,inode,size}} = selected;
      // No prompt and no reply (cost records, a model switch, an unused new
      // chat): not part of the folder's history. A running pane still shows it.
      if (selected.file.metadata.contentless && !selected.previous.length && !live.has(id)) continue;
      const metadata = selected.file.id === id ? selected.file.metadata : history.files.find(f => f.id === id && location.cwdAliases.includes(f.metadata.cwd ?? ''))!.metadata;
      if (selected.previous.length || selected.file.id !== id) layouts.set(this.key(workspace,id),new PhysicalHistoryPages(selected));
      const info: SessionInfo = { id, ...(selected.previous.length && {historySegmentCount:selected.previous.length+1,historySourceIds:selected.previous.map(p=>p.file.id)}), title: metadata.title ?? t('backend.newConversation'), titleSource: metadata.titleSource, forkParentId: metadata.forkParentId, path, updatedAt: metadata.updatedAt, mapping: 'unbound' };
      // No extra transcript I/O for old history or an unchanged file. Renderer
      // hints are positions only; file paths always come from verified discovery.
      const previous = baselines?.[id];
      info.replyProgress = { inode, offset: size, ...(previous?.inode === inode && previous.offset > size && { reset: true }) };
      if (previous && (previous.inode === inode || previous.inode === 'missing' && previous.offset === 0) &&
          Number.isSafeInteger(previous.offset) && previous.offset >= 0 && previous.offset < size) {
        info.replyProgress = await new TranscriptPages(this.transport, workspace, id, [path]).replyProgress(inode, size, previous.offset);
      }
      found.set(id, info);
    }
    const panes = allPanes.filter(p => this.paneBelongs(p, location, !!p.sessionId && found.has(p.sessionId)));
    const activeMappings = new Map<string, InternalPane[]>();
    for (const pane of panes) {
      if (!pane.sessionId || !pane.active) continue;
      const group = activeMappings.get(pane.sessionId) ?? [];
      group.push(pane); activeMappings.set(pane.sessionId, group);
    }
    for (const [sessionId, mapped] of activeMappings) {
      const pane = mapped[0];
      const info: SessionInfo = found.get(sessionId) ?? { id: sessionId, title: t('backend.newConversation'), mapping: 'unbound' };
      if (!info.path && mapped.length === 1 && pane.boundCwd && location.cwdAliases.includes(pane.boundCwd)) {
        // Claude can persist /rename before its first user turn supplies a cwd.
        // The managed pane proves project membership for this otherwise anonymous file.
        const empty = history.files.find(file => file.id === sessionId && !file.metadata.cwd && file.metadata.titleSource === 'custom');
        if (empty?.metadata.title) Object.assign(info, { title: empty.metadata.title, titleSource: 'custom' });
      }
      if (mapped.length === 1) { info.paneId = pane.id; info.mapping = pane.managed ? 'exact' : 'manual'; info.explicitlyBound = pane.explicitlyBound; }
      found.set(info.id, info);
    }
    for (const pane of panes) {
      if (!pane.identityError || !pane.sessionId || found.has(pane.sessionId)) continue;
      const previous = this.sessions.get(this.key(workspace, pane.sessionId));
      if (previous) found.set(pane.sessionId, { ...previous, paneId: undefined, mapping: 'unbound' });
    }
    const sessions = [...found.values()].sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''));
    await this.applyNavigationStatuses(workspace, sessions, panes);
    // Do not let a slow pre-edit/pre-launch scan delete or replace newer entries.
    this.assertCurrentWorkspace(workspace, revision);
    for (const key of this.sessions.keys()) {
      if (key.startsWith(workspace.id + ':') && !found.has(key.slice(workspace.id.length + 1))) {
        diagnostic.event('backend.mapping.removed', { workspaceId: workspace.id, sessionId: key.slice(workspace.id.length + 1), previousPaneId: this.sessions.get(key)?.paneId });
        this.sessions.delete(key);
        this.resetRead(workspace.id, key.slice(workspace.id.length + 1));
      }
    }
    for (const key of new Set([...this.physicalPages.keys(), ...layouts.keys()])) {
      if (!key.startsWith(workspace.id + ':')) continue;
      const next = layouts.get(key), old = this.physicalPages.get(key);
      // A poll can request this proof itself after the tip was replaced.
      // Invalidate the old bytes without closing that reader. A concurrent
      // poll still has to match the layout key before publishing its cursor.
      if (old?.key !== next?.key && this.cursors.has(key)) this.clearReadBuffers(key);
      if (next) this.physicalPages.set(key,next); else this.physicalPages.delete(key);
    }
    for (const info of sessions) {
      const previous = this.sessions.get(this.key(workspace, info.id));
      if (previous?.paneId !== info.paneId || previous?.mapping !== info.mapping) diagnostic.event('backend.mapping.changed', { workspaceId: workspace.id, sessionId: info.id, previousPaneId: previous?.paneId, paneId: info.paneId, previousMapping: previous?.mapping, mapping: info.mapping });
      this.sessions.set(this.key(workspace, info.id), info);
    }
    const diagnostics = [...physical.notes];
    if (history.truncated) diagnostics.push('History discovery is limited to 1,000 files; older sessions may be omitted.');
    if (history.limited) diagnostics.push(t('backend.historyBudget'));
    const cwdNotice = missingCwdNotice(history.files);
    if (cwdNotice) diagnostics.push(cwdNotice);
    if ([...activeMappings.values()].some(group => group.length > 1)) diagnostics.push(t('backend.boundTwice'));
    if (!sessions.length && panes.some(p => p.active && !p.sessionId)) diagnostics.push(t('backend.unboundTerminal'));
    diagnostic.event('backend.discovery.result', { workspaceId: workspace.id, cwd: location.cwd, sessionCount: sessions.length, historyCount: sessions.filter(s => s.path).length, activeMappedCount: sessions.filter(s => s.paneId).length, paneCount: panes.length, unknownDirectories, diagnostics, mappings: sessions.map(s => ({ sessionId: s.id, paneId: s.paneId, mapping: s.mapping })) });
    return { workspace: { ...workspace, cwd: location.cwd }, sessions, panes, diagnostic: diagnostics.join(' ') || undefined };
    });
  }
  private async getSession(workspace: Workspace, sessionId: string): Promise<SessionInfo> {
    assertSessionId(sessionId);
    const cli = this.cli(workspace);
    if (cli) {
      // Another CLI's conversations come from its own index and panes (settings files, for one).
      const session = (await cli.discover(workspace)).sessions.find(item => item.id === sessionId);
      if (!session) throw new Error('Session does not belong to this workspace');
      return session;
    }
    const locating = this.locate(workspace);
    const revision = this.revision(workspace.id);
    await locating;
    this.assertCurrentWorkspace(workspace, revision);
    let session = this.sessions.get(this.key(workspace, sessionId));
    if (!session) { await this.discover(workspace); session = this.sessions.get(this.key(workspace, sessionId)); }
    this.assertCurrentWorkspace(workspace, revision);
    if (!session) throw new Error('Session does not belong to this workspace');
    return session;
  }
  conversationSettings(workspace: Workspace, sessionId: string): ConversationSettingsRecord | undefined {
    assertSessionId(sessionId);
    return this.options.conversationSettings?.get(workspace, sessionId);
  }
  /** The settings files applied before on the folder's machine for its CLI (paths only, newest first): the settings
   * dialog's list. */
  recentSettingsFiles(workspace: Workspace): string[] {
    return this.options.conversationSettings?.recentFiles?.(workspace, cliOf(workspace)) ?? [];
  }
  /** `file` applied from the settings dialog (it passed the check), first in that list; or (`remove`) taken off it. */
  async rememberSettingsFile(workspace: Workspace, file: string, remove = false): Promise<string[]> {
    const normalized = normalizeSettingsPath(file);
    if (!normalized) throw new Error(t('conversationSettings.path'));
    return await this.options.conversationSettings?.rememberFile?.(workspace, cliOf(workspace), normalized, remove) ?? [];
  }
  defaultSettingsFiles() {
    return this.options.conversationSettings?.defaultFilesList?.() ?? [];
  }
  async setDefaultSettingsFiles(target: WorkspaceEndpoint, files: unknown) {
    return await this.options.conversationSettings?.setDefaultFiles?.(target, files) ?? {};
  }
  recentSettingsFilesForMachine(target: WorkspaceEndpoint) {
    return this.options.conversationSettings?.recentFilesForMachine?.(target) ?? {};
  }
  flushConversationSettings(): Promise<void> {
    return this.options.conversationSettings?.flush?.() ?? Promise.resolve();
  }
  async saveConversationSettings(workspace: Workspace, sessionId: string, file: string | null) {
    await this.getSession(workspace, sessionId);
    await this.options.conversationSettings?.save(workspace, sessionId, normalizeSettingsPath(file));
  }
  private async inheritSettings(workspace: Workspace, location: Location, panes: InternalPane[]) {
    const store = this.options.conversationSettings;
    if (!store) return;
    for (const pane of panes) {
      const id = pane.native?.sessionId;
      const previous = pane.previousSessionId === id ? pane.boundSessionId : pane.previousSessionId ?? pane.boundSessionId;
      if (!id || !previous || id === previous || !this.paneBelongs(pane, location) || store.get(workspace, id)) continue;
      const saved = store.get(workspace, previous);
      // A managed pane from before this feature started with the inline layer.
      const record = pane.processSettings ?? (saved && pane.managed ? { settingsFile: null } : saved);
      if (record) await store.save(workspace, id, record.settingsFile, true);
    }
  }
  private get nativeCli() {
    const executable = this.options.claudeCommand;
    // Programmatic custom commands are demo/test doubles. A binary named
    // claude accepts the same launch flags as the regular CLI.
    return !executable || basename(executable) === 'claude';
  }
  private invocationSettings(location: Location, statusLineFor?: string, nonce = randomUUID().replace(/-/g, ''), defaultMode?: DefaultPermissionMode) {
    const callback = statusLineFor && this.nativeCli ? statusLineLaunch(statusLineFor, nonce, location.tmuxVersion) : undefined;
    const hooks = callback && this.launchPreferences.dialogHooks ? dialogHookSettings(nonce) : undefined;
    const settings = this.nativeCli ? launchSettings({ statusLine: callback && JSON.parse(callback.settings), ...this.launchPreferences, hooks, ...(defaultMode && { defaultMode }) }) : undefined;
    return { callback, hooks, nonce, settings };
  }
  async inspectConversationSettings(workspace: Workspace, file: string | null, options: { launch?: boolean; sessionId?: string; nonce?: string } = {}): Promise<SettingsFileValidation> {
    const cli = this.cli(workspace);
    if (cli) return cli.inspectSettings(workspace, file, !!options.launch);
    try {
      const normalized = normalizeSettingsPath(file);
      if (!normalized && !options.launch) return { settingsFile: null, overrides: [] };
      const location = await this.locate(workspace, false);
      const { settings } = this.invocationSettings(location, options.sessionId ?? randomUUID(), options.nonce);
      return (await inspectSettingsFiles(this.transport, workspace, location, normalized, settings ?? {}, !!options.launch)).validation;
    } catch (error) {
      return { settingsFile: null, overrides: [], error: error instanceof Error ? error.message : t('conversationSettings.unreadable') };
    }
  }
  /** Resolve the executable once, then stage custom settings without putting
   * their bytes in the command or substituting for the normal Claude config. */
  private async claudeInvocation(workspace: Workspace, location: Location, options: {
    statusLineFor?: string; nonce?: string; settingsFile?: string | null; fileId?: string; defaultMode?: DefaultPermissionMode;
  } = {}) {
    const executable = this.options.claudeCommand ?? 'claude';
    const missing = q(this.toolsMessage(workspace, ['claude']));
    const resolution = await this.transport.run(workspace, `command -v ${q(executable)} || { printf '%s\\n' "\${lectern_claude_path_error:-$(printf '%s' ${missing})}" >&2; exit 1; }`, { tag: 'claude.executable', maxBytes: 8192 });
    const resolvedExecutable = resolution.stdout.toString('utf8').trim();
    if (!resolvedExecutable.startsWith('/') || /[\x00-\x1f\x7f]/.test(resolvedExecutable)) throw new Error('Claude must resolve to one absolute executable path on the target');
    const { callback, hooks, nonce, settings } = this.invocationSettings(location, options.statusLineFor, options.nonce, options.defaultMode);
    const file = normalizeSettingsPath(options.settingsFile ?? null);
    let staged: PrivateSettingsFile | undefined;
    if (file) {
      try {
        const { custom } = await inspectSettingsFiles(this.transport, workspace, location, file, {}, false);
        staged = await writePrivateSettings(this.transport, workspace, mergeSettings(custom!, settings ?? {}), options.fileId);
      } catch (error) {
        throw new Error(t('conversationSettings.launchFile', { file, reason: error instanceof Error ? error.message : t('conversationSettings.unreadable') }));
      }
    }
    const arg = staged?.path ?? (settings && JSON.stringify(settings));
    // Existing tmux servers may have an older PATH than this SSH connection: the pane sets the same one as Lectern's
    // commands (with the CLIs' directories, transport.ts), its Claude Code's directory first.
    const environment = `${this.transport.environment(workspace)}export PATH=${q(posix.dirname(resolvedExecutable))}:"$PATH"; ${callback ? callback.register + '; ' : ''}${hooks ? dialogHookPrefix(nonce) : ''}`;
    return { argv: [resolvedExecutable, ...(this.options.claudeArgs ?? [])], settingsArgs: arg ? ['--settings', arg] : [], environment, staged };
  }
  private async launchCommand(workspace: Workspace, location: Location, sessionId: string, resume: boolean,
    title: string | undefined, choices: LaunchChoices, settingsFile: string | null, nonce?: string, bypass = false, defaultMode?: DefaultPermissionMode) {
    // A temporary rename (`title`) never runs with full access; a new chat may (its model and effort too).
    const flags = [...(resume || title !== undefined ? [] : launchChoiceArgs(choices)), ...(bypass && title === undefined ? [BYPASS_FLAG] : [])];
    const invocation = await this.claudeInvocation(workspace, location, { statusLineFor: title === undefined ? sessionId : undefined, nonce, settingsFile, fileId: sessionId, defaultMode });
    const command = [...invocation.argv, ...invocation.settingsArgs, ...flags, resume ? '--resume' : '--session-id', sessionId, ...(title === undefined ? [] : ['--name', title])].map(q).join(' ');
    // The live preview uses Claude Code's 256-colour markers when available.
    const colours = 'export COLORTERM="${COLORTERM:-truecolor}"; ';
    return { command: `${invocation.environment}${colours}exec ${command}`, staged: invocation.staged };
  }
  /** Model lists exclude per-project settings, hooks and MCP servers. */
  private machineWorkspace(workspace: Workspace): Workspace {
    const identity = JSON.stringify([workspace.kind, workspace.host, workspace.port, null]);
    return { ...workspace, id: 'models-' + createHash('sha256').update(identity).digest('hex'), name: 'Model list', cwd: '~', historyScan: false };
  }
  private async probeSettings(workspace: Workspace, file: string | null, requireValid = !!file) {
    const machine = this.machineWorkspace(workspace);
    await this.requireTools(machine, ['tmux', 'claude']);
    const location = await this.locate(machine);
    const invocation = await this.claudeInvocation(machine, location, { settingsFile: file });
    try {
      const command = [...invocation.argv, ...PROBE_ARGS, ...invocation.settingsArgs].map(q).join(' ');
      const script = `${invocation.environment}cd ~ || exit 1\nprintf '%s' ${q(PROBE_INPUT)} | ${command}${file ? ' 2>/dev/null' : ''}`;
      const { stdout } = await this.transport.run(machine, script, { tag: 'claude.model_probe', cancelOnDispose: true, privateContent: true, timeoutMs: 45_000, maxBytes: 8 * 1024 * 1024 });
      const reply = stdout.toString('utf8');
      const issues = modelProbeSettingsErrors(reply, invocation.staged?.path, file ?? undefined);
      return { issues, catalog: requireValid && issues.length ? undefined : parseModelProbe(reply) };
    } catch (error) {
      if (!file) throw error;
      throw new Error(t('conversationSettings.cliFailed'));
    } finally { await invocation.staged?.remove().catch(() => {}); }
  }
  async validateConversationSettings(workspace: Workspace, file: string | null) {
    const cli = this.cli(workspace);
    if (cli) return cli.validateSettings(workspace, file);
    const validation = await this.inspectConversationSettings(workspace, file);
    if (validation.error) return { validation };
    try {
      const { issues, catalog } = await this.probeSettings(workspace, validation.settingsFile, true);
      return { validation: { ...validation, ...(issues.length && { issues }) }, catalog };
    } catch {
      return { validation: { ...validation, error: t('conversationSettings.cliFailed') } };
    }
  }
  async probeModelCatalog(workspace: Workspace, file: string | null = null): Promise<ModelCatalog> {
    const cli = this.cli(workspace);
    if (cli) { await this.pathSettled(workspace); return cli.modelCatalog(workspace, file); }
    return diagnostic.operation('backend.model_probe', { workspaceId: workspace.id, kind: workspace.kind, host: workspace.host }, async () => {
      const { catalog } = await this.probeSettings(workspace, file);
      if (!catalog) throw new Error(t('conversationSettings.cliFailed'));
      diagnostic.event('backend.model_probe.result', { workspaceId: workspace.id, version: catalog.version, models: catalog.models.length,
        ...(!file && { defaults: catalog.defaults }) });
      return catalog;
    });
  }
  private async launch(workspace: Workspace, sessionId: string, resume: boolean, name?: string, choices: LaunchChoices = {}, selectedFile?: string | null, nonce?: string,
    bypass = false, defaultMode?: DefaultPermissionMode): Promise<ResumedSession> {
    return diagnostic.operation('backend.launch', { workspaceId: workspace.id, sessionId, action: `${resume ? 'resume' : 'create'}${bypass ? '-bypass' : ''}` }, async () => {
    // A new or resumed conversation needs both: refuse with what to install, not a shell error.
    await this.requireTools(workspace, ['tmux', 'claude']);
    const location = await this.locate(workspace);
    const runtimeKey = workspaceSignature(workspace);
    if (getDiagnosticsInfo().enabled && !this.loggedRuntimes.has(runtimeKey)) {
      this.loggedRuntimes.add(runtimeKey);
      if (this.options.claudeCommand) diagnostic.event('backend.runtime', { workspaceId: workspace.id, executable: this.options.claudeCommand, customExecutable: true, versionProbeSkipped: true });
      else {
        try {
          const runtime = await this.transport.run(workspace, `command -v claude; claude --version`, { tag: 'claude.version', timeoutMs: 5000, maxBytes: 8192 });
          const [executable, ...version] = runtime.stdout.toString('utf8').trim().split('\n');
          diagnostic.event('backend.runtime', { workspaceId: workspace.id, executable, claudeVersion: version.join(' ').slice(0, 512) });
        } catch (error) { diagnostic.event('backend.runtime.unavailable', { workspaceId: workspace.id, error: errorDetails(error) }, 'warn'); }
      }
    }
    const discovery = await this.discover(workspace);
    if (resume && discovery.panes.some(pane => (pane.sessionId === sessionId || 'boundSessionId' in pane && pane.boundSessionId === sessionId) && 'identityError' in pane && pane.identityError)) {
      throw new SessionMappingError(t('backend.resumeIdentityUnverified'));
    }
    if (discovery.panes.filter(pane => pane.sessionId === sessionId && pane.active).length > 1) throw new Error('Multiple live Claude panes claim this session; resolve the conflicting tmux bindings before resuming');
    const existing = discovery.sessions.find(s => s.id === sessionId);
    if (existing?.paneId) return existing;
    if (resume && !existing?.path) throw new Error('Cannot resume a missing transcript');
    const file = normalizeSettingsPath(resume ? this.conversationSettings(workspace, sessionId)?.settingsFile ?? null : selectedFile ?? null);
    const { command: shellCommand, staged } = await this.launchCommand(workspace, location, sessionId, resume, undefined, choices, file, nonce, bypass, defaultMode);
    let paneId: string | undefined;
    try {
    // exec prevents a failed/exited Claude process from falling back into an interactive shell.
    // With full access the pane outlives a refusal (set in the same tmux command, before the server
    // can see the process go), so that startBypass reads why.
    const session = name ?? `lectern-${sessionId.slice(0, 8)}-${randomUUID().slice(0, 6)}`;
    const script = this.tmux('new-session', '-d', '-P', '-F', '#{pane_id}', '-x', '120', '-y', '40', '-s', session, '-c', location.cwd, `sh -c ${q(shellCommand)}`,
      ...(bypass ? [';', 'set-option', '-w', '-t', session, 'remain-on-exit', 'on'] : []));
    this.touchWorkspace(workspace.id);
    const revision = this.revision(workspace.id);
    const { stdout } = await this.transport.run(workspace, script);
    const created = stdout.toString('utf8').trim(); assertPaneId(created);
    paneId = created;
    await this.writeBinding(workspace, location, sessionId, paneId, 'exact', file, bypass);
    const bypassUnavailable = bypass ? await this.startBypass(workspace, paneId, !resume) : undefined;
    if (staged) await this.waitForSettingsStartup(workspace, paneId);
    if (!resume) await this.options.conversationSettings?.save(workspace, sessionId, file);
    this.assertCurrentWorkspace(workspace, revision);
    this.touchWorkspace(workspace.id);
    const info: SessionInfo = { ...(existing ?? { id: sessionId, title: t('backend.newConversation') }), paneId, mapping: 'exact' };
    this.sessions.set(this.key(workspace, sessionId), info);
    diagnostic.event('backend.launch.bound', { workspaceId: workspace.id, sessionId, paneId, cwd: location.cwd, mapping: 'exact', resume, bypass, ...(bypassUnavailable && { bypassUnavailable }) });
    return bypassUnavailable ? { ...info, bypassUnavailable } : info;
    } catch (error) {
      if (paneId) await this.transport.run(workspace, this.tmux('kill-pane', '-t', paneId), { tag: 'settings.launch.failed' }).catch(() => {});
      throw error;
    } finally { await staged?.remove().catch(() => {}); }
    });
  }
  private async waitForSettingsStartup(workspace: Workspace, paneId: string) {
    const alive = this.tmux('display-message', '-p', '-t', paneId, '#{pane_dead}');
    const capture = this.tmux('capture-pane', '-p', '-t', paneId);
    // new-session returns before exec. Wait until Claude has drawn its screen,
    // including a trust prompt or settings error, before removing its argv file.
    await this.transport.run(workspace, `for i in $(seq 1 300); do
  [ "$(${alive} 2>/dev/null)" = 0 ] || exit 1
  if ${capture} 2>/dev/null | grep -q '[^[:space:]]'; then exit 0; fi
  sleep 0.1
done
exit 1`, { tag: 'settings.launch.ready', timeoutMs: 35_000, maxBytes: 0 }).catch(() => {
      throw new Error(t('conversationSettings.launchReady'));
    });
  }
  /** A start with full access (`launch`, its pane kept once its process exits): a refusal (as root) shows
   * a line and exits at once; the pane, its last screen read, then goes with the error. Otherwise Claude
   * Code draws its consent (a card answers it) or the conversation, and from then on the pane goes with
   * its process as usual. Without the consent, the footer then tells the mode it took: settings can turn
   * full access off (bypass-launch.ts). A failed read leaves the pane as it is. */
  private async startBypass(workspace: Workspace, paneId: string, created = false): Promise<ResumedSession['bypassUnavailable']> {
    const capture = this.tmux('capture-pane', '-p', '-t', paneId), usual = this.tmux('set-option', '-w', '-t', paneId, 'remain-on-exit', 'off');
    let output: string;
    try {
      output = (await this.transport.run(workspace, `for i in $(seq 1 300); do
  dead=$(${this.tmux('display-message', '-p', '-t', paneId, '#{pane_dead}')} 2>/dev/null) || { echo gone; exit 0; }
  if [ "$dead" = 1 ]; then
    echo exited
    printf 'uid=%s\n' "$(id -u)"
    printf 'sandbox=%s\n' "$({ ${this.tmux('show-environment', '-t', paneId, 'IS_SANDBOX')} || ${this.tmux('show-environment', '-g', 'IS_SANDBOX')}; } 2>/dev/null | head -n 1)"
    ${this.tmux('capture-pane', '-p', '-S', '-', '-t', paneId)} 2>/dev/null; exit 0
  fi
  case "$(${capture} 2>/dev/null)" in
    (*'WARNING: Claude Code running in Bypass Permissions mode'*) ${usual} 2>/dev/null; echo consent; exit 0;;
    (*❯*) ${usual} 2>/dev/null; echo started; exit 0;;
  esac
  sleep 0.1
done
${usual} 2>/dev/null; echo timeout`, { tag: 'bypass.launch.ready', timeoutMs: 45_000, maxBytes: 64 * 1024 })).stdout.toString('utf8');
    } catch (error) {
      diagnostic.event('backend.bypass.unread', { workspaceId: workspace.id, paneId, error: errorDetails(error) }, 'warn');
      await this.transport.run(workspace, `${usual} 2>/dev/null; true`, { tag: 'bypass.launch.usual' }).catch(() => {});
      return;
    }
    const [state = '', ...rest] = output.split('\n');
    // Exited: who ran it and the pane's IS_SANDBOX (session, else global), then its screen and history.
    const root = state === 'exited' && rest[0] === 'uid=0' && rest[1] !== 'sandbox=IS_SANDBOX=1';
    diagnostic.event('backend.bypass.start', { workspaceId: workspace.id, paneId, state, ...(state === 'exited' && { root }) });
    if (state === 'exited' || state === 'gone') throw new Error(bypassRefusal(rest.slice(state === 'exited' ? 2 : 0).join('\n'), root, created));
    if (state !== 'started') return;
    for (const end = Date.now() + 10_000; Date.now() < end; await new Promise(resolve => setTimeout(resolve, 300))) {
      const screen = await this.transport.run(workspace, capture, { tag: 'bypass.launch.mode', maxBytes: 256 * 1024 }).then(result => result.stdout.toString('utf8'), () => '');
      const mode = bypassStartMode(screen);
      if (mode) return mode.started ? undefined : { mode: mode.mode, ...(mode.notice && { notice: mode.notice }) };
    }
  }
  /** The working changes of the folder's git repository. A local macOS folder inside
   * Desktop, Documents, … is read only when the user asks (`explicit`). */
  async gitChanges(workspace: Workspace, explicit = false): Promise<GitChangesResult> {
    validateWorkspace(workspace);
    if (!explicit && privacyGuarded(workspace)) return { kind: 'guarded' };
    const key = JSON.stringify([workspace.id, hostKey(workspace), workspace.cwd]);
    const pending = (!explicit && this.gitReads.get(key)) || gitChanges(this.transport, workspace);
    this.gitReads.set(key, pending);
    try {
      const changes = await pending;
      return changes ? { kind: 'repo', changes } : { kind: 'none' };
    } finally {
      if (this.gitReads.get(key) === pending) this.gitReads.delete(key);
    }
  }
  /** A pasted or dropped file, copied into the target's temporary directory; its path there. */
  uploadAttachment(workspace: Workspace, name: string, data: Buffer): Promise<string> {
    return uploadAttachment(this.transport, validateWorkspace(workspace), name, data);
  }
  /** A new conversation. Model and effort choices apply to this session only.
   * `bypass`: with full access, as resumeSession's (a refusal throws, another mode is told). */
  async createSession(workspace: Workspace, choices: LaunchChoices = {}, file: string | null = null, launch?: { id: string; nonce: string }, bypass = false): Promise<ResumedSession> {
    const cli = this.cli(workspace);
    if (cli) return cli.createSession(workspace, launch, choices, file, bypass);
    if (launch) assertSessionId(launch.id);
    return this.launch(workspace, launch?.id ?? randomUUID(), false, undefined, choices, file, launch?.nonce, bypass);
  }
  async renameSession(workspace: Workspace, sessionId: string, value: string): Promise<SessionInfo> {
    const cli = this.cli(workspace);
    if (cli) return cli.renameSession(workspace, sessionId, value);
    const title = normalizeSessionTitle(value);
    return this.withInput(workspace, sessionId, async () => {
      const discovery = await this.discover(workspace);
      const session = discovery.sessions.find(item => item.id === sessionId);
      if (!session) throw new Error(t('backend.sessionNotFound'));
      if (session.titleSource === 'custom' && session.title === title) return session;
      const location = await this.locate(workspace);
      const revision = this.configRevision(workspace.id);
      const paths = this.transcriptPaths(session, location);
      const readTitle = () => readRecentCustomTitle(this.transport, workspace, sessionId, paths);
      let confirmed: string | undefined;
      if (session.paneId) {
        if (session.status !== 'idle') throw new Error(t('backend.renameWhenIdle'));
        const before = await readTitle();
        await this.submitText(workspace, sessionId, '/rename ' + title, session.paneId);
        // Claude can resolve a collision with another running session by adding
        // a suffix. Return its actual persisted name and never resend the command.
        const deadline = Date.now() + 10000;
        do {
          const current = await readTitle();
          if (current && (current === title || current !== before)) {
            confirmed = current;
            break;
          }
          await new Promise(resolve => setTimeout(resolve, 200));
        } while (Date.now() < deadline);
        if (!confirmed) throw new Error(t('backend.renameUnconfirmed'));
      } else {
        if (!session.path || session.status !== 'history') throw new Error(t('backend.renameStateUnknown'));
        const file = this.conversationSettings(workspace, sessionId)?.settingsFile ?? null;
        const { command, staged } = await this.launchCommand(workspace, location, sessionId, true, title, {}, file);
        try { await renameInactiveSession(this.transport, workspace, sessionId, title, location, command, async () => (await readTitle()) === title); }
        finally { await staged?.remove().catch(() => {}); }
        confirmed = title;
      }
      this.assertCurrentWorkspaceConfiguration(workspace, revision);
      this.touchWorkspace(workspace.id);
      const key = this.key(workspace, sessionId);
      const updated: SessionInfo = { ...(this.sessions.get(key) ?? session), title: confirmed, titleSource: 'custom' };
      this.sessions.set(key, updated);
      return updated;
    });
  }
  /** `bypass`: with --dangerously-skip-permissions (startBypass: a refusal throws, another mode is told). */
  async resumeSession(workspace: Workspace, sessionId: string, nonce?: string, options: ResumeOptions = {}): Promise<ResumedSession> {
    const cli = this.cli(workspace);
    if (cli) return cli.resumeSession(workspace, sessionId, !!options.bypass, this.conversationSettings(workspace, sessionId)?.settingsFile ?? null, options.launchChoices);
    assertSessionId(sessionId);
    return this.withInput(workspace, sessionId, () => this.launch(workspace, sessionId, true, undefined, {}, undefined, nonce, options.bypass === true));
  }
  /** A CLI that takes the model and effort only at launch (Antigravity CLI through an enterprise model gateway):
   * restart the running conversation with other `choices` (CliBackend.relaunch), its settings file as before;
   * `bypass`: how it ran. */
  async relaunchSession(workspace: Workspace, sessionId: string, paneId: string, panePid: number, choices: LaunchChoices, bypass: boolean): Promise<SessionInfo> {
    const cli = this.cliOnly(workspace);
    return this.withInput(workspace, sessionId, () => cli.relaunch(workspace, sessionId, { paneId, pid: panePid }, choices, bypass,
      this.conversationSettings(workspace, sessionId)?.settingsFile ?? null));
  }
  /** What such a conversation runs with, remembered for its next resume (conversation-settings.json's agyLaunch). */
  async saveLaunchChoices(workspace: Workspace, sessionId: string, choices: LaunchChoices) {
    assertSessionId(sessionId);
    await this.options.conversationSettings?.saveAgyLaunch?.(workspace, sessionId, choices);
  }
  launchChoices(workspace: Workspace, sessionId: string): LaunchChoices | undefined {
    assertSessionId(sessionId);
    return this.options.conversationSettings?.agyLaunch?.(workspace, sessionId);
  }
  pendingFork(workspace: Workspace, sessionId: string) {
    const scope = sessionSettingsTarget(workspace);
    for (const record of this.forks.values()) if (!record.completed && record.scope === scope && record.source.native?.sessionId === sessionId)
      return {paneId:record.source.id, panePid:record.source.pid};
  }
  async forkSession(workspace: Workspace, sessionId: string, paneId: string, panePid: number): Promise<{ original: SessionInfo; fork: SessionInfo }> {
    const cli = this.cli(workspace);
    if (cli) return cli.forkSession(workspace, sessionId, paneId, panePid);
    assertPaneId(paneId);
    if (!Number.isSafeInteger(panePid) || panePid < 2) throw new Error(t('backend.invalidPanePid'));
    return this.withInput(workspace, sessionId, async () => {
      const location = await this.locate(workspace), revision = this.configRevision(workspace.id);
      const key = JSON.stringify([sessionSettingsTarget(workspace), sessionId, paneId, panePid]);
      const probe = async () => {
        const panes = await this.probe(workspace);
        this.assertCurrentWorkspaceConfiguration(workspace, revision);
        return panes;
      };
      let journal = this.forks.get(key);
      if (!journal) {
        const discovery = await this.discover(workspace), original = discovery.sessions.find(s => s.id === sessionId);
        if (!original?.path) throw new Error(t('backend.forkNeedsTranscript'));
        const source = this.currentPane(await probe(), original, location);
        if (!source?.active || !source.serverInstance || !source.native?.registrationId || source.native.sessionId !== sessionId || source.id !== paneId || source.pid !== panePid || !location.cwdAliases.includes(source.cwd))
          throw new SessionMappingError(t('backend.forkCannotVerify'));
        const sourceView = (await this.navigationViewports(workspace, [source]).catch(() => undefined))?.get(paneId)?.screen ?? '';
        const observedMode = parseExecutionMode(sourceView)?.mode;
        const bypass = observedMode === 'bypassPermissions' || (!observedMode && source.bypass === true);
        const permissionMode: DefaultPermissionMode | undefined = !bypass && observedMode && observedMode !== 'other' && observedMode !== 'readOnly' ? observedMode : undefined;
        journal = { source, scope: sessionSettingsTarget(workspace), known: new Set(discovery.sessions.map(s => s.id)), ...(bypass && { bypass }), ...(permissionMode && { permissionMode }) };
        try {
          await submitNativeFork(this.settingDriver(workspace, sessionId, {
            expected: { panePid, instanceId: runtimeIdentity(workspace, location, source) }, turnControls: true,
            onSwitchDispatch: () => this.forks.set(key, journal!),
          }), paneId, panePid);
        } catch (e) {
          // Only this one-use receipt proves Enter never ran. A disconnect is
          // ambiguous and must retain its recovery journal.
          if (e instanceof NavigationKeyNotSent) this.forks.delete(key);
          throw e;
        }
      }
      const { source, known } = journal;
      const changed = () => new SessionMappingError(t('backend.forkProcessChanged'));
      const target = (panes: InternalPane[]) => {
        const p = panes.find(p => p.id === paneId);
        if (!p || p.pid !== source.pid || p.serverInstance !== source.serverInstance || p.nativeTarget !== source.nativeTarget || p.claudePid !== source.claudePid || !location.cwdAliases.includes(p.cwd)) throw changed();
        if (!p.native || !p.active) return;
        if (p.native.procStart !== source.native!.procStart) throw changed();
        if (p.native.sessionId === sessionId && !journal!.forkId) return;
        if (!p.native.registrationId || known.has(p.native.sessionId) || journal!.forkId && journal!.forkId !== p.native.sessionId ||
            panes.some(other => other.id !== p.id && other.sessionId === p.native!.sessionId && (other.active || other.identityError))) throw changed();
        return p;
      };
      const wait = async <T>(sample: () => Promise<T | undefined>, error: string): Promise<T> => {
        const until = Date.now() + 12000;
        do { const found = await sample(); if (found) return found; await new Promise(r => setTimeout(r, 180)); } while (Date.now() < until);
        throw new Error(error);
      };
      const forkPane = await wait(async () => target(await probe()), t('backend.forkUuidPending'));
      const forkId = forkPane.native!.sessionId;
      return this.withInput(workspace, forkId, async () => {
        if (!journal!.forkId) {
          const files = location.projectDirs.map(dir => `${dir}/${forkId}.jsonl`);
          await wait(async () => {
            const observed = target(await probe());
            if (observed?.sessionId !== forkId) throw changed();
            const view = (await this.navigationViewports(workspace, [observed])).get(paneId)?.screen;
            if (!view || !forkReceipt(view, sessionId, forkId)) return;
            const result = await this.transport.run(workspace, liveTranscriptScript(files, undefined, false), { tag: 'session.fork.lineage' });
            const { data } = decodeFileWindow(result.stdout);
            return hasForkLineage(data, sessionId, forkId) || undefined;
          }, t('backend.forkLineageUnproven'));
          journal!.forkId = forkId;
        }
        // Claude Code rewrites its PID record a few times while the branch settles (busy,
        // the new UUID, its name, idle). A refused guard changed nothing: probe again and
        // retag against the record as it is now, while it still names the fork (3 tries).
        for (let attempt = 1; ; attempt++) {
          const fresh = target(await probe());
          if (!fresh || fresh.native!.sessionId !== forkId) throw changed();
          if (fresh.boundSessionId === sessionId) {
            // Retag only this exact foreground process, never a pane found by
            // timestamp or by cwd. Leave unrelated/manual binding options intact.
            const format = '#{pane_pid}:#{pid}:#{start_time}:#{@lectern_session_id}';
            const identity = this.tmux('display-message', '-p', '-t', paneId, format);
            const retag = this.tmux('set-option', '-p', '-t', paneId, '@lectern_session_id', forkId, ';', 'set-option', '-p', '-t', paneId, '@lectern_fork_origin', sessionId);
            try {
              await this.transport.run(workspace, `set -e\n[ "$(${identity})" = ${q(`${panePid}:${fresh.serverInstance}:${sessionId}`)} ]\n${this.nativeGuard(fresh, location, t('native.presenceChangedNoKeys'))}${retag}`, {tag:'session.fork.rebind'});
            } catch (error) { if (attempt < 3 && keysNotSent(error)) continue; throw error; }
          } else if (fresh.boundSessionId && fresh.boundSessionId !== forkId) throw changed();
          break;
        }
        await this.options.conversationSettings?.inherit?.(workspace, sessionId, forkId);
        this.touchWorkspace(workspace.id);
        // Stable name also covers a transport disconnect after new-session but
        // before its reply: retries can observe that pane without duplicating it.
        const name = `lectern-resume-${forkId}`;
        const panes = await probe();
        const owners = panes.filter(p => p.sessionId === sessionId && p.active);
        if (owners.length > 1) throw changed();
        if (!owners.length && !panes.some(p => p.sessionName === name)) await this.launch(workspace, sessionId, true, name, {}, undefined, undefined, journal!.bypass === true, journal!.permissionMode);
        const originalPane = await wait(async () => {
          const all = await probe();
          if (!target(all)) throw changed();
          const matches = all.filter(p => p.sessionId === sessionId && (p.active || p.identityError));
          if (matches.length > 1) throw changed();
          const p = matches[0];
          if (p?.id !== paneId && p?.active && p.native?.registrationId && p.native.sessionId === sessionId && this.paneBelongs(p, location) && location.cwdAliases.includes(p.cwd)) return p;
        }, t('backend.forkResumePending'));
        const discovery = await this.discover(workspace);
        const original = discovery.sessions.find(s => s.id === sessionId && s.paneId === originalPane.id);
        const fork = discovery.sessions.find(s => s.id === forkId && s.paneId === paneId);
        if (!original || !fork) throw changed();
        journal!.completed = true;
        journal!.known.clear();
        // Keep a bounded replay window for duplicate IPC replies. Expired
        // requests still cannot submit: their source PID no longer owns the UUID.
        if (this.forks.size > 128) for (const [k,j] of this.forks) { if (k !== key && j.completed) { this.forks.delete(k); break; } }
        return { original, fork };
      });
    });
  }
  /** What Lectern last saw running in a folder (discovery, launches, reads) and when its
   * discovery last succeeded or failed. No I/O: for quitting. */
  knownRunning(workspaceId: string): { sessions: SessionInfo[]; okAt?: number; failedAt?: number; error?: string } {
    const sessions = [...this.sessions.entries()].filter(([key, info]) => key.startsWith(workspaceId + ':') && !!info.paneId).map(([, info]) => ({ ...info }));
    return { sessions, ...this.discoveries.get(workspaceId) };
  }
  /** The conversations running in a folder now, with their pane PIDs: one tmux probe and one
   * screen read, no history scan, nothing remembered. For quitting. */
  async runningSessions(workspace: Workspace): Promise<(SessionInfo & { paneId: string; panePid: number })[]> {
    const cli = this.cli(workspace);
    if (cli) return cli.runningSessions(workspace);
    return diagnostic.operation('backend.running_sessions', { workspaceId: workspace.id }, async () => {
      const location = await this.locate(workspace), probed = await this.probe(workspace);
      const panes = probed.filter(pane => this.paneBelongs(pane, location, !!pane.sessionId && !!this.sessions.get(this.key(workspace, pane.sessionId))?.path));
      const mapped = new Map<string, InternalPane[]>();
      for (const pane of panes) if (pane.active && pane.sessionId) mapped.set(pane.sessionId, [...(mapped.get(pane.sessionId) ?? []), pane]);
      const sessions: (SessionInfo & { paneId: string; panePid: number })[] = [];
      // As in discovery: a conversation claimed by two live panes has no pane of its own.
      for (const [id, [pane, ...others]] of mapped) {
        if (others.length) continue;
        const known = this.sessions.get(this.key(workspace, id));
        sessions.push({ ...(known ?? { id, title: t('backend.newConversation') }), id, paneId: pane.id, panePid: pane.pid, mapping: pane.managed ? 'exact' : 'manual' });
      }
      await this.applyNavigationStatuses(workspace, sessions, panes);
      return sessions;
    });
  }
  /** Quitting: close a listed conversation after checking it again. A conversation whose
   * Claude Code is already gone counts as closed; one that moved or changed fails. */
  /** A conversation listed by the quit dialog; `idleOnly`: only while Claude Code says it is idle (no reply, dialog or background work). */
  /** Close a listed conversation (quitting, an account switch); another CLI's gives the conversation to resume it as. */
  async closeListed(workspace: Workspace, sessionId: string, paneId: string, panePid?: number, idleOnly = false): Promise<SessionInfo | null | void> {
    const cli = this.cli(workspace);
    if (cli) return cli.closeSession(workspace, sessionId, paneId, panePid ?? -1, idleOnly, false);
    assertSessionId(sessionId); assertPaneId(paneId);
    const location = await this.locate(workspace), panes = await this.probe(workspace);
    const pane = panes.find(item => item.id === paneId);
    const elsewhere = panes.some(item => item.id !== paneId && item.active && item.sessionId === sessionId && this.paneBelongs(item, location, true));
    if (!pane || pane.dead || (!pane.claudePid && !pane.identityError)) {
      if (elsewhere) throw new SessionMappingError(t('backend.closeBindingChanged'));
      return;
    }
    if (pane.identityError) throw new SessionMappingError(pane.identityError);
    if (pane.sessionId !== sessionId || (panePid !== undefined && pane.pid !== panePid)) throw new SessionMappingError(t('backend.closeBindingChanged'));
    await this.closeSession(workspace, sessionId, paneId, pane.pid, false, idleOnly);
  }
  async closeSession(workspace: Workspace, sessionId: string, expectedPane: string, expectedPid: number, rediscover = true, idleOnly = false): Promise<SessionInfo | null> {
    const cli = this.cli(workspace);
    if (cli) return cli.closeSession(workspace, sessionId, expectedPane, expectedPid, idleOnly);
    assertPaneId(expectedPane);
    if (!Number.isSafeInteger(expectedPid) || expectedPid < 1) throw new Error(t('backend.invalidPid'));
    return diagnostic.operation('backend.close', { workspaceId: workspace.id, sessionId, expectedPane, expectedPid }, () =>
      this.withInput(workspace, sessionId, async () => {
        const location = await this.locate(workspace);
        const session = await this.getSession(workspace, sessionId);
        const pane = this.currentPane(await this.probe(workspace), session, location);
        if (!pane?.active || pane.id !== expectedPane || pane.pid !== expectedPid || !pane.claudePid) {
          throw new SessionMappingError(t('backend.closeBindingChanged'));
        }
        // Still idle by Claude Code's own record, which the kill below is bound to (presenceUnchangedGuard):
        // one that started replying or working in the background meanwhile stays.
        if (idleOnly && (pane.native?.status !== 'idle' || !pane.presenceFingerprint)) throw new Error(t('backend.closeNotIdle'));
        // A TERM gives the native app an opportunity to flush its transcript.
        // This also works during dialogs without typing text into their controls.
        const identity = '#{pane_id}|#{pane_pid}|#{@lectern_session_id}';
        const expected = `${expectedPane}|${expectedPid}|${pane.boundSessionId ?? ''}`;
        // tmux 3.8 and later report an empty #{pane_pid} once the pane's process has
        // exited (remain-on-exit); pane IDs are never reused within a server.
        const exited = `${expectedPane}||${pane.boundSessionId ?? ''}`;
        const getIdentity = this.tmux('display-message', '-p', '-t', expectedPane, identity);
        const proc = pane.claudePid;
        const script = `set -eu
export LC_ALL=C
[ "$(${getIdentity})" = ${q(expected)} ] || { echo ${q(t('backend.closeIdentityChanged'))} >&2; exit 1; }
ps -p ${proc} -o pgid=,tpgid= | awk 'NF == 2 && $1 > 0 && $1 == $2 { found=1 } END { exit !found }' || { echo ${q(t('backend.claudeLeftForeground'))} >&2; exit 1; }
${pane.presenceFingerprint ? presenceUnchangedGuard(location.claudeDir, proc, pane.presenceFingerprint) : ''}
kill -TERM ${proc}
tries=0
while kill -0 ${proc} 2>/dev/null; do
 case "$(ps -p ${proc} -o stat= 2>/dev/null)" in (*Z*) break;; esac
 tries=$((tries + 1)); [ "$tries" -lt 80 ] || { echo ${q(t('backend.claudeStillExiting'))} >&2; exit 1; }
 sleep 0.1
done
${stoppedPaneLookup(this.tmux('list-panes', '-a', '-F', identity + '|#{pane_dead}|#{pane_current_command}'), expectedPane)}
remaining=$(list_target)
expected=${q(expected)}
exited=${q(exited)}
case "$remaining" in
 ('') exit 0;;
 ("$expected|1|"*|"$exited|1|"*|"$expected|0|sh"|"$expected|0|bash"|"$expected|0|zsh"|"$expected|0|dash"|"$expected|0|fish"|"$expected|0|ksh")
   if ! error=$(${this.tmux('kill-pane', '-t', expectedPane)} 2>&1); then
     remaining=$(list_target)
     [ -z "$remaining" ] || { echo "$error" >&2; exit 1; }
   fi;;
 ("$expected|"*) remaining=$(list_target); [ -z "$remaining" ] || { echo ${q(t('backend.otherForegroundProgram'))} >&2; exit 1; };;
 (*) echo ${q(t('backend.closeStoppedIdentity'))} >&2; exit 1;;
esac
remaining=$(list_target)
[ -z "$remaining" ] || { echo ${q(t('backend.paneNotClosed'))} >&2; exit 1; }`;
        await this.transport.run(workspace, script, { tag: 'tmux.close_session', timeoutMs: 16000 });
        // Its recording-hook folder goes with it (dialog-hooks.ts).
        const hooks = this.dialogHooks.bind(this.key(workspace, sessionId), undefined) ?? dialogHookDir(pane.hooksDir, pane.statusMarker?.split(',').at(-1));
        if (hooks) await this.transport.run(workspace, removeDialogHookDir(hooks), { tag: 'hooks.remove', maxBytes: 4096 }).catch(() => {});
        this.touchWorkspace(workspace.id);
        // The read cursor stays: the open chat keeps its transcript and its next
        // read only adds what Claude flushed on exit (a fresh watch resets it anyway).
        this.sessions.delete(this.key(workspace, sessionId));
        // Quitting closes many in a row and reads nothing afterwards.
        if (!rediscover) return null;
        const discovery = await this.discover(workspace);
        return discovery.sessions.find(item => item.id === sessionId) ?? null;
      }));
  }
  private async writeBinding(workspace: Workspace, location: Location, sessionId: string, paneId: string, mapping: 'exact' | 'manual', file?: string | null, bypass?: boolean): Promise<void> {
    await this.transport.run(workspace, 'set -e\n' + [
      ['@lectern_session_id', sessionId], ['@lectern_mapping', mapping], ['@lectern_cwd', location.cwd], ['@lectern_claude_dir', location.claudeDir],
      ...(file === undefined ? [] : [['@lectern_settings_file', Buffer.from(JSON.stringify(file)).toString('base64')]]),
      ...(bypass ? [['@lectern_bypass', '1']] : []),
    ].map(([option, value]) => this.tmux('set-option', '-p', '-t', paneId, option, value)).join('\n'));
  }
  async bindSession(workspace: Workspace, sessionId: string, paneId: string): Promise<void> {
    this.claudeOnly(workspace);
    assertPaneId(paneId);
    const session = await this.getSession(workspace, sessionId), location = await this.locate(workspace);
    const panes = await this.probe(workspace), pane = panes.find(p => p.id === paneId);
    if (!pane || !this.paneBelongs(pane, location, pane.sessionId === sessionId && !!session.path) || !pane.active) throw new Error('Select a live Claude pane in this working directory');
    if (pane.native && pane.native.sessionId !== sessionId) throw new SessionMappingError(t('backend.uuidMismatch'));
    if (panes.some(p => p.id !== paneId && p.sessionId === sessionId && p.active)) throw new Error('This session is already bound to another live pane');
    this.touchWorkspace(workspace.id);
    const revision = this.revision(workspace.id);
    await this.writeBinding(workspace, location, sessionId, paneId, 'manual');
    this.assertCurrentWorkspace(workspace, revision);
    this.touchWorkspace(workspace.id);
    this.sessions.set(this.key(workspace, sessionId), { ...session, paneId, mapping: 'manual', explicitlyBound: true });
    diagnostic.event('backend.mapping.bound', { workspaceId: workspace.id, sessionId, paneId, previousPaneId: session.paneId, mapping: 'manual' });
  }
  // A closed tab may still have SSH output in flight. Never let it repopulate the
  // next reader's cursor, even if both started with an empty transcript.
  private readGeneration(key: string) {
    let entry = this.readGenerations.get(key);
    if (!entry) {
      entry = { generation: ++this.nextGeneration, controller: new AbortController() };
      this.readGenerations.set(key, entry);
    }
    return entry;
  }
  private releaseCursor(key: string) {
    this.readGenerations.get(key)?.controller.abort();
    this.readGenerations.delete(key);
    this.clearReadBuffers(key);
  }
  private clearReadBuffers(key: string) {
    this.screens.delete(key);
    this.cursors.delete(key);
    this.subagentPolls.delete(key);
    this.subagentShells.delete(key);
  }
  resetRead(workspaceId: string, sessionId: string): void {
    const key = `${workspaceId}:${sessionId}`;
    const generation = this.readGenerations.get(key)?.generation;
    this.releaseCursor(key);
    // Another CLI's read state too (Antigravity CLI's): a new reader of it (a reload, a retry, a closed tab opened
    // again) went on from the old reader's offset and showed only what came since, often nothing.
    for (const cli of Object.values(this.cliBackends)) cli.resetRead(workspaceId, sessionId);
    diagnostic.event('backend.jsonl.cursor_reset', { workspaceId, sessionId, generation }, 'debug');
  }
  invalidateWorkspace(workspaceId: string): void {
    this.completions.reset(workspaceId);
    for (const key of this.screens.keys()) if (key.startsWith(workspaceId + ':')) this.screens.delete(key);
    this.historyIndexes.get(workspaceId)?.invalidate();
    this.historyIndexes.delete(workspaceId);
    this.runningHistoryIndexes.get(workspaceId)?.invalidate();
    this.runningHistoryIndexes.delete(workspaceId);
    for (const key of this.physicalPages.keys()) if (key.startsWith(workspaceId + ':')) this.physicalPages.delete(key);
    void this.options.historyIndexStore?.remove(workspaceId);
    for (const key of this.navigationCache.keys()) if (key.startsWith(workspaceId + ':')) this.navigationCache.delete(key);
    this.touchWorkspace(workspaceId);
    this.workspaceConfigRevisions.set(workspaceId, this.configRevision(workspaceId) + 1);
    for (const key of this.sessions.keys()) if (key.startsWith(workspaceId + ':')) this.sessions.delete(key);
    for (const key of new Set([...this.cursors.keys(), ...this.readGenerations.keys()])) if (key.startsWith(workspaceId + ':')) {
      this.releaseCursor(key);
    }
    for (const cli of Object.values(this.cliBackends)) cli.invalidateWorkspace(workspaceId);
    const signature = this.workspaceSignatures.get(workspaceId);
    if (signature) this.locations.delete(signature);
    this.workspaceSignatures.delete(workspaceId);
    diagnostic.event('backend.workspace.invalidated', { workspaceId, revision: this.revision(workspaceId), configurationRevision: this.configRevision(workspaceId) });
  }
  private transcriptPaths(session: SessionInfo, location: Location) {
    return session.path ? [session.path] : location.projectDirs.map(dir => `${dir}/${session.id}.jsonl`);
  }
  /** Read-only access to the predecessor's complete ORIGINAL file, including
   * any branch that was not copied after the matching compact boundary. */
  async readHandoffHistory(workspace: Workspace, tipSessionId: string, sourceSessionId: string, cursor?: HistoryCursor, sizeMiB = 0.125): Promise<HistoryPage> {
    this.claudeOnly(workspace);
    assertSessionId(sourceSessionId);
    await this.getSession(workspace,tipSessionId);
    const key = this.key(workspace,tipSessionId), layout = this.physicalPages.get(key);
    const file = layout?.source.previous.find(part => part.file.id === sourceSessionId)?.file;
    if (!file || !layout) throw new Error(t('backend.sourceNotVerified'));
    const ticket = `${layout.key}:${sourceSessionId}`;
    if (cursor && (cursor.layout !== ticket || cursor.inode !== file.inode || cursor.size !== file.size)) throw new Error(t('backend.handoffChanged'));
    const frame = {before:cursor?.before ?? file.size, size:file.size, inode:file.inode, frozenStamp:physicalStamp(file), layout:ticket};
    const page = await new TranscriptPages(this.transport,workspace,sourceSessionId,[file.path]).older(frame,sizeMiB);
    if (this.physicalPages.get(key)?.key !== layout.key) throw new Error(t('backend.handoffChanged'));
    return page;
  }
  private async subagentDirs(workspace: Workspace, sessionId: string) {
    const session = await this.getSession(workspace, sessionId), location = await this.locate(workspace);
    return [...(session.path ? [posix.dirname(session.path)] : []), ...location.projectDirs];
  }
  private subagentPoll(key: string): SubagentPollState {
    const state = this.subagentPolls.get(key) ?? subagentPollState();
    // Most recently polled last; the oldest goes beyond 64 sessions.
    this.subagentPolls.delete(key);
    this.subagentPolls.set(key, state);
    if (this.subagentPolls.size > 64) this.subagentPolls.delete(this.subagentPolls.keys().next().value!);
    return state;
  }
  /** What the poll follows of a session's subagent transcripts for their background shells (subagent-shells.ts), like subagentPoll. */
  private subagentShellPoll(key: string): SubagentShellState {
    const state = this.subagentShells.get(key) ?? subagentShellState();
    this.subagentShells.delete(key);
    this.subagentShells.set(key, state);
    if (this.subagentShells.size > 64) this.subagentShells.delete(this.subagentShells.keys().next().value!);
    return state;
  }
  /** The subagent transcripts of a session, newest first, with their meta files. */
  async listSubagents(workspace: Workspace, sessionId: string): Promise<SubagentFile[]> {
    const cli = this.cli(workspace);
    if (cli) return cli.listSubagents(workspace, sessionId);
    const dirs = await this.subagentDirs(workspace, sessionId);
    const { stdout } = await this.transport.run(workspace, subagentListScript(dirs, sessionId), { tag: 'session.subagents', maxBytes: 4 * 1024 * 1024 });
    return decodeSubagentList(stdout);
  }
  /** A subagent's own transcript, read like the open conversation's: the newest
   * page first (reset), then appended bytes from `cursor`. */
  async readSubagent(workspace: Workspace, sessionId: string, agentId: string, cursor?: LiveCursor): Promise<SubagentRead> {
    const cli = this.cli(workspace);
    if (cli) return cli.readSubagent(workspace, sessionId, agentId, cursor, this.readGeneration(this.key(workspace, sessionId)).controller.signal);
    const files = subagentPaths(await this.subagentDirs(workspace, sessionId), sessionId, agentId);
    const response = await this.transport.run(workspace, liveTranscriptScript(files, cursor, true), { tag: 'session.subagent', maxBytes: 2 * 1024 * 1024 });
    const window = decodeFileWindow(response.stdout);
    const page = window.reset && window.inode !== 'missing'
      ? await new TranscriptPages(this.transport, workspace, sessionId, files, '', agentId).page(window) : undefined;
    let jsonl = page?.jsonl ?? window.data;
    let skipPartial = page?.skipPartial ?? false;
    if (!window.reset && cursor?.skipPartial) {
      const lf = jsonl.indexOf(10);
      skipPartial = lf < 0;
      jsonl = lf < 0 ? Buffer.alloc(0) : jsonl.subarray(lf + 1);
    }
    return { jsonl, reset: window.reset, missing: window.inode === 'missing', hasMore: window.end < window.size, olderCursor: page?.olderCursor,
      skippedHistoryRecords: page?.skippedHistoryRecords, cursor: { offset: window.end, inode: window.inode, skipPartial, stamp: window.stamp, guard: window.guard } };
  }
  /** A window of a background shell's or monitor's native output file (task-output-files.ts). */
  async readTaskOutput(workspace: Workspace, sessionId: string, taskId: string, window: TaskOutputWindow): Promise<TaskOutputRead> {
    const cli = this.cli(workspace);
    if (cli) return cli.readTaskOutput(workspace, sessionId, taskId, window);
    const script = taskOutputScript(await this.subagentDirs(workspace, sessionId), sessionId, taskId, window);
    const { stdout } = await this.transport.run(workspace, script, { tag: 'session.task_output', maxBytes: window.limit + 1024 });
    return decodeTaskOutput(stdout);
  }
  async readSubagentOlder(workspace: Workspace, sessionId: string, agentId: string, cursor: HistoryCursor, sizeMiB?: number): Promise<HistoryPage> {
    const cli = this.cli(workspace);
    if (cli) return cli.readSubagentOlder(workspace, sessionId, agentId, cursor, sizeMiB);
    const files = subagentPaths(await this.subagentDirs(workspace, sessionId), sessionId, agentId);
    return new TranscriptPages(this.transport, workspace, sessionId, files, '', agentId).older(cursor, sizeMiB);
  }
  /** The last goal record before the first page (TranscriptPages.lastGoalStatus); not across a resumed layout. */
  async readGoalBefore(workspace: Workspace, sessionId: string, cursor: HistoryCursor): Promise<JsonRecord | undefined> {
    const cli = this.cli(workspace);
    if (cli) return cli.readGoalBefore?.(workspace, sessionId, cursor);
    if (cursor.layout || this.physicalPages.get(this.key(workspace, sessionId))) return;
    const session = await this.getSession(workspace, sessionId), location = await this.locate(workspace);
    return new TranscriptPages(this.transport, workspace, sessionId, this.transcriptPaths(session, location)).lastGoalStatus(cursor);
  }
  async readOlderHistory(workspace: Workspace, sessionId: string, cursor: HistoryCursor, sizeMiB?: number): Promise<HistoryPage> {
    const cli = this.cli(workspace);
    if (cli) return cli.readOlderHistory(workspace, sessionId, cursor, sizeMiB);
    const session = await this.getSession(workspace, sessionId), location = await this.locate(workspace);
    const key = this.key(workspace,sessionId), layout = this.physicalPages.get(key);
    if (layout) {
      const page = await layout.older(this.transport,workspace,cursor,sizeMiB);
      if (this.physicalPages.get(key)?.key !== layout.key) throw new Error(t('backend.resumedHistoryChanged'));
      return page;
    }
    if (cursor.layout) throw new Error(t('backend.resumedHistoryChanged'));
    return new TranscriptPages(this.transport, workspace, sessionId, this.transcriptPaths(session, location)).older(cursor, sizeMiB);
  }
  /** The selected branch's turns older than `cursor`, walked back from `tip`, the parent the oldest loaded
   * record names (turn-index.ts): one pass on the target, a few KB on the wire. */
  async turnIndex(workspace: Workspace, sessionId: string, cursor: HistoryCursor, tip: string): Promise<TurnScan> {
    const cli = this.cli(workspace);
    if (cli) return cli.turnIndex(workspace, sessionId, cursor, tip);
    const session = await this.getSession(workspace, sessionId), location = await this.locate(workspace);
    const key = this.key(workspace, sessionId), layout = this.physicalPages.get(key);
    if (layout) {
      const scan = await layout.turnIndex(this.transport, workspace, cursor, tip);
      if (this.physicalPages.get(key)?.key !== layout.key) throw new Error(t('backend.resumedHistoryChanged'));
      return scan;
    }
    if (cursor.layout) throw new Error(t('backend.resumedHistoryChanged'));
    const { entries, compaction } = await new TranscriptPages(this.transport, workspace, sessionId, this.transcriptPaths(session, location)).turnIndex(cursor, tip);
    return { entries, ...(compaction && { compaction }) };
  }
  private capturePlan(workspace: Workspace, location: Location, sessionId: string, pane: InternalPane,
    terminalVisible: boolean, previous?: CachedScreen, hookDir?: string) {
    const key = this.key(workspace, sessionId);
    const marker = `\n__LECTERN_CAPTURE_${randomUUID()}__:`;
    const capture = (...bounds: string[]) => this.tmux('capture-pane', '-p', '-J', ...bounds, '-t', pane.id);
    // Native /clear can retain the old UUID's tmux scrollback. Only the
    // current viewport may contribute provisional text to that new session.
    const onlyVisible = !!pane.forkOrigin || !!pane.native && pane.boundSessionId !== sessionId;
    const after = pane.claudePid ? presenceReadScript(location.claudeDir, pane.claudePid) : '';
    // The largest field is often the 2,000-line styled history. Keep local reads and
    // targets without gzip on plain base64. The marker and expanded size remain checked.
    const pack = workspace.kind === 'ssh'
      ? `if command -v gzip >/dev/null 2>&1; then printf 'gzip:'; gzip -1 -c | base64; else base64; fi`
      : 'base64';
    const captureScript = `lectern_painted=$({ ${capture('-e')} 2>&1; printf '%s%s' ${q(marker)} "$?"; } | head -c 65664)
printf '%s' "$lectern_painted" | ${pack}
printf '\\0'
lectern_visible=$(printf '%s' "$lectern_painted" | LC_ALL=C awk '{ gsub(/\\033\\[[0-9;:]*m/, ""); print }')
lectern_checksum=$(printf '%s' "\${lectern_visible%${q(marker + '0')}}" | cksum)
printf '%s\\0' "$lectern_checksum"
${onlyVisible ? '' : `if [ "$lectern_checksum" != ${q(previous?.checksum ?? '')} ]; then
 { ${capture('-e', '-S', '-2000')} 2>&1; printf '%s%s' ${q(marker)} "$?"; } | head -c ${STYLED_LIMIT + 128} | ${pack}
fi`}
printf '\\0'
${terminalVisible ? `{ ${this.tmux('capture-pane', '-p', '-e', '-t', pane.id, ';', 'display-message', '-p', '-t', pane.id, '#{pane_width} #{pane_height} #{cursor_x} #{cursor_y} #{cursor_flag}')} 2>/dev/null; printf '%s%s' ${q(marker)} "$?"; } | head -c 262272 | ${pack}` : ''}
printf '\\0'
${taskListFrame(location.claudeDir, sessionId)}
printf '\\0'
${hookDir ? readDialogHooks(hookDir, this.dialogHooks.wantsStarted(key)) : ''}
printf '\\0'
${after}`;
    return { marker, onlyVisible, captureScript };
  }

  /** A known managed SSH pane can deliver its next fresh frame with the transcript. Check
   * the tmux server, process and binding on target first. A miss still uses the normal capture
   * after the full process/presence probe. Never issue input through this path. */
  private inlineCapture(workspace: Workspace, session: SessionInfo, location: Location, fresh: boolean, terminal: boolean) {
    if (workspace.kind !== 'ssh' || !session.paneId) return;
    const entry = this.screens.get(this.key(workspace, session.id));
    if (!entry) return;
    const { pane, sample } = entry;
    if (sample && !fresh && !terminal && Date.now() - sample.capturedAt < VIEWPORT_TTL_MS - VIEWPORT_SSH_LEAD_MS) return;
    if (!pane.active || !pane.managed || pane.id !== session.paneId || !pane.serverInstance || pane.hooksDir
      || pane.forkOrigin || pane.boundSessionId !== session.id || !pane.claudePid || pane.identityError) return;
    const previous = sample && Date.now() - sample.scrollbackAt < 5000 ? sample : undefined;
    const plan = this.capturePlan(workspace, location, session.id, pane, terminal, previous);
    const format = '#{pane_id}:#{pane_pid}:#{pid}:#{start_time}:#{@lectern_session_id}:#{@lectern_mapping}:#{pane_dead}';
    const target = [pane.id, pane.pid, pane.serverInstance, session.id, 'exact', 0].join(':');
    const separator = `__LECTERN_FRAME_${randomUUID()}__`;
    const command = `printf '%s' ${q(separator)}
if [ "$(${this.tmux('display-message', '-p', '-t', pane.id, format)} 2>/dev/null)" = ${q(target)} ]; then
${plan.captureScript}
fi`;
    return { command, separator, pane, plan, previous };
  }

  async readSession(workspace: Workspace, sessionId: string, forceViewport = false, activityTargets: ActivityReadTarget[] = [], tailFirst = false, terminalVisible = false, recheckLayout = true, listSubagents = false, findSessionProcess = false, scanSubagentShells = false): Promise<ReadResult> {
    const cli = this.cli(workspace), key = this.key(workspace, sessionId);
    const epoch = this.inputEpoch;
    const { generation, controller: { signal } } = this.readGeneration(key);
    if (cli) {
      const result = await cli.readSession(workspace, sessionId, true, listSubagents, activityTargets, signal);
      signal.throwIfAborted();
      // A new chat's settings file and gateway launch also under the conversation the CLI named, which lists it once
      // this app no longer knows the chat's own id (or that id names another conversation, after a rewind).
      const conversation = result.cli?.kind === 'agy' ? result.cli.read.conversationId : result.cli?.kind === 'codex' ? result.cli.read.threadId : undefined;
      if (conversation && conversation !== sessionId) await this.options.conversationSettings?.inherit?.(workspace, sessionId, conversation);
      return result;
    }
    return diagnostic.operation('backend.read', { workspaceId: workspace.id, sessionId }, async () => {
    const session = await this.getSession(workspace, sessionId), location = await this.locate(workspace);
    signal.throwIfAborted();
    const cursor = this.cursors.get(key), layout = this.physicalPages.get(key);
    const candidates = this.transcriptPaths(session, location);
    const script = liveTranscriptScript(candidates, cursor, tailFirst);
    const separator = `__LECTERN_TRANSCRIPT_${randomUUID()}__`;
    const activitySeparator = activityTargets.length ? `__LECTERN_ACTIVITY_${randomUUID()}__` : '';
    // The subagent folder, in the same command (subagent-files.ts): `=` alone when nothing changed.
    const subagentSeparator = listSubagents ? `__LECTERN_SUBAGENTS_${randomUUID()}__` : '';
    // The background shells the session's subagents started (subagent-shells.ts), in the same command.
    const shellSeparator = scanSubagentShells ? `__LECTERN_SUBAGENT_SHELLS_${randomUUID()}__` : '';
    // A live Claude Code process of this session outside Lectern's panes (native-presence.ts).
    const processSeparator = findSessionProcess ? `__LECTERN_PROCESS_${randomUUID()}__` : '';
    const shellPoll = scanSubagentShells ? this.subagentShellPoll(key) : undefined;
    const subagentPoll = listSubagents ? this.subagentPoll(key) : undefined, bsd = /^(Darwin|.*BSD)$/.test(location.os ?? '');
    const subagentDirs = [...(session.path ? [posix.dirname(session.path)] : []), ...location.projectDirs];
    const inline = this.inlineCapture(workspace, session, location, forceViewport, terminalVisible);
    const pollScript = `${readStatusLineSample(session.paneId, this.options.tmuxSocket)}
${activitySeparator ? readActivityFiles(sessionId, location.projectDirs, activityTargets) + '\nprintf %s ' + q(activitySeparator) : ''}
${subagentPoll ? subagentPollScript(subagentDirs, sessionId, subagentPoll, bsd) + '\nprintf %s ' + q(subagentSeparator) : ''}
${shellPoll ? subagentShellScript(subagentDirs, sessionId, shellPoll, bsd) + '\nprintf %s ' + q(shellSeparator) : ''}
${processSeparator ? '(\n' + sessionPresenceScript(location.claudeDir, sessionId) + '\n)\nprintf %s ' + q(processSeparator) : ''}
(
${this.probeScript(location)}
)
printf '%s' ${q(separator)}
${inline ? `set -e
(
${script}
)
set +e
${inline.command}` : script}`;
    const response = await this.transport.run(workspace, pollScript, { tag: 'session.poll', maxBytes: (inline ? 26 : 20) * 1024 * 1024 });
    signal.throwIfAborted();
    const boundary = response.stdout.indexOf(separator);
    if (boundary < 0) throw new Error('Incomplete session poll response');
    const statusEnd = response.stdout.indexOf(0);
    if (statusEnd < 0 || statusEnd >= boundary) throw new Error('Incomplete status line poll response');
    const statusFrame = response.stdout.subarray(0, statusEnd).toString('ascii');
    const activityEnd = activitySeparator ? response.stdout.indexOf(activitySeparator, statusEnd + 1) : statusEnd + 1;
    if (activityEnd < 0 || activityEnd > boundary) throw new Error('Incomplete activity poll response');
    const activitySamples = activitySeparator ? decodeActivityFiles(response.stdout.subarray(statusEnd + 1, activityEnd)) : [];
    const subagentsStart = activityEnd + activitySeparator.length;
    const subagentsEnd = subagentSeparator ? response.stdout.indexOf(subagentSeparator, subagentsStart) : subagentsStart;
    if (subagentsEnd < 0 || subagentsEnd > boundary) throw new Error('Incomplete subagent poll response');
    if (subagentPoll) applySubagentPoll(response.stdout.subarray(subagentsStart, subagentsEnd), subagentPoll, bsd);
    const subagents = subagentPoll && { revision: subagentPoll.revision, files: subagentPoll.files };
    const shellsStart = subagentsEnd + subagentSeparator.length;
    const shellsEnd = shellSeparator ? response.stdout.indexOf(shellSeparator, shellsStart) : shellsStart;
    if (shellsEnd < 0 || shellsEnd > boundary) throw new Error('Incomplete subagent shell poll response');
    if (shellPoll) applySubagentShells(response.stdout.subarray(shellsStart, shellsEnd), shellPoll, sessionId);
    const subagentShells = shellPoll && subagentShellListing(shellPoll);
    const processStart = shellsEnd + shellSeparator.length;
    const processEnd = processSeparator ? response.stdout.indexOf(processSeparator, processStart) : processStart;
    if (processEnd < 0 || processEnd > boundary) throw new Error('Incomplete session process response');
    const elsewhere = processSeparator ? sessionProcess(response.stdout.subarray(processStart, processEnd).toString('ascii').split('\0'), sessionId) : undefined;
    const paneData = this.parseProbe(workspace, location, response.stdout.subarray(processEnd + processSeparator.length, boundary));
    await this.inheritSettings(workspace, location, paneData);
    signal.throwIfAborted();
    const end = inline ? response.stdout.lastIndexOf(inline.separator) : response.stdout.length;
    if (end < boundary + separator.length) throw new Error('Incomplete inline capture response');
    const record = { stdout: response.stdout.subarray(boundary + separator.length, end) };
    const frame = inline && response.stdout.subarray(end + inline.separator.length);
    const pane = this.currentPane(paneData, session, location, true);
    // This launch's recording-hook folder (dialog-hooks.ts): named by the pane option, bound to the
    // launch by the status line's verified nonce. A folder of a process gone or replaced is removed.
    const hookDir = pane && session.paneId === pane.id
      ? dialogHookDir(pane.hooksDir, statusLineRegistration(pane, statusFrame.split(',', 1)[0])) : undefined;
    const staleHooks = hookDir || !pane || !pane.hooksDir ? this.dialogHooks.bind(key, hookDir) : undefined;
    if (staleHooks) void this.transport.run(workspace, removeDialogHookDir(staleHooks), { tag: 'hooks.remove', maxBytes: 4096 }).catch(() => {});
    const window = decodeFileWindow(record.stdout);
    const { inode, size, offset, reset } = window;
    const nextOffset = window.end;
    if (layout && (reset || layout.source.file.id !== sessionId) && recheckLayout && !layout.matchesTip(window)) {
      // The tip may have appended between sidebar discovery and opening it.
      // Reverify the edge once; a replacement must not inherit the old prefix.
      signal.throwIfAborted();
      await this.discover(workspace);
      signal.throwIfAborted();
      return this.readSession(workspace,sessionId,forceViewport,activityTargets,tailFirst,terminalVisible,false,listSubagents,findSessionProcess,scanSubagentShells);
    }
    if (layout && layout.source.file.id !== sessionId && !layout.matchesTip(window)) throw new Error(t('backend.aliasCopyChanged'));
    const page = reset && tailFirst
      ? await new TranscriptPages(this.transport, workspace, sessionId, candidates).page(window) : undefined;
    if (page && layout) page.olderCursor = layout.cursor(page.olderCursor, window);
    let jsonl = page?.jsonl ?? window.data;
    let skipPartial = page?.skipPartial ?? false;
    if (!reset && cursor?.skipPartial) {
      const lf = jsonl.indexOf(10);
      skipPartial = lf < 0;
      jsonl = lf < 0 ? Buffer.alloc(0) : jsonl.subarray(lf + 1);
    }
    // styledScreen: the same scrollback with colours and attributes (capture-pane -e), which tell
    // Claude's reply apart from the rows around it (core/reply-rows.ts); screen is it without escapes.
    let screen = '', styledScreen: string | undefined, viewport = '', viewportError: string | undefined, capturedAt: number | undefined;
    let styledViewport: string | undefined;
    let terminalFrame: TerminalFrame | undefined;
    let nativeTasks: ConversationTask[] | undefined;
    const identity = pane && JSON.stringify([key, pane.nativeTarget, pane.cwd, pane.pid, pane.claudePid, pane.native?.procStart, pane.native?.registrationId, pane.serverInstance,
      pane.native?.status, pane.native?.waitingFor, pane.width, pane.height, pane.cursorX, pane.cursorY]);
    const sample = this.screens.get(key)?.sample;
    const cached = identity && sample?.identity === identity ? sample : undefined;
    // A question tab or composer can change its style without changing its text.
    const stable = pane?.native?.status && ['idle', 'shell', 'waiting'].includes(pane.native.status)
      && !cached?.viewport.includes('✔ Submit  →') && !turnComposer(cached?.viewport ?? '')?.text;
    // Keep an early refresh when it was already taken. Never extend the
    // validity of the old frame just because the response was slow.
    if (!inline && cached && stable && !this.sending.has(sessionId.toLowerCase()) && !forceViewport && !terminalVisible &&
        !reset && !jsonl.length && Date.now() - cached.capturedAt < VIEWPORT_TTL_MS) {
      screen = cached.screen; styledScreen = cached.styledScreen; styledViewport = cached.styledViewport; viewport = cached.viewport; capturedAt = cached.capturedAt; nativeTasks = cached.nativeTasks;
    } else if (pane && identity && !pane.identityError) {
      // Accept only the same launch as the current probe. If a stale checksum could have
      // suppressed scrollback we need, take a fresh unconditionally complete capture.
      const firstEnd = frame?.indexOf(0) ?? -1;
      const checksumEnd = frame && firstEnd >= 0 ? frame.indexOf(0, firstEnd + 1) : -1;
      const hasHistory = checksumEnd >= 0 && !!frame?.[checksumEnd + 1];
      const useInline = inline && frame?.length && !hookDir && !pane.hooksDir && !pane.forkOrigin && pane.managed
        && pane.boundSessionId === sessionId && pane.id === inline.pane.id && pane.pid === inline.pane.pid
        && pane.serverInstance === inline.pane.serverInstance && pane.claudePid === inline.pane.claudePid
        && pane.nativeTarget === inline.pane.nativeTarget && pane.native?.registrationId === inline.pane.native?.registrationId
        && pane.native?.procStart === inline.pane.native?.procStart
        && (!inline.previous || cached === inline.previous || hasHistory);
      // Check the history TTL once per command, at dispatch. A slow round trip
      // may cross it with an unchanged checksum. Keep the original scrollbackAt
      // so the next poll still renews the history.
      const previous = useInline ? inline.previous
        : cached && Date.now() - cached.scrollbackAt < 5000 ? cached : undefined;
      const { marker, onlyVisible, captureScript } = useInline ? inline.plan
        : this.capturePlan(workspace, location, sessionId, pane, terminalVisible, previous, hookDir);
      const captured = useInline ? { stdout: frame }
        : await this.transport.run(workspace, captureScript, { tag: 'tmux.session_capture', maxBytes: (terminalVisible ? 6 : 5) * 1024 * 1024 + (hookDir ? 2 * 1024 * 1024 : 0) });
      const [visibleFrame, checksum, historyFrame, styledFrame, taskFrame, hookFrame, ...postCapture] = captured.stdout.toString('utf8').split('\0');
      if (hookDir && hookFrame !== undefined) this.dialogHooks.ingest(key, hookDir, hookFrame, sessionId);
      if (pane.claudePid) {
        let observed = decodePresence(postCapture);
        let frame = observed.frames.get(pane.claudePid);
        let native = frame ? matchPresence(frame, pane.nativeTarget, presenceDirectories(location, pane)) : undefined;
        // Claude Code rewrites its record in place (see tornPresence): re-read a torn post-capture record before failing.
        for (let attempt = 0; attempt < 2 && !observed.unsafe && frame && !native && tornPresence(frame); attempt++) {
          await new Promise(resolve => setTimeout(resolve, 30));
          signal.throwIfAborted();
          const reread = await this.transport.run(workspace, presenceReadScript(location.claudeDir, pane.claudePid), { tag: 'presence.reread' });
          observed = decodePresence(reread.stdout.toString('utf8').split('\0'));
          frame = observed.frames.get(pane.claudePid);
          native = frame ? matchPresence(frame, pane.nativeTarget, presenceDirectories(location, pane)) : undefined;
        }
        if (observed.unsafe || (frame || pane.native) && (!native || native.sessionId !== sessionId || pane.native && (native.procStart !== pane.native.procStart || native.registrationId !== pane.native.registrationId))) {
          if (!signal.aborted) this.screens.delete(key);
          throw new SessionMappingError(t('backend.identityChangedDuringCapture'));
        }
        if (native && frame) { pane.native = native; pane.presenceFingerprint = frame.fingerprint; }
      }
      const decode = async (encoded: string | undefined, limit: number): Promise<ViewportObservation> => {
        if (encoded === undefined) return { error: t('backend.captureIncomplete') };
        const compressed = encoded.startsWith('gzip:');
        let bytes: Buffer = Buffer.from(compressed ? encoded.slice(5) : encoded, 'base64');
        if (compressed) {
          try { bytes = await unpack(bytes, { maxOutputLength: limit + 128 }); }
          catch { return { error: t('backend.captureIncomplete') }; }
        }
        const output = bytes.toString('utf8'), at = output.lastIndexOf(marker);
        if (at < 0 || Buffer.byteLength(output.slice(0, at)) > limit) return { error: t('backend.captureTooLarge') };
        if (output.slice(at + marker.length) !== '0') return { error: t('backend.captureTmuxFailed') };
        return { screen: output.slice(0, at) };
      };
      // Keep escape sequences and physical wraps out of the chat/status parsers.
      // One tmux command list samples the rows and cursor for this pane together.
      if (styledFrame && terminalVisible) {
        const physical = (await decode(styledFrame, 262144)).screen;
        const dims = physical?.match(/\n(\d+) (\d+) (\d+) (\d+) ([01])\n$/);
        if (physical && dims && dims.index !== undefined) {
          const [, cols, rows, x, y, visible] = dims.map(Number);
          if (cols > 0 && cols <= 1024 && rows > 0 && rows <= 512 && x <= cols && y < rows)
            terminalFrame = { paneId: pane.id, ansi: physical.slice(0, dims.index), cols, rows, cursorX: Math.min(cols - 1, x), cursorY: y, cursorVisible: !!visible };
        }
      }
      const visible = await decode(visibleFrame, 65536);
      styledViewport = visible.screen;
      viewport = styledViewport ? stripTerminalEscapes(styledViewport) : ''; viewportError = visible.error;
      if (onlyVisible) { screen = viewport; styledScreen = styledViewport; }
      else if (!historyFrame && previous && previous.checksum === checksum) { screen = previous.screen; styledScreen = previous.styledScreen; }
      else {
        const historyScreen = await decode(historyFrame, STYLED_LIMIT);
        if (historyScreen.error) throw new Error(historyScreen.error);
        styledScreen = historyScreen.screen!;
        // Without escapes it is the plain capture, character for character (probe-preview-rows.mjs).
        screen = stripTerminalEscapes(styledScreen);
      }
      capturedAt = Date.now();
      const scrollbackAt = !onlyVisible && !historyFrame && previous ? previous.scrollbackAt : capturedAt;
      if (!viewportError) {
        const panel = nativeTaskPanel(stripTerminalEscapes(viewport).split('\n'));
        if (panel) nativeTasks = panel.tasks ?? decodeTaskList(taskFrame);
        if (!signal.aborted && epoch === this.inputEpoch && this.physicalPages.get(key)?.key === layout?.key) {
          this.screens.delete(key);
          this.screens.set(key, { pane, sample: { identity, checksum, screen, styledScreen, viewport, styledViewport, capturedAt, scrollbackAt, nativeTasks } });
          // Each history is bounded by STYLED_LIMIT. Keep a small number across concurrent readers.
          if (this.screens.size > 8) this.screens.delete(this.screens.keys().next().value!);
        }
      }
      diagnostic.event('backend.pane.viewport', { workspaceId: workspace.id, sessionId, paneId: pane.id, ...summarize(viewport), error: viewportError }, viewportError ? 'warn' : 'debug');
    }
    if (pane && diagnostic.enabled) diagnostic.event('backend.pane.captured', { workspaceId: workspace.id, sessionId, paneId: pane.id, width: pane.width, height: pane.height, cursorX: pane.cursorX, cursorY: pane.cursorY, joinWrappedLines: true, scrollbackStart: -2000, active: pane.active, dead: pane.dead, ...summarize(screen) }, 'debug');
    if (!pane && paneData.some(p => p.boundSessionId === sessionId && p.native && p.native.sessionId !== sessionId) && inode === 'missing') {
      throw new SessionMappingError(t('backend.newUuidSelect'));
    }
    if (inode === 'missing' && (!pane || pane.dead)) {
      signal.throwIfAborted();
      this.sessions.delete(key);
      this.resetRead(workspace.id, sessionId);
      throw new SessionGoneError('Session transcript no longer exists and no live Claude pane is bound to it');
    }
    signal.throwIfAborted();
    if (this.physicalPages.get(key)?.key !== layout?.key) throw new Error(t('backend.resumedHistoryChanged'));
    this.cursors.set(key, { offset: nextOffset, inode, skipPartial, stamp: window.stamp, guard: window.guard });
    const currentSession: SessionInfo = { ...session, paneId: pane?.active ? pane.id : undefined, mapping: pane?.active ? (pane.managed ? 'exact' : 'manual') : 'unbound', background: undefined, goalActive: undefined, ...paneNavigationStatus(pane, pane ? { screen: viewport, styled: styledViewport, error: viewportError } : undefined) };
    if (pane && capturedAt && !viewportError && epoch === this.inputEpoch) this.rememberNavigation(workspace, pane, { status: currentSession.status!, statusDetail: currentSession.statusDetail, background: currentSession.background, ...(currentSession.goalActive && { goalActive: true }) }, capturedAt);
    diagnostic.event('backend.jsonl.read', { workspaceId: workspace.id, sessionId, path: session.path ?? candidates[0], pathInferred: !session.path, inode, offset, windowBytes: window.data.length, selectedBytes: jsonl.length, fileSize: size, olderBefore: page?.olderCursor?.before, ...summarize(jsonl), reset, hasMore: nextOffset < size, generation, cursorCommitted: !signal.aborted }, 'debug');
    if (this.sessions.get(key) === session) this.sessions.set(key, currentSession);
    const directoryTrust = this.directoryTrust.observe({ workspaceId: workspace.id, sessionId, targetKey: `${workspaceSignature(workspace)}:${this.configRevision(workspace.id)}` }, { paneId: pane?.id, active: !!pane?.active && !viewportError, viewport, cwdAliases: location.cwdAliases });
    if (pane?.active && pane.managed && !viewportError && viewport && parseAutoModeNudge(viewport)) this.declineAutoModeNudge(workspace, sessionId, pane.id);
    // These fields survive a desktop restart but change on a new native
    // registration, tmux server, pane or resolved target.
    const runtimeInstanceId = runtimeIdentity(workspace, location, pane);
    const registration = pane && statusLineRegistration(pane, session.paneId === pane.id ? statusFrame.split(',', 1)[0] : undefined);
    const statusLine = registration && session.paneId === pane?.id ? decodeStatusLineSample(statusFrame, registration, sessionId) : undefined;
    const dialogHooks = hookDir ? this.dialogHooks.observe(key) : undefined;
    // A native /resume can switch UUID without starting a new process. Only
    // trust the launch time for the UUID this pane was started for.
    const rewindStartedAt = runtimeInstanceId && pane?.managed && pane.boundSessionId === sessionId && !pane.forkOrigin
      ? pane.native?.startedAt : undefined;
    return { dialogHooks, subagents, subagentShells, sessionProcess: elsewhere, rewindStartedAt, folderPaths: location.cwdAliases, nativeTasks, endpointBilling: this.endpointBilling?.observe(workspace, location.claudeDir, Date.now(), pane?.processSettings ? pane.processSettings.settingsFile : this.conversationSettings(workspace, sessionId)?.settingsFile), transcriptPosition: { inode, offset: nextOffset }, olderCursor: page?.olderCursor, skippedHistoryRecords: page?.skippedHistoryRecords, activitySamples, statusLineManaged: !!registration, statusLine, session: currentSession, screen, styledScreen, viewport, styledViewport, terminalFrame, jsonl, reset, active: pane?.active ?? false, hasMore: nextOffset < size, panePid: pane?.pid, runtimeInstanceId, screenCapturedAt: capturedAt ? new Date(capturedAt).toISOString() : undefined, nativeStatus: btwPresence(pane?.native, viewport)?.status, nativeWaitingFor: btwPresence(pane?.native, viewport)?.waitingFor, nativeStartedAt: pane?.native?.startedAt, directoryTrust };
    });
  }
  private async livePane(workspace: Workspace, sessionId: string, expected?: SettingRuntime, sample?: PaneSample): Promise<string> {
    const cli = this.cli(workspace);
    if (cli) { this.inputGuards.delete(this.key(workspace, sessionId)); return (await cli.paneOf(workspace, sessionId, expected?.panePid)).id; }
    const session = await this.getSession(workspace, sessionId), location = await this.locate(workspace);
    const pane = this.currentPane(await this.probe(workspace, sample), session, location);
    if (!pane?.active) throw new Error('Claude is not running in this pane. Resume the conversation before sending; input was not sent.');
    // A tmux id can be reused or respawned between staging, paste and Enter.
    const key = this.key(workspace, sessionId);
    const prior = this.inputGuards.get(key)?.pane;
    if (prior && (prior.pid !== pane.pid || prior.serverInstance !== pane.serverInstance ||
        prior.claudePid !== pane.claudePid || (prior.native?.registrationId && prior.native.registrationId !== pane.native?.registrationId))) {
      throw new Error(t('controller.sessionOrTerminalChanged'));
    }
    if ((expected?.panePid !== undefined && pane.pid !== expected.panePid) ||
        (expected?.instanceId !== undefined && runtimeIdentity(workspace, location, pane) !== expected.instanceId))
      throw new Error('Terminal pane process changed; enable control again before sending input');
    // Refused before any key of the command: callers may read again and retry (keysNotSent).
    this.inputGuards.set(key, { pane, script: this.nativeGuard(pane, location, t('native.presenceChangedNoKeys')) });
    return pane.id;
  }
  private nativeGuard(pane: InternalPane, location: Location, message?: string): string {
    return pane.claudePid && pane.presenceFingerprint ? presenceUnchangedGuard(location.claudeDir, pane.claudePid, pane.presenceFingerprint, message) + '\n' : '';
  }
  private guardedInput(workspace: Workspace, sessionId: string, command: string) {
    // livePane refreshed this guard during the current withInput transaction.
    return (this.inputGuards.get(this.key(workspace, sessionId))?.script ?? '') + command;
  }
  private sendPaneInput(workspace: Workspace, sessionId: string, command: string) {
    return this.transport.run(workspace, this.guardedInput(workspace, sessionId, command));
  }
  /** Lectern starts its sessions with auto mode as the default (launch-settings.ts),
   * which keeps Claude Code from asking "Make auto mode your default permission
   * mode?". Should a release ask anyway in a pane Lectern launched, answer "No, keep
   * manual mode": the session stays in auto mode and the user's settings files are not
   * written. Every key is bound to the exact frame it was chosen from (the setting
   * driver's guard); at most two attempts per pane, then the dialog is left to the user. */
  private declineAutoModeNudge(workspace: Workspace, sessionId: string, paneId: string): void {
    const key = `${this.key(workspace, sessionId)}:${paneId}`;
    const state = this.autoModeNudges.get(key) ?? { attempts: 0, running: false };
    if (state.running || state.attempts >= 2 || this.sending.has(sessionId.toLowerCase())) return;
    state.attempts++;
    state.running = true;
    this.autoModeNudges.set(key, state);
    void diagnostic.operation('backend.auto_mode_nudge.decline', { workspaceId: workspace.id, sessionId, paneId, attempt: state.attempts }, () => this.withInput(workspace, sessionId, async () => {
      const driver = this.settingDriver(workspace, sessionId);
      let downs = 0;
      for (let step = 0; step < 10; step++) {
        const frame = await driver.inspect(true);
        const nudge = frame.paneId === paneId ? parseAutoModeNudge(frame.viewport) : undefined;
        if (!nudge) return;
        if (nudge.focused === 'no') { await driver.key('Enter', paneId, true); return; }
        // Claude may drop a key while it mounts the chooser: press Down again only
        // after the focus visibly stayed put for a while.
        if (downs === 0 || (downs === 1 && step >= 4)) { downs++; await driver.key('Down', paneId, true); }
        else await new Promise(resolve => setTimeout(resolve, 150));
      }
    })).catch(error => diagnostic.event('backend.auto_mode_nudge.failed', { workspaceId: workspace.id, sessionId, paneId, error: errorDetails(error) }, 'warn'))
      .finally(() => { state.running = false; });
  }
  private async withInput<T>(workspace: Workspace, sessionId: string, operation: () => Promise<T>): Promise<T> {
    assertSessionId(sessionId);
    // SSH aliases and local/SSH routes may reach the same physical pane.
    // Bind the lease to the native UUID
    // from the outset; a cloned transcript only contends while input is active.
    const lease = sessionId.toLowerCase();
    if (this.sending.has(lease)) { const error = new Error(t('backend.inputBusy')); error.name = 'SessionInputBusyError'; throw error; }
    this.sending.add(lease);
    const invalidate = () => {
      this.inputEpoch++;
      // Drop this UUID on every route to its pane. Other machines and chats
      // retain their independent samples until their own state or TTL changes.
      for (const [key, entry] of this.navigationCache) if (entry.session === lease) this.navigationCache.delete(key);
      // Keep only the pane hint for a guarded, read-only inline capture.
      // Never reuse pre-input pixels, history or their checksum after a key.
      for (const [key, entry] of this.screens) if (key.toLowerCase().endsWith(':' + lease)) entry.sample = undefined;
    };
    invalidate();
    try { return await operation(); } finally {
      this.sending.delete(lease);
      this.inputGuards.delete(this.key(workspace, sessionId));
      invalidate();
    }
  }
  async sendMessage(workspace: Workspace, sessionId: string, text: string, expectedEmptyPane?: string): Promise<void> {
    const cli = this.cli(workspace);
    if (cli) return cli.sendMessage(workspace, sessionId, text);
    return diagnostic.operation('backend.send', { workspaceId: workspace.id, sessionId }, async () => {
    if (typeof text !== 'string' || !text.trim() || text.length > 100_000 || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(text)) throw new Error('Message must be 1–100,000 characters without terminal control codes');
    return this.withInput(workspace, sessionId, () => this.submitText(workspace, sessionId, text, expectedEmptyPane));
    });
  }
  /** The shell steps that type `text` into the pane (inputSteps), or undefined to paste it whole:
   * `head`, the first line when it is pasted on its own (through a private buffer, deleted however
   * the script ends), and `rest`, the steps after it. */
  private typedInput(paneId: string, text: string): { head?: string; rest: string } | undefined {
    const plan = inputSteps(text);
    if (!plan) return;
    const buffer = 'lectern-line-' + randomUUID();
    const script = (steps: typeof plan) => {
      const cleanup = steps.some(step => step.kind === 'paste') ? `trap ${q(this.tmux('delete-buffer', '-b', buffer) + ' 2>/dev/null || true')} 0\n` : '';
      return cleanup + steps.map(step => step.kind === 'newline' ? this.tmux('send-keys', '-t', paneId, 'C-j')
        : step.kind === 'type' ? this.tmux('send-keys', '-t', paneId, '-l', '--', tmuxLiteral(step.text))
        : `${this.tmux('set-buffer', '-b', buffer, '--', tmuxLiteral(step.text))} && ${this.tmux('paste-buffer', '-p', '-r', '-d', '-b', buffer, '-t', paneId)}`).join('\nsleep 0.01\n');
    };
    const head = plan[0].kind === 'paste' && plan[1]?.kind === 'newline' ? plan[0] : undefined;
    return head ? { head: script([head]), rest: script(plan.slice(1)) } : { rest: script(plan) };
  }
  /** The pane's visible screen with its styles (capture-pane -p -e). */
  private async paneViewport(workspace: Workspace, paneId: string): Promise<{ plain: string; styled: string }> {
    assertPaneId(paneId);
    const { stdout } = await this.transport.run(workspace, this.tmux('capture-pane', '-p', '-e', '-t', paneId), { tag: 'tmux.capture-pane', maxBytes: 1024 * 1024 });
    const styled = stdout.toString('utf8');
    return { plain: stripTerminalEscapes(styled), styled };
  }
  /**
   * Type `text` and wait until Claude Code's input box holds it (as boxHolds reads it), before
   * Enter. A first line pasted on its own is awaited before the rest: Claude Code 2.1.321 once
   * dropped it, the lines typed after it landed, and Enter sent them without it (CI, the matrix's
   * multiline-idle-goal). Pasted again once into a box that stayed empty. A box that does not hold
   * the text is cleared with Ctrl+C when it holds nothing else and no turn runs, and nothing is sent.
   * A bash-mode command (`!`) is not checked: its box has no ❯ row; nor is a screen whose input box
   * cannot be read (sent unchecked, as before).
   */
  private async typeChecked(workspace: Workspace, sessionId: string, paneId: string, text: string, typing: { head?: string; rest: string }) {
    if (text.startsWith('!')) {
      await this.sendPaneInput(workspace, sessionId, [typing.head, typing.rest].filter(Boolean).join('\n'));
      return;
    }
    type Frame = { plain: string; styled: string };
    const holds = (frame: Frame, wanted: string) => boxHolds(turnComposer(frame.plain, frame.styled), wanted);
    // `ok` undefined: no input box could be read in five frames running (a screen this check does not
    // know); the send then goes on unchecked, as it did before the check.
    const waitFor = async (wanted: string, ms: number) => {
      let unreadable = 0;
      for (const end = Date.now() + ms; ; await new Promise(resolve => setTimeout(resolve, 60))) {
        const frame = await this.paneViewport(workspace, paneId);
        if (holds(frame, wanted)) return { ok: true, frame };
        unreadable = turnComposer(frame.plain, frame.styled) ? 0 : unreadable + 1;
        if (unreadable >= 5) { diagnostic.event('backend.send.box_unreadable', { paneId }, 'warn'); return { ok: undefined, frame }; }
        if (Date.now() >= end) return { ok: false, frame };
      }
    };
    const notSent = async (frame: Frame, stage: string) => {
      const editor = turnComposer(frame.plain, frame.styled);
      // Only what this send typed: each row of the box part of a line of `text`, in order (a long line
      // wraps over several rows; a lost line leaves a gap), and no turn running.
      const ours = !!editor && !editor.running && !editor.empty && (() => {
        const lines = text.split('\n').map(line => line.replace(/\s+/gu, ''));
        let at = 0;
        for (const row of editor.text.split('\n').map(line => line.replace(/\s+/gu, '')).filter(Boolean)) {
          while (at < lines.length && !lines[at].includes(row)) at++;
          if (at >= lines.length) return false;
        }
        return true;
      })();
      let cleared = isIdleEmptyComposer(frame.plain, frame.styled);
      if (!cleared && ours) {
        await this.sendPaneInput(workspace, sessionId, this.tmux('send-keys', '-t', paneId, 'C-c'));
        for (const end = Date.now() + 1500; !cleared && Date.now() < end; await new Promise(resolve => setTimeout(resolve, 60))) {
          const after = await this.paneViewport(workspace, paneId);
          cleared = isIdleEmptyComposer(after.plain, after.styled);
        }
      }
      diagnostic.event('backend.send.not_held', { paneId, stage, cleared, box: summarize(editor?.text ?? '') }, 'warn');
      return new Error(t(cleared ? 'backend.typedNotSentCleared' : 'backend.typedNotSentLeft'));
    };
    if (typing.head) {
      const first = text.split('\n')[0];
      for (let attempt = 1; ; attempt++) {
        await this.sendPaneInput(workspace, sessionId, typing.head);
        const { ok, frame } = await waitFor(first, 2000);
        if (ok !== false) break;
        diagnostic.event('backend.send.first_line_missing', { paneId, attempt }, 'warn');
        if (attempt >= 2 || !isIdleEmptyComposer(frame.plain, frame.styled)) throw await notSent(frame, 'first-line');
      }
    }
    // Claude Code may rewrite its session record after the first line (background work ending), which
    // refuses the rest unsent: while the box holds just that line, type the rest against the record as it
    // is now (as pasteForTurn does during a reply).
    for (let attempt = 1; ; attempt++) {
      try { await this.sendPaneInput(workspace, sessionId, typing.rest); break; }
      catch (error) {
        if (!typing.head || !keysNotSent(error)) throw error;
        await new Promise(resolve => setTimeout(resolve, 100 * attempt));
        const frame = await this.paneViewport(workspace, paneId);
        if (!holds(frame, text.split('\n')[0])) throw error;
        // livePane binds the next input to the record as it is now (and checks the pane is still this one).
        if (await this.livePane(workspace, sessionId) !== paneId) throw error;
        if (attempt >= 3) throw await notSent(frame, 'rest');
      }
    }
    const { ok, frame } = await waitFor(text, 2000 + Math.ceil(text.length / 10));
    if (ok === false) throw await notSent(frame, 'whole');
  }
  /** paste-buffer -d consumes the named buffer. A failed load, lost receipt or
   * refused paste still needs cleanup. Never retry the input on a lost receipt. */
  private async withPasteBuffer<T>(workspace: Workspace, buffer: string, input: string,
    paste: (sample?: PaneSample) => Promise<T>, afterLoad?: 'probe'): Promise<T> {
    try {
      const load = checkedBufferLoad(this.tmux.bind(this), buffer, Buffer.byteLength(input));
      if (afterLoad === 'probe') return await paste(await this.inputThenProbe(workspace, load, input));
      await this.transport.run(workspace, load, { input });
      return await paste();
    } catch (error) {
      await this.transport.run(workspace, `${this.tmux('delete-buffer', '-b', buffer)} 2>/dev/null || true`).catch(() => {});
      throw error;
    }
  }
  private async submitText(workspace: Workspace, sessionId: string, text: string, expectedPane?: string): Promise<void> {
    diagnostic.event('backend.send.request', { workspaceId: workspace.id, sessionId, ...summarize(text), automaticRetry: false });
    const paneId = await this.livePane(workspace, sessionId);
    if (expectedPane && paneId !== expectedPane) throw new SessionSettingError(t('backend.settingPaneChangedNoCommand'));
    const typing = this.typedInput(paneId, text);
    if (typing && await new NativeKeybindings(this.transport, workspace).permits((await this.locate(workspace)).claudeDir, 'ctrl+j', ['Chat'])) {
      // Recheck immediately before typing and before Enter. Never silently retry an uncertain send.
      if (await this.livePane(workspace, sessionId) !== paneId) throw new Error('The pane binding changed while sending; input was not submitted');
      await this.typeChecked(workspace, sessionId, paneId, text, typing);
      diagnostic.event('backend.send.typed', { paneId, lines: text.split('\n').length, newlineKey: 'ctrl+j' });
      if (await this.livePane(workspace, sessionId) !== paneId) throw new Error('The pane binding changed while sending; input was not submitted');
      await this.sendPaneInput(workspace, sessionId, this.tmux('send-keys', '-t', paneId, 'Enter'));
      diagnostic.event('backend.send.enter_accepted', { paneId, receipt: 'tmux_command_completed', claudeAcknowledged: false, automaticRetry: false });
      return;
    }
    const bufferName = `lectern-${randomUUID()}`;
    const afterPaste = await this.withPasteBuffer(workspace, bufferName, text, async afterLoad => {
      diagnostic.event('backend.send.buffer_loaded', { paneId, bufferName });
      // Each sample was taken after the preceding action. Recheck it before
      // issuing the next one, with the same guards as separate round trips.
      if (await this.livePane(workspace, sessionId, undefined, afterLoad) !== paneId) throw new Error('The pane binding changed while sending; input was not submitted');
      if (expectedPane) {
        const observation = await this.settingDriver(workspace, sessionId).inspect();
        if (observation.paneId !== expectedPane || !isIdleEmptyComposer(stripTerminalEscapes(observation.viewport), observation.viewport)) throw new SessionSettingError(t('backend.settingComposerChanged'));
      }
      const paste = this.guardedInput(workspace, sessionId, this.tmux('paste-buffer', '-p', '-r', '-d', '-b', bufferName, '-t', paneId));
      return this.inputThenProbe(workspace, `${paste} || exit 1\nsleep 0.1`);
    }, 'probe');
    diagnostic.event('backend.send.pasted', { paneId, bracketedPaste: true, preserveNewlines: true });
    if (await this.livePane(workspace, sessionId, undefined, afterPaste) !== paneId) throw new Error('The pane binding changed while sending; input was not submitted');
    await this.sendPaneInput(workspace, sessionId, this.tmux('send-keys', '-t', paneId, 'Enter'));
    diagnostic.event('backend.send.enter_accepted', { paneId, receipt: 'tmux_command_completed', claudeAcknowledged: false, automaticRetry: false });
  }
  async sendKey(workspace: Workspace, sessionId: string, key: TerminalKey): Promise<void> {
    return diagnostic.operation('backend.key', { workspaceId: workspace.id, sessionId, key }, async () => {
    if (!KEYS.has(key)) throw new Error('Unsupported terminal key');
    return this.withInput(workspace, sessionId, async () => {
    const paneId = await this.livePane(workspace, sessionId);
    await this.sendPaneInput(workspace, sessionId, this.tmux('send-keys', '-t', paneId, tmuxKey(key)));
    diagnostic.event('backend.key.accepted', { paneId, key, receipt: 'tmux_command_completed' });
    });
    });
  }
  async verifyTerminalPane(workspace: Workspace, sessionId: string, expectedPaneId: string, expected?: SettingRuntime): Promise<void> {
    assertPaneId(expectedPaneId);
    return this.withInput(workspace, sessionId, async () => {
      if (await this.livePane(workspace, sessionId, expected) !== expectedPaneId) throw new Error('Terminal pane changed; enable control again before sending input');
    });
  }
  /** Same rules for the per-command path and the persistent takeover link. */
  validateTerminalInput(input: TerminalInput) {
    if (!input || typeof input !== 'object' || !['text', 'literal', 'key'].includes(input.type)) throw new Error('Unsupported terminal input');
    if (input.type === 'key' && !KEYS.has(input.key)) throw new Error('Unsupported terminal key');
    if (input.type === 'literal' && (typeof input.text !== 'string' || !input.text.length || input.text.length > 1024 || /[\p{Cc}\p{Cs}]/u.test(input.text))) throw new Error('Typed terminal input must contain 1–1024 printable characters');
    if (input.type === 'text' && (typeof input.text !== 'string' || !input.text.length || Buffer.byteLength(input.text, 'utf8') > 65536 || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\p{Cs}]/u.test(input.text))) throw new Error('Terminal text must be 1–65,536 UTF-8 bytes without terminal control codes');
  }
  /**
   * A takeover's fast path: one persistent shell that sends keys as they come and
   * returns screen captures. The pane must still have the PID verified at takeover.
   */
  async openTerminalLink(workspace: Workspace, paneId: string, panePid: number, events: Parameters<typeof startTerminalLink>[2]): Promise<TerminalLink> {
    assertPaneId(paneId);
    if (!Number.isSafeInteger(panePid) || panePid < 2) throw new Error(t('backend.invalidPanePid'));
    const buffer = 'lectern-link-' + randomUUID();
    const script = linkScript({
      sendKeys: this.tmux('send-keys', '-t', paneId), loadBuffer: checkedBufferLoad(this.tmux.bind(this), buffer),
      pasteBuffer: this.tmux('paste-buffer', '-p', '-r', '-d', '-b', buffer, '-t', paneId),
      capture: this.tmux('capture-pane', '-p', '-e', '-t', paneId, ';', 'display-message', '-p', '-t', paneId, '#{pane_width} #{pane_height} #{cursor_x} #{cursor_y} #{cursor_flag}'),
      identity: this.tmux('display-message', '-p', '-t', paneId, '#{pane_pid}:#{pane_dead}'), expected: `${panePid}:0`,
    });
    const link = await startTerminalLink(await this.transport.stream(workspace, script), paneId, events);
    diagnostic.event('backend.terminal_link.opened', { workspaceId: workspace.id, paneId });
    return link;
  }
  async sendTerminalInput(workspace: Workspace, sessionId: string, input: TerminalInput, expectedPaneId: string, expected?: SettingRuntime, assertOwned?: () => void): Promise<void> {
    return diagnostic.operation('backend.terminal_input', { workspaceId: workspace.id, sessionId }, async () => {
      assertPaneId(expectedPaneId);
      this.validateTerminalInput(input);
      return this.withInput(workspace, sessionId, async () => {
        const paneId = await this.livePane(workspace, sessionId, expected);
        if (paneId !== expectedPaneId) throw new Error('Terminal pane changed; enable control again before sending input');
        assertOwned?.(); // The view may have closed during the foreground probe.
        const captureId = diagnostic.capture('terminal.input', input.type === 'key' ? input.key : input.text, { type: input.type, workspaceId: workspace.id, sessionId, paneId });
        diagnostic.event('backend.terminal_input.request', { paneId, type: input.type, key: input.type === 'key' ? input.key : undefined, captureId, automaticRetry: false });
        if (input.type === 'key') {
          await this.sendPaneInput(workspace, sessionId, this.tmux('send-keys', '-t', paneId, tmuxKey(input.key)));
          diagnostic.event('backend.terminal_input.accepted', { paneId, type: 'key', key: input.key, captureId, receipt: 'tmux_command_completed' });
          return;
        }
        if (input.type === 'literal') {
          // tmux itself treats a standalone ';' argv as a command separator,
          // even after shell quoting. Hex bytes preserve every literal key.
          const bytes = [...Buffer.from(input.text, 'utf8')].map(byte => byte.toString(16).padStart(2, '0'));
          await this.sendPaneInput(workspace, sessionId, this.tmux('send-keys', '-t', paneId, '-H', ...bytes));
          diagnostic.event('backend.terminal_input.accepted', { paneId, type: 'literal', captureId, automaticEnter: false, receipt: 'tmux_command_completed' });
          return;
        }
        const bufferName = `lectern-terminal-${randomUUID()}`;
        await this.withPasteBuffer(workspace, bufferName, input.text, async () => {
          diagnostic.event('backend.terminal_input.buffer_loaded', { paneId, bufferName, captureId });
          if (await this.livePane(workspace, sessionId, expected) !== paneId) throw new Error('The pane binding changed while pasting terminal text; input was not pasted');
          assertOwned?.();
          await this.sendPaneInput(workspace, sessionId, this.tmux('paste-buffer', '-p', '-r', '-d', '-b', bufferName, '-t', paneId));
          diagnostic.event('backend.terminal_input.accepted', { paneId, type: 'text', captureId, bracketedPaste: true, preserveNewlines: true, automaticEnter: false, receipt: 'tmux_command_completed' });
        });
      });
    });
  }
  /** Another CLI's /btw: ask a side question and read its answer in one step (CliBackend.askBtw); Claude Code's
   * goes step by step (btwStep). */
  askBtw(workspace: Workspace, sessionId: string, paneId: string, panePid: number, question: string, signal?: AbortSignal) {
    return this.cliOnly(workspace).askBtw(workspace, sessionId, paneId, panePid, question, signal);
  }
  /** Another CLI's rewind: to the first of `prompts` (the rest are the prompts after it) in its own menu
   * (CliBackend.rewindTo); Claude Code's is a turn action (rewindTo) checked against its records. */
  rewindToPrompts(workspace: Workspace, sessionId: string, paneId: string, panePid: number, prompts: string[]) {
    return this.cliOnly(workspace).rewindTo(workspace, sessionId, paneId, panePid, prompts);
  }
  async turnAction(workspace: Workspace, sessionId: string, paneId: string, panePid: number, action: NativeTurnAction, target?: RewindTarget, assertCurrent?: () => void, position?: TranscriptPosition, instanceId?: string) {
    const cli = this.cli(workspace);
    if (cli) return cli.turnAction(workspace, sessionId, paneId, panePid, action);
    assertPaneId(paneId);
    if (!Number.isSafeInteger(panePid) || panePid < 2) throw new Error(t('backend.invalidPanePid'));
    return this.withInput(workspace, sessionId, async () => {
      let historyGuard: string | undefined;
      if (target && position) {
        const session = await this.getSession(workspace, sessionId), location = await this.locate(workspace);
        const cursor = this.cursors.get(this.key(workspace,sessionId));
        // Read on since the rewind was chosen (nothing sent yet): the caller reads again first.
        if (cursor?.inode !== position.inode || cursor?.offset !== position.offset) throw new RewindRecordChanged();
        historyGuard = transcriptVersionGuard(this.transcriptPaths(session, location), cursor);
      }
      return performTurnAction(this.settingDriver(workspace, sessionId, {historyGuard, expected: {panePid, instanceId}, turnControls: true}), paneId, panePid, action, target, assertCurrent);
    });
  }
  /** A step of a /btw side question in this pane (native-btw.ts). */
  async btwStep(workspace: Workspace, sessionId: string, paneId: string, panePid: number, step: BtwStep) {
    this.claudeOnly(workspace);
    assertPaneId(paneId);
    if (!Number.isSafeInteger(panePid) || panePid < 2) throw new Error(t('backend.invalidPanePid'));
    return this.withInput(workspace, sessionId, () =>
      performBtwStep(this.settingDriver(workspace, sessionId, { expected: { panePid }, turnControls: true }), paneId, panePid, step));
  }
  /** Codex CLI's non-blocking questions (CodexBackend.answerAsyncQuestion). */
  async answerAsyncQuestion(workspace: Workspace, sessionId: string, paneId: string, panePid: number, target: import('../shared/codex-async').AsyncQuestionTarget,
    action: import('../shared/codex-async').AsyncQuestionAction) {
    const cli = this.cli(workspace);
    if (!cli?.answerAsyncQuestion) throw new Error(t('backend.notSupported', agentWords(workspace.agent)));
    assertPaneId(paneId);
    if (!Number.isSafeInteger(panePid) || panePid < 2) throw new Error(t('backend.invalidPanePid'));
    return this.withInput(workspace, sessionId, () => cli.answerAsyncQuestion!(workspace, sessionId, paneId, panePid, target, action));
  }
  async answerQuestion(workspace: Workspace, sessionId: string, paneId: string, panePid: number, screen: NativeQuestionScreen,
    action: QuestionAction, expected: SettingRuntime, position: TranscriptPosition | undefined, assertCurrent: () => void, asked?: AskedQuestion[]): Promise<boolean | void> {
    const cli = this.cli(workspace);
    if (cli?.answerQuestion) return cli.answerQuestion(workspace, sessionId, paneId, panePid, screen, action);
    if (cli) throw new Error(t('backend.notSupported', agentWords(workspace.agent)));
    assertPaneId(paneId);
    if (!Number.isSafeInteger(panePid) || panePid < 2) throw new Error(t('backend.invalidPanePid'));
    return this.withInput(workspace, sessionId, async () => {
      let historyGuard: string | undefined;
      if (position && position.inode !== 'missing') {
        const session = await this.getSession(workspace, sessionId), location = await this.locate(workspace);
        const cursor = this.cursors.get(this.key(workspace, sessionId));
        // Read on since the card was offered (a read in flight): nothing sent, as when the target's guard refuses.
        if (cursor?.inode !== position.inode || cursor.offset !== position.offset) throw new TranscriptChangedNoKeys();
        historyGuard = transcriptVersionGuard(this.transcriptPaths(session, location), cursor);
      }
      const driver = this.settingDriver(workspace, sessionId, { expected, historyGuard, assertCurrent, questionTabs: screen.tabs.length > 1, dialog: true });
      return performQuestionAction(driver, paneId, panePid, screen, action, assertCurrent, asked);
    });
  }
  async answerPermission(workspace: Workspace, sessionId: string, paneId: string, panePid: number, screen: NativePermissionScreen,
    action: PermissionAction, expected: SettingRuntime, position: TranscriptPosition | undefined, assertCurrent: () => void, call?: PermissionCall): Promise<boolean | void> {
    const cli = this.cli(workspace);
    if (cli) return cli.answerPermission(workspace, sessionId, paneId, panePid, screen, action);
    assertPaneId(paneId);
    if (!Number.isSafeInteger(panePid) || panePid < 2) throw new Error(t('backend.invalidPanePid'));
    return this.withInput(workspace, sessionId, async () => {
      let historyGuard: string | undefined;
      if (position && position.inode !== 'missing') {
        const session = await this.getSession(workspace, sessionId), location = await this.locate(workspace);
        const cursor = this.cursors.get(this.key(workspace, sessionId));
        if (cursor?.inode !== position.inode || cursor.offset !== position.offset) throw new TranscriptChangedNoKeys();
        historyGuard = transcriptVersionGuard(this.transcriptPaths(session, location), cursor);
      }
      const driver = this.settingDriver(workspace, sessionId, { expected, historyGuard, assertCurrent, dialog: true });
      return performPermissionAction(driver, paneId, panePid, screen, action, assertCurrent, call);
    });
  }
  // `dialog`: a question's or permission's keys (see `input`); their keyboard configuration is read along with the first frame.
  private settingDriver(workspace: Workspace, sessionId: string, options: { expected?: SettingRuntime; historyGuard?: string; assertCurrent?: () => void; onSwitchDispatch?: () => void; turnControls?: boolean; questionTabs?: boolean; dialog?: boolean } = {}): SettingDriver & TurnDriver & QuestionDriver {
    const { expected } = options;
    const resolve = async () => {
      const session = await this.getSession(workspace, sessionId);
      const location = await this.locate(workspace);
      return { session, location, revision: this.configRevision(workspace.id) };
    };
    const select = (panes: InternalPane[], session: SessionInfo, location: Location) => {
      const pane = this.currentPane(panes, session, location);
      if ((expected?.panePid !== undefined && pane?.pid !== expected.panePid)
        || (expected?.instanceId !== undefined && runtimeIdentity(workspace, location, pane) !== expected.instanceId)) {
        throw new SessionSettingError(t('backend.settingProcessChanged'));
      }
      return pane;
    };
    let resolved: ReturnType<typeof resolve> | undefined;
    const bindings = new NativeKeybindings(this.transport, workspace);
    let kind: SessionSettingKind = 'model';
    // The latest observation: pane, screen, and when it was read (with the full discovery).
    let last: { pane: InternalPane; viewport: string; location: Location; singleClaudePane: boolean; at: number } | undefined;
    let inlineRewindProbe = !this.options.claudeCommand;
    let pending: Awaited<ReturnType<SettingDriver['inspect']>> | undefined;
    // Settings and turn observations inspect the composer. Dialogs use plain
    // captures, except questions where the active tab is identified by style.
    const styled = !options.assertCurrent || !!options.questionTabs;
    const capture = (id: string, withStyle = styled) => this.tmux('capture-pane', '-p', '-J', ...(withStyle ? ['-e'] : []), '-t', id);
    const frameLimit = styled ? 65536 : 16384;

    // Capture only the expected pane and resolve the complete foreground/UUID
    // mapping in the same round trip. A changed or ambiguous binding discards
    // both captures. Two equal frames separated by a probe and a settle interval
    // can satisfy the native menu's stability check without another SSH call.
    const read = async (settle: boolean, input = '', rejectedNavigation?: string, switchSession = false, torn = 0, stdin?: string): Promise<{ paneId: string; viewport: string; stable: boolean; earlierViewport?: string }> => {
      const { session, location, revision } = await (resolved ??= resolve());
      this.assertCurrentWorkspaceConfiguration(workspace, revision);
      if (options.dialog) bindings.prefetch(location.claudeDir);
      const paneId = last?.pane.id ?? session.paneId ?? this.currentPane(await this.probe(workspace), session, location)?.id;
      if (!paneId) throw new SessionSettingError(t('backend.claudeNotForeground'));
      assertPaneId(paneId);
      if (switchSession) {
        options.onSwitchDispatch?.();
        const {stdout} = await this.transport.run(workspace, 'set -e\n' + input, { tag: 'session.branch.submit' });
        if (rejectedNavigation && stdout.equals(Buffer.from(rejectedNavigation))) throw new NavigationKeyNotSent();
        return { paneId, viewport: '', stable: false };
      }
      const marker = '__LECTERN_FRAME_' + randomUUID() + '__', boundary = '\0' + marker + '\0';
      const script = `set -e
${input}
lectern_frame() { { ${capture(paneId)} 2>&1; printf '%s%d' ${q(marker)} "$?"; } | head -c ${frameLimit + 128}; }
${settle ? 'lectern_frame\nsleep 0.06 &\nlectern_delay=$!' : ''}
printf '\\0'
(
${this.probeScript(location)}
)
printf '\\0%s\\0' ${q(marker)}
${settle ? 'wait "$lectern_delay"' : ''}
lectern_frame`;
      const { stdout } = await this.transport.run(workspace, script, { tag: input ? 'settings.input_observe' : 'settings.observe', input: stdin });
      this.assertCurrentWorkspaceConfiguration(workspace, revision);
      // Which guard refused the key (nothing was sent), for the diagnostics log.
      const refused = (reason: string) => diagnostic.event('backend.turn.key.refused', { workspaceId: workspace.id, sessionId, reason });
      if (rejectedNavigation && stdout.equals(Buffer.from(rejectedNavigation))) { refused('frame'); throw new NavigationKeyNotSent(); }
      if (rejectedNavigation && stdout.equals(Buffer.from(rejectedNavigation + TOPOLOGY_CHANGED))) { refused('topology'); throw new NavigationKeyNotSent(); }
      if (rejectedNavigation && stdout.equals(Buffer.from(rejectedNavigation + RECORD_CHANGED))) { refused('record'); throw new TranscriptChangedNoKeys(); }
      const split = stdout.indexOf(0), end = stdout.indexOf(boundary, split + 1);
      if (split < 0 || end < 0) throw new SessionSettingError(t('backend.settingScreenIncomplete'));
      const panes = this.parseProbe(workspace, location, stdout.subarray(split + 1, end));
      // A torn native record (see tornPresence): observe again, without the input, which
      // has either been sent already or refused. At most twice, as probe() does.
      if (torn < 2 && panes.some(pane => pane.id === paneId && pane.presenceTorn)) {
        await new Promise(resolve => setTimeout(resolve, 30));
        return read(settle, '', undefined, false, torn + 1);
      }
      const pane = select(panes, session, location);
      if (!pane?.active || !pane.claudePid || pane.id !== paneId || (last && (last.pane.pid !== pane.pid
        || last.pane.claudePid !== pane.claudePid || last.pane.serverInstance !== pane.serverInstance
        || last.pane.native?.procStart !== pane.native?.procStart
        || last.pane.native?.registrationId !== pane.native?.registrationId))) {
        throw new SessionSettingError(t('backend.settingBindingChanged'));
      }
      const decode = (bytes: Buffer) => {
        const index = bytes.lastIndexOf(marker);
        if (index < 0 || index > frameLimit || bytes.subarray(index + marker.length).toString() !== '0') throw new SessionSettingError(t('backend.settingScreenUnreadable'));
        return bytes.subarray(0, index).toString('utf8');
      };
      const viewport = decode(stdout.subarray(end + boundary.length));
      // The goal indicator's timer may tick between the two reads (composer-frame-guard.ts).
      const earlierViewport = settle ? decode(stdout.subarray(0, split)) : undefined;
      const stable = earlierViewport !== undefined && goalRowText(animatedLabelText(earlierViewport)) === goalRowText(animatedLabelText(viewport));
      last = { pane, viewport, location, singleClaudePane: panes.length === 1 && !!pane.native, at: Date.now() };
      return { paneId, viewport, stable, earlierViewport };
    };

    // Bind a key to the locally parsed frame at the instant of dispatch, even
    // on legacy panes without native PID records. Never send the captured text
    // back through the shell. A redraw or external draft aborts before input.
    const guard = (paneId: string, frameKind: 'effort' | 'setting-paste' | 'turn-composer' | 'exact', rejectedNavigation?: string, tailLines?: number) => {
      if (!last || last.pane.id !== paneId) throw new SessionSettingError(t('backend.settingPaneChangedNoInput'));
      const { pane, location } = last;
      const format = ['#{pane_id}', '#{pane_pid}', '#{session_name}:#{window_id}.#{pane_id}', '#{@lectern_session_id}', '#{@lectern_cwd}', '#{@lectern_claude_dir}', '#{pane_dead}', ...(pane.serverInstance ? ['#{pid}:#{start_time}'] : [])].join(SEP);
      const expected = [pane.id, pane.pid, pane.nativeTarget, pane.boundSessionId, pane.boundCwd, pane.boundClaudeDir, '0', ...(pane.serverInstance ? [pane.serverInstance] : [])].join(SEP);
      const contents = frameKind === 'turn-composer' ? turnContentsGuard(last.viewport, tailLines) : undefined;
      const withStyle = options.turnControls ? !!contents : styled;
      const viewport = withStyle ? last.viewport : stripTerminalEscapes(last.viewport);
      const frameGuard = contents ?? (frameKind === 'setting-paste' ? composerFrameGuard(viewport, tailLines)
        : { tailLines, ...(frameKind === 'effort' ? effortFrameGuard(viewport, tailLines) : { viewport, filter: '' }) });
      // The rows the digest covers, on the target and here (task rows, animated labels).
      const framed = guardWindow(viewport, frameGuard);
      return `[ "$(${this.tmux('display-message', '-p', '-t', paneId, format)})" = ${q(expected)} ] || { echo ${q(t('backend.settingPaneChangedNoInput'))} >&2; exit 1; }
ps -p ${pane.claudePid} -o pgid=,tpgid= | awk 'NF == 2 && $1 > 0 && $1 == $2 { found=1 } END { exit !found }' || { echo ${q(t('backend.claudeLeftNoInput'))} >&2; exit 1; }
${this.nativeGuard(pane, location, t('native.presenceChangedNoKeys'))}lectern_digest=$(${capture(paneId, withStyle)}${framed.filter} | head -c ${frameLimit + 1} | { if command -v sha256sum >/dev/null 2>&1; then sha256sum; else shasum -a 256; fi; })
[ "\${lectern_digest%% *}" = ${q(createHash('sha256').update(framed.expected).digest('hex'))} ] || { ${rejectedNavigation ? `printf '%s' ${q(rejectedNavigation)}; exit 0` : `echo ${q(t('native.screenChangedNoKeys'))} >&2; exit 1`}; }
`;
    };
    // Foreground discovery also rejects a second active pane claiming this
    // UUID. Check all panes before each input, then bind the dispatch itself to
    // both the observed target and the last parsed viewport on the target.
    const input = async (paneId: string, key: string, contexts: Parameters<NativeKeybindings['guard']>[2], command: string, settle: boolean, tailLines?: number,
      flags: { settingPaste?: boolean; switchSession?: boolean; recordBound?: boolean; rewindBatch?: boolean;
        dialog?: boolean; stdin?: string } = {}) => {
      const { settingPaste = false, switchSession = false, recordBound = true, rewindBatch = false, dialog = false } = flags;
      const { session, location, revision } = await (resolved ??= resolve());
      this.assertCurrentWorkspaceConfiguration(workspace, revision);
      // A single pane with a verified native Claude can check uniqueness on
      // the target before sending. Other layouts use full discovery, except a dialog's
      // keys (question, permission) that the previous read, its discovery included, just
      // saw: one round trip a key over a slow link instead of two (the command's own
      // guards still bind it to that pane, its process, its native record and its screen).
      const singlePane = rewindBatch && inlineRewindProbe && last?.singleClaudePane;
      const recent = dialog && !!last && last.pane.id === paneId && Date.now() - last.at <= RECENT_DISCOVERY_MS;
      const [keymap, pane] = await Promise.all([bindings.guard(location.claudeDir, key, contexts),
        singlePane || recent ? last?.pane : this.probe(workspace).then(panes => select(panes, session, location))]);
      if (!pane?.active || pane.id !== paneId || pane.claudePid !== last?.pane.claudePid) throw new SessionSettingError(t('backend.settingBindingChanged'));
      // This one-use receipt can only be printed on the guard branch before
      // send-keys. A transport error after dispatch never authorizes a retry.
      const guardedNavigation = (contexts.includes('ModelPicker') && ['Up', 'Down', 'Home', 'End', 'PageUp', 'PageDown', 'Escape'].includes(key))
        || (contexts.includes('EffortSlider') && ['Left', 'Right', 'Escape'].includes(key));
      const recordChecked = !!options.historyGuard && recordBound;
      const rejectedNavigation = guardedNavigation || switchSession || options.assertCurrent || recordChecked || singlePane || settingPaste
        ? 'LECTERN_MENU_KEY_NOT_SENT_' + randomUUID() : undefined;
      const frameKind = settingPaste ? 'setting-paste' : contexts.includes('EffortSlider') ? 'effort'
        : options.turnControls && contexts.includes('Chat') && key !== 'Escape' ? 'turn-composer' : 'exact';
      // The transcript revision guard runs first: its failure is printed as a receipt that
      // nothing was sent (TranscriptChangedNoKeys), for a question or permission answer and for
      // a rewind's keys alike (the rewind is then chosen again from a fresh read).
      // Ctrl+U only takes out a command Lectern itself typed (withdrawCommand), and Esc closes the
      // rewind menu Lectern opened (`close`): both are bound to the frame they act on, not to
      // the transcript revision a rewind was chosen from.
      const recordGuard = recordChecked ? receiptOnFailure(options.historyGuard!, rejectedNavigation + RECORD_CHANGED) : '';
      const topologyGuard = singlePane ? `lectern_single_pane="$(${this.probePanes()} | awk -F '[|]~lectern~[|]' '{print $1}')"
if [ "$lectern_single_pane" != ${q(paneId)} ] || ! ps -eo pid=,ppid=,pgid=,tpgid=,args= | awk -v root=${pane.pid} -v claude=${pane.claudePid} '
function descends(pid, ancestor, depth) {
  for (depth=0; pid>0 && depth<256; depth++) {
    if (pid==ancestor) return 1
    pid=parent[pid]
  }
  return 0
}
$1 ~ /^[0-9]+$/ { parent[$1]=$2; foreground[$1]=$3==$4 && $4>0; command[$1]=$5 }
END {
  if (!foreground[claude] || !descends(claude,root) || command[claude] !~ /(^|[/])claude$/) exit 1
  for (pid in foreground) if (foreground[pid] && descends(pid,root) && !descends(pid,claude)) {
    if (!descends(claude,pid) || command[pid] !~ /^(-|[^[:space:]]*[/])?(sh|bash|dash|zsh|ksh)$/) exit 1
  }
}'; then printf '%s' ${q(rejectedNavigation! + TOPOLOGY_CHANGED)}; exit 0; fi
` : '';
      options.assertCurrent?.();
      try {
        return await read(settle, topologyGuard + recordGuard + keymap + guard(paneId, frameKind, rejectedNavigation, tailLines) + command, rejectedNavigation, switchSession, 0, flags.stdin);
      } catch (error) {
        // Only a pre-send refusal can try again with full discovery.
        if (singlePane && error instanceof NavigationKeyNotSent) inlineRewindProbe = false;
        throw error;
      }
    };
    const submitCommand = async (command: string, paneId: string) => {
      kind = command.startsWith('/effort') ? 'effort' : 'model';
      pending = await input(paneId, 'Enter', ['Chat'], this.tmux('send-keys', '-t', paneId, 'Enter') + '\nsleep 0.03', true);
    };
    const turnFrame = (frame: Awaited<ReturnType<typeof read>>) =>
      ({ ...frame, panePid: last!.pane.pid, nativeStatus: last!.pane.native?.status, nativeWaitingFor: last!.pane.native?.waitingFor });
    const rewindObservation = (frame: Awaited<ReturnType<typeof read>>) => {
      if (frame.earlierViewport === undefined) throw new SessionSettingError(t('backend.settingScreenIncomplete'));
      return { ...turnFrame(frame), earlierViewport: frame.earlierViewport };
    };
    // Give the TUI time to repaint before the capture already carried by the
    // guarded command. A caller still polls if it cannot verify the transition.
    // `observeAfter` in ms (true: 15) before the frame read in the same command.
    // A dialog's key, then (in the same command) a wait until the screen differs from just before it
    // (`redraw`), or a moment: the frame the command reads after it then usually shows its effect.
    const afterDialogInput = (paneId: string, command: string, redraw: boolean) => redraw
      ? `lectern_before=$(${capture(paneId)})\n${command}\nlectern_wait=0\nwhile [ "$lectern_wait" -lt ${REDRAW_POLLS} ]; do sleep 0.02; [ "$(${capture(paneId)})" != "$lectern_before" ] && break; lectern_wait=$((lectern_wait + 1)); done`
      : `${command}\nsleep 0.03`;
    const afterTurnInput = (command: string, observeAfter?: boolean | number) =>
      command + (observeAfter ? `\nsleep ${((observeAfter === true ? 15 : Math.min(Math.max(observeAfter, 1), 1000)) / 1000).toFixed(3)}` : '');
    return {
      frame: async () => turnFrame(await read(false)),
      rewindBatch: {
        move: async (key, count) => {
          if (!last || !Number.isInteger(count) || count < 1 || count > MAX_REWIND_BATCH)
            throw new Error(t('backend.nativeScreenUnchecked'));
          const { pane, viewport } = last;
          const lines = rewindGuardLines(viewport);
          if (lines === undefined) throw new Error(t('backend.nativeScreenUnchecked'));
          const binding = key === 'up' ? 'Up' : 'Down';
          const command = this.tmux('send-keys', '-t', pane.id, ...Array<string>(count).fill(binding));
          // Let the buffered keys reach the TUI before the first capture. The
          // second capture on the target is at least another 60 ms later.
          return rewindObservation(await input(pane.id, binding, ['Select', 'Confirmation'], command + '\nsleep 0.06', true, lines, { rewindBatch: true }));
        },
        observe: async () => rewindObservation(await read(true)),
      },
      questionKey: async (key, tailLines, redraw = true) => {
        if (!last) throw new Error(t('backend.questionScreenUnchecked'));
        const paneId = last.pane.id, binding = key === 'BTab' ? 'shift+tab' : key.replace(/^C-/, 'ctrl+');
        return turnFrame(await input(paneId, binding, ['Question', 'Select', 'Confirmation', 'Tabs', 'TextInput'],
          afterDialogInput(paneId, this.tmux('send-keys', '-t', paneId, key), redraw), false, tailLines, { dialog: true }));
      },
      pasteQuestion: async text => {
        if (!last) throw new Error(t('backend.questionInputUnchecked'));
        const paneId = last.pane.id, name = 'lectern-answer-' + randomUUID();
        // Loaded only once the guards passed, and deleted by the paste itself: nothing is left on a refusal.
        const paste = `${checkedBufferLoad(this.tmux.bind(this), name, Buffer.byteLength(text))} || exit 1
${this.tmux('paste-buffer', '-p', '-r', '-d', '-b', name, '-t', paneId)} || {
  ${this.tmux('delete-buffer', '-b', name)} 2>/dev/null || true
  exit 1
}`;
        return turnFrame(await input(paneId, 'Enter', ['Question', 'Select', 'Confirmation', 'TextInput'], afterDialogInput(paneId, paste, true),
          false, undefined, { dialog: true, stdin: text }));
      },
      keyForTurn: async (action, footerOnly, observeAfter, count = 1) => {
        if (!last) throw new Error(t('backend.nativeScreenUnchecked'));
        const { pane, viewport } = last;
        const keys: Record<typeof action, [string, string[]]> = {
          queue: ['ctrl+x enter', ['C-x','Enter']], steer: ['ctrl+x ctrl+s', ['C-x','C-s']],
          stop: ['Escape',['Escape']], up: ['Up',['Up']], down: ['Down',['Down']],
          accept: ['Enter',['Enter']], cancel: ['Escape',['Escape']], close: ['Escape',['Escape']], submit: ['Enter',['Enter']], clear: ['ctrl+c',['C-c']],
          erase: ['ctrl+u', ['C-u']], switchSession: ['Enter', ['Enter']], pull: ['Up', ['Up']],
        };
        // Only Ctrl+U repeats (clearing a draft of many rows in one guarded command); anything else is one key.
        if (!Number.isSafeInteger(count) || count < 1 || count > 1 && (action !== 'erase' || count > MAX_ERASE_BATCH)) throw new Error(t('backend.nativeScreenUnchecked'));
        const [binding, tmuxKeys] = keys[action];
        const contexts: Parameters<NativeKeybindings['guard']>[2] = ['up','down','accept','cancel','close'].includes(action) ? ['Select','Confirmation'] : ['Chat'];
        const tail = footerOnly && turnComposer(viewport)?.tailLines;
        const frame = await input(pane.id, binding, contexts, afterTurnInput(this.tmux('send-keys', '-t', pane.id, ...Array.from({ length: count }, () => tmuxKeys).flat()), observeAfter), false,
          tail ? tail - 1 : rewindGuardLines(viewport), { switchSession: action === 'switchSession', recordBound: action !== 'erase' && action !== 'close' });
        if (observeAfter) return turnFrame(frame);
      },
      typeForTurn: async text => {
        if (!last) throw new Error(t('backend.nativeScreenUnchecked'));
        const { pane, viewport } = last;
        // Literal keys into a menu's field (a rewind summary's context), guarded on the menu shown.
        const frame = await input(pane.id, 'Enter', ['Select', 'Confirmation'], afterTurnInput(this.tmux('send-keys', '-t', pane.id, '-l', '--', tmuxLiteral(text)), 60), false, rewindGuardLines(viewport));
        return turnFrame(frame);
      },
      btwKey: async (key, count, footerOnly, observeAfter) => {
        if (!last) throw new Error(t('backend.nativeScreenUnchecked'));
        const { pane, viewport } = last;
        // Bound to the /btw panel as read (from its border down, or its hints alone while it answers).
        const tail = btwGuardLines(viewport, footerOnly);
        if (tail === undefined || !Number.isInteger(count) || count < 1 || count > 60) throw new Error(t('backend.nativeScreenUnchecked'));
        const [binding, keys] = key === 'close' ? ['Escape', ['Escape']] : key === 'down' ? ['Down', Array<string>(count).fill('Down')]
          : key === 'home' ? ['Home', ['Home']] : key === 'fork' ? ['f', ['f']] : ['x', ['x']];
        // The panel takes no keybinding context of its own: only a global rebinding of the key refuses it.
        const frame = await input(pane.id, binding, [], afterTurnInput(this.tmux('send-keys', '-t', pane.id, ...keys), observeAfter), false, tail, { recordBound: false });
        if (observeAfter) return turnFrame(frame);
      },
      pasteForTurn: async (text, footerOnly, observeAfter) => {
        if (!last) throw new Error(t('backend.nativeInputUnchecked'));
        const { pane, viewport } = last;
        const name = 'lectern-turn-' + randomUUID();
        const tail = footerOnly && turnComposer(viewport)?.tailLines;
        const typing = this.typedInput(pane.id, text);
        if (typing && await bindings.permits(last.location.claudeDir, 'ctrl+j', ['Chat'])) {
          // The turn action checks the box holds the text before its Enter (native-turn-controls). A first
          // line pasted on its own is awaited before the rest is typed, as typeChecked does: 2.1.300 and
          // 2.1.321 drop that paste now and then, and the lines typed after it landed without it (the
          // matrix's multiline-rewind-goal left them in the box). Pasted again once into a box still empty.
          const first = text.split('\n')[0];
          if (typing.head) {
            for (let attempt = 1; ; attempt++) {
              const headTail = footerOnly && turnComposer(last.viewport)?.tailLines;
              await input(pane.id, 'ctrl+j', ['Chat'], typing.head, false, headTail ? headTail - 1 : undefined);
              let editor: ReturnType<typeof turnComposer>;
              for (const end = Date.now() + 2000; ; await new Promise(resolve => setTimeout(resolve, 60))) {
                editor = turnComposer((await read(false)).viewport);
                if (boxHolds(editor, first) || Date.now() >= end) break;
              }
              if (boxHolds(editor, first)) break;
              diagnostic.event('backend.turn.first_line_missing', { paneId: pane.id, attempt, empty: !!editor?.empty }, 'warn');
              if (attempt >= 2 || !editor?.empty) throw new Error(t(editor?.empty ? 'backend.typedNotSentCleared' : 'backend.typedNotSentLeft'));
            }
          }
          // The first line is in. A reply that ends meanwhile makes Claude Code rewrite its session record,
          // which refuses the next key unsent (the matrix's multiline-reply-goal): while the box holds just
          // that line, type the rest on the frame as it is now; failing that, take the line out again.
          const footer = () => { const lines = footerOnly && turnComposer(last!.viewport)?.tailLines; return lines ? lines - 1 : undefined; };
          for (let attempt = 1; ; attempt++) {
            try {
              const frame = await input(pane.id, 'ctrl+j', ['Chat'], afterTurnInput(typing.rest, observeAfter), false, footer());
              return observeAfter ? turnFrame(frame) : undefined;
            } catch (error) {
              if (!typing.head || !keysNotSent(error)) throw error;
              await new Promise(resolve => setTimeout(resolve, 100 * attempt));
              const firstOnly = boxHolds(turnComposer((await read(false)).viewport), first);
              if (firstOnly && attempt < 3) continue;
              let cleared = false;
              if (firstOnly) try {
                await input(pane.id, 'ctrl+u', ['Chat'], this.tmux('send-keys', '-t', pane.id, 'C-u'), false, footer(), { recordBound: false });
                await new Promise(resolve => setTimeout(resolve, 100));
                cleared = turnComposer((await read(false)).viewport)?.empty === true;
              } catch { /* reported below */ }
              diagnostic.event('backend.turn.rest_refused', { paneId: pane.id, attempt, firstOnly, cleared }, 'warn');
              throw new Error(t(cleared ? 'backend.typedNotSentCleared' : 'backend.typedNotSentLeft'));
            }
          }
        }
        return this.withPasteBuffer(workspace, name, text, async () => {
          const command = this.tmux('paste-buffer','-p','-r','-d','-b',name,'-t',pane.id);
          const frame = await input(pane.id, 'Enter', ['Chat'], afterTurnInput(command, observeAfter), false, tail ? tail - 1 : undefined);
          if (observeAfter) return turnFrame(frame);
        });
      },
      guardsViewport: true,
      permitsPageKey: async key => Boolean(last && (!this.options.claudeCommand || basename(this.options.claudeCommand) === 'claude')
        && await bindings.permits(last.location.claudeDir, key, ['ModelPicker', 'Select'])),
      submitPending: submitCommand,
      inspect: async (settle = false) => {
        if (!pending) return read(settle);
        const frame = pending;
        pending = undefined;
        return frame;
      },
      type: async (command, paneId) => {
        // Fixed ASCII literals only: the bare menu commands or a whitelisted inline switch.
        if (command !== '/model' && command !== '/effort' && !inlineSettingCommand.test(command)) throw new SessionSettingError(t('backend.unsupportedSettingCommand'));
        if (!last || !isIdleEmptyComposer(last.viewport)) throw new SessionSettingError(t('backend.composerNotEmpty'));
        let idleViewport = last.viewport;
        kind = command.startsWith('/effort') ? 'effort' : 'model';
        const buffer = 'lectern-setting-' + randomUUID();
        // Both commands are fixed ASCII literals. Load and consume the private
        // tmux buffer on the target. Re-probe after paste, before Enter.
        let pasted = await sendGuarded(() => input(paneId, 'Enter', ['Chat'], `${this.tmux('set-buffer', '-b', buffer, command)}
trap ${q(this.tmux('delete-buffer', '-b', buffer) + ' 2>/dev/null || true')} 0
${this.tmux('paste-buffer', '-p', '-r', '-d', '-b', buffer, '-t', paneId)}
sleep 0.1`, false, undefined, { settingPaste: true }), async () => {
          const frame = await read(false);
          if (frame.paneId !== paneId || !isIdleEmptyComposer(frame.viewport)) throw new SessionSettingError(t('backend.composerNotEmpty'));
          idleViewport = frame.viewport;
        }, 2).catch(error => {
          if (!keysNotSent(error) || error instanceof TranscriptChangedNoKeys) throw error;
          throw new SettingPasteNotSent(error.message);
        });
        // tmux acknowledges the paste before Claude paints it. A timer tick can
        // repaint the old draft, so ignore goal and task rows only while waiting.
        // A changed draft, permission prompt or foreground process ends the wait.
        const frameForEcho = (viewport: string) => {
          const rows = viewport.split('\n');
          const end = taskRowsStart(rows.map(row => stripTerminalEscapes(row).replace(/\u00a0/g, ' ')));
          return goalRowText(rows.slice(0, end).join('\n'));
        };
        const idleFrame = frameForEcho(idleViewport);
        for (const delayMs of [60, 120, 240]) {
          if (frameForEcho(pasted.viewport) !== idleFrame && !isIdleEmptyComposer(pasted.viewport)) break;
          diagnostic.event('backend.settings.await_redraw', { kind, paneId, delayMs });
          await new Promise(resolve => setTimeout(resolve, delayMs));
          pasted = await read(false);
        }
        const holdsCommand = ({ viewport }: typeof pasted) => !turnComposer(viewport)?.empty
          && hasPendingSettingCommand(viewport, command as Parameters<typeof hasPendingSettingCommand>[1], idleViewport);
        const commandNotRun = async (refused: boolean) => {
          // Withdraw only from a current frame that still shows exactly the command we pasted.
          const erase = async () => { await input(paneId, 'ctrl+u', ['Chat'], this.tmux('send-keys', '-t', paneId, 'C-u'), false); };
          const cleared = await withdrawCommand({ keyForTurn: erase }, command, async () => {
            const { viewport } = await read(false);
            if (last?.pane.native?.status === 'waiting') throw new SessionSettingError(t('native.composerBusyNoCommand'));
            return viewport;
          });
          return new SessionSettingError(notRunError(command, cleared, refused).message);
        };
        if (!holdsCommand(pasted)) {
          diagnostic.capture('settings.viewport', pasted.viewport, { kind, phase: 'command-entry-rejected', paneId, sessionId });
          throw await commandNotRun(false);
        }
        try {
          // An advisory can repaint after the paste echo. Re-read before each retry
          // and keep Enter bound to the full frame that still holds our draft.
          // Pressed again while the input box still holds the command and no turn runs: background
          // subagents keep Claude Code's record busy after its reply, with the prompt back on screen.
          await sendGuarded(() => submitCommand(command, paneId), async () => {
            const frame = await read(false);
            const status = last?.pane.native?.status;
            if (!holdsCommand(frame) || turnComposer(frame.viewport)?.running || (status !== undefined && status !== 'idle' && status !== 'busy')) {
              throw new SessionSettingError(t('native.composerBusyNoCommand'));
            }
          }, 4);
        } catch (error) {
          if (!keysNotSent(error)) throw error;
          throw await commandNotRun(true);
        }
      },
      key: async (key, paneId, confirmation) => {
        if (!last) throw new SessionSettingError(t('backend.settingScreenUnread'));
        const context = kind === 'model' ? 'ModelPicker' : 'EffortSlider';
        const send = key === 's' ? this.tmux('send-keys', '-t', paneId, '-l', 's') : this.tmux('send-keys', '-t', paneId, key);
        pending = await input(paneId, key, confirmation ? ['Confirmation', 'Select'] : [context, 'Select'], send + '\nsleep 0.03', true);
        diagnostic.event('backend.settings.key_accepted', { paneId, key, receipt: 'tmux_command_completed', automaticRetry: false });
      },
    };
  }
  bindSettingChoices(workspace: Workspace, sessionId: string, paneId: string, choices: SettingChoices): SessionSettingSnapshot {
    assertSessionId(sessionId);
    assertPaneId(paneId);
    return this.settings.bindChoices({ workspaceId: workspace.id, sessionId, targetKey: sessionSettingsTarget(workspace) }, paneId, choices);
  }
  async setUltracode(workspace: Workspace, sessionId: string, on: boolean, expected?: SettingRuntime): Promise<{ ultracode: boolean; message: string }> {
    this.claudeOnly(workspace);
    return this.withInput(workspace, sessionId, () => this.settings.setUltracode(this.settingDriver(workspace, sessionId, { expected }),
      { workspaceId: workspace.id, sessionId, targetKey: sessionSettingsTarget(workspace) }, on));
  }
  async setSessionSetting(workspace: Workspace, sessionId: string, token: string, optionId: string, expected?: SettingRuntime, mode: SettingSwitchMode = 'menu'): Promise<SessionSettingSnapshot> {
    const cli = this.cli(workspace);
    if (cli) return this.withInput(workspace, sessionId, async () => {
      const { kind, choice, applied } = this.settings.takeChoice({ workspaceId: workspace.id, sessionId, targetKey: sessionSettingsTarget(workspace) }, token, optionId);
      await cli.switchSetting(workspace, sessionId, expected?.panePid, kind, choice.value ?? choice.label, choice.label);
      return applied;
    });
    return this.withInput(workspace, sessionId, async () => {
      const driver = this.settingDriver(workspace, sessionId, { expected }), context = { workspaceId: workspace.id, sessionId, targetKey: sessionSettingsTarget(workspace) };
      // Inline: one typed command. Choices without an inline name use the menu.
      if (mode === 'inline') { const applied = await this.settings.setInline(driver, context, token, optionId); if (applied) return applied; }
      return this.settings.set(driver, context, token, optionId);
    });
  }
  private directoryTrustDriver(workspace: Workspace, session: SessionInfo, location: Location, configurationRevision: number): TrustDriver {
    // One round trip per observation: the setting driver captures the pane and
    // resolves the foreground/UUID mapping together, binds every key to the
    // exact frame it was chosen from, and returns the frame painted after it.
    const assertCurrent = () => this.assertCurrentWorkspaceConfiguration(workspace, configurationRevision);
    const driver = this.settingDriver(workspace, session.id, { assertCurrent });
    // After Enter Claude registers its native presence (or exits on No), so the
    // pre-trust identity no longer binds. Closure is read-only: re-resolve the
    // session's pane on every observation instead.
    let phase: 'guarded' | 'entered' | 'closure' = 'guarded';
    const observe = async (): Promise<TrustObservation> => {
      assertCurrent();
      const pane = this.currentPane(await this.probe(workspace), session, location);
      assertCurrent();
      if (!pane?.active) return { paneId: pane?.id, active: false, viewport: '', cwdAliases: location.cwdAliases };
      const viewport = (await this.navigationViewports(workspace, [pane])).get(pane.id);
      assertCurrent();
      if (viewport?.error || viewport?.screen === undefined) throw new DirectoryTrustError(viewport?.error || t('backend.trustScreenUnreadable'));
      return { paneId: pane.id, active: true, viewport: viewport.screen, cwdAliases: location.cwdAliases };
    };
    return {
      inspect: async () => {
        if (phase === 'closure') return observe();
        try {
          const frame = await driver.inspect();
          if (phase === 'entered') phase = 'closure';
          return { paneId: frame.paneId, active: true, viewport: withoutOscLinks(frame.viewport), cwdAliases: location.cwdAliases };
        } catch (error) {
          if (phase === 'entered') { phase = 'closure'; return observe(); }
          const current = await observe();
          if (!current.active) return current;
          throw error;
        }
      },
      key: async (key, expectedPane) => {
        try {
          await driver.key(key, expectedPane, true);
          if (key === 'Enter') phase = 'entered';
        } catch (error) {
          if (error instanceof NavigationKeyNotSent) throw new TrustKeyNotSent(t('backend.trustKeysNotSent'));
          if (error instanceof KeybindingUnconfirmed) throw new TrustKeyNotSent(error.message);
          // Enter and the frame after it share one round trip. Whether it landed
          // is decided by the closure check, which never presses anything again.
          if (key !== 'Enter') throw error;
          phase = 'closure';
          diagnostic.event('backend.directory_trust.enter_unobserved', { paneId: expectedPane, error: error instanceof Error ? error.message : String(error) });
        }
        diagnostic.event('backend.directory_trust.key_accepted', { paneId: expectedPane, key, receipt: 'tmux_command_completed', automaticRetry: false });
      },
    };
  }
  async getDirectoryTrust(workspace: Workspace, sessionId: string): Promise<DirectoryTrustSnapshot | undefined> {
    // Claude Code's trust dialog; another CLI's is a card of its own (answerPermission).
    if (this.cli(workspace)) return undefined;
    return this.withInput(workspace, sessionId, async () => {
      const location = await this.locate(workspace), session = await this.getSession(workspace, sessionId), revision = this.configRevision(workspace.id);
      return this.directoryTrust.get(this.directoryTrustDriver(workspace, session, location, revision), { workspaceId: workspace.id, sessionId, targetKey: `${workspaceSignature(workspace)}:${revision}` });
    });
  }
  async respondDirectoryTrust(workspace: Workspace, sessionId: string, token: string, decision: DirectoryTrustDecision): Promise<DirectoryTrustResult> {
    this.claudeOnly(workspace);
    return this.withInput(workspace, sessionId, async () => {
      const location = await this.locate(workspace), session = await this.getSession(workspace, sessionId), revision = this.configRevision(workspace.id);
      return this.directoryTrust.respond(this.directoryTrustDriver(workspace, session, location, revision), { workspaceId: workspace.id, sessionId, targetKey: `${workspaceSignature(workspace)}:${revision}` }, token, decision);
    });
  }
  async dispose(): Promise<void> {
    this.completions.reset();
    for (const key of this.readGenerations.keys()) this.releaseCursor(key);
    this.screens.clear();
    await Promise.all(Object.values(this.cliBackends).map(cli => cli.dispose?.().catch(() => {})));
    await this.transport.dispose(); await this.options.historyIndexStore?.flush();
  }
}
