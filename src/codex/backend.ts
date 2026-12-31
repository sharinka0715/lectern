import { randomUUID } from 'node:crypto';
import type { JsonRecord } from '../core/jsonl';
import type { Transport } from '../backend/transport';
import { quoteShell as q, quoteTargetPath as expandPath } from '../backend/transport';
import { inputFrame, inputPaneMatches } from '../backend/input-frame';
import { PaneCache, paneScope } from '../backend/pane-state';
import { checkedBufferLoad } from '../backend/paste-buffer';
import type { ReadResult, SubagentRead } from '../backend';
import type { CliBackend } from '../backend/cli-backend';
import type { HistoryCursor, HistoryPage, LiveCursor } from '../backend/transcript-pages';
import type { TurnAction, TurnActionResult } from '../shared/turn-controls';
import type { NativePermissionScreen, PermissionAction } from '../shared/native-permission';
import type { CompletionItem, HistoryScan, PaneInfo, ReplyBaselines, ResumedSession, SessionInfo, SubagentFile, TerminalFrame, TurnScan, Workspace, WorkspaceDiscovery } from '../shared/types';
import type { LaunchChoices, ModelCatalog } from '../shared/model-catalog';
import type { SettingsFileValidation } from '../shared/conversation-settings';
import type { HostTool } from '../shared/host-tools';
import type { TaskOutputRead, TaskOutputWindow } from '../backend/task-output-files';
import type { ActivityReadTarget } from '../core/session-activity';
import { normalizeSettingsPath } from '../backend/conversation-settings';
import { codexCheckScript, codexInspectScript, codexInspection, codexProfileWatch, codexStageScript, codexUnstageScript, parseCodexCheck, parseCodexStage, type CodexProfile } from './settings-file';
import { PermissionInputUnconfirmed } from '../backend/native-permission-actions';
import { agentWords, t } from '../shared/i18n';
import { diagnostic } from '../diagnostics';
import { countsSummary } from '../core/background-work';
import { stripTerminalEscapes } from '../core/screen';
import { completeLines, liveLines, emptyLine, type PartialLine } from '../agy/read';
import { foldersExistScript } from '../agy/discovery';
import { SendStarts } from '../agy/send-start';
import { codexOpenRolloutsScript, parseOpenRollouts, pickOpenThread } from './discovery';
import { CODEX_SESSION_PREFIX, PANE_BYPASS, PANE_COMPACT, PANE_CWD, PANE_SESSION, PANE_THREAD, UUID, codexAlive, codexHistoryProjects,
  codexPaneProbe, codexThreadsScript, parseCodexPanes, parseCodexThreads, type CodexPane, type CodexThread } from './discovery';
import { parseCodexAutoCompact } from '../shared/compact-threshold';
import { ZST_COPY_MINUTES, codexGoalBeforeScript, codexHeadScript, codexOlderScript, codexWindowScript, decodeCodexHead, decodeCodexOlder, decodeCodexWindow, parseCodexGoalBefore, turnStarts, zstSweep } from './read';
import { FIRST_EXTRA_BYTES, FIRST_SCREEN, MAX_EXTRA_BYTES, firstScreenPart, historyPage, screenCount, screenFull, type PageLine, type TurnPage } from './first-screen';
import { CodexTopology, parseLine, parseRecordId, rolloutIdOf, translateLine, translateLines, type CodexTokenSample, type CodexTranslateContext } from './transcript';
import { isLegacyRollout, translateLegacyLines } from './legacy';
import { codexLineage, fileOffset, logicalOffset, olderRead, rolloutOf, segmentContext, sessionMeta, type CodexLineage, type CodexSessionMeta } from './lineage';
import { joinTurnScans } from '../backend/turn-index';
import { codexTurnIndexScript, parseCodexTurnIndex } from './turn-index';
import { codexReapScript, codexSandboxGroupsScript, parseCodexSandboxGroups, type CodexSandboxGroup } from './sandbox-reap';
import { codexBoxHolds, codexGuardGap, codexLoading, codexScreenStatus, parseCodexScreen, type CodexScreen } from './screen';
import type { CodexStatusLine } from './status-line';
import { codexGoalIndicator } from './goal';
import { codexLastTurn } from './preview';
import { codexEndpointBilling, codexExecutionMode, codexObservation } from './observation';
import { credentialStampScript, parseCredentialStamp } from '../backend/account-scripts';
import { CodexCatalogs, codexModelCatalog, codexModelsScript, parseCodexModelsOutput } from './models';
import { codexSwitchCommand, codexSwitchOutcome } from './settings';
import { codexBoxRefusal, codexPasteLanded, codexPasteText } from './send';
import { codexImageMentions, codexPastedPath, imageOutcome, imagesAttached } from './attachments';
import { CodexKeyNotSent, answerCodexDialog, openCodexSubagentApproval, sendGuidance } from './dialog-keys';
import { answerCodexQuestion } from './question-keys';
import { rememberAnswer, rememberQuestions, type CodexQuestionMemo } from './questions';
import { CodexNotices } from './notices';
import { setCodexPlanMode } from './plan-mode';
import { CODEX_TRUST_CHOICE, codexDialogCard, isMcpApproval, isSubagentReviewScreen } from './dialogs';
import type { NativeQuestionScreen } from '../shared/native-question';
import type { QuestionAction } from '../shared/question-action';
import { codexSkillItems, codexSkillsScript } from './skills';
import { codexStartsTurn } from '../shared/codex-commands';
import { codexSendsCommand, commandReady, longCommandLanded, longCommandParts, threadLocked } from './commands';
import { codexTitleScript, namedAs, parseCodexTitle, renameSavedThread } from './rename';
import { normalizeSessionTitle } from '../shared/session-title';
import { closeCodexSide, codexSideDialog, codexSideView, otherThreadView, parseSideAnswer, sideAnswerScript, sideMarkScript } from './side';
import { codexRewindable, promptRestored, selectedPrompt, selectionIs, steerRefused } from './rewind';
import { CodexQueueMemory, CodexQueueStopped, holdsStoppedQueue, queuedOriginal, withdrawCodexQueue, type CodexQueueKeys } from './queue';
import { spanDigest } from '../agy/backend';
import type { CodexRead } from './adapter';
import { CodexActivity } from './activity-backend';
import { CODEX_DEFAULT_MODE_QUESTIONS, codexCatalogPrelude } from './blocking-questions';
import { answerCodexAsync } from './async-answer';
import { asyncWaiting } from './async-view';
import { asyncQuestionKey, isAsyncAnswerText, type AsyncQuestionAction, type AsyncQuestionTarget, type AsyncSettled, type CodexAsyncSnapshot } from '../shared/codex-async';

/** The status line Lectern starts Codex with (`-c tui.status_line=…`): what it reads of the running session. The thread
 * id comes right after the run state: a line cut with "…" loses its last items, and without the whole id a new chat
 * never finds its rollout (a cut one is read from the process's open files: identifyThread). PLAN.md, research/tui.md §8. */
export const CODEX_STATUS_ITEMS = ['model', 'reasoning', 'run-state', 'thread-id', 'context-used', 'five-hour-limit', 'weekly-limit', 'approval-mode', 'permissions', 'fast-mode'];
export const CODEX_STATUS_LINE = `tui.status_line=${JSON.stringify(CODEX_STATUS_ITEMS)}`;
/** No tips: the startup help and tips, and the turn tips Codex draws under the busy row after 30 s and under some
 * replies (app/turn_tips.rs). Only Lectern's own processes: `-c` overrides the user's config.toml and profiles there. */
export const CODEX_NO_TIPS = 'tui.show_tooltips=false';
/** Its own process (no shared app-server daemon: user's choice, 2026-12-12), the status line Lectern reads, no tips;
 * `questions`: blocking questions in Default mode too (blocking-questions.ts: every conversation Lectern starts; the
 * catalog copy that leaves out the non-blocking ones comes from the pane's shell). */
export const codexLaunchArgs = (questions = false) => ['--no-daemon', '-c', CODEX_STATUS_LINE, '-c', CODEX_NO_TIPS, ...(questions ? ['-c', CODEX_DEFAULT_MODE_QUESTIONS] : [])];
const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
/** How long a start waits on a box Codex drew while still loading (screen.ts codexLoading; waitForStartup). */
const LOADING_BOX_MS = 20_000;
/** How long a screen still showing a turn Lectern read as ended is read again before keys (settledScreen). */
const SCREEN_SETTLE_MS = 5000;
/** Grace period before surfacing a synthetic review card for `! Approval needed in …` (Codex 0.180 auto-promotes in ~1 s). */
const SUBAGENT_APPROVAL_GRACE_MS = 1500;
/** How long a confirmed effort/model switch keeps its cached status line across Codex's Max/Ultra wipe-splash animation (~2.5 s). */
const SWITCH_SPLASH_MS = 4000;

interface CodexLocation { cwd: string; aliases: string[]; tmuxVersion: string; os: string }
/** Where the threads Codex named for Lectern's new chats are kept across restarts (ConversationSettingsStore). */
export interface CodexConversationMemory {
  codexConversations(): Iterable<readonly [string, string]>;
  saveCodexConversation(sessionId: string, thread: string | undefined): Promise<void>;
  /** The settings file kept for a conversation (ConversationSettingsStore; undefined: none kept), and keeping one. */
  settingsFile?(workspace: Workspace, sessionId: string): string | null | undefined;
  saveSettingsFile?(workspace: Workspace, sessionId: string, file: string | null, inherit?: boolean): Promise<void>;
}
/** A rollout file of a thread's history and its first line, as found by its rollout id. */
interface SegmentFile { file: string; inode: string; meta: CodexSessionMeta }
/** A session's live read: its thread's current rollout, how far it was read, the history before it, the turn so far. */
interface ReadState {
  thread: string; file: string; inode: string; size: number; offset: number; pending: PartialLine;
  rollout: string; lineage: CodexLineage; context: CodexTranslateContext; topology: CodexTopology; legacy: boolean;
  /** The rollout's last token_count: the context and its window. */
  tokens?: CodexTokenSample;
}
/** The largest older page read at once. */
const MAX_OLDER_PAGE = 16 * 1024 * 1024;
/** How long Codex has after `/quit` to leave its pane before Lectern closes the pane itself. */
const QUIT_MS = 5000;
/** How often an unbound pane's open rollout files are read (identifyThread). */
const IDENTIFY_INTERVAL_MS = 5000;

/** The terminal view: the pane's visible rows, with colours, as the poll captured them. */
function frame(pane: CodexPane, capture: string): TerminalFrame {
  const rows = capture.replace(/\n$/, '').split('\n');
  return { paneId: pane.id, ansi: rows.slice(-pane.height).join('\n'), cols: pane.width, rows: pane.height, cursorX: pane.cursorX, cursorY: pane.cursorY, cursorVisible: pane.cursorVisible };
}
/** Why Codex waits, as Claude Code's records say it (the controller's cards go by it). */
function waitingFor(screen: CodexScreen): string | undefined {
  const dialog = screen.dialog, card = dialog && codexDialogCard(dialog);
  if (!card) return undefined;
  if (card === 'question') return 'input needed';
  return ['exec', 'patch', 'network', 'permissions'].includes(dialog.kind) || isMcpApproval(dialog) ? 'permission prompt' : 'dialog open';
}

/** Codex CLI's folders (Workspace.agent 'codex'): Backend hands them here (backend/cli-backend.ts). */
export class CodexBackend implements CliBackend {
  private readonly locations = new Map<string, CodexLocation>();
  /** A new chat's own id (the pane's) → the thread Codex started for it (its status line names it at once). */
  private readonly aliases = new Map<string, string>();
  /** Ids of new chats this app started (they name no thread by themselves). */
  private readonly provisional = new Set<string>();
  private readonly reads = new Map<string, ReadState>();
  /** Rollout files by rollout id (`undefined`: looked for, not found), for the history before a rewind or a fork. */
  private readonly segments = new Map<string, SegmentFile | undefined>();
  /** Each thread's reply progress as last read, with the list's time it was read at (replyProgress). */
  private readonly progress = new Map<string, { updatedAt?: string; value: { inode: string; size: number; completedThrough?: number } }>();
  /** Messages sent until their replies show (agy/send-start.ts): at work meanwhile. */
  private readonly starts = new SendStarts();
  /** What Lectern queued in each pane (queue.ts): the screen shows the first rows of each only. */
  private readonly queued = new CodexQueueMemory();
  /** The model lists read on each machine (models.ts), and the last one, which the status row reads (codexObservation). */
  private readonly catalogs = new CodexCatalogs();
  private readonly machineCatalogs = new Map<string, ModelCatalog>();
  /** The last .zst files (at most two) older pages decompressed here, the target having no zstd (readOlderHistory). */
  private readonly zstPages = new Map<string, { inode: string; bytes: Buffer }>();
  /** The machines whose `.zst` files older pages or the rail read through a private copy there (read.ts ZST_COPY), and
   * when: their polls sweep old copies for a while after, quitting clears them. */
  private readonly zstCopies = new Map<string, { workspace: Workspace; at: number }>();
  private usedZstCopy(workspace: Workspace) { this.zstCopies.set(machineKey(workspace), { workspace, at: Date.now() }); }
  private sweepsZst(workspace: Workspace) { const used = this.zstCopies.get(machineKey(workspace)); return !!used && Date.now() - used.at < 3 * ZST_COPY_MINUTES * 60_000; }
  /** Quitting: every copy this app may have left (a page short of its file's start leaves one). */
  async dispose(): Promise<void> {
    const used = [...this.zstCopies.values()];
    this.zstCopies.clear();
    await Promise.all(used.map(({ workspace }) => this.transport.run(workspace, zstSweep(true), { tag: 'codex.zst_clear', maxBytes: 4096, timeoutMs: 3000 }).catch(() => {})));
  }
  /** Each pane's question set as Lectern knows it (questions.ts), and the update offers it skips (notices.ts). */
  private readonly questionMemos = new PaneCache<CodexQuestionMemo>();
  private readonly notices = new CodexNotices();
  /** When an unbound pane's open rollouts may be read again (identifyThread), by workspace, pane and pid. */
  private readonly identifyTries = new Map<string, number>();
  /** Settings → Session's "Codex CLI: allow non-blocking questions" (on by default since 2026-12-14; off: only blocking
   * ones, blocking-questions.ts); for launches from now on. */
  private asyncQuestions = true;
  /** What became of non-blocking questions beyond the records, by pane (its process): Lectern's answers and skips, and
   * those Codex dropped while their turn ran (shared/codex-async.ts AsyncSettled), by asyncQuestionKey. */
  private readonly asyncMemos = new PaneCache<{ pid: number; settled: Map<string, AsyncSettled>; emptyReads: number }>();
  /** Last non-animating status line per pane, preserved across Codex's Max/Ultra effort-switch splash animation. */
  private readonly lastStatusLines = new PaneCache<{ line: CodexStatusLine; switched?: { at: number; effort?: string; label?: string } }>();
  /** First time `! Approval needed in …` was seen without an open dialog on each pane. */
  private readonly elsewhereSince = new PaneCache<number>();
  setAsyncQuestions(allowed: boolean): void { this.asyncQuestions = allowed; }
  /** Custom model_auto_compact_token_limit from Settings → Session (undefined = leave to Codex config/catalog). */
  private compactLimit?: number;
  setCompactThreshold(value: string): void { this.compactLimit = parseCodexAutoCompact(value); }
  constructor(private readonly transport: Transport, private readonly tmux: (...args: string[]) => string,
    private readonly command = 'codex',
    /** Refuses with what to install when the machine lacks tmux or Codex CLI (Backend.requireTools). */
    private readonly requireTools: (workspace: Workspace, needs: readonly HostTool[]) => Promise<void> = async () => {},
    private readonly memory?: CodexConversationMemory,
    /** How much a first read shows (first-screen.ts: Claude Code's; tests read with less). */
    private readonly firstScreen = FIRST_SCREEN) {
    for (const [session, thread] of memory?.codexConversations() ?? [])
      if (UUID.test(session) && UUID.test(thread)) this.aliases.set(session.toLowerCase(), thread.toLowerCase());
    this.activity = new CodexActivity(transport, { pane: (workspace, sessionId) => this.livePane(workspace, sessionId),
      capture: (workspace, paneId, styles) => this.capture(workspace, paneId, styles),
      keys: (workspace, pane, frame, span, keys, input) => this.keyCommand(workspace, pane, frame, span, keys, input) });
  }
  /** Subagents, the process's start, commands' output (activity-backend.ts). */
  private readonly activity: CodexActivity;
  private key(workspace: Workspace, sessionId: string) { return `${workspace.id}:${sessionId}`; }
  /** The thread a session id names from now on (undefined: its own), kept for the next start of the app. */
  private alias(sessionId: string, thread: string | undefined) {
    if (thread === sessionId) thread = undefined;
    if (this.aliases.get(sessionId) === thread) return;
    if (thread) this.aliases.set(sessionId, thread); else this.aliases.delete(sessionId);
    this.memory?.saveCodexConversation(sessionId, thread)
      .catch(error => diagnostic.event('codex.alias.save_failed', { sessionId, error: String(error) }, 'warn'));
  }
  /** The thread a session id names: itself, or the one a new chat became. */
  threadOf(sessionId: string, pane?: CodexPane): string | undefined {
    return pane?.threadId ?? this.aliases.get(sessionId) ?? (this.provisional.has(sessionId) ? undefined : sessionId);
  }

