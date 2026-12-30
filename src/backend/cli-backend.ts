// What a CLI other than Claude Code implements for Lectern: Backend (index.ts) runs Claude Code itself and hands a
// folder of another CLI (Workspace.agent, shared/cli-kinds.ts) to that CLI's backend, looked up by the folder's CLI
// (Backend.cli). Antigravity CLI's is AgyBackend (src/agy/backend.ts), Codex CLI's CodexBackend (src/codex/backend.ts). Each reuses Backend's
// Transport, tmux and pane helpers and translates its own transcripts into Claude Code shaped records, so the
// transcript store, the message display, paging, search and the turn rail stay the same for every CLI.
import type { ReadResult, SubagentRead } from './index';
import type { HistoryCursor, HistoryPage, LiveCursor } from './transcript-pages';
import type { TaskOutputRead, TaskOutputWindow } from './task-output-files';
import type { ActivityReadTarget } from '../core/session-activity';
import type { TurnAction, TurnActionResult } from '../shared/turn-controls';
import type { NativePermissionScreen, PermissionAction } from '../shared/native-permission';
import type { NativeQuestionScreen } from '../shared/native-question';
import type { QuestionAction } from '../shared/question-action';
import type { LaunchChoices, ModelCatalog } from '../shared/model-catalog';
import type { SettingsFileValidation } from '../shared/conversation-settings';
import type { CompletionItem, HistoryScan, ReplyBaselines, ResumedSession, SessionInfo, SubagentFile, TurnScan, Workspace, WorkspaceDiscovery } from '../shared/types';
import type { AgyRead } from '../agy/backend';
import type { CodexRead } from '../codex/adapter';

/** A CLI's own reading of its screen and state, carried by ReadResult.cli to the controller, which reads it through
 * that CLI's screen adapter (cli-screen.ts). One member per CLI. */
export type CliRead = { kind: 'agy'; read: AgyRead } | { kind: 'codex'; read: CodexRead };

export interface CliBackend {
  // Discovery and sessions.
  /** The folder's conversations: saved and running, with `baselines` for the sidebar's unread markers. */
  discover(workspace: Workspace, baselines?: ReplyBaselines): Promise<WorkspaceDiscovery>;
  /** "Discover conversations": the machine's project folders with conversations of this CLI. */
  scanHistory(target: Pick<Workspace, 'kind' | 'host' | 'port'>): Promise<HistoryScan>;
  /** The conversations running in the folder now, with their panes (for quitting). */
  runningSessions(workspace: Workspace): Promise<(SessionInfo & { paneId: string; panePid: number })[]>;
  /** The live pane of a conversation (checked against `pid` when given); throws when it runs nowhere. */
  paneOf(workspace: Workspace, sessionId: string, pid?: number): Promise<{ id: string; pid: number }>;
  /** A new conversation (`launch.id`: Lectern's id for it), started with `choices` and the settings `file`; `bypass`: with full access. */
  createSession(workspace: Workspace, launch?: { id: string }, choices?: LaunchChoices, file?: string | null, bypass?: boolean): Promise<ResumedSession>;
  /** A saved conversation started again; `bypass`: with full access. */
  resumeSession(workspace: Workspace, sessionId: string, bypass?: boolean, file?: string | null, choices?: LaunchChoices): Promise<ResumedSession>;
  /** The running conversation restarted with other launch `choices` (a CLI that takes them only at launch). */
  relaunch(workspace: Workspace, sessionId: string, expected: { paneId: string; pid: number }, choices: LaunchChoices, bypass: boolean, file: string | null): Promise<SessionInfo>;
  /** Quit the CLI in its pane after checking it is still that conversation; `idleOnly`: only while it is idle. */
  closeSession(workspace: Workspace, sessionId: string, paneId: string, panePid: number, idleOnly?: boolean, rediscover?: boolean): Promise<SessionInfo | null>;
  renameSession(workspace: Workspace, sessionId: string, value: string): Promise<SessionInfo>;
  forkSession(workspace: Workspace, sessionId: string, paneId: string, panePid: number): Promise<{ original: SessionInfo; fork: SessionInfo }>;

