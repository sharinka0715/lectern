import { createHash, randomUUID } from 'node:crypto';
import { credentialStampScript, parseCredentialStamp } from '../backend/account-scripts';
import { posix } from 'node:path';
import type { JsonRecord } from '../core/jsonl';
import type { Transport } from '../backend/transport';
import { boundedProbe, quoteShell as q, quoteTargetPath as expandPath } from '../backend/transport';
import { inputFrame, inputPaneMatches } from '../backend/input-frame';
import { PaneCache, paneScope } from '../backend/pane-state';
import { checkedBufferLoad } from '../backend/paste-buffer';
import type { ReadResult, SubagentRead } from '../backend';
import type { CliBackend } from '../backend/cli-backend';
import type { HistoryCursor, HistoryPage, LiveCursor } from '../backend/transcript-pages';
import type { TurnAction, TurnActionResult } from '../shared/turn-controls';
import type { NativePermissionScreen, PermissionAction } from '../shared/native-permission';
import type { CompletionItem, HistoryScan, ReplyBaselines, SessionInfo, SubagentFile, SubagentListing, TerminalFrame, TurnScan, Workspace, WorkspaceDiscovery, PaneInfo, ResumedSession } from '../shared/types';
import { agentWords, t } from '../shared/i18n';
import type { HostTool } from '../shared/host-tools';
import { type LaunchChoices, type ModelCatalog } from '../shared/model-catalog';
import { agyModelCatalog, agyModelFamily, agyModelName, agyOrchestratorSettings, agyVariant, parseAgyModelList } from './models';
import { agySkillItems } from '../shared/agy-commands';
import { agyImageMentions, agyPastedPath } from './attachments';
import { diagnostic } from '../diagnostics';
import { normalizeSessionTitle } from '../shared/session-title';
import type { SettingsFileValidation } from '../shared/conversation-settings';
import { mergeSettings, normalizeSettingsPath, readSettingsFile, settingsOverrides, settingsPathExpression, writePrivateSettings, type PrivateSettingsFile } from '../backend/conversation-settings';
import { renameReceipts, renameSavedConversation } from './rename';
import { agyLastTurn, agyScreenStatus, composerSpan, composerWhole, parseAgyBtw, parseAgyRewindMenu, type AgyBtw, type AgyComposer, parseAgyScreen, queueSpan, rewindCommandRow, rewindRowIs, type AgyMenu, type AgyScreen, type AgyTurnOnScreen } from './screen';
import { matchQueued, withdrawnInBox } from './withdraw';
import { TAIL_BYTES, byteRange, completeLines, liveLines, emptyLine, type PartialLine, decodeWindow, linesBefore, transcriptWindowScript, type AgyCursor } from './read';
import { agyActivityScript, agyStepOutputScript, agyTaskOutputScript, agyTaskStatesScript, foregroundSamples, parseStepPayloads, parseTaskStates, taskStateSamples } from './tasks';
import { DialogKeyNotSent, answerAgyDialog } from './dialog-keys';
import { PermissionInputUnconfirmed } from '../backend/native-permission-actions';
import { tmuxLiteral } from '../backend/typed-input';
import type { ActivityReadTarget } from '../core/session-activity';
import { decodeActivityFiles } from '../backend/activity-files';
import { decodeTaskOutput, type TaskOutputRead, type TaskOutputWindow } from '../backend/task-output-files';
import { AgyTopology, forkGoalClearedRecord, primeTopology, translateLines, untimed, type AgyStep, type TranscriptLine, type TranslateContext } from './transcript';
import { applyFullTranscriptRestores, applyRestores, findTruncations, fullTranscriptRestoreScript, parseRestoreRows, restorable, restoreOutputBytes, restoreScripts } from './truncation';
import { SendStarts } from './send-start';
import { parseStepTimes, stepEnd, stepEndsScript, type StepTime } from './step-times';
import { joinTurnScans } from '../backend/turn-index';
import { agyTurnIndexScript, parseAgyTurnIndex, parseAgyTurnRootStep } from './turn-index';
import { agyAncestorTailScript, agyOlderTarget, agyParentRefsScript, agyResolveSegmentsScript, agyStepAnchorScript, ancestorTipBefore, findLineInLineage, parseAgyParentRefs, parseAncestorTail, parseResolvedSegments, planAncestorTail, primeSegment, singleAgyLineage, type AgyForkParent, type AgyLineage } from './lineage';
import { agyExecutionMode, agyGatewayObservation, agyLaunchMarker, agyNativeActivity, agyStatusEncodedLimit, agyStatusLineLaunch, agyStatusObservation, decodeAgyStatus, readAgyStatusSample, type AgyStatus } from './status-line';
import { agyCompactOverride, agyObservedCompactThreshold, parseAgyAutoCompact } from '../shared/compact-threshold';
import { countsSummary } from '../core/background-work';
import { stripTerminalEscapes } from '../core/screen';
import { AGY_COMPACT_OVERRIDE, AGY_PROCESS_AGE, AGY_SESSION_PREFIX, PANE_BYPASS, PANE_CONVERSATION, PANE_CWD, PANE_EFFORT, PANE_GATEWAY, PANE_MODEL, PANE_SESSION, agyAlive, agyProcessStart, agyConversationsScript, agyPaneProbe, agyReplyProgressScript, agySubagentsScript, agyTranscriptPath,
  agyHistoryProjects, foldersExistScript, parseAgyConversations, parseAgyPanes, parseAgyReplyProgress, parseAgySubagents, type AgyConversation, type AgyLaunch, type AgyPane, type AgyReplyProgress, type AgySubagent } from './discovery';

/** How long a message waits for agy's input box to show (sendMessage). */
const BOX_WAIT_MS = 5_000;

interface AgyLocation { cwd: string; aliases: string[]; tmuxVersion: string; os: string }
/** macOS's awk reads some 15–40 times slower than mawk, gawk or Perl: there the reads scan with Perl when it is
 * installed (read.ts AGY_LINES_BEFORE_PERL). */
const slowAwk = (location: AgyLocation) => location.os === 'Darwin';
/** agy's own settings (what a conversation's settings file adds to or replaces). */
const AGY_SETTINGS = '~/.gemini/antigravity-cli/settings.json';
/** How much of a settings file the model list reads for the Orchestrator's roles. */
const SAVED_LIMIT = 256 * 1024;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Text compared with what agy shows: no whitespace (the box wraps and indents rows). */
const squash = (text: string) => text.replace(/\s+/gu, '');

/** The terminal view: the pane's visible rows, with colours, as the poll captured them. */
function frame(pane: AgyPane, capture: string): TerminalFrame {
  const rows = capture.replace(/\n$/, '').split('\n');
  return { paneId: pane.id, ansi: rows.slice(-pane.height).join('\n'), cols: pane.width, rows: pane.height, cursorX: pane.cursorX, cursorY: pane.cursorY, cursorVisible: pane.cursorVisible };
}
/** `display`: the pane's visible rows as plain text, for the read-only terminal view only (the Claude Code
 * screen readers get empty screens for agy sessions). */
export interface AgyRead { screen: AgyScreen; lastTurn?: AgyTurnOnScreen; status?: AgyStatus; conversationId?: string; display?: string;
  /** How Lectern started the running agy (pane options): model, effort, full access, enterprise model gateway. */
  launch?: AgyLaunch }

/** A subagent as the subagent panel lists it (core/subagent-status.ts): idle or killed has finished; a killed one was stopped. */
export function subagentFile(row: AgySubagent): SubagentFile {
  return { agentId: row.id, ...(row.agentName && { agentType: row.agentName }), finished: row.killed || row.status === 'CASCADE_RUN_STATUS_IDLE', isBuiltIn: false,
    ...(row.killed && { stoppedByUser: true }), ...(row.updatedAt && { modifiedAt: row.updatedAt, metaModifiedAt: row.updatedAt }) };
}

/** A turn's end record read before its step's end was in agy's database (AgyBackend.settleEnds), since when (ms). */
/** The largest older page read at once (its transfer limit is 17 MiB). */
const MAX_OLDER_PAGE = 16 * 1024 * 1024;
interface Unended { record: JsonRecord; step: Pick<AgyStep, 'step_index' | 'created_at'>; since: number }
const UNENDED_MAX = 16, UNENDED_MS = 60_000;
/** A running conversation's /rename: how long after agy's receipt its index may still lack the title (renameSession). */
const RENAME_INDEX_MS = 3_000;
/** agy's feedback survey (screen.ts readSurvey): 0 pressed at most this often for one showing of it, this far apart. */
const SURVEY_TRIES = 2, SURVEY_RETRY_MS = 5_000;

/** Where the conversations agy named for Lectern's ids (AgyBackend.aliases) are kept across restarts
 * (ConversationSettingsStore): a closed new chat is still its tab's, its sidebar row's and its title's. */
export interface AgyConversationMemory {
  agyConversations(): Iterable<readonly [string, string]>;
  saveAgyConversation(sessionId: string, conversation: string | undefined): Promise<void>;
  /** The settings file kept for a conversation (ConversationSettingsStore; undefined: none kept), and keeping one
   * (`inherit`: only where none is kept yet). */
  settingsFile?(workspace: Workspace, sessionId: string): string | null | undefined;
  saveSettingsFile?(workspace: Workspace, sessionId: string, file: string | null, inherit?: boolean): Promise<void>;
  agyLaunch?(workspace: Workspace, sessionId: string): LaunchChoices | undefined;
  inherit?(workspace: Workspace, from: string, to: string): Promise<void>;
}

/** Antigravity CLI's folders (Workspace.agent 'agy'): Backend hands them here, the CLI backend of agy (backend/cli-backend.ts). */
export class AgyBackend implements CliBackend {
  private readonly locations = new Map<string, AgyLocation>();
  /** A new chat's own id (the pane's) → the conversation agy named once the first message went out. */
  private readonly aliases = new Map<string, string>();
  /** Panes Lectern is rewinding (until when): a new conversation id there is the rewind's, not a /clear. */
  private readonly rewinding = new PaneCache<number>();
  /** Ids of new chats this app started (they name no conversation by themselves). */
  private readonly provisional = new Set<string>();
  /** Model ids → the names agy reports them by (its model lists as read): what a `/model <id>` switch is confirmed by. */
  private readonly modelNames = new Map<string, string>();
  /** Each machine's model list as last read (Lectern reads one list per machine), signed in (none through an enterprise
   * model gateway): the variant a launch's model and effort name (launch). */
  private readonly variantLists = new Map<string, { id: string; label: string }[]>();
  private machine(workspace: Workspace) { return JSON.stringify([workspace.kind, workspace.kind === 'ssh' ? workspace.host : null, workspace.kind === 'ssh' ? workspace.port ?? null : null]); }
  /** `commands`: commands running in the foreground as of the read (tool_use id → command line; readSession). */
  /** `unended`: turn end records read before agy's database had the step's end, asked for again (settleEnds). */
  private readonly reads = new Map<string, { inode: string; offset: number; missing?: boolean; pending: PartialLine; conversation: string; lineage?: AgyLineage; topology: AgyTopology; commands?: Map<string, string>;
    unended?: Unended[]; goalBefore?: string }>();
  /** Resolved fork lineages (`parent_references` -> ordered ancestor segments), keyed by workspaceId:conversation. */
  private readonly lineages = new Map<string, AgyLineage>();
  /** When reply steps ended, as agy's database said in reads so far (step-times.ts), by conversation and step index: a
   * finished step's time does not change, and a later read whose query fails still has it. */
  private readonly stepTimes = new Map<string, Map<number, StepTime>>();
  /** Each conversation's reply progress as last read, with the index time it was read at (replyProgress). */
  private readonly progress = new Map<string, { updatedAt?: string; value: AgyReplyProgress }>();
  /** Subagents each session's transcript says it launched (their ids, from invoke_subagent's result): readable before
   * agy's index lists them, which it does a moment later. */
  private readonly launched = new Map<string, Set<string>>();
  /** Each session's last subagent listing: its revision changes with the rows; `ids` may be read (readSubagent). */
  private readonly subagentLists = new Map<string, { fingerprint: string; revision: number; ids: Set<string> }>();
  /** Each pane's feedback survey while it shows: when 0 last went to it and how often (dismissSurvey). */
  private readonly surveys = new PaneCache<{ at: number; tries: number }>();
  private readonly surveyKeys = new Map<string, Promise<boolean>>();
  /** Messages sent until their replies show (send-start.ts): at work meanwhile. */
  private readonly starts = new SendStarts();
  /** Messages Lectern sent while a reply ran (agy queued them), by pane and its process, oldest first: the text "Back
   * to the box" returns (agy's queue rows show only first lines). The latest QUEUED_KEPT. */
  private readonly queuedSent = new PaneCache<string[]>();
  /** Dynamically observed auto-compact thresholds (`total_input_tokens / used_percentage` on agy >= 1.5.30),
   * keyed by target + normalized model name, so 0% new chats and 100%-clamped samples reuse the measured limit. */
  private readonly compactThresholds = new Map<string, number>();
  /** Custom AGY_CLI_AUTO_COMPACT_OVERRIDE from Settings → Session (empty = leave to agy / shell env). */
  private compactOverride = '';
  setCompactThreshold(value: string): void { this.compactOverride = parseAgyAutoCompact(value) ?? ''; }
  constructor(private readonly transport: Transport, private readonly tmux: (...args: string[]) => string,
    private readonly socket?: string, private readonly command = 'agy',
    /** Refuses with what to install when the machine lacks tmux or agy (Backend.requireTools). */
    private readonly requireTools: (workspace: Workspace, needs: readonly HostTool[]) => Promise<void> = async () => {},
    private readonly memory?: AgyConversationMemory) {
    for (const [session, conversation] of memory?.agyConversations() ?? [])
      if (UUID.test(session) && UUID.test(conversation)) this.aliases.set(session.toLowerCase(), conversation.toLowerCase());
  }

  private key(workspace: Workspace, sessionId: string) { return `${workspace.id}:${sessionId}`; }
  /** The conversation a session id names from now on (undefined: its own), kept for
   * the next start: without it a closed new chat's tab would name no conversation then (its title 「新对话」, its
   * transcript empty) while the sidebar listed the conversation under agy's id. */
  private alias(sessionId: string, conversation: string | undefined) {
    if (conversation === sessionId) conversation = undefined;
    if (this.aliases.get(sessionId) === conversation) return;
    if (conversation) this.aliases.set(sessionId, conversation);
    else this.aliases.delete(sessionId);
    this.memory?.saveAgyConversation(sessionId, conversation)
      .catch(error => diagnostic.event('agy.alias.save_failed', { sessionId, error: String(error) }, 'warn'));
  }

  private async locate(workspace: Workspace): Promise<AgyLocation> {
    const signature = `${workspace.kind}|${workspace.host ?? ''}|${workspace.port ?? ''}|${workspace.cwd}`;
    const cached = this.locations.get(signature);
    if (cached) return cached;
    const script = `cd ${expandPath(workspace.cwd)} || exit 1\nprintf '%s\\0%s\\0%s\\0%s\\0' "$(pwd -P)" "$PWD" "$(tmux -V 2>/dev/null)" "$(uname -s)"`;
    const { stdout } = await this.transport.run(workspace, script, { tag: 'agy.locate' });
    const [cwd, logical, tmuxVersion, os] = stdout.toString('utf8').split('\0');
    if (!cwd?.startsWith('/')) throw new Error('Could not resolve the folder on the target');
    const location = { cwd, aliases: [...new Set([cwd, logical].filter(Boolean))], tmuxVersion: tmuxVersion ?? '', os: os ?? '' };
    this.locations.set(signature, location);
    return location;
  }
  invalidateWorkspace(workspaceId: string) {
    for (const key of [...this.reads.keys()]) if (key.startsWith(`${workspaceId}:`)) this.reads.delete(key);
    for (const map of [this.subagentLists, this.launched]) {
      for (const key of map.keys()) if (key.startsWith(`${workspaceId}:`)) map.delete(key);
    }
    for (const key of [...this.lineages.keys()]) if (key.startsWith(`${workspaceId}:`)) this.lineages.delete(key);
    this.locations.clear();
  }
  resetRead(workspaceId: string, sessionId: string) {
    const key = `${workspaceId}:${sessionId}`;
    this.reads.delete(key);
    this.subagentLists.delete(key);
    this.launched.delete(key);
    for (const read of this.reads.keys()) if (read.startsWith(`${key}:agent:`)) this.reads.delete(read);
  }