  private async locate(workspace: Workspace): Promise<CodexLocation> {
    const signature = `${workspace.kind}|${workspace.host ?? ''}|${workspace.port ?? ''}|${workspace.cwd}`;
    const cached = this.locations.get(signature);
    if (cached) return cached;
    const script = `cd ${expandPath(workspace.cwd)} || exit 1\nprintf '%s\\0%s\\0%s\\0%s\\0' "$(pwd -P)" "$PWD" "$(tmux -V 2>/dev/null)" "$(uname -s)"`;
    const { stdout } = await this.transport.run(workspace, script, { tag: 'codex.locate' });
    const [cwd, logical, tmuxVersion, os] = stdout.toString('utf8').split('\0');
    if (!cwd?.startsWith('/')) throw new Error('Could not resolve the folder on the target');
    const location = { cwd, aliases: [...new Set([cwd, logical].filter(Boolean))], tmuxVersion: tmuxVersion ?? '', os: os ?? '' };
    this.locations.set(signature, location);
    return location;
  }
  invalidateWorkspace(workspaceId: string) {
    for (const key of [...this.reads.keys()]) if (key.startsWith(`${workspaceId}:`)) this.resetRead(workspaceId, key.slice(workspaceId.length + 1));
    this.locations.clear();
  }
  resetRead(workspaceId: string, sessionId: string) { this.reads.delete(`${workspaceId}:${sessionId}`); this.activity.forget(`${workspaceId}:${sessionId}`); }
  private async panes(workspace: Workspace): Promise<CodexPane[]> {
    const { stdout } = await this.transport.run(workspace, codexPaneProbe(this.tmux), { tag: 'codex.panes' });
    return parseCodexPanes(stdout.toString('utf8'));
  }
  private belongs(pane: CodexPane, location: CodexLocation) { return location.aliases.includes(pane.boundCwd ?? pane.cwd); }
  /** The panes, each one's screen (plain), and the folder's threads (`folders`; all of them without), in one command. */
  private async survey(workspace: Workspace, folders?: string[]): Promise<{ panes: CodexPane[]; screens: Map<string, string>; threads?: CodexThread[] }> {
    const separator = `__LECTERN_CODEX_${randomUUID()}__`, part = `__LECTERN_CODEX_PANE_${randomUUID()}__`;
    const { stdout } = await this.transport.run(workspace, `lectern_panes=$(${codexPaneProbe(this.tmux)})
printf '%s' "$lectern_panes"
for p in $(printf '%s\\n' "$lectern_panes" | awk -F '[|]~lectern~[|]' '$6 == "0" {print $1}'); do
  printf '%s%s\\n' ${q(part)} "$p"; ${this.tmux('capture-pane', '-p', '-t')} "$p" 2>/dev/null
done
printf '%s' ${q(separator)}
${codexThreadsScript(folders)}`, { tag: 'codex.discover', maxBytes: 32 * 1024 * 1024, timeoutMs: 60_000 });
    const text = stdout.toString('utf8'), at = text.indexOf(separator);
    if (at < 0) throw new Error('Incomplete Codex CLI discovery');
    const [paneRows, ...captures] = text.slice(0, at).split(part);
    const screens = new Map(captures.map(chunk => { const newline = chunk.indexOf('\n'); return [chunk.slice(0, newline), chunk.slice(newline + 1)] as const; }));
    return { panes: parseCodexPanes(paneRows), screens, threads: parseCodexThreads(text.slice(at + separator.length)) };
  }
  /** The thread a live pane's status line names (thread-id), when it shows; a new chat's pane learns it here. */
  private async follow(workspace: Workspace, pane: CodexPane, screen: CodexScreen | undefined, capture = ''): Promise<string | undefined> {
    const shown = screen?.statusLine?.threadId?.toLowerCase();
    if (!pane.sessionId || !codexAlive(pane) || !screen) return pane.threadId;
    // A side conversation or a subagent shown in the pane names its own thread there: the pane's stays.
    if (otherThreadView(capture, screen)) return pane.threadId;
    // An unbound pane whose status line shows no whole id (cut with "…" on a narrow pane): its process's own rollout.
    const reported = shown && UUID.test(shown) ? shown : !pane.threadId ? await this.identifyThread(workspace, pane, screen.statusLine?.threadIdPrefix) : undefined;
    if (!reported) return pane.threadId;
    if (!pane.threadId) {
      await this.rebind(workspace, pane.id, pane.sessionId, reported);
      this.alias(pane.sessionId, reported);
    } else if (reported !== pane.threadId) {
      // /clear or /new in the pane: Codex works on a new thread now, listed on its own; the old one is history.
      await this.rebind(workspace, pane.id, reported, reported);
      this.inheritSettings(workspace, pane.sessionId, reported);
      this.alias(pane.sessionId, pane.threadId);
    } else return pane.threadId;
    pane.sessionId = pane.threadId ? reported : pane.sessionId;
    pane.threadId = reported;
    return reported;
  }
  /** The thread an unbound pane's Codex process holds open (discovery.ts pickOpenThread), at most every few seconds a
   * pane: never by a name's start, a folder or a time alone. */
  private async identifyThread(workspace: Workspace, pane: CodexPane, prefix: string | undefined): Promise<string | undefined> {
    const key = `${workspace.id}:${pane.id}:${pane.pid}`, now = Date.now();
    if ((this.identifyTries.get(key) ?? 0) > now) return;
    this.identifyTries.set(key, now + IDENTIFY_INTERVAL_MS);
    try {
      const { stdout } = await this.transport.run(workspace, codexOpenRolloutsScript(pane.pid), { tag: 'codex.identify', timeoutMs: 15_000 });
      const open = parseOpenRollouts(stdout.toString('utf8')), thread = pickOpenThread(open, prefix);
      diagnostic.event('codex.identify', { workspaceId: workspace.id, paneId: pane.id, sessionId: pane.sessionId, prefix, open: open.length, thread });
      if (thread) this.identifyTries.delete(key);
      return thread;
    } catch (error) {
      diagnostic.event('codex.identify.failed', { workspaceId: workspace.id, paneId: pane.id, error: String(error) }, 'warn');
    }
  }
  /** The model list a session's status row reads: the one read with its settings file, else the machine's. */
  private sessionCatalog(workspace: Workspace, sessionId: string): ModelCatalog | undefined {
    const file = this.memory?.settingsFile?.(workspace, sessionId);
    return (file ? this.machineCatalogs.get(catalogKey(workspace, file)) : undefined) ?? this.machineCatalogs.get(catalogKey(workspace));
  }
  /** A thread the pane's Codex moved to (/clear, /new, /fork) runs with the settings file the process started with. */
  private inheritSettings(workspace: Workspace, from: string | undefined, to: string) {
    const file = from ? this.memory?.settingsFile?.(workspace, from) : undefined;
    if (file === undefined || from === to) return;
    this.memory?.saveSettingsFile?.(workspace, to, file, true)
      .catch(error => diagnostic.event('codex.settings.inherit_failed', { workspaceId: workspace.id, error: String(error) }, 'warn'));
  }
  /** Name the pane's session and thread (a new chat's first status line, or /clear). */
  private async rebind(workspace: Workspace, paneId: string, sessionId: string, thread: string) {
    await this.transport.run(workspace, this.tmux('set-option', '-p', '-t', paneId, PANE_SESSION, sessionId, ';', 'set-option', '-p', '-t', paneId, PANE_THREAD, thread),
      { tag: 'codex.rebind' }).catch(error => diagnostic.event('codex.rebind.failed', { paneId, error: String(error) }, 'warn'));
    diagnostic.event('codex.rebind', { workspaceId: workspace.id, paneId, sessionId, thread });
  }
  private effectiveStatusLine(scope: string, line: CodexStatusLine | undefined, otherView: boolean): CodexStatusLine | undefined {
    const kept = this.lastStatusLines.get(scope);
    if (otherView) return line;
    if (line?.animating) return kept?.line;
    if (kept?.switched) {
      const wantEffort = kept.switched.effort === 'none' ? 'default' : kept.switched.effort;
      const settled = !!line && !line.animating && !!line.runState && !!line.permissions
        && (!wantEffort || line.reasoning === wantEffort) && (!kept.switched.label || line.model === kept.switched.label);
      if (!settled && Date.now() - kept.switched.at < SWITCH_SPLASH_MS) return kept.line;
      kept.switched = undefined;
    }
    if (line && !line.animating && line.model) {
      this.lastStatusLines.set(scope, { line });
    }
    return line;
  }
  private noteSwitchedStatusLine(scope: string, before: CodexStatusLine | undefined, expected: { effort?: string; label?: string }) {
    const base = before && !before.animating ? before : this.lastStatusLines.get(scope)?.line;
    if (!base) return;
    const reasoning = expected.effort === 'none' ? 'default' : expected.effort ?? base.reasoning;
    const model = expected.label ?? base.model;
    this.lastStatusLines.set(scope, { line: { ...base, ...(model && { model }), ...(reasoning && { reasoning }) },
      switched: { at: Date.now(), ...(expected.effort && { effort: expected.effort }), ...(expected.label && { label: expected.label }) } });
  }
  private subagentApprovalReview(scope: string, screen: CodexScreen): string[] | undefined {
    if (screen.dialog?.title === 'Subagents') {
      const needing = screen.dialog.options.filter(option => /\(needs approval\)/u.test(option.label))
        .map(option => option.label.replace(/^[•\s]+|\s*\(needs approval\)\s*$/gu, '').trim()).filter(Boolean);
      return needing.length ? needing : undefined;
    }
    if (screen.approvalsElsewhere?.length && !screen.dialog) {
      const now = Date.now(), since = this.elsewhereSince.get(scope) ?? now;
      this.elsewhereSince.set(scope, since);
      return now - since >= SUBAGENT_APPROVAL_GRACE_MS ? screen.approvalsElsewhere : undefined;
    }
    this.elsewhereSince.delete(scope);
    return undefined;
  }
  /** A running pane's state by its screen (a dialog waits, the busy row works), with the background terminals Codex lists
   * over its box (`background`, as Claude Code's discovery gives it: the sidebar shows it for a conversation not open). */
  private paneState(workspace: Workspace, pane: CodexPane, capture: string | undefined): Pick<SessionInfo, 'status' | 'sleeping' | 'background' | 'goalActive'> {
    if (!codexAlive(pane)) return { status: 'history' };
    if (!capture?.trim()) return { status: 'unknown' };
    const screen = parseCodexScreen(capture);
    const review = this.subagentApprovalReview(paneScope(workspace, pane), screen);
    const viewingSubagent = otherThreadView(capture, screen) && !!screen.composer?.disabled && !screen.dialog && !screen.busy;
    const status = review?.length ? 'waiting' : viewingSubagent ? 'unknown' : codexScreenStatus(screen, pane.title);
    const sleeping = status === 'working' && screen.hints?.persistent === 'sleeping';
    const background = status === 'idle' ? countsSummary({ shells: screen.backgroundTerminals ?? 0, agents: 0, monitors: 0, workflows: 0 }) : undefined;
    const goalActive = codexGoalIndicator(screen).indicator?.state === 'active';
    return { status, ...(sleeping && { sleeping: true }), ...(background && { background }), ...(goalActive && { goalActive: true }) };
  }
  /** Idle live conversations whose subagents still run: the sidebar's background count with the screen's terminals
   * (`shells`, by pane), as the open conversation's (activity-backend.ts runningSubagents). */
  private async subagentsAfterReply(workspace: Workspace, sessions: SessionInfo[], panes: CodexPane[], found: Map<string, string>) {
    const idle = sessions.flatMap(session => {
      const pane = panes.find(item => item.id === session.paneId), thread = session.path?.startsWith('codex:') ? session.path.slice(6) : undefined;
      return session.status === 'idle' && pane && thread ? [{ session, thread, pid: pane.pid, pane }] : [];
    }).slice(0, 16);
    if (!idle.length) return;
    const counts = await this.activity.runningSubagents(workspace, idle).catch(error => {
      diagnostic.event('codex.subagents.count_failed', { workspaceId: workspace.id, error: String(error) }, 'warn');
      return new Map<string, number>();
    });
    for (const { session, thread, pane } of idle) {
      const agents = counts.get(thread) ?? 0, capture = found.get(pane.id);
      if (agents) session.background = countsSummary({ shells: capture ? parseCodexScreen(capture).backgroundTerminals ?? 0 : 0, agents, monitors: 0, workflows: 0 });
    }
  }
  /** `baselines`: where the sidebar last saw each conversation (sidebar-receipts.ts), for its unread markers. */
  async discover(workspace: Workspace, baselines?: ReplyBaselines): Promise<WorkspaceDiscovery> {
    const location = await this.locate(workspace);
    // The screens are read in the survey's command, after this (the sidebar weighs the status by it: statusAt).
    const surveyed = Date.now();
    const found = await this.survey(workspace, location.aliases);
    const panes = found.panes.filter(pane => this.belongs(pane, location));
    const rows = new Map((found.threads ?? []).map(row => [row.id, row]));
    const sessions: SessionInfo[] = [], listed = new Set<string>();
    for (const pane of panes) {
      const capture = found.screens.get(pane.id);
      const thread = await this.follow(workspace, pane, capture ? parseCodexScreen(capture) : undefined, capture) ?? this.threadOf(pane.sessionId ?? '', pane);
      const sessionId = pane.sessionId ?? thread;
      if (!sessionId || listed.has(sessionId)) continue;
      const row = thread ? rows.get(thread) : undefined;
      listed.add(sessionId);
      if (thread) listed.add(thread);
      sessions.push({ id: sessionId, title: row?.title || t('backend.newConversation'), ...(row?.titleSource && { titleSource: row.titleSource }),
        ...(thread && { path: `codex:${thread}` }), ...(row?.updatedAt && { updatedAt: row.updatedAt }),
        paneId: pane.id, mapping: 'exact', ...this.paneState(workspace, pane, capture), ...(codexAlive(pane) && capture?.trim() && { statusAt: surveyed }) });
    }
    // Saved threads of the folder; one a new chat became stays under the chat's id. A folder whose saved conversations are
    // not scanned (historyScan: false) lists only what runs or Lectern started; their titles still come from the list.
    const owner = new Map([...this.aliases].map(([session, thread]) => [thread, session]));
    for (const row of found.threads ?? []) {
      if (!location.aliases.includes(row.cwd)) continue;
      if (workspace.historyScan === false && !owner.has(row.id)) continue;
      const id = owner.get(row.id) ?? row.id;
      if (listed.has(id) || listed.has(row.id)) continue;
      listed.add(id);
      sessions.push({ id, title: row.title || t('backend.newConversation'), ...(row.titleSource && { titleSource: row.titleSource }),
        path: `codex:${row.id}`, ...(row.updatedAt && { updatedAt: row.updatedAt }), mapping: 'unbound', status: 'history' });
    }
    // The screens were read before the records: a pane at work then is read again after them (replyProgress).
    const working = sessions.flatMap(session => { const pane = session.status === 'working' ? panes.find(item => item.id === session.paneId) : undefined;
      return pane ? [{ session, pane }] : []; });
    await this.replyProgress(workspace, sessions, rows, baselines, working);
    await this.subagentsAfterReply(workspace, sessions, panes, found.screens);
    const paneInfos: PaneInfo[] = panes.map(pane => ({ id: pane.id, sessionName: pane.sessionName, cwd: pane.cwd, command: pane.command,
      title: '', ...(pane.sessionId && { sessionId: pane.sessionId }), managed: true, active: codexAlive(pane) }));
    diagnostic.event('codex.discovered', { workspaceId: workspace.id, panes: panes.length, sessions: sessions.length, listed: found.threads ? found.threads.length : 'unavailable' });
    return { workspace, sessions, panes: paneInfos, ...(!found.threads && { diagnostic: t('codex.listUnavailable') }) };
  }
  /**
   * Each listed conversation's `replyProgress`, as Claude Code's discovery gives it: its current rollout's inode and size
   * and, past the position the sidebar last saw, the end of the newest finished reply (a task_complete with a message;
   * a /compact's has none). Read again only for a thread the list says changed, at most 64 a time; a `.zst` (a week
   * idle) is left out.
   */
  private async replyProgress(workspace: Workspace, sessions: SessionInfo[], rows: Map<string, CodexThread>, baselines?: ReplyBaselines,
    working: { session: SessionInfo; pane: CodexPane }[] = []) {
    const entries = sessions.flatMap(session => {
      const thread = session.path?.startsWith('codex:') ? session.path.slice(6) : undefined, file = thread && rows.get(thread)?.rollout;
      return thread && file && /^\/[^\n\0]*\.jsonl$/.test(file) ? [{ session, thread, file }] : [];
    });
    const cacheKey = (thread: string) => `${workspace.id}:${thread}`;
    // A running conversation's is read again each time: its row's time need not change when a long turn ends (a turn
    // read mid-way, its end not there yet, would stay so; its unread mark never came).
    const stale = entries.filter(({ session, thread }) => {
      const cached = this.progress.get(cacheKey(thread)), updatedAt = rows.get(thread)?.updatedAt;
      const baseline = baselines?.[session.id];
      return !cached || !updatedAt || cached.updatedAt !== updatedAt || !!session.paneId
        || (baseline?.inode === cached.value.inode && baseline.offset > cached.value.size);
    }).slice(0, 64);
    if (stale.length) {
      try {
        const lines = stale.map(({ session, thread, file }) => {
          const after = baselines?.[session.id]?.offset;
          return `lectern_progress ${thread} ${q(file)} ${after !== undefined && Number.isSafeInteger(after) && after >= 0 ? after : -1}`;
        });
        // Panes read at work by the survey, read again (title, screen) after their records in the same command: the survey's
        // screen is older than the records, and a reply that ended in between showed as at work with its reply done (unread
        // while it still ran, as the sidebar showed it on a slow machine).
        const part = `__LECTERN_CODEX_PANE_${randomUUID()}__`, again = working.filter(({ session }) => stale.some(entry => entry.session === session));
        const panesAgain = again.map(({ pane }) => `printf '%s%s\\n' ${q(part)} ${q(pane.id)}; ${this.tmux('display-message', '-p', '-t', pane.id, '#{pane_title}')} 2>/dev/null; `
          + `${this.tmux('capture-pane', '-p', '-t', pane.id)} 2>/dev/null`);
        const progressed = Date.now();
        const { stdout } = await this.transport.run(workspace, `${REPLY_PROGRESS}\n${[...lines, ...panesAgain].join('\n')}`, { tag: 'codex.reply_progress', maxBytes: 4 * 1024 * 1024 });
        const [progress = '', ...shown] = stdout.toString('utf8').split(part);
        for (const block of shown) {
          const [paneId = '', title = '', ...screen] = block.split('\n'), entry = again.find(({ pane }) => pane.id === paneId);
          if (entry) Object.assign(entry.session, this.paneState(workspace, { ...entry.pane, title }, screen.join('\n')), { statusAt: progressed });
        }
        for (const line of progress.split('\n')) {
          const [id, inode, size, done] = line.trim().split(' ');
          if (!id || !UUID.test(id) || !/^\d+$/.test(inode ?? '') || !/^\d+$/.test(size ?? '')) continue;
          const value = { inode: inode!, size: +size!, ...(/^\d+$/.test(done ?? '') && { completedThrough: Math.min(+done!, +size!) }) };
          const session = stale.find(entry => entry.thread === id)?.session, baseline = session && baselines?.[session.id];
          // A reply found past a position in another file (a rewind's, since) says nothing about this one.
          if (baseline && baseline.inode !== value.inode) delete value.completedThrough;
          this.progress.set(cacheKey(id), { updatedAt: rows.get(id)?.updatedAt, value });
        }
        while (this.progress.size > 4096) this.progress.delete(this.progress.keys().next().value!);
      } catch (error) { diagnostic.event('codex.reply_progress.failed', { workspaceId: workspace.id, error: String(error) }, 'warn'); }
    }
    for (const { session, thread } of entries) {
      const value = this.progress.get(cacheKey(thread))?.value, baseline = baselines?.[session.id];
      if (!value) continue;
      session.replyProgress = { inode: value.inode, offset: value.size, ...(baseline?.inode === value.inode && baseline.offset > value.size && { reset: true }),
        ...(baseline?.inode === value.inode && value.completedThrough !== undefined && { completedThrough: value.completedThrough }) };
    }
  }
  /** `file`: the conversation's own settings file (settings-file.ts), kept for it (resumes start with it again).
   * `bypass`: with full access, as resumeSession's. */
  async createSession(workspace: Workspace, launch?: { id: string }, choices: LaunchChoices = {}, file: string | null = null, bypass = false): Promise<ResumedSession> {
    const id = launch?.id && UUID.test(launch.id) ? launch.id.toLowerCase() : randomUUID();
    this.provisional.add(id);
    const session = await this.launch(workspace, id, undefined, undefined, choices, bypass, file);
    await this.memory?.saveSettingsFile?.(workspace, id, normalizeSettingsPath(file));
    return session;
  }
  /** `bypass`: Codex's --dangerously-bypass-approvals-and-sandbox (no approvals, no sandbox; no consent asked, 0.177.4). A
   * machine whose requirements.toml leaves out danger-full-access (allowed_sandbox_modes) starts it in another mode instead,
   * with a warning in its footer: told as `bypassUnavailable`. `file`: the conversation's settings file (settings-file.ts). */
  async resumeSession(workspace: Workspace, sessionId: string, bypass = false, file: string | null = null, choices: LaunchChoices = {}): Promise<ResumedSession> {
    const existing = (await this.discover(workspace)).sessions.find(session => session.id === sessionId);
    if (existing?.paneId && existing.status !== 'history') return existing;
    const thread = this.threadOf(sessionId);
    if (!thread) throw new Error('Cannot resume a missing transcript');
    return this.launch(workspace, sessionId, thread, existing?.title, choices, bypass, file);
  }
  /** Codex takes the model and effort mid-conversation (/model): no restart needed. */
  async relaunch(): Promise<SessionInfo> { throw new Error(t('backend.notSupported', agentWords('codex'))); }
  /** Start Codex in a pane of its own: `thread` resumes it (`codex resume <id>`), none starts a new one. The pane goes
   * when Codex exits (exec). COLORTERM: with more than 16 colours and the background unknown Codex draws its box's rules,
   * which the screen reader goes by (screen.ts). `file`: the conversation's settings file, as a profile (settings-file.ts:
   * staged before the pane starts, its copy and link removed when Codex exits, or here when it did not start). */
  private async launch(workspace: Workspace, sessionId: string, thread?: string, title?: string, choices: LaunchChoices = {}, bypass = false,
    file: string | null = null): Promise<ResumedSession> {
    return diagnostic.operation('codex.launch', { workspaceId: workspace.id, sessionId, action: thread ? 'resume' : 'create', bypass: bypass ? 1 : 0 }, async () => {
      await this.requireTools(workspace, ['tmux', 'codex']);
      const location = await this.locate(workspace);
      const custom = normalizeSettingsPath(file);
      let profile: CodexProfile | undefined, failed = true;
      if (custom) {
        try {
          const id = randomUUID();
          const { stdout } = await this.transport.run(workspace, codexStageScript(custom, id), { tag: 'codex.settings.stage', privateContent: true, maxBytes: 8192 });
          profile = parseCodexStage(stdout.toString('utf8'), id);
        } catch (error) {
          throw new Error(t('conversationSettings.launchFile', { file: custom, reason: error instanceof Error ? error.message : t('conversationSettings.unreadable') }));
        }
      }
      try {
        const model = choices.model && choices.model !== 'default' ? choices.model : undefined;
        // Blocking questions answer in Default mode too (Codex offers request_user_input there either way and answers it
        // "unavailable" without the feature); the non-blocking ones go only when the user turned them off.
        const blocking = !this.asyncQuestions;
        const compact = this.compactLimit;
        const argv = [this.command, ...(thread ? ['resume', thread] : []), ...codexLaunchArgs(true), ...(profile ? ['--profile', profile.name] : []), ...(model ? ['-m', model] : []),
          ...(choices.effort ? ['-c', `model_reasoning_effort="${choices.effort}"`] : []),
          ...(compact ? ['-c', `model_auto_compact_token_limit=${compact}`] : []),
          ...(bypass ? ['--dangerously-bypass-approvals-and-sandbox'] : [])];
        const watch = profile ? codexProfileWatch(profile, t('codexSettings.notStarted')) : '';
        // Blocking questions only: the catalog copy's `-c model_catalog_json=…` comes in "$@" (blocking-questions.ts).
        const catalog = blocking ? codexCatalogPrelude({ command: this.command, ...(profile && { profileFile: profile.copy ? q(profile.copy)
          : `"\${CODEX_HOME:-$HOME/.codex}"/${q(`${profile.name}.config.toml`)}` }) }) : 'set --\n';
        // The pane's PATH is the tmux server's own: it sets the one Lectern's commands use (where codex is, transport.ts).
        const shell = `${this.transport.environment(workspace)}${watch}${catalog}COLORTERM=truecolor; export COLORTERM; exec ${argv.map(q).join(' ')} "$@"`;
        const name = `${CODEX_SESSION_PREFIX}${sessionId.slice(0, 8)}-${randomUUID().slice(0, 6)}`;
        const options = [[PANE_SESSION, sessionId], [PANE_CWD, location.cwd], ...(thread ? [[PANE_THREAD, thread]] : []), ...(bypass ? [[PANE_BYPASS, '1']] : []),
          ...(compact ? [[PANE_COMPACT, String(compact)]] : [])]
          .flatMap(([option, value]) => [';', 'set-option', '-p', '-t', `${name}:`, option, value]);
        const { stdout } = await this.transport.run(workspace, this.tmux('new-session', '-d', '-P', '-F', '#{pane_id}', '-x', '120', '-y', '40', '-s', name,
          '-c', location.cwd, `sh -c ${q(shell)}`, ...options), { tag: 'codex.launch' });
        const paneId = stdout.toString('utf8').trim().split('\n')[0];
        if (!/^%\d+$/.test(paneId)) throw new Error(t('codex.startFailed', { reason: 'tmux' }));
        // From here the pane's watcher removes the profile when Codex exits.
        if (profile) diagnostic.event('codex.settings.started', { workspaceId: workspace.id, sessionId, paneId, copy: !!profile.link });
        if (thread && thread !== sessionId) this.alias(sessionId, thread);
        const { named, mode } = await this.waitForStartup(workspace, paneId, !thread, bypass);
        if (!thread && named) { await this.rebind(workspace, paneId, sessionId, named); this.alias(sessionId, named); }
        diagnostic.event('codex.launch.bound', { workspaceId: workspace.id, sessionId, paneId, thread: thread ?? named, settingsFile: !!custom, ownProfile: !!profile && !profile.link,
          blockingQuestions: blocking ? 1 : 0 });
        const known = thread ?? named;
        failed = false;
        return { id: sessionId, title: title ?? t('backend.newConversation'), ...(known && { path: `codex:${known}` }), paneId, mapping: 'exact', status: 'idle',
          ...(mode && mode !== 'bypassPermissions' && { bypassUnavailable: { mode } }) };
      } finally {
        // Not started, or started and failed: gone unless that Codex still runs (its watcher has it then).
        if (profile && failed) await this.transport.run(workspace, codexUnstageScript(profile), { tag: 'codex.settings.unstage', maxBytes: 0 }).catch(() => {});
      }
    });
  }
  /** Until Codex shows its input box or a dialog that asks (folder trust, hooks review: the card answers it); the pane
   * gone is a failed start. A box Codex draws while it still loads (screen.ts codexLoading: before its folder trust
   * check, or until it has the model list) is not taken, up to LOADING_BOX_MS: a trust dialog may still take its place.
   * With `thread`: the status line names the new thread (shown before any message; looked for up to 3 s more), returned
   * as `named`. With `bypass`: the mode its status line shows (`mode`, looked for as long). */
  private async waitForStartup(workspace: Workspace, paneId: string, thread: boolean, bypass = false): Promise<{ named?: string; mode?: string }> {
    let boxSince: number | undefined, loadedSince: number | undefined, shown = '';
    for (let attempt = 0; attempt < 200; attempt++) {
      const { stdout } = await this.transport.run(workspace, `${this.tmux('display-message', '-p', '-t', paneId, '#{pane_dead}|#{pane_current_command}')} 2>/dev/null || echo gone
printf '\\0'
${this.tmux('capture-pane', '-p', '-t', paneId)} 2>/dev/null`, { tag: 'codex.startup' });
      const [state, capture = ''] = stdout.toString('utf8').split('\0');
      // A pane gone takes its screen along: what it showed last says why (the profile's check before exec, settings-file.ts).
      if (capture.trim()) shown = capture;
      if (state.trim() === 'gone' || state.startsWith('1|')) throw new Error(t('codex.startFailed', { reason: (capture.trim() || shown.trim()).split('\n').slice(-3).join(' ') || 'exited' }));
      const screen = parseCodexScreen(capture);
      // The thread is still open in another Codex process (its writer lock: after a /fork, /clear or /new there).
      if (threadLocked(capture)) {
        await this.transport.run(workspace, `${this.tmux('kill-pane', '-t', paneId)} 2>/dev/null || true`, { tag: 'codex.startup.locked' });
        throw new Error(t('codexCommands.threadLocked'));
      }
      if (screen.dialog?.asks) return {};
      if (screen.composer) {
        const id = screen.statusLine?.threadId?.toLowerCase(), named = id && UUID.test(id) ? id : undefined;
        const mode = bypass ? codexExecutionMode(screen.statusLine)?.mode : undefined;
        const now = Date.now();
        boxSince ??= now;
        if (!codexLoading(screen)) loadedSince ??= now;
        if (loadedSince !== undefined && ((!thread || named) && (!bypass || mode) || now - loadedSince > 3000) || now - boxSince > LOADING_BOX_MS) return { named, mode };
      }
      await delay(150);
    }
    throw new Error(t('codex.startFailed', { reason: 'timeout' }));
  }
  /** A conversation's settings file (settings-file.ts): a readable regular file within 1 MiB, and (`launch`, a file or
   * not) the status lines in it and in config.toml that Lectern's own (`-c tui.status_line`) replaces. Its TOML is
   * Codex's to check (validateSettings). */
  async inspectSettings(workspace: Workspace, file: string | null, launch = false): Promise<SettingsFileValidation> {
    try {
      const settingsFile = normalizeSettingsPath(file);
      if (!settingsFile && !launch) return { settingsFile: null, overrides: [] };
      const { stdout } = await this.transport.run(workspace, codexInspectScript(settingsFile, launch), { tag: 'codex.settings.inspect', privateContent: true, maxBytes: 64 * 1024 });
      const { error, overrides } = codexInspection(stdout.toString('utf8'), settingsFile, CODEX_STATUS_ITEMS);
      return error ? { settingsFile: null, overrides: [], error } : { settingsFile, overrides };
    } catch (error) {
      return { settingsFile: null, overrides: [], error: error instanceof Error ? error.message : t('conversationSettings.unreadable') };
    }
  }
  /** As inspectSettings, then Codex's own check of the whole configuration with the file as the launch's profile
   * (`--strict-config`, no turn, no request: settings-file.ts codexCheckScript), and the model list it gives. */
  async validateSettings(workspace: Workspace, file: string | null): Promise<{ validation: SettingsFileValidation; catalog?: ModelCatalog }> {
    const validation = await this.inspectSettings(workspace, file);
    if (validation.error || !validation.settingsFile) return { validation, ...(!validation.error && { catalog: await this.modelCatalog(workspace) }) };
    await this.requireTools(workspace, ['codex']);
    const id = randomUUID(), settingsFile = validation.settingsFile;
    try {
      const { stdout } = await this.transport.run(workspace, codexCheckScript(this.command, settingsFile, id, codexLaunchArgs()),
        { tag: 'codex.settings.check', privateContent: true, timeoutMs: 45_000, maxBytes: 64 * 1024 });
      const checked = parseCodexCheck(stdout.toString('utf8'), settingsFile, id);
      if (checked.issues) return { validation: { ...validation, issues: checked.issues } };
    } catch (error) {
      return { validation: { ...validation, error: error instanceof Error && error.message ? error.message : t('conversationSettings.cliFailed', agentWords('codex')) } };
    }
    return { validation, catalog: await this.modelCatalog(workspace, settingsFile) };
  }
  /** A rollout file of the history by its rollout id (cached: an earlier segment stays as it was). */
  private async segmentFile(workspace: Workspace, rollout: string): Promise<SegmentFile | undefined> {
    if (this.segments.has(rollout)) return this.segments.get(rollout);
    const { stdout } = await this.transport.run(workspace, codexHeadScript('segment', rollout), { tag: 'codex.segment', maxBytes: 64 * 1024 * 1024 });
    const head = decodeCodexHead(stdout), meta = head && sessionMeta(head.line);
    const found = head && meta ? { file: head.file, inode: head.inode, meta } : undefined;
    if (found) {
      this.segments.set(rollout, found);
      while (this.segments.size > 512) this.segments.delete(this.segments.keys().next().value!);
    }
    return found;
  }
  /** The thread's history up to its current file `current` (lineage.ts): the files before it found by their rollout ids. */
  private async lineageOf(workspace: Workspace, current: { rollout: string; meta: CodexSessionMeta }): Promise<CodexLineage> {
    for (let round = 0; ; round++) {
      const lineage = codexLineage(current, rollout => this.segments.get(rollout)?.meta);
      if (!lineage.missing || this.segments.has(lineage.missing) || round > 32) return lineage;
      await this.segmentFile(workspace, lineage.missing);
    }
  }
  /** The history a cursor of the session read pages of: the live read's, or found again (the same current file). */
  private async historyOf(workspace: Workspace, sessionId: string, inode: string): Promise<{ lineage: CodexLineage; files: Map<string, { file: string; inode: string }>; legacy: boolean }> {
    const state = this.reads.get(this.key(workspace, sessionId));
    let current: { rollout: string; meta: CodexSessionMeta; file: string; inode: string; legacy: boolean } | undefined;
    if (state && state.inode === inode) current = { rollout: state.rollout, meta: state.lineage.segments.at(-1)!.meta, file: state.file, inode: state.inode, legacy: state.legacy };
    else {
      const thread = this.threadOf(sessionId);
      const { stdout } = thread ? await this.transport.run(workspace, codexHeadScript('thread', thread), { tag: 'codex.head', maxBytes: 64 * 1024 * 1024 }) : { stdout: Buffer.alloc(0) };
      const head = decodeCodexHead(stdout), found = head && rolloutOf(head.file, head.line);
      if (!head || !found || head.inode !== inode) throw new Error(t('backend.transcriptChanged'));
      current = { ...found, file: head.file, inode: head.inode, legacy: isLegacyRollout(head.line) };
    }
    const lineage = await this.lineageOf(workspace, current);
    const files = new Map<string, { file: string; inode: string }>([[current.rollout, { file: current.file, inode: current.inode }]]);
    for (const segment of lineage.segments.slice(0, -1)) { const known = this.segments.get(segment.rollout); if (known) files.set(segment.rollout, known); }
    return { lineage, files, legacy: current.legacy };
  }
  /** One target command: the panes, the session's pane captured with styles, and its thread's rollout from the cursor. */
  private pollScript(sessionId: string, thread: string | undefined, state: ReadState | undefined, separator: string, listSubagents = false, sweep = false, key?: string): string {
    return `${sweep ? `${zstSweep()}\n` : ''}${credentialStampScript('codex')}
printf '\\0'
lectern_panes=$(${codexPaneProbe(this.tmux)})
printf '%s\\0' "$lectern_panes"
p=$(printf '%s\\n' "$lectern_panes" | awk -F '[|]~lectern~[|]' -v s=${q(sessionId.toLowerCase())} 'tolower($7) == s && $6 == "0" {print $1; exit}')
if [ -n "$p" ]; then ${this.tmux('capture-pane', '-p', '-e', '-t')} "$p" 2>/dev/null; fi
${this.activity.pollPart(thread, state?.file, listSubagents, key)}
printf '%s' ${q(separator)}
${thread ? codexWindowScript(thread, state && { file: state.file, inode: state.inode, offset: state.offset }) : "printf 'missing\\n'"}`;
  }
  /** A first read that reached its file's start (`records`, written as `jsonl`), with the history before it (`cursor`):
   * older pages before it, each cut at a turn's start (first-screen.ts), until the screen holds Claude Code's first screen
   * or the history starts. The pages read 1 MiB, then 4x, at most 16 MiB in all; a failed one leaves the screen as read. */
  private async fillFirstScreen(workspace: Workspace, sessionId: string, key: string, records: JsonRecord[], jsonl: Buffer, cursor: HistoryCursor, signal?: AbortSignal): Promise<{ jsonl: Buffer; olderCursor?: HistoryCursor; skipped: number }> {
    let count = screenCount(records, sessionId), at: HistoryCursor | undefined = cursor, read = 0, skipped = 0;
    const before: PageLine[][] = [];
    try {
      for (let bytes = FIRST_EXTRA_BYTES; at && !screenFull(count, this.firstScreen) && read < MAX_EXTRA_BYTES; bytes *= 4) {
        const page = await this.olderPage(workspace, sessionId, at, Math.min(bytes, MAX_EXTRA_BYTES - read));
        if (!page || page.start >= at.before) break;
        if (page.skipped) {
          if (page.lines.length) before.unshift(page.lines);
          skipped += page.skipped;
          at = page.olderCursor;
          continue;
        }
        read += at.before - page.start;
        const part = firstScreenPart(page, count, sessionId, at, this.firstScreen);
        before.unshift(part.lines);
        ({ count } = part);
        at = part.olderCursor;
      }
    } catch (error) {
      diagnostic.event('codex.first_screen.failed', { workspaceId: workspace.id, sessionId, error: String(error) }, 'warn');
    }
    signal?.throwIfAborted();
    if (!before.length) return { jsonl, ...(at && { olderCursor: at }), skipped };
    // Their commands and subagents, as the first read's own (activity-backend.ts: the task column reads them).
    for (const lines of before) for (const line of lines) this.activity.noteRecords(key, line.records);
    diagnostic.event('codex.first_screen', { workspaceId: workspace.id, sessionId, pages: before.length, read, turns: count.turns, rows: count.rows }, 'debug');
    return { jsonl: Buffer.concat([...before.map(lines => historyPage(lines).jsonl), jsonl]), ...(at && { olderCursor: at }), skipped };
  }
  /** A subagent's thread by its path, from the session's listing (transcript.ts CodexTranslateContext.agentThread). */
  private agentThread(key: string) { return (path: string, at?: string) => this.activity.agentThread(key, path, at); }
  private unread(sessionId: string): ReadResult {
    return { session: { id: sessionId, title: t('backend.newConversation'), mapping: 'unbound', status: 'history' }, screen: '', viewport: '', jsonl: Buffer.alloc(0), reset: false, active: false, hasMore: false };
  }
  /** The conversation's new records (from a turn's start on a first read), its pane and the screen (adapter.ts). */
  async readSession(workspace: Workspace, sessionId: string, again = true, listSubagents = false, _activityTargets?: ActivityReadTarget[], signal?: AbortSignal): Promise<ReadResult> {
    return diagnostic.operation('codex.read', { workspaceId: workspace.id, sessionId }, async () => {
      const location = await this.locate(workspace);
      signal?.throwIfAborted();
      const key = this.key(workspace, sessionId);
      const thread = this.threadOf(sessionId);
      let state = this.reads.get(key);
      if (state && state.thread !== thread) state = undefined;
      const separator = `__LECTERN_CODEX_${randomUUID()}__`;
      // Like discovery's statusAt, date the screen by the poll that samples it, before any extra
      // lineage, subagent or history reads. They may finish well after the turn did.
      const screenCapturedAt = new Date().toISOString();
      const { stdout } = await this.transport.run(workspace, this.pollScript(sessionId, thread, state, separator, listSubagents, this.sweepsZst(workspace), key), { tag: 'codex.poll', maxBytes: 40 * 1024 * 1024 });
      signal?.throwIfAborted();
      const at = stdout.indexOf(separator);
      if (at < 0) throw new Error('Incomplete Codex CLI poll response');
      const [stampText = '', paneText = '', capture = '', ...part] = stdout.subarray(0, at).toString('utf8').split('\0');
      const accountStamp = parseCredentialStamp(stampText);
      const pane = parseCodexPanes(paneText).find(item => item.sessionId === sessionId.toLowerCase());
      const live = !!pane && codexAlive(pane);
      const screen = live ? parseCodexScreen(capture) : undefined;
      if (pane && live) {
        const named = await this.follow(workspace, pane, screen, capture);
        // /clear in the pane: it is another session's now; this one reads as history.
        if (pane.sessionId !== sessionId.toLowerCase()) return again ? this.readSession(workspace, sessionId, false, listSubagents, _activityTargets, signal) : this.unread(sessionId);
        // A new chat's thread, named in this read (or known to its pane only): its rollout is read right away.
        if (named && named !== thread) { this.alias(sessionId, named); if (again) return this.readSession(workspace, sessionId, false, listSubagents, _activityTargets, signal); }
        // The question set on screen as Lectern knows it; the update offer skipped (no question of the conversation).
        const scope = paneScope(workspace, pane);
        const memo = rememberQuestions(this.questionMemos.get(scope), screen!.dialog);
        if (memo) this.questionMemos.set(scope, memo); else this.questionMemos.delete(scope);
        if (screen!.dialog?.kind === 'update') await this.notices.skip(pane.id, this.dialogDriver(workspace, sessionId, pane.id, pane.pid), scope)
          .catch(error => diagnostic.event('codex.notice.failed', { workspaceId: workspace.id, sessionId, error: String(error) }, 'warn'));
        else this.notices.forget(scope);
      }
      // The process's start (its background terminals end with it) and, asked for, the subagents (activity-backend.ts):
      // before the records, which name a subagent's thread by the listing's paths.
      signal?.throwIfAborted();
      const { nativeStartedAt, subagents } = this.activity.observe(key, part.join('\0'), live, thread, state?.file);
      let window = decodeCodexWindow(stdout.subarray(at + separator.length));
      // A file read from the start whose first line Codex is still writing (a rewind's or a fork's new rollout: its
      // session_meta names the history before it): read again next time. Taken as having no history before it, the
      // history above a rewind was gone for good (a loaded macOS CI runner read the file that early).
      if (!window.missing && !window.same && window.firstLineDone === false) {
        diagnostic.event('codex.read.first_line_pending', { workspaceId: workspace.id, sessionId, size: window.size });
        window = { ...window, same: true, data: Buffer.alloc(0) };
      }
      // No file where none was read (a thread not identified yet, a new chat's rollout not written): nothing to rebuild
      // from, so not a reset, which would clear the turns shown on every poll. A file read before and gone is one.
      const reset = !window.same && (window.missing ? !!state : !state || window.file !== state.file || window.inode !== state.inode || window.start !== state.offset);
      let records: JsonRecord[] = [], tokens = state?.tokens, skipped = 0, oversized = 0;
      if (!window.missing && !window.same) {
        if (reset || !state) {
          const meta = window.meta ? rolloutOf(window.file, window.meta) : undefined;
          const current = meta ?? { rollout: rolloutIdOf(window.file) ?? thread!, meta: { id: thread! } };
          const lineage = await this.lineageOf(workspace, current);
          signal?.throwIfAborted();
          state = { thread: thread!, file: window.file, inode: window.inode, size: window.size, offset: window.start, pending: emptyLine, rollout: current.rollout, lineage,
            context: segmentContext(lineage.segments.at(-1)!, { sessionId, ...(!current.meta.cwd && { cwd: location.cwd }) }), topology: new CodexTopology(!window.aligned),
            legacy: !!window.meta && isLegacyRollout(window.meta) };
        }
        const read = liveLines(window.data, window.start, !reset || window.aligned, state.pending);
        skipped = read.skipped;
        oversized = read.oversized;
        const context = { ...state.context, agentThread: this.agentThread(key), tokens: (sample: CodexTokenSample) => { tokens = keptSample(tokens, sample); } };
        const merged = read.oversizedHeads.length
          ? [...read.lines, ...read.oversizedHeads].sort((a, b) => a.offset - b.offset)
          : read.lines;
        records = state.legacy ? translateLegacyLines(read.lines, context, state.topology) : translateLines(merged, context, state.topology);
        this.activity.noteRecords(key, records);
        const end = window.start + window.data.length;
        this.reads.set(key, { ...state, size: window.size, offset: end, pending: read.pending, tokens });
        state = this.reads.get(key);
      } else if (window.missing) { this.reads.delete(key); state = undefined; }
      const end = state ? state.offset : 0, size = state?.size ?? 0;
      const logical = reset && state ? logicalOffset(state.lineage, state.rollout, window.start + skipped) : undefined;
      let olderCursor: HistoryCursor | undefined = logical ? { before: logical, inode: state!.inode, size } : undefined;
      let jsonl: Buffer = Buffer.from(records.map(record => JSON.stringify(record) + '\n').join(''));
      // The current file read from its start (a rewind's or a fork's, often short): the screen goes on into the files
      // before it to Claude Code's first screen (first-screen.ts).
      if (olderCursor && window.start + skipped === 0) {
        const filled = await this.fillFirstScreen(workspace, sessionId, key, records, jsonl, olderCursor, signal);
        ({ jsonl, olderCursor } = filled);
        oversized += filled.skipped;
      }
      // The screen decides: a dialog that asks waits, the busy row works. A message just sent whose turn Codex has not
      // drawn yet is at work (agy/send-start.ts; Codex 0.177.3 drew it 27 ms after Enter here).
      const starting = live && this.starts.starting(paneScope(workspace, pane!), !!screen!.busy || !!screen!.dialog?.asks, turnEnded(records));
      const otherView = live && otherThreadView(capture, screen!);
      const effectiveLine = live ? this.effectiveStatusLine(paneScope(workspace, pane!), screen!.statusLine, otherView) : undefined;
      const effectiveScreen = screen && effectiveLine && effectiveLine !== screen.statusLine ? { ...screen, statusLine: effectiveLine } : screen;
      const subagentReview = live ? this.subagentApprovalReview(paneScope(workspace, pane!), screen!) : undefined;
      const shown = subagentReview?.length ? 'waiting' : effectiveScreen ? codexScreenStatus(effectiveScreen, pane!.title) : undefined;
      const nativeStatus = !live ? undefined : shown === 'waiting' ? 'waiting' : shown === 'working' || starting ? 'busy' : screen!.backgroundTerminals ? 'shell' : 'idle';
      const nativeWaitingFor = nativeStatus === 'waiting' ? (subagentReview?.length ? 'permission prompt' : waitingFor(screen!) ?? 'dialog open') : undefined;
      // Model, level, context against where Codex compacts, quota (observation.ts), with the machine's list once read.
      const catalog = this.sessionCatalog(workspace, sessionId);
      const observation = live ? codexObservation({ sessionId, line: effectiveLine, sample: tokens, catalog,
        ...(pane?.compactLimit && { compactLimit: pane.compactLimit }) }) : undefined;
      const lastTurn = live ? codexLastTurn(capture, effectiveScreen) : undefined;
      const asyncState = live ? this.asyncState(key, pane!, effectiveScreen!, state?.topology.turn) : undefined;
      // Codex still loading (its box drawn before it is ready: codexLoading): nothing goes in yet, a new chat's first message
      // waits (the renderer sends it at an idle status only).
      const loading = live && nativeStatus === 'idle' && codexLoading(effectiveScreen!, !!thread);
      // No box and no dialog (a full-screen view such as the Agent Command Center a declined folder trust goes back to, a
      // panel, a frame between two of them): nothing can be sent until the box is back, as discovery reads it (paneState).
      const viewingSubagent = live && otherView && !!screen!.composer?.disabled && !screen!.dialog && nativeStatus !== 'busy';
      const boxless = live && shown === 'unknown' && nativeStatus !== 'busy';
      // A live pane not bound to its thread whose records are found nowhere (its id cut on screen, its process holding
      // no one file): the chat says its history is not synced rather than show the pane idle over an old preview.
      const unlocated = live && !pane!.threadId && window.missing && !loading && !boxless && !viewingSubagent;
      const status: SessionInfo['status'] = !live ? 'history' : nativeStatus === 'waiting' ? 'waiting' : nativeStatus === 'busy' ? 'working'
        : loading || boxless || viewingSubagent ? 'unknown' : 'idle';
      const sleeping = status === 'working' && screen?.hints?.persistent === 'sleeping';
      const questions = pane && this.questionMemos.get(paneScope(workspace, pane));
      const read: CodexRead = { screen: effectiveScreen ?? parseCodexScreen(''), ...(pane?.title && { title: pane.title }), ...(lastTurn && { lastTurn }), ...(asyncState && { async: asyncState }),
        ...(subagentReview?.length && { subagentApprovalReview: subagentReview }),
        ...(thread && { threadId: thread }), ...(pane?.bypass && { bypass: true }), ...(questions && { questions }),
        ...(live && { display: stripTerminalEscapes(capture).replace(/\n$/, '').split('\n').slice(-pane!.height).join('\n') }) };
      return { session: { id: sessionId, title: t('backend.newConversation'), ...(thread && { path: `codex:${thread}` }), ...(pane && { paneId: pane.id }),
          mapping: pane ? 'exact' : 'unbound', status, ...(sleeping && { sleeping: true }),
          ...(loading ? { statusDetail: t('codex.loading') } : viewingSubagent ? { statusDetail: t('codex.viewingSubagent') } : unlocated && { statusDetail: t('codex.historyUnlocated') }) },
        screen: '', viewport: '', jsonl, reset, active: live,
        ...(oversized && { skippedHistoryRecords: oversized }),
        hasMore: !window.missing && !window.same && end < size, ...(live && { panePid: pane!.pid }), ...(olderCursor && { olderCursor }),
        ...(state && { transcriptPosition: { inode: state.inode, offset: end } }), ...(nativeStatus && { nativeStatus }), ...(nativeWaitingFor && { nativeWaitingFor }),
        ...(observation && { statusLine: observation, statusLineManaged: true }), ...(catalog?.codex && { endpointBilling: codexEndpointBilling(catalog.codex.route) }),
        ...(accountStamp && { accountStamp }),
        ...(live && { terminalFrame: frame(pane!, capture) }), ...(nativeStartedAt !== undefined && { nativeStartedAt }), ...(subagents && { subagents }),
        ...(live && { screenCapturedAt }), cli: { kind: 'codex', read } };
    });
  }
  /** The conversation's non-blocking questions as the screen and Lectern know them (CodexRead.async): how many Codex holds,
   * what became of them beyond the records, the answers waiting on screen. Questions of the running turn Codex holds no
   * more while it runs (two reads with the box and none held: skipped in the terminal, dropped by another message) are
   * gone; a count short of them says nothing of which (the answer's keys look for each). */
  private asyncState(session: string, pane: CodexPane, screen: CodexScreen, turn: CodexTopology['turn']): CodexAsyncSnapshot {
    const scope = session + ':' + pane.id;
    let memo = this.asyncMemos.get(scope);
    if (!memo || memo.pid !== pane.pid) memo = { pid: pane.pid, settled: new Map(), emptyReads: 0 };
    this.asyncMemos.set(scope, memo);
    const held = screen.asyncView ? screen.asyncView.progress?.total ?? 1 : screen.asyncSummary ? screen.asyncSummary.count : screen.composer ? 0 : undefined;
    const open = turn && !turn.ended ? turn.asked.filter(key => !turn.answered.has(key) && !memo!.settled.has(key)) : [];
    memo.emptyReads = held === 0 && screen.busy && open.length ? memo.emptyReads + 1 : 0;
    if (memo.emptyReads >= 2) for (const key of open) memo.settled.set(key, { state: 'gone' });
    while (memo.settled.size > 256) memo.settled.delete(memo.settled.keys().next().value!);
    return { ...(held !== undefined && { held }), settled: Object.fromEntries(memo.settled), waiting: asyncWaiting(screen.pending) };
  }
  /** The page before `cursor` (a position in the whole history, lineage.ts logicalOffset): in the same file while bytes are
   * left before it, then the file before it at its part's end; from a turn's start (read.ts codexOlderScript). */
  async readOlderHistory(workspace: Workspace, sessionId: string, cursor: HistoryCursor, sizeMiB = 3): Promise<HistoryPage> {
    const page = await this.olderPage(workspace, sessionId, cursor, Math.max(128 * 1024, Math.min(MAX_OLDER_PAGE, Math.round(sizeMiB * 1024 * 1024))));
    return page ? { ...historyPage(page.lines, page.olderCursor), ...(page.skipped && { skippedHistoryRecords: page.skipped }) } : { jsonl: Buffer.alloc(0) };
  }
  /** Active/paused goal from rollout bytes before `cursor` (when the first window starts past the goal's setting). */
  async readGoalBefore(workspace: Workspace, sessionId: string, cursor: HistoryCursor): Promise<JsonRecord | undefined> {
    if (cursor.before <= 0) return undefined;
    const { lineage, files } = await this.historyOf(workspace, sessionId, cursor.inode);
    const position = fileOffset(lineage, cursor.before);
    if (!position) return undefined;
    let index = lineage.segments.findIndex(segment => segment.rollout === position.rollout);
    for (let first = true; index >= 0; index--, first = false) {
      const segment = lineage.segments[index], file = files.get(segment.rollout);
      if (!file) break;
      const before = first ? position.offset : segment.end ?? 0;
      if (before <= 0) continue;
      const { stdout } = await this.transport.run(workspace, codexGoalBeforeScript(file.file, file.inode, before),
        { tag: 'codex.goal_before', maxBytes: 4 * 1024 * 1024 });
      const output = stdout.toString('utf8');
      if (!output.startsWith('ok\n')) break;
      const found = parseCodexGoalBefore(output.slice(3));
      if (!found) continue;
      if (found.kind === 'cleared' || found.status === 'complete' || found.status === 'budget_limited') return undefined;
      return { type: 'attachment', sessionId, isSidechain: false, attachment: { type: 'goal_status', met: false, sentinel: true, condition: found.objective } };
    }
    return undefined;
  }
  /** readOlderHistory's page (`bytes` before the cursor, from a turn's start) as each line's records, with where its turns
   * start (first-screen.ts cuts it there); undefined at the history's start. */
  private async olderPage(workspace: Workspace, sessionId: string, cursor: HistoryCursor, bytes: number): Promise<TurnPage | undefined> {
    if (cursor.before <= 0) return;
    const { lineage, files, legacy } = await this.historyOf(workspace, sessionId, cursor.inode);
    const position = fileOffset(lineage, cursor.before);
    const at = position && olderRead(lineage, { rollout: position.rollout, before: position.offset });
    const segment = at && lineage.segments.find(item => item.rollout === at.rollout), file = at && files.get(at.rollout);
    if (!at || !segment || !file) return;
    // A .zst sent whole (no zstd on the target) is kept for the next pages of it: it never changes.
    const zst = this.zstPages.get(`${workspace.id}:${file.file}`), known = zst?.inode === file.inode ? zst.bytes : undefined;
    if (file.file.endsWith('.zst')) this.usedZstCopy(workspace);
    const { stdout } = await this.transport.run(workspace, codexOlderScript(file.file, file.inode, at.before, bytes, !!known), { tag: 'codex.older', maxBytes: 80 * 1024 * 1024 });
    const page = decodeCodexOlder(stdout, at.before, bytes, known, whole => {
      this.zstPages.delete(`${workspace.id}:${file.file}`);
      if (this.zstPages.size >= 2) this.zstPages.delete(this.zstPages.keys().next().value!);
      this.zstPages.set(`${workspace.id}:${file.file}`, { inode: file.inode, bytes: whole });
    });
    if (page.changed) throw new Error(t('backend.transcriptChanged'));
    const location = await this.locate(workspace);
    const context = { ...segmentContext(segment, { sessionId, ...(!segment.meta.cwd && { cwd: location.cwd }) }), agentThread: this.agentThread(this.key(workspace, sessionId)) };
    if (page.skipped) {
      const before = segment.logicalStart + page.start;
      const env = !legacy && page.skippedHead ? parseLine({ text: page.skippedHead, offset: page.start }, segment.rollout) : undefined;
      const bridge = env ? translateLine({ rollout: segment.rollout, ordinal: env.ordinal, timestamp: env.timestamp, type: 'unreadable', payload: {}, offset: page.start }, context, new CodexTopology(true)) : [];
      return { lines: bridge.length ? [{ offset: before, records: bridge }] : [], start: before, turnStarts: [], skipped: page.skipped, ...(before > 0 && { olderCursor: { before, inode: cursor.inode, size: cursor.size } }) };
    }
    const { lines, skipped } = completeLines(Buffer.concat([page.data, Buffer.from('\n')]), page.aligned, page.start);
    const topology = new CodexTopology(!page.aligned);
    // Line by line, as one pass: where each line's records start in the page, at what position in the history, so that a
    // repair read can cut it there (transcript-pages.ts repairSlices: the records are not the file's bytes). Each record
    // is written once, straight to bytes (first-screen.ts historyPage: a prompt's image is megabytes of base64).
    const own = (line: (typeof lines)[number]) => legacy && segment === lineage.segments.at(-1) ? translateLegacyLines([line], context, topology) : translateLines([line], context, topology);
    const translated = lines.map(line => ({ offset: segment.logicalStart + line.offset, records: own(line) }));
    const before = segment.logicalStart + page.start + skipped;
    // The page's turn starts (read.ts turnStarts: its start, and the line after each turn's end), in the whole history.
    const turns = turnStarts(page.data).filter(start => start >= skipped && (start > 0 || page.aligned)).map(start => segment.logicalStart + page.start + start);
    return { lines: translated, start: before, turnStarts: turns, ...(before > 0 && { olderCursor: { before, inode: cursor.inode, size: cursor.size } }) };
  }
  /** The turns before `cursor` for the rail, walked back from `tip` (the record the oldest loaded one hangs off) to the
   * nearest compaction or the history's start: one awk pass a file of the history (turn-index.ts), newest file first. */
  async turnIndex(workspace: Workspace, sessionId: string, cursor: HistoryCursor, tip: string): Promise<TurnScan> {
    const named = parseRecordId(tip);
    if (!named) return { entries: [] };
    const { lineage, files } = await this.historyOf(workspace, sessionId, cursor.inode);
    const position = fileOffset(lineage, cursor.before), location = await this.locate(workspace);
    let index = lineage.segments.findIndex(segment => segment.rollout === named.rollout);
    if (index < 0 || !position) return { entries: [] };
    const scans: TurnScan[] = [];
    for (let first = true; index >= 0; index--, first = false) {
      const segment = lineage.segments[index], file = files.get(segment.rollout);
      if (!file) break;
      const before = first && segment.rollout === position.rollout ? position.offset : segment.end ?? 0;
      if (before <= 0) continue;
      // A compressed file goes through zstd on the target; without it, it is left out (its turns show once its pages are read).
      const zst = file.file.endsWith('.zst');
      if (zst) this.usedZstCopy(workspace);
      const { stdout } = await this.transport.run(workspace, codexTurnIndexScript(q(file.file), { before, inode: file.inode }, { tip: first ? named.ordinal : -1, zst }),
        { tag: 'codex.turn_index', maxBytes: 64 * 1024 * 1024, timeoutMs: 20_000 + Math.ceil(before / 5_000) });
      const output = stdout.toString('utf8');
      if (zst && output.startsWith('nozstd\n')) break;
      if (!output.startsWith('ok\n')) throw new Error(t('backend.transcriptChanged'));
      const scan = parseCodexTurnIndex(output.slice(3), segmentContext(segment, { sessionId, ...(!segment.meta.cwd && { cwd: location.cwd }) }), segment.logicalStart);
      scans.push(scan);
      if (scan.compaction) break;
    }
    return joinTurnScans(scans);
  }
  /** A background terminal's output (activity-backend.ts: an ended one's, or a running one's last lines from /ps). */
  async readTaskOutput(workspace: Workspace, sessionId: string, taskId: string, window: TaskOutputWindow): Promise<TaskOutputRead> {
    return this.activity.readTaskOutput(workspace, this.key(workspace, sessionId), sessionId, taskId, window);
  }
  /** The session's subagents (subagents.ts), newest first. */
  async listSubagents(workspace: Workspace, sessionId: string): Promise<SubagentFile[]> {
    const key = this.key(workspace, sessionId);
    return this.activity.listSubagents(workspace, key, this.threadOf(sessionId), this.reads.get(key)?.file, (await this.panes(workspace)).some(pane => pane.sessionId === sessionId.toLowerCase() && codexAlive(pane)));
  }
  async readSubagent(workspace: Workspace, sessionId: string, agentId: string, cursor?: LiveCursor, signal?: AbortSignal): Promise<SubagentRead> {
    return this.activity.readSubagent(workspace, this.key(workspace, sessionId), this.threadOf(sessionId), sessionId, agentId, cursor, signal);
  }
  async readSubagentOlder(workspace: Workspace, sessionId: string, agentId: string, cursor: HistoryCursor, sizeMiB?: number): Promise<HistoryPage> {
    return this.activity.readSubagentOlder(workspace, this.key(workspace, sessionId), this.threadOf(sessionId), sessionId, agentId, cursor, sizeMiB);
  }
  /**
   * Codex's /fork: typed into the idle box, its worktree choice in a repository answered with the current one (the only
   * folder Lectern follows), the pane then on a new thread its status line names ("• Fork created. You can continue
   * here."), listed on its own. The original stays as history: Codex keeps its writer lock until this process exits, so
   * it cannot be resumed in another pane meanwhile (sandbox-probed, 0.177.3).
   */
  async forkSession(workspace: Workspace, sessionId: string, paneId: string, panePid: number): Promise<{ original: SessionInfo; fork: SessionInfo }> {
    const pane = await this.livePane(workspace, sessionId, { paneId, pid: panePid });
    const original = pane.threadId ?? this.threadOf(sessionId);
    if (!original) throw new Error(t('codexCommands.forkBeforeFirstMessage'));
    const title = (await this.discover(workspace)).sessions.find(item => item.id === sessionId)?.title ?? t('backend.newConversation');
    await this.sendMessage(workspace, sessionId, '/fork', 'send', true);
    let fork: string | undefined;
    for (const end = Date.now() + 15_000; !fork && Date.now() < end; await delay(200)) {
      const screen = parseCodexScreen(await this.capture(workspace, pane.id, true)), id = screen.statusLine?.threadId?.toLowerCase();
      if (id && UUID.test(id) && id !== original) fork = id;
    }
    if (!fork) throw new Error(t('codexCommands.forkUnconfirmed'));
    await this.rebind(workspace, pane.id, fork, fork);
    this.inheritSettings(workspace, sessionId, fork);
    if (original !== sessionId) this.alias(sessionId, original);
    this.reads.delete(this.key(workspace, sessionId));
    diagnostic.event('codex.fork', { workspaceId: workspace.id, sessionId, original, fork, paneId: pane.id });
    return { original: { id: sessionId, title, path: `codex:${original}`, mapping: 'unbound', status: 'history' },
      fork: { id: fork, title, path: `codex:${fork}`, paneId: pane.id, mapping: 'exact', status: 'idle' } };
  }
  /** A worktree choice after /fork or /new in a repository ("Where should the … conversation run?"): its first choice,
   * the current worktree, with its number (bound to the dialog's rows). True when it was there and answered. */
  private async chooseCurrentWorktree(workspace: Workspace, pane: CodexPane): Promise<boolean> {
    for (const end = Date.now() + 3000; Date.now() < end; await delay(100)) {
      const frame = await this.capture(workspace, pane.id, true), screen = parseCodexScreen(frame), dialog = screen.dialog;
      if (screen.composer) return false;
      if (!dialog || !/^Where should the (?:forked|new) conversation run\?$/u.test(dialog.title) || !/^Use current Git worktree\b/u.test(dialog.options[0]?.label ?? '')) continue;
      await this.keyCommand(workspace, pane, frame, dialog.span, ['1']).catch(error => { if (!(error instanceof CodexKeyNotSent)) throw error; });
      diagnostic.event('codex.worktree_choice', { workspaceId: workspace.id, paneId: pane.id, title: dialog.title });
      return true;
    }
    return false;
  }
  /** The thread's name as Codex keeps it (rename.ts: its database, else session_index.jsonl). */
  private async threadTitle(workspace: Workspace, thread: string) {
    const { stdout } = await this.transport.run(workspace, codexTitleScript(thread), { tag: 'codex.title' });
    return parseCodexTitle(stdout.toString('utf8'));
  }
  /**
   * Codex's /rename: typed into the running pane (Codex takes it mid-turn too), done once its database (or index) has
   * the title, which the sidebar, the tab and the title bar read. A saved thread is renamed without a session
   * (rename.ts renameSavedThread).
   */
  async renameSession(workspace: Workspace, sessionId: string, value: string): Promise<SessionInfo> {
    const title = normalizeSessionTitle(value), thread = this.threadOf(sessionId);
    if (!thread) throw new Error(t('codexCommands.renameBeforeFirstMessage'));
    const session = (await this.discover(workspace)).sessions.find(item => item.id === sessionId);
    if (!session) throw new Error(t('backend.sessionNotFound'));
    const renamed: SessionInfo = { ...session, title, titleSource: 'custom' };
    if (namedAs(await this.threadTitle(workspace, thread), title)) return renamed;
    if (session.paneId && session.status !== 'history') {
      await this.sendMessage(workspace, sessionId, `/rename ${title}`, 'command');
      for (const end = Date.now() + 10_000; Date.now() < end; await delay(150))
        if (namedAs(await this.threadTitle(workspace, thread), title)) return renamed;
      throw new Error(t('backend.renameUnconfirmed', agentWords('codex')));
    }
    await this.requireTools(workspace, ['codex']);
    await renameSavedThread(this.transport, workspace, { command: this.command, thread, title });
    if (!namedAs(await this.threadTitle(workspace, thread), title)) throw new Error(t('backend.renameUnverified', agentWords('codex')));
    return renamed;
  }
  /**
   * Codex's rewind (rewind.ts): Esc, Esc (each bound to the empty box as read), ← once for each later prompt it lists
   * (one command), the selection checked to be the prompt, Enter; the prompt is back in Codex's box (and from there in
   * Lectern's). Selection not as expected: Esc leaves the browser, nothing rewound. Codex keeps the thread and writes a
   * new rollout file: the next read finds it (read.ts) and the history before it by its history_base.
   */
  async rewindTo(workspace: Workspace, sessionId: string, paneId: string, panePid: number, prompts: string[]): Promise<{ restoredDraft: string }> {
    const pane = await this.livePane(workspace, sessionId, { paneId, pid: panePid });
    const listed = codexRewindable(prompts), target = listed[0];
    if (!target || target !== prompts[0]) throw new Error(t('controller.rewindTargetUnverified'));
    let frame = await this.capture(workspace, pane.id, true), screen = parseCodexScreen(frame);
    // A reply's end reaches its rollout (and Lectern's idle state) before Codex's screen takes it on a loaded machine: a
    // rewind asked right then found the screen still at work (macOS CI). That, or a frame between two (no box and no
    // dialog), is waited out for 5 s; a draft, a popup or a dialog is the user's and refuses at once.
    const passing = () => !!screen.busy || !!screen.pending || !!screen.hints?.backtrack || !screen.composer && !screen.dialog;
    for (const end = Date.now() + SCREEN_SETTLE_MS; passing() && Date.now() < end;) { await delay(100); frame = await this.capture(workspace, pane.id, true); screen = parseCodexScreen(frame); }
    const refused = codexBoxRefusal(screen) ?? (screen.busy ? 'busy' : screen.pending ? 'pending' : screen.hints?.backtrack ? 'backtrack' : undefined);
    if (refused) {
      diagnostic.event('codex.rewind.refused', { workspaceId: workspace.id, sessionId, reason: refused }, 'warn');
      throw new Error(t('controller.confirmIdleEmpty'));
    }
    const span = { top: screen.composer!.span.top, footer: screen.composer!.span.bottom };
    const key = async (keys: string[]) => {
      try { frame = await this.keyCommand(workspace, pane, frame, span, keys); }
      catch (error) { if (error instanceof CodexKeyNotSent) throw new Error(t('controller.confirmIdleEmpty')); throw error; }
      screen = parseCodexScreen(frame);
    };
    // By the clock, not a count of reads: on a slow machine Codex took over 2 s to put the prompt back after Enter, and
    // Lectern said the rewind failed while Codex had done it, the prompt left in Codex's box (macOS CI).
    const settle = async (test: () => boolean, ms = 5000) => {
      for (const end = Date.now() + ms; !test() && Date.now() < end;) { await delay(80); frame = await this.capture(workspace, pane.id, true); screen = parseCodexScreen(frame); }
      return test();
    };
    const leave = async () => { if (screen.hints?.backtrack) await this.keyCommand(workspace, pane, frame, span, ['Escape']).catch(() => undefined); };
    await key(['Escape']);
    // An Esc Codex took before its screen had the turn's end primed nothing (macOS CI: no hint for 5 s). Pressed once more
    // while the screen still shows the empty idle box and no hint; a hint drawn late may then be the browser already,
    // and the second Esc is not pressed (a third would leave it).
    if (!await settle(() => !!screen.hints?.backtrack, 2000)) {
      if (codexBoxRefusal(screen) || screen.busy || screen.pending) throw new Error(t('codexCommands.rewindNotOpened'));
      diagnostic.event('codex.rewind.esc_again', { workspaceId: workspace.id, sessionId });
      await key(['Escape']);
      if (!await settle(() => !!screen.hints?.backtrack, 3000)) throw new Error(t('codexCommands.rewindNotOpened'));
    }
    if (screen.hints?.backtrack === 'primed') await key(['Escape']);
    if (!await settle(() => screen.hints?.backtrack === 'browsing' && !!selectedPrompt(frame, screen))) { await leave(); throw new Error(t('codexCommands.rewindNotOpened')); }
    if (listed.length > 1) {
      await key(Array.from({ length: listed.length - 1 }, () => 'Left'));
      // Until two reads in a row select the same rows (Codex scrolls the transcript to the selection).
      let last = '';
      await settle(() => { const now = JSON.stringify(selectedPrompt(frame, screen)); const same = now === last; last = now; return same; });
    }
    if (!selectionIs(selectedPrompt(frame, screen), target)) { await leave(); throw new Error(t('controller.rewindTargetUnverified')); }
    await key(['Enter']);
    if (await settle(() => promptRestored(screen, target) || steerRefused(frame), 10_000) && !steerRefused(frame)) {
      diagnostic.event('codex.rewound', { workspaceId: workspace.id, sessionId, paneId: pane.id, back: listed.length });
      return { restoredDraft: target };
    }
    if (steerRefused(frame) && screen.composer && !screen.composer.empty) await this.eraseBox(workspace, pane, frame, target).catch(() => false);
    throw new Error(t(steerRefused(frame) ? 'codexCommands.rewindSteer' : 'controller.restoreDraftUnchecked'));
  }
  /**
   * Codex's side conversation (side.ts): `/side <question>` typed into the box (also mid-turn), the answer read from the
   * side's own rollout once its turn ends, then the side closed (Ctrl+C in its empty box, "Archive" chosen in Codex's
   * question: Lectern's panel keeps the answer). The main turn goes on meanwhile.
   */
  async askBtw(workspace: Workspace, sessionId: string, paneId: string, panePid: number, question: string, signal?: AbortSignal): Promise<string[]> {
    if (signal?.aborted) throw new Error(t('composer.btwCancelled'));
    const pane = await this.livePane(workspace, sessionId, { paneId, pid: panePid });
    const main = pane.threadId ?? this.threadOf(sessionId);
    if (!main) throw new Error(t('codexCommands.sideBeforeFirstMessage'));
    const mark = (await this.transport.run(workspace, sideMarkScript(), { tag: 'codex.side.mark' })).stdout.toString('utf8').trim();
    if (!mark.startsWith('/')) throw new Error(t('composer.btwFailed'));
    const sleep = (ms: number) => !signal ? delay(ms) : signal.aborted ? Promise.resolve() : new Promise<void>(resolve => {
      const timer = setTimeout(() => { signal.removeEventListener('abort', onAbort); resolve(); }, ms);
      const onAbort = () => { clearTimeout(timer); resolve(); };
      signal.addEventListener('abort', onAbort, { once: true });
    });
    const readSide = async () => parseSideAnswer((await this.transport.run(workspace, sideAnswerScript(main, mark), { tag: 'codex.side.answer' })).stdout.toString('utf8'));
    let opened = false, dialogTicks = 0, closedTicks = 0;
    try {
      await this.sendMessage(workspace, sessionId, `/side ${question.replace(/\s+/gu, ' ').trim()}`, 'command', true);
      let outcome: ReturnType<typeof parseSideAnswer> | undefined, poll = 0;
      for (const started = Date.now(); !outcome; await sleep(250), poll++) {
        if (signal?.aborted) {
          await this.transport.run(workspace, this.tmux('send-keys', '-t', pane.id, 'Escape'), { tag: 'codex.side.abort' }).catch(() => {});
          await delay(300);
          await this.closeSide(workspace, pane);
          throw new Error(t('composer.btwCancelled'));
        }
        const found = await readSide();
        if (found.answer !== undefined || found.error || found.aborted) { outcome = found; break; }
        if (found.file) opened = true;
        if (!opened || poll % 4 === 3) {
          const frame = await this.capture(workspace, pane.id, true), view = codexSideView(frame);
          if (view.open) { opened = true; closedTicks = 0; }
          else if (opened) {
            if (++closedTicks >= 2) {
              const again = await readSide();
              if (again.answer !== undefined || again.error || again.aborted) { outcome = again; break; }
              throw new Error(t('composer.btwCancelled'));
            }
          } else {
            const refusal = Date.now() - started > 3000 ? /^■ ('\/side' .*)$/mu.exec(stripTerminalEscapes(frame))?.[1] : undefined;
            if (refusal || Date.now() - started > 10_000) throw new Error(refusal ?? t('codexCommands.sideNotOpened'));
          }
          const dialog = view.open ? codexSideDialog(frame) : undefined;
          if (dialog && ++dialogTicks >= 2) {
            await this.keyCommand(workspace, pane, frame, { top: dialog.top, footer: dialog.bottom }, ['Escape']).catch(() => {});
            await delay(400);
            await this.closeSide(workspace, pane);
            throw new Error(t('codexCommands.sideNeedsApproval'));
          }
          if (!dialog) dialogTicks = 0;
        }
        if (Date.now() - started > 600_000) { await this.closeSide(workspace, pane); throw new Error(t('composer.btwFailed')); }
      }
      await this.closeSide(workspace, pane);
      if (outcome.error) throw new Error(outcome.error);
      if (outcome.aborted) throw new Error(t('composer.btwCancelled'));
      if (!outcome.answer || !outcome.answer.trim()) throw new Error(t('codexCommands.sideEmptyAnswer'));
      diagnostic.event('codex.side.answered', { workspaceId: workspace.id, sessionId, paneId: pane.id, lines: outcome.answer.split('\n').length });
      return outcome.answer.split('\n');
    } finally {
      await this.transport.run(workspace, `rm -f ${q(mark)}`, { tag: 'codex.side.unmark' }).catch(() => undefined);
    }
  }
  /** Close Codex's side conversation (side.ts closeCodexSide): Ctrl+C in its box, "Archive" in Codex's question, each key
   * guarded and waited for, until the main box is back. A side Lectern cannot close so stays for the user. */
  private async closeSide(workspace: Workspace, pane: CodexPane): Promise<void> {
    const result = await closeCodexSide({
      capture: () => this.capture(workspace, pane.id, true),
      key: (frame, span, key) => this.keyCommand(workspace, pane, frame, span, [key]).then(() => true, error => {
        if (error instanceof CodexKeyNotSent) return false;
        throw error;
      }),
      now: () => Date.now(), sleep: async ms => { await delay(ms); },
    });
    if (!result.closed) diagnostic.event('codex.side.left_open', { workspaceId: workspace.id, paneId: pane.id, ...result }, 'warn');
  }
  /** The folder's skills as Codex lists them to its model (skills.ts: `codex debug prompt-input`, no request). */
  async skillCatalog(workspace: Workspace): Promise<CompletionItem[]> {
    const { stdout } = await this.transport.run(workspace, codexSkillsScript(this.command, workspace.cwd), { tag: 'codex.skills', timeoutMs: 30_000, maxBytes: 8 * 1024 * 1024 });
    return codexSkillItems(stdout.toString('utf8'));
  }
  /** The machine's model list as Codex's /model offers it (models.ts: its catalog, its configuration, the sign-in; no
   * request, no quota), read in the folder (a trusted project's .codex/config.toml counts). Kept for the status row. */
  /** `file`: a conversation's settings file, read as its profile's layer (its model, level, provider). */
  async modelCatalog(workspace: Workspace, file: string | null = null): Promise<ModelCatalog> {
    const machine = machineKey(workspace), profileFile = normalizeSettingsPath(file) ?? undefined;
    const { stdout } = await this.transport.run(workspace, codexModelsScript({ command: this.command, cwd: workspace.cwd, profileFile, known: this.catalogs.known(machine) }),
      { tag: 'codex.models', cancelOnDispose: true, timeoutMs: 70_000, maxBytes: 4 * 1024 * 1024 });
    const catalog = codexModelCatalog(this.catalogs.resolve(machine, parseCodexModelsOutput(stdout.toString('utf8'))));
    this.machineCatalogs.set(catalogKey(workspace, profileFile), catalog);
    while (this.machineCatalogs.size > 64) this.machineCatalogs.delete(this.machineCatalogs.keys().next().value!);
    return catalog;
  }
  /** "发现会话": the folders Codex's threads on a machine started in (its threads list), and which still exist. */
  async scanHistory(target: Pick<Workspace, 'kind' | 'host' | 'port'>): Promise<HistoryScan> {
    const workspace: Workspace = { id: 'codex-history', name: 'History discovery', cwd: '~', kind: target.kind, host: target.host, port: target.port, agent: 'codex' };
    const { stdout } = await this.transport.run(workspace, codexThreadsScript(), { tag: 'codex.history', timeoutMs: 120_000, maxBytes: 32 * 1024 * 1024 });
    const threads = parseCodexThreads(stdout.toString('utf8'));
    if (!threads) throw new Error(t('codex.listUnavailable'));
    const folders = [...new Set(threads.map(thread => thread.cwd))].slice(0, 1000);
    const { stdout: found } = await this.transport.run(workspace, foldersExistScript(folders), { tag: 'codex.history.folders', timeoutMs: 30_000 });
    const there = new Set(folders.filter((_, index) => found.toString('ascii')[index] === '1'));
    const scan = codexHistoryProjects(threads.filter(thread => folders.includes(thread.cwd)), folder => there.has(folder), threads.length);
    return { ...scan, truncated: scan.truncated || folders.length >= 1000 };
  }
  /** The session's running pane, checked again right before keys go to it. */
  private async livePane(workspace: Workspace, sessionId: string, expected?: { paneId: string; pid: number }): Promise<CodexPane> {
    return checkedPane(await this.panes(workspace), sessionId, expected);
  }
  /** The pane's screen, read again for `ms` while it still shows a turn at work: a turn's end reaches the rollout (and
   * Lectern's idle state) before Codex's screen on a loaded machine (macOS CI), and keys sent meanwhile went astray. */
  private async settledScreen(workspace: Workspace, paneId: string, ms = SCREEN_SETTLE_MS): Promise<{ frame: string; screen: CodexScreen }> {
    let frame = await this.capture(workspace, paneId, true), screen = parseCodexScreen(frame);
    for (const end = Date.now() + ms; screen.busy && Date.now() < end;) { await delay(100); frame = await this.capture(workspace, paneId, true); screen = parseCodexScreen(frame); }
    return { frame, screen };
  }
  private async capture(workspace: Workspace, paneId: string, styles = false): Promise<string> {
    const { stdout } = await this.transport.run(workspace, `${this.tmux('capture-pane', '-p', ...(styles ? ['-e'] : []), '-t', paneId)} 2>/dev/null || true`, { tag: 'codex.capture' });
    return stdout.toString('utf8');
  }
  /**
   * Keys (or a paste: `input` into tmux's buffer, then pasted) in one target command: the pane checked (the same id and
   * process, the session's, alive) and rows `span` of `frame` still those read; then the keys, a wait on the target
   * until the screen changes (every 20 ms, at most 40 times) and the screen read back: one round trip over SSH.
   * Refused (nothing sent): CodexKeyNotSent. The transport failing after the guards: the keys may have gone. `frame`
   * may have styles (the guard compares the rows' text); the screen comes back with them.
   */
  private async keyCommand(workspace: Workspace, pane: CodexPane, frame: string, span: { top: number; footer: number },
    action: string[] | { submit: 'Enter' | 'Tab' }, input?: string): Promise<string> {
    const keys = Array.isArray(action) ? action : [action.submit];
    // Preserve livePane's check of which managed pane owns this session.
    // A stale binding aborts the send, even when a local box still matches.
    const changed = 'LECTERN_CODEX_BINDING_CHANGED';
    const binding = Array.isArray(action) ? '' :
      `${inputPaneMatches(codexPaneProbe(this.tmux), pane, 'codex')} || { printf '%s' ${q(changed)}; exit 0; }\n`;
    const capture = `${this.tmux('capture-pane', '-p', '-t', pane.id)} 2>/dev/null`;
    const format = `#{pane_id}|#{pane_pid}|#{${PANE_SESSION}}|#{pane_dead}|#{pane_current_command}`;
    const expected = [pane.id, pane.pid, pane.sessionId ?? '', '0', pane.command].join('|').toLowerCase();
    const refused = `LECTERN_CODEX_NOT_SENT_${randomUUID()}`, sent = `LECTERN_CODEX_SENT_${randomUUID()}`, buffer = `lectern-codex-${randomUUID()}`;
    // A paste's text is read into tmux's buffer first (the command's input is then always read), dropped when refused.
    const send = input === undefined ? this.tmux('send-keys', '-t', pane.id, ...keys)
      : `${this.tmux('paste-buffer', '-p', '-d', '-b', buffer, '-t', pane.id)}${keys.length ? ` && ${this.tmux('send-keys', '-t', pane.id, ...keys)}` : ''}`;
    const cleanup = input === undefined ? '' : `${this.tmux('delete-buffer', '-b', buffer)} 2>/dev/null; `;
    const refuse = `{ ${cleanup}printf '%s' ${q(refused)}; exit 0; }`;
    const load = input === undefined ? '' : `${checkedBufferLoad(this.tmux, buffer, Buffer.byteLength(input))} || exit 1\n`;
    const { stdout } = await this.transport.run(workspace, `${binding}${load}[ "$(${this.tmux('display-message', '-p', '-t', pane.id, format)} 2>/dev/null | tr 'A-Z' 'a-z')" = ${q(expected)} ] || ${refuse}
${codexSpanGuard(capture, frame, span, refuse)}
lectern_before=$(${capture})
${send} || { ${cleanup}exit 1; }
lectern_wait=0
while [ "$lectern_wait" -lt 40 ]; do sleep 0.02; [ "$(${capture})" != "$lectern_before" ] && break; lectern_wait=$((lectern_wait + 1)); done
printf '%s' ${q(sent)}
${this.tmux('capture-pane', '-p', '-e', '-t', pane.id)} 2>/dev/null
exit 0`, { tag: input === undefined ? 'codex.keys' : 'codex.paste', ...(input !== undefined && { input }) });
    const text = stdout.toString('utf8');
    if (text === changed) throw new Error(t('controller.sessionOrTerminalChanged'));
    if (text === refused) throw new CodexKeyNotSent();
    const at = text.indexOf(sent);
    if (at < 0) throw new PermissionInputUnconfirmed();
    return text.slice(at + sent.length);
  }
  /**
   * A message into Codex's empty box as one bracketed paste (send.ts codexPasteText), checked there, then Enter: while a
   * reply runs, Tab instead (Codex queues it for after the turn: user's choice, 2026-12-12) unless `mode` is a steer (Enter
   * mid-turn: Codex takes it into the running turn). Both keys are bound to the box as checked. Never Ctrl+C or Ctrl+D
   * (an empty idle box quits Codex at once). Done once the box is empty again; a text still there is said, not resent.
   */
  async sendMessage(workspace: Workspace, sessionId: string, text: string, mode: 'send' | 'queue' | 'steer' | 'command' = 'send', asCommand = false): Promise<void> {
    if (!text.trim()) throw new Error(t('controller.invalidMessage'));
    // eslint-disable-next-line no-control-regex
    if (/[\x00-\x08\x0b-\x1f\x7f]/u.test(text.replace(/\r\n?/g, '\n'))) throw new Error(t('controller.invalidMessage'));
    const { pane, frame: initial } = await this.observe(workspace, sessionId);
    // A built-in Lectern sends goes as typed (commands.ts); other text that starts with `/` after a space; `!` is a shell
    // command, pasted as it is (send.ts: Codex's shell mode, as Claude Code's bash mode).
    const command = asCommand || codexSendsCommand(text), pasted = codexPasteText(text, command);
    const holds = (capture: string, screen: CodexScreen) => command ? commandReady(capture, screen, pasted) || longCommandLanded(screen, longCommandParts(pasted, true))
      : codexPasteLanded(screen.composer, pasted) && !screen.composer!.popup;
    // A command over LARGE_PASTE characters (a long /goal) goes in two pastes, its name first: pasted whole, Codex would
    // fold it into "[Pasted Content N chars]" and send that as a prompt (sandbox-probed, 0.177.3).
    const parts = longCommandParts(pasted, command);
    // Images the text @-mentions go in first, each its path pasted alone (attachments.ts); the mentions stay in the text.
    // (Not for a command, nor a `!` shell command: its `!` must be the box's first character to switch to shell mode.)
    const images = command || text.replace(/\r\n?/g, '\n').startsWith('!') ? [] : codexImageMentions(text, (await this.locate(workspace)).cwd);
    let given: string | undefined = images.length ? await this.attachImages(workspace, pane, images, initial) : initial;
    let before: CodexScreen | undefined, frame = '', landed: CodexScreen | undefined;
    for (const [index, part] of parts.entries()) {
      const last = index === parts.length - 1;
      const done = (capture: string, screen: CodexScreen) => last ? holds(capture, screen) || parts.length > 1 && longCommandLanded(screen, parts)
        : !!screen.composer && !screen.composer.popup && screen.composer.text.trim() === part.trim();
      // The paste is bound to the box as read; refused (Codex redrew it: nothing sent), read again, at most three times.
      let sent: string | undefined;
      for (let redraws = 0, missing = 0; sent === undefined;) {
        // The screen the last image's paste brought back is the box as it is now (one round trip less over SSH).
        const frame0 = given ?? await this.capture(workspace, pane.id, true), screen0 = parseCodexScreen(frame0);
        given = undefined;
        if (!index) {
          before = screen0;
          const refusal = codexBoxRefusal(screen0, images.length);
          if (refusal === 'no-box') {
            // A full-screen TUI repaint can momentarily hide the box; dialogs, panels, disabled boxes and exits refuse at once.
            if (!screen0.composer && !screen0.dialog && !screen0.panel && !screen0.view && !screen0.exited && missing++ < 3) {
              await delay(150);
              continue;
            }
            throw new Error(t('controller.nativeInputBusyWait'));
          }
          if (refusal) throw new Error(t('codex.draftInBox'));
          if (images.length && !imagesAttached(screen0.composer, images.length)) throw new Error(t('codex.notSent'));
        } else if (!screen0.composer) throw new Error(t('codex.notLanded'));
        const box = screen0.composer!;
        try { sent = await this.keyCommand(workspace, pane, frame0, { top: box.span.top, footer: box.span.bottom }, [], part); }
        catch (error) {
          if (!(error instanceof CodexKeyNotSent)) throw error;
          if (++redraws > 2) throw new Error(t('controller.nativeInputBusyWait'));
          await delay(150);
        }
      }
      frame = sent;
      landed = undefined;
      for (let attempt = 0; attempt < 20 && !landed; attempt++) {
        const screen = parseCodexScreen(frame);
        if (done(frame, screen)) landed = screen;
        else { await delay(100); frame = await this.capture(workspace, pane.id, true); }
      }
      if (!landed) {
        await this.eraseBox(workspace, pane, frame, pasted).catch(() => {});
        throw new Error(t('codex.notLanded'));
      }
    }
    if (!landed) throw new Error(t('codex.notLanded'));
    let busy = !!before!.busy || !!landed.busy || this.starts.pending(paneScope(workspace, pane));
    // Sent as idle (Lectern read the turn's end in the rollout) while Codex's screen still showed that turn (a loaded
    // machine: macOS CI): Tab then reached Codex after the turn had ended and queued nothing (a command's Tab completes
    // it in the list), the text left in the box. The screen is read again (5 s) before the key is chosen.
    if (busy && mode === 'send' && !this.starts.pending(paneScope(workspace, pane))) {
      for (const end = Date.now() + SCREEN_SETTLE_MS; Date.now() < end;) {
        await delay(100); frame = await this.capture(workspace, pane.id, true);
        if (!parseCodexScreen(frame).busy) { busy = false; break; }
      }
    }
    // A command (`command`: /goal, /rename while a reply runs) goes in at once with Enter (Codex runs those mid-turn).
    // Codex 0.178+ Persistent turns steer every message (no end-of-turn queue): send Enter so nothing stale enters queued memory.
    const steerOnly = !!(before?.hints?.persistent || landed.hints?.persistent);
    const key = busy && !steerOnly && mode !== 'steer' && mode !== 'command' ? 'Tab' : 'Enter';
    // The key bound to the box holding the paste; refused, again while the box still holds it (three times at most).
    let after: string | undefined;
    for (let attempt = 0; after === undefined; attempt++) {
      const screen = parseCodexScreen(frame), box = screen.composer;
      if (!box || !holds(frame, screen)) throw new Error(t('codex.notSent'));
      try { after = await this.keyCommand(workspace, pane, frame, { top: box.span.top, footer: box.span.bottom }, { submit: key }); }
      catch (error) {
        if (!(error instanceof CodexKeyNotSent) || attempt >= 2) throw error instanceof CodexKeyNotSent ? new Error(t('codex.notSent')) : error;
        await delay(100); frame = await this.capture(workspace, pane.id, true);
      }
    }
    for (let attempt = 0; attempt < 30; attempt++) {
      const box = parseCodexScreen(after).composer;
      if (box?.empty || !box) break;
      if (attempt === 29) throw new Error(t('codex.sendUnconfirmed'));
      await delay(100); after = await this.capture(workspace, pane.id, true);
    }
    if (key === 'Enter' && !busy && codexStartsTurn(text)) this.starts.note(paneScope(workspace, pane));
    if (key === 'Tab') this.queued.note(pane.id, pane.pid, text);
    // /fork and /new in a repository ask where the conversation runs: in this folder (the one Lectern follows).
    if (command && key === 'Enter' && /^\/(?:fork|new)(?:\s|$)/u.test(text.trim())) await this.chooseCurrentWorktree(workspace, pane);
    diagnostic.event('codex.sent', { workspaceId: workspace.id, sessionId, paneId: pane.id, key, mode, length: text.length });
  }
  /**
   * Each image's path pasted alone into the box (attachments.ts), bound to the box as read (empty, or holding the images
   * before it). One Codex keeps as text (no such image, a model without image input) is taken back with the images
   * before it and the message is not sent; kept as text while Codex is still starting (no conversation id on its
   * status line yet), it is tried once more a second later.
   */
  private async attachImages(workspace: Workspace, pane: CodexPane, paths: string[], last?: string): Promise<string> {
    for (const [index, path] of paths.entries()) {
      for (let attempt = 0; ; attempt++) {
        // The screen the previous paste brought back, else read now.
        const frame = last ?? await this.capture(workspace, pane.id, true), screen = parseCodexScreen(frame), box = screen.composer;
        last = undefined;
        const refusal = codexBoxRefusal(screen, index);
        if (refusal === 'no-box' || !box) throw new Error(t('controller.nativeInputBusyWait'));
        if (refusal) throw new Error(t('codex.draftInBox'));
        let after: string;
        try { after = await this.keyCommand(workspace, pane, frame, { top: box.span.top, footer: box.span.bottom }, [], codexPastedPath(path)); }
        catch (error) {
          if (!(error instanceof CodexKeyNotSent)) throw error;
          if (attempt >= 2) throw new Error(t('controller.nativeInputBusyWait'));
          await delay(150); continue;
        }
        let outcome = imageOutcome(after, index + 1);
        for (let read = 0; outcome === 'pending' && read < 20; read++) { await delay(100); after = await this.capture(workspace, pane.id, true); outcome = imageOutcome(after, index + 1); }
        if (outcome === 'attached') { last = after; break; }
        await this.eraseBox(workspace, pane, after, path).catch(() => false);
        if (outcome === 'refused' && attempt === 0 && !parseCodexScreen(after).statusLine?.threadId) { await delay(1000); continue; }
        diagnostic.event('codex.image_refused', { workspaceId: workspace.id, paneId: pane.id, index, outcome });
        throw new Error(t('codexComposer.imageNotAttached', { name: path.split('/').at(-1) ?? path }));
      }
    }
    return last!;
  }
  /**
   * The running conversation's model or level, for this session only (settings.ts: `/model [<slug>] --reasoning=<level>`,
   * config.toml untouched, so the machine's list need not be read again): typed into the idle, empty box as one paste,
   * checked there, Enter, then Codex's own answer read (its "Model changed to …" row, its "■ …" refusal, or the status
   * line). A refusal says Codex's words; Codex still starting is tried once more. Never typed twice otherwise.
   */
  async switchSetting(workspace: Workspace, sessionId: string, expectedPid: number | undefined, kind: 'model' | 'effort', value: string, label: string): Promise<void> {
    const pane = await this.livePane(workspace, sessionId);
    if (expectedPid !== undefined && pane.pid !== expectedPid) throw new Error(t('controller.sessionOrTerminalChanged'));
    for (let attempt = 0; ; attempt++) {
      const { frame: before, screen } = await this.settledScreen(workspace, pane.id), box = screen.composer;
      if (codexBoxRefusal(screen) || screen.busy || screen.pending || !box) throw new Error(t('controller.confirmIdleEmpty'));
      const command = codexSwitchCommand(kind, value, { effort: screen.statusLine?.reasoning }, this.sessionCatalog(workspace, sessionId));
      let frame = await this.keyCommand(workspace, pane, before, { top: box.span.top, footer: box.span.bottom }, [], command)
        .catch(error => { if (error instanceof CodexKeyNotSent) throw new Error(t('controller.confirmIdleEmpty')); throw error; });
      for (let read = 0; read < 20 && !codexBoxHolds(parseCodexScreen(frame).composer, command); read++) { await delay(100); frame = await this.capture(workspace, pane.id, true); }
      const typed = parseCodexScreen(frame).composer;
      if (!codexBoxHolds(typed, command)) { await this.eraseBox(workspace, pane, frame, command); throw new Error(t('codex.dialogChanged')); }
      let after = await this.keyCommand(workspace, pane, frame, { top: typed!.span.top, footer: typed!.span.bottom }, ['Enter'])
        .catch(error => { if (error instanceof CodexKeyNotSent) throw new Error(t('codex.notSent')); throw error; });
      const expected = kind === 'model' ? { model: value, label, ...(command.includes('--reasoning=') && { effort: screen.statusLine?.reasoning }) } : { effort: value };
      for (const end = Date.now() + 4500; ; await delay(120), after = await this.capture(workspace, pane.id, true)) {
        const outcome = codexSwitchOutcome(before, after, expected);
        if (outcome.state === 'confirmed') { this.noteSwitchedStatusLine(paneScope(workspace, pane), screen.statusLine, expected); return; }
        if (outcome.state === 'refused' && outcome.retry && attempt === 0) { await delay(1000); break; }
        // A model Codex's list does not have yet: its TUI can start with that list empty (a ChatGPT sign-in, GitHub's Linux
        // runner: the status line showed the slug, /model's picker listed the model). The picker fetches it: once.
        if (outcome.state === 'refused' && outcome.reason === 'model' && attempt === 0 && await this.fetchModelList(workspace, pane)) break;
        if (outcome.state === 'refused') throw new Error(outcome.message);
        if (outcome.state === 'other' || Date.now() > end) throw new Error(t('controller.processChangedConfirm'));
      }
    }
  }
  /** Open Codex's /model picker in the idle, empty box (it fetches the model list), then close it with Esc once it shows
   * (bound to its rows). True when the picker came and went. */
  private async fetchModelList(workspace: Workspace, pane: CodexPane): Promise<boolean> {
    const plain = (frame: string) => stripTerminalEscapes(frame).split('\n');
    let frame = await this.capture(workspace, pane.id, true);
    const screen = parseCodexScreen(frame), box = screen.composer;
    if (!box?.empty || screen.busy || screen.pending || codexBoxRefusal(screen)) return false;
    if (!await this.enterCommand(workspace, pane, frame, screen, '/model')) return false;
    let rows: { top: number; footer: number } | undefined;
    for (const end = Date.now() + 5000; !rows && Date.now() < end; await delay(100)) {
      frame = await this.capture(workspace, pane.id, true);
      const lines = plain(frame), top = lines.findIndex(line => /^\s*Select Model and Effort\s*$/u.test(line));
      const footer = top < 0 ? -1 : lines.findIndex((line, index) => index > top && /\besc back\b/u.test(line));
      if (top >= 0 && footer > top) rows = { top, footer };
    }
    if (!rows) return false;
    await this.keyCommand(workspace, pane, frame, rows, ['Escape']).catch(() => undefined);
    for (const end = Date.now() + 3000; Date.now() < end; await delay(100)) {
      const latest = await this.capture(workspace, pane.id, true), after = parseCodexScreen(latest);
      if (after.composer?.empty && !plain(latest).some(line => /Select Model and Effort/u.test(line))) {
        diagnostic.event('codex.models.fetched_by_picker', { workspaceId: workspace.id, paneId: pane.id });
        return true;
      }
    }
    return false;
  }
  /** Take back what Lectern pasted into the box (a paste that did not land as it should): from the end, Ctrl+U (the line
   * up to the cursor) and Backspace (into the line above) for each of its lines, bound to the box as read; never Esc (it
   * stops a reply) nor Ctrl+C (an empty box quits Codex). True once the box shows empty. */
  private async eraseBox(workspace: Workspace, pane: CodexPane, frame: string, pasted: string): Promise<boolean> {
    for (let attempt = 0; attempt < 2; attempt++) {
      const box = parseCodexScreen(frame).composer;
      if (!box) return false;
      if (box.empty) return true;
      const lines = Math.min(400, Math.max(pasted.split('\n').length, box.text.split('\n').length) + 1);
      const keys = ['End', ...Array.from({ length: lines }, () => ['C-u', 'BSpace']).flat(), 'C-u'];
      try { frame = await this.keyCommand(workspace, pane, frame, { top: box.span.top, footer: box.span.bottom }, keys); }
      catch (error) { if (!(error instanceof CodexKeyNotSent)) throw error; frame = await this.capture(workspace, pane.id, true); continue; }
      for (let read = 0; read < 10; read++) {
        if (parseCodexScreen(frame).composer?.empty) return true;
        await delay(60); frame = await this.capture(workspace, pane.id, true);
      }
    }
    return false;
  }
  async turnAction(workspace: Workspace, sessionId: string, paneId: string, panePid: number, action: TurnAction): Promise<TurnActionResult & { restoredDraft?: undefined; partial?: undefined }> {
    // `command`: a /goal typed during a reply, which Codex runs at once (Enter, not the queue's Tab).
    if (action.kind === 'queue' || action.kind === 'steer' || action.kind === 'command') {
      await this.livePane(workspace, sessionId, { paneId, pid: panePid });
      await this.sendMessage(workspace, sessionId, action.text, action.kind);
      return {};
    }
    if (action.kind === 'withdrawQueue') return this.withdrawQueue(workspace, sessionId, { paneId, pid: panePid });
    if (action.kind === 'flushQueue') { await this.flushQueue(workspace, sessionId, { paneId, pid: panePid }); return {}; }
    if (action.kind === 'sendRestored') { await this.sendRestored(workspace, sessionId, { paneId, pid: panePid }, action.text, action.original); return {}; }
    if (action.kind === 'planMode') {
      const pane = await this.livePane(workspace, sessionId, { paneId, pid: panePid });
      await setCodexPlanMode({ capture: () => this.capture(workspace, pane.id, true), key: (frame, span, keys) => this.keyCommand(workspace, pane, frame, span, keys) }, action.on === true);
      return {};
    }
    if (action.kind !== 'stop') throw new Error(t('backend.notSupported', agentWords('codex')));
    const { pane, frame } = await this.observe(workspace, sessionId, { paneId, pid: panePid });
    // A message just sent whose turn Codex has not drawn yet: its busy row is waited for (a second at most) before Esc.
    const starting = this.starts.pending(paneScope(workspace, pane));
    this.starts.forget(paneScope(workspace, pane));
    const before = parseCodexScreen(frame);
    const { stdout } = await this.transport.run(workspace, stopScript(this.tmux, pane.id, starting ? 50 : 1), { tag: 'codex.stop' });
    const sent = stdout.toString('ascii').trim() === 'sent';
    diagnostic.event('codex.stop', { workspaceId: workspace.id, sessionId, paneId: pane.id, starting, sent, queued: before.pending?.queued.length ?? 0 });
    // Codex puts the queue back into its box on a stop (one per line): it goes back to Lectern's box instead.
    return sent && before.pending?.queued.length ? this.takeStoppedQueue(workspace, pane, before) : {};
  }
  /** After a stop with messages queued: once Codex's box shows them all (Lectern's own text for each), the box emptied
   * and the text returned (`withdrawn`). Anything else in the box stays there (the turn controls say so). */
  private async takeStoppedQueue(workspace: Workspace, pane: CodexPane, before: CodexScreen): Promise<TurnActionResult> {
    const recorded = this.queued.texts(pane.id, pane.pid), used = new Set<number>();
    const texts = before.pending!.queued.map(item => { const at = queuedOriginal(item, recorded, used); if (at !== undefined) used.add(at); return at === undefined ? undefined : recorded[at]; });
    for (let read = 0; read < 30; read++) {
      await delay(100);
      const frame = await this.capture(workspace, pane.id, true), screen = parseCodexScreen(frame);
      if (screen.busy) continue;
      const known = texts.every((text): text is string => text !== undefined) ? texts : undefined;
      const shown = known && holdsStoppedQueue(screen.composer, known) ? known.join('\n') : !known && screen.composer && !screen.composer.empty && !screen.composer.folded ? screen.composer.text : undefined;
      if (shown === undefined) { if (screen.composer && !screen.composer.empty) break; continue; }
      if (!await this.eraseBox(workspace, pane, frame, shown).catch(() => false)) break;
      if (known) this.queued.forget(pane.id, pane.pid, known);
      diagnostic.event('codex.stop.queue_withdrawn', { workspaceId: workspace.id, paneId: pane.id, queued: texts.length, recorded: !!known });
      return { withdrawn: shown };
    }
    diagnostic.event('codex.stop.queue_left', { workspaceId: workspace.id, paneId: pane.id, queued: texts.length }, 'warn');
    return {};
  }
  /** The queue's keys for this pane (queue.ts): guarded Alt+↑, the box emptied of a text. */
  private queueKeys(workspace: Workspace, pane: CodexPane): CodexQueueKeys {
    return { capture: () => this.capture(workspace, pane.id, true), key: (frame, span, keys) => this.keyCommand(workspace, pane, frame, span, keys),
      erase: (frame, text) => this.eraseBox(workspace, pane, frame, text) };
  }
  /** "Back to the box": every queued message taken back (queue.ts withdrawCodexQueue) while the reply goes on, their
   * text for Lectern's box. Those the reply's end sent meanwhile are said (`alreadySent`). */
  private async withdrawQueue(workspace: Workspace, sessionId: string, expected: { paneId: string; pid: number }): Promise<TurnActionResult> {
    const pane = await this.livePane(workspace, sessionId, expected);
    const result = await withdrawCodexQueue(this.queueKeys(workspace, pane), this.queued.texts(pane.id, pane.pid), parseCodexScreen).catch(error => { throw queueError(error); });
    this.queued.forget(pane.id, pane.pid, result.texts);
    diagnostic.event('codex.queue_withdrawn', { workspaceId: workspace.id, sessionId, paneId: pane.id, taken: result.texts.length, sent: result.sent, stopped: result.stopped });
    return { ...(result.texts.length && { withdrawn: result.texts.join('\n') }), ...((result.sent || (result.stopped && !result.texts.length)) && { alreadySent: true }) };
  }
  /** "Send the queue now" (user's choice, 2026-12-12: a steer): the queue taken back, then its text sent with Enter, which
   * Codex takes into the running turn (or, the turn having ended, as the next prompt). */
  private async flushQueue(workspace: Workspace, sessionId: string, expected: { paneId: string; pid: number }): Promise<void> {
    const pane = await this.livePane(workspace, sessionId, expected);
    const result = await withdrawCodexQueue(this.queueKeys(workspace, pane), this.queued.texts(pane.id, pane.pid), parseCodexScreen).catch(error => { throw queueError(error); });
    this.queued.forget(pane.id, pane.pid, result.texts);
    diagnostic.event('codex.queue_flushed', { workspaceId: workspace.id, sessionId, paneId: pane.id, taken: result.texts.length, sent: result.sent, stopped: result.stopped });
    if (result.texts.length) await this.sendMessage(workspace, sessionId, result.texts.join('\n'), 'steer');
    if (result.stopped) throw queueError(new CodexQueueStopped(result.stopped));
  }
  /** Send what Lectern's box holds in place of the prompt a rewind put back into Codex's box (`original`): Codex's box
   * emptied of it (checked to hold it), then the text sent as usual. */
  private async sendRestored(workspace: Workspace, sessionId: string, expected: { paneId: string; pid: number }, text: string, original: string): Promise<void> {
    const pane = await this.livePane(workspace, sessionId, expected);
    const frame = await this.capture(workspace, pane.id, true), box = parseCodexScreen(frame).composer;
    if (box && !box.empty) {
      if (!box.folded && box.text.replace(/\s+/gu, '') !== original.replace(/\s+/gu, '')) throw new Error(t('controller.nativeDraftChanged'));
      if (!await this.eraseBox(workspace, pane, frame, original)) throw new Error(t('codex.draftInBox'));
    }
    await this.sendMessage(workspace, sessionId, text);
  }
  /** Answer the dialog a card shows (dialog-keys.ts): one round trip to read the pane and screen, then one a key. True
   * when the dialog closed (the card can go now). */
  async answerPermission(workspace: Workspace, sessionId: string, paneId: string, panePid: number, card: NativePermissionScreen, action: PermissionAction): Promise<boolean> {
    const started = Date.now();
    if (isSubagentReviewScreen(card)) {
      const closed = await openCodexSubagentApproval(this.dialogDriver(workspace, sessionId, paneId, panePid), action);
      diagnostic.event('codex.dialog.subagent_review', { workspaceId: workspace.id, sessionId, closed, ms: Date.now() - started });
      return closed;
    }
    const answer = await answerCodexDialog(this.dialogDriver(workspace, sessionId, paneId, panePid), card, action);
    diagnostic.event('codex.dialog.answered', { workspaceId: workspace.id, sessionId, action: action.kind, closed: answer.closed, subagent: !!answer.subagent, ms: Date.now() - started });
    // "No, and tell Codex what to do differently": Codex ended the turn (or the subagent's step while Main runs on).
    if (answer.guidance !== undefined) {
      await sendGuidance(mode => this.sendMessage(workspace, sessionId, answer.guidance!, mode), () => this.capture(workspace, paneId, true), answer.guidance, undefined, !!answer.subagent);
    }
    // Folder trust declined (its other choice, or Esc): Codex goes back to its Agent Command Center, which Lectern does not
    // drive. As Claude Code's "No, exit", this Codex ends: a new chat goes back to its draft, a resumed one to its history.
    if (answer.closed && answer.kind === 'trust' && !answer.choice?.startsWith(CODEX_TRUST_CHOICE)) {
      diagnostic.event('codex.trust.declined', { workspaceId: workspace.id, sessionId, paneId });
      await this.closeSession(workspace, sessionId, paneId, panePid, false, false)
        .catch(error => diagnostic.event('codex.trust.close_failed', { workspaceId: workspace.id, sessionId, error: String(error) }, 'warn'));
    }
    return answer.closed;
  }
  /** A click on the question card (question-keys.ts), the set's memo kept for the pane. */
  async answerQuestion(workspace: Workspace, sessionId: string, paneId: string, panePid: number, card: NativeQuestionScreen, action: QuestionAction): Promise<boolean> {
    const started = Date.now();
    const scope = paneScope(workspace, { id: paneId, pid: panePid });
    const answer = await answerCodexQuestion({ ...this.dialogDriver(workspace, sessionId, paneId, panePid),
      memo: () => this.questionMemos.get(scope), remember: (index, value) => rememberAnswer(this.questionMemos, scope, index, value) }, card, action);
    diagnostic.event('codex.question.answered', { workspaceId: workspace.id, sessionId, action: action.kind, closed: answer.closed, ms: Date.now() - started });
    if (answer.closed) this.questionMemos.delete(scope);
    return answer.closed;
  }
  /**
   * A click on a card of non-blocking questions (async-answer.ts): keys in Codex's async question view while the turn
   * that asked it runs and Codex holds it, else the answer as a message (Enter: a steer while a turn runs). What became of
   * it is remembered for the pane (asyncState). `target` is the question as the card's records ask it.
   */
  async answerAsyncQuestion(workspace: Workspace, sessionId: string, paneId: string, panePid: number, target: AsyncQuestionTarget, action: AsyncQuestionAction): Promise<AsyncSettled> {
    if (typeof target?.call !== 'string' || !Number.isSafeInteger(target.index) || typeof target.title !== 'string' || !Array.isArray(target.options)
      || !target.options.every(option => typeof option === 'string')) throw new Error(t('codexAsync.changed'));
    if (action?.kind === 'option' ? !target.options.includes(action.label) : action?.kind === 'other' ? !isAsyncAnswerText(action.text) : action?.kind !== 'skip')
      throw new Error(t('codexAsync.invalid'));
    const started = Date.now(), key = asyncQuestionKey(target), turn = this.reads.get(this.key(workspace, sessionId))?.topology.turn;
    const scope = this.key(workspace, sessionId) + ':' + paneId;
    const memo = this.asyncMemos.get(scope), known = memo?.pid === panePid ? memo.settled : undefined;
    if (known?.has(key) || turn?.answered.has(key)) throw new Error(t('codexAsync.changed'));
    // Where Codex should have it: the running turn's questions still open, in the order asked (Codex keeps that order).
    const open = turn && !turn.ended ? turn.asked.filter(asked => !turn.answered.has(asked) && !known?.has(asked)) : [];
    const driver = { ...this.dialogDriver(workspace, sessionId, paneId, panePid),
      send: (text: string) => this.sendMessage(workspace, sessionId, text, 'steer') };
    const answer = await answerCodexAsync(driver, target, action, { inTurn: open.includes(key), ...(open.includes(key) && { expected: open.indexOf(key) + 1 }) });
    const kept = this.asyncMemos.get(scope);
    if (kept?.pid === panePid) kept.settled.set(key, answer.settled);
    else this.asyncMemos.set(scope, { pid: panePid, settled: new Map([[key, answer.settled]]), emptyReads: 0 });
    diagnostic.event('codex.async.answered', { workspaceId: workspace.id, sessionId, action: action.kind, via: answer.via, state: answer.settled.state, ms: Date.now() - started });
    return answer.settled;
  }
  private observe(workspace: Workspace, sessionId: string, expected?: { paneId: string; pid: number }) {
    return inputFrame(this.transport, workspace, sessionId, expected ? 'codex.dialog_observe' : 'codex.input_observe',
      codexPaneProbe(this.tmux), this.tmux('capture-pane', '-p', '-e', '-t'),
      rows => checkedPane(parseCodexPanes(rows), sessionId, expected), expected);
  }
  /** Keys to a dialog of the session's pane (dialog-keys.ts): one round trip reads the pane (checked) and its screen,
   * then one a key or a paste, guarded on the dialog's rows. */
  private dialogDriver(workspace: Workspace, sessionId: string, paneId: string, panePid: number) {
    let pane: CodexPane | undefined;
    return {
      observe: async () => {
        const seen = await this.observe(workspace, sessionId, { paneId, pid: panePid });
        pane = seen.pane;
        return seen.frame;
      },
      capture: () => this.capture(workspace, paneId, true),
      key: (frame: string, span: { top: number; footer: number }, keys: string[]) => this.keyCommand(workspace, pane!, frame, span, keys),
      paste: (frame: string, span: { top: number; footer: number }, text: string) => this.keyCommand(workspace, pane!, frame, span, [], text),
    };
  }
  /** Quit Codex in this pane: `/quit` typed into its idle, empty box (Codex saves the thread and exits; the pane goes
   * with it), checked gone; a pane busy, asking or not gone in QUIT_MS is closed. The conversation stays as history,
   * returned as the folder lists it now (`rediscover`; quitting closes many and reads nothing afterwards). */
  async closeSession(workspace: Workspace, sessionId: string, paneId: string, panePid: number, idleOnly = false, rediscover = true): Promise<SessionInfo | null> {
    const pane = (await this.panes(workspace)).find(item => item.id === paneId);
    // A negative PID: closing a listed conversation when quitting, the pane's own PID not known.
    if (pane && (pane.sessionId !== sessionId.toLowerCase() || (!pane.dead && panePid >= 0 && pane.pid !== panePid))) throw new Error(t('controller.sessionOrTerminalChanged'));
    if (pane && idleOnly && codexAlive(pane) && !await this.idle(workspace, pane.id)) throw new Error(t('backend.closeBindingChanged'));
    // The sandbox groups of its commands, noted while they are still below the pane (sandbox-reap.ts).
    const sandboxes = pane && codexAlive(pane) ? await this.sandboxGroups(workspace, pane.pid) : [];
    if (pane && codexAlive(pane) && !await this.quit(workspace, pane).catch(() => false))
      await this.transport.run(workspace, `${this.tmux('kill-pane', '-t', paneId)} 2>/dev/null || true`, { tag: 'codex.close' });
    else if (pane && !codexAlive(pane)) await this.transport.run(workspace, `${this.tmux('kill-pane', '-t', paneId)} 2>/dev/null || true`, { tag: 'codex.close' });
    if (sandboxes.length) await this.reapSandboxes(workspace, sessionId, sandboxes);
    const thread = pane?.threadId ?? this.threadOf(sessionId);
    if (thread && thread !== sessionId) this.alias(sessionId, thread);
    const scope = paneScope(workspace, { id: paneId, pid: pane?.pid ?? panePid });
    this.starts.forget(scope);
    this.questionMemos.delete(scope);
    this.lastStatusLines.delete(scope);
    this.elsewhereSince.delete(scope);
    this.notices.forget(scope);
    this.asyncMemos.delete(this.key(workspace, sessionId) + ':' + paneId);
    if (!thread) return null;
    // The chat replaces its sidebar row with this (App's closeConversation), which the tab and the title bar name too.
    const listed = rediscover ? await this.discover(workspace).then(found => found.sessions.find(item => item.id === sessionId), error => {
      diagnostic.event('codex.close.rediscover_failed', { workspaceId: workspace.id, sessionId, error: String(error) }, 'warn');
    }) : undefined;
    return listed ?? { id: sessionId, title: t('backend.newConversation'), path: `codex:${thread}`, mapping: 'unbound', status: 'history' };
  }
  /** `/quit` in the idle, empty box (pasted, seen there with its completion row, then Enter), and the pane gone. Background
   * terminals still running are stopped first (`/stop`): where Codex's Linux sandbox runs without bubblewrap (Ubuntu
   * 24.04's AppArmor, as on CI) their commands outlive Codex otherwise, under init; /stop ends their process group. */
  private async quit(workspace: Workspace, pane: CodexPane): Promise<boolean> {
    let { frame, screen } = await this.settledScreen(workspace, pane.id);
    if (codexBoxRefusal(screen) || screen.busy || screen.pending) return false;
    if (screen.backgroundTerminals) {
      if (!await this.enterCommand(workspace, pane, frame, screen, '/stop')) return false;
      for (const end = Date.now() + QUIT_MS; Date.now() < end; await delay(100)) {
        frame = await this.capture(workspace, pane.id, true); screen = parseCodexScreen(frame);
        if (!screen.backgroundTerminals && screen.composer?.empty) break;
      }
      if (codexBoxRefusal(screen) || screen.busy || screen.pending || screen.backgroundTerminals) return false;
    }
    if (!await this.enterCommand(workspace, pane, frame, screen, '/quit')) return false;
    for (const end = Date.now() + QUIT_MS; Date.now() < end; await delay(100)) {
      const { stdout } = await this.transport.run(workspace, `${this.tmux('display-message', '-p', '-t', pane.id, '#{pane_dead}')} 2>/dev/null || echo gone`, { tag: 'codex.quit' });
      if (stdout.toString('ascii').trim() !== '0') return true;
    }
    return false;
  }
  /** The codex-linux-sandbox process groups below the pane (none off Linux, or when ps can't say). */
  private async sandboxGroups(workspace: Workspace, panePid: number): Promise<CodexSandboxGroup[]> {
    if (!(panePid > 1)) return [];
    const { stdout } = await this.transport.run(workspace, codexSandboxGroupsScript(panePid), { tag: 'codex.close.sandboxes' }).catch(() => ({ stdout: Buffer.alloc(0) }));
    return parseCodexSandboxGroups(stdout.toString('utf8'));
  }
  /** After Codex is gone: its commands' sandbox groups still running end, as Codex meant them to. */
  private async reapSandboxes(workspace: Workspace, sessionId: string, groups: CodexSandboxGroup[]) {
    const { stdout } = await this.transport.run(workspace, codexReapScript(groups), { tag: 'codex.close.reap' }).catch(() => ({ stdout: Buffer.alloc(0) }));
    const ended = stdout.toString('utf8').split('\n').filter(line => /^\d+$/.test(line)).length;
    if (ended) diagnostic.event('codex.close.reaped', { workspaceId: workspace.id, sessionId, groups: ended }, 'warn');
  }
  /** `command` typed into the idle, empty box of `frame` (pasted, seen there whole), then Enter; false (the box emptied
   * again) when it did not show there. */
  private async enterCommand(workspace: Workspace, pane: CodexPane, frame: string, screen: ReturnType<typeof parseCodexScreen>, command: string): Promise<boolean> {
    const box = screen.composer!;
    let after = await this.keyCommand(workspace, pane, frame, { top: box.span.top, footer: box.span.bottom }, [], command);
    for (let attempt = 0; attempt < 15 && parseCodexScreen(after).composer?.text.trim() !== command; attempt++) { await delay(100); after = await this.capture(workspace, pane.id, true); }
    const typed = parseCodexScreen(after).composer;
    if (typed?.text.trim() !== command) { await this.eraseBox(workspace, pane, after, command); return false; }
    await this.keyCommand(workspace, pane, after, { top: typed.span.top, footer: typed.span.bottom }, ['Enter']).catch(error => { if (!(error instanceof PermissionInputUnconfirmed)) throw error; });
    return true;
  }
  /** Running conversations of a folder with their pane PIDs (quitting). */
  async runningSessions(workspace: Workspace): Promise<(SessionInfo & { paneId: string; panePid: number })[]> {
    const location = await this.locate(workspace);
    const found = await this.survey(workspace, []);
    return found.panes.filter(pane => codexAlive(pane) && this.belongs(pane, location) && pane.sessionId).map(pane => ({ id: pane.sessionId!,
      title: t('backend.newConversation'), paneId: pane.id, panePid: pane.pid, mapping: 'exact' as const, status: this.paneState(workspace, pane, found.screens.get(pane.id)).status }));
  }
  /** The pane keys may go to (terminal takeover): Codex running there, the PID the caller verified. */
  async paneOf(workspace: Workspace, sessionId: string, pid?: number): Promise<{ id: string; pid: number }> {
    const pane = await this.livePane(workspace, sessionId);
    if (pid !== undefined && pane.pid !== pid) throw new Error('Terminal pane process changed; enable control again before sending input');
    return { id: pane.id, pid: pane.pid };
  }
  /** Whether the conversation is idle now (closing idle ones when quitting): the box shown, no turn, nothing pending, no
   * background terminal, no dialog. */
  async idle(workspace: Workspace, paneId: string): Promise<boolean> {
    const screen = parseCodexScreen(await this.capture(workspace, paneId, true));
    return !!screen.composer && !screen.busy && !screen.pending && !screen.backgroundTerminals && !screen.dialog;
  }
}