  // Reading.
  /** The conversation's new records (Claude Code shaped), its pane and status, and its screen as `cli` (CliRead). */
  readSession(workspace: Workspace, sessionId: string, again?: boolean, listSubagents?: boolean, activityTargets?: ActivityReadTarget[], signal?: AbortSignal): Promise<ReadResult>;
  readOlderHistory(workspace: Workspace, sessionId: string, cursor: HistoryCursor, sizeMiB?: number): Promise<HistoryPage>;
  /** The last goal record before the first page, if any (controller.ts probeGoal). */
  readGoalBefore?(workspace: Workspace, sessionId: string, cursor: HistoryCursor): Promise<import('../core/jsonl').JsonRecord | undefined>;
  /** The turns older than `cursor` for the turn rail, walked back from `tip`. */
  turnIndex(workspace: Workspace, sessionId: string, cursor: HistoryCursor, tip: string): Promise<TurnScan>;
  /** A window of a background command's output. */
  readTaskOutput(workspace: Workspace, sessionId: string, taskId: string, window: TaskOutputWindow): Promise<TaskOutputRead>;
  listSubagents(workspace: Workspace, sessionId: string): Promise<SubagentFile[]>;
  readSubagent(workspace: Workspace, sessionId: string, agentId: string, cursor?: LiveCursor, signal?: AbortSignal): Promise<SubagentRead>;
  readSubagentOlder(workspace: Workspace, sessionId: string, agentId: string, cursor: HistoryCursor, sizeMiB?: number): Promise<HistoryPage>;
  /** Forget where the conversation's reads were: the next read starts over (a reload, a retry). */
  invalidateWorkspace(workspaceId: string): void;
  resetRead(workspaceId: string, sessionId: string): void;
  /** What it leaves on the machines it read to tidy as the app quits (Codex's .zst copies). */
  dispose?(): Promise<void>;

  // Input.
  sendMessage(workspace: Workspace, sessionId: string, text: string): Promise<void>;
  /** Stop, queue, steer, send the queue now, withdraw the queue, a command typed during a reply (TurnAction). */
  turnAction(workspace: Workspace, sessionId: string, paneId: string, panePid: number, action: TurnAction): Promise<TurnActionResult & { restoredDraft?: undefined; partial?: undefined }>;
  /** Answer the dialog the screen showed (`card`): a tool's permission, a question, a folder's trust. */
  answerPermission(workspace: Workspace, sessionId: string, paneId: string, panePid: number, card: NativePermissionScreen, action: PermissionAction): Promise<boolean>;
  /** A click on the question card (its adapter's `question`); true when the dialog closed. */
  answerQuestion?(workspace: Workspace, sessionId: string, paneId: string, panePid: number, card: NativeQuestionScreen, action: QuestionAction): Promise<boolean>;
  /** Codex CLI: a click on a card of non-blocking questions (shared/codex-async.ts); what became of the question. */
  answerAsyncQuestion?(workspace: Workspace, sessionId: string, paneId: string, panePid: number, target: import('../shared/codex-async').AsyncQuestionTarget,
    action: import('../shared/codex-async').AsyncQuestionAction): Promise<import('../shared/codex-async').AsyncSettled>;
  /** Rewind to the first of `prompts` (the rest are the prompts after it); the prompt goes back into the CLI's box. */
  rewindTo(workspace: Workspace, sessionId: string, paneId: string, panePid: number, prompts: string[]): Promise<{ restoredDraft: string }>;
  /** A /btw side question and its answer's lines. */
  askBtw(workspace: Workspace, sessionId: string, paneId: string, panePid: number, question: string, signal?: AbortSignal): Promise<string[]>;
  /** Switch the running conversation's model or effort to `value` (`label` as its menu shows it). */
  switchSetting(workspace: Workspace, sessionId: string, expectedPid: number | undefined, kind: 'model' | 'effort', value: string, label: string): Promise<void>;

  // Settings and catalogs.
  modelCatalog(workspace: Workspace, file?: string | null): Promise<ModelCatalog>;
  /** The machine's skills, for the `/` list (shared/cli-commands.ts). */
  skillCatalog(workspace: Workspace): Promise<CompletionItem[]>;
  inspectSettings(workspace: Workspace, file: string | null, launch?: boolean): Promise<SettingsFileValidation>;
  validateSettings(workspace: Workspace, file: string | null): Promise<{ validation: SettingsFileValidation; catalog?: ModelCatalog }>;
}