  /** The conversation a session id names: itself, or the one a new chat became. */
  conversationOf(sessionId: string, pane?: AgyPane): string | undefined {
    return pane?.conversationId ?? this.aliases.get(sessionId) ?? (this.provisional.has(sessionId) ? undefined : sessionId);
  }
  private async panes(workspace: Workspace): Promise<AgyPane[]> {
    const { stdout } = await this.transport.run(workspace, agyPaneProbe(this.tmux), { tag: 'agy.panes' });
    return parseAgyPanes(stdout.toString('utf8'));
  }
  private belongs(pane: AgyPane, location: AgyLocation) { return location.aliases.includes(pane.boundCwd ?? pane.cwd); }
  /** `baselines`: where the sidebar last saw each conversation (sidebar-receipts.ts), for its unread markers. */
  async discover(workspace: Workspace, baselines?: ReplyBaselines): Promise<WorkspaceDiscovery> {
    const location = await this.locate(workspace);
    const { panes: all, index } = await this.panesAndIndex(workspace, 'agy.discover');
    const panes = all.filter(pane => this.belongs(pane, location));
    const rows = new Map((index ?? []).map(row => [row.id, row]));
    const states = await this.paneStates(workspace, panes.filter(agyAlive));
    const sessions: SessionInfo[] = [], listed = new Set<string>();
    for (const pane of panes) {
      const sessionId = pane.sessionId ?? pane.conversationId;
      if (!sessionId || listed.has(sessionId)) continue;
      const conversation = this.conversationOf(sessionId, pane);
      if (conversation && conversation !== sessionId) this.alias(sessionId, conversation);
      const row = conversation ? rows.get(conversation) : undefined;
      listed.add(sessionId);
      if (conversation) listed.add(conversation);
      sessions.push({ id: sessionId, title: row?.title || row?.preview || t('backend.newConversation'), titleSource: row?.title ? 'ai' : row?.preview ? 'prompt' : undefined,
        ...(conversation && { path: `agy:${conversation}` }), ...(row?.updatedAt && { updatedAt: row.updatedAt }),
        paneId: pane.id, mapping: 'exact', ...(agyAlive(pane) ? { status: 'unknown', ...states.get(pane.id) } : { status: 'history' }) });
    }
    // Saved conversations of this folder; one a new chat became stays under the chat's id.
    const owner = new Map([...this.aliases].map(([session, conversation]) => [conversation, session]));
    // A folder whose saved conversations are not scanned (historyScan: false) lists only what runs or Lectern
    // started this run; their titles still come from the index.
    for (const row of index ?? []) {
      if (!row.folders.some(folder => location.aliases.includes(folder))) continue;
      if (workspace.historyScan === false && !owner.has(row.id)) continue;
      const id = owner.get(row.id) ?? row.id;
      if (listed.has(id) || listed.has(row.id)) continue;
      listed.add(id);
      sessions.push({ id, title: row.title || row.preview || t('backend.newConversation'), titleSource: row.title ? 'ai' : 'prompt',
        path: `agy:${row.id}`, ...(row.updatedAt && { updatedAt: row.updatedAt }), mapping: 'unbound', status: 'history' });
    }
    await this.replyProgress(workspace, sessions, rows, baselines);
    const paneInfos: PaneInfo[] = panes.map(pane => ({ id: pane.id, sessionName: pane.sessionName, cwd: pane.cwd, command: pane.command,
      title: '', ...(pane.sessionId && { sessionId: pane.sessionId }), managed: true, active: agyAlive(pane) }));
    diagnostic.event('agy.discovered', { workspaceId: workspace.id, panes: panes.length, sessions: sessions.length, indexed: index ? index.length : 'unavailable' });
    return { workspace, sessions, panes: paneInfos, ...(!index && { diagnostic: t('agy.indexUnavailable') }) };
  }
  /** The tmux panes and agy's conversation index (undefined: unreadable), in one command. */
  private async panesAndIndex(workspace: Workspace, tag: string): Promise<{ panes: AgyPane[]; index: ReturnType<typeof parseAgyConversations> }> {
    const separator = `__LECTERN_AGY_${randomUUID()}__`;
    const { stdout } = await this.transport.run(workspace, `${agyPaneProbe(this.tmux)}\nprintf '%s' ${q(separator)}\n${agyConversationsScript()}`,
      { tag, maxBytes: 16 * 1024 * 1024 });
    const text = stdout.toString('utf8'), at = text.indexOf(separator);
    if (at < 0) throw new Error('Incomplete agy discovery');
    return { panes: parseAgyPanes(text.slice(0, at)), index: parseAgyConversations(text.slice(at + separator.length)) };
  }
  /**
   * Each listed conversation's `replyProgress`, as Claude Code's discovery gives it: the transcript's inode and size
   * and, past the position the sidebar last saw, the end of the newest finished reply. Read again only for a
   * conversation agy's index says changed (or one it does not list yet), at most 64 a time.
   */
  private async replyProgress(workspace: Workspace, sessions: SessionInfo[], rows: Map<string, AgyConversation>, baselines?: ReplyBaselines) {
    const entries = sessions.flatMap(session => session.path?.startsWith('agy:') ? [{ session, conversation: session.path.slice(4) }] : []);
    const cacheKey = (conversation: string) => `${workspace.id}:${conversation}`;
    const stale = entries.filter(({ session, conversation }) => {
      const cached = this.progress.get(cacheKey(conversation)), updatedAt = rows.get(conversation)?.updatedAt;
      const baseline = baselines?.[session.id];
      return !cached || !updatedAt || cached.updatedAt !== updatedAt || !!session.paneId
        || (baseline?.inode === cached.value.inode && baseline.offset > cached.value.size);
    }).slice(0, 64);
    if (stale.length) {
      try {
        const { stdout } = await this.transport.run(workspace, agyReplyProgressScript(stale.map(({ session, conversation }) =>
          ({ conversation, after: baselines?.[session.id]?.offset }))), { tag: 'agy.reply_progress', maxBytes: 1024 * 1024 });
        const read = parseAgyReplyProgress(stdout.toString('utf8'));
        for (const { session, conversation } of stale) {
          const value = read.get(conversation);
          const baseline = baselines?.[session.id];
          // A reply found past a position in another file (replaced since) says nothing about this one.
          if (value && baseline && baseline.inode !== value.inode) delete value.completedThrough;
          if (value) this.progress.set(cacheKey(conversation), { updatedAt: rows.get(conversation)?.updatedAt, value });
        }
        while (this.progress.size > 4096) this.progress.delete(this.progress.keys().next().value!);
      } catch (error) { diagnostic.event('agy.reply_progress.failed', { workspaceId: workspace.id, error: String(error) }, 'warn'); }
    }
    for (const { session, conversation } of entries) {
      const value = this.progress.get(cacheKey(conversation))?.value, baseline = baselines?.[session.id];
      if (!value) continue;
      session.replyProgress = { inode: value.inode, offset: value.size, ...(baseline?.inode === value.inode && baseline.offset > value.size && { reset: true }),
        ...(baseline?.inode === value.inode && value.completedThrough !== undefined && { completedThrough: value.completedThrough }) };
    }
  }
  /** The sidebar state of running panes: their screens (a dialog waits, the spinner row works), as in the chat. */
  /** Each pane's state by its screen, with the background work agy lists under its box (`background`, as Claude Code's
   * discovery gives it: the sidebar shows it for a conversation not open). */
  private async paneStates(workspace: Workspace, panes: AgyPane[]): Promise<Map<string, Pick<SessionInfo, 'status' | 'background'>>> {
    const states = new Map<string, Pick<SessionInfo, 'status' | 'background'>>();
    if (!panes.length) return states;
    const separator = `__LECTERN_AGY_${randomUUID()}__`;
    const script = panes.map(pane => `${this.tmux('capture-pane', '-p', '-J', '-t', pane.id)} 2>/dev/null; printf '%s' ${q(separator)}`).join('\n');
    const { stdout } = await this.transport.run(workspace, script, { tag: 'agy.states' }).catch(() => ({ stdout: Buffer.alloc(0) }));
    stdout.toString('utf8').split(separator).forEach((screen, index) => {
      if (!panes[index] || !screen.trim()) return;
      const parsed = parseAgyScreen(screen), status = agyScreenStatus(parsed);
      const background = status === 'idle' ? countsSummary({ shells: parsed.tasks ?? 0, agents: parsed.subagents ?? 0, monitors: 0, workflows: 0 }) : undefined;
      states.set(panes[index].id, { status, ...(background && { background }) });
    });
    return states;
  }
  /** `file`: the conversation's own settings file, kept for it (its resumes start with it again, as Claude Code's do).
   * `bypass`: with agy's --dangerously-skip-permissions, as resumeSession's. */
  async createSession(workspace: Workspace, launch?: { id: string }, choices: LaunchChoices = {}, file: string | null = null, bypass = false): Promise<SessionInfo> {
    const id = launch?.id && UUID.test(launch.id) ? launch.id.toLowerCase() : randomUUID();
    this.provisional.add(id);
    const session = await this.launch(workspace, id, undefined, undefined, choices, bypass, file);
    await this.memory?.saveSettingsFile?.(workspace, id, normalizeSettingsPath(file));
    return session;
  }
  /** A conversation the pane's agy moved to (/clear, /fork) runs with the settings file and launch choices the process started with. */
  private async inheritSettings(workspace: Workspace, from: string, to: string) {
    if (from === to) return;
    if (this.memory?.inherit) {
      await this.memory.inherit(workspace, from, to)
        .catch(error => diagnostic.event('agy.settings.inherit_failed', { workspaceId: workspace.id, error: String(error) }, 'warn'));
      return;
    }
    const file = this.memory?.settingsFile?.(workspace, from);
    if (file === undefined) return;
    await this.memory?.saveSettingsFile?.(workspace, to, file, true)
      .catch(error => diagnostic.event('agy.settings.inherit_failed', { workspaceId: workspace.id, error: String(error) }, 'warn'));
  }
  /** `bypass`: agy's --dangerously-skip-permissions (no consent dialog; tools then run without asking). `choices`: the
   * model and effort (through an enterprise model gateway, what the conversation ran with). */
  async resumeSession(workspace: Workspace, sessionId: string, bypass = false, file: string | null = null, choices: LaunchChoices = {}): Promise<ResumedSession> {
    const existing = (await this.discover(workspace)).sessions.find(session => session.id === sessionId);
    if (existing?.paneId && existing.status !== 'history') return existing;
    const conversation = this.conversationOf(sessionId);
    if (!conversation) throw new Error('Cannot resume a missing transcript');
    return this.launch(workspace, sessionId, conversation, existing?.title, choices, bypass, file);
  }
  /**
   * Through an enterprise model gateway agy can't change the effort mid-conversation: quit agy in its pane and resume
   * the same conversation with the new `--effort` (and the model, full access and settings file it ran with). Only
   * while it is idle: no reply, nothing queued, the box empty, no dialog and no subagent at work.
   */
  async relaunch(workspace: Workspace, sessionId: string, expected: { paneId: string; pid: number }, choices: LaunchChoices, bypass: boolean, file: string | null): Promise<SessionInfo> {
    return diagnostic.operation('agy.relaunch', { workspaceId: workspace.id, sessionId, effort: choices.effort }, async () => {
      const pane = await this.livePane(workspace, sessionId, expected);
      const conversation = this.conversationOf(sessionId, pane);
      if (!conversation) throw new Error(t('agy.relaunchFirstMessage'));
      const screen = await this.boxScreen(workspace, sessionId, pane);
      // Restarting ends agy's background commands (it kills them on exit) and subagents.
      if (!screen.composer?.empty || screen.busy || screen.dialog || screen.queued.length || screen.tasks || screen.subagents) throw new Error(t('agy.relaunchBusy'));
      const { stdout } = await this.transport.run(workspace, agySubagentsScript(conversation), { tag: 'agy.relaunch.subagents', maxBytes: 4 * 1024 * 1024 });
      if (parseAgySubagents(stdout.toString('utf8'))?.some(row => !subagentFile(row).finished)) throw new Error(t('agy.relaunchBusy'));
      await this.livePane(workspace, sessionId, expected);
      await this.transport.run(workspace, this.tmux('kill-pane', '-t', pane.id), { tag: 'agy.relaunch.close' });
      // The old process lets go of the conversation before the new one opens it.
      for (let attempt = 0; attempt < 50; attempt++) {
        const { stdout: alive } = await this.transport.run(workspace, `kill -0 ${pane.pid} 2>/dev/null && printf 1 || printf 0`, { tag: 'agy.relaunch.exit' });
        if (alive.toString('ascii').trim() !== '1') break;
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      // The transcript read goes on where it was: the same conversation's file.
      return this.launch(workspace, sessionId, conversation, undefined, choices, bypass, file);
    });
  }
  /** `file`: the conversation's own settings file (conversation settings), merged with Lectern's status line into a
   * private file for this launch only; agy has read it once its box shows. */
  private async launch(workspace: Workspace, sessionId: string, conversation?: string, title?: string, choices: LaunchChoices = {}, bypass = false,
    file: string | null = null, mode?: 'auto' | 'accept-edits' | 'plan'): Promise<SessionInfo> {
    return diagnostic.operation('agy.launch', { workspaceId: workspace.id, sessionId, action: conversation ? 'resume' : 'create' }, async () => {
      await this.requireTools(workspace, ['tmux', 'agy']);
      const location = await this.locate(workspace);
      const nonce = randomUUID().replace(/-/g, '');
      const { register, settings } = agyStatusLineLaunch(nonce, location.tmuxVersion);
      const custom = normalizeSettingsPath(file);
      const model = choices.model && choices.model !== 'default' ? choices.model : undefined;
      // Signed in (Google account, ADC), the chosen model and level go as this launch's `model` setting, the variant's
      // name: agy 1.5.30 refuses --model and --effort while it starts ("failed to apply model override", its models not
      // read yet), and on a Google account then runs the saved default. Through a gateway the names carry no level: flags.
      const variant = model ? agyVariant(this.variantLists.get(this.machine(workspace)) ?? [], model, choices.effort) : undefined;
      const own = variant ? JSON.stringify({ ...JSON.parse(settings), model: variant.label }) : settings;
      let staged: PrivateSettingsFile | undefined;
      if (custom) {
        try { staged = await writePrivateSettings(this.transport, workspace, mergeSettings(await readSettingsFile(this.transport, workspace, custom), JSON.parse(own))); }
        catch (error) { throw new Error(t('conversationSettings.launchFile', { file: custom, reason: error instanceof Error ? error.message : t('conversationSettings.unreadable') })); }
      }
      try {
        const argv = [this.command, '--settings', staged?.path ?? own, ...(conversation ? [`--conversation=${conversation}`] : []),
          ...(model && !variant ? ['--model', model] : []), ...(choices.effort && !variant ? ['--effort', choices.effort] : []),
          ...(mode ? ['--mode', mode] : []), ...(bypass ? ['--dangerously-skip-permissions'] : [])];
        // exec: when agy exits the pane goes with it, never back to an interactive shell. Before that the pane notes
        // whether its environment, which agy gets, names an enterprise model gateway.
        const gateway = `case "\${AGY_LLM_GATEWAY_URL:-}" in ('') ;; (*) tmux set-option -p -t "$TMUX_PANE" ${PANE_GATEWAY} 1 ;; esac`;
        const compact = this.compactOverride ? `AGY_CLI_AUTO_COMPACT_OVERRIDE=${q(this.compactOverride)}; export AGY_CLI_AUTO_COMPACT_OVERRIDE; ` : '';
        // The pane's PATH is the tmux server's own: it sets the one Lectern's commands use (where agy is, transport.ts).
        const shell = `${this.transport.environment(workspace)}${compact}${register}; ${gateway}; exec ${argv.map(q).join(' ')}`;
        const name = `${AGY_SESSION_PREFIX}${sessionId.slice(0, 8)}-${randomUUID().slice(0, 6)}`;
        const options = [[PANE_SESSION, sessionId], [PANE_CWD, location.cwd], ...(conversation ? [[PANE_CONVERSATION, conversation]] : []),
          ...(model ? [[PANE_MODEL, model]] : []), ...(choices.effort ? [[PANE_EFFORT, choices.effort]] : []), ...(bypass ? [[PANE_BYPASS, '1']] : [])]
          .flatMap(([option, value]) => [';', 'set-option', '-p', '-t', `${name}:`, option, value]);
        const { stdout } = await this.transport.run(workspace, this.tmux('new-session', '-d', '-P', '-F', '#{pane_id}', '-x', '120', '-y', '40', '-s', name,
          '-c', location.cwd, `sh -c ${q(shell)}`, ...options), { tag: 'agy.launch' });
        const paneId = stdout.toString('utf8').trim().split('\n')[0];
        if (!/^%\d+$/.test(paneId)) throw new Error(t('agy.startFailed', { reason: 'tmux' }));
        if (conversation && conversation !== sessionId) this.alias(sessionId, conversation);
        await this.waitForStartup(workspace, paneId);
        if (variant) await this.confirmVariant(workspace, sessionId, paneId, variant);
        diagnostic.event('agy.launch.bound', { workspaceId: workspace.id, sessionId, paneId, conversation, settingsFile: !!custom });
        return { id: sessionId, title: title ?? t('backend.newConversation'), ...(conversation && { path: `agy:${conversation}` }), paneId, mapping: 'exact', status: 'idle' };
      } finally { await staged?.remove().catch(() => {}); }
    });
  }
  /** The settings Lectern gives agy (its status line), as the conversation settings compare a file with. */
  private lecternSettings(location: AgyLocation): Record<string, unknown> {
    return JSON.parse(agyStatusLineLaunch('0'.repeat(32), location.tmuxVersion).settings) as Record<string, unknown>;
  }
  /** A conversation's settings file: readable JSON, and (`launch`) what Lectern's own settings replace in it or in
   * agy's settings.json (the status line). */
  async inspectSettings(workspace: Workspace, file: string | null, launch = false): Promise<SettingsFileValidation> {
    try {
      const settingsFile = normalizeSettingsPath(file);
      if (!settingsFile && !launch) return { settingsFile: null, overrides: [] };
      const location = await this.locate(workspace);
      const custom = settingsFile ? await readSettingsFile(this.transport, workspace, settingsFile) : undefined;
      const own = launch ? await readSettingsFile(this.transport, workspace, AGY_SETTINGS).then(settings => [{ file: AGY_SETTINGS, settings }], () => []) : [];
      return { settingsFile, overrides: settingsOverrides([...own, ...(settingsFile && custom ? [{ file: settingsFile, settings: custom }] : [])], this.lecternSettings(location)) };
    } catch (error) {
      return { settingsFile: null, overrides: [], error: error instanceof Error ? error.message : t('conversationSettings.unreadable') };
    }
  }
  /** As inspectSettings, then agy's own check: it refuses unknown keys and bad values before it does anything else. */
  async validateSettings(workspace: Workspace, file: string | null): Promise<{ validation: SettingsFileValidation; catalog?: ModelCatalog }> {
    const validation = await this.inspectSettings(workspace, file);
    if (validation.error || !validation.settingsFile) return { validation, ...(!validation.error && { catalog: await this.modelCatalog(workspace) }) };
    await this.requireTools(workspace, ['agy']);
    const { stdout } = await this.transport.run(workspace, `${q(this.command)} --settings ${settingsPathExpression(validation.settingsFile)} changelog >/dev/null 2>"\${TMPDIR:-/tmp}/lectern-agy-check.$$" && printf ok || { head -c 2000 "\${TMPDIR:-/tmp}/lectern-agy-check.$$"; }
rm -f "\${TMPDIR:-/tmp}/lectern-agy-check.$$"`, { tag: 'agy.settings.check', privateContent: true, timeoutMs: 30_000, maxBytes: 4096 });
    const reply = stdout.toString('utf8').trim();
    if (reply === 'ok') return { validation, catalog: await this.modelCatalog(workspace, validation.settingsFile) };
    const message = reply.replace(/^Error:\s*/, '').split('\n')[0] || t('conversationSettings.cliFailed', agentWords('agy'));
    return { validation: { ...validation, issues: [{ file: validation.settingsFile, path: '', message }] } };
  }
  /** Until agy shows its input box or a startup dialog (folder trust); the pane gone is a failed start. */
  private async waitForStartup(workspace: Workspace, paneId: string) {
    for (let attempt = 0; attempt < 150; attempt++) {
      const { stdout } = await this.transport.run(workspace, `${this.tmux('display-message', '-p', '-t', paneId, '#{pane_dead}|#{pane_current_command}')} 2>/dev/null || echo gone
printf '\\0'
${this.tmux('capture-pane', '-p', '-t', paneId)} 2>/dev/null`, { tag: 'agy.startup' });
      const [state, screen = ''] = stdout.toString('utf8').split('\0');
      if (state.trim() === 'gone' || state.startsWith('1|')) throw new Error(t('agy.startFailed', { reason: screen.trim().split('\n').slice(-3).join(' ') || 'exited' }));
      const parsed = parseAgyScreen(screen);
      if (parsed.composer || parsed.dialog) return;
      await new Promise(resolve => setTimeout(resolve, 200));
    }
    throw new Error(t('agy.startFailed', { reason: 'timeout' }));
  }
  /** A launch that named a variant as its `model` setting: agy reports the model it runs with its first frames. Another
   * one (a sign-in that did not take the setting) is switched with `/model <variant id>`, model and level in one step,
   * before anything is sent and confirmed by the status line (switchSetting); none reported in 3 s is left as it is,
   * and a refused switch too: the conversation shows what agy runs (its status line). */
  private async confirmVariant(workspace: Workspace, sessionId: string, paneId: string, variant: { id: string; label: string }) {
    let reported: string | undefined;
    for (let attempt = 0; attempt < 15 && !reported; attempt++) {
      if (attempt) await new Promise(resolve => setTimeout(resolve, 200));
      const { stdout } = await this.transport.run(workspace, readAgyStatusSample(paneId, this.socket), { tag: 'agy.launch.model' });
      reported = decodeAgyStatus(stdout.toString('ascii').replace(/\0$/, ''))?.modelName;
    }
    diagnostic.event('agy.launch.variant', { workspaceId: workspace.id, sessionId, reported: !!reported, taken: reported === variant.label });
    if (reported && reported !== variant.label) await this.switchSetting(workspace, sessionId, undefined, 'model', variant.id, variant.label)
      .catch(error => diagnostic.event('agy.launch.variant_failed', { workspaceId: workspace.id, sessionId, error: String(error) }, 'warn'));
  }
  /** One target command: the panes, the session's status sample and screen, the tails of running background tasks'
   * logs (`extra` before them), and the transcript from the cursor (with step times and, for `steps`, the foreground
   * commands' output so far from agy's database). */
  private pollScript(sessionId: string, conversation: string | undefined, cursor: AgyCursor | undefined, separator: string, subagents = false, partial = 0,
    extra = '', targets: ActivityReadTarget[] = [], steps: number[] = [], unended: number[] = [], perl = false, checkParentRefs = false): string {
    const activity = conversation && targets.length ? agyActivityScript(conversation, targets) : '';
    const outputs = conversation && steps.length ? agyStepOutputScript(conversation, steps) : '';
    const taskStates = conversation && targets.length ? agyTaskStatesScript(conversation, targets) : '';
    const show = (option: string) => `${this.tmux('show-options', '-pqv', '-t')} "$p" ${option} 2>/dev/null`;
    return `${credentialStampScript('agy')}
printf '\\0'
lectern_panes=$(${agyPaneProbe(this.tmux)})
printf '%s\\0' "$lectern_panes"
p=$(printf '%s\\n' "$lectern_panes" | awk -F '[|]~lectern~[|]' -v s=${q(sessionId)} 'tolower($7) == s {print $1; exit}')
if [ -n "$p" ]; then
  marker=$(${show(agyLaunchMarker)} | head -c 128); nonce=\${marker%%,*}
  case "$nonce" in (*[!0-9a-f]*|'') ;; (*) [ "\${#nonce}" -eq 32 ] && { printf '%s,' "$marker"; ${show('"@lectern_agy_status_$nonce"')} | head -c ${agyStatusEncodedLimit + 9}; } ;; esac
fi
printf '\\0'
if [ -n "$p" ]; then ${this.tmux('capture-pane', '-p', '-e', '-J', '-S', '-150', '-t')} "$p" 2>/dev/null; fi
printf '\\0'
${AGY_PROCESS_AGE}
printf '\\0'
${AGY_COMPACT_OVERRIDE}
printf '\\0'
${subagents && conversation ? agySubagentsScript(conversation) : ':'}
printf '\\0'
${checkParentRefs && conversation ? agyParentRefsScript(conversation) : ':'}
${extra ? `printf '%s' ${q(extra)}
${activity || ':'}
printf '%s' ${q(extra)}
if [ -n "$p" ]; then
${outputs || ':'}
fi
printf '%s' ${q(extra)}
${taskStates || ':'}` : ''}
printf '%s' ${q(separator)}
${conversation ? transcriptWindowScript(agyTranscriptPath(conversation), cursor, undefined, undefined, undefined,
  { conversation, ...(cursor && { from: cursor.offset - partial }), steps: unended }, perl) : "printf 'missing\\n'"}`;
  }
  /** `listSubagents`: also the subagents the conversation launched (their own conversations in agy's index).
   * `activityTargets`: background tasks whose logs to sample (SessionActivityStore.targets). */
  async readSession(workspace: Workspace, sessionId: string, again = true, listSubagents = false, activityTargets: ActivityReadTarget[] = [], signal?: AbortSignal): Promise<ReadResult> {
    return diagnostic.operation('agy.read', { workspaceId: workspace.id, sessionId }, async () => {
    const location = await this.locate(workspace);
    signal?.throwIfAborted();
    const key = this.key(workspace, sessionId);
    const conversation = this.conversationOf(sessionId);
    let state = this.reads.get(key);
    if (state && state.conversation !== conversation) state = undefined;
    const separator = `__LECTERN_AGY_${randomUUID()}__`, extra = `__LECTERN_AGY_PART_${randomUUID()}__`;
    // Commands the last read saw running in the foreground: their output so far, from agy's own database (tasks.ts).
    const running = [...state?.commands ?? []].flatMap(([toolId, command]) => {
      const step = state!.topology.stepOf(toolId);
      return step === undefined ? [] : [{ toolId, step, command }];
    });
    const perl = slowAwk(location);
    const checkParentRefs = !!conversation && !state && !this.lineages.has(this.key(workspace, conversation));
    const { stdout } = await this.transport.run(workspace, this.pollScript(sessionId, conversation, state?.missing ? undefined : state, separator, listSubagents, state?.pending.length,
      extra, activityTargets, running.map(item => item.step), state?.unended?.map(item => item.step.step_index), perl, checkParentRefs), { tag: 'agy.poll', maxBytes: 20 * 1024 * 1024 });
    signal?.throwIfAborted();
    const at = stdout.indexOf(separator);
    if (at < 0) throw new Error('Incomplete agy poll response');
    const [main = '', activityFrame = '', outputRows = '', taskStateRows = ''] = stdout.subarray(0, at).toString('utf8').split(extra);
    const [stampText = '', paneText = '', statusFrame = '', capture = '', age = '', compactOverride = '', subagentRows, parentRefRows] = main.split('\0');
    const accountStamp = parseCredentialStamp(stampText);
    const pane = parseAgyPanes(paneText).find(item => item.sessionId === sessionId.toLowerCase());
    const live = !!pane && agyAlive(pane);
    const status = live && statusFrame ? decodeAgyStatus(statusFrame) : undefined;
    const reported = status && status.pid === pane!.pid ? status.conversationId : '';
    const rewound = !!pane && (this.rewinding.get(paneScope(workspace, pane)) ?? 0) > Date.now();
    if (pane && live && reported && pane.conversationId && reported !== pane.conversationId && rewound) {
      // Rewinding to the first prompt starts a new conversation: the session follows it.
      await this.rebind(workspace, pane.id, sessionId, reported);
      this.alias(sessionId, reported);
      this.rewinding.delete(paneScope(workspace, pane));
      return again ? this.readSession(workspace, sessionId, false, listSubagents, activityTargets, signal) : this.unread(sessionId);
    }
    if (pane && live && reported && pane.conversationId && reported !== pane.conversationId) {
      // /clear in this pane: agy works on a new conversation now, listed on its own; this one is history, still the
      // conversation it was (a new chat's id names agy's: dropping that left its tab empty, titled 「新对话」).
      await this.rebind(workspace, pane.id, reported, reported);
      await this.inheritSettings(workspace, sessionId, reported);
      this.alias(sessionId, pane.conversationId);
      return again ? this.readSession(workspace, sessionId, false, listSubagents, activityTargets, signal) : this.unread(sessionId);
    }
    const named = pane?.conversationId ?? (reported || undefined);
    if (pane && live && reported && !pane.conversationId) await this.rebind(workspace, pane.id, sessionId, reported);
    if (named && named !== sessionId) this.alias(sessionId, named);
    // A new chat named its conversation in this read: read its transcript right away.
    if (named && named !== conversation && again) return this.readSession(workspace, sessionId, false, listSubagents, activityTargets, signal);
    const window = decodeWindow(stdout.subarray(at + separator.length));
    const stillMissing = !!state?.missing && window.missing;
    const appeared = !!state?.missing && !window.missing && window.start === 0;
    const reset = !state || (!stillMissing && !appeared && (window.missing || window.inode !== state.inode || window.start !== state.offset));
    const lineage = reset && conversation ? await this.lineageOf(workspace, conversation, perl, checkParentRefs ? parentRefRows : undefined) : state?.lineage;
    const prefixBytes = lineage?.segments.at(-1)?.logicalStart ?? 0;
    // Every line before this chunk places the lines in it (a rewind reuses step indices): the live state,
    // or on a first read any fork ancestors plus the index of the lines before the window.
    const fresh: Unended[] = [];
    const topology = reset ? new AgyTopology(conversation ?? sessionId) : state!.topology;
    let ancestorRecords: JsonRecord[] = [], ancestorBefore = 0;
    if (reset) {
      if (lineage && prefixBytes > 0 && conversation && (window.missing || window.start === 0)) {
        const loaded = await this.readAncestorTail(workspace, conversation, location.cwd, sessionId, lineage, window.missing ? TAIL_BYTES : Math.max(0, TAIL_BYTES - window.size), topology, fresh, perl);
        ancestorRecords = loaded.records; ancestorBefore = loaded.logicalBefore;
        if (topology.goal !== undefined) {
          const ancestorGoal = topology.goal;
          topology.goal = undefined;
          const prev = ancestorRecords.at(-1);
          if (prev && typeof prev.uuid === 'string') {
            const cleared = forkGoalClearedRecord(conversation, sessionId, prev.uuid, ancestorGoal, typeof prev.timestamp === 'string' ? prev.timestamp : undefined);
            ancestorRecords.push(cleared);
            topology.redirectLatest(prev.uuid, cleared.uuid as string);
          }
        }
      } else {
        if (lineage && prefixBytes > 0) {
          for (let i = 0; i < lineage.segments.length - 1; i++) primeSegment(topology, lineage.segments[i]);
          topology.goal = undefined;
        }
        for (const meta of window.index) topology.advance(meta);
        primeTopology(topology, window.state);
      }
    }
    const goalBefore = reset ? (window.start > 0 ? topology.goal : undefined) : state!.goalBefore;
    const endOf = this.endsOf(conversation ?? sessionId, window.times);
    const { lines: read, skipped, pending, oversized } = liveLines(window.data, window.start, !reset || window.start === 0, reset || appeared ? undefined : state!.pending);
    const lines = conversation && read.length ? await this.restoreTruncated(workspace, conversation, read) : read;
    signal?.throwIfAborted();
    const ownRecords = conversation && lines.length ? translateLines(lines, { conversation, cwd: location.cwd, sessionId, endOf,
      unended: (record, step) => fresh.push({ record, step, since: Date.now() }) }, topology) : [];
    const records = ancestorRecords.length ? [...ancestorRecords, ...ownRecords] : ownRecords;
    const ends = this.settleEnds(endOf, reset ? [] : state!.unended, fresh);
    this.noteLaunched(key, records);
    const commands = foregroundCommands(reset ? new Map() : new Map(state!.commands), records);
    const end = window.start + window.data.length;
    if (conversation && (!window.missing || prefixBytes > 0)) {
      this.reads.set(key, { inode: window.missing ? '' : window.inode, offset: window.missing ? 0 : end, ...(window.missing && { missing: true }),
        pending: window.missing ? emptyLine : pending, conversation, ...(lineage && { lineage }), topology, commands, unended: ends.waiting,
        ...(goalBefore !== undefined && { goalBefore }) });
    } else if (reset) this.reads.delete(key);
    const activitySamples = [...decodeActivityFiles(Buffer.from(activityFrame, 'utf8')),
      ...foregroundSamples(parseStepPayloads(outputRows), running),
      ...taskStateSamples(parseTaskStates(taskStateRows), activityTargets)];
    const olderBefore = !reset ? 0 : !window.missing && window.start + skipped > 0 ? prefixBytes + window.start + skipped : ancestorBefore;
    const olderCursor: HistoryCursor | undefined = olderBefore > 0 ? { before: olderBefore, inode: window.missing ? 'missing' : window.inode, size: prefixBytes + window.size } : undefined;
    // Only when asked for: unasked, its field is empty, and an empty listing taken for a fresh one kept the controller
    // from asking again (it lists about once a second), so a subagent agy never said had gone idle stayed running.
    const listed = listSubagents && conversation && subagentRows !== undefined ? parseAgySubagents(subagentRows) : undefined;
    const subagents = listed && this.subagentListing(key, listed);
    const screen = parseAgyScreen(stripTerminalEscapes(capture));
    // agy's feedback survey over the box goes at once (dismissSurvey); a later read shows the box.
    if (live && screen.survey) await this.dismissSurvey(workspace, sessionId, { paneId: pane!.id, pid: pane!.pid })
      .catch(error => diagnostic.event('agy.survey.failed', { workspaceId: workspace.id, sessionId, error: String(error) }, 'warn'));
    else if (pane) this.surveys.delete(paneScope(workspace, pane));
    const lastTurn = live ? agyLastTurn(capture) : undefined;
    const activity = agyNativeActivity(status);
    // The screen decides: a dialog waits, the spinner row works. The status line can lag (agy runs the command
    // now and then) and reports initializing or authenticating while the box already takes input.
    // Idle with background commands agy lists under its box: Claude Code's "shell" (background-work.ts counts them from
    // that list; idle then means none, a command killed with an earlier agy included).
    // A message just sent whose reply agy has not drawn yet is at work (send-start.ts).
    const starting = live && this.starts.starting(paneScope(workspace, pane!), !!screen.busy || !!screen.dialog,
      records.some(record => record.type === 'system' && record.subtype === 'turn_duration'));
    const nativeStatus = !live ? undefined : screen.dialog ? 'waiting' : screen.busy || starting ? 'busy' : activity.status === 'waiting' ? 'waiting'
      : screen.tasks ? 'shell' : 'idle';
    const nativeStartedAt = live ? agyProcessStart(age) : undefined;
    const nativeWaitingFor = nativeStatus !== 'waiting' ? undefined : screen.dialog?.kind === 'question' ? 'input needed' : screen.dialog?.kind === 'trust' ? 'dialog open' : 'permission prompt';
    const overrideValue = live ? compactOverride.trim() || undefined : undefined;
    const cachedCompact = status ? this.rememberCompactThreshold(workspace, status, overrideValue) : undefined;
    const line = status && conversation ? agyStatusObservation({ ...status, conversationId: sessionId }, overrideValue, cachedCompact) : undefined;
    const launch = live ? pane!.launch : undefined;
    const observation = line && launch?.gateway ? agyGatewayObservation(line, launch) : line;
    return { session: { id: sessionId, title: status?.title ?? t('backend.newConversation'), ...(conversation && { path: `agy:${conversation}` }),
        ...(pane && { paneId: pane.id }), mapping: pane ? 'exact' : 'unbound', status: live ? nativeStatus === 'waiting' ? 'waiting' : nativeStatus === 'busy' ? 'working' : 'idle' : 'history' },
      screen: '', viewport: '', jsonl: Buffer.from([...records, ...ends.revised].map(record => JSON.stringify(record) + '\n').join('')), reset, active: live,
      ...(oversized && { skippedHistoryRecords: oversized }),
      hasMore: !window.missing && end < window.size, ...(live && { panePid: pane!.pid }), ...(olderCursor && { olderCursor }), ...(activitySamples.length && { activitySamples }),
      transcriptPosition: { inode: window.inode, offset: end }, ...(nativeStatus && { nativeStatus }), ...(nativeWaitingFor && { nativeWaitingFor }),
      ...(nativeStartedAt !== undefined && { nativeStartedAt }),
      ...(observation && { statusLine: observation, statusLineManaged: true }), ...(live && { terminalFrame: frame(pane!, capture) }), ...(subagents && { subagents }),
      ...(accountStamp && { accountStamp }),
      screenCapturedAt: new Date().toISOString(), cli: { kind: 'agy', read: { screen, ...(lastTurn && { lastTurn }), ...(status && { status }), ...(conversation && { conversationId: conversation }), ...(launch && { launch }),
        ...(live && { display: stripTerminalEscapes(capture).replace(/\n$/, '').split('\n').slice(-pane!.height).join('\n') }) } } };
    });
  }
  private rememberCompactThreshold(workspace: Workspace, status: AgyStatus, compactOverride?: string): number | undefined {
    const model = (status.modelName ? agyModelName(status.modelName).base : undefined) || status.modelId;
    if (!model) return undefined;
    const target = workspace.kind === 'ssh' ? `ssh:${workspace.host ?? ''}:${workspace.port ?? ''}` : 'local';
    const cacheKey = `${target}\0${model.trim().toLowerCase()}`;
    const hasOverride = compactOverride !== undefined && agyCompactOverride(compactOverride, status.contextWindowSize) !== undefined;
    if (!hasOverride) {
      const observed = agyObservedCompactThreshold(status, status.contextWindowSize);
      if (observed !== undefined) {
        this.compactThresholds.delete(cacheKey);
        this.compactThresholds.set(cacheKey, observed);
        if (this.compactThresholds.size > 256) this.compactThresholds.delete(this.compactThresholds.keys().next().value!);
        return observed;
      }
    }
    return this.compactThresholds.get(cacheKey);
  }
  private cacheLineage(key: string, lineage: AgyLineage): AgyLineage {
    this.lineages.delete(key);
    this.lineages.set(key, lineage);
    if (this.lineages.size > 256) this.lineages.delete(this.lineages.keys().next().value!);
    return lineage;
  }
  /** The ordered fork lineage of `conversation` (cached once resolved; single-segment for non-forks). */
  private async lineageOf(workspace: Workspace, conversation: string, perl: boolean, prefetchedRefs?: string): Promise<AgyLineage> {
    const key = this.key(workspace, conversation);
    const cached = this.lineages.get(key);
    if (cached) return cached;
    let raw = prefetchedRefs;
    if (raw === undefined) {
      try {
        raw = (await this.transport.run(workspace, agyParentRefsScript(conversation), { tag: 'agy.lineage.refs' })).stdout.toString('utf8');
      } catch (error) {
        diagnostic.event('agy.lineage.refs_failed', { workspaceId: workspace.id, conversation, error: String(error) }, 'warn');
        return singleAgyLineage(conversation);
      }
    }
    const parents = parseAgyParentRefs(raw, conversation);
    if (!parents) return singleAgyLineage(conversation);
    if (!parents.length) return this.cacheLineage(key, singleAgyLineage(conversation));
    return this.cacheLineage(key, await this.resolveLineage(workspace, conversation, parents, perl));
  }
  private async resolveLineage(workspace: Workspace, conversation: string, parents: readonly AgyForkParent[], perl: boolean): Promise<AgyLineage> {
    try {
      const anchors = (await this.transport.run(workspace, agyStepAnchorScript(conversation, parents), { tag: 'agy.lineage.anchors' })).stdout.toString('utf8');
      const times = parseStepTimes(anchors);
      const separator = `__LECTERN_AGY_SEG_${randomUUID()}__`;
      const { stdout } = await this.transport.run(workspace, agyResolveSegmentsScript(parents, times, separator, perl),
        { tag: 'agy.lineage.resolve', maxBytes: 16 * 1024 * 1024 });
      const lineage = parseResolvedSegments(stdout, conversation, parents, separator);
      diagnostic.event('agy.lineage', { workspaceId: workspace.id, conversation, parents: parents.length,
        resolved: lineage.segments.length - 1, prefixBytes: lineage.segments.at(-1)!.logicalStart }, 'debug');
      return lineage;
    } catch (error) {
      diagnostic.event('agy.lineage.resolve_failed', { workspaceId: workspace.id, conversation, error: String(error) }, 'warn');
      return singleAgyLineage(conversation);
    }
  }
  /** Loads up to `budget` bytes of ancestor tail segments into `topology`, priming earlier segments before them. */
  private async readAncestorTail(workspace: Workspace, conversation: string, cwd: string, sessionId: string, lineage: AgyLineage,
    budget: number, topology: AgyTopology, fresh: Unended[], perl: boolean): Promise<{ records: JsonRecord[]; logicalBefore: number }> {
    const slices = planAncestorTail(lineage, budget);
    const prefixBytes = lineage.segments.at(-1)!.logicalStart;
    if (!slices.length) {
      for (let i = 0; i < lineage.segments.length - 1; i++) primeSegment(topology, lineage.segments[i]);
      return { records: [], logicalBefore: prefixBytes };
    }
    for (let i = 0; i < slices[0].segmentIndex; i++) primeSegment(topology, lineage.segments[i]);
    const separator = `__LECTERN_AGY_ANC_${randomUUID()}__`;
    const { stdout } = await this.transport.run(workspace, agyAncestorTailScript(conversation, slices, separator, perl),
      { tag: 'agy.lineage.tail', maxBytes: 20 * 1024 * 1024 });
    const windows = parseAncestorTail(stdout, slices.length, separator);
    const records: JsonRecord[] = [];
    let logicalBefore: number | undefined;
    for (let i = 0; i < slices.length; i++) {
      const slice = slices[i], win = windows[i];
      if (win.missing) { primeSegment(topology, slice.segment); continue; }
      const endOf = this.endsOf(conversation, win.times);
      const { lines: read, skipped } = completeLines(win.data, slice.start === 0, slice.start);
      if (slice.start > 0) {
        if (!read.length) { primeSegment(topology, slice.segment); continue; }
        for (const meta of win.index) topology.advance(meta, slice.segment.conversation);
        primeTopology(topology, win.state);
        if (logicalBefore === undefined) logicalBefore = slice.segment.logicalStart + slice.start + skipped;
      } else if (logicalBefore === undefined) logicalBefore = slice.segment.logicalStart;
      const lines = await this.restoreTruncated(workspace, conversation, read);
      const translated = translateLines(lines, { conversation: slice.segment.conversation, cwd, sessionId, endOf,
        unended: (record, step) => fresh.push({ record, step, since: Date.now() }) }, topology);
      for (const record of translated) records.push(record);
    }
    return { records, logicalBefore: logicalBefore ?? prefixBytes };
  }
  /** Turn end records read with no time (TranslateContext.unended) and those still waiting from earlier reads: the ones
   * whose step's end this read brought, as revisions (the same record with its time, after this read's own records), and
   * the rest, still asked for in the next reads (the newest UNENDED_MAX, for UNENDED_MS). A live read can see a reply's
   * line before agy's database has the step's end; the turn is over either way, only its time waits. */
  /** Lines with the long fields agy cut short in its transcript read back from its database (truncation.ts): one more
   * command, only when the lines read have such cuts. What cannot come back says so in place of the marker. */
  private async restoreTruncated(workspace: Workspace, conversation: string, lines: TranscriptLine[]): Promise<TranscriptLine[]> {
    const found = findTruncations(lines);
    if (!found.lines.length) return lines;
    const cuts = restorable(found);
    let rows: ReturnType<typeof parseRestoreRows>;
    if (cuts.length) {
      try {
        const outputs: string[] = [];
        for (const script of restoreScripts(conversation, cuts))
          outputs.push((await this.transport.run(workspace, script, { tag: 'agy.restore', maxBytes: restoreOutputBytes(cuts) })).stdout.toString('utf8'));
        rows = parseRestoreRows(outputs.join(''));
      } catch (error) {
        diagnostic.event('agy.restore.failed', { workspaceId: workspace.id, conversation, error: String(error) }, 'warn');
      }
    }
    const result = applyRestores(lines, found, cuts, rows);
    let restoredLines = result.lines, restored = result.restored, left = result.left, fullFallback = 0;
    if (result.unresolved.length) {
      const only = new Set(result.unresolved);
      const steps = found.lines.filter(item => only.has(item.index)).map(item => item.step.step_index);
      try {
        const fullOut = (await this.transport.run(workspace, fullTranscriptRestoreScript(conversation, steps),
          { tag: 'agy.restore.full', maxBytes: 16 * 1024 * 1024 })).stdout.toString('utf8');
        const fallback = applyFullTranscriptRestores(restoredLines, found, fullOut, only);
        restoredLines = fallback.lines;
        fullFallback = fallback.restored;
        restored += fullFallback;
        left = Math.max(0, left - fullFallback);
      } catch (error) {
        diagnostic.event('agy.restore.full_failed', { workspaceId: workspace.id, conversation, error: String(error) }, 'warn');
      }
    }
    diagnostic.event('agy.restore', { workspaceId: workspace.id, conversation, lines: found.lines.length, cuts: found.cuts.length,
      asked: cuts.length, restored, left, fullFallback, database: rows !== undefined }, left ? 'info' : 'debug');
    return restoredLines;
  }
  private settleEnds(endOf: (step: AgyStep) => string | undefined, earlier: readonly Unended[] = [], fresh: readonly Unended[] = [], now = Date.now()) {
    const revised: JsonRecord[] = [], waiting: Unended[] = [];
    for (const item of earlier) {
      const at = endOf(item.step as AgyStep);
      if (at) revised.push(untimed(item.record, at));
      else if (now - item.since < UNENDED_MS) waiting.push(item);
    }
    return { revised, waiting: [...waiting, ...fresh].slice(-UNENDED_MAX) };
  }
  /** The end of a reply step (TranslateContext.endOf), from the times read along with the lines and those read before. */
  private endsOf(conversation: string, times: Map<number, StepTime> | undefined): (step: AgyStep) => string | undefined {
    let known = this.stepTimes.get(conversation);
    if (times?.size) {
      if (!known) {
        this.stepTimes.set(conversation, known = new Map());
        if (this.stepTimes.size > 64) this.stepTimes.delete(this.stepTimes.keys().next().value!);
      }
      // A rewind's steps take the indices over: the newer time replaces the older (stepEnd checks the line's start).
      for (const [index, time] of times) { known.delete(index); known.set(index, time); }
      for (const index of known.keys()) { if (known.size <= 20_000) break; known.delete(index); }
    }
    return step => stepEnd(known, step);
  }
  private noteLaunched(key: string, records: JsonRecord[]) {
    for (const record of records) {
      const agent = (record.toolUseResult as { agentId?: unknown } | undefined)?.agentId;
      if (typeof agent !== 'string' || !UUID.test(agent)) continue;
      const ids = this.launched.get(key) ?? new Set<string>();
      ids.add(agent.toLowerCase());
      this.launched.set(key, ids);
    }
    if (this.launched.size > 256) this.launched.delete(this.launched.keys().next().value!);
  }
  private subagentListing(key: string, rows: AgySubagent[]): SubagentListing {
    const files = rows.map(subagentFile), fingerprint = JSON.stringify(files);
    const previous = this.subagentLists.get(key);
    const revision = previous?.fingerprint === fingerprint ? previous.revision : (previous?.revision ?? 0) + 1;
    this.subagentLists.set(key, { fingerprint, revision, ids: new Set(rows.map(row => row.id)) });
    return { revision, files };
  }
  /** A window of one of the session's background tasks' logs (the task column; tasks.ts). */
  async readTaskOutput(workspace: Workspace, sessionId: string, taskId: string, window: TaskOutputWindow): Promise<TaskOutputRead> {
    const conversation = this.conversationOf(sessionId);
    if (!conversation) return { found: false };
    const { stdout } = await this.transport.run(workspace, agyTaskOutputScript(conversation, taskId, window), { tag: 'agy.task_output', maxBytes: window.limit + 1024 });
    return decodeTaskOutput(stdout);
  }
  /** The subagents the session's conversation launched, newest first. */
  async listSubagents(workspace: Workspace, sessionId: string): Promise<SubagentFile[]> {
    const conversation = this.conversationOf(sessionId);
    if (!conversation) return [];
    const { stdout } = await this.transport.run(workspace, agySubagentsScript(conversation), { tag: 'agy.subagents', maxBytes: 4 * 1024 * 1024 });
    const rows = parseAgySubagents(stdout.toString('utf8'));
    return rows ? this.subagentListing(this.key(workspace, sessionId), rows).files : [];
  }
  /** One of the session's subagents (its listing named it): the conversation id to read. */
  private async subagentOf(workspace: Workspace, sessionId: string, agentId: string): Promise<string> {
    const id = agentId.toLowerCase();
    if (!UUID.test(id)) throw new Error(t('agy.subagentUnknown'));
    const key = this.key(workspace, sessionId), known = () => this.subagentLists.get(key)?.ids.has(id) || this.launched.get(key)?.has(id);
    if (!known()) await this.listSubagents(workspace, sessionId);
    if (!known()) throw new Error(t('agy.subagentUnknown'));
    return id;
  }
  /** A subagent's own conversation, read like the session's: its end first, then what agy appends. */
  async readSubagent(workspace: Workspace, sessionId: string, agentId: string, cursor?: LiveCursor, signal?: AbortSignal): Promise<SubagentRead> {
    const location = await this.locate(workspace), id = await this.subagentOf(workspace, sessionId, agentId);
    const key = `${this.key(workspace, sessionId)}:agent:${id}`;
    let state = this.reads.get(key);
    if (state && (!cursor || cursor.inode !== state.inode || cursor.offset !== state.offset)) state = undefined;
    const { stdout } = await this.transport.run(workspace, transcriptWindowScript(agyTranscriptPath(id), state, undefined, undefined, undefined,
      { conversation: id, ...(state && { from: state.offset - state.pending.length }), steps: state?.unended?.map(item => item.step.step_index) }, slowAwk(location)),
      { tag: 'agy.subagent', maxBytes: 4 * 1024 * 1024 });
    const window = decodeWindow(stdout);
    const reset = !state || window.missing || window.inode !== state.inode || window.start !== state.offset;
    let topology = reset ? undefined : state!.topology;
    if (!topology) { topology = new AgyTopology(id); for (const meta of window.index) topology.advance(meta); primeTopology(topology, window.state); }
    const { lines: read, skipped, pending, oversized } = liveLines(window.data, window.start, !reset || window.start === 0, reset ? undefined : state!.pending);
    const lines = await this.restoreTruncated(workspace, id, read);
    signal?.throwIfAborted();
    const endOf = this.endsOf(id, window.times), fresh: Unended[] = [];
    const records = translateLines(lines, { conversation: id, cwd: location.cwd, sessionId, agentId: id, endOf,
      unended: (record, step) => fresh.push({ record, step, since: Date.now() }) }, topology);
    const ends = this.settleEnds(endOf, reset ? [] : state!.unended, fresh);
    diagnostic.event('agy.subagent.read', { sessionId, agentId: id, reset, lines: lines.length, records: records.length, missing: window.missing }, 'debug');
    const end = window.start + window.data.length;
    if (!window.missing) this.reads.set(key, { inode: window.inode, offset: end, pending, conversation: id, topology, unended: ends.waiting });
    else this.reads.delete(key);
    return { jsonl: Buffer.from([...records, ...ends.revised].map(record => JSON.stringify(record) + '\n').join('')), reset, missing: window.missing, hasMore: !window.missing && end < window.size,
      ...(oversized && { skippedHistoryRecords: oversized }),
      ...(reset && !window.missing && window.start + skipped > 0 && { olderCursor: { before: window.start + skipped, inode: window.inode, size: window.size } }),
      cursor: { offset: end, inode: window.inode } };
  }
  async readSubagentOlder(workspace: Workspace, sessionId: string, agentId: string, cursor: HistoryCursor, sizeMiB = 3): Promise<HistoryPage> {
    const id = await this.subagentOf(workspace, sessionId, agentId);
    return this.olderPage(workspace, id, { sessionId, agentId: id }, cursor, sizeMiB);
  }
  /**
   * agy's /fork: the pane goes on with a copy of the conversation under a new id (its status line names it),
   * listed on its own; the original is resumed in a pane of its own under the same session id, as a Claude
   * Code fork is in Lectern.
   */
  async forkSession(workspace: Workspace, sessionId: string, paneId: string, panePid: number): Promise<{ original: SessionInfo; fork: SessionInfo }> {
    const pane = await this.livePane(workspace, sessionId, { paneId, pid: panePid });
    const original = pane.conversationId ?? this.conversationOf(sessionId);
    if (!original) throw new Error(t('agy.forkBeforeFirstMessage'));
    const title = (await this.discover(workspace)).sessions.find(item => item.id === sessionId)?.title;
    // Capture the original pane's permission mode and launch settings before /fork switches the pane to the fork.
    const [statusOut, screenOut] = await Promise.all([
      this.transport.run(workspace, readAgyStatusSample(pane.id, this.socket), { tag: 'agy.fork.before_status' }).catch(() => ({ stdout: Buffer.alloc(0) })),
      this.capture(workspace, pane.id).catch(() => ''),
    ]);
    const beforeStatus = decodeAgyStatus(statusOut.stdout.toString('utf8').split('\0')[0]);
    const beforeMode = agyExecutionMode(beforeStatus, false, parseAgyScreen(stripTerminalEscapes(screenOut)))?.mode;
    const agyMode = beforeMode === 'auto' ? 'auto' : beforeMode === 'acceptEdits' ? 'accept-edits' : beforeMode === 'plan' ? 'plan' : undefined;
    const bypass = pane.launch.bypass;
    const saved = this.memory?.agyLaunch?.(workspace, sessionId);
    const choices: LaunchChoices = {
      ...((pane.launch.model ?? saved?.model) ? { model: pane.launch.model ?? saved?.model } : {}),
      ...((pane.launch.effort ?? saved?.effort) ? { effort: pane.launch.effort ?? saved?.effort } : {}),
    };
    await this.sendMessage(workspace, sessionId, '/fork');
    let fork: string | undefined;
    for (const end = Date.now() + 15_000; !fork && Date.now() < end; await new Promise(resolve => setTimeout(resolve, 200))) {
      const { stdout } = await this.transport.run(workspace, readAgyStatusSample(pane.id, this.socket), { tag: 'agy.fork.status' });
      const status = decodeAgyStatus(stdout.toString('utf8').split('\0')[0]);
      if (status?.pid === pane.pid && status.conversationId && status.conversationId !== original) fork = status.conversationId;
    }
    if (!fork) throw new Error(t('agy.forkUnconfirmed'));
    await this.rebind(workspace, pane.id, fork, fork);
    await this.inheritSettings(workspace, sessionId, fork);
    if (original !== sessionId) this.alias(sessionId, original);
    this.reads.delete(this.key(workspace, sessionId));
    this.lineages.delete(this.key(workspace, fork));
    diagnostic.event('agy.fork', { workspaceId: workspace.id, sessionId, original, fork, paneId: pane.id, bypass, ...(agyMode && { mode: agyMode }) });
    const forked: SessionInfo = { id: fork, title: title ?? t('backend.newConversation'), path: `agy:${fork}`, paneId: pane.id, mapping: 'exact', status: 'idle' };
    // The original resumes with the same permission mode, bypass flag, model/effort choices and settings file.
    const file = this.memory?.settingsFile?.(workspace, sessionId) ?? null;
    return { original: await this.launch(workspace, sessionId, original, title, choices, bypass, file, agyMode), fork: forked };
  }
  /** The conversation's title in agy's index ('' before agy named it; undefined when the index cannot be read). */
  private async titleOf(workspace: Workspace, conversation: string): Promise<string | undefined> {
    if (!UUID.test(conversation)) return;
    const { stdout } = await this.transport.run(workspace, agyConversationsScript(`select conversation_id, title, preview, step_count, last_modified_time, workspace_uris, status
from conversation_summaries where conversation_id = '${conversation.toLowerCase()}'`), { tag: 'agy.title' });
    return parseAgyConversations(stdout.toString('utf8'))?.[0]?.title;
  }
  /** agy's /rename: typed into the running pane's empty box, or (saved) in a private resumed pane (rename.ts). */
  async renameSession(workspace: Workspace, sessionId: string, value: string): Promise<SessionInfo> {
    const title = normalizeSessionTitle(value);
    const conversation = this.conversationOf(sessionId);
    if (!conversation) throw new Error(t('agy.renameBeforeFirstMessage'));
    const session = (await this.discover(workspace)).sessions.find(item => item.id === sessionId);
    if (!session) throw new Error(t('backend.sessionNotFound'));
    const renamed = { ...session, title, titleSource: 'custom' as const };
    if (await this.titleOf(workspace, conversation) === title) return renamed;
    if (session.paneId && session.status !== 'history') {
      if (session.status !== 'idle') throw new Error(t('backend.renameWhenIdle', agentWords('agy')));
      const receipts = renameReceipts(await this.capture(workspace, session.paneId), title);
      await this.sendMessage(workspace, sessionId, `/rename ${title}`);
      // Done once agy's index has the title, which the sidebar, the tab and the title bar read (agy writes it some
      // 0.1–0.7 s after its receipt). Its receipt alone does where the index cannot be read, or the index lags long.
      const deadline = Date.now() + 10_000;
      let receipt: number | undefined;
      do {
        const indexed = await this.titleOf(workspace, conversation);
        if (indexed === title) return renamed;
        if (receipt === undefined && renameReceipts(await this.capture(workspace, session.paneId), title) > receipts) receipt = Date.now();
        if (receipt !== undefined && (indexed === undefined || Date.now() - receipt > RENAME_INDEX_MS)) return renamed;
        await new Promise(resolve => setTimeout(resolve, 100));
      } while (Date.now() < deadline);
      if (receipt !== undefined) return renamed;
      throw new Error(t('backend.renameUnconfirmed'));
    }
    await this.requireTools(workspace, ['tmux', 'agy']);
    const location = await this.locate(workspace);
    await renameSavedConversation(this.transport, workspace, { command: this.command, cwd: location.cwd, conversation, title,
      readTitle: () => this.titleOf(workspace, conversation) });
    return renamed;
  }
  /** Name the pane's session and conversation (a new chat's first message, or /clear). */
  private async rebind(workspace: Workspace, paneId: string, sessionId: string, conversation: string) {
    await this.transport.run(workspace, this.tmux('set-option', '-p', '-t', paneId, PANE_SESSION, sessionId, ';', 'set-option', '-p', '-t', paneId, PANE_CONVERSATION, conversation),
      { tag: 'agy.rebind' }).catch(error => diagnostic.event('agy.rebind.failed', { paneId, error: String(error) }, 'warn'));
    diagnostic.event('agy.rebind', { workspaceId: workspace.id, paneId, sessionId, conversation });
  }
  private unread(sessionId: string): ReadResult {
    return { session: { id: sessionId, title: t('backend.newConversation'), mapping: 'unbound', status: 'history' }, screen: '', viewport: '', jsonl: Buffer.alloc(0), reset: false, active: false, hasMore: false };
  }
  async readOlderHistory(workspace: Workspace, sessionId: string, cursor: HistoryCursor, sizeMiB = 3): Promise<HistoryPage> {
    const conversation = this.conversationOf(sessionId);
    if (!conversation) return { jsonl: Buffer.alloc(0) };
    return this.olderPage(workspace, conversation, { sessionId }, cursor, sizeMiB);
  }
  /** Active goal from lines before the first window (readSession primed topology from window.state). */
  async readGoalBefore(workspace: Workspace, sessionId: string): Promise<JsonRecord | undefined> {
    const state = this.reads.get(this.key(workspace, sessionId));
    if (state?.goalBefore === undefined) return undefined;
    return { type: 'attachment', sessionId, isSidechain: false, attachment: { type: 'goal_status', met: false, sentinel: true, condition: state.goalBefore } };
  }
  /** The turns of the selected branch before `cursor`, walked back from `tip` (the line the oldest loaded record names
   * as its parent) to the nearest compaction or the start (turn-index.ts): one awk pass on the target. */
  async turnIndex(workspace: Workspace, sessionId: string, cursor: HistoryCursor, tip: string): Promise<TurnScan> {
    const conversation = this.conversationOf(sessionId), location = await this.locate(workspace);
    if (!conversation) return { entries: [] };
    const lineage = await this.lineageOf(workspace, conversation, slowAwk(location));
    const found = findLineInLineage(lineage, tip), target = agyOlderTarget(lineage, cursor.before);
    if (!found || !target || found.segmentIndex > target.segmentIndex) return { entries: [] };
    const scans: TurnScan[] = [];
    let segmentIndex = found.segmentIndex, segTip = found.offset;
    for (;;) {
      const segment = lineage.segments[segmentIndex];
      const isCurrent = segmentIndex === lineage.segments.length - 1;
      const before = segmentIndex === target.segmentIndex ? target.before : (segment.endByte ?? 0);
      const inode = isCurrent ? cursor.inode : (segment.inode ?? '');
      if (before <= 0 || segTip >= before) break;
      const { stdout } = await this.transport.run(workspace, agyTurnIndexScript(agyTranscriptPath(segment.conversation), { before, inode }, segTip),
        { tag: 'agy.turn_index', maxBytes: 64 * 1024 * 1024, timeoutMs: 20_000 + Math.ceil(before / 5_000) });
      const output = stdout.toString('utf8');
      if (!output.startsWith('ok\n')) throw new Error(t('backend.transcriptChanged'));
      const body = output.slice(3);
      const scan = parseAgyTurnIndex(body, { conversation: segment.conversation, cwd: location.cwd, sessionId }, segment.logicalStart);
      scans.push(scan);
      if (scan.compaction) break;
      const rootStep = parseAgyTurnRootStep(body);
      const prev = rootStep !== undefined ? ancestorTipBefore(lineage, segmentIndex, rootStep) : undefined;
      if (!prev) break;
      segmentIndex = prev.segmentIndex;
      segTip = prev.offset;
    }
    return joinTurnScans(scans);
  }
  /** The page of a conversation's transcript before `cursor` (the session's or a subagent's). */
  private async olderPage(workspace: Workspace, conversation: string, context: Omit<TranslateContext, 'conversation' | 'cwd'>, cursor: HistoryCursor, sizeMiB: number): Promise<HistoryPage> {
    const location = await this.locate(workspace), perl = slowAwk(location);
    if (cursor.before <= 0) return { jsonl: Buffer.alloc(0) };
    const lineage = context.agentId ? singleAgyLineage(conversation) : await this.lineageOf(workspace, conversation, perl);
    const target = agyOlderTarget(lineage, cursor.before);
    if (!target) return { jsonl: Buffer.alloc(0) };
    const { segment, segmentIndex, before } = target;
    const isCurrent = segmentIndex === lineage.segments.length - 1;
    const bytes = Math.max(128 * 1024, Math.min(MAX_OLDER_PAGE, Math.round(sizeMiB * 1024 * 1024)));
    const start = Math.max(0, before - bytes);
    const inode = (isCurrent ? cursor.inode : segment.inode ?? '').replace(/[^0-9]/g, '');
    // The page and the index of every line before it (which places the page's lines), in one command.
    const { stdout } = await this.transport.run(workspace, `f=${agyTranscriptPath(segment.conversation)}
[ "$(ls -diL "$f" 2>/dev/null | awk '{print $1}')" = '${inode}' ] || { printf 'changed\\n'; exit 0; }
printf 'ok %s\\n' ${before - start}; ${byteRange(String(start), String(before - start), perl)}
${start > 0 ? linesBefore(String(start), perl) : ':'}
printf '\\n@ends\\n'
${stepEndsScript(conversation, byteRange(String(start), String(before - start), perl), [], perl ? String(before - start) : undefined)}`, { tag: 'agy.older', maxBytes: 17 * 1024 * 1024 });
    const newline = stdout.indexOf(10);
    const header = stdout.subarray(0, newline).toString('ascii').split(' ');
    if (header[0] !== 'ok') throw new Error(t('backend.aliasCopyChanged'));
    const window = decodeWindow(Buffer.concat([Buffer.from(`${inode} ${cursor.size} ${start} ${header[1]}\n`), stdout.subarray(newline + 1)]));
    const topology = new AgyTopology(segment.conversation);
    for (let i = 0; i < segmentIndex; i++) primeSegment(topology, lineage.segments[i]);
    if (segmentIndex > 0) topology.goal = undefined;
    const links = new Map<number, { id: string; parent: string | null }>();
    for (const meta of window.index) {
      const link = topology.advance(meta, segment.conversation);
      links.set(meta.offset, { id: link.id, parent: link.parent });
    }
    primeTopology(topology, window.state);
    const { lines: read, skipped } = completeLines(Buffer.concat([window.data, Buffer.from('\n')]), start === 0, start);
    // One line longer than the window: nothing in it starts there, and the cursor would not move. Read more.
    if (start > 0 && start + skipped >= before) {
      if (bytes < MAX_OLDER_PAGE) return this.olderPage(workspace, conversation, context, cursor, bytes * 4 / 1048576);
      // Single record longer than MAX_OLDER_PAGE: scan back for its line start on the target and emit a tiny parentUuid bridge.
      const { stdout: skipOut } = await this.transport.run(workspace, `f=${agyTranscriptPath(segment.conversation)}
[ "$(ls -diL "$f" 2>/dev/null | awk '{print $1}')" = '${inode}' ] || { printf 'changed\\n'; exit 0; }
p=${start}; b=1048576; ls_pos=0
while [ "$p" -gt 0 ]; do
  q_pos=$((p - b)); [ "$q_pos" -ge 0 ] || q_pos=0
  len=$((p - q_pos))
  rem=$( { tail -c +$((q_pos + 1)) "$f" | head -c "$len"; printf .; } | LC_ALL=C tail -n 1 | wc -c | tr -d ' ')
  rem=$((rem - 1))
  if [ "$rem" -lt "$len" ]; then ls_pos=$((p - rem)); break; fi
  p=$q_pos
done
printf 'ok %s\\n' "$ls_pos"`, { tag: 'agy.older.skip', maxBytes: 128 });
      const skipHeader = skipOut.toString('ascii').trim().split(' ');
      if (skipHeader[0] !== 'ok' || !/^\d+$/.test(skipHeader[1] ?? '')) throw new Error(t('backend.aliasCopyChanged'));
      const lsPos = Number(skipHeader[1]), nextBefore = segment.logicalStart + lsPos;
      const link = links.get(lsPos);
      const bridge = link ? Buffer.from(JSON.stringify({ type: 'system', subtype: 'agy_line', sessionId: context.sessionId ?? conversation, uuid: link.id, parentUuid: link.parent, isSidechain: false }) + '\n') : Buffer.alloc(0);
      return { jsonl: bridge, ...(bridge.length && { lineStarts: [{ at: 0, offset: nextBefore }] }), skippedHistoryRecords: 1,
        ...(nextBefore > 0 && { olderCursor: { before: nextBefore, inode: cursor.inode, size: cursor.size } }) };
    }
    const lines = await this.restoreTruncated(workspace, conversation, read);
    // Line by line (translateLines is one pass over the lines with the same topology): where each line's records
    // start in the page, at what offset in the history, so that a repair read can cut it there (repairSlices).
    const translate = { conversation: segment.conversation, cwd: location.cwd, ...context, endOf: this.endsOf(conversation, window.times) };
    const records: JsonRecord[] = [], lineStarts: { at: number; offset: number }[] = [];
    let at = 0;
    for (const line of lines) {
      const own = translateLines([line], translate, topology);
      if (!own.length) continue;
      lineStarts.push({ at, offset: segment.logicalStart + line.offset });
      for (const record of own) { records.push(record); at += Buffer.byteLength(JSON.stringify(record)) + 1; }
    }
    if (!context.agentId && context.sessionId) this.noteLaunched(this.key(workspace, context.sessionId), records);
    const nextBefore = segment.logicalStart + start + skipped;
    return { jsonl: Buffer.from(records.map(record => JSON.stringify(record) + '\n').join('')), lineStarts,
      ...(nextBefore > 0 && { olderCursor: { before: nextBefore, inode: cursor.inode, size: cursor.size } }) };
  }
  /** The session's running pane, checked again right before keys go to it. */
  private async livePane(workspace: Workspace, sessionId: string, expected?: { paneId: string; pid: number }): Promise<AgyPane> {
    return checkedPane(await this.panes(workspace), sessionId, expected);
  }
  /**
   * A key for a dialog in one target command: the pane checked (the same id and process, the session's, agy in it, alive)
   * and the dialog's rows (`span` of `frame`) still those read; then the key, a wait on the target until the screen
   * changes (every 20 ms, at most REDRAW_POLLS times) and the screen read back: one round trip a key over SSH.
   * Refused (nothing sent): DialogKeyNotSent. The transport failing after the guards: the key may have gone.
   */
  private async dialogKey(workspace: Workspace, pane: AgyPane, frame: string, span: { top: number; footer: number }, send: DialogSend,
    settle?: { holds: string; polls: number }): Promise<string> {
    const capture = `${this.tmux('capture-pane', '-p', '-t', pane.id)} 2>/dev/null`;
    const format = `#{pane_id}|#{pane_pid}|#{${PANE_SESSION}}|#{pane_dead}|#{pane_current_command}`;
    const expected = [pane.id, pane.pid, pane.sessionId ?? '', '0', pane.command].join('|').toLowerCase();
    const refused = `LECTERN_AGY_NOT_SENT_${randomUUID()}`, sent = `LECTERN_AGY_SENT_${randomUUID()}`;
    const key = 'commands' in send ? send.commands.join(' &&\n')
      : 'text' in send ? this.tmux('send-keys', '-l', '-t', pane.id, '--', tmuxLiteral(send.text)) : this.tmux('send-keys', '-t', pane.id, ...send.keys);
    // `settle`: the screen changed is not enough while this shell test (on $lectern_now) holds.
    const { stdout } = await this.transport.run(workspace, `[ "$(${this.tmux('display-message', '-p', '-t', pane.id, format)} 2>/dev/null | tr 'A-Z' 'a-z')" = ${q(expected)} ] || { printf '%s' ${q(refused)}; exit 0; }
${boxGuard(capture, frame, span, `{ printf '%s' ${q(refused)}; exit 0; }`)}
lectern_before=$(${capture})
${key} || exit 1
lectern_wait=0
while [ "$lectern_wait" -lt ${settle?.polls ?? REDRAW_POLLS} ]; do sleep 0.02; lectern_now=$(${capture}); [ "$lectern_now" != "$lectern_before" ] && ! { ${settle?.holds ?? 'false'}; } && break; lectern_wait=$((lectern_wait + 1)); done
printf '%s' ${q(sent)}
${capture}
exit 0`, { tag: 'agy.dialog_key' });
    const text = stdout.toString('utf8');
    if (text === refused) throw new DialogKeyNotSent();
    const at = text.indexOf(sent);
    if (at < 0) throw new PermissionInputUnconfirmed();
    return text.slice(at + sent.length);
  }
  private async capture(workspace: Workspace, paneId: string): Promise<string> {
    const { stdout } = await this.transport.run(workspace, this.tmux('capture-pane', '-p', '-t', paneId), { tag: 'agy.capture' });
    return stdout.toString('utf8');
  }
  private keys(workspace: Workspace, paneId: string, ...keys: string[]) {
    return this.transport.run(workspace, this.tmux('send-keys', '-t', paneId, ...keys), { tag: 'agy.keys' });
  }
  /** Paste the text into agy's box (bracketed: lines, blank lines and tabs stay; a long paste folds into a
   * placeholder but goes out whole), check it landed, then Enter. Busy, agy queues it. `steer`: alt+m instead
   * (agy sends it at once). A box already holding text or attachments is left alone. Images the text @-mentions are
   * attached first (attachments.ts); the mentions stay in the text. */
  async sendMessage(workspace: Workspace, sessionId: string, text: string, steer = false): Promise<void> {
    if (!text.trim()) throw new Error(t('controller.invalidMessage'));
    // eslint-disable-next-line no-control-regex
    if (/[\x00-\x08\x0b-\x1f\x7f]/u.test(text.replace(/\r\n/g, '\n'))) throw new Error(t('controller.invalidMessage'));
    const { pane, frame } = await this.observe(workspace, sessionId);
    let { screen: before, frame: empty } = await this.boxFrame(workspace, sessionId, pane, frame);
    // No box and no dialog: agy is still drawing it (a new chat's first message, agy connecting to its sandbox in its
    // auto mode on a slow machine) or redrawing. Nothing is typed until it shows; a dialog still refuses at once.
    for (const end = Date.now() + BOX_WAIT_MS; !before.dialog && !before.composer && Date.now() < end;) {
      await new Promise(resolve => setTimeout(resolve, 200));
      ({ screen: before, frame: empty } = await this.boxFrame(workspace, sessionId, pane));
    }
    if (before.dialog) throw new Error(t('controller.nativeInputBusyWait'));
    if (!before.composer) throw new Error(t('controller.nativeInputBusyWait'));
    if (!before.composer.empty) throw new Error(t('agy.draftInBox'));
    if (before.attachments) throw new Error(t('agy.attachmentsInBox'));
    const images = agyImageMentions(text, (await this.locate(workspace)).cwd);
    for (const [index, path] of images.entries()) empty = await this.attachImage(workspace, pane, empty, path, index);
    const landed = await this.pasteMessage(workspace, pane, empty, text, images.length);
    // While a reply runs agy queues it (alt+m too, until the step ends): kept for "Back to the box" (withdrawQueue).
    const queues = steer || !!before.busy || before.queued.length > 0 || this.starts.pending(paneScope(workspace, pane));
    await this.composerKey(workspace, pane, landed, steer ? 'M-m' : 'Enter', screen => composerLanded(screen, text, images.length));
    if (queues) this.noteQueued(paneScope(workspace, pane), text.replace(/\r\n/g, '\n'));
    // A slash command may run at once with no reply at all (/clear, /rename): only a message waits for its reply.
    if (!text.trimStart().startsWith('/')) this.starts.note(paneScope(workspace, pane));
    diagnostic.event('agy.sent', { workspaceId: workspace.id, sessionId, paneId: pane.id, steer, length: text.length, images: images.length });
  }
  private async pasteMessage(workspace: Workspace, pane: AgyPane, empty: string, text: string, images: number, signal?: AbortSignal) {
    if (signal?.aborted) throw new Error(t('composer.btwCancelled'));
    // Close an @-mention list with a trailing space (agy trims it).
    const input = text.replace(/\r\n/g, '\n') + (/(?:^|\s)@\S*$/u.test(text) ? ' ' : '');
    let frame = await this.paste(workspace, pane, empty, input, workspace.kind === 'ssh', images, signal);
    for (let attempt = 0; ; attempt++) {
      if (!frame || attempt) frame = await this.capture(workspace, pane.id);
      const screen = parseAgyScreen(frame), box = screen.composer;
      const landed = composerLanded(screen, text, images);
      if (signal?.aborted) {
        // Leave an edited draft alone even when cancellation raced the echo.
        if (landed) await this.discardDraft(workspace, pane, frame, text, 0).catch(() => {});
        throw new Error(t('composer.btwCancelled'));
      }
      if (landed) return frame;
      if (attempt >= 15) {
        if (images && box?.empty) await this.discardDraft(workspace, pane, frame, text, images).catch(() => {});
        throw new Error(t('agy.notLanded'));
      }
      await this.waitStep(100, signal);
    }
  }
  private async composerKey(workspace: Workspace, pane: AgyPane, frame: string, key: 'Enter' | 'M-m' | 'C-u',
    stillValid?: (screen: AgyScreen) => boolean, signal?: AbortSignal) {
    const capture = `${this.tmux('capture-pane', '-p', '-t', pane.id)} 2>/dev/null`;
    for (let attempt = 0; ; attempt++) {
      const span = composerSpan(frame);
      if (!span) throw new Error(t('agy.notLanded'));
      const changed = `LECTERN_AGY_CHANGED_${randomUUID()}`, refused = `LECTERN_AGY_BOX_CHANGED_${randomUUID()}`, sent = `LECTERN_AGY_SENT_${randomUUID()}`;
      const { stdout } = await this.transport.run(workspace, `${inputPaneMatches(agyPaneProbe(this.tmux), pane, 'agy')} || { printf '%s' ${q(changed)}; exit 0; }
${boxGuard(capture, frame, span, `{ printf '%s%s' ${q(refused)} "$lectern_guard_frame"; exit 0; }`)}
${this.tmux('send-keys', '-t', pane.id, key)} || exit 1
printf '%s' ${q(sent)}`, { tag: 'agy.keys' });
      const receipt = stdout.toString('utf8');
      if (receipt === changed) throw new Error(t('controller.sessionOrTerminalChanged'));
      if (receipt.startsWith(refused)) {
        if (signal?.aborted) throw new Error(t('composer.btwCancelled'));
        if (stillValid && attempt < BOX_SHIFT_TRIES) {
          let current = receipt.slice(refused.length), screen = parseAgyScreen(current);
          if (!stillValid(screen) && !screen.dialog && !screen.survey && !screen.composer && current.trim()) {
            await this.waitStep(80, signal);
            current = await this.capture(workspace, pane.id);
            screen = parseAgyScreen(current);
          }
          if (stillValid(screen)) {
            if (attempt > 0) await this.waitStep(60, signal);
            frame = current;
            continue;
          }
        }
        throw new Error(t('controller.sessionOrTerminalChanged'));
      }
      if (receipt !== sent) throw new Error(t('native.commandUnconfirmed'));
      return;
    }
  }
  private async paste(workspace: Workspace, pane: AgyPane, frame: string, text: string, echo = false, images = 0, signal?: AbortSignal) {
    const capture = `${this.tmux('capture-pane', '-p', '-t', pane.id)} 2>/dev/null`;
    for (let attempt = 0; ; attempt++) {
      const span = composerSpan(frame);
      if (!span) throw new Error(t('controller.nativeInputBusyWait'));
      const buffer = `lectern-agy-${randomUUID()}`, changed = `LECTERN_AGY_CHANGED_${randomUUID()}`, refused = `LECTERN_AGY_BOX_CHANGED_${randomUUID()}`;
      const load = checkedBufferLoad(this.tmux, buffer, Buffer.byteLength(text));
      const cleanup = `${this.tmux('delete-buffer', '-b', buffer)} 2>/dev/null || true`;
      // Over SSH, give the TUI time to draw locally and carry the first
      // sample home with the paste. Further attempts only read the box.
      const { stdout } = await this.transport.run(workspace, `${load} || exit 1
${inputPaneMatches(agyPaneProbe(this.tmux), pane, 'agy')} || { ${cleanup}; printf '%s' ${q(changed)}; exit 0; }
${boxGuard(capture, frame, span, `{ ${cleanup}; printf '%s%s' ${q(refused)} "$lectern_guard_frame"; exit 0; }`)}
${this.tmux('paste-buffer', '-p', '-d', '-b', buffer, '-t', pane.id)} || { ${cleanup}; exit 1; }
${echo ? `sleep 0.03\n${capture} || true` : ''}`, { tag: 'agy.paste', input: text });
      const result = stdout.toString('utf8');
      if (result === changed) throw new Error(t('controller.sessionOrTerminalChanged'));
      if (result.startsWith(refused)) {
        if (signal?.aborted) throw new Error(t('composer.btwCancelled'));
        if (attempt < BOX_SHIFT_TRIES) {
          let current = result.slice(refused.length), screen = parseAgyScreen(current);
          if (!composerEmpty(screen, images) && !screen.dialog && !screen.survey && !screen.composer && current.trim()) {
            await this.waitStep(80, signal);
            current = await this.capture(workspace, pane.id);
            screen = parseAgyScreen(current);
          }
          if (composerEmpty(screen, images)) {
            if (attempt > 0) await this.waitStep(60, signal);
            frame = current;
            continue;
          }
        }
        throw new Error(t('controller.sessionOrTerminalChanged'));
      }
      return result;
    }
  }
  /** Paste the image's path alone; agy attaches it (`index` were before it). One agy keeps as text instead (missing,
   * unreadable) is taken back with the images attached so far, and the message is not sent. */
  private async attachImage(workspace: Workspace, pane: AgyPane, frame: string, path: string, index: number) {
    const input = agyPastedPath(path);
    await this.paste(workspace, pane, frame, input, false, index);
    let current = '';
    for (let attempt = 0; attempt < 30; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 100));
      current = await this.capture(workspace, pane.id);
      const screen = parseAgyScreen(current);
      if (screen.attachments === index + 1 && screen.composer?.empty && !screen.dialog) return current;
      if ((screen.attachments ?? 0) > index || screen.dialog) break;
      if (screen.composer && !screen.composer.empty) break;
    }
    await this.discardDraft(workspace, pane, current, input, index).catch(() => {});
    throw new Error(t('agy.imageNotAttached', { name: posix.basename(path) }));
  }
  /** Undo only a recognisable, unchanged paste. An edited draft, a changed
   * attachment count or a different pane belongs to the terminal user. */
  private async discardDraft(workspace: Workspace, pane: AgyPane, frame: string, text: string, images: number) {
    let screen = parseAgyScreen(frame);
    const box = screen.composer;
    if (!box || screen.dialog || screen.survey || (screen.attachments ?? 0) !== images) return;
    if (!box.empty) {
      // Ctrl+U clears only one line. A folded or wrapped draft cannot be verified.
      if (box.folded || box.text.includes('\n') || box.text !== text) return;
      await this.composerKey(workspace, pane, frame, 'C-u',
        next => !next.dialog && !next.survey && !!next.composer && !next.composer.folded && !next.composer.text.includes('\n') && next.composer.text === text && (next.attachments ?? 0) === images);
      if (!images) return;
      for (let attempt = 0; attempt < 15; attempt++) {
        await this.waitStep(100);
        frame = await this.capture(workspace, pane.id);
        screen = parseAgyScreen(frame);
        if (screen.composer?.empty || screen.dialog || screen.survey) break;
      }
    }
    if (!images || !screen.composer?.empty || screen.attachments !== images || screen.busy ||
        screen.dialog || screen.survey || screen.completion || screen.queued.length) return;
    // Two Escapes on an idle empty box remove attachments. Esc during a turn
    // interrupts it, so guard the entire screen including the status rows.
    const escape = this.tmux('send-keys', '-t', pane.id, 'Escape');
    const footer = frame.replace(/\n$/, '').split('\n').length - 1;
    await this.dialogKey(workspace, pane, frame, { top: 0, footer }, { commands: [escape, 'sleep 0.12', escape] });
  }
  /** Two Escapes 0.12 s apart, timed on the target in one command: agy 1.5.29 takes them as one double Esc only when
   * they come about 60–250 ms apart (none at 30 ms or 300 ms), and two commands would also wait out a network round
   * trip between them over SSH. */
  private escapeTwice(workspace: Workspace, paneId: string) {
    const escape = this.tmux('send-keys', '-t', paneId, 'Escape');
    return this.transport.run(workspace, `${escape} && sleep 0.12 && ${escape}`, { tag: 'agy.escape_twice' });
  }
  async turnAction(workspace: Workspace, sessionId: string, paneId: string, panePid: number, action: TurnAction): Promise<TurnActionResult & { restoredDraft?: undefined; partial?: undefined }> {
    // `command` (a /goal during a reply): agy queues it like a message.
    if (action.kind === 'queue' || action.kind === 'steer' || action.kind === 'command') {
      await this.sendMessage(workspace, sessionId, action.text, action.kind === 'steer'); return {};
    }
    if (action.kind === 'sendRestored') { await this.sendRestored(workspace, sessionId, action.text); return {}; }
    if (action.kind === 'flushQueue') { await this.flushQueue(workspace, sessionId, { paneId, pid: panePid }); return {}; }
    if (action.kind === 'withdrawQueue') return this.withdrawQueue(workspace, sessionId, { paneId, pid: panePid });
    if (action.kind !== 'stop') throw new Error(t('agy.unsupported'));
    const { pane, frame } = await this.observe(workspace, sessionId, { paneId, pid: panePid });
    const screen = parseAgyScreen(frame);
    // A message just sent whose reply agy has not drawn yet (send-start.ts) is stopped by Esc as well (1.5.29 takes it
    // once the reply starts); an idle box ignores one Esc.
    const starting = this.starts.pending(paneScope(workspace, pane));
    this.starts.forget(paneScope(workspace, pane));
    // Esc stops a reply; with a dialog open it dismisses that instead (a refused tool also ends the turn).
    if (screen.busy || screen.dialog || starting) await this.keys(workspace, pane.id, 'Escape');
    return {};
  }
  /**
   * "Send queue now": alt+m on agy's empty box, as its own hint under the queue says. agy does not stop the reply; it
   * hands the queued messages over (one USER_INPUT, joined by newlines) once the current step ends, showing "Sending to
   * agent..." under them until then. Only while a reply runs with messages queued and the box empty (alt+m would send
   * a draft instead): the key goes in one command that checks the pane and the queue and box rows as read.
   */
  private async flushQueue(workspace: Workspace, sessionId: string, expected: { paneId: string; pid: number }): Promise<void> {
    const pane = await this.livePane(workspace, sessionId, expected);
    const frame = await this.capture(workspace, pane.id), screen = parseAgyScreen(frame);
    if (screen.queueSending) return;
    const span = queueSpan(frame);
    if (!screen.busy || screen.dialog || !screen.queued.length || !span) throw new Error(t('native.screenChanged'));
    let after: AgyScreen;
    try { after = parseAgyScreen(await this.dialogKey(workspace, pane, frame, span, { keys: ['M-m'] })); }
    catch (error) { if (error instanceof DialogKeyNotSent) throw new Error(t('native.screenChanged')); throw error; }
    for (let attempt = 0; !after.queueSending && after.queued.length; attempt++) {
      if (attempt >= 30) throw new Error(t('native.commandUnconfirmed'));
      await new Promise(resolve => setTimeout(resolve, 100));
      after = parseAgyScreen(await this.capture(workspace, pane.id));
    }
    diagnostic.event('agy.queue_flushed', { workspaceId: workspace.id, sessionId, paneId: pane.id, queued: screen.queued.length });
  }
  /**
   * "Back to the box": agy's Up on the box's top line takes all the queued messages back into its box (joined by
   * newlines; also once alt+m sent them) and the reply goes on. Up in an empty box with nothing queued brings back
   * agy's history instead, and the turn can end (agy sending the queue) between reading the rows and the key: then the
   * box would show the message just sent, the same text. So a letter goes in first, in the same guarded command: Up
   * puts the queue in its place, or (nothing queued any more) leaves it, and the letter means the queue went out.
   * The box is then emptied without Esc (which stops the reply). The text returned is what Lectern queued (the rows
   * show first lines only); the screen's only when the box shows all of it.
   */
  private async withdrawQueue(workspace: Workspace, sessionId: string, expected: { paneId: string; pid: number }): Promise<{ withdrawn?: string; alreadySent?: boolean }> {
    const pane = await this.livePane(workspace, sessionId, expected);
    const scope = paneScope(workspace, pane);
    let rows: string[] = [], after: string | undefined, sentinel = SENTINEL;
    for (let attempt = 0; after === undefined; attempt++) {
      const frame = await this.capture(workspace, pane.id), screen = parseAgyScreen(frame), span = queueSpan(frame);
      // A refused guard, and the rows went with the box still empty: the turn ended and agy sent them (nothing typed).
      if (attempt && !screen.queued.length && screen.composer?.empty && !screen.dialog) { this.forgetQueued(scope, matchQueued(rows, this.queuedSent.get(scope) ?? [])); return { alreadySent: true }; }
      if (!screen.queued.length || !span || screen.dialog || screen.survey || screen.completion || screen.attachments || !screen.composer?.empty)
        throw new Error(t('native.screenChanged'));
      rows = screen.queued;
      // A message that is the letter itself would look like the queue gone: another letter then.
      sentinel = rows.length === 1 && rows[0].trim() === SENTINEL ? 'y' : SENTINEL;
      try {
        after = await this.dialogKey(workspace, pane, frame, span, { commands: [this.tmux('send-keys', '-l', '-t', pane.id, sentinel), this.tmux('send-keys', '-t', pane.id, 'Up')] },
          { holds: `printf '%s\\n' "$lectern_now" | grep -qx ${q(`> ${sentinel}`)}`, polls: 50 });
      } catch (error) {
        if (!(error instanceof DialogKeyNotSent)) throw error;
        if (attempt + 1 >= WITHDRAW_TRIES) throw new Error(t('native.screenChanged'));
        await new Promise(resolve => setTimeout(resolve, 150));
      }
    }
    let screen = parseAgyScreen(after);
    // agy slow to take the Up: the letter still over the queue rows (Up comes before any later key).
    for (let wait = 0; screen.composer?.text === sentinel && screen.queued.length && wait < 20; wait++) {
      await new Promise(resolve => setTimeout(resolve, 100));
      after = await this.capture(workspace, pane.id); screen = parseAgyScreen(after);
    }
    if (screen.composer?.text === sentinel && !screen.composer.folded) {
      if (screen.queued.length) throw new Error(t('native.commandUnconfirmed'));
      // Up found nothing queued: the turn ended as it came and agy had sent the queue. The letter goes again.
      await this.eraseBox(workspace, pane, after, 1);
      this.forgetQueued(scope, matchQueued(rows, this.queuedSent.get(scope) ?? []));
      diagnostic.event('agy.queue_withdraw_late', { workspaceId: workspace.id, sessionId, paneId: pane.id, queued: rows.length });
      return { alreadySent: true };
    }
    if (!screen.composer || screen.composer.empty || screen.queued.length) throw new Error(t('native.commandUnconfirmed'));
    return this.takeWithdrawn(workspace, sessionId, pane, rows, after, screen.composer);
  }
  /** The queue is in agy's box (`frame`): its text as queued, then the box emptied. Lectern's own record of what it
   * queued when every row matches one and the box shows that; else the box itself when it shows all of it, as typed.
   * Neither: the text stays in agy's box for the user (agy.withdrawUnread). */
  private async takeWithdrawn(workspace: Workspace, sessionId: string, pane: AgyPane, rows: string[], frame: string, box: AgyComposer): Promise<{ withdrawn: string }> {
    const scope = paneScope(workspace, pane);
    const matched = matchQueued(rows, this.queuedSent.get(scope) ?? []);
    const recorded = matched.every(text => text !== undefined) ? matched.join('\n') : undefined;
    const source = recorded !== undefined && withdrawnInBox(recorded, box) ? 'record' : composerWhole(frame) ? 'screen' : undefined;
    diagnostic.event('agy.queue_withdrawn', { workspaceId: workspace.id, sessionId, paneId: pane.id, queued: rows.length,
      matched: matched.filter(Boolean).length, folded: box.folded, source: source ?? 'none' });
    if (!source) throw new Error(t('agy.withdrawUnread'));
    const withdrawn = source === 'record' ? recorded! : box.text;
    await this.eraseBox(workspace, pane, frame, Math.max(withdrawn.split('\n').length, box.text.split('\n').length) + 1);
    this.forgetQueued(scope, matched);
    return { withdrawn };
  }
  /**
   * Empty agy's box with no Esc (it would stop the reply) and no Ctrl+C (twice quits agy): from the end of the draft,
   * Ctrl+U (the line up to the cursor) and Backspace (into the line above) for each of `lines` (more do nothing), bound
   * to the box's rows as read (`frame`). Read back until empty; a refused guard or a box not yet empty, again (twice).
   */
  private async eraseBox(workspace: Workspace, pane: AgyPane, frame: string, lines: number): Promise<void> {
    for (let attempt = 0; attempt < 3; attempt++) {
      const span = composerSpan(frame);
      if (!span) throw new Error(t('native.commandUnconfirmed'));
      const commands = [this.tmux('send-keys', '-t', pane.id, 'C-End')];
      for (let left = lines; left > 0; left -= ERASE_CHUNK)
        commands.push(this.tmux('send-keys', '-t', pane.id, ...Array.from({ length: Math.min(left, ERASE_CHUNK) }, () => ['C-u', 'BSpace']).flat()));
      commands.push(this.tmux('send-keys', '-t', pane.id, 'C-u'));
      try { frame = await this.dialogKey(workspace, pane, frame, span, { commands }); }
      catch (error) { if (!(error instanceof DialogKeyNotSent)) throw error; frame = await this.capture(workspace, pane.id); }
      for (let read = 0; read < 10; read++) {
        const box = parseAgyScreen(frame).composer;
        if (box?.empty) return;
        await new Promise(resolve => setTimeout(resolve, 50));
        frame = await this.capture(workspace, pane.id);
      }
    }
    throw new Error(t('native.commandUnconfirmed'));
  }
  private noteQueued(scope: string, text: string) {
    const texts = this.queuedSent.get(scope) ?? [];
    this.queuedSent.set(scope, [...texts, text].slice(-QUEUED_KEPT));
  }
  /** Drop the newest copy of each message taken back or already sent. */
  private forgetQueued(scope: string, texts: (string | undefined)[]) {
    const kept = this.queuedSent.get(scope);
    if (!kept) return;
    for (const text of texts) {
      const at = text === undefined ? -1 : kept.lastIndexOf(text);
      if (at >= 0) kept.splice(at, 1);
    }
    if (!kept.length) this.queuedSent.delete(scope);
  }
  /** Quit agy in this pane (its tmux pane goes). The conversation stays as history once agy named it: returned as the
   * folder lists it now (`rediscover`; quitting closes many and reads nothing afterwards), with its title. */
  async closeSession(workspace: Workspace, sessionId: string, paneId: string, panePid: number, idleOnly = false, rediscover = true): Promise<SessionInfo | null> {
    const pane = (await this.panes(workspace)).find(item => item.id === paneId);
    // A negative PID: closing a listed conversation when quitting, the pane's own PID not known.
    if (pane && (pane.sessionId !== sessionId.toLowerCase() || (!pane.dead && panePid >= 0 && pane.pid !== panePid))) throw new Error(t('controller.sessionOrTerminalChanged'));
    if (pane && idleOnly && agyAlive(pane) && !await this.idle(workspace, pane.id)) throw new Error(t('backend.closeBindingChanged'));
    if (pane) await this.transport.run(workspace, this.tmux('kill-pane', '-t', paneId), { tag: 'agy.close' });
    const scope = paneScope(workspace, { id: paneId, pid: pane?.pid ?? panePid });
    this.starts.forget(scope);
    this.surveys.delete(scope);
    this.rewinding.delete(scope);
    this.queuedSent.delete(scope);
    const conversation = pane?.conversationId ?? this.conversationOf(sessionId);
    if (conversation && conversation !== sessionId) this.alias(sessionId, conversation);
    if (!conversation) return null;
    // The chat replaces its sidebar row with this (App's closeConversation), which the tab and the title bar name
    // too: a placeholder title showed 「新对话」 there until the folder's next read, a renamed one's included.
    const listed = rediscover ? await this.discover(workspace).then(found => found.sessions.find(item => item.id === sessionId), error => {
      diagnostic.event('agy.close.rediscover_failed', { workspaceId: workspace.id, sessionId, error: String(error) }, 'warn');
    }) : undefined;
    return listed ?? { id: sessionId, title: t('backend.newConversation'), path: `agy:${conversation}`, mapping: 'unbound', status: 'history' };
  }
  /** Answer the dialog a card shows (dialog-keys.ts): one round trip to read the pane and screen, then one a key, each
   * bound on the target to the pane and the dialog's rows as last read. True when the dialog closed (the card can go now). */
  async answerPermission(workspace: Workspace, sessionId: string, paneId: string, panePid: number, card: NativePermissionScreen, action: PermissionAction): Promise<boolean> {
    let pane: AgyPane | undefined;
    const started = Date.now();
    const answer = await answerAgyDialog({
      observe: async () => { const seen = await this.observe(workspace, sessionId, { paneId, pid: panePid }); pane = seen.pane; return seen.frame; },
      capture: async () => (await this.transport.run(workspace, `${this.tmux('capture-pane', '-p', '-t', paneId)} 2>/dev/null || true`, { tag: 'agy.capture' })).stdout.toString('utf8'),
      key: (frame, span, send) => this.dialogKey(workspace, pane!, frame, span, send),
    }, card, action);
    diagnostic.event('agy.dialog.answered', { workspaceId: workspace.id, sessionId, question: answer.question, choice: answer.choice, action: action.kind,
      closed: answer.closed, ms: Date.now() - started });
    return answer.closed;
  }
  /** The session's pane (checked as livePane does) and its screen, in one command. */
  private observe(workspace: Workspace, sessionId: string, expected?: { paneId: string; pid: number }) {
    return inputFrame(this.transport, workspace, sessionId, expected ? 'agy.dialog_observe' : 'agy.input_observe',
      agyPaneProbe(this.tmux), this.tmux('capture-pane', '-p', '-t'),
      rows => checkedPane(parseAgyPanes(rows), sessionId, expected), expected);
  }
  /** agy's feedback survey in place of the box (screen.ts readSurvey) goes with 0, as the user asked (it is no question
   * of the conversation's): the pane and the screen read, then 0 in one target command bound to that pane and to the
   * survey's rows as read (dialogKey). True when the box is back. A survey still there is pressed again at most once,
   * SURVEY_RETRY_MS later; after a key whose effect is unknown, not again while it shows. */
  async dismissSurvey(workspace: Workspace, sessionId: string, expected: { paneId: string; pid: number }): Promise<boolean> {
    const scope = paneScope(workspace, { id: expected.paneId, pid: expected.pid });
    // One at a time a pane (a poll and a send can meet here): a second caller gets the first one's outcome.
    const running = this.surveyKeys.get(scope);
    if (running) return running;
    const attempt = this.pressSurvey(workspace, sessionId, expected).finally(() => this.surveyKeys.delete(scope));
    this.surveyKeys.set(scope, attempt);
    return attempt;
  }
  private async pressSurvey(workspace: Workspace, sessionId: string, expected: { paneId: string; pid: number }): Promise<boolean> {
    const scope = paneScope(workspace, { id: expected.paneId, pid: expected.pid });
    const last = this.surveys.get(scope);
    if (last && (last.tries >= SURVEY_TRIES || Date.now() - last.at < SURVEY_RETRY_MS)) return false;
    const seen = await this.observe(workspace, sessionId, expected);
    const survey = parseAgyScreen(seen.frame).survey;
    if (!survey) { this.surveys.delete(scope); return false; }
    const tries = last?.tries ?? 0;
    this.surveys.set(scope, { at: Date.now(), tries });
    let after: string;
    try { after = await this.dialogKey(workspace, seen.pane, seen.frame, survey.span, { keys: ['0'] }); }
    catch (error) {
      // Refused, nothing sent: the next read looks again. Sent with no answer: not again while it shows.
      if (!(error instanceof DialogKeyNotSent)) this.surveys.set(scope, { at: Date.now(), tries: SURVEY_TRIES });
      diagnostic.event('agy.survey.unsent', { workspaceId: workspace.id, sessionId, paneId: expected.paneId, sent: !(error instanceof DialogKeyNotSent) });
      return false;
    }
    this.surveys.set(scope, { at: Date.now(), tries: tries + 1 });
    const screen = parseAgyScreen(after), closed = !screen.survey && !!screen.composer;
    if (closed) this.surveys.delete(scope);
    diagnostic.event('agy.survey.dismissed', { workspaceId: workspace.id, sessionId, paneId: expected.paneId, closed, tries: tries + 1 });
    return closed;
  }
  /** The pane's screen for a key that needs agy's box: a feedback survey over it dismissed first (dismissSurvey). */
  private async boxFrame(workspace: Workspace, sessionId: string, pane: AgyPane, given?: string) {
    const frame = given ?? await this.capture(workspace, pane.id);
    const screen = parseAgyScreen(frame);
    if (!screen.survey || !await this.dismissSurvey(workspace, sessionId, { paneId: pane.id, pid: pane.pid })) return { frame, screen };
    const next = await this.capture(workspace, pane.id);
    return { frame: next, screen: parseAgyScreen(next) };
  }
  private async boxScreen(workspace: Workspace, sessionId: string, pane: AgyPane): Promise<AgyScreen> {
    return (await this.boxFrame(workspace, sessionId, pane)).screen;
  }
  /** Running conversations of a folder with their pane PIDs (quitting). */
  /** The conversations running now (the quit dialog's list), as discovery lists them: agy's title for each, and its
   * state with the background work agy lists under its box (`background`: quitting closes only the idle ones). */
  async runningSessions(workspace: Workspace): Promise<(SessionInfo & { paneId: string; panePid: number })[]> {
    const location = await this.locate(workspace);
    const { panes: all, index } = await this.panesAndIndex(workspace, 'agy.running');
    const panes = all.filter(pane => agyAlive(pane) && this.belongs(pane, location) && pane.sessionId);
    const rows = new Map((index ?? []).map(row => [row.id, row]));
    const states = await this.paneStates(workspace, panes);
    return panes.map(pane => {
      const conversation = this.conversationOf(pane.sessionId!, pane), row = conversation ? rows.get(conversation) : undefined;
      return { id: pane.sessionId!, title: row?.title || row?.preview || t('backend.newConversation'), ...(row?.title ? { titleSource: 'ai' as const } : row?.preview ? { titleSource: 'prompt' as const } : {}), paneId: pane.id, panePid: pane.pid,
        mapping: 'exact' as const, status: 'unknown' as const, ...states.get(pane.id) };
    });
  }
  /** The pane keys may go to (terminal takeover): agy running there, the PID the caller verified. */
  async paneOf(workspace: Workspace, sessionId: string, pid?: number): Promise<{ id: string; pid: number }> {
    const pane = await this.livePane(workspace, sessionId);
    if (pid !== undefined && pane.pid !== pid) throw new Error('Terminal pane process changed; enable control again before sending input');
    return { id: pane.id, pid: pane.pid };
  }
  /** Whether the conversation is idle now (closing idle ones when quitting): no reply, no queue, no background task or subagent. */
  async idle(workspace: Workspace, paneId: string): Promise<boolean> {
    const screen = parseAgyScreen(await this.capture(workspace, paneId));
    return !!screen.composer && !screen.busy && !screen.queued.length && !screen.tasks && !screen.subagents;
  }
  /** `agy models` (one "id<TAB>name" row per variant, from the user's login or gateway), grouped into models with
   * their reasoning efforts, and `agy -p /model` (no agent turn, no quota): the model and effort a new session
   * starts with. `file`: a conversation's settings file, whose `model` a launch with it starts on. An enterprise
   * model gateway is what agy itself goes by: AGY_LLM_GATEWAY_URL set and not empty in its environment (agy 1.5.27
   * reads no .env file or setting for it, and takes it over any sign-in). */
  async modelCatalog(workspace: Workspace, file: string | null = null): Promise<ModelCatalog> {
    const settings = normalizeSettingsPath(file);
    const agy = `${q(this.command)}${settings ? ` --settings ${settingsPathExpression(settings)}` : ''}`;
    const { stdout } = await this.transport.run(workspace, `cd "$HOME" || exit 1
${q(this.command)} --version 2>/dev/null | head -n 1
printf '\\0'
${boundedProbe(`${agy} models </dev/null 2>/dev/null`)}
printf '\\0'
${boundedProbe(`${agy} -p /model --output-format json </dev/null 2>/dev/null`)}
printf '\\0'
case "\${AGY_LLM_GATEWAY_URL:-}" in ('') printf none ;; (*) printf gateway ;; esac
printf '\\0'
head -c ${SAVED_LIMIT} ${expandPath(AGY_SETTINGS)} 2>/dev/null
printf '\\0'
${settings ? `head -c ${SAVED_LIMIT} ${settingsPathExpression(settings)} 2>/dev/null` : ':'}`,
      { tag: 'agy.models', cancelOnDispose: true, timeoutMs: 70_000, maxBytes: 1024 * 1024 });
    const [version, list = '', current = '', route = '', own = '', custom = ''] = stdout.toString('utf8').split('\0');
    // The Orchestrator's Planner and Executor, saved where agy keeps them: read with the list, so a list read again
    // after a switch has them too.
    const catalog = agyModelCatalog(list, current, /^\d+\.\d+\.\d+/.test(version.trim()) ? version.trim() : undefined, route.trim() === 'gateway',
      agyOrchestratorSettings(own, custom));
    if (!catalog.models.length) throw new Error(t('conversationSettings.cliFailed', agentWords('agy')));
    for (const row of parseAgyModelList(list)) this.modelNames.set(row.id, row.label);
    this.variantLists.set(this.machine(workspace), catalog.gateway ? [] : parseAgyModelList(list));
    return catalog;
  }
  /** The machine's own skills agy offers in this folder (its `/` menu besides the built-ins): `agy -p /skills`, which
   * answers without an agent turn or quota, run in the folder as agy finds skills from there up to the repository. */
  async skillCatalog(workspace: Workspace): Promise<CompletionItem[]> {
    const { stdout } = await this.transport.run(workspace, `cd ${expandPath(workspace.cwd)} || exit 1
printf '%s\\0' "$HOME"
${boundedProbe(`${q(this.command)} -p /skills --output-format json </dev/null 2>/dev/null`, 40)}`, { tag: 'agy.skills', cancelOnDispose: true, timeoutMs: 50_000, maxBytes: 4 * 1024 * 1024 });
    const text = stdout.toString('utf8'), at = text.indexOf('\0');
    if (at < 0) throw new Error(t('agy.skillsUnreadable'));
    return agySkillItems(text.slice(at + 1), text.slice(0, at));
  }
  /** "发现会话": the folders agy's conversations on a machine worked in (its summaries index), and which still exist. */
  async scanHistory(target: Pick<Workspace, 'kind' | 'host' | 'port'>): Promise<HistoryScan> {
    const workspace: Workspace = { id: 'agy-history', name: 'History discovery', cwd: '~', kind: target.kind, host: target.host, port: target.port, agent: 'agy' };
    const { stdout } = await this.transport.run(workspace, agyConversationsScript(), { tag: 'agy.history', timeoutMs: 60_000, maxBytes: 16 * 1024 * 1024 });
    const conversations = parseAgyConversations(stdout.toString('utf8'));
    if (!conversations) throw new Error(t('agy.historyIndexUnreadable'));
    const folders = [...new Set(conversations.flatMap(conversation => conversation.folders))].slice(0, 1000);
    const { stdout: found } = await this.transport.run(workspace, foldersExistScript(folders), { tag: 'agy.history.folders', timeoutMs: 30_000 });
    const there = new Set(folders.filter((_, index) => found.toString('ascii')[index] === '1'));
    const scan = agyHistoryProjects(conversations.filter(conversation => conversation.folders.some(folder => folders.includes(folder))), folder => there.has(folder));
    return { ...scan, truncated: scan.truncated || folders.length >= 1000 };
  }
  /** Switch the running session's model or reasoning effort with agy's one-step commands: `/model <id>` (a base
   * model id takes the family's default effort, as agy's picker does) or `/effort <level>`, typed into the idle,
   * empty box and checked there before Enter; done when the status line reports it. agy saves either as the default
   * of new sessions. */
  async switchSetting(workspace: Workspace, sessionId: string, expectedPid: number | undefined, kind: 'model' | 'effort', value: string, label: string): Promise<void> {
    if (!/^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,199}$/.test(value)) throw new Error(t('controller.nativeMenuChanged'));
    const pane = await this.livePane(workspace, sessionId);
    if (expectedPid !== undefined && pane.pid !== expectedPid) throw new Error(t('controller.sessionOrTerminalChanged'));
    const before = await this.boxScreen(workspace, sessionId, pane);
    if (!before.composer?.empty || before.busy || before.dialog) throw new Error(t('controller.confirmIdleEmpty'));
    const command = `/${kind} ${value}`;
    await this.transport.run(workspace, this.tmux('send-keys', '-t', pane.id, '-l', command), { tag: `agy.${kind}` });
    let typed = false, box = '', echoes = 0;
    for (let attempt = 0; attempt < 20 && !typed; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 100));
      const frame = await this.capture(workspace, pane.id), screen = parseAgyScreen(frame);
      echoes = switchEchoes(frame, kind);
      box = screen.composer?.text.trim() ?? '';
      typed = !screen.dialog && !screen.busy && box === command;
    }
    if (!typed) {
      // Only what was typed here is taken back (a narrow box wraps it), with Ctrl+U: agy 1.5.27 keeps a slash command
      // whose completion list is open through two Esc. Seen gone from the box, or said to be still there.
      if (box && squash(command).startsWith(squash(box)) && !await this.clearLine(workspace, pane.id)) throw new Error(t('agy.commandLeftInBox', { command }));
      throw new Error(t('agy.dialogChanged'));
    }
    await this.keys(workspace, pane.id, 'Enter');
    // A model: by the name the list gives that id when it names no effort ("Orchestrator (Neon)", which other variants
    // share a row with); a model with efforts by its row's name, at whatever effort agy gives it.
    const listed = this.modelNames.get(value), exact = listed && !agyModelName(listed).effort ? listed : undefined;
    const matches = (status: AgyStatus | undefined) => kind === 'effort' ? status?.effort?.toLowerCase() === value
      : !!status && (status.modelId === value || (exact ? [status.modelId, status.modelName].includes(exact)
        : [status.modelId, status.modelName, status.modelName && agyModelName(status.modelName).base, status.modelName && agyModelFamily(status.modelName)].includes(label)));
    for (let attempt = 0; attempt < 50; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 200));
      const { stdout } = await this.transport.run(workspace, readAgyStatusSample(pane.id, this.socket), { tag: `agy.${kind}.status` });
      if (matches(decodeAgyStatus(stdout.toString('ascii').replace(/\0$/, '')))) return;
      // agy answers a refused switch under the command's echo ("gemini-4-carbon has no "xhigh" effort …").
      const refusal = switchRefusal(await this.capture(workspace, pane.id), kind, echoes);
      if (refusal) throw new Error(refusal);
    }
    throw new Error(t('controller.processChangedConfirm'));
  }
  /** agy's rewind (chat only): /rewind, the prompt's row found by its words and the prompts after it, the arrow
   * keys up to it (focus checked), Enter. agy puts the prompt back into its box and forgets what came after. */
  async rewindTo(workspace: Workspace, sessionId: string, paneId: string, panePid: number, prompts: string[]): Promise<{ restoredDraft: string }> {
    const pane = await this.livePane(workspace, sessionId, { paneId, pid: panePid });
    const before = await this.boxScreen(workspace, sessionId, pane);
    if (!before.composer?.empty || before.busy || before.dialog) throw new Error(t('controller.confirmIdleEmpty'));
    await this.transport.run(workspace, this.tmux('send-keys', '-t', pane.id, '-l', '/rewind'), { tag: 'agy.rewind' });
    await new Promise(resolve => setTimeout(resolve, 300));
    await this.keys(workspace, pane.id, 'Enter');
    const menu = async () => parseAgyRewindMenu(await this.capture(workspace, pane.id));
    let shown: AgyMenu | undefined;
    for (let attempt = 0; attempt < 30 && !shown; attempt++) { await new Promise(resolve => setTimeout(resolve, 100)); shown = await menu(); }
    if (!shown) throw new Error(t('agy.dialogChanged'));
    // From "(current)" one row up at a time (a long list scrolls): the prompt is the prompts.length-th prompt row
    // from the bottom (slash command rows, which Lectern does not list, are passed over); its words must match.
    let menuNow = shown, prompt = 0, steps = 0;
    const focusedRow = () => menuNow.rows.find(row => row.focused);
    if (!focusedRow()?.current) { await this.keys(workspace, pane.id, 'Escape'); throw new Error(t('agy.dialogChanged')); }
    // The focus moved when the visible rows or the focused one changed (rows can repeat words).
    const shape = (list: AgyMenu) => JSON.stringify(list.rows.map(row => [row.label, row.focused]));
    while (prompt < prompts.length) {
      const before = shape(menuNow);
      await this.keys(workspace, pane.id, 'Up');
      let moved: AgyMenu | undefined;
      for (let attempt = 0; attempt < 20 && !moved; attempt++) {
        await new Promise(resolve => setTimeout(resolve, 60));
        const next = await menu();
        if (next && shape(next) !== before) moved = next;
      }
      // Not moved: the top of the list, so the prompt is not in it.
      if (!moved || ++steps > 1000) { await this.keys(workspace, pane.id, 'Escape'); throw new Error(t('controller.rewindTargetUnverified')); }
      menuNow = moved;
      if (!rewindCommandRow(focusedRow()?.label ?? '')) prompt++;
    }
    if (!rewindRowIs(focusedRow()?.label ?? '', prompts[0])) { await this.keys(workspace, pane.id, 'Escape'); throw new Error(t('controller.rewindTargetUnverified')); }
    // Rewinding to the first prompt empties the conversation: agy names the new one only once the next message goes
    // (it can be minutes away), so the pane follows whenever that comes; other rewinds keep the conversation.
    const first = menuNow.from === 1 && !!menuNow.rows[0]?.focused;
    this.rewinding.set(paneScope(workspace, pane), first ? Number.POSITIVE_INFINITY : Date.now() + 15_000);
    await this.keys(workspace, pane.id, 'Enter');
    for (let attempt = 0; attempt < 30; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 100));
      const box = parseAgyScreen(await this.capture(workspace, pane.id)).composer;
      if (box && !box.empty) return { restoredDraft: prompts[0] };
    }
    throw new Error(t('controller.restoreDraftUnchecked'));
  }
  /** Send what Lectern's box holds in place of a prompt a rewind put back: agy's box emptied (two Esc), then sent. */
  async sendRestored(workspace: Workspace, sessionId: string, text: string): Promise<void> {
    const pane = await this.livePane(workspace, sessionId);
    const box = parseAgyScreen(await this.capture(workspace, pane.id)).composer;
    if (box && !box.empty && !await this.clearBox(workspace, pane.id)) throw new Error(t('agy.draftInBox'));
    await this.sendMessage(workspace, sessionId, text);
  }
  /** Empty agy's box with two Escapes about 0.1 s apart (never Ctrl+C: twice quits agy). Only for a box with
   * text in it: an empty one with history opens the rewind list instead. */
  /** Ctrl+U empties agy's box (a slash command with its completion list open too); true once the screen shows it empty. */
  private async clearLine(workspace: Workspace, paneId: string): Promise<boolean> {
    await this.keys(workspace, paneId, 'C-u');
    for (let attempt = 0; attempt < 15; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 100));
      if (parseAgyScreen(await this.capture(workspace, paneId)).composer?.empty) return true;
    }
    return false;
  }
  private async clearBox(workspace: Workspace, paneId: string): Promise<boolean> {
    // Once more if the text is still there (a busy target can stretch the gap): never on an empty box, where two
    // Escapes open the rewind list.
    for (let round = 0; round < 2; round++) {
      await this.escapeTwice(workspace, paneId);
      let box: AgyScreen['composer'];
      for (let attempt = 0; attempt < 10; attempt++) {
        await new Promise(resolve => setTimeout(resolve, 100));
        box = parseAgyScreen(await this.capture(workspace, paneId)).composer;
        if (box?.empty) return true;
      }
      if (!box) return false;
    }
    return false;
  }
  /** Wait `ms` ms, resolving early if `signal` aborts. */
  private waitStep(ms: number, signal?: AbortSignal) {
    if (!signal) return new Promise<void>(resolve => setTimeout(resolve, ms));
    if (signal.aborted) return Promise.resolve();
    return new Promise<void>(resolve => {
      const timer = setTimeout(() => { signal.removeEventListener('abort', onAbort); resolve(); }, ms);
      const onAbort = () => { clearTimeout(timer); resolve(); };
      signal.addEventListener('abort', onAbort, { once: true });
    });
  }
  /** Dismiss an open /btw overlay on `paneId` and wait briefly until it disappears. */
  private async dismissBtw(workspace: Workspace, paneId: string) {
    if (!parseAgyBtw(await this.capture(workspace, paneId))) return;
    await this.keys(workspace, paneId, 'Escape');
    for (let i = 0; i < 12; i++) {
      await new Promise(resolve => setTimeout(resolve, 150));
      if (!parseAgyBtw(await this.capture(workspace, paneId))) return;
    }
  }
  /** Scroll through an expanded, scrollable agy /btw overlay using its exact 1-based `(start-end of total)` range. */
  private async collectAgyBtwScroll(workspace: Workspace, paneId: string, initial: AgyBtw, signal?: AbortSignal): Promise<string[]> {
    const initWin = initial.scroll!.end - initial.scroll!.start + 1;
    // Pinned tool-summary header rows ("Called N tool (...)" + blank) sit above the scrolled body and are excluded from agy's (start-end of total).
    const prefix = initial.answer.slice(0, Math.max(0, initial.answer.length - initWin));
    const collected: (string | undefined)[] = Array(initial.scroll!.total);
    const record = (block: AgyBtw) => {
      const s = block.scroll!, win = s.end - s.start + 1;
      const body = block.answer.slice(Math.max(0, block.answer.length - win));
      const count = Math.min(body.length, win);
      for (let i = 0; i < count; i++) collected[s.start - 1 + i] = body[i];
    };
    record(initial);
    let cur = initial;
    for (let page = 0; cur.scroll && cur.scroll.end < cur.scroll.total && page < 400; page++) {
      if (signal?.aborted) throw new Error(t('composer.btwCancelled'));
      const { start, end, total: curTotal } = cur.scroll;
      const step = Math.min(curTotal - end, Math.max(1, end - start - 1), 50);
      await this.keys(workspace, paneId, ...Array<string>(step).fill('Down'));
      let moved: AgyBtw | undefined;
      for (let wait = 0; wait < 20; wait++) {
        await this.waitStep(150, signal);
        if (signal?.aborted) throw new Error(t('composer.btwCancelled'));
        const next = parseAgyBtw(await this.capture(workspace, paneId));
        if (!next) throw new Error(t('composer.btwCancelled'));
        if (next.scroll && (next.scroll.start > start || next.scroll.end >= next.scroll.total)) { moved = next; break; }
      }
      if (!moved?.scroll) break;
      if (moved.scroll.total > collected.length) collected.length = moved.scroll.total;
      record(moved);
      cur = moved;
    }
    const out = [...prefix, ...collected.map(row => row ?? '')];
    while (out.length && !out.at(-1)!.trim()) out.pop();
    return out;
  }
  /** agy's /btw: the side question typed and entered, its answer read once complete (expanded with Tab, scrolled when
   * taller than the viewport), then dismissed with Esc. The main turn goes on meanwhile. */
  async askBtw(workspace: Workspace, sessionId: string, paneId: string, panePid: number, question: string, signal?: AbortSignal): Promise<string[]> {
    if (signal?.aborted) throw new Error(t('composer.btwCancelled'));
    const { pane, frame: rawBefore } = await this.observe(workspace, sessionId, { paneId, pid: panePid });
    const existing = parseAgyBtw(rawBefore);
    if (existing?.answering) throw new Error(t('controller.btwAnswering', agentWords('agy')));
    if (existing) await this.dismissBtw(workspace, pane.id);
    const { screen, frame } = await this.boxFrame(workspace, sessionId, pane, existing ? undefined : rawBefore);
    if (!screen.composer?.empty || screen.dialog || screen.attachments) throw new Error(t('controller.confirmIdleEmpty'));
    const line = question.replace(/\s+/gu, ' ').trim();
    const landed = await this.pasteMessage(workspace, pane, frame, `/btw ${line}`, 0, signal);
    await this.composerKey(workspace, pane, landed, 'Enter', next => composerLanded(next, `/btw ${line}`, 0), signal);
    let last: AgyBtw | undefined, stable = 0, expanded = false, opened = false, missing = 0;
    const started = Date.now();
    try {
      while (stable < 2) {
        await this.waitStep(250, signal);
        if (signal?.aborted) throw new Error(t('composer.btwCancelled'));
        const current = await this.capture(workspace, pane.id);
        const block = parseAgyBtw(current);
        if (block) { opened = true; missing = 0; }
        else if (opened) { if (++missing >= 3) throw new Error(t('composer.btwCancelled')); continue; }
        else if (Date.now() - started > 15_000) {
          await this.discardDraft(workspace, pane, current, `/btw ${line}`, 0).catch(() => {});
          throw new Error(t('agy.btwNotOpened'));
        }
        else continue;
        if (Date.now() - started > 600_000) throw new Error(t('composer.btwFailed'));
        if (!block.complete) { stable = 0; last = block; continue; }
        if (block.error) throw new Error(block.error);
        if (block.truncated && !expanded) { expanded = true; await this.keys(workspace, pane.id, 'Tab'); stable = 0; last = undefined; continue; }
        stable = last && JSON.stringify(last.answer) === JSON.stringify(block.answer) && JSON.stringify(last.scroll) === JSON.stringify(block.scroll) ? stable + 1 : 0;
        last = block;
      }
      if (!last?.complete) throw new Error(t('composer.btwFailed'));
      return last.scroll ? await this.collectAgyBtwScroll(workspace, pane.id, last, signal) : last.answer;
    } finally {
      await this.dismissBtw(workspace, pane.id).catch(() => {});
    }
  }
}