/** The newest token_count for the status row: its context, and the quota of Codex's own limit (limit_id "codex"; a
 * model's own limit, another id, keeps the one before). */
function keptSample(previous: CodexTokenSample | undefined, sample: CodexTokenSample): CodexTokenSample {
  const id = sample.rateLimits?.limit_id;
  if (id === undefined || id === null || id === 'codex' || !previous?.rateLimits) return sample;
  return { ...sample, rateLimits: previous.rateLimits };
}
/** A queue operation's stop as said to the user (queue.ts CodexQueueStopped); other errors as they are. */
function queueError(error: unknown): Error {
  if (!(error instanceof CodexQueueStopped)) return error instanceof Error ? error : new Error(String(error));
  return new Error(t(error.reason === 'screen' ? 'codexCommands.queueScreen' : error.reason === 'unread' ? 'codexCommands.queueUnread'
    : error.reason === 'questions' ? 'codexCommands.queueQuestions' : 'codexCommands.queueUnconfirmed'));
}
/** A machine as the model lists are kept by (models.ts CodexCatalogs). */
const machineKey = (workspace: Pick<Workspace, 'kind' | 'host' | 'port'>) => `${workspace.kind}|${workspace.host ?? ''}|${workspace.port ?? ''}`;
/** The model list read for a machine, with a conversation's settings file (its profile layer) or without. */
const catalogKey = (workspace: Pick<Workspace, 'kind' | 'host' | 'port'>, file?: string | null) => `${machineKey(workspace)}${file ? `\0${file}` : ''}`;
/** The session's running pane among `panes`, as keys may go to it: Codex alive there, the expected pane and process. */
function checkedPane(panes: CodexPane[], sessionId: string, expected?: { paneId: string; pid: number }): CodexPane {
  const pane = panes.find(item => item.sessionId === sessionId.toLowerCase());
  if (!pane || pane.dead) throw new Error(t('codex.noPane'));
  if (!codexAlive(pane)) throw new Error(t('codex.notCodex'));
  if (expected && (expected.paneId !== pane.id || expected.pid !== pane.pid)) throw new Error(t('controller.sessionOrTerminalChanged'));
  return pane;
}
/** A turn's end among records read (the translation's turn_duration, its hidden end of a /compact or `!` turn, an
 * interruption, an error). */