/** The session's running pane among `panes`, as keys may go to it: agy alive there, the expected pane and process. */
/** What a guarded key command sends (dialogKey): named keys, literal text, or tmux commands run one after another. */
type DialogSend = { keys: string[] } | { text: string } | { commands: string[] };
/** The letter typed before Up when taking the queue back (withdrawQueue): Up on the box's top line puts the queue in
 * place of a draft, and leaves a draft alone with nothing queued, where in an empty box it brings back agy's history. */
const SENTINEL = 'x';
/** Guard refusals (a Tip row came or went, the spinner's label moved into the rows) read again and tried again. */
const WITHDRAW_TRIES = 4;
/** Ctrl+U and Backspace pairs per send-keys when emptying the box (eraseBox). */
const ERASE_CHUNK = 64;
/** Queued messages kept per pane (AgyBackend.queuedSent). */
const QUEUED_KEPT = 32;
function checkedPane(panes: AgyPane[], sessionId: string, expected?: { paneId: string; pid: number }): AgyPane {
  const pane = panes.find(item => item.sessionId === sessionId.toLowerCase());
  if (!pane || pane.dead) throw new Error(t('agy.noPane'));
  if (!agyAlive(pane)) throw new Error(t('agy.notAgy'));
  if (expected && (expected.paneId !== pane.id || expected.pid !== pane.pid)) throw new Error(t('controller.sessionOrTerminalChanged'));
  return pane;
}
/** After a dialog key, the same command reads the screen again once it changed: every 20 ms, at most this often. */
const REDRAW_POLLS = 40;
/** Guard refusals (box shifted by streaming output or startup redraw) read again and tried again. */
const BOX_SHIFT_TRIES = 4;
/** Validate only the relevant rows so streaming output elsewhere cannot reject a key. */
function boxGuard(capture: string, frame: string, span: { top: number; footer: number }, refuse: string): string {
  return `lectern_guard_frame=$(${capture}; printf .)
lectern_guard_frame=\${lectern_guard_frame%.}
lectern_digest=$(printf '%s' "$lectern_guard_frame" | sed -n '${span.top + 1},${span.footer + 1}p' | sed 's/ *$//' | { if command -v sha256sum >/dev/null 2>&1; then sha256sum; else shasum -a 256; fi; })
[ "\${lectern_digest%% *}" = ${q(spanDigest(frame, span))} ] || ${refuse}`;
}
function composerEmpty(screen: AgyScreen, images: number): boolean {
  return !screen.dialog && !screen.survey && !!screen.composer?.empty && (screen.attachments ?? 0) === images;
}
function composerLanded(screen: AgyScreen, text: string, images: number): boolean {
  const box = screen.composer, want = squash(text), shown = box && squash(box.text);
  return !screen.dialog && !screen.survey && !!box && (screen.attachments ?? 0) === images
    && (!screen.completion || text.trimStart().startsWith('/'))
    && (box.folded || shown === want || !!(shown && want.endsWith(shown) && box.text.includes('\n')));
}
/** The digest a key's guard compares: rows `span` of a plain capture, trailing spaces dropped. */
export function spanDigest(frame: string, span: { top: number; footer: number }): string {
  const rows = frame.replace(/\n$/, '').split('\n').slice(span.top, span.footer + 1).map(row => row.replace(/ +$/, ''));
  return createHash('sha256').update(rows.length ? rows.join('\n') + '\n' : '').digest('hex');
}