function turnEnded(records: JsonRecord[]): boolean {
  return records.some(record => (record.type === 'system' && (record.subtype === 'turn_duration' || record.codexLine === 'task_complete'))
    || record.isApiErrorMessage === true || (record.type === 'user' && JSON.stringify((record.message as { content?: unknown } | undefined)?.content ?? '').includes('[Request interrupted by user]')));
}
/** The guard of a key on rows `span` of `frame` (keyCommand), as target shell lines: those rows now (`capture`, trailing
 * blanks off) against the ones read, by digest; `refuse` when they differ. The row codexGuardGap names (Codex's usage
 * notice above the box) is blanked on both ends: the notice changing with the quota refuses no key. */
export function codexSpanGuard(capture: string, frame: string, span: { top: number; footer: number }, refuse: string): string {
  const gap = codexGuardGap(frame, span), rows = stripTerminalEscapes(frame).replace(/\n$/, '').split('\n');
  if (gap !== undefined && gap < rows.length) rows[gap] = '';
  const blank = gap === undefined ? '' : `-e '${gap + 1}s/.*//' `;
  return `lectern_digest=$(${capture} | sed -n ${blank}-e '${span.top + 1},${span.footer + 1}p' | sed 's/ *$//' | { if command -v sha256sum >/dev/null 2>&1; then sha256sum; else shasum -a 256; fi; })
[ "\${lectern_digest%% *}" = ${q(spanDigest(rows.join('\n'), span))} ] || ${refuse}`;
}
/** Esc for a stop, in one target command, only while the screen says a turn runs and no dialog is open: the busy row
 * ("• Working (3s • esc to interrupt)") or, while text streams, the hint row's "esc to interrupt" (a question's footer
 * says it too, between "|"), or Lectern's status line's run state above the hint row (Working, Waiting, Thinking: a
 * turn that goes on after a final answer shows no busy row, screen.ts CodexBusy; a dialog hides the status line). On
 * an idle box Esc would arm Codex's rewind; on a dialog it would answer it, which is the user's to do. `polls` reads
 * 20 ms apart (a turn just sent may not show yet). Prints "sent" or "idle". */
export function stopScript(tmux: (...args: string[]) => string, paneId: string, polls: number): string {
  return `lectern_try=0
while [ "$lectern_try" -lt ${polls} ]; do
  lectern_rows=$(${tmux('capture-pane', '-p', '-t', paneId)} 2>/dev/null | sed '/^[[:space:]]*$/d')
  if printf '%s\n' "$lectern_rows" | tail -n 14 | grep -q 'esc to interrupt)' || printf '%s\n' "$lectern_rows" | tail -n 1 | grep -E 'esc (twice )?to interrupt' | grep -qv '[|]' \
    || printf '%s\n' "$lectern_rows" | tail -n 4 | sed '$d' | grep -Eq '(^[[:space:]]*|· )(Working|Waiting|Thinking)( ·|[[:space:]]*$)'; then
    ${tmux('send-keys', '-t', paneId, 'Escape')}; printf sent; exit 0
  fi
  lectern_try=$((lectern_try + 1)); sleep 0.02
done
printf idle`;
}
/** Each line "<thread> <inode> <size> <end of the newest finished reply after the offset, or ->" (replyProgress). A
 * reply is a turn's end with a message, or one of the turn's answers to the user before it ends: a final answer the
 * turn goes on after (a Persistent turn sampled again, or sleeping) or an async message (send_message_to_user_async,
 * "needs the user's attention during ongoing work"); a Persistent turn may run for hours, or be stopped, past them. Not
 * the non-blocking questions request_user_input_async writes as an async final answer (`questions`): the turn works on,
 * its card is in it, its end marks it. */