/** `commands` (foreground commands still running: tool_use id → command line) after `records`: a Bash call joins, its
 * result ends it (also its going on in the background). At most 8, the latest. */
export function foregroundCommands(commands: Map<string, string>, records: JsonRecord[]): Map<string, string> {
  for (const record of records) {
    const content = (record.message as { content?: unknown } | undefined)?.content;
    if (!Array.isArray(content)) continue;
    for (const block of content as { type?: string; id?: string; name?: string; input?: { command?: unknown }; tool_use_id?: string }[]) {
      if (record.type === 'assistant' && block.type === 'tool_use' && block.name === 'Bash' && block.id && typeof block.input?.command === 'string')
        commands.set(block.id, block.input.command);
      else if (record.type === 'user' && block.type === 'tool_result' && block.tool_use_id) commands.delete(block.tool_use_id);
    }
  }
  while (commands.size > 8) commands.delete(commands.keys().next().value!);
  return commands;
}

/** The answer under the last `/model` or `/effort` echo when it is not a switch ("Model set to …"), once there are
 * more echoes on screen than `before` (an older refusal is not this one's). */
export function switchRefusal(screen: string, kind: 'model' | 'effort', before: number): string | undefined {
  const lines = screen.split('\n').map(line => line.trimEnd());
  const echoes = lines.flatMap((line, index) => line.trim() === `> /${kind}` ? [index] : []);
  if (echoes.length <= before) return;
  const answer = /^\s*⎿\s+(.+)$/.exec(lines[echoes[echoes.length - 1] + 1] ?? '')?.[1].trim();
  return answer && !/^(?:Model|Effort) (?:already )?set to\b/.test(answer) ? answer : undefined;
}
/** How many `/model` or `/effort` echoes a screen shows. */
export const switchEchoes = (screen: string, kind: 'model' | 'effort') => screen.split('\n').filter(line => line.trim() === `> /${kind}`).length;