export const REPLY_AWK = `NR == 1 && skip { o += length($0) + 1; next }
{ e = o + length($0) + 1
  if (index($0, "\\"type\\":\\"event_msg\\",\\"payload\\":{\\"type\\":\\"task_complete\\"") && !index($0, "\\"last_agent_message\\":null")) last = e
  else if (index($0, "\\"type\\":\\"event_msg\\",\\"payload\\":{\\"type\\":\\"item_completed\\"") && index($0, "\\"item\\":{\\"type\\":\\"AgentMessage\\"") \\
    && (index($0, "\\"phase\\":\\"final_answer\\"") || index($0, "\\"delivery\\":\\"async\\"")) && !index($0, "\\"questions\\":[{")) last = e
  o = e }
END { if (last) print last; else print "-" }`;
/** Reads each rollout's inode, byte size, and latest finished reply offset past baseline. If the file grows between the
 * initial `wc -c` and `tail | awk` so `done > size`, re-measure size so `Math.min(done, size)` never clamps a real
 * completed reply down to the stale pre-scan size. */
export const REPLY_PROGRESS = `lectern_progress() {
  f=$2
  [ -f "$f" ] || return 0
  set -- "$1" "$3" "$(ls -diL "$f" 2>/dev/null | awk '{print $1}')" "$(wc -c < "$f" | tr -d ' ')"
  done=-
  if [ "$2" -ge 0 ] && [ "$2" -lt "$4" ]; then
    if [ "$2" -gt 0 ]; then s=$(($2 - 1)); else s=0; fi
    done=$(tail -c +$((s + 1)) "$f" | LC_ALL=C awk -v o="$s" -v skip="$([ "$2" -gt 0 ] && echo 1 || echo 0)" ${q(REPLY_AWK)})
    case "$done" in (''|-|*[!0-9]*) ;; (*) if [ "$done" -gt "$4" ]; then set -- "$1" "$2" "$3" "$(wc -c < "$f" | tr -d ' ')"; fi ;; esac
  fi
  printf '%s %s %s %s\\n' "$1" "$3" "$4" "$done"
}`;
