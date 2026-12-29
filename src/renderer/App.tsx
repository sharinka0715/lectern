import { SettingsFileEditor, SettingsOverrideDialog, type OverrideDecision } from './ConversationSettingsDialog';
import type { SettingsOverrideSource } from '../shared/conversation-settings';
import { SettingsPane } from "./SettingsPane";
import { UsagePane } from "./UsagePane";
import { focusSettingsSearch, openSettingsTab, openUsageTab } from "./settings-navigation";
import { defaultPetPreferences } from "../shared/pet";
import { WindowTitlebar } from "./WindowTitlebar";
import { SplitWorkspace } from "./SplitWorkspace";
import { archiveKey, archiveSession, chatTabIn, closeChatTab, closeChatTabs, closeSplit, closeTabsOutside, currentWindowId, desktopState, focusChat, forgetProject, initWindowBootstrap, isSpecialTab, keepChatTab, keepChatTabs, openChat, orderProjects, pruneSidebarFolds, receiveTabState, reloadDesktopThemePreferences, removeTabByTarget, retitleTabs, sameChat, setDesktop, setSidebarFolds, showChat, shownIn, sidebarFoldsKept, sidebarGroups, sidebarMerged, sidePanel, sidePanelFor, SPECIAL_TAB_WORKSPACE, specialTabKind, splitChat, unfocusedChat, updateSidePanel, useDesktopState, type AgentKind, type ChatTarget } from "./desktop-state";
import { closedSide } from "./tabs/side-layout";
import { sessionScopeKey } from "./tabs/session-layout";
import { draftMember, editMember, folderGroups, groupOf, groupOpen, mergedConnections } from "./sidebar-merge";
import { SidebarLayoutPrompt } from "./SidebarLayoutPrompt";
import { compareSidebarSessions } from "./sidebar-status";
import { tabLabel, tabTitle } from "./chat-tabs";
import { computeHoverSlotIndex } from "./tabs/tab-drag-math";
import { ChartColumn, Columns2, Download, Laptop, Moon, PanelLeft, Rows2, ScrollText, Search, Settings2, Sparkles, Sun, SunMoon } from "lucide-react";
import { CollapseAllIcon } from "./CollapseAllIcon";
import { HarnessSwitch, type HarnessView } from "./HarnessSwitch";
import { ServerPlusIcon } from "./ServerPlusIcon";
import { openCommandCenter } from "./CommandCenter";
import type { PickAction } from "./command-center";
import { agentMarks } from "./agent-marks";
import { machineMenu } from "./sidebar-menus";
import "./workbench-layout.css";
import type { ChatView, ResumedSession } from "../shared/types";
import "./workbench.css";
import { cloneElement, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactElement } from "react";
import {
  Activity,
  ArrowUp,
  Bug,
  Check,
  CircleDot,
  CircleHelp,
  Folder,
  FolderPlus,
  History,
  Link2,
  ListEnd,
  Loader2,
  Navigation,
  Plus,
  RefreshCw,
  Server,
  ShieldOff,
  Square,
  SquarePen,
  Terminal,
  Unplug,
  X,
} from "lucide-react";
import type {
  AppInfo,
  HistoryProject,
  HistoryTarget,
  MessageAttachment,
  SessionInfo,
  ChatMessage,
  SessionSnapshot,
  SidebarStatusObservation,
  WindowRosterEntry,
  WindowTabSummary,

  Workspace,
  WorkspaceEndpoint,
} from "../shared/types";
import { ActivityFloat } from "./ActivityFloat";
import { imeOwnsKey, isEnterKey } from "./enter-key";
import { useComposerAttachments } from "./useComposerAttachments";
import { messageFileNames } from "../shared/attachments";
import { liveShells as foregroundShells, panelActivities, shellScreenLines, type ActivityKind, type SessionActivity } from "../shared/activity";
import { LiveShells } from "./LiveShellCard";
import { CodexAsyncContext, asyncRecords, sameScope, type CodexAsyncScope } from "./codex-async-scope";
import type { AsyncQuestionAction, AsyncQuestionTarget } from "../shared/codex-async";
import type { ArtifactTarget } from "./ArtifactDrawer";
import { RightPanel, sideTargetOf, useRightPanelState } from "./RightPanel";
import { useSessionLayout } from "./SidePanelView";
import { RightPanelContext } from "./right-panel-api";
import { artifactReferences } from "./artifact-reference-cache";
import { SshLoginHost } from "./SshLoginDialog";
import { ReleaseNotesDialog } from "./ReleaseNotesDialog";
import { checkForUpdatesFromMenu, UpdatePrompt } from "./UpdatePrompt";
import { QuitPromptHost } from "./QuitDialog";
import { needsSshLogin, openSshLogin } from "./ssh-login";
import { checkSshMachines, connectSshMachine, machineConnection, machineDisconnected, markNavigated, setMachineConnection, sshConnectionError, sshMachineKey, sshMachines, useMachineConnections, useNavigated } from "./ssh-machines";
import { goalCommand } from "../shared/native-commands";
import { CLI_COMMANDS } from "../shared/cli-commands";
import { SHOWN_CLIS, cliOf, type CliKind } from "../shared/cli-kinds";

/** What a slash command typed in the box means for the folder's CLI. */
const policyFor = (workspace: Workspace, text: string) => CLI_COMMANDS[cliOf(workspace)].policy(text);
/** The first message waits for the CLI to start (Antigravity CLI's own wording; the others' named with `{cli}`). */
const FIRST_QUEUED: Record<CliKind, MessageKey> = { claude: 'app.firstQueued', agy: 'app.firstQueuedAgy', codex: 'app.firstQueued' };
import "./artifacts.css";
import "./context-menu.css";
import { ConversationTranscript } from "./ConversationTranscript";
import { registerLiveReadingProvider, seedTransferredReading } from "./reading-position";
import { TranscriptSlotsView, type TranscriptSlots } from "./TranscriptSlots";
import { TranscriptLoadView } from "./TranscriptLoad";
import { transcriptLoad } from "./transcript-load";
import { commandKey } from "./conversation-search";
import { executionModeLabel } from "../shared/execution-mode";
import { useConversationZone } from "./conversation-zone";
import { WorkspaceDialog } from "./WorkspaceDialog";
import { TerminalPanel, type TerminalPanelHandle } from "./TerminalPanel";
import { DiagnosticsPanel } from "./DiagnosticsPanel";
import { BindingDialog } from "./BindingDialog";
import { HelpDialog } from "./HelpDialog";
import { SidebarSortButton, SidebarTree, type ChatOpen } from "./SidebarTree";
import { SidebarQuotaBar } from "./SidebarQuotaBar";
import { DownloadTray } from "./DownloadTray";
import { sshOnly } from "../shared/supported-targets";
import { TooltipHost, tip } from "./Tooltip";
import "./tooltip.css";
import { machineKey, machineName, workspaceMachines, type WorkspaceMachine } from "./workspace-machines";
import { AgentContext, CLI_DISPLAY, agentConnections, agentField, agentLabel, agentWorkspaces, useAgentWords, workspaceAgent } from "./agents";
import { CliSwitch } from "./CliSwitch";
import { taskPlacement } from "./turn-tasks";
import { checkHostTools, ensureHostTools, hostMissing, hostToolsStatus, useHostTools } from "./host-tools";
import { AgyVersion, CodexVersion, HostCheckFailed, HostToolsNotice, OutdatedClaude } from "./HostToolsNotice";
import { isMissingToolsError, machineParams, toolList } from "../shared/host-tools";
import { LecternMark } from "./LecternMark";
import { ResizableSidebar } from "./ResizableSidebar";
import { renameTreeSession, useWorkspaceTree } from "./useWorkspaceTree";
import { SessionSettings } from "./SessionSettings";
import { SessionTelemetryDisplay } from "./SessionTelemetryDisplay";
import { AccountDialogHost } from "./AccountSwitchDialog";
import { DraftAccount } from "./DraftAccount";
import { useMachineAccount } from "./accounts-state";
import { DirectoryTrustCard } from "./DirectoryTrustCard";
import { QuestionCard } from "./QuestionCard";
import { PermissionCard, rejects } from "./PermissionCard";
import type { PermissionAction } from "../shared/native-permission";
import type { QuestionAction } from "../shared/question-action";
import { activeDirectoryTrust } from "./directory-trust-state";
import type { TurnAction } from "../shared/turn-controls";
import { TurnPanel } from "./TurnControls";
import { BtwPanel } from "./BtwPanel";
import { btwQuestion } from "../shared/btw";
import { TurnProgress } from './TurnProgress';
import { GoalStatus } from './GoalStatus';
import { RewindPicker } from "./RewindPicker";
import { useComposerCompletion } from "./useComposerCompletion";
import { useComposerFocus } from "./useComposerFocus";
import { composerPlaceholder, isMessageInputReady } from "./composer-state";
import { BYPASS_TIP, DraftSettings, type DraftChoices } from "./DraftSettings";
import { defaultSettingsFileFor } from "../shared/launch-defaults";
import { defaultSettingsFilesState, loadDefaultSettingsFiles, useDefaultSettingsFiles } from "./default-settings-files";
import { outgoingDelivered, showsOutgoing, startOutgoing, withOutgoing, type OutgoingMessage } from "./outgoing-message";
import { sessionSidebarState } from "./sidebar-status";
import { CompletionSoundTracker, playCompletionSound, type CompletionTrackInput } from "./completion-sound";
import { snapshotCompletionMeta } from "../shared/completion-meta";
import { markLiveCompletionUnread, syncTreeReceiptsFromStorage } from "./sidebar-receipts";
import { HistoryImportDialog } from "./HistoryImportDialog";
import type { DiscoverMachine } from "./DiscoverMachinePicker";
import { confirmAction, ContextMenuHost, showContextMenu, showToast, type MenuEntry } from "./ContextMenu";
import { closeConfirmation } from "./close-confirmation";
import type { SidebarMenuActions } from "./sidebar-menus";
import { HandoffHistoryDialog } from "./HandoffHistoryDialog";
import { findImportedWorkspace } from "./history-import";
import { sessionSettingsTarget } from "../shared/session-setting-ticket";
import {
  reportActionError,
  reportDiagnostic,
  reportSnapshotApplied,
  setDiagnosticContext,
} from "./diagnostics";
import { agentWords, t, type MessageKey } from '../shared/i18n';
import { rich } from './i18n';
import { planStop, stopShown, type StopIntent } from './stop-intent';
import { connectionStatus } from './connection-status';
import { reuseMessages, sameValue } from './stable-messages';
import { SnapshotWireReceiver } from '../shared/snapshot-wire';

// Message keys, translated when shown.
/** The command center's "bind a tmux pane" (for the focused pane: the detail names it). */
const bindTmuxEvent = "lectern-bind-tmux";
/** The sidebar's 「重新加载对话」: the pane named in its detail reads that conversation afresh (openSession's `reload`). */
const reloadChatEvent = "lectern-reload-chat";
/** A double click or Enter that opened a conversation (T02): the named pane sends the keyboard to its input box once
 * it shows that conversation and the box can be typed in (within 10 s). */
const focusComposerEvent = "lectern-focus-composer";
function focusComposerOf(view: ChatView, chat: ChatTarget) {
  window.dispatchEvent(new CustomEvent(focusComposerEvent, { detail: { view, workspaceId: chat.workspaceId, sessionId: chat.sessionId } }));
}
function errorText(e: unknown) {
  reportActionError(e);
  return e instanceof Error
    ? e.message.replace(
        /^Error invoking remote method '[^']+': (?:Error: )?/,
        "",
      )
    : String(e);
}

const unsentDrafts = new Map<string,string>();
// A new chat's model, effort and launch mode (full access or not), per folder, in memory only: never a default.
const launchChoicesByFolder = new Map<string, DraftChoices>();
const chosen = (choices: DraftChoices) => choices.model !== undefined || choices.effort !== undefined || choices.bypass !== undefined;
/** The choices of a first message that did not go out are the folder's again
 * (sending consumed them); nothing chosen keeps whatever the folder has. */
function keepLaunchChoices(workspaceId: string, choices: DraftChoices) {
  if (chosen(choices)) launchChoicesByFolder.set(workspaceId, choices);
}
/** Explicit per-folder draft settings file overrides (null = cleared back to CLI default; absent = follow machine+CLI default). */
const draftFileByFolder = new Map<string, string | null>();
function keepDraftFile(workspaceId: string, file: string | null | undefined) {
  if (file !== undefined) draftFileByFolder.set(workspaceId, file);
}
/** The first message of a new chat, from its send until Claude Code receives it. */
interface DraftLaunch { id: string; workspaceId: string; text: string; choices: DraftChoices; bypass?: boolean; fileOverride?: string | null; phase: "creating" | "waiting" | "sending"; sessionId?: string; startedAt: number }
const draftKey = (ws:string,sid:string) => JSON.stringify([ws,sid]);
/** Text coming back to an input box that may already hold other text: both kept. */
function mergeDraft(existing: string, text: string) {
  if (!existing.trim()) return text;
  if (!text.trim() || existing.includes(text)) return existing;
  return `${text}\n\n${existing}`;
}
/** A resume under way (`bypass`: with full access); its error (`bypass`: one asked with full access, whose
 * fallback is a usual resume); or, once resumed, why full access did not apply (`notice`). */
type ResumeState = { pending: true; bypass?: boolean } | { error: string; bypass?: boolean } | { notice: string };

const launchNonce = () => crypto.randomUUID().replace(/-/g, '');
/** Full access asked for, another mode taken (`created`: a new chat's start, else a resume's): what the banner says. */
function bypassNotice(unavailable: NonNullable<ResumedSession['bypassUnavailable']>, agent: CliKind | undefined, created: boolean) {
  const mode = executionModeLabel(unavailable.mode) ?? t('telemetry.modeUnknown');
  const key: MessageKey = unavailable.notice ? created ? 'app.bypassDisabledNew' : 'app.bypassDisabled'
    : agent === 'codex' ? created ? 'codex.bypassNotAppliedNew' : 'codex.bypassNotApplied' : created ? 'app.bypassNotAppliedNew' : 'app.bypassNotApplied';
  return t(key, { ...agentWords(agent), mode });
}

/** Closes the shown tab of the focused area (side panel when focused inside it, otherwise the active chat pane). */
function closeFocusedTab() {
  if (document.querySelector("dialog[open]")) return;
  const current = desktopState();
  if (document.activeElement instanceof Element && document.activeElement.closest("aside.side-panel")) {
    const panel = sidePanel(current);
    const group = panel.groups[panel.active] ?? panel.groups[0];
    if (panel.open && group?.shown) {
      updateSidePanel(side => closedSide(side, group.shown!));
      requestAnimationFrame(() => document.querySelector<HTMLElement>('aside.side-panel .side-group[data-active] .chat-tab[data-shown] .chat-tab-main')?.focus());
      return;
    }
  }
  const activeView: ChatView = current.split ? current.active : "primary";
  const shown = current.panes[activeView];
  if (shown) {
    const remaining = current.tabs.primary.length + (current.split ? current.tabs.secondary.length : 0);
    closeChatTab(activeView, shown);
    if (remaining <= 1 && currentWindowId() !== "main") void window.desktop?.closeCurrentWindow?.();
  }
}

export default function App() {
  // A split can promote a conversation to the other pane during its resume.
  const [resumes, setResumes] = useState<ReadonlyMap<string, ResumeState>>(() => new Map());
  const setResume = useCallback((scope: string, status?: ResumeState) => {
    setResumes(current => {
      const next = new Map(current);
      if (status) next.set(scope, status);
      else next.delete(scope);
      return next;
    });
  }, []);
  return <ChatPane view="primary" resumes={resumes} setResume={setResume} />;
}

/** Why an Antigravity CLI gateway conversation can't restart for another effort now (SessionSettings asks before
 * confirming): messages queued, or background commands or subagents still running. */
function relaunchBlocked(snapshot: SessionSnapshot | undefined | null): string | undefined {
  const work = snapshot?.backgroundWork;
  return snapshot?.turnControls?.queued.length || work && (work.shells || work.agents || work.monitors || work.workflows || work.schedules || work.unknownShells)
    ? t('agy.relaunchBusy') : undefined;
}
function ChatPane({ view, resumes, setResume }: {
  view: ChatView;
  resumes: ReadonlyMap<string, ResumeState>;
  setResume: (scope: string, status?: ResumeState) => void;
}) {
  const prefs = useDesktopState();
  const primary = view === "primary";
  // The merged sidebar (sidebar-merge.ts): every CLI's machines, folders and conversations in one tree. Not chosen yet:
  // shown apart while the first-launch question asks (SidebarLayoutPrompt.tsx).
  const merged = sidebarMerged(prefs);
  const specialTab = specialTabKind(prefs.panes[view]);
  const [filter,setFilter] = useState("");
  const filterRef = useRef<HTMLInputElement>(null);
  const [loaded,setLoaded] = useState(false);
  useEffect(() => {
    if (!primary) return;
    const root = document.documentElement;
    root.dataset.theme = prefs.theme;
    root.style.setProperty("--ui-font-size", prefs.fontSize + "px");
    root.style.setProperty("--ui-spacing", String(prefs.rowSpacing / 100));
    root.style.setProperty("--composer-max-lines", String(prefs.composerMaxLines));
    root.style.setProperty("--chat-line-height", String(prefs.chatLineHeight / 100));
    root.style.setProperty("--composer-line-height", String(prefs.composerLineHeight / 100));
    root.style.setProperty("--tool-summary-font-size", prefs.toolSummaryFontSize + "px");
    root.style.setProperty("--conversation-width", prefs.conversationWidth + "px");
    root.style.setProperty("--preview-code-font-size", prefs.previewCodeFontSize + "px");
    root.style.setProperty("--preview-code-line-height", String(prefs.previewCodeLineHeight / 100));
    root.style.setProperty("--preview-text-font-size", prefs.previewTextFontSize + "px");
    root.style.setProperty("--preview-text-line-height", String(prefs.previewTextLineHeight / 100));
  }, [primary, prefs.theme, prefs.fontSize, prefs.rowSpacing, prefs.composerMaxLines, prefs.chatLineHeight,
    prefs.composerLineHeight, prefs.toolSummaryFontSize, prefs.conversationWidth, prefs.previewCodeFontSize,
    prefs.previewCodeLineHeight, prefs.previewTextFontSize, prefs.previewTextLineHeight]);
  useEffect(() => {
    if (primary) void window.desktop?.setWindowTheme?.(prefs.theme)
      .catch(error => reportActionError(error, "更新窗口外观失败"));
  }, [primary, prefs.theme]);
  useEffect(() => {
    if (primary) void window.desktop?.setLaunchPreferences?.({ enableWorkflows: prefs.enableWorkflows,
      promptCacheTtlPreset: prefs.promptCacheTtlPreset, dialogHooks: prefs.dialogHooks, codexAsyncQuestions: prefs.codexAsyncQuestions,
      autoCompactThresholds: prefs.autoCompactThresholds })
      .catch(error => reportActionError(error, "同步会话启动选项失败"));
  }, [primary, prefs.enableWorkflows, prefs.promptCacheTtlPreset, prefs.dialogHooks, prefs.codexAsyncQuestions,
    prefs.autoCompactThresholds.claude, prefs.autoCompactThresholds.agy, prefs.autoCompactThresholds.codex]);
  useLayoutEffect(() => {
    if (!primary) return;
    return window.desktop?.onPetFallback?.(key => {
      const pet = desktopState().pet;
      if (pet.petKey === key) setDesktop({ pet: { ...pet, petKey: defaultPetPreferences.petKey } });
    });
  }, [primary]);
  useLayoutEffect(() => {
    if (primary) void window.desktop?.setPetPreferences?.(prefs.pet).catch(() => {});
  }, [primary, prefs.pet]);
  const [info, setInfo] = useState<AppInfo>({
    platform: "",
    version: "",
    demo: false,
    gpuCompositing: false,
  });
  // The sidebar layout's first-launch question (SidebarLayoutPrompt.tsx) comes before anything else that shows by itself
  // (the update prompt, the preview tab note): not asked in the demo, nor with a layout chosen before launch.
  const layoutAsked = !!prefs.sidebarLayout || info.demo || !!info.sidebarLayout;
  useEffect(() => {
    if (primary && info.sidebarLayout && !desktopState().sidebarLayout) setDesktop({ sidebarLayout: info.sidebarLayout });
  }, [primary, info.sidebarLayout]);
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  useLayoutEffect(() => {
    if (primary && loaded) artifactReferences.syncWorkspaces(workspaces);
  }, [primary, loaded, workspaces]);
  const [workspaceId, setWorkspaceId] = useState("");
  const [sessionId, setSessionId] = useState("");
  const [snapshot, setSnapshot] = useState<SessionSnapshot>();
  const [otherSnapshot, setOtherSnapshot] = useState<SessionSnapshot>();
  const activityScope = JSON.stringify([workspaceId, sessionId]);
  const [activityChoice, setActivityChoice] = useState<{ scope: string; open: boolean }>();
  const sessionActivity = snapshot?.workspaceId === workspaceId && snapshot.sessionId === sessionId ? snapshot.activity ?? [] : [];
  // Foreground shells appear in the transcript, as in Claude Code; background ones here.
  const items = useMemo(() => panelActivities(sessionActivity), [sessionActivity]);
  const shellScreen = snapshot?.workspaceId === workspaceId && snapshot.sessionId === sessionId ? snapshot.viewport ?? snapshot.screen : '';
  // The previous map while the shells are the same: a new one changes the context under every message of the
  // conversation (React then looks through all of them), and the activity is new with every snapshot.
  const shownShells = useRef(new Map<string, unknown>());
  const liveShells = useMemo(() => {
    const next = new Map([...foregroundShells(sessionActivity)].map(([id, shell]) =>
      [id, { ...shell, waiting: snapshot?.status === 'waiting', lines: shell.lines ?? (shell.command ? shellScreenLines(shellScreen ?? '', shell.command) : undefined) }]));
    const previous = shownShells.current as typeof next;
    if (previous.size === next.size && [...next].every(([id, shell]) => sameValue(previous.get(id), shell))) return previous;
    return shownShells.current = next;
  }, [sessionActivity, shellScreen, snapshot?.status]);
  const activeCount = items.filter(item => item.status === "running").length;
  // The floating activity card opens by itself where it fits; the user's choice wins for this chat.
  const activityAsked = activityChoice?.scope === activityScope ? activityChoice.open : undefined;
  const [activityShown, setActivityShown] = useState(false);
  const activityAttachments = useMemo(() => {
    const seen = new Set<string>();
    return (snapshot?.workspaceId === workspaceId && snapshot.sessionId === sessionId ? snapshot.messages : [])
      .flatMap(message => message.attachments ?? []).filter(file => !seen.has(file.id) && !!seen.add(file.id));
  }, [snapshot?.messages, snapshot?.workspaceId, snapshot?.sessionId, workspaceId, sessionId]);
  // A finished turn may have changed the repository.
  const activityRefresh = `${snapshot?.status === 'working' ? 'working' : 'idle'}:${snapshot?.messages.at(-1)?.id ?? ''}`;
  const [actionBusy, setBusy] = useState(false);
  /** The folder whose new chat failed to start with full access (refused as root, consent declined): its error
   * banner offers a usual start, as a resume's offers a usual resume. */
  const [bypassStartFailed, setBypassStartFailed] = useState<{ workspaceId: string; error: string }>();
  const resumeState = resumes.get(activityScope);
  const resuming = !!resumeState && 'pending' in resumeState;
  const resumingBypass = resuming && 'bypass' in resumeState && !!resumeState.bypass;
  const busy = actionBusy || resuming;
  const connectionOf = useMachineConnections();
  const navigated = useNavigated();
  const [machinePrompt, setMachinePrompt] = useState<{ key: string; host: string; port?: number; label: string }>();
  const [sending, setSending] = useState(false);
  const [outgoing, setOutgoing] = useState<OutgoingMessage>();
  // An error may come from another folder than the one shown (a new chat started
  // from the sidebar); its login button must target that folder's machine.
  const [errorState, setErrorState] = useState<{ text: string; origin?: Workspace }>({ text: "" });
  const error = errorState.text;
  const setError = useCallback((text: string, origin?: Workspace) => setErrorState({ text, origin }), []);
  /** Opening a conversation failed before any read could (watchSession rejected): said in its place (TranscriptLoad). */
  const [openFailure, setOpenFailure] = useState<{ chat: string; message: string }>();
  const [draft, setDraft] = useState("");
  // Folders are always added on a machine (or edited); there is no machine-less form.
  const [workspaceModal, setWorkspaceModal] = useState<
    Workspace | { machine: WorkspaceMachine } | null
  >(null);
  const [terminalOpen, setTerminalOpen] = useState(false);
  const [terminalActivityOverrides, setTerminalActivityOverrides] = useState<ReadonlySet<string>>();
  const manuallyExpandedActivity = terminalActivityOverrides?.has(activityScope) ?? false;
  useLayoutEffect(() => {
    if (!terminalOpen) setTerminalActivityOverrides(undefined);
  }, [terminalOpen]);
  const chooseActivity = (open: boolean) => {
    setActivityChoice({ scope: activityScope, open });
    if (open && terminalOpen && !manuallyExpandedActivity) {
      setTerminalActivityOverrides(previous => new Set(previous).add(activityScope));
    }
  };
  // Per-conversation side panel & 3-tier adaptive layout measured on this pane's `.conversation-surface`.
  const panel = useRightPanelState({ workspace: workspaces.find(item => item.id === workspaceId), workspaceId, sessionId, view, items,
    listed: snapshot?.workspaceId === workspaceId && snapshot.sessionId === sessionId && !!snapshot.subagentsListed });
  const surfaceRef = useRef<HTMLDivElement>(null);
  const panelLayout = useSessionLayout(surfaceRef, panel.panel);
  const [windowRoster, setWindowRoster] = useState<WindowRosterEntry[]>([]);
  const openInPanel = panel.api.open;
  const openArtifact = useCallback((target: ArtifactTarget) => openInPanel(sideTargetOf(target)), [openInPanel]);
  const resetPanel = panel.reset;
  const [bindingOpen, setBindingOpen] = useState(false);
  const [releaseNotesOpen, setReleaseNotesOpen] = useState(false);
  const sidebarOpen = primary && prefs.sidebarOpen;
  const setSidebarOpen = (open: boolean) => setDesktop({sidebarOpen:open});
  const [helpOpen, setHelpOpen] = useState(false);
  const [diagnosticsOpen, setDiagnosticsOpen] = useState(false);
  // "Discover conversations" open: on its machine step, or (`initial`) for one machine.
  const [historyImport, setHistoryImport] = useState<false | { initial?: DiscoverMachine }>(false);
  const [discoverAgent, setDiscoverAgent] = useState<AgentKind>();
  const historyImportOpen = !!historyImport;
  const [handoffScope, setHandoffScope] = useState<string>();
  const handoffOpen = handoffScope === activityScope;
  const [settingOperations, setSettingOperations] = useState<
    Record<string, boolean>
  >({});
  const [terminalOperations, setTerminalOperations] = useState<
    Record<string, boolean>
  >({});
  const [answeringScopes, setAnsweringScopes] = useState<ReadonlySet<string>>(() => new Set());
  const terminalPanelRef = useRef<TerminalPanelHandle>(null);
  const selected = useRef<{ workspaceId: string; sessionId: string; draft?: boolean }>({ workspaceId: "", sessionId: "" });
  /** Working in the shown conversation keeps its tab (T02): a preview tab stays once there is input in its box, once
   * something is sent, answered, stopped, set, resumed, rewound, forked or renamed, or its terminal taken over (an
   * edited file in VS Code). Only ever this way: an emptied box or an ended reply leaves it kept. */
  const keepShownChat = useCallback(() => {
    const { workspaceId, sessionId } = selected.current;
    if (workspaceId) keepChatTab(view, { workspaceId, sessionId, title: "" });
  }, [view]);
  // A folder view reads its sessions, then opens the newest; until then nothing can be typed.
  const [folderState, setFolderState] = useState<"resolving">();
  const folderResolving = folderState === "resolving";
  const transcript = useRef<ConversationTranscript>(null);
  useEffect(() => registerLiveReadingProvider(chat => {
    if (selected.current.workspaceId === chat.workspaceId && selected.current.sessionId === chat.sessionId) {
      return transcript.current?.currentReadingPosition();
    }
    return undefined;
  }), []);
  // The input area floats over the bottom of the conversation (see ConversationTranscript's dock).
  const [composerDock, setComposerDock] = useState<HTMLDivElement | null>(null);
  const [followingLatest, setFollowingLatest] = useState(true);
  const [rewindScope, setRewindScope] = useState<string>();
  const rewindOpen = rewindScope === JSON.stringify([workspaceId, sessionId]) && !!sessionId;
  const readingChat = !specialTab && !handoffOpen && !rewindOpen && followingLatest && !workspaceModal && !historyImportOpen && !helpOpen && !diagnosticsOpen && !bindingOpen && !releaseNotesOpen;
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const composerContext = useRef<HTMLDivElement>(null);
  const workspacesRef = useRef(workspaces);
  workspacesRef.current = workspaces;
  const {
    states: workspaceStates,
    expanded: expandedWorkspaces,
    readable: windowReadable,
    refresh,
    expand: expandWorkspace,
    toggle: toggleWorkspace,
    patch: patchWorkspace,
    forget: forgetWorkspace,
    trackWorkspace,
  } = useWorkspaceTree(workspaces, sidebarOpen, primary,
    readingChat && snapshot?.workspaceId === workspaceId && snapshot.sessionId === sessionId && prefs.active === view ? snapshot : undefined,
    // Keep folders open in this window or any background Lectern window on the fast scan cadence.
    [...new Set([
      workspaceId || prefs.panes.primary?.workspaceId,
      prefs.split ? prefs.panes.secondary?.workspaceId : undefined,
      ...windowRoster.flatMap(entry => entry.tabs.map(tab => tab.workspaceId)),
    ].filter((id): id is string => !!id && id !== SPECIAL_TAB_WORKSPACE))]);
  const discovery = workspaceStates[workspaceId]?.data;
  const workspaceError = workspaceStates[workspaceId]?.error;
  const loading = workspaceStates[workspaceId]?.loading ?? false;
  const sessionRequest = useRef(0);
  const selectionGeneration = sessionRequest.current;
  /** The selection that came from another conversation (a tab switch, not a reload of the same one): its transcript
   * shows where the reader left it (reading-position.ts). */
  const resumedSelection = useRef(-1);
  /** The transcripts of this pane's tabs as last shown (TranscriptSlots.tsx), and the slot each conversation's has:
   * a new one when it is opened afresh or reloaded. */
  const slots = useRef<TranscriptSlots>(new Map());
  const transcriptKeys = useRef(new Map<string, string>());
  const chatKey = workspaceId && sessionId ? archiveKey(workspaceId, sessionId) : undefined;
  const transcriptKey = chatKey ? transcriptKeys.current.get(chatKey) ?? `${chatKey}\n${selectionGeneration}` : `pane\n${selectionGeneration}`;
  const snapshotShown = !!snapshot && snapshot.workspaceId === workspaceId && snapshot.sessionId === sessionId;
  /** Back on a kept transcript before the conversation's snapshot is in: it shows as it was until then. */
  const keptTranscript = !snapshotShown && chatKey ? slots.current.get(transcriptKey)?.element as ReactElement<{ messages?: ChatMessage[]; resume?: boolean;
    dockKey?: string; dockQuiet?: string;
    loadEarlier?: (cursor: string) => Promise<void>; loadThroughTurn?: (uuid: string) => Promise<void> }> | undefined : undefined;
  const snapshotRevision = useRef(0);
  const workspace = workspaces.find((item) => item.id === workspaceId);
  // Codex, Antigravity: the account the machine's CLI uses (the status line's chip and its latest usage).
  const machineAccount = useMachineAccount(workspace);
  const disconnected = workspace?.kind === "ssh" && machineDisconnected(workspace);
  const primaryWorkspace = workspaces.find(item => item.id === prefs.panes.primary?.workspaceId);
  const session = discovery?.sessions.find((item) => item.id === sessionId);
  // Each tab keeps its conversation's title for the next start (the window's one list of folders does it).
  useEffect(() => {
    if (primary) retitleTabs(chat => workspaceStates[chat.workspaceId]?.data?.sessions.find(item => item.id === chat.sessionId)?.title);
  }, [primary, workspaceStates]);
  // Until the folder is read (after a restart): the title the tab was last given, not 「新对话」.
  const chatTitle = session?.title || (sessionId ? tabTitle(prefs, { workspaceId, sessionId, title: "" }) : "");
  const hasHandoff = !!session?.historySourceIds?.length;
  useEffect(() => { setHandoffScope(undefined); }, [workspaceId, sessionId, hasHandoff]);
  const paneId = snapshot ? snapshot.paneId : session?.paneId;
  const statusLineManaged = !!paneId && snapshot?.workspaceId === workspaceId &&
    snapshot.sessionId === sessionId && snapshot.statusLineManaged === true;
  const statusLine = statusLineManaged && snapshot?.statusLine?.sessionId === sessionId
    ? snapshot.statusLine : undefined;
  useEffect(() => {
    if (!workspaceId || !sessionId || !terminalOpen) return;
    const visible = (value: boolean) => {
      void window.desktop.setTerminalVisible(workspaceId, sessionId, value, view)
        .catch(error => reportActionError(error, "更新终端显示状态失败"));
    };
    visible(true);
    return () => visible(false);
  }, [workspaceId, sessionId, terminalOpen, view]);
  const settingScope = `${workspaceId}:${sessionId}:${paneId ?? ""}`;
  const settingUIBusy = !!settingOperations[settingScope];
  const terminalLocked =
    !!snapshot?.terminalControl || !!terminalOperations[settingScope];
  const setTerminalOperationBusy = useCallback(
    (scope: string, value: boolean) => {
      setTerminalOperations((previous) => {
        if (!!previous[scope] === value) return previous;
        const next = { ...previous };
        if (value) next[scope] = true;
        else delete next[scope];
        return next;
      });
    },
    [],
  );
  const setSettingOperationBusy = useCallback(
    (scope: string, value: boolean) => {
      setSettingOperations((previous) => {
        if (!!previous[scope] === value) return previous;
        const next = { ...previous };
        if (value) next[scope] = true;
        else delete next[scope];
        return next;
      });
    },
    [],
  );
  const activeStatus =
    snapshot?.status ?? (sessionId || loading ? "connecting" : "offline");
  const directoryTrust = activeDirectoryTrust(snapshot);
  const question = snapshot?.workspaceId === workspaceId && snapshot.sessionId === sessionId &&
    snapshot.paneId && snapshot.panePid && !directoryTrust ? snapshot.question : undefined;
  const questionBusy = !!snapshot?.questionBusy || answeringScopes.has(settingScope);
  async function answerQuestion(action: QuestionAction) {
    if (!question || !paneId || !snapshot?.panePid || questionBusy || terminalLocked ||
        sessionRequest.current !== selectionGeneration || selected.current.workspaceId !== workspaceId || selected.current.sessionId !== sessionId)
      throw new Error(t('app.questionChanged'));
    keepShownChat();
    setAnsweringScopes(previous => new Set(previous).add(settingScope));
    try {
      await window.desktop.answerQuestion(workspaceId, sessionId, paneId, snapshot.panePid, question.token, action);
    } finally {
      setAnsweringScopes(previous => { const next = new Set(previous); next.delete(settingScope); return next; });
    }
  }
  const permission = snapshot?.workspaceId === workspaceId && snapshot.sessionId === sessionId &&
    snapshot.paneId && snapshot.panePid && !directoryTrust && !question ? snapshot.permission : undefined;
  const permissionBusy = !!snapshot?.permissionBusy || answeringScopes.has(settingScope);
  async function answerPermission(action: PermissionAction) {
    if (!permission || !paneId || !snapshot?.panePid || permissionBusy || terminalLocked ||
        sessionRequest.current !== selectionGeneration || selected.current.workspaceId !== workspaceId || selected.current.sessionId !== sessionId)
      throw new Error(t('app.permissionChanged'));
    // A refusal, or leaving auto mode (which stops the turn), hands the next move to the user.
    const chosen = action.kind === 'choose' ? permission.options.find(option => option.number === action.number) : undefined;
    const reject = action.kind === 'cancel' || chosen?.key === 'BTab' || rejects(chosen?.label ?? '');
    // A card before a new chat's first message (folder trust): if the CLI ends now, the user ended it (the launch effect).
    if (launch?.sessionId === sessionId && launch.phase === 'waiting') startupAnswered.current = launch.id;
    keepShownChat();
    setAnsweringScopes(previous => new Set(previous).add(settingScope));
    try {
      await window.desktop.answerPermission(workspaceId, sessionId, paneId, snapshot.panePid, permission.token, action);
      // After a refusal Claude waits for guidance: the cursor goes where it is
      // typed as soon as the input box is usable again.
      if (reject) composerFocus.request();
    } finally {
      setAnsweringScopes(previous => { const next = new Set(previous); next.delete(settingScope); return next; });
    }
  }
  const navigationState = session
    ? sessionSidebarState(session, {
        snapshot,
        selected: true,
        scanError: workspaceStates[workspaceId]?.error,
        agent: workspace?.agent,
      })
    : undefined;
  const [stopIntent, setStopIntent] = useState<StopIntent>();
  const stopIntentRef = useRef<StopIntent | undefined>(undefined);
  stopIntentRef.current = stopIntent;
  /** A prompt being typed into Claude Code by `send` (not a turn action): stop can be clicked meanwhile. */
  const [sendingPrompt, setSendingPrompt] = useState(false);
  const controls = snapshot?.turnControls;
  const inTurn = !!controls?.running;
  /** /compact is running: a draft can only be queued until the summary is written. */
  const compacting = inTurn && !!controls?.compacting;
  /** Codex 0.178+ Persistent turn: Codex steers every message into the running turn instead of queueing it. */
  const steerOnly = inTurn && !compacting && !!controls?.steerOnly;
  /** A draft typed during a reply: it can be queued or steer the reply (icon buttons by the stop button). */
  /** `/goal …` runs at once even during a reply (Claude Code never queues it): no queue or steer buttons. */
  const goalDraft = !!goalCommand(draft);
  /** `/btw …` runs at once even during a reply, like `/goal …`. */
  const btwDraft = btwQuestion(draft) !== undefined;
  const turnDraft = !question && inTurn && !!draft.trim() && !goalDraft && !btwDraft && !stopIntent;
  /** Claude Code's /btw panel holds its input box while it answers (or Lectern forks or clears there). */
  const btwBusy = !!snapshot?.btw?.busy || !!snapshot?.btw?.exchanges.some(e => e.status === 'asking' || e.status === 'answering');
  /** The goal pill's details are open (a bare `/goal` opens them). */
  const [goalOpen, setGoalOpen] = useState(false);
  useEffect(() => setGoalOpen(false), [workspaceId, sessionId, snapshot?.goal?.condition, snapshot?.goal?.setAt]);
  const restoredDraft = controls?.restoredDraft;
  const adoptedDraft = useRef<string | undefined>(undefined);
  useEffect(() => {
    const key = restoredDraft && JSON.stringify([workspaceId,sessionId,restoredDraft]);
    if (key && adoptedDraft.current !== key) setDraft(current => current || restoredDraft!);
    adoptedDraft.current = key;
  }, [restoredDraft,workspaceId,sessionId]);
  const outgoingScope = `${workspaceId}:${sessionId}`;
  // A new chat has no transcript yet: its message bubble shows on its own.
  const displayedMessages = useMemo(() => withOutgoing(snapshot?.messages ?? (outgoing?.scope === outgoingScope ? [] : undefined), outgoingScope, outgoing),
    [snapshot?.messages, outgoingScope, outgoing]);
  // The messages that did not change keep their objects across snapshots (stable-messages.ts): only those that
  // did render again.
  const keptMessages = useRef<ChatMessage[] | undefined>(undefined);
  // Back on a kept transcript: its messages until the snapshot is in, then the snapshot's that did not change keep their objects.
  const keptMessageList = keptTranscript?.props.messages;
  const shownMessages = useMemo(() => {
    const next = stopShown(displayedMessages, stopIntent, outgoingScope);
    return keptMessages.current = !next && keptMessageList ? keptMessageList : reuseMessages(keptMessages.current, next);
  }, [displayedMessages, stopIntent, outgoingScope, keptMessageList]);
  useEffect(() => {
    if (outgoing && outgoing.scope === outgoingScope && outgoingDelivered(snapshot?.messages, outgoing)) setOutgoing(undefined);
  }, [snapshot?.messages, outgoingScope, outgoing]);
  const canSend =
    !!snapshot &&
    !disconnected &&
    !busy &&
    !!paneId &&
    !snapshot.settingBusy &&
    !snapshot.trustBusy &&
    !question && !questionBusy &&
    !terminalLocked &&
    !settingUIBusy &&
    !controls?.rewind && !controls?.draftOccupied && !btwBusy &&
    (inTurn || !!restoredDraft || isMessageInputReady({
      status: activeStatus,
      navigationStatus: snapshot.navigationStatus,
      nativeInputReady: snapshot.nativeInputReady,
    }));
  const canRewind = canSend && !inTurn && !restoredDraft && !sending && !!snapshot?.nativeInputReady;
  // A new chat (no session yet) can be typed into; its first send starts Claude.
  // A folder view that could not be read stays closed until a retry; a new chat
  // the user opened explicitly can always be typed (its send reports any error).
  const isDraft = !!workspace && !sessionId && !folderResolving && (!!prefs.panes[view]?.draft || !workspaceError);
  const [launch, setLaunch] = useState<DraftLaunch>();
  const launchRef = useRef<DraftLaunch | undefined>(undefined);
  launchRef.current = launch;
  /** The launch whose startup card (folder trust) the user answered on a permission card. */
  const startupAnswered = useRef<string | undefined>(undefined);
  // A pane closed while its new chat waits for Claude (a split closing) leaves the
  // first message in that chat's input box rather than losing it.
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      const pending = launchRef.current;
      if (!pending?.sessionId || pending.phase !== "waiting") return;
      const key = draftKey(pending.workspaceId, pending.sessionId);
      unsentDrafts.set(key, mergeDraft(unsentDrafts.get(key) ?? "", pending.text));
      showToast(t('app.chatStartedMessageKept'));
    };
  }, []);
  // A machine without tmux or Claude Code: no new chat or resume starts there (a live pane still works).
  const hostOf = useHostTools();
  const hostStatus = workspace ? hostOf(workspace) : undefined;
  const hostLacks = hostMissing(hostStatus, workspace ? [cliOf(workspace)] : undefined);
  const hostName = workspace?.kind === "ssh" ? machineLabel(workspace) : undefined;
  // The status row's times in this conversation's zone (its machine's, when so chosen); its transcript has its own clock.
  const timeZone = useConversationZone(workspace);
  const hostBlocked = !!workspace && hostLacks.length > 0 && !paneId;
  const canType = canSend || (isDraft && !launch && !busy && (!hostBlocked || disconnected)) || !!(disconnected && paneId && !busy);
  const [reconnectSend, setReconnectSend] = useState<{ request: number; revision: number; text: string; mode: "queue" | "steer" }>();
  const reconnectSubmitting = useRef(false);
  async function reconnectToSend(target: Workspace) {
    if (!target.host || reconnectSubmitting.current) return false;
    reconnectSubmitting.current = true;
    try { return await connectSshMachine({ host: target.host, port: target.port }, machineLabel(target)); }
    finally { reconnectSubmitting.current = false; }
  }
  // Sending, a reply starting or ending, a card or a setting switch must not cost the input box its focus:
  // the box the user is in takes typing on (pastes and the @ list too); only sending waits for canType.
  const composerFocus = useComposerFocus({ inputRef, area: composerDock, canType, scope: `${workspaceId}:${sessionId}`,
    card: !!(question || permission || directoryTrust) });
  const typing = canType || composerFocus.lock.holding;
  const focusWanted = useRef<{ workspaceId: string; sessionId: string; until: number }>(undefined);
  const [, wantFocus] = useState(0);
  useEffect(() => {
    const want = (event: Event) => {
      const detail = (event as CustomEvent<{ view: ChatView; workspaceId: string; sessionId: string }>).detail;
      if (detail?.view !== view) return;
      focusWanted.current = { workspaceId: detail.workspaceId, sessionId: detail.sessionId, until: Date.now() + 10_000 };
      wantFocus(n => n + 1);
    };
    window.addEventListener(focusComposerEvent, want);
    return () => window.removeEventListener(focusComposerEvent, want);
  }, [view]);
  useEffect(() => {
    const wanted = focusWanted.current, input = inputRef.current;
    if (!wanted) return;
    if (Date.now() > wanted.until) { focusWanted.current = undefined; return; }
    if (wanted.workspaceId !== workspaceId || wanted.sessionId !== sessionId || !input || input.disabled || !canType) return;
    focusWanted.current = undefined;
    input.focus({ preventScroll: true });
  });
  const defaultSettingsFiles = useDefaultSettingsFiles();
  const [draftFileState, setDraftFileState] = useState<{ workspaceId: string; file: string | null | undefined }>();
  const draftFileOverride = draftFileState?.workspaceId === workspaceId ? draftFileState.file : draftFileByFolder.get(workspaceId);
  const setDraftFile = useCallback((next: string | null) => {
    draftFileByFolder.set(workspaceId, next);
    setDraftFileState({ workspaceId, file: next });
  }, [workspaceId]);
  const defaultDraftFile = workspace ? defaultSettingsFileFor(defaultSettingsFiles, workspace, cliOf(workspace)) : null;
  const draftFile = draftFileOverride !== undefined ? draftFileOverride : defaultDraftFile;
  const defaultDraftBypass = workspace ? prefs.defaultLaunchMode[cliOf(workspace)] === "bypass" : false;
  const [draftVersion, setDraftVersion] = useState(0);
  const [settingsEditor, setSettingsEditor] = useState<{
    workspaceId: string; agent?: CliKind; initial: string | null; mode: 'resume' | 'edit'; running?: boolean;
    onApply(file: string | null): void | Promise<void>; onClose(): void;
  }>();
  const [overrides, setOverrides] = useState<{ sources: SettingsOverrideSource[]; decide(decision: OverrideDecision): void }>();
  const [draftChoicesState, setDraftChoicesState] = useState<{ workspaceId: string; choices: DraftChoices }>();
  const draftChoices = draftChoicesState?.workspaceId === workspaceId ? draftChoicesState.choices : (launchChoicesByFolder.get(workspaceId) ?? {});
  const setDraftChoices = useCallback((next: DraftChoices) => {
    if (chosen(next)) launchChoicesByFolder.set(workspaceId, next);
    else launchChoicesByFolder.delete(workspaceId);
    setDraftChoicesState({ workspaceId, choices: next });
  }, [workspaceId]);
  // The first message of a just-started chat goes out once, when its input box is
  // ready; a trust or other startup prompt keeps it waiting. Never resent.
  useEffect(() => {
    if (!launch?.sessionId || launch.phase !== "waiting") return;
    const current = launch, sid = launch.sessionId;
    const drop = () => setOutgoing(o => o?.id === current.id ? undefined : o);
    // Reopening the same chat (a retry, a login, a rename) keeps it waiting; only
    // going elsewhere hands the message to the chat's input box.
    if (selected.current.workspaceId !== current.workspaceId || selected.current.sessionId !== sid) {
      const key = draftKey(current.workspaceId, sid);
      unsentDrafts.set(key, mergeDraft(unsentDrafts.get(key) ?? "", current.text));
      drop(); setLaunch(undefined);
      return;
    }
    // The CLI ended before it could take the message (Claude Code's read fails; Antigravity and Codex CLI read the chat
    // as history once its pane is gone): back to the new chat. Right after a startup card's answer it was the user's
    // choice (folder trust declined: Antigravity's "No, exit", Codex's back to its Command Center), as Claude Code's
    // trust card says (onExited below), no error then.
    const declined = startupAnswered.current === current.id;
    if (snapshot?.sessionId === sid && !snapshot.paneId && (snapshot.status === "offline" || snapshot.status === "error" || snapshot.navigationStatus === "history")
        && (declined || Date.now() - current.startedAt > 3000)) {
      const ws = workspacesRef.current.find(w => w.id === current.workspaceId);
      drop(); setLaunch(undefined);
      if (ws) {
        patchWorkspace(ws.id, value => ({ ...(value ?? { workspace: ws, panes: [] }), sessions: (value?.sessions ?? []).filter(item => item.id !== sid) }));
        backToDraft(ws, current.text, current.choices, current.fileOverride);
        if (!declined) {
          setError(t('app.chatStartFailed'), ws);
          if (current.bypass) setBypassStartFailed({ workspaceId: ws.id, error: t('app.chatStartFailed') });
        }
      }
      return;
    }
    if (!canSend || sending) return;
    setLaunch({ ...current, phase: "sending" });
    setSending(true);
    void window.desktop.sendMessage(current.workspaceId, sid, current.text).then(() => {
      setTimeout(drop, 8000);
    }, e => {
      drop();
      if (mounted.current && selected.current.sessionId === sid) { setDraft(d => mergeDraft(d, current.text)); setError(errorText(e)); }
      else {
        const key = draftKey(current.workspaceId, sid);
        unsentDrafts.set(key, mergeDraft(unsentDrafts.get(key) ?? "", current.text));
        reportActionError(e, "发送第一条消息失败");
      }
    }).finally(() => { setSending(false); setLaunch(l => l?.id === current.id ? undefined : l); });
  }, [launch, canSend, sending, snapshot]);
  /** Keep the new chat but not its automatic first message: the text goes into its input box. */
  function cancelFirstMessage() {
    if (!launch || launch.phase !== "waiting") return;
    setOutgoing(o => o?.id === launch.id ? undefined : o);
    setDraft(d => d || launch.text);
    setLaunch(undefined);
  }
  // Pasted or dropped files and files picked from the @ list become @-mentions where the caret
  // is; on an SSH machine dropped and pasted files are uploaded first. The input box shows each
  // mention as a chip in the text and the files as cards above it; the draft keeps the mentions.
  const attachments = useComposerAttachments({ workspace, sessionId, enabled: typing && !rewindOpen,
    draft, inputRef, setDraft, openFile: path => openArtifact({ path }),
    showing: (ws, sid) => mounted.current && selected.current.workspaceId === ws && selected.current.sessionId === sid,
    stash: (ws, sid, update) => { const key = draftKey(ws, sid); unsentDrafts.set(key, update(unsentDrafts.get(key) ?? "")); },
    usedNames: () => snapshot?.workspaceId === workspaceId && snapshot.sessionId === sessionId ? messageFileNames(snapshot.messages) : [],
    onError: showToast });
  const completion = useComposerCompletion({ workspaceId, sessionId: sessionId || (isDraft ? "draft" : ""), view, agent: workspace?.agent,
    enabled: typing && !sending && !rewindOpen, value: attachments.text, onValue: attachments.setText, inputRef, onFile: attachments.chooseFile });
  const uploading = attachments.pending.length > 0;
  // Input in the box (typed, pasted, dropped, chosen, quoted, or left there before) keeps the tab: a changed file stays
  // open in VS Code.
  const composerFilled = !!draft || uploading;
  useEffect(() => { if (composerFilled) keepShownChat(); }, [composerFilled, activityScope, keepShownChat]);
  const promptSuggestion = canSend && !sending && !launch && !inTurn && activeStatus === 'idle' &&
    snapshot?.workspaceId === workspaceId && snapshot.sessionId === sessionId &&
    !attachments.text && !completion.popup && !completion.composing ? snapshot.promptSuggestion : undefined;
  function openRewind() { setRewindScope(JSON.stringify([workspaceId, sessionId])); }
  useEffect(() => { setRewindScope(undefined); }, [workspaceId, sessionId, paneId]);
  const questionOpen = !!question;
  // A native question dismisses the picker. Its old open request must not survive the question.
  useEffect(() => { if (questionOpen) setRewindScope(undefined); }, [questionOpen]);
  useEffect(() => {
    if (!workspaceId) return;
    // A new chat's text is kept per folder (sessionId "") like any conversation's.
    const key = draftKey(workspaceId, sessionId);
    if (draft) unsentDrafts.set(key,draft); else unsentDrafts.delete(key);
  }, [workspaceId,sessionId,draft]);
  // `reveal`: open its folder in the sidebar's tree (see useWorkspaceTree's expand).
  const openSession = useCallback(
    // `reload`: the sidebar's 「重新加载对话」, read afresh (SessionViews.reload) and back where the reader was.
    // `initialSnapshot`: already-loaded snapshot inherited across a window tear-off (zero reload flash).
    async (wsId: string, id: string, { reveal = true, workspaceChanged = false, reconnect = false, reload = false, initialSnapshot }: {
      reveal?: boolean; workspaceChanged?: boolean; reconnect?: boolean; reload?: boolean; initialSnapshot?: SessionSnapshot;
    } = {}) => {
      const request = ++sessionRequest.current;
      const revision = snapshotRevision.current;
      const switching = selected.current.workspaceId !== wsId || selected.current.sessionId !== id;
      if (switching || reload) resumedSelection.current = request;
      // Back to a tab: its kept transcript. Opened afresh or reloaded: a new one.
      if (reload || !switching || !transcriptKeys.current.has(archiveKey(wsId, id))) transcriptKeys.current.set(archiveKey(wsId, id), `${archiveKey(wsId, id)}\n${request}`);
      selected.current = { workspaceId: wsId, sessionId: id };
      setFolderState(undefined);
      const currentTarget = desktopState().panes[view];
      showChat(view,{workspaceId:wsId,sessionId:id,title:currentTarget?.sessionId === id ? currentTarget.title : ""});
      setDiagnosticContext(wsId, id);
      setWorkspaceId(wsId);
      const targetWorkspace = workspacesRef.current.find(
        (item) => item.id === wsId,
      );
      if (targetWorkspace) expandWorkspace(targetWorkspace, reveal);
      setSessionId(id);
      resetPanel();
      // Inherit an already-loaded snapshot on tab tear-off (zero reload); otherwise wait for fresh data while keeping goal.
      if (initialSnapshot && initialSnapshot.workspaceId === wsId && initialSnapshot.sessionId === id) {
        setSnapshot(initialSnapshot);
      } else {
        setSnapshot(current => !workspaceChanged && current?.workspaceId === wsId && current.sessionId === id && current.goal
          ? { workspaceId: wsId, sessionId: id, messages: [], screen: "", status: "connecting", goal: current.goal }
          : undefined);
      }
      setError("");
      setOpenFailure(undefined);
      setDraft(unsentDrafts.get(draftKey(wsId,id)) || "");
      try {
        if (reconnect && targetWorkspace?.kind === "ssh" && targetWorkspace.host && machineDisconnected(targetWorkspace)) {
          await connectSshMachine({ host: targetWorkspace.host, port: targetWorkspace.port },
            machineName(targetWorkspace, "", desktopState().connections));
          if (sessionRequest.current !== request) return;
        }
        const next = await (reload ? window.desktop.reloadSession(wsId, id, view) : window.desktop.watchSession(wsId, id, view));
        if (
          sessionRequest.current === request &&
          snapshotRevision.current === revision &&
          selected.current.workspaceId === wsId &&
          selected.current.sessionId === id
        )
          setSnapshot(next);
      } catch (e) {
        if (
          sessionRequest.current === request &&
          snapshotRevision.current === revision &&
          selected.current.workspaceId === wsId &&
          selected.current.sessionId === id
        ) {
          setError(errorText(e));
          setOpenFailure({ chat: archiveKey(wsId, id), message: errorText(e) });
        }
      }
    },
    [expandWorkspace,view],
  );

  const selectWorkspace = useCallback(
    (ws: Workspace, reveal = true) => {
      const request = ++sessionRequest.current;
      selected.current = { workspaceId: ws.id, sessionId: "" };
      showChat(view,{workspaceId:ws.id,sessionId:"",title:""});
      setDiagnosticContext(ws.id);
      setWorkspaceId(ws.id);
      setSessionId("");
      resetPanel();
      setSnapshot(undefined);
      setDraft(unsentDrafts.get(draftKey(ws.id, "")) || "");
      setDraftFileState(undefined);
      setDraftVersion(version => version + 1);
      setError("");
      setTerminalOpen(false);
      setFolderState("resolving");
      expandWorkspace(ws, reveal);
      void window.desktop
        .unwatchSession(view)
        .catch((error) => reportActionError(error, "切换目录失败"));
      // A folder view opens its newest conversation, or becomes a new chat when it has none.
      void refresh(ws.id).then((result) => {
        if (sessionRequest.current !== request || selected.current.workspaceId !== ws.id || selected.current.sessionId) return;
        setFolderState(undefined);
        if (result?.sessions.length && !selected.current.draft) void openSession(ws.id, result.sessions[0].id, { reveal });
      }, () => { if (sessionRequest.current === request) setFolderState(undefined); });
    },
    [expandWorkspace, refresh, openSession,view],
  );

  /** A new chat in this folder: nothing starts until its first message is sent. */
  const enterDraft = useCallback((ws: Workspace, reveal = true) => {
    ++sessionRequest.current;
    selected.current = { workspaceId: ws.id, sessionId: "", draft: true };
    showChat(view, { workspaceId: ws.id, sessionId: "", title: "", draft: true });
    setDiagnosticContext(ws.id);
    setWorkspaceId(ws.id);
    setSessionId("");
    resetPanel();
    setSnapshot(undefined);
    setError("");
    setTerminalOpen(false);
    setFolderState(undefined);
    setDraft(unsentDrafts.get(draftKey(ws.id, "")) || "");
    expandWorkspace(ws, reveal);
    void window.desktop.unwatchSession(view).catch(error => reportActionError(error, "切换目录失败"));
    requestAnimationFrame(() => inputRef.current?.focus());
  }, [expandWorkspace, view]);
  /** A first message that did not go out: back to its folder's new chat with the
   * text and the model and effort it was sent with. */
  function backToDraft(ws: Workspace, text: string, choices: DraftChoices, fileOverride?: string | null) {
    keepLaunchChoices(ws.id, choices);
    keepDraftFile(ws.id, fileOverride);
    enterDraft(ws);
    setDraft(d => mergeDraft(d, text));
    setDraftChoicesState({ workspaceId: ws.id, choices: launchChoicesByFolder.get(ws.id) ?? {} });
    setDraftFileState({ workspaceId: ws.id, file: draftFileByFolder.get(ws.id) });
  }

  useEffect(() => {
    let alive = true;
    if (!window.desktop) {
      setError(t('app.needElectron'));
      return;
    }
    let transferredSnapshot: SessionSnapshot | undefined;
    const bootPromise = primary && window.desktop.windowBootstrap
      ? window.desktop.windowBootstrap().then(bootstrap => {
          if (!alive || !bootstrap) return;
          initWindowBootstrap(bootstrap);
          if (bootstrap.initialTab && bootstrap.initialReadingPosition) {
            seedTransferredReading(bootstrap.initialTab, bootstrap.initialReadingPosition);
          }
          if (bootstrap.initialSnapshot) transferredSnapshot = bootstrap.initialSnapshot;
        }).catch(() => {})
      : Promise.resolve();
    void bootPromise.then(() => Promise.all([window.desktop.info(), window.desktop.listWorkspaces(), loadDefaultSettingsFiles()]))
      .then(([appInfo, list]) => {
        if (!alive) return;
        setInfo(appInfo);
        setWorkspaces(list);
        const known = new Set(list.map(item => item.id));
        // Tabs of folders removed meanwhile close; the demo's folders are not the user's, it leaves them.
        if (!appInfo.demo) closeTabsOutside(known);
        let restored = desktopState().panes[view];
        if (restored && !isSpecialTab(restored) && !known.has(restored.workspaceId)) {
          const other = desktopState().tabs[view].find(tab => known.has(tab.workspaceId));
          if (other) openChat(view, other, { keep: false });
          restored = other ? desktopState().panes[view] : null;
        }
        const restoredWorkspace = list.find(w => w.id === restored?.workspaceId);
        // The sidebar opens as it was left; only a fresh profile opens the restored chat's folder.
        const reveal = !sidebarFoldsKept;
        if (restored && isSpecialTab(restored)) {
          workspacesRef.current = list;
        } else if (restored && restoredWorkspace) {
          workspacesRef.current = list;
          if (restored.sessionId) {
            const inherited = transferredSnapshot?.workspaceId === restored.workspaceId && transferredSnapshot.sessionId === restored.sessionId
              ? transferredSnapshot : undefined;
            void openSession(restored.workspaceId, restored.sessionId, { reveal, initialSnapshot: inherited });
          }
          else if (restored.draft) enterDraft(restoredWorkspace, reveal);
          else selectWorkspace(restoredWorkspace, reveal);
        } else if (primary && currentWindowId() === "main" && list.length && !isSpecialTab(desktopState().panes[view])) {
          openChat(view, { workspaceId: list[0].id, sessionId: "", title: "" });
          selectWorkspace(list[0], reveal);
        }
        setLoaded(true);
      })
      .catch((e) => {
        if (alive) setError(errorText(e));
      });
    const handleSnapshot = (next: SessionSnapshot) => {
      const secondary = desktopState().panes.secondary;
      if (primary && desktopState().split && secondary?.workspaceId === next.workspaceId && secondary.sessionId === next.sessionId)
        setOtherSnapshot(next);
      if (
        next.workspaceId === selected.current.workspaceId &&
        next.sessionId === selected.current.sessionId
      ) {
        ++snapshotRevision.current;
        setSnapshot(next);
      }
    };
    const wireReceiver = window.desktop.onSnapshotWire ? new SnapshotWireReceiver() : undefined;
    const unsubscribe = wireReceiver && window.desktop.onSnapshotWire
      ? window.desktop.onSnapshotWire((packet) => { const next = wireReceiver.decode(packet); if (next) handleSnapshot(next); })
      : window.desktop.onSnapshot(handleSnapshot);
    return () => {
      alive = false;
      unsubscribe();
    };
  }, [selectWorkspace,openSession,enterDraft,view,primary]);
  // Each launch checks every SSH machine once with the everyday, non-interactive
  // connection. Problems show in the sidebar, not as a prompt over the chat.
  // Saving a machine later still connects only when the user asks.
  const startupCheck = useRef(false);
  useEffect(() => {
    if (!primary || !loaded || info.demo || startupCheck.current) return;
    startupCheck.current = true;
    void checkSshMachines(sshMachines(desktopState().connections, workspacesRef.current));
  }, [primary, loaded, info.demo]);
  // The conversations open in tabs keep their readers in the main process (SessionViews.setOpenChats): read in the
  // background, shown again at once; a closed tab lets its reader go. The demo leaves other folders' tabs out.
  const openChats = JSON.stringify((prefs.split ? [...prefs.tabs.primary, ...prefs.tabs.secondary] : prefs.tabs.primary)
    .filter(tab => tab.sessionId && workspaces.some(item => item.id === tab.workspaceId)).map(tab => [tab.workspaceId, tab.sessionId]));
  useEffect(() => {
    if (!primary || !loaded) return;
    const chats = (JSON.parse(openChats) as [string, string][]).map(([workspaceId, sessionId]) => ({ workspaceId, sessionId }));
    void window.desktop.setOpenChats?.(chats).catch(() => { /* readers then follow the panes only */ });
  }, [primary, loaded, openChats, workspaces]);
  // Multi-window coordination: report this window's open tabs, listen for cross-window transfers & shared state edits.
  const windowTabSummaries = useMemo<WindowTabSummary[]>(() => {
    const allTabs = prefs.split ? [...prefs.tabs.primary, ...prefs.tabs.secondary] : prefs.tabs.primary;
    const byId = new Map(workspaces.map(item => [item.id, item]));
    return allTabs.map(tab => {
      const ws = byId.get(tab.workspaceId);
      const sess = tab.sessionId ? workspaceStates[tab.workspaceId]?.data?.sessions.find(item => item.id === tab.sessionId) : undefined;
      return {
        workspaceId: tab.workspaceId,
        sessionId: tab.sessionId,
        title: tab.special ? (tab.special === "settings" ? t("prefs.title") : t("usage.tab")) : tabLabel(tab, ws, sess),
        ...(tab.draft ? { draft: true as const } : {}),
        ...(tab.special ? { special: tab.special } : {}),
      };
    });
  }, [prefs.split, prefs.tabs.primary, prefs.tabs.secondary, workspaces, workspaceStates]);
  const windowTabSig = JSON.stringify(windowTabSummaries);
  useEffect(() => {
    if (!primary || !loaded) return;
    void window.desktop.reportWindowTabs?.(JSON.parse(windowTabSig) as WindowTabSummary[]).catch(() => {});
  }, [primary, loaded, windowTabSig]);
  useEffect(() => {
    if (!primary) return;
    void window.desktop.listWindows?.().then(setWindowRoster).catch(() => {});
    const offRoster = window.desktop.onWindowsChanged?.(setWindowRoster);
    const offActivate = window.desktop.onActivateTab?.(({ workspaceId: wsId, sessionId: sid }) => {
      const targetTab = { workspaceId: wsId, sessionId: sid, title: "" };
      const inPane = chatTabIn(targetTab);
      if (inPane) { openChat(inPane, targetTab, { keep: false }); focusChat(inPane); }
      else {
        const ws = workspacesRef.current.find(item => item.id === wsId);
        if (ws) void selectPetSession.current(ws, sid, { keep: true, focus: true });
      }
    });
    const offReceive = window.desktop.onReceiveTab?.(payload => {
      if (payload.readingPosition) seedTransferredReading(payload.tab, payload.readingPosition);
      let insertIndex = payload.insertIndex;
      if (insertIndex === undefined && typeof payload.clientX === "number") {
        const strip = document.querySelector<HTMLElement>(".window-tabs");
        const originLeft = strip ? strip.getBoundingClientRect().left - strip.scrollLeft : 0;
        const placeholder = strip?.querySelector<HTMLElement>(".chat-tab-placeholder");
        const placeholderSpan = placeholder ? placeholder.offsetWidth + 4 : 0;
        const tabBoxes = [...(strip?.querySelectorAll<HTMLElement>(".chat-tab:not([data-torn-off='true'])") ?? [])]
          .map(tab => ({ left: originLeft + tab.offsetLeft, width: tab.offsetWidth }));
        insertIndex = computeHoverSlotIndex(payload.clientX, tabBoxes, undefined, placeholderSpan);
      }
      receiveTabState({ ...payload, insertIndex });
    });
    const offRemove = window.desktop.onRemoveTab?.(targetChat => {
      const before = desktopState();
      const total = before.tabs.primary.length + (before.split ? before.tabs.secondary.length : 0);
      removeTabByTarget(targetChat);
      if (total <= 1) {
        void window.desktop?.listWindows?.().then(list => {
          if (list.length > 1 || currentWindowId() !== "main") void window.desktop?.closeCurrentWindow?.();
        }).catch(() => {
          if (currentWindowId() !== "main") void window.desktop?.closeCurrentWindow?.();
        });
      }
    });
    const offWorkspaces = window.desktop.onWorkspacesChanged?.(() => {
      void window.desktop.listWorkspaces().then(list => { workspacesRef.current = list; setWorkspaces(list); }).catch(() => {});
    });
    const onStorage = (event: StorageEvent) => {
      if (!event.key) return;
      if (event.key.startsWith("lectern.desktop.") || event.key.startsWith("lectern.conversation-panels.")) {
        reloadDesktopThemePreferences();
      } else if (event.key.startsWith("lectern.sidebar-receipts.v2:")) {
        syncTreeReceiptsFromStorage(event.key);
      }
    };
    window.addEventListener("storage", onStorage);
    return () => { offRoster?.(); offActivate?.(); offReceive?.(); offRemove?.(); offWorkspaces?.(); window.removeEventListener("storage", onStorage); };
  }, [primary]);
  const otherWindows = useMemo(() => {
    const map = new Map<string, { windowId: string; index: number }>();
    const mine = currentWindowId();
    for (const win of windowRoster) {
      if (win.windowId === mine) continue;
      for (const tab of win.tabs) {
        if (!tab.special && tab.workspaceId && tab.sessionId) {
          map.set(archiveKey(tab.workspaceId, tab.sessionId), { windowId: win.windowId, index: win.index });
        }
      }
    }
    return map;
  }, [windowRoster]);
  // Completion sound & unread dot alignment: track every workspace's sessions across all CLIs;
  // suppress false chimes when switching into already-completed chats, and sync unread marks + chimes together.
  const [soundObservations, setSoundObservations] = useState(() => new Map<string, SidebarStatusObservation>());
  const soundTrackerRef = useRef<CompletionSoundTracker | null>(null);
  if (!soundTrackerRef.current) soundTrackerRef.current = new CompletionSoundTracker();
  const prevSelectedChatRef = useRef<string | undefined>(undefined);
  const switchingChatsRef = useRef(new Set<string>());
  const actionSettlingRef = useRef(new Map<string, number>());
  const markActionSettling = useCallback((wsId: string, sid: string, ms = 15_000) => {
    if (wsId && sid) actionSettlingRef.current.set(archiveKey(wsId, sid), Date.now() + ms);
  }, []);
  if (chatKey !== prevSelectedChatRef.current) {
    prevSelectedChatRef.current = chatKey;
    if (chatKey) switchingChatsRef.current.add(chatKey);
  }
  useEffect(() => {
    if (!primary) return;
    return window.desktop?.onSidebarStatus?.(({ workspaceId: wsId, sessionId: sid, observation }) => {
      setSoundObservations(current => {
        const key = archiveKey(wsId, sid);
        if (!observation && !current.has(key)) return current;
        const next = new Map(current);
        if (observation) next.set(key, observation); else next.delete(key);
        return next;
      });
    });
  }, [primary]);
  const isAudioHost = primary && (!windowRoster.length || windowRoster[0].windowId === currentWindowId());
  useEffect(() => {
    if (!primary || !loaded) return;
    const inputs: CompletionTrackInput[] = [];
    const seen = new Set<string>();
    const wsById = new Map(workspaces.map(w => [w.id, w]));
    const visibleSnaps = [snapshot, otherSnapshot];
    const nowMs = Date.now();
    const clearedSwitch: string[] = [];
    const clearedAction: string[] = [];
    const pushSession = (ws: Workspace, session: SessionInfo, scanError?: string, unread?: boolean) => {
      const key = archiveKey(ws.id, session.id);
      if (seen.has(key)) return;
      seen.add(key);
      const liveSnap = visibleSnaps.find(item => item?.workspaceId === ws.id && item.sessionId === session.id);
      const observation = soundObservations.get(key);
      const state = sessionSidebarState(session, { snapshot: liveSnap, observation, scanError, unread, agent: ws.agent });
      const liveMeta = liveSnap ? snapshotCompletionMeta(liveSnap) : undefined;
      const interrupted = liveMeta?.interrupted ?? observation?.interrupted === true;
      const goalActive = liveMeta?.goalActive ?? observation?.goalActive ?? session.goalActive === true;
      const goalNeedsAttention = liveMeta?.goalNeedsAttention ?? observation?.goalNeedsAttention === true;
      const nonReplyIdle = liveMeta?.nonReplyIdle ?? observation?.nonReplyIdle === true;
      const replyKey = liveMeta ? liveMeta.replyKey : observation?.replyKey;
      const knownReplyKeys = liveMeta ? liveMeta.knownReplyKeys : observation?.knownReplyKeys;
      const liveCompletedOffset = liveMeta ? liveMeta.completedReplyOffset : observation?.completedReplyOffset;
      const resumeEntry = resumes.get(JSON.stringify([ws.id, session.id]));
      const isResuming = !!resumeEntry && "pending" in resumeEntry;
      const isSwitching = switchingChatsRef.current.has(key);
      if (isSwitching && liveSnap && liveSnap.status !== "connecting") clearedSwitch.push(key);
      const actionUntil = actionSettlingRef.current.get(key);
      const isActionSettling = actionUntil !== undefined && actionUntil > nowMs;
      if (actionUntil !== undefined && (!isActionSettling || (!isResuming && state.live === true && (state.kind === "idle" || state.kind === "error") && !state.loading))) {
        clearedAction.push(key);
      }
      // Suppress chimes when switching tabs, resuming/forking/rewinding/stopping, or receiving a reader's initial state.
      const suppressTransition = isSwitching || isActionSettling || isResuming || observation?.initial === true;
      inputs.push({
        key,
        cli: cliOf(ws),
        state,
        paneId: liveSnap?.paneId ?? observation?.paneId ?? session.paneId,
        progress: session.replyProgress,
        transcriptPosition: liveSnap?.transcriptPosition ?? observation?.transcriptPosition,
        completedReplyOffset: liveCompletedOffset,
        interrupted,
        goalActive,
        goalNeedsAttention,
        nonReplyIdle,
        hasSnapshot: !!(liveSnap || observation),
        replyKey,
        knownReplyKeys,
        suppressTransition,
      });
    };
    for (const ws of workspaces) {
      const entry = workspaceStates[ws.id];
      for (const session of entry?.data?.sessions ?? []) {
        pushSession(ws, session, entry?.error, entry?.unreadSessionIds?.has(session.id));
      }
    }
    for (const liveSnap of visibleSnaps) {
      const ws = liveSnap ? wsById.get(liveSnap.workspaceId) : undefined;
      if (ws && liveSnap?.sessionId) {
        pushSession(ws, { id: liveSnap.sessionId, title: "", mapping: "exact", paneId: liveSnap.paneId });
      }
    }
    for (const [key, obs] of soundObservations) {
      if (seen.has(key)) continue;
      const [wsId, sid] = key.split("\n");
      const ws = wsById.get(wsId);
      if (ws && sid) pushSession(ws, { id: sid, title: "", mapping: "exact", paneId: obs.paneId });
    }
    const events = soundTrackerRef.current!.observe(inputs, { enabled: true, ready: loaded });
    for (const k of clearedSwitch) switchingChatsRef.current.delete(k);
    for (const k of clearedAction) actionSettlingRef.current.delete(k);
    for (const event of events) {
      const [wsId, sid] = event.key.split("\n");
      const ws = wsById.get(wsId);
      const readingHere = windowReadable && readingChat && snapshot?.workspaceId === wsId && snapshot?.sessionId === sid && prefs.active === view;
      if (ws && sid && !readingHere && event.position) {
        markLiveCompletionUnread(ws, sid, event.position);
      }
      if (prefs.completionSound && isAudioHost && playCompletionSound(event.cli)) {
        reportDiagnostic({ kind: "action", message: "completion sound played", workspaceId: wsId, sessionId: sid, data: { cli: event.cli } });
      }
    }
  }, [primary, loaded, workspaces, workspaceStates, soundObservations, snapshot, otherSnapshot, resumes, prefs.completionSound, prefs.active, isAudioHost, windowReadable, readingChat, view]);
  // Settings / Usage focus mode: temporarily collapse the project sidebar while viewing a full-page Settings or Usage tab.
  const activeSpecialTab = primary ? specialTabKind(prefs.panes[prefs.split ? prefs.active : "primary"]) : undefined;
  const sidebarBeforeSpecial = useRef<boolean | null>(null);
  const lastActiveSpecial = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    if (!primary || !loaded) return;
    const prev = lastActiveSpecial.current;
    lastActiveSpecial.current = activeSpecialTab;
    if (!prev && activeSpecialTab) {
      sidebarBeforeSpecial.current = desktopState().sidebarOpen;
      if (desktopState().sidebarOpen) setDesktop({ sidebarOpen: false });
    } else if (prev && !activeSpecialTab && sidebarBeforeSpecial.current !== null) {
      const restore = sidebarBeforeSpecial.current;
      sidebarBeforeSpecial.current = null;
      if (desktopState().sidebarOpen !== restore) setDesktop({ sidebarOpen: restore });
    }
  }, [primary, loaded, activeSpecialTab]);
  // The first preview tab: what it is, said once (T04); not for the moment a double click's first click shows one.
  const anyPreview = prefs.tabs.primary.some(tab => tab.preview) || prefs.split && prefs.tabs.secondary.some(tab => tab.preview);
  useEffect(() => {
    if (!primary || !anyPreview || desktopState().previewTabsHinted || !layoutAsked) return;
    const timer = setTimeout(() => {
      setDesktop({ previewTabsHinted: true });
      showToast(t('workbench.previewTabsHint'), 6000);
    }, 700);
    return () => clearTimeout(timer);
  }, [primary, anyPreview, layoutAsked]);
  // Folds of folders and machines that left the sidebar are dropped, so they do not pile
  // up. The demo shares the preferences but not the folders: it leaves them alone.
  useEffect(() => {
    if (!primary || !loaded || info.demo) return;
    pruneSidebarFolds(workspaces.map(w => w.id), workspaceMachines(info.platform, prefs.connections, workspaces).map(m => m.key));
  }, [primary, loaded, info.demo, info.platform, workspaces, prefs.connections]);
  // Merged, a folder row is open when any of its CLIs' folders is (one opened from a conversation, or apart): the
  // others open with it, so all of them are read as open folders are (sidebar-merge.ts groupOpen).
  useEffect(() => {
    if (!primary || !merged) return;
    for (const { members } of folderGroups(workspaces))
      if (members.length > 1 && groupOpen(members, expandedWorkspaces))
        for (const member of members) if (!expandedWorkspaces.has(member.id)) expandWorkspace(member, "always");
  }, [primary, merged, workspaces, expandedWorkspaces, expandWorkspace]);
  const target = prefs.panes[view];
  useEffect(() => {
    if (!loaded) return;
    if (target) {
      const ws = workspacesRef.current.find(w => w.id === target.workspaceId);
      if (ws && (selected.current.workspaceId !== target.workspaceId || selected.current.sessionId !== target.sessionId
        || !!selected.current.draft !== !!target.draft)) {
        if (target.sessionId) void openSession(target.workspaceId, target.sessionId, { reconnect: true });
        else if (target.draft) enterDraft(ws);
        else selectWorkspace(ws);
      }
    } else if (selected.current.workspaceId) {
      ++sessionRequest.current;
      selected.current = {workspaceId:"",sessionId:""};
      setWorkspaceId("");setSessionId("");setSnapshot(undefined);resetPanel();setTerminalOpen(false);setDraft("");setError("");
      void window.desktop.unwatchSession(view).catch(error=>reportActionError(error,"释放分屏失败"));
    }
  }, [target,view,loaded,openSession,selectWorkspace,enterDraft]);
  useEffect(() => () => { if (!primary) void window.desktop.unwatchSession(view).catch(()=>{}); },[primary,view]);
  useEffect(() => {
    if (!primary) return;
    return window.desktop.onMenuAction?.(action=>{
      // The sidebar layout's question first: the menu opens no dialog over it (SidebarLayoutPrompt.tsx).
      if (document.querySelector("dialog.sidebar-layout-prompt[open]") && action !== "togglePet" && action !== "hidePet") return;
      if (action === "closeTab") closeFocusedTab();
      if(action==="preferences")openSettingsTab();
      if(action==="help")setHelpOpen(true);
      if(action==="checkForUpdates")checkForUpdatesFromMenu();
      if (action === "togglePet" || action === "hidePet") {
        const pet = desktopState().pet;
        setDesktop({ pet: { ...pet, enabled: action === "togglePet" && !pet.enabled } });
      }
      if (action === "petSettings") {
        openSettingsTab({ section: "appearance.pet" });
      }
    });
  },[primary]);
  useEffect(() => {
    const sync = (event: Event) => {
      const detail = (event as CustomEvent<{source:ChatView; saved?:string; open?:ChatView}>).detail;
      void window.desktop.listWorkspaces().then(list => {
        const previous = workspacesRef.current.find(item => item.id === detail?.saved);
        const saved = list.find(item => item.id === detail?.saved);
        workspacesRef.current=list; setWorkspaces(list);
        if (detail?.open === view && saved) selectWorkspace(saved);
        else if (detail?.saved && detail.source !== view && selected.current.workspaceId === detail.saved && selected.current.sessionId)
          void openSession(detail.saved,selected.current.sessionId, {
            workspaceChanged: !previous || !saved || sessionSettingsTarget(previous) !== sessionSettingsTarget(saved),
          });
      }).catch(error=>reportActionError(error,"同步项目失败"));
    };
    window.addEventListener("lectern-projects-updated",sync);
    return () => window.removeEventListener("lectern-projects-updated",sync);
  }, [openSession,selectWorkspace,view]);

  useEffect(() => {
    if (snapshot) reportSnapshotApplied(snapshot);
  }, [snapshot]);

  async function loadEarlierMessages(cursor: string) {
    const revision = snapshotRevision.current;
    const stillSelected = () => sessionRequest.current === selectionGeneration &&
      selected.current.workspaceId === workspaceId && selected.current.sessionId === sessionId;
    if (!stillSelected()) return;
    try {
      const next = await window.desktop.loadEarlierMessages(workspaceId, sessionId, cursor, prefs.historyPageMiB);
      if (stillSelected() && snapshotRevision.current === revision &&
        next.workspaceId === workspaceId && next.sessionId === sessionId) setSnapshot(next);
    } catch (e) {
      if (stillSelected()) throw new Error(errorText(e));
    }
  }

  /** A dot of the turn rail for an older turn: read older pages until it is in (TurnRail.tsx). */
  async function loadThroughTurn(uuid: string) {
    const revision = snapshotRevision.current;
    const stillSelected = () => sessionRequest.current === selectionGeneration &&
      selected.current.workspaceId === workspaceId && selected.current.sessionId === sessionId;
    if (!stillSelected() || !workspaceId || !sessionId) return;
    try {
      const next = await window.desktop.loadThroughTurn(workspaceId, sessionId, uuid, prefs.historyPageMiB);
      if (stillSelected() && snapshotRevision.current === revision &&
        next.workspaceId === workspaceId && next.sessionId === sessionId) setSnapshot(next);
    } catch (e) {
      if (stillSelected()) throw new Error(errorText(e));
    }
  }

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || document.querySelector("dialog[open]")) return;
      if (primary && commandKey(event, "w") && !event.shiftKey) {
        event.preventDefault(); closeFocusedTab(); return;
      }
      if (primary && commandKey(event, ",") && !event.shiftKey) {
        event.preventDefault(); openSettingsTab(); return;
      }
      if (primary && (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();setSidebarOpen(true);requestAnimationFrame(()=>filterRef.current?.focus());return;
      }
      if (desktopState().active !== view) return;
      // Find in Settings search or this pane's conversation (ConversationSearch.tsx).
      if (commandKey(event, "f") && !event.shiftKey) {
        if (specialTabKind(desktopState().panes[view]) === "settings") { event.preventDefault(); focusSettingsSearch(); return; }
        if (transcript.current?.openSearch()) { event.preventDefault(); return; }
      }
      if (
        (event.metaKey || event.ctrlKey) &&
        event.key.toLowerCase() === "n" &&
        !workspaceModal &&
        !bindingOpen &&
        !helpOpen &&
        !diagnosticsOpen &&
        !historyImportOpen &&
        !busy
      ) {
        event.preventDefault();
        if (primary) newChat(); else openDraft();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  });

  /** The add-folder dialog of this computer (none on Windows, which reaches SSH machines only). */
  function addLocalFolder() {
    const local = workspaceMachines(info.platform, merged ? prefs.connections : agentConnections(prefs.connections, prefs.sidebarAgent),
      merged ? workspaces : agentWorkspaces(workspaces, prefs.sidebarAgent)).find(machine => machine.endpoint.kind !== "ssh");
    if (local) setWorkspaceModal({ machine: local });
  }
  /** The CLIs a merged "add folder" checks at first: those the machine's check found installed, else the CLI last used. */
  function installedClis(endpoint?: WorkspaceEndpoint): AgentKind[] {
    const status = endpoint && hostToolsStatus(endpoint), tools = status && "tools" in status ? status.tools : undefined;
    const found = tools ? SHOWN_CLIS.filter(cli => !!tools[cli]?.path) : [];
    return found.length ? found : [desktopState().sidebarAgent];
  }
  /** The folder a row's "edit" opens: merged, the member of the CLI last used, else the first; apart, `target`. */
  const editFolder = (target: Workspace) => merged ? editMember(folderGroup(target), desktopState().sidebarAgent) : target;
  /** Merged: a folder's row, its CLIs' folders at its path (sidebar-merge.ts); apart, the folder alone. */
  const folderGroup = (target: Workspace) => groupOf(merged ? workspacesRef.current : [target], target);
  /** Where a new chat in `target`'s row starts: merged, the member of the CLI last used, else the one whose conversation
   * was updated last, else the first (sidebar-merge.ts draftMember); apart, `target` itself. */
  function draftFolder(target: Workspace) {
    if (!merged) return target;
    return draftMember(folderGroup(target), desktopState().sidebarAgent,
      member => [...workspaceStates[member.id]?.data?.sessions ?? []].sort(compareSidebarSessions)[0]);
  }
  /** The sidebar's "new chat" (and Ctrl/⌘ N): the open folder when it belongs to the sidebar's tab, else that tab's
   * first folder; none yet: add one there. Merged: the open folder's row, else the first row (draftFolder). */
  function newChat() {
    const tab = desktopState().sidebarAgent, open = workspaces.find(w => w.id === visibleSelection?.workspaceId) ?? workspace;
    const first = merged ? open ?? orderProjects(workspaces, desktopState().projectOrder)[0] : undefined;
    const target = merged ? first && draftFolder(first) : open && workspaceAgent(open) === tab ? open : agentWorkspaces(workspaces, tab)[0];
    if (target) openDraft(target, prefs.active);
    else if (!info.demo) { if (sshOnly(info.platform)) openSettingsTab({ section: "manage.projects", newMachine: true }); else addLocalFolder(); }
  }
  /** "New chat" anywhere: a draft in that folder. No tmux pane or Claude process
   * starts until its first message is sent (sendFromDraft). */
  function openDraft(target = workspace ?? (!primary ? primaryWorkspace : undefined), destination: ChatView = view, { keep = true }: ChatOpen = {}) {
    if (!target) {
      // No folder yet: add one on this computer, or (on Windows) add an SSH machine first.
      if (!info.demo) { if (sshOnly(info.platform)) openSettingsTab({ section: "manage.projects", newMachine: true }); else addLocalFolder(); }
      return;
    }
    markNavigated();
    // A new tab, or the folder's new chat tab already open in that pane.
    // To stay, as VS Code's new untitled file; a click on a folder's row previews it (T02).
    openChat(destination, { workspaceId: target.id, sessionId: "", title: "", draft: true }, { keep });
    if (destination === view) enterDraft(target);
  }

  /** Log in to an SSH machine, then reread its folders and the open conversation on it. */
  function loginTo(target: { host: string; port?: number }, label?: string) {
    const same = (item?: Workspace) => item?.kind === "ssh" && item.host === target.host && (item.port ?? 0) === (target.port ?? 0);
    openSshLogin(target, { label: label ?? machineLabel(target), onDone: () => {
      setMachineConnection(sshMachineKey(target.host, target.port), { state: "ok" });
      // Reconnected: whether tmux and Claude Code are there is asked again.
      void checkHostTools({ kind: "ssh", host: target.host, port: target.port }, { force: true });
      setError("");
      for (const item of workspacesRef.current) if (same(item)) void refresh(item.id);
      const open = workspacesRef.current.find(item => item.id === selected.current.workspaceId);
      if (same(open) && selected.current.sessionId) void openSession(open!.id, selected.current.sessionId);
    } });
  }

  /** The name the sidebar shows for an SSH machine. */
  function machineLabel(target: { host?: string; port?: number }) {
    const profile = prefs.connections.find(c => c.host === target.host && (c.port ?? 0) === (target.port ?? 0));
    return profile?.name || `${target.host ?? ""}${target.port ? `:${target.port}` : ""}`;
  }
  /** Going to a machine, folder or conversation in the sidebar is when a known
   * connection problem is worth a prompt; at startup it only shows in the sidebar. */
  function navigateTo(target?: { kind?: string; host?: string; port?: number }) {
    markNavigated();
    if (target?.kind === "local") ensureHostTools({ kind: "local" });
    if (target?.kind !== "ssh" || !target.host) { setMachinePrompt(undefined); return; }
    const key = sshMachineKey(target.host, target.port), status = connectionOf(key);
    // Switching to a machine checks its tools (unless it cannot be reached at all).
    if (status?.state !== "disconnected" && status?.state !== "login" && status?.state !== "unreachable" && status?.state !== "unsupported") ensureHostTools({ kind: "ssh", host: target.host, port: target.port });
    setMachinePrompt(status?.state === "login" || status?.state === "unreachable" || status?.state === "unsupported"
      ? { key, host: target.host, port: target.port, label: machineLabel(target) } : undefined);
  }
  function recheckMachine(target: { host: string; port?: number }) {
    const key = sshMachineKey(target.host, target.port);
    void checkSshMachines([{ key, host: target.host, port: target.port, name: machineLabel(target), folders: 0 }], { force: true })
      .then(() => { if (connectionOf(key)?.state === "ok") void checkHostTools({ kind: "ssh", host: target.host, port: target.port }, { force: true }); });
    for (const item of workspacesRef.current) if (item.kind === "ssh" && item.host === target.host && (item.port ?? 0) === (target.port ?? 0)) void refresh(item.id);
  }

  /** Recheck from the notice. Once a check completes, folders refused for a missing tool
   * on this machine are read again, and an open conversation there is reopened. */
  function recheckHost(target: Workspace) {
    const key = machineKey(target);
    void checkHostTools(target, { force: true }).then(status => {
      if (status.state === "failed" || status.state === "checking") return;
      setErrorState(current => isMissingToolsError(current.text) ? { text: "" } : current);
      for (const item of workspacesRef.current) if (machineKey(item) === key) void refresh(item.id);
      const open = workspacesRef.current.find(item => item.id === selected.current.workspaceId);
      if (open && machineKey(open) === key && selected.current.sessionId) void openSession(open.id, selected.current.sessionId);
    });
  }

  async function approveSettingsOverrides(target: Workspace, file: string | null, sid: string, nonce: string) {
    const warn = desktopState().warnSettingsOverrides;
    if (!warn || !window.desktop.inspectConversationSettings) return true;
    const inspection = await window.desktop.inspectConversationSettings(target.id, file, { launch: true, sessionId: sid, nonce });
    if (inspection.error) throw new Error(file ? t('conversationSettings.launchFile', { file, reason: inspection.error }) : inspection.error);
    if (!inspection.overrides.length) return true;
    const decision = await new Promise<OverrideDecision>(resolve => setOverrides({
      sources: inspection.overrides,
      decide: value => { setOverrides(undefined); resolve(value); },
    }));
    if (decision === 'acceptAlways') setDesktop({ warnSettingsOverrides: false });
    return decision !== 'cancel';
  }

  function firstResumeSettings(target: Workspace, sid: string) {
    return new Promise<string | null | undefined>(resolve => {
      let result: string | null | undefined;
      setSettingsEditor({
        workspaceId: target.id, agent: cliOf(target), initial: null, mode: 'resume',
        onApply: async file => { await window.desktop.saveConversationSettings(target.id, sid, file); result = file; },
        onClose: () => { setSettingsEditor(undefined); resolve(result); },
      });
    });
  }

  async function editConversationSettings(target: Workspace, chat: SessionInfo) {
    try {
      const record = await window.desktop.getConversationSettings(target.id, chat.id);
      setSettingsEditor({
        workspaceId: target.id, agent: cliOf(target), initial: record?.settingsFile ?? null, mode: 'edit', running: !!chat.paneId,
        onApply: file => { keepChatTabs({ workspaceId: target.id, sessionId: chat.id, title: "" }); return window.desktop.saveConversationSettings(target.id, chat.id, file); },
        onClose: () => setSettingsEditor(undefined),
      });
    } catch (error) { setError(errorText(error), target); }
  }

  /** `bypass`: with full access (claude --dangerously-skip-permissions). */
  async function resume(bypass = false) {
    markNavigated();
    if (!workspace || !sessionId || hostBlocked || busy || resuming) return;
    keepShownChat();
    const shown = snapshot?.workspaceId === workspace.id && snapshot.sessionId === sessionId;
    // Do not advance the selection: the transcript is keyed by it and would remount.
    // If the user navigates away, let the resume finish in the background.
    const selectionRequest = sessionRequest.current;
    const stillShowing = () => mounted.current && selected.current.workspaceId === workspace.id &&
      selected.current.sessionId === sessionId;
    setResume(activityScope, { pending: true, bypass });
    markActionSettling(workspace.id, sessionId, 30_000);
    setError("");
    try {
      const record = await window.desktop.getConversationSettings?.(workspace.id, sessionId);
      let file = record?.settingsFile ?? null;
      // A CLI that takes no settings file (Codex) is not asked for one.
      if (!record && CLI_DISPLAY[cliOf(workspace)].settingsFile) {
        const chosen = await firstResumeSettings(workspace, sessionId);
        if (chosen === undefined) { setResume(activityScope); return; }
        file = chosen;
      }
      const nonce = launchNonce();
      if (!await approveSettingsOverrides(workspace, file, sessionId, nonce)) { setResume(activityScope); return; }
      const { bypassUnavailable, ...resumed } = await window.desktop.resumeSession(workspace.id, sessionId, nonce, { bypass });
      markActionSettling(workspace.id, sessionId);
      if (stillShowing()) {
        patchWorkspace(workspace.id, (current) => ({
          ...(current ?? { workspace, panes: [] }),
          sessions: (current?.sessions ?? []).map((item) =>
            item.id === sessionId ? resumed : item,
          ),
        }));
        // The main process refreshes existing readers. Read it again only if
        // this pane never loaded the transcript and has not navigated.
        if (!shown && sessionRequest.current === selectionRequest) await openSession(workspace.id, sessionId);
      }
      // Full access asked for, another mode taken (turned off by settings): said until dismissed.
      setResume(activityScope, bypassUnavailable ? { notice: bypassNotice(bypassUnavailable, workspace.agent, false) } : undefined);
    } catch (e) {
      setResume(activityScope, { error: errorText(e), bypass });
    }
  }

  async function closeConversation() {
    if (!workspace || !sessionId || !paneId || !snapshot?.panePid || busy) return;
    const selectionRequest = sessionRequest.current, panePid = snapshot.panePid;
    // Closing ends this pane's Claude Code: always confirm, naming the work it stops.
    const replying = activeStatus === "working" || !!snapshot.turnControls?.running;
    if (!await confirmAction(closeConfirmation(replying, snapshot.backgroundWork, !!navigationState?.background, workspace.agent))) return;
    // Another chat or pane by now: this confirmation was not about it.
    if (sessionRequest.current !== selectionRequest || selected.current.sessionId !== sessionId) return;
    setBusy(true);
    markActionSettling(workspace.id, sessionId);
    setError("");
    try {
      const history = await window.desktop.closeSession(workspace.id, sessionId, paneId, panePid);
      patchWorkspace(workspace.id, (current) => ({
        workspace,
        ...current,
        panes: (current?.panes ?? []).filter(item => item.id !== paneId),
        sessions: history
          ? [history, ...(current?.sessions ?? []).filter(item => item.id !== sessionId)]
          : (current?.sessions ?? []).filter(item => item.id !== sessionId),
      }));
      if (sessionRequest.current !== selectionRequest) return;
      setTerminalOpen(false);
      // Saved history stays on screen: the main process kept this conversation's reader
      // and already pushed it without its pane. Opening it again would blank the chat
      // and remount the transcript (keyed by the selection) until a fresh read arrived.
      if (history && history.id !== sessionId) await openSession(workspace.id, history.id);
      else if (!history) {
        // Nothing was written, so this chat disappears: its typed text, or a first
        // message still waiting for Claude, goes back to the folder's new chat.
        const key = draftKey(workspace.id, sessionId), pending = launchRef.current?.sessionId === sessionId ? launchRef.current : undefined;
        const text = mergeDraft(unsentDrafts.get(key) ?? "", pending?.text ?? "");
        unsentDrafts.delete(key);
        if (pending) { setOutgoing(o => o?.id === pending.id ? undefined : o); setLaunch(undefined); }
        backToDraft(workspace, text, pending?.choices ?? {});
      }
    } catch (e) {
      if (sessionRequest.current === selectionRequest) setError(errorText(e));
      else reportActionError(e, "关闭对话失败");
    } finally {
      setBusy(false);
    }
  }

  async function fork(binding: { paneId: string; panePid: number }) {
    if (!workspace || !sessionId || sending) return;
    keepShownChat();
    const request = sessionRequest.current;
    const stillSelected = () => sessionRequest.current === request && selected.current.workspaceId === workspace.id && selected.current.sessionId === sessionId;
    setSending(true);
    markActionSettling(workspace.id, sessionId, 30_000);
    setError('');
    try {
      const result = await window.desktop.forkSession(workspace.id, sessionId, binding.paneId, binding.panePid);
      markActionSettling(workspace.id, result.original.id);
      markActionSettling(workspace.id, result.fork.id);
      patchWorkspace(workspace.id, current => ({
        ...(current ?? { workspace, panes: [] }),
        sessions: [result.fork, result.original, ...(current?.sessions ?? []).filter(item => item.id !== result.fork.id && item.id !== result.original.id)],
      }));
      void refresh(workspace.id);
      const key = draftKey(workspace.id, sessionId);
      if (unsentDrafts.get(key)?.trim() === '/fork') unsentDrafts.delete(key);
      if (stillSelected()) await openSession(workspace.id, result.fork.id);
    } catch (e) {
      if (stillSelected()) setError(errorText(e));
      else reportActionError(e, '分支操作失败');
    } finally { setSending(false); }
  }

  /** The first message of a new chat: start Claude Code in this folder (with the
   * draft's model and effort for this session only), then hand the message over
   * once its input box is ready (the effect below). Nothing runs before this. */
  async function sendFromDraft(override?: { bypass: false }) {
    const target = workspace;
    if (!target || sessionId || launch || busy || (hostBlocked && !disconnected) || !draft.trim()) return;
    // The error banner's 「普通启动」 after full access failed: this start and the draft's choice from now on.
    const draftNow: DraftChoices = override ? { model: draftChoices.model, effort: draftChoices.effort, bypass: false } : draftChoices;
    if (override) setDraftChoices(draftNow);
    const effectiveBypass = override ? false : (draftChoices.bypass ?? (desktopState().defaultLaunchMode[cliOf(target)] === "bypass"));
    const fileOverride = draftFileByFolder.get(target.id);
    const fileToUse = fileOverride !== undefined ? fileOverride : defaultSettingsFileFor(defaultSettingsFilesState(), target, cliOf(target));
    setBypassStartFailed(undefined);
    keepShownChat();
    const text = draft, command = text.trim(), policy = policyFor(target, command);
    if (policy.kind === 'block') { setError(policy.message, target); return; }
    if (policy.kind === 'route' && (policy.target === 'model' || policy.target === 'effort')) {
      setDraft(''); composerContext.current?.querySelector<HTMLButtonElement>(`button[data-setting-kind="${policy.target}"]`)?.click();
      return;
    }
    if (policy.kind === 'route' && policy.target === 'goal') { setDraft(''); showToast(t('app.goalNone')); return; }
    if (policy.kind === 'route' && policy.target === 'btw') { setError(t('composer.btwDraft'), target); return; }
    if (policy.kind === 'route') { setError(t('app.draftNoRewind'), target); return; }
    const id = `outgoing:${Date.now()}`, choices = draftNow, request = sessionRequest.current;
    if (disconnected && target.host) {
      if (!await reconnectToSend(target) ||
          sessionRequest.current !== request || unsentDrafts.get(draftKey(target.id, "")) !== text) return;
    }
    const newLaunch = { id: crypto.randomUUID(), nonce: launchNonce() };
    // The message leaves the box at Enter, before the settings check on the target (a round
    // trip, longer over SSH): what is typed meanwhile stays in the box. Cancelling the override
    // prompt or a failed check puts the message back, like a launch that does not start.
    const pending = showsOutgoing(text) ? startOutgoing(`${target.id}:`, text, [], id) : undefined;
    if (pending) setOutgoing(pending);
    setDraft('');
    setBusy(true);
    const giveBack = () => {
      setOutgoing(current => current?.id === id ? undefined : current);
      if (mounted.current && selected.current.workspaceId === target.id && !selected.current.sessionId) {
        setDraft(current => mergeDraft(current, text));
      } else {
        const key = draftKey(target.id, '');
        unsentDrafts.set(key, mergeDraft(unsentDrafts.get(key) ?? '', text));
      }
    };
    try {
      if (!await approveSettingsOverrides(target, fileToUse, newLaunch.id, newLaunch.nonce) || request !== sessionRequest.current) {
        setBusy(false);
        giveBack();
        return;
      }
    } catch (error) {
      setBusy(false);
      giveBack();
      if (request === sessionRequest.current) setError(errorText(error), target);
      return;
    }
    // Used by this launch only; they come back if it does not start.
    launchChoicesByFolder.delete(target.id);
    draftFileByFolder.delete(target.id);
    setError('');
    setBusy(true);
    setLaunch({ id, workspaceId: target.id, text, choices, bypass: effectiveBypass, fileOverride, phase: 'creating', startedAt: Date.now() });
    try {
      const { bypassUnavailable, ...next } = await window.desktop.createSession(target.id, {
        model: choices.model, effort: choices.effort, ...(effectiveBypass && { bypass: true }),
        validateMessage: text, settingsFile: fileToUse, launch: newLaunch,
      });
      // Full access asked for, another mode taken: said in the new chat until dismissed, as after a resume.
      if (bypassUnavailable) setResume(JSON.stringify([target.id, next.id]), { notice: bypassNotice(bypassUnavailable, target.agent, true) });
      patchWorkspace(target.id, current => ({ ...(current ?? { workspace: target, panes: [] }),
        sessions: [next, ...(current?.sessions ?? []).filter(item => item.id !== next.id)] }));
      if (!mounted.current || sessionRequest.current !== request || selected.current.workspaceId !== target.id || selected.current.sessionId) {
        // The user went elsewhere meanwhile, or this pane closed: the message waits
        // in the new chat's input box (nothing is opened or watched from here).
        unsentDrafts.set(draftKey(target.id, next.id), text);
        setOutgoing(current => current?.id === id ? undefined : current);
        setLaunch(undefined);
        if (selected.current.workspaceId === target.id && !selected.current.sessionId) {
          setDraftChoicesState({ workspaceId: target.id, choices: launchChoicesByFolder.get(target.id) ?? {} });
          setDraftFileState({ workspaceId: target.id, file: draftFileByFolder.get(target.id) });
        }
        showToast(t('app.chatStartedMessageKept'));
        return;
      }
      setDraftChoices({});
      setDraftFileState({ workspaceId: target.id, file: undefined });
      if (pending) setOutgoing({ ...pending, scope: `${target.id}:${next.id}` });
      // What was typed while the chat started goes with it.
      const typed = unsentDrafts.get(draftKey(target.id, ''));
      if (typed) {
        unsentDrafts.delete(draftKey(target.id, ''));
        unsentDrafts.set(draftKey(target.id, next.id), mergeDraft(unsentDrafts.get(draftKey(target.id, next.id)) ?? '', typed));
      }
      const opening = openSession(target.id, next.id);
      setLaunch({ id, workspaceId: target.id, text, choices, bypass: effectiveBypass, fileOverride, phase: 'waiting', sessionId: next.id, startedAt: Date.now() });
      await opening;
    } catch (e) {
      setOutgoing(current => current?.id === id ? undefined : current);
      setLaunch(undefined);
      keepLaunchChoices(target.id, choices);
      keepDraftFile(target.id, fileOverride);
      // A start with full access that failed (refused as root, …): the way on is a usual start, as for a resume.
      if (effectiveBypass) setBypassStartFailed({ workspaceId: target.id, error: errorText(e) });
      // Still (or again) in this folder's new chat, even if it was reopened meanwhile:
      // the text and choices come back where the user sees them.
      if (mounted.current && selected.current.workspaceId === target.id && !selected.current.sessionId) {
        setDraft(current => mergeDraft(current, text));
        setDraftChoicesState({ workspaceId: target.id, choices: launchChoicesByFolder.get(target.id) ?? {} });
        setDraftFileState({ workspaceId: target.id, file: draftFileByFolder.get(target.id) });
        setError(errorText(e), target);
      } else {
        const key = draftKey(target.id, '');
        unsentDrafts.set(key, mergeDraft(unsentDrafts.get(key) ?? '', text));
        reportActionError(e, '新建会话失败');
        if (!mounted.current) showToast(t('app.chatStartFailedFolder'));
      }
    } finally { setBusy(false); }
  }

  async function send(mode: "queue" | "steer" = "queue") {
    if (isDraft && !sessionId) { await sendFromDraft(); return; }
    if (draft.trim()) keepShownChat();
    if (disconnected && workspace?.host && sessionId && draft.trim() && !sending) {
      const pending = { request: sessionRequest.current, revision: snapshotRevision.current, text: draft, mode };
      if (await reconnectToSend(workspace)) setReconnectSend(pending);
      return;
    }
    if (!workspace || !sessionId || !draft.trim() || sending || !canSend)
      return;
    const text = draft;
    const command = text.trim();
    const policy = policyFor(workspace, command);
    if (policy.kind === 'block') { setError(policy.message); return; }
    if (policy.kind === 'route' && (policy.target === 'model' || policy.target === 'effort')) {
      // Lectern drives these pickers itself; typing them would leave the chat waiting on a native menu.
      const trigger = composerContext.current?.querySelector<HTMLButtonElement>(`button[data-setting-kind="${policy.target}"]`);
      if (!trigger || trigger.disabled) { setError(t('app.cannotSwitchNow', { target: policy.target })); return; }
      setDraft(''); trigger.click();
      return;
    }
    if (policy.kind === 'route' && policy.target === 'goal') {
      // The bare command opens Claude Code's own panel, which holds its input box: show the pill's details instead.
      setDraft('');
      if (snapshot?.goal && snapshot.sessionId === sessionId) setGoalOpen(true); else showToast(t('app.goalNone'));
      return;
    }
    if (policy.kind === 'route' && policy.target === 'btw') { await askBtw(text); return; }
    if (policy.kind === 'route') {
      if (!canRewind || !paneId || !snapshot?.panePid) setError(t('app.rewindWhenReady'));
      else if (policy.target === 'fork') await fork({ paneId, panePid: snapshot.panePid });
      else { setDraft(''); openRewind(); }
      return;
    }
    const request = sessionRequest.current;
    const stillSelected = () => sessionRequest.current === request && selected.current.workspaceId === workspace.id && selected.current.sessionId === sessionId;
    setSending(true);
    setError("");
    // After a `cd`, files picked from the @ list go as absolute paths (decided now, with where Claude Code works now).
    const sent = attachments.submitted(text, snapshot?.sessionId === sessionId ? snapshot.workingDirectory?.launch : undefined);
    // Like the native client, the composer clears and a plain message shows
    // at once; the main process still reports success only after typing it.
    const turnInput = !!(paneId && snapshot?.panePid && (inTurn || restoredDraft));
    const pending = !turnInput && showsOutgoing(sent)
      ? startOutgoing(`${workspace.id}:${sessionId}`, sent, snapshot?.messages, `outgoing:${Date.now()}`) : undefined;
    if (pending) setOutgoing(pending);
    if (!turnInput) setSendingPrompt(true);
    setDraft(current => (current === text ? "" : current));
    // A late send receipt can arrive after the reader has scrolled up.
    transcript.current?.scrollToLatest();
    try {
      if (turnInput && paneId && snapshot?.panePid) {
        const action: TurnAction = restoredDraft ? {kind:'sendRestored',text:sent,original:restoredDraft}
          : goalCommand(sent) ? {kind:'command',text:sent.trim()} : {kind: steerOnly ? 'steer' : mode, text:sent};
        await window.desktop.turnAction(workspace.id,sessionId,paneId,snapshot.panePid,action);
      } else await window.desktop.sendMessage(workspace.id, sessionId, sent);
      if (
        selected.current.workspaceId === workspace.id &&
        selected.current.sessionId === sessionId
      ) {
        composerFocus.request();
      }
      // The controller's bubble normally replaces it at once; never leave one behind.
      if (pending) setTimeout(() => setOutgoing(current => (current === pending ? undefined : current)), 8000);
    } catch (e) {
      if (pending) setOutgoing(current => (current === pending ? undefined : current));
      // Nothing was sent, so nothing to stop: the text is back in the box either way.
      if (stopIntentRef.current?.afterSend) setStopIntent(undefined);
      // Nothing was sent: give the text back unless the user typed something new.
      if (stillSelected()) { setDraft(current => (current ? current : text)); setError(errorText(e)); }
      else reportActionError(e, '操作原会话时出错');
    } finally {
      setSending(false);
      setSendingPrompt(false);
    }
  }
  useEffect(() => {
    if (!reconnectSend) return;
    if (reconnectSend.request !== sessionRequest.current || reconnectSend.text !== draft) { setReconnectSend(undefined); return; }
    if (disconnected || reconnectSend.revision === snapshotRevision.current) return;
    setReconnectSend(undefined);
    if (canSend) void send(reconnectSend.mode);
  }, [reconnectSend, disconnected, snapshot, canSend, draft, workspaceId, sessionId]);

  /** The goal pill's "Clear goal": `/goal clear`, confirmed first; during a reply Claude Code runs it at once. */
  async function clearGoal() {
    const goal = snapshot?.sessionId === sessionId ? snapshot?.goal : undefined;
    if (!workspace || !sessionId || !paneId || !snapshot?.panePid || !goal || sending || !canSend) return;
    keepShownChat();
    const ok = await confirmAction({ title: t('telemetry.goalClearTitle'), danger: true, confirmLabel: t('telemetry.goalClear'),
      message: goal.condition ? t('telemetry.goalClearMessage', { ...agentWords(workspace.agent), condition: goal.condition.length > 200 ? goal.condition.slice(0, 200) + '…' : goal.condition })
        : t('telemetry.goalClearMessageUnknown', agentWords(workspace.agent)) });
    if (!ok || selected.current.workspaceId !== workspace.id || selected.current.sessionId !== sessionId) return;
    setSending(true);
    markActionSettling(workspace.id, sessionId);
    setError("");
    try {
      if (inTurn && !restoredDraft) await window.desktop.turnAction(workspace.id, sessionId, paneId, snapshot.panePid, { kind: 'command', text: '/goal clear' });
      else await window.desktop.sendMessage(workspace.id, sessionId, '/goal clear');
    } catch (e) {
      if (selected.current.workspaceId === workspace.id && selected.current.sessionId === sessionId) setError(errorText(e));
    } finally { setSending(false); }
  }

  /** The stop button: shown at once (`StopIntent`), sent now or, while the prompt is still being
   * typed in, once its turn can be stopped. */
  function requestStop() {
    if (!workspace || !sessionId || stopIntentRef.current || question || questionBusy) return;
    keepShownChat();
    const intent = planStop(displayedMessages, outgoingScope, { draft, queued: controls?.queued.length ?? 0, sending: sendingPrompt });
    setStopIntent(intent);
    if (intent.takeBack && intent.text) setDraft(current => current || intent.text!);
    if (!intent.afterSend) void runStop(intent);
  }
  /** Undo what the stop showed: Claude Code kept the prompt, or nothing was stopped. */
  function undoStop(intent: StopIntent) {
    if (intent.takeBack && intent.text) setDraft(current => (current === intent.text ? '' : current));
    setStopIntent(current => (current === intent ? undefined : current));
  }
  async function runStop(intent: StopIntent) {
    if (!workspace || !sessionId || !paneId || !snapshot?.panePid) { undoStop(intent); return; }
    const scope = { workspaceId: workspace.id, sessionId };
    setSending(true);
    markActionSettling(scope.workspaceId, scope.sessionId);
    setError("");
    try {
      const result = await window.desktop.turnAction(scope.workspaceId, scope.sessionId, paneId, snapshot.panePid, { kind: 'stop', ...(intent.keepPrompt && { keepPrompt: true }) });
      // The queue the CLI put back into its box on the stop (Codex CLI), ahead of what is typed here.
      const withdrawn = result?.withdrawn;
      if (withdrawn && selected.current.workspaceId === scope.workspaceId && selected.current.sessionId === scope.sessionId)
        setDraft(current => current.trim() ? `${withdrawn}\n${current}` : withdrawn);
      if (intent.takeBack && !result?.takenBack) undoStop(intent);
      else setStopIntent(current => (current === intent ? undefined : current));
    } catch (e) {
      undoStop(intent);
      if (selected.current.workspaceId === scope.workspaceId && selected.current.sessionId === scope.sessionId) setError(errorText(e));
    } finally { setSending(false); }
  }
  // Clicked while the prompt was typed in: stop once its turn shows, or give up after a while.
  useEffect(() => {
    if (!stopIntent?.afterSend || sendingPrompt) return;
    if (controls?.canStop && paneId && snapshot?.panePid && !sending) {
      const intent = { ...stopIntent, afterSend: false };
      setStopIntent(intent);
      void runStop(intent);
      return;
    }
    const timer = window.setTimeout(() => undoStop(stopIntent), 8000);
    return () => window.clearTimeout(timer);
  }, [stopIntent, sendingPrompt, sending, controls?.canStop, paneId, snapshot?.panePid]);
  // Another chat: a stop shown for this one does not follow.
  useEffect(() => { if (stopIntentRef.current && stopIntentRef.current.scope !== outgoingScope) setStopIntent(undefined); }, [outgoingScope]);

  /** `/btw <question>`: Claude Code answers it in its side panel while the conversation goes on. A bare `/btw` shows the earlier ones. */
  async function askBtw(text: string) {
    const question = btwQuestion(text) ?? '';
    if (!workspace || !sessionId || !paneId || !snapshot?.panePid) return;
    keepShownChat();
    if (!question) {
      setDraft(current => current === text ? '' : current);
      if (snapshot.btw?.exchanges.length) await actOnTurn({ kind: 'btwOpen' }); else showToast(t('composer.btwUsage', words));
      return;
    }
    setDraft(current => current === text ? '' : current);
    setSending(true);
    markActionSettling(workspace.id, sessionId);
    setError('');
    try { await window.desktop.turnAction(workspace.id, sessionId, paneId, snapshot.panePid, { kind: 'btw', question }); }
    catch (e) {
      // Not asked at all: the question goes back into the box.
      if (selected.current.workspaceId === workspace.id && selected.current.sessionId === sessionId) { setDraft(current => current || text); setError(errorText(e)); }
    } finally { setSending(false); }
  }
  async function actOnTurn(action: TurnAction) {
    if (!workspace || !sessionId || !paneId || !snapshot?.panePid || sending || question || questionBusy) return;
    if (action.kind === 'rewindTo' || action.kind === 'openRewind' || action.kind === 'checkpoint' || action.kind === 'restore' || action.kind === 'cancelRewind' || action.kind === 'btw' || action.kind === 'btwOpen' || action.kind === 'btwClose' || action.kind === 'withdrawQueue') {
      markActionSettling(workspace.id, sessionId);
    }
    keepShownChat();
    setSending(true);
    setError("");
    try {
      const result = await window.desktop.turnAction(workspace.id,sessionId,paneId,snapshot.panePid,action);
      const here = selected.current.workspaceId === workspace.id && selected.current.sessionId === sessionId;
      // The queue taken back: into this box ahead of what is typed there (as the CLI puts it ahead of its draft).
      const withdrawn = result?.withdrawn;
      if (action.kind === 'withdrawQueue' && withdrawn) {
        setDraft(current => current.trim() ? `${withdrawn}\n${current}` : withdrawn);
        if (here) composerFocus.request();
      }
      if (action.kind === 'withdrawQueue' && result?.alreadySent && here) setError(t('controller.queueAlreadySent'));
    } catch (e) {
      if (selected.current.workspaceId === workspace.id && selected.current.sessionId === sessionId) setError(errorText(e));
    } finally { setSending(false); }
  }

  async function saveWorkspace(next: Workspace) {
    const saved = await storeWorkspace(next, true);
    if (desktopState().active === view) selectWorkspace(saved);
  }
  /** Saves a folder into the list. `open`: it opens in the pane the user works in (saveWorkspace opens it in this one;
   * another pane opens it once it has the new list). */
  async function storeWorkspace(next: Workspace, open = false) {
    markNavigated();
    if (info.demo)
      throw new Error(
        t('app.demoAddFolder'),
      );
    if (findImportedWorkspace(workspacesRef.current.filter(w => w.id !== next.id), next, next.cwd))
      throw new Error(t('app.folderExists'));
    const saved = await window.desktop.saveWorkspace(next);
    const destination = desktopState().active;
    window.dispatchEvent(new CustomEvent("lectern-projects-updated",{detail:{source:view,saved:saved.id,open:open && destination !== view ? destination : undefined}}));
    trackWorkspace(saved);
    const list = workspacesRef.current;
    workspacesRef.current = list.some(item => item.id === saved.id) ? list.map(item => item.id === saved.id ? saved : item) : [...list, saved];
    setWorkspaces((current) =>
      current.some((item) => item.id === saved.id)
        ? current.map((item) => (item.id === saved.id ? saved : item))
        : [...current, saved],
    );
    return saved;
  }
  /** The merged sidebar's "add folder" with several CLIs checked (WorkspaceDialog): a folder per CLI at the path, the
   * ones a CLI already has left as they are; the folder of the CLI last used (else the first) opens. */
  async function saveWorkspaces(list: Workspace[]) {
    const fresh = list.filter(next => !findImportedWorkspace(workspacesRef.current, next, next.cwd));
    if (!fresh.length) throw new Error(t('merged.folderClisExist'));
    const opened = fresh.find(next => cliOf(next) === desktopState().sidebarAgent) ?? fresh[0];
    for (const next of fresh) if (next !== opened) await storeWorkspace(next);
    await saveWorkspace(opened);
  }

  /** A new folder lists its saved conversations only after the user asks. */
  async function scanHistory(target: Workspace) {
    markNavigated();
    try {
      const saved = await window.desktop.enableHistoryScan(target.id);
      // A changed workspace signature drops any discovery started before the flag flipped.
      trackWorkspace(saved);
      setWorkspaces(current => current.map(item => item.id === saved.id ? saved : item));
      const result = await refresh(saved.id);
      // The active pane shows this folder with nothing open: show its newest conversation, as on selection.
      const shown = desktopState().panes[desktopState().active];
      if (result?.sessions.length && shown?.workspaceId === saved.id && !shown.sessionId) selectFromTree(saved, result.sessions[0].id, { keep: true });
    } catch (e) { setError(errorText(e), target); }
  }

  /** "> " quoted lines appended to the draft, then the caret goes to its end. */
  function quoteIntoComposer(text: string) {
    const quoted = text.trim().split("\n").map(line => line ? `> ${line}` : ">").join("\n");
    setDraft(current => `${current.trimEnd() ? current.trimEnd() + "\n\n" : ""}${quoted}\n\n`);
    requestAnimationFrame(() => {
      const input = inputRef.current;
      if (!input) return;
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
    });
  }

  /** Rename without changing what either pane shows; an open conversation is re-read. */
  async function renameWorkspace(next: Workspace) {
    const saved = await window.desktop.saveWorkspace(next);
    window.dispatchEvent(new CustomEvent("lectern-projects-updated",{detail:{source:view,saved:saved.id}}));
    trackWorkspace(saved);
    setWorkspaces(current => current.map(item => item.id === saved.id ? saved : item));
    void refresh(saved.id);
    if (selected.current.workspaceId === saved.id && selected.current.sessionId) void openSession(saved.id, selected.current.sessionId);
  }

  /** Out of Lectern's sidebar only; the conversation's files on the target stay. */
  function archiveTreeSession(target: Workspace, chat: SessionInfo) {
    archiveSession({ workspaceId: target.id, sessionId: chat.id, title: chat.title || t('app.newChat') });
    const archived = { workspaceId: target.id, sessionId: chat.id, title: "" };
    const showing = (["primary", "secondary"] as const).filter(pane => sameChat(desktopState().panes[pane], archived));
    closeChatTabs(archived);
    // A pane it was the last tab of shows its folder instead.
    for (const pane of showing) if (!desktopState().panes[pane] && (pane === "primary" || desktopState().split))
      showChat(pane, { workspaceId: target.id, sessionId: "", title: "" });
    showToast(t('app.archived'));
  }

  const menuActions: SidebarMenuActions = {
    platform: info.platform, demo: !!info.demo, busy, connections: prefs.connections, agent: prefs.sidebarAgent, merged,
    addFolder: machine => setWorkspaceModal({ machine }),
    login: machine => machine.endpoint.host && loginTo({ host: machine.endpoint.host, port: machine.endpoint.port }, machine.name),
    editConnections: () => openSettingsTab({ section: "manage.projects" }),
    importHistory: machine => {
      const { endpoint } = machine;
      // A remote machine not connected: the dialog's machine step can connect it first.
      const ready = endpoint.kind !== "ssh" || !!endpoint.host && machineConnection(sshMachineKey(endpoint.host, endpoint.port))?.state === "ok";
      setHistoryImport(ready ? { initial: { target: endpoint.kind === "ssh" ? { kind: "ssh", host: endpoint.host, ...(endpoint.port && { port: endpoint.port }) } : { kind: "local" },
        name: endpoint.kind === "ssh" ? machine.name : t('dialogs.thisComputer') } } : {});
    },
    newSession: target => { navigateTo(target); openDraft(draftFolder(target), prefs.active); },
    refresh: target => void refresh(target.id),
    scanHistory: target => void scanHistory(target),
    editWorkspace: target => setWorkspaceModal(editFolder(target)),
    saveWorkspace: renameWorkspace,
    removeWorkspace,
    open: (target, id) => void selectFromTree(target, id, { keep: true }),
    openBeside: async (target, chat) => {
      if (target.kind === "ssh" && target.host && machineDisconnected(target) &&
          !await connectSshMachine({ host: target.host, port: target.port }, machineLabel(target))) return;
      splitChat({ workspaceId: target.id, sessionId: chat.id, title: chat.title || t('app.chat') }, "right");
    },
    reload: (target, id) => {
      navigateTo(target);
      expandWorkspace(target);
      const chat: ChatTarget = { workspaceId: target.id, sessionId: id, title: workspaceStates[target.id]?.data?.sessions.find(c => c.id === id)?.title || t('app.chat') };
      // Where it shows, else its tab, else a new tab in the focused pane; that pane reads it afresh (reloadChatEvent).
      const open = shownIn(desktopState(), chat) ?? chatTabIn(chat), destination = open ?? desktopState().active;
      // Not open yet: to stay; open, only read again (its tab as it was).
      openChat(destination, chat, { keep: !open });
      focusChat(destination);
      window.dispatchEvent(new CustomEvent(reloadChatEvent, { detail: { view: destination, workspaceId: target.id, sessionId: id } }));
    },
    archiveSession: archiveTreeSession,
    editConversationSettings: (target, chat) => void editConversationSettings(target, chat),
  };

  async function removeWorkspace(id: string) {
    markNavigated();
    if (info.demo) throw new Error(t('app.demoCannotRemove'));
    await window.desktop.removeWorkspace(id);
    forgetWorkspace(id);
    forgetProject(id);
    window.dispatchEvent(new Event("lectern-projects-updated"));
    // The list as it is now: a row's members are removed one after another (sidebar-menus.tsx folderMenu).
    const remaining = workspacesRef.current.filter((item) => item.id !== id);
    workspacesRef.current = remaining;
    setWorkspaces(remaining);
    // Its tabs closed with it: another tab of this pane shows, else the first folder left.
    if (workspaceId === id && !desktopState().panes[view]) {
      if (remaining.length) selectWorkspace(remaining[0]);
      else {
        ++sessionRequest.current;
        selected.current = { workspaceId: "", sessionId: "" };
        setDiagnosticContext();
        setWorkspaceId("");
        setSessionId("");
        setSnapshot(undefined);
        await window.desktop.unwatchSession(view);
      }
    }
  }

  async function importHistoryProjects(
    target: HistoryTarget,
    projects: HistoryProject[],
  ) {
    markNavigated();
    if (info.demo)
      throw new Error(
        t('app.demoNoDiscover'),
      );
    const inventory = await window.desktop.listWorkspaces();
    let firstWorkspace: Workspace | undefined;
    try {
      for (const project of projects) {
        if (!project.exists) continue;
        const existing = findImportedWorkspace(
          inventory,
          target,
          project.cwd,
        );
        if (existing) {
          firstWorkspace ??= existing;
          continue;
        }
        const saved = await window.desktop.saveWorkspace({
          ...target,
          id: crypto.randomUUID(),
          name: project.cwd.split("/").filter(Boolean).at(-1) || project.cwd,
          cwd: project.cwd,
        });
        inventory.push(saved);
        firstWorkspace ??= saved;
      }
    } finally {
      // Reflect each successful save even if a later directory fails to import.
      setWorkspaces(inventory);
      window.dispatchEvent(new Event("lectern-projects-updated"));
      if (firstWorkspace) {
        openChat(view, { workspaceId: firstWorkspace.id, sessionId: "", title: "" });
        selectWorkspace(firstWorkspace);
      }
    }
  }

  const visibleSelection = prefs.panes[prefs.active];
  // The sidebar's tab: Claude Code's machines and folders, or Antigravity's (agents.ts).
  const tab = prefs.sidebarAgent;
  // The CLI this pane's messages name: its folder's, or (no folder yet) the sidebar tab's.
  const paneAgent = workspace ? workspaceAgent(workspace) : tab;
  const words = agentWords(paneAgent);
  // Antigravity's step list belongs to its turn: under the conversation while that turn runs, then at its end.
  const taskWorking = activeStatus === "working" || activeStatus === "waiting";
  const taskPlaces = useMemo(() => taskPlacement(shownMessages, snapshot?.tasks, CLI_DISPLAY[paneAgent].turnTasks, taskWorking),
    [shownMessages, snapshot?.tasks, paneAgent, taskWorking]);
  // Merged, the sidebar shows every CLI's (sidebar-merge.ts).
  const tabWorkspaces = useMemo(() => merged ? workspaces : agentWorkspaces(workspaces, tab), [merged, workspaces, tab]);
  const tabConnections = useMemo(() => merged ? prefs.connections : agentConnections(prefs.connections, tab), [merged, prefs.connections, tab]);
  // "Discover conversations" reads one CLI's history: the tab's, or (merged, where the activity bar has no tabs) the
  // one picked in the dialog.
  const discoverCli = merged ? discoverAgent ?? tab : tab;
  // Codex CLI's non-blocking question cards (AsyncQuestionCard.tsx): the answers the records hold, the live state, a way
  // to answer. The same object while nothing in it changed: it is a context above every message.
  const asyncAnswer = useRef<CodexAsyncScope['answer']>(async () => {});
  asyncAnswer.current = async (target, action) => {
    const live = snapshot?.workspaceId === workspaceId && snapshot.sessionId === sessionId ? snapshot : undefined;
    if (!live?.paneId || !live.panePid || terminalLocked || sessionRequest.current !== selectionGeneration
        || selected.current.workspaceId !== workspaceId || selected.current.sessionId !== sessionId) throw new Error(t('codexAsync.changed'));
    keepShownChat();
    await window.desktop.answerAsyncQuestion(workspaceId, sessionId, live.paneId, live.panePid, target, action);
  };
  const shownAsyncScope = useRef<CodexAsyncScope | undefined>(undefined);
  const asyncScope = useMemo(() => {
    if (paneAgent !== 'codex') return undefined;
    const live = snapshot?.workspaceId === workspaceId && snapshot.sessionId === sessionId ? snapshot : undefined;
    const next = { ...asyncRecords(shownMessages ?? []), live: live?.codexAsync, usable: !!live?.paneId && !!live.panePid && !terminalLocked,
      running: activeStatus === "working", busy: !!live?.codexAsyncBusy || questionBusy || busy || sending || settingUIBusy || !!live?.settingBusy || !!live?.trustBusy,
      answer: (target: AsyncQuestionTarget, action: AsyncQuestionAction) => asyncAnswer.current(target, action) };
    return shownAsyncScope.current = sameScope(shownAsyncScope.current, next) ? shownAsyncScope.current : next;
  }, [paneAgent, snapshot, workspaceId, sessionId, shownMessages, terminalLocked, activeStatus, questionBusy, busy, sending, settingUIBusy]);
  /** The connection state in the breadcrumbs: the sidebar's menu of the conversation's machine (connection, folders,
   * discovery). */
  function showMachineMenu(event: React.MouseEvent<HTMLElement>, target: Workspace) {
    const agent = workspaceAgent(target);
    // Merged, the sidebar's machine: every CLI's folders on it.
    const machine = workspaceMachines(info.platform, merged ? mergedConnections(prefs.connections) : agentConnections(prefs.connections, agent),
      merged ? orderProjects(workspaces, prefs.projectOrder) : agentWorkspaces(workspaces, agent)).find(item => item.key === machineKey(target));
    if (!machine) return false;
    const actions = { ...menuActions, agent }, remote = machine.endpoint.kind === "ssh";
    const state = remote && machineDisconnected(target) ? "disconnected" as const : undefined;
    const updated = remote && !info.demo && !state
      ? window.desktop.sshMasterState({ host: machine.endpoint.host!, port: machine.endpoint.port }).then(master => machineMenu(machine, actions, master))
      : undefined;
    // A machine in trouble (not logged in, unreachable): also check it again, as the machine's prompt offers.
    const status = remote ? connectionOf(machine.key) : undefined;
    const retry: MenuEntry[] = remote && (status?.state === "login" || status?.state === "unreachable" || status?.state === "unsupported")
      ? [{ label: t('app.retry'), icon: <RefreshCw size={14} />, onSelect: () => recheckMachine({ host: machine.endpoint.host!, port: machine.endpoint.port }) }, "separator"]
      : [];
    showContextMenu(event, [...retry, ...machineMenu(machine, actions, state)], machine.name, updated?.then(items => [...retry, ...items]));
    return true;
  }
  /** Splitting to a conversation on a disconnected machine connects it first. */
  const connectBeforeSplit = (target: ChatTarget) => {
    const toOpen = workspacesRef.current.find(item => item.id === target.workspaceId);
    return toOpen?.kind === "ssh" && toOpen.host && machineDisconnected(toOpen)
      ? connectSshMachine({ host: toOpen.host, port: toOpen.port }, machineLabel(toOpen)) : true;
  };
  /** The command center's split action: another conversation beside this one, or the focused pane closes. */
  function toggleSplit() {
    if (prefs.split) { closeSplit(prefs.active); return; }
    const ready = alternativeSession ? connectBeforeSplit(alternativeSession) : true;
    if (ready === true) splitChat(alternativeSession, "right");
    else if (ready) void ready.then(connected => { if (connected) splitChat(alternativeSession, "right"); });
  }
  /** An activity bar view: that CLI's machines and folders; the one shown again hides the side bar, as in VS Code. */
  function chooseView(agent: AgentKind) {
    if (agent === prefs.sidebarAgent && prefs.sidebarOpen) setDesktop({ sidebarOpen: false });
    else setDesktop({ sidebarAgent: agent, sidebarOpen: true });
  }
  /** The side bar's "collapse all", as VS Code collapses folders: every machine and folder of the view (and every group
   * when the conversations are grouped), kept in the preferences like any fold. */
  function collapseSidebar() {
    const machines = workspaceMachines(info.platform, tabConnections, tabWorkspaces).map(machine => machine.key);
    setSidebarFolds({ expandedFolders: [], collapsedMachines: [...new Set([...prefs.sidebarFolds.collapsedMachines, ...machines])],
      ...prefs.sidebarSort === "projects" ? {} : { collapsedGroups: [...sidebarGroups] } });
  }
  /** The command center's actions (CommandCenter.tsx): what the sidebar header, its footer and the menus offer. */
  function paletteActions(): PickAction[] {
    const key = info.platform === "darwin" ? "⌘" : "Ctrl+", current = t('workbench.current');
    const focused = prefs.panes[prefs.active], focusedFolder = focused?.sessionId ? workspaces.find(item => item.id === focused.workspaceId) : undefined;
    const bindable = !!focusedFolder && workspaceAgent(focusedFolder) === "claude";
    const action = (id: string, label: string, icon: PickAction["icon"], run: () => void, hint?: string): PickAction =>
      ({ kind: "action", key: id, label, icon, run, hint });
    return [
      action("new-chat", t('app.newChatButton'), SquarePen, newChat, `${key}N`),
      // Merged, the activity bar has one view (all conversations): no CLI to switch to.
      ...merged ? [] : SHOWN_CLIS.map(agent => ({ ...action(`view:${agent}`, t('workbench.switchToAgent', { name: agentLabel(agent) }),
        undefined, () => setDesktop({ sidebarAgent: agent, sidebarOpen: true }), tab === agent ? current : undefined), image: agentMarks[agent] })),
      action("filter", t('workbench.filterSidebar'), Search, () => { setSidebarOpen(true); requestAnimationFrame(() => filterRef.current?.focus()); }, `${key}K`),
      action("sidebar", prefs.sidebarOpen ? t('workbench.collapseSidebar') : t('workbench.expandSidebar'), PanelLeft, () => setSidebarOpen(!prefs.sidebarOpen)),
      action("new-window", t('menu.newWindow'), Columns2, () => void window.desktop?.openNewWindow?.({ sidebarOpen: true }), `${key}⇧N`),
      // Bind a tmux pane to the focused pane's conversation (BindingDialog): Claude Code's only (another CLI's backend
      // refuses it: no session identity to check a pane by), so not offered for another's.
      ...bindable ? [action("bind-tmux", t('app.bindTmux'), Link2,
        () => window.dispatchEvent(new CustomEvent(bindTmuxEvent, { detail: prefs.active })))] : [],
      ...info.demo ? [] : [
        action("discover", t('app.discoverLocal'), History, () => setHistoryImport({})),
        action("add-ssh", t('app.addSshMachine'), Server, () => openSettingsTab({ section: "manage.projects", newMachine: true })),
        ...sshOnly(info.platform) ? [] : [action("add-folder", t('workbench.addLocalFolder'), FolderPlus, addLocalFolder)],
      ],
      action("usage", t('usage.tab'), ChartColumn, () => openUsageTab()),
      action("settings", t('app.settingsTitle'), Settings2, () => openSettingsTab(), `${key},`),
      ...(["light", "dark", "system"] as const).map(theme => action(`theme:${theme}`,
        t('workbench.themeAction', { name: t(theme === "light" ? 'prefs.themeLight' : theme === "dark" ? 'prefs.themeDark' : 'prefs.themeSystem') }),
        theme === "light" ? Sun : theme === "dark" ? Moon : SunMoon, () => setDesktop({ theme }), prefs.theme === theme ? current : undefined)),
      action("guide", t('app.guide'), CircleHelp, () => setHelpOpen(true)),
      action("diagnostics", t('app.diagnostics'), Bug, () => setDiagnosticsOpen(true)),
      action("release-notes", t('app.releaseNotes'), Sparkles, () => setReleaseNotesOpen(true), info.version && `v${info.version}`),
      ...info.demo ? [] : [action("updates", t('update.menuCheck'), Download, checkForUpdatesFromMenu)],
    ];
  }
  // The sidebar follows the conversation in front: a split may show a Claude Code conversation beside an Antigravity
  // one, and the active pane's decides the tab (the user can still switch it by hand).
  const frontWorkspace = workspaces.find(w => w.id === visibleSelection?.workspaceId);
  const frontAgent = frontWorkspace && workspaceAgent(frontWorkspace);
  useEffect(() => {
    if (primary && frontAgent && frontAgent !== desktopState().sidebarAgent) setDesktop({ sidebarAgent: frontAgent });
  }, [primary, frontAgent, visibleSelection?.workspaceId, prefs.active]);
  // A new chat can move to another folder on the same machine (of the same CLI). Merged: to another row there, in its
  // folder of this CLI when it has one (else the one a new chat there starts in), this one's own folder for its row.
  const sameMachineFolders = !workspace ? [] : !merged
    ? workspaces.filter(item => machineKey(item) === machineKey(workspace) && workspaceAgent(item) === workspaceAgent(workspace))
    : folderGroups(orderProjects(workspaces.filter(item => machineKey(item) === machineKey(workspace)), prefs.projectOrder)).map(group =>
      group.members.find(member => member.id === workspace.id) ?? group.members.find(member => cliOf(member) === cliOf(workspace)) ?? draftFolder(group.lead));
  /** The new chat moves to another folder (on the same machine): the typed text with it (not copied, and not over text
   * already waiting there), its model, effort, launch mode and settings file too unless `reset` (another CLI's folder:
   * models, efforts and settings files are each CLI's own), when only full access goes with it. */
  function moveDraft(from: Workspace, to: Workspace, reset = false) {
    const fromKey = draftKey(from.id, ""), toKey = draftKey(to.id, "");
    if (draft) unsentDrafts.set(toKey, mergeDraft(unsentDrafts.get(toKey) ?? "", draft));
    unsentDrafts.delete(fromKey);
    const fromFile = draftFileByFolder.get(from.id);
    // Another CLI's: its own settings file format too (Claude Code's JSON, Codex CLI's TOML profile), so let the target CLI's default apply.
    if (reset) {
      launchChoicesByFolder.delete(to.id);
      if (draftChoices.bypass !== undefined) keepLaunchChoices(to.id, { bypass: draftChoices.bypass });
      draftFileByFolder.delete(to.id);
    } else {
      if (!launchChoicesByFolder.has(to.id)) keepLaunchChoices(to.id, draftChoices);
      if (!draftFileByFolder.has(to.id) && fromFile !== undefined) draftFileByFolder.set(to.id, fromFile);
    }
    launchChoicesByFolder.delete(from.id);
    draftFileByFolder.delete(from.id);
    // The new chat moves to the other folder in its tab.
    markNavigated();
    enterDraft(to);
  }
  const [draftCliBusy, setDraftCliBusy] = useState(false);
  /** Merged: the new chat goes to its row's folder of `next` (the CLI then last used, so the next new chat starts
   * there too); a row without one gets it first, the same machine, path and name. */
  async function switchDraftCli(next: CliKind) {
    if (!workspace || cliOf(workspace) === next || info.demo || draftCliBusy) return;
    const from = workspace;
    setDraftCliBusy(true);
    try {
      const to = folderGroup(from).members.find(member => cliOf(member) === next) ?? await storeWorkspace({
        id: crypto.randomUUID(), name: from.name, kind: from.kind, cwd: from.cwd,
        ...from.kind === "ssh" && { host: from.host, ...from.port && { port: from.port } },
        // As a folder added by hand: its saved conversations are scanned once asked.
        historyScan: false, ...agentField(next) });
      if (selected.current.workspaceId !== from.id || selected.current.sessionId) return;
      setDesktop({ sidebarAgent: next });
      moveDraft(from, to, true);
    } catch (error) { setError(errorText(error), from); }
    finally { setDraftCliBusy(false); }
  }
  const archivedKeys = new Set(prefs.archivedSessions.map(a => archiveKey(a.workspaceId, a.sessionId)));
  const alternativeSession = Object.values(workspaceStates).flatMap(entry => (entry.data?.sessions || [])
    .filter(chat => chat.paneId || !archivedKeys.has(archiveKey(entry.data!.workspace.id, chat.id))).map(chat => ({
    workspaceId:entry.data!.workspace.id,sessionId:chat.id,title:chat.title || t('app.chat'),
  }))).find(chat=>!sameChat(chat,prefs.panes[view])) || null;
  /**
   * Opens a conversation: a single click in the sidebar, the pet's panel and notifications open it in the pane's preview
   * tab; `keep` (a double click, Enter, the middle button, the command center, 「打开」) to stay. `focus`: the keyboard
   * goes to its input box (a double click, Enter).
   */
  async function selectFromTree(w:Workspace,id:string,{ keep = false, focus = false }: ChatOpen = {}) {
    if (w.kind === "ssh" && w.host && machineDisconnected(w) &&
        !await connectSshMachine({ host: w.host, port: w.port }, machineLabel(w))) return;
    navigateTo(w);
    expandWorkspace(w);
    const chat:ChatTarget={workspaceId:w.id,sessionId:id,title:workspaceStates[w.id]?.data?.sessions.find(c=>c.id===id)?.title || t('app.chat')};
    // A conversation shows in one pane at most: one already shown gets the focus there.
    const shown = shownIn(desktopState(), chat);
    if (shown) {
      if (keep) keepChatTab(shown, chat);
      focusChat(shown);
      window.dispatchEvent(new CustomEvent("lectern-return-to-chat", { detail: shown }));
      if (focus) focusComposerOf(shown, chat);
      return;
    }
    // It has one tab at most: an open one shows in its pane, otherwise a new tab opens in the focused pane.
    const destination = chatTabIn(chat) ?? desktopState().active;
    openChat(destination, chat, { keep });
    focusChat(destination);
    if (focus) focusComposerOf(destination, chat);
    if (destination === view && (selected.current.workspaceId !== w.id || selected.current.sessionId !== id))
      void openSession(w.id,id);
  }
  const selectPetSession = useRef(selectFromTree);
  selectPetSession.current = selectFromTree;
  useEffect(() => {
    if (!primary) return;
    return window.desktop?.onOpenSession?.(({ workspaceId, sessionId }) => {
      const target = workspacesRef.current.find(item => item.id === workspaceId);
      if (target) void selectPetSession.current(target, sessionId);
    });
  }, [primary]);
  // The command center's "bind a tmux pane" for this pane's conversation.
  useEffect(() => {
    const bind = (event: Event) => {
      if ((event as CustomEvent<ChatView>).detail !== view || !sessionId) return;
      setBindingOpen(true);
      if (workspace) void refresh(workspace.id);
    };
    window.addEventListener(bindTmuxEvent, bind);
    return () => window.removeEventListener(bindTmuxEvent, bind);
  });
  useEffect(() => {
    const returnToChat = (event: Event) => {
      if ((event as CustomEvent<ChatView>).detail === view) resetPanel();
    };
    window.addEventListener("lectern-return-to-chat", returnToChat);
    return () => window.removeEventListener("lectern-return-to-chat", returnToChat);
  }, [view]);
  // The sidebar's 「重新加载对话」 for this pane (menuActions.reload put the conversation in it first).
  useEffect(() => {
    const reload = (event: Event) => {
      const detail = (event as CustomEvent<{ view: ChatView; workspaceId: string; sessionId: string }>).detail;
      if (detail?.view !== view) return;
      void openSession(detail.workspaceId, detail.sessionId, { reload: true, reconnect: true });
    };
    window.addEventListener(reloadChatEvent, reload);
    return () => window.removeEventListener(reloadChatEvent, reload);
  }, [view, openSession]);
  // Not while a switch runs: an Antigravity CLI gateway effort restarts the conversation (no pane for a moment).
  const savedSessionReady = !!sessionId && snapshot?.status === "idle" && !snapshot.pendingFork && !snapshot.settingBusy && !paneId && !!session?.path;
  // A saved chat's resume bar that comes with opening it (its first read and the folder list in, which a slow
  // machine takes a while for) is not news: the input area keeps it still (ConversationTranscript dockQuiet).
  const openedAt = useRef({ key: "", at: 0 }), openKey = `${workspaceId}:${sessionId ?? ""}`;
  if (openedAt.current.key !== openKey) openedAt.current = { key: openKey, at: Date.now() };
  const dockQuiet = savedSessionReady && Date.now() - openedAt.current.at < 10_000 ? `saved:${openKey}` : undefined;
  // Nothing of the conversation in yet: its first read under way (a spinner) or failed (why, and 「重试」), in its place.
  const load = transcriptLoad({ sessionId,
    shown: !!shownMessages?.length || !!taskPlaces.bottom?.length || (snapshotShown && !!snapshot?.historyPage?.hasOlder),
    snapshot: snapshotShown ? snapshot : undefined, disconnected: t('backend.sshDisconnected'),
    openError: openFailure?.chat === chatKey ? openFailure?.message : undefined });
  // The error banner's 「重试」 for a conversation: its folder's list and the conversation read again.
  const retryOpen = () => {
    if (!workspaceId || !sessionId) return;
    if (workspace) void refresh(workspace.id);
    void openSession(workspaceId, sessionId, { reconnect: true });
  };
  const currentError = error || snapshot?.error || workspaceError;
  const resumeError = savedSessionReady && !currentError && resumeState && 'error' in resumeState ? resumeState.error : '';
  // After a refusal of full access (as root) or a declined consent, the way on is a usual resume.
  const bypassFallback = !!resumeError && !!resumeState && 'error' in resumeState && !!resumeState.bypass;
  // A new chat that failed to start with full access: its message is back in the box, a usual start the way on.
  const startFallback = !sessionId && !!workspaceId && bypassStartFailed?.workspaceId === workspaceId && !!error && bypassStartFailed.error === error;
  const resumeNotice = !!paneId && resumeState && 'notice' in resumeState ? resumeState.notice : '';
  const bannerText = currentError || resumeError;
  const bannerOrigin = error ? errorState.origin ?? workspace : workspace;
  // The conversation's place says it (TranscriptLoad), with 「重试」 and the login there.
  const errorInPlace = load?.state === "failed" && load.message === bannerText;
  // At startup a machine that is not connected shows only in the sidebar: what
  // was restored from last time raises no connection prompt until the user
  // goes somewhere (a machine, folder or conversation) or acts on a folder.
  const quietBanner = !navigated && sshConnectionError(bannerText)
    // The machine's notice below already says what is missing and how to install it.
    || isMissingToolsError(bannerText) && hostLacks.length > 0 || errorInPlace;
  const hostConnection = workspace?.kind === "ssh" ? connectionOf(sshMachineKey(workspace.host ?? "", workspace.port))?.state : undefined;
  const promptStatus = machinePrompt && connectionOf(machinePrompt.key);
  const promptConnection = promptStatus && (promptStatus.state === "login" || promptStatus.state === "unreachable" || promptStatus.state === "unsupported")
    // The error above already names this machine and offers its login.
    && !(bannerText && (!quietBanner || errorInPlace) && sshConnectionError(bannerText) && bannerOrigin?.kind === "ssh"
      && sshMachineKey(bannerOrigin.host ?? "", bannerOrigin.port) === machinePrompt.key) ? promptStatus : undefined;
  const paneRef = useRef({
    loadEarlierMessages, loadThroughTurn, actOnTurn, quoteIntoComposer, chooseActivity,
    chooseView, openUsageTab, openSettingsTab, setHelpOpen, setDiagnosticsOpen, setReleaseNotesOpen,
    setWorkspaceModal, navigateTo, toggleWorkspace, expandWorkspace, selectFromTree, openDraft, draftFolder,
    renameTreeSession, refresh, editFolder, loginTo, scanHistory, paletteActions, menuActions,
    workspaceId, sessionId, expandedWorkspaces, info, prefs,
  });
  paneRef.current = {
    loadEarlierMessages, loadThroughTurn, actOnTurn, quoteIntoComposer, chooseActivity,
    chooseView, openUsageTab, openSettingsTab, setHelpOpen, setDiagnosticsOpen, setReleaseNotesOpen,
    setWorkspaceModal, navigateTo, toggleWorkspace, expandWorkspace, selectFromTree, openDraft, draftFolder,
    renameTreeSession, refresh, editFolder, loginTo, scanHistory, paletteActions, menuActions,
    workspaceId, sessionId, expandedWorkspaces, info, prefs,
  };
  const stableHandlers = useMemo(() => ({
    loadEarlier: (cursor: string) => paneRef.current.loadEarlierMessages(cursor),
    loadThroughTurn: (uuid: string) => paneRef.current.loadThroughTurn(uuid),
    turnIndex: () => window.desktop.turnIndex(paneRef.current.workspaceId, paneRef.current.sessionId),
    onRewind: (uuid: string) => void paneRef.current.actOnTurn({ kind: 'rewindTo', uuid }),
    onQuote: (text: string) => paneRef.current.quoteIntoComposer(text),
    onActivityChoice: (open: boolean) => paneRef.current.chooseActivity(open),
    onActivityPath: (path: string) => openArtifact({ path }),
    onActivityAttachment: (file: MessageAttachment) => openArtifact(file.path ? { path: file.path } : { attachment: file }),
    onActivityTask: (item?: SessionActivity, group?: ActivityKind) => openInPanel({ kind: "task", item, group }),
    onViewSelect: (agent: AgentKind) => paneRef.current.chooseView(agent),
    onAllSidebar: () => setDesktop({ sidebarOpen: !paneRef.current.prefs.sidebarOpen }),
    onUsage: () => paneRef.current.openUsageTab(),
    onSettings: () => paneRef.current.openSettingsTab(),
    onGuide: () => paneRef.current.setHelpOpen(true),
    onDiagnostics: () => paneRef.current.setDiagnosticsOpen(true),
    onReleaseNotes: () => paneRef.current.setReleaseNotesOpen(true),
    onAddFolder: (machine: WorkspaceMachine) => paneRef.current.setWorkspaceModal({ machine }),
    onToggle: (target: Workspace) => { paneRef.current.navigateTo(target); paneRef.current.toggleWorkspace(target); },
    onToggleGroup: (members: Workspace[], open: boolean) => {
      paneRef.current.navigateTo(members[0]);
      for (const member of members) if (open ? paneRef.current.expandedWorkspaces.has(member.id) : true) {
        if (open) paneRef.current.toggleWorkspace(member); else paneRef.current.expandWorkspace(member, "always");
      }
    },
    onSelect: (w: Workspace, id: string, options?: ChatOpen) => void paneRef.current.selectFromTree(w, id, options),
    onNavigateMachine: (machine: WorkspaceMachine) => paneRef.current.navigateTo(machine.endpoint),
    onOpenMachine: (machine: WorkspaceMachine) => {
      if (machine.folders.length) paneRef.current.openDraft(paneRef.current.draftFolder(machine.folders[0]), paneRef.current.prefs.active, { keep: false });
      else if (!paneRef.current.info.demo) paneRef.current.setWorkspaceModal({ machine });
    },
    onRename: async (id: string, chat: string, title: string) => {
      keepChatTabs({ workspaceId: id, sessionId: chat, title: "" });
      try { await paneRef.current.renameTreeSession(id, chat, title); } catch (error) { throw new Error(errorText(error)); }
    },
    onRefresh: (id: string) => { void paneRef.current.refresh(id); },
    onNew: (target: Workspace) => { paneRef.current.navigateTo(target); paneRef.current.openDraft(paneRef.current.draftFolder(target), paneRef.current.prefs.active); },
    onEdit: (target: Workspace) => paneRef.current.setWorkspaceModal(paneRef.current.editFolder(target)),
    onLogin: (machine: WorkspaceMachine) => { if (machine.endpoint.host) paneRef.current.loginTo({ host: machine.endpoint.host, port: machine.endpoint.port }, machine.name); },
    onScanHistory: (target: Workspace) => void paneRef.current.scanHistory(target),
    tabOrigin: (item: Workspace) => `${item.name} · ${machineName(item, paneRef.current.info.platform, paneRef.current.prefs.connections)}`,
    titleMachine: (item: Workspace) => machineName(item, paneRef.current.info.platform, paneRef.current.prefs.connections),
    titleActions: () => paneRef.current.paletteActions(),
    titleOpenChat: (target: Workspace, id: string) => void paneRef.current.selectFromTree(target, id, { keep: true }),
  }), [openArtifact, openInPanel]);
  const stableMenuActions = useMemo<SidebarMenuActions>(() => ({
    platform: info.platform, demo: !!info.demo, busy, connections: prefs.connections, agent: prefs.sidebarAgent, merged,
    addFolder: m => paneRef.current.menuActions.addFolder(m),
    login: m => paneRef.current.menuActions.login(m),
    editConnections: () => paneRef.current.menuActions.editConnections(),
    importHistory: m => paneRef.current.menuActions.importHistory(m),
    newSession: target => paneRef.current.menuActions.newSession(target),
    refresh: target => paneRef.current.menuActions.refresh(target),
    scanHistory: target => paneRef.current.menuActions.scanHistory(target),
    editWorkspace: target => paneRef.current.menuActions.editWorkspace(target),
    saveWorkspace: next => paneRef.current.menuActions.saveWorkspace(next),
    removeWorkspace: id => paneRef.current.menuActions.removeWorkspace(id),
    open: (target, id) => paneRef.current.menuActions.open(target, id),
    openBeside: (target, chat) => paneRef.current.menuActions.openBeside(target, chat),
    openInNewWindow: (target, chat) => {
      const scope = sessionScopeKey({ workspaceId: target.id, sessionId: chat.id });
      const savedPanel = scope ? sidePanelFor(desktopState(), scope) : undefined;
      void window.desktop?.detachTabToWindow?.({
        tab: { workspaceId: target.id, sessionId: chat.id, title: chat.title || t("app.chat") },
        ...(savedPanel ? { sidePanel: savedPanel } : {}),
        sidebarOpen: false,
      });
    },
    moveFromWindow: (sourceWindowId, target, chat) => {
      void (async () => {
        await window.desktop?.holdTabTransfer?.(target.id, chat.id).catch(() => {});
        await window.desktop?.removeTabFromWindow?.(sourceWindowId, { workspaceId: target.id, sessionId: chat.id });
        void paneRef.current.selectFromTree(target, chat.id, { keep: true, focus: true });
      })();
    },
    reload: (target, id) => paneRef.current.menuActions.reload(target, id),
    archiveSession: (target, chat) => paneRef.current.menuActions.archiveSession(target, chat),
    editConversationSettings: (target, chat) => paneRef.current.menuActions.editConversationSettings(target, chat),
  }), [info.platform, info.demo, busy, prefs.connections, prefs.sidebarAgent, merged]);
  const activityMachineName = workspace ? machineName(workspace, info.platform, prefs.connections) : "";
  const activityRemote = workspace?.kind === "ssh";
  const activityMachine = useMemo(() => ({ name: activityMachineName, remote: activityRemote }), [activityMachineName, activityRemote]);
  const activityOverlay = useMemo(() => sessionId && workspace ? (
    <ActivityFloat key={activityScope} workspaceId={workspace.id} folderName={workspace.name} items={items}
      attachments={activityAttachments} sessionId={sessionId} refreshKey={activityRefresh} choice={activityAsked} cliVersion={snapshot?.cliVersion}
      machine={activityMachine} terminalOpen={terminalOpen} manuallyExpanded={manuallyExpandedActivity}
      onChoice={stableHandlers.onActivityChoice} onShownChange={setActivityShown}
      onOpenPath={stableHandlers.onActivityPath} onOpenAttachment={stableHandlers.onActivityAttachment}
      onOpenTask={stableHandlers.onActivityTask} />
  ) : undefined, [activityScope, workspace, items, activityAttachments, sessionId, activityRefresh, activityAsked, snapshot?.cliVersion,
    activityMachine, terminalOpen, manuallyExpandedActivity, stableHandlers]);
  const dockKey = [
    terminalOpen ? 1 : 0, question ? 1 : 0, permission ? 1 : 0, directoryTrust ? 1 : 0,
    launch && launch.phase !== "creating" && launch.sessionId === sessionId ? launch.phase : "",
    snapshot?.pendingFork ? 1 : 0, savedSessionReady ? 1 : 0, controls?.queued.length ?? 0,
    controls?.rewind ? 1 : 0, snapshot?.btw?.open ? 1 : 0, snapshot?.goal ? 1 : 0,
    snapshot?.turnProgress ? 1 : 0, snapshot?.sleeping ? 1 : 0, activeStatus === "working" ? 1 : 0, rewindOpen ? 1 : 0,
  ].join("|");
  // The shown conversation's transcript (kept for its tab when another one shows: TranscriptSlots.tsx).
  const transcriptElement = (
    <ConversationTranscript ref={transcript} dock={composerDock} dockQuiet={dockQuiet} dockKey={dockKey} workspace={workspace} sessionId={snapshot?.sessionId}
      chat={workspaceId && sessionId ? { workspaceId, sessionId } : undefined} resume={resumedSelection.current === selectionGeneration}
      replyDetail={prefs.replyDetail} showThinkingAsText={prefs.showThinkingAsText} sleeping={!!snapshot?.sleeping} sleepDurationMs={snapshot?.sleepDurationMs} onFollowLatest={setFollowingLatest}
      tasks={taskPlaces.bottom} turnTasks={taskPlaces.after} messages={shownMessages} historyPage={snapshot?.historyPage}
      loadEarlier={stableHandlers.loadEarlier} openArtifact={openArtifact}
      turnIndex={workspaceId && sessionId ? stableHandlers.turnIndex : undefined} loadThroughTurn={stableHandlers.loadThroughTurn}
      onRewind={canRewind ? stableHandlers.onRewind : undefined}
      onQuote={snapshot?.sessionId ? stableHandlers.onQuote : undefined}
      overlay={activityOverlay}>
        {load ? <TranscriptLoadView key={`${load.state}\n${transcriptKey}`} load={load} onRetry={retryOpen}
          login={load.state === "failed" && workspace?.kind === "ssh" && workspace.host && needsSshLogin(load.message)
            ? { label: t('app.login', { machine: machineLabel(workspace) }), run: () => loginTo({ host: workspace.host!, port: workspace.port }) } : undefined} />
        : <div className="welcome">
          <LecternMark className="welcome-symbol" />
          <h1>{workspace ? t('app.startNewChat') : primary ? (workspaces.length ? t('workbench.noOpenChat') : t('app.addProjectFolder')) : t('app.chooseSplitChat')}</h1>
          <p>{workspace ? (folderResolving ? t('app.readingFolder') : t('app.firstMessageHint', words))
            : primary ? (workspaces.length ? t('workbench.noOpenChatHint') : sshOnly(info.platform) ? t('app.welcomeWindows')
              : t('app.welcomeIntro', words)) : t('app.splitHint')}</p>
          {workspace ? (<>
            <div className="welcome-workspace">
              <span>
                {workspace.kind === "ssh" ? (
                  <Server size={16} />
                ) : (
                  <Folder size={16} />
                )}
              </span>
              <div>
                <strong>{workspace.name}</strong>
                <code>{workspace.cwd}</code>
              </div>
              {sameMachineFolders.length > 1 && isDraft && !launch ? <select className="welcome-folder-switch" aria-label={t('app.draftFolder')}
                value={workspace.id} onChange={event => {
                  const next = sameMachineFolders.find(item => item.id === event.target.value);
                  // Merged, a row whose folder is another CLI's: that CLI's models and efforts.
                  if (next) moveDraft(workspace, next, cliOf(next) !== cliOf(workspace));
                }}>
                {sameMachineFolders.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
              </select> : <Check size={15} />}
            </div>
            {/* Merged, the new chat's CLI is picked here (the activity bar has no CLI views then). */}
            {merged && isDraft && !launch && <div className="draft-cli">
              <span>{t('merged.draftCli')}</span>
              <CliSwitch compact value={cliOf(workspace)} label={t('merged.draftCli')} disabled={info.demo || draftCliBusy}
                hint={cli => folderGroup(workspace).members.some(member => cliOf(member) === cli) ? undefined : t('merged.draftCliAdds', { name: agentLabel(cli) })}
                onChange={cli => void switchDraftCli(cli)} />
            </div>}
            {/* Codex, Antigravity: the account this machine's CLI uses, and switching it before the chat starts. */}
            {isDraft && !launch && !info.demo && (workspace.agent === "codex" || workspace.agent === "agy") &&
              <DraftAccount workspace={workspace} machineName={machineName(workspace, info.platform, prefs.connections)} disabled={busy} />}
          </>) : !primary ? (
            primaryWorkspace && <button className="secondary-button" onClick={() => openDraft(primaryWorkspace)}>
              <Plus size={16}/>{t('app.newChatIn', { name: primaryWorkspace.name })}
            </button>
          ) : workspaces.length ? null : (
            <div className="welcome-connect-actions">
              {!sshOnly(info.platform) && <>
              <button className="primary-button" onClick={() => setHistoryImport({ initial: { target: { kind: "local" }, name: t('dialogs.thisComputer') } })} disabled={info.demo}
                title={t('app.scanTitle', words)}>
                <History size={17} />
                {t('app.scanLocal')}
              </button>
              <button className="secondary-button" onClick={addLocalFolder} disabled={info.demo}>
                <FolderPlus size={17} />
                {t('app.addLocalFolder')}
              </button>
              </>}
              <button className={sshOnly(info.platform) ? "primary-button" : "secondary-button"} onClick={() => openSettingsTab({ section: "manage.projects", newMachine: true })} disabled={info.demo}>
                <Server size={17} />
                {t('app.addSsh')}
              </button>
            </div>
          )}
        </div>}
    </ConversationTranscript>
  );
  // The pane's connection state at the right of its breadcrumbs: a remote machine's own trouble first, else the
  // conversation's state. A click opens the machine's connection actions (login, retry, connect, discover…).
  const hostStatusInfo = workspace?.kind === "ssh" ? connectionOf(sshMachineKey(workspace.host ?? "", workspace.port)) : undefined;
  const machineState = disconnected ? "disconnected" as const
    : hostStatusInfo?.state === "login" || hostStatusInfo?.state === "unreachable" || hostStatusInfo?.state === "unsupported" ? hostStatusInfo.state : undefined;
  const machineMessage = hostStatusInfo && "message" in hostStatusInfo ? hostStatusInfo.message : undefined;
  const statusKind = machineState === "disconnected" ? "disconnected" : machineState ? "problem"
    : navigationState?.kind === "history" || navigationState?.kind === "unknown" ? "offline" : (navigationState?.kind ?? activeStatus);
  const statusTitle = !machineState && (navigationState?.background || navigationState?.sleeping) ? navigationState.detail : undefined;
  // data-state decides whether the tag shows and how (connection-status.ts, workbench-layout.css); it ends the row, so
  // its width can change without moving anything.
  const shownStatus = connectionStatus({ machine: machineState, navigation: navigationState, status: activeStatus, sleeping: !!snapshot?.sleeping, chat: !!sessionId,
    workspace: workspace?.kind });
  const statusTag = (
    <ConnectionState className={`connection-status status-${statusKind}`} state={shownStatus.state} title={statusTitle}
      tip={workspace && !statusTitle ? tip(t('workbench.remoteTip', { name: machineName(workspace, info.platform, prefs.connections) }), machineMessage) : undefined}
      onClick={workspace ? event => { if (showMachineMenu(event, workspace)) expandedWhileMenuOpen(event.currentTarget); } : undefined}>
      <span className="connection-dot" />
      <span className="connection-label">{t(shownStatus.label)}</span>
    </ConnectionState>
  );
  const harnessView: HarnessView = merged ? "all" : tab;
  const selectHarnessView = (next: HarnessView) => {
    if (next === harnessView) return;
    setDesktop(next === "all" ? { sidebarLayout: "merged" } : { sidebarLayout: "separate", sidebarAgent: next });
  };
  const openSidebarMoreMenu = (event: React.MouseEvent<HTMLButtonElement>) => {
    const entries: (MenuEntry | false | "separator")[] = [
      { label: t("app.discoverLocal"), icon: <History size={14} />, disabled: info.demo, onSelect: () => setHistoryImport({}) },
      { label: t("app.addSshMachine"), icon: <ServerPlusIcon size={14} />, disabled: info.demo, onSelect: () => openSettingsTab({ section: "manage.projects", newMachine: true }) },
      !sshOnly(info.platform) && { label: t("workbench.addLocalFolder"), icon: <FolderPlus size={14} />, disabled: info.demo, onSelect: addLocalFolder },
      "separator",
      { label: t("workbench.collapseAll"), icon: <CollapseAllIcon size={14} />, onSelect: collapseSidebar },
    ];
    showContextMenu(event, entries, t("workbench.moreActions"));
  };
  const content = (
    <div data-platform={info.platform} className={`app-shell${primary ? "" : " desk-secondary"}${sidebarOpen ? "" : " sidebar-collapsed"}`}>
      <div className="conversation-layout">
      {primary && <ResizableSidebar collapsed={!sidebarOpen} onToggleCollapse={() => setSidebarOpen(!sidebarOpen)}>
        <div className="hs-head">
          <HarnessSwitch
            value={harnessView}
            marks={agentMarks}
            onSelect={selectHarnessView}
            onNew={newChat}
            onMore={openSidebarMoreMenu}
            newShortcut={info.platform === "darwin" ? "⌘N" : "Ctrl+N"}
          />
          <label className="project-filter">
            <Search size={14} />
            <input ref={filterRef} aria-label={t('app.filter')} placeholder={t('app.filter')} value={filter} onChange={e => setFilter(e.target.value)}
              onKeyDown={e => { if (e.key === "Escape") { setFilter(""); e.currentTarget.blur(); } }} />
            <span className="filter-inline-actions" onClick={e => e.preventDefault()}>
              <button type="button" className="sidebar-resumed-toggle"
                aria-label={t('sidebar.resumedOnly')} aria-pressed={prefs.sidebarResumedOnly}
                data-active={prefs.sidebarResumedOnly || undefined}
                {...tip(t('sidebar.resumedOnly'), t(prefs.sidebarResumedOnly ? 'sidebar.resumedOnlyOnTip' : 'sidebar.resumedOnlyOffTip'))}
                onClick={() => setDesktop({ sidebarResumedOnly: !prefs.sidebarResumedOnly })}>
                <CircleDot size={13} aria-hidden="true" />
              </button>
              <SidebarSortButton mode={prefs.sidebarSort} />
            </span>
          </label>
        </div>
        <SidebarTree
          platform={info.platform}
          onAddFolder={stableHandlers.onAddFolder}
          filter={filter}
          workspaces={tabWorkspaces}
          connections={tabConnections}
          states={workspaceStates}
          projectsLoaded={loaded}
          expanded={expandedWorkspaces}
          workspaceId={visibleSelection && !isSpecialTab(visibleSelection) ? visibleSelection.workspaceId : ""}
          sessionId={visibleSelection && !isSpecialTab(visibleSelection) ? visibleSelection.sessionId : ""}
          snapshot={snapshot}
          otherSnapshot={prefs.split && prefs.panes.secondary?.sessionId === otherSnapshot?.sessionId && prefs.panes.secondary?.workspaceId === otherSnapshot?.workspaceId ? otherSnapshot : undefined}
          busy={busy}
          demo={info.demo}
          onToggle={stableHandlers.onToggle}
          merged={merged}
          onToggleGroup={stableHandlers.onToggleGroup}
          otherWindows={otherWindows}
          onSelect={stableHandlers.onSelect}
          onNavigateMachine={stableHandlers.onNavigateMachine}
          onOpenMachine={stableHandlers.onOpenMachine}
          draftWorkspaceId={visibleSelection?.draft ? visibleSelection.workspaceId : undefined}
          splitOpen={unfocusedChat(prefs)}
          onRename={stableHandlers.onRename}
          onRefresh={stableHandlers.onRefresh}
          onNew={stableHandlers.onNew}
          onEdit={stableHandlers.onEdit}
          onLogin={stableHandlers.onLogin}
          onScanHistory={stableHandlers.onScanHistory}
          menuActions={stableMenuActions}
        />
        <div className="sidebar-footer">
          <SidebarQuotaBar
            platform={info.platform}
            connections={prefs.connections}
            workspaces={workspaces}
            demo={info.demo}
            onManageAccounts={stableHandlers.onSettings}
          />
          <div className="sidebar-footer-row">
          <div className="sidebar-footer-actions">
            <button
              type="button"
              className="sidebar-footer-btn"
              aria-label={t("usage.tab")}
              aria-pressed={specialTabKind(visibleSelection) === "usage"}
              {...tip(t("usage.tab"), t("app.usageTitle"))}
              onClick={() => openUsageTab()}
            >
              <ChartColumn size={16} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="sidebar-footer-btn"
              aria-label={t("app.settingsTitle")}
              aria-pressed={specialTabKind(visibleSelection) === "settings"}
              {...tip(t("app.settings"), t("app.settingsTitle"))}
              onClick={stableHandlers.onSettings}
            >
              <Settings2 size={16} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="sidebar-footer-btn"
              aria-label={t("app.guide")}
              {...tip(t("app.guide"))}
              onClick={() => setHelpOpen(true)}
            >
              <CircleHelp size={16} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="sidebar-footer-btn"
              aria-label={t("app.diagnostics")}
              {...tip(t("app.diagnostics"), t("app.diagnosticsTitle"))}
              onClick={() => setDiagnosticsOpen(true)}
            >
              <Bug size={16} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="sidebar-footer-btn"
              aria-label={t("app.releaseNotes")}
              {...tip(t("app.releaseNotes"), [t("app.releaseNotesTitle"), info.version && t("workbench.versionTip", { version: info.version })].filter(Boolean).join("\n"))}
              onClick={() => setReleaseNotesOpen(true)}
            >
              <Sparkles size={16} aria-hidden="true" />
            </button>
          </div>
          {info.version && (
            <button
              type="button"
              className="sidebar-footer-version"
              data-version={info.version}
              aria-label={t("workbench.versionTip", { version: info.version })}
              {...tip(t("workbench.versionTip", { version: info.version }), t("app.releaseNotesTitle"))}
              onClick={() => setReleaseNotesOpen(true)}
            >
              v{info.version}
            </button>
          )}
          </div>
        </div>
      </ResizableSidebar>}

      <SplitWorkspace view={view}>
      <main className={`main-area${panel.shown ? " artifact-open" : ""}`} {...attachments.dropTarget}>
        {specialTab === "settings" && (
          <SettingsPane
            workspaces={workspaces}
            agent={tab}
            platform={info.platform}
            demo={info.demo}
            hookStatus={snapshot?.workspaceId === workspaceId && snapshot.sessionId === sessionId ? snapshot.dialogHooks : undefined}
            onClose={() => { const shown = desktopState().panes[view]; if (shown) closeChatTab(view, shown); }}
          />
        )}
        {specialTab === "usage" && (
          <UsagePane
            platform={info.platform}
            demo={info.demo}
            connections={prefs.connections}
            workspaces={workspaces}
            onClose={() => { const shown = desktopState().panes[view]; if (shown) closeChatTab(view, shown); }}
          />
        )}
        <div ref={surfaceRef} className="conversation-surface" hidden={!!specialTab} data-panel-mode={panel.shown ? panelLayout.mode : undefined}>
        {/* Unified 36px conversation context bar: machine › folder + status tag + conversation tools. */}
        <nav className="editor-breadcrumbs session-context" aria-label={t('workbench.breadcrumbs')}>
          <ol>
            {workspace && <li>
              <button type="button" className="breadcrumb" aria-label={t('workbench.findOnMachine', { name: machineName(workspace, info.platform, prefs.connections) })}
                {...tip(t('workbench.findOnMachine', { name: machineName(workspace, info.platform, prefs.connections) }))}
                onClick={() => openCommandCenter(machineName(workspace, info.platform, prefs.connections))}>
                {workspace.kind === "ssh" ? <Server size={13} /> : <Laptop size={13} />}<span>{machineName(workspace, info.platform, prefs.connections)}</span>
              </button>
            </li>}
            {workspace && <li>
              <button type="button" className="breadcrumb" aria-label={t('workbench.findInFolder', { name: workspace.name })}
                {...tip(t('workbench.findInFolder', { name: workspace.name }), workspace.cwd)} onClick={() => openCommandCenter(workspace.name)}>
                <Folder size={13} /><span>{workspace.name}</span>
              </button>
            </li>}
            {prefs.split && <li aria-current="page">
              <span className="topbar-title" title={chatTitle || workspace?.name}>
                {chatTitle || (sessionId ? t('app.newChat') : workspace?.name || t('app.chat'))}
              </span>
            </li>}
          </ol>
          {statusTag}
          {info.demo && <span className="demo-badge">{t('app.demoBadge')}</span>}
          {!specialTab && <div className="editor-actions" role="toolbar" aria-label={t('workbench.editorActions')}>
            {hasHandoff && <button type="button" className="editor-action" aria-label={t('app.handoff')} title={t('app.handoffTitle')} aria-haspopup="dialog"
              onClick={() => setHandoffScope(activityScope)}><ScrollText size={15} /><span>{t('app.handoff')}</span></button>}
            {sessionId && <button type="button" className="editor-action" title={t('app.activityTitle')} aria-label={t('app.activityTitle')} aria-pressed={panel.api.listShown("activity")}
              onClick={() => panel.api.toggleList("activity")}>
              <Activity size={15} /><span>{t('app.activity')}</span>{activeCount > 0 && <b className="activity-toolbar-count">{activeCount}</b>}</button>}
            {workspace && <button type="button" className="editor-action" aria-label={t('app.browseFolder')} title={t('app.browseFolder')} aria-pressed={panel.api.listShown("files")}
              onClick={() => panel.api.toggleList("files")}><Folder size={15} /><span>{t('app.files')}</span></button>}
            {sessionId && (
              <>
                <button type="button" className="editor-action" aria-label={t('app.terminal')} title={t('app.terminalTitle')} aria-pressed={terminalOpen}
                  onClick={() => {
                    if (terminalOpen) terminalPanelRef.current?.close();
                    else setTerminalOpen(true);
                  }}>
                  <Terminal size={15} /><span>{t('app.terminal')}</span>
                </button>
                {paneId && (
                  <button type="button" className="editor-action editor-action-danger"
                    disabled={!snapshot?.panePid || busy || sending || settingUIBusy || snapshot.settingBusy || snapshot.trustBusy || questionBusy || terminalLocked}
                    onClick={() => void closeConversation()}
                    title={t('app.closeChatTitle', words)}
                    aria-label={t('app.closeChatLabel')}
                  >
                    <Unplug size={15} /><span>{t('app.closeChat')}</span>
                  </button>
                )}
              </>
            )}
          </div>}
        </nav>
        <div className="session-chat-body">
        {info.demo && (
          <div className="notice-banner demo-notice" role="status">
            <span>
              {rich('app.demoNotice', { command: <code>npm start</code> })}
            </span>
          </div>
        )}
        {!disconnected && bannerText && !quietBanner && (
          <div className="error-banner" role="alert">
            <Unplug size={17} />
            <span>{bannerText}</span>
            {bannerOrigin?.kind === "ssh" && bannerOrigin.host && needsSshLogin(bannerText) && <button
              onClick={() => loginTo({ host: bannerOrigin.host!, port: bannerOrigin.port })}>{t('app.login', { machine: machineLabel(bannerOrigin) })}</button>}
            <button
              disabled={(!!resumeError || startFallback) && (busy || hostBlocked)}
              onClick={() => {
                if (startFallback) {
                  // As 「普通续接」 for a resume: the draft starts normally now, overriding full access for this chat.
                  setDraftChoices({ model: draftChoices.model, effort: draftChoices.effort, bypass: false });
                  setError("");
                  void sendFromDraft({ bypass: false });
                } else if (resumeError) {
                  // A refused or declined full access falls back to a usual resume.
                  void resume(false);
                } else if (error && errorState.origin && errorState.origin.id !== workspace?.id) {
                  setError("");
                  void refresh(errorState.origin.id);
                } else if (workspace) {
                  if (sessionId) retryOpen();
                  else if (selected.current.draft) {
                    // A new chat stays a new chat: its text is still in the input box.
                    setError("");
                    void refresh(workspace.id);
                  } else selectWorkspace(workspace);
                }
              }}
            >
              {t(bypassFallback ? 'app.resumeNormally' : startFallback ? 'app.startNormally' : 'app.retry')}
            </button>
            <button
              className="icon-button"
              aria-label={t('app.dismissError')}
              onClick={() => resumeError ? setResume(activityScope) : setError("")}
            >
              <X size={15} />
            </button>
          </div>
        )}
        {resumeNotice && (
          <div className="notice-banner bypass-notice" role="status">
            <ShieldOff size={16} aria-hidden="true" />
            <span>{resumeNotice}</span>
            <button className="icon-button" aria-label={t('app.close')} onClick={() => setResume(activityScope)}><X size={15} /></button>
          </div>
        )}
        {promptConnection && (
          <div className="machine-prompt" role="alert" data-machine-key={machinePrompt!.key}>
            <Unplug size={17} />
            {/* A Windows (or other unsupported) target needs no login: only the explanation. */}
            <span>{promptConnection.state === "unsupported" ? promptConnection.message
              : t('app.promptLine', { problem: t(promptConnection.state === "login" ? 'app.notLoggedIn' : 'app.cannotConnect', { machine: machinePrompt!.label }), message: promptConnection.message })}</span>
            {promptConnection.state !== "unsupported" && <button onClick={() => loginTo({ host: machinePrompt!.host, port: machinePrompt!.port }, machinePrompt!.label)}>{t('app.login', { machine: machinePrompt!.label })}</button>}
            <button onClick={() => recheckMachine(machinePrompt!)}>{t('app.retry')}</button>
            <button className="icon-button" aria-label={t('app.dismissPrompt')} onClick={() => setMachinePrompt(undefined)}>
              <X size={15} />
            </button>
          </div>
        )}
        {!disconnected && workspace && hostStatus && <HostToolsNotice machineKey={machineKey(workspace)} machine={hostName} status={hostStatus} agents={[cliOf(workspace)]} onRecheck={() => recheckHost(workspace)}
          onLocate={info.demo ? undefined : () => openSettingsTab({ section: "session.cliPaths" })}/>}
        {/* A connection problem shows as the machine's own prompt; anything else that stopped the check is said here. */}
        {!disconnected && workspace && hostStatus?.state === "failed" && hostConnection !== "login" && hostConnection !== "unreachable" && hostConnection !== "unsupported" &&
          <HostCheckFailed machine={hostName} message={hostStatus.message} onRecheck={() => recheckHost(workspace)} agent={workspace.agent}/>}
        {/* Each CLI's version notice. */}
        {workspace && cliOf(workspace) === "claude" && hostStatus?.state === "ok" && <OutdatedClaude machineKey={machineKey(workspace)} machine={hostName} tools={hostStatus.tools}/>}
        {workspace && cliOf(workspace) === "agy" && hostStatus?.state === "ok" && <AgyVersion machineKey={machineKey(workspace)} machine={hostName} tools={hostStatus.tools}
          onCheckUpdates={info.demo ? undefined : checkForUpdatesFromMenu}/>}
        {workspace && cliOf(workspace) === "codex" && hostStatus?.state === "ok" && <CodexVersion machineKey={machineKey(workspace)} machine={hostName} tools={hostStatus.tools}
          onCheckUpdates={info.demo ? undefined : checkForUpdatesFromMenu}/>}
        {discovery?.diagnostic && (
          <div className="notice-banner">{discovery.diagnostic}</div>
        )}
        {!!discovery?.panes.filter((pane) => pane.active && !pane.sessionId)
          .length &&
          !discovery.sessions.length && (
            <div className="notice-banner">
              {t('app.unboundTerminal', words)}
            </div>
          )}
        {snapshot?.notice && (
          <div className="notice-banner">{snapshot.notice}</div>
        )}
        {activeStatus === "waiting" && !directoryTrust && !question && !permission && (
          <div className="waiting-banner">
            <Terminal size={16} />
            <span>
              {t('app.waitingTakeOver', { detail: snapshot?.navigationStatus === "waiting" && snapshot.navigationStatusDetail || t('app.waitingInput', words) })}
            </span>
            <button onClick={() => setTerminalOpen(true)}>{t('app.viewTerminal')}</button>
          </div>
        )}

        {/* The conversation scrolls the full height; the input area floats over its bottom. */}
        <div className="conversation-stage">
        <LiveShells.Provider value={liveShells}>
        <CodexAsyncContext.Provider value={asyncScope}>
        <TranscriptSlotsView slots={slots.current} keep={snapshotShown}
          live={{ key: transcriptKey, chat: chatKey, agent: paneAgent,
            element: keptTranscript ? cloneElement(keptTranscript, { dockKey, dockQuiet, resume: resumedSelection.current === selectionGeneration,
              loadEarlier: stableHandlers.loadEarlier, loadThroughTurn: stableHandlers.loadThroughTurn }) : transcriptElement }}
          kept={(chat, key) => transcriptKeys.current.get(chat) === key && prefs.tabs[view].some(tab => archiveKey(tab.workspaceId, tab.sessionId) === chat)} />
        </CodexAsyncContext.Provider>
        </LiveShells.Provider>

        <div ref={setComposerDock} onWheel={event => transcript.current?.wheelFromDock(event.nativeEvent)}
          className={`composer-area${question || permission ? " composer-has-question" : ""}${directoryTrust ? " composer-has-trust" : ""}${terminalOpen ? " composer-has-terminal" : ""}${terminalLocked ? " composer-has-manual-terminal" : ""}`}
        >
          {terminalOpen && (
            <TerminalPanel
              key={settingScope}
              ref={terminalPanelRef}
              workspaceId={workspaceId}
              sessionId={sessionId}
              screen={snapshot?.viewport ?? snapshot?.screen ?? ""}
              frame={snapshot?.terminalFrame}
              paneId={paneId}
              status={activeStatus}
              sleeping={!!snapshot?.sleeping}
              capturedAt={snapshot?.screenCapturedAt}
              observationStatus={snapshot?.navigationStatus}
              control={snapshot?.terminalControl}
              automatedBusy={
                questionBusy || snapshot?.trustBusy ||
                snapshot?.settingBusy ||
                settingUIBusy ||
                busy ||
                sending
              }
              onBusyChange={(value) => {
                // Taking the terminal over (or typing in it) is working in the conversation; looking at it is not.
                if (value) keepShownChat();
                setTerminalOperationBusy(settingScope, value);
              }}
              onClose={() => setTerminalOpen(false)}
            />
          )}
          {question && !terminalOpen && (terminalLocked ?
            <div className="resume-bar"><span>{t('app.questionInTerminal')}</span><button onClick={() => setTerminalOpen(true)}>{t('app.viewTerminal')}</button></div> :
            <QuestionCard key={JSON.stringify([workspaceId, sessionId, paneId, snapshot?.panePid, question.interactionId])}
              question={question} unconfirmed={snapshot?.questionUnconfirmed} busy={questionBusy || busy || sending || settingUIBusy || !!snapshot?.settingBusy || !!snapshot?.trustBusy}
              onAction={answerQuestion} onViewTerminal={() => setTerminalOpen(true)} />)}
          {permission && !terminalOpen && (terminalLocked ?
            <div className="resume-bar"><span>{t('app.permissionInTerminal')}</span><button onClick={() => setTerminalOpen(true)}>{t('app.viewTerminal')}</button></div> :
            <PermissionCard key={JSON.stringify([workspaceId, sessionId, paneId, snapshot?.panePid, permission.cardId, permission.kind])}
              permission={permission} unconfirmed={snapshot?.permissionUnconfirmed} busy={permissionBusy || busy || sending || settingUIBusy || !!snapshot?.settingBusy || !!snapshot?.trustBusy}
              onAction={answerPermission} onViewTerminal={() => setTerminalOpen(true)} onOpenPath={(path, lines) => openArtifact({ path, lines })} />)}
          {directoryTrust && (
            <DirectoryTrustCard
              key={`${workspaceId}:${sessionId}:${directoryTrust.paneId}:${directoryTrust.cwd}`}
              workspaceId={workspaceId}
              prompt={directoryTrust}
              onAnswer={keepShownChat}
              busy={
                snapshot?.trustBusy || snapshot?.settingBusy || terminalLocked
              }
              onViewTerminal={() => setTerminalOpen(true)}
              starting={launch?.sessionId === sessionId}
              onExited={() => {
                if (
                  !workspace ||
                  selected.current.workspaceId !== workspaceId ||
                  selected.current.sessionId !== sessionId ||
                  sessionRequest.current !== selectionGeneration
                ) return;
                // Full access declined: Claude Code ended, the conversation stays here to resume as usual.
                // The controller stopped watching the ended process: read the saved conversation again.
                if (directoryTrust.kind === "bypass" && launch?.sessionId !== sessionId) {
                  setResume(activityScope, { error: t('app.bypassDeclined'), bypass: true });
                  void refresh(workspace.id);
                  void openSession(workspace.id, sessionId);
                  return;
                }
                // "No, exit" before a new chat's first message: back to that new chat, message intact. Full access
                // declined there: said so, a usual start the way on (as a resume's usual resume).
                if (launch?.sessionId === sessionId) {
                  const { text, choices, fileOverride } = launch;
                  setOutgoing(o => o?.id === launch.id ? undefined : o);
                  setLaunch(undefined);
                  patchWorkspace(workspace.id, current => ({ ...(current ?? { workspace, panes: [] }), sessions: (current?.sessions ?? []).filter(item => item.id !== sessionId) }));
                  backToDraft(workspace, text, choices, fileOverride);
                  if (directoryTrust.kind === "bypass") {
                    setError(t('app.bypassDeclinedNew'), workspace);
                    setBypassStartFailed({ workspaceId: workspace.id, error: t('app.bypassDeclinedNew') });
                  }
                } else selectWorkspace(workspace);
              }}
            />
          )}
          {launch && launch.phase !== "creating" && launch.sessionId === sessionId && <div className="resume-bar first-message-bar" role="status">
            <span>{launch.phase === "sending" ? t('app.sendingFirst') : t(FIRST_QUEUED[cliOf(workspace)], agentWords(workspace?.agent))}</span>
            {launch.phase === "waiting" && <button type="button" onClick={cancelFirstMessage}>{t('app.cancelSend')}</button>}
          </div>}
          {snapshot?.pendingFork && <div className="resume-bar">
            <span>{t('app.forkPending')}</span>
            <button type="button" disabled={sending || busy || terminalLocked} onClick={() => void fork(snapshot.pendingFork!)}>
              <RefreshCw size={14} />{t('app.finishFork')}
            </button>
          </div>}
          {savedSessionReady && (
            <div className="resume-bar">
              <span>{t('app.savedOnMachine')}</span>
              <button onClick={() => void resume()} disabled={busy || hostBlocked} aria-busy={resuming && !resumingBypass || undefined}>
                {resuming && !resumingBypass ? <Loader2 size={14} className="rotating" /> : <RefreshCw size={14} />}
                {t('app.resume')}
              </button>
              {/* Full access: claude --dangerously-skip-permissions (backend/bypass-launch.ts). */}
              {BYPASS_TIP[paneAgent] && <button className="resume-bypass" onClick={() => void resume(true)} disabled={busy || hostBlocked} aria-busy={resumingBypass || undefined}
                {...tip(t('app.resumeBypass'), t(BYPASS_TIP[paneAgent]!))}>
                {resumingBypass ? <Loader2 size={14} className="rotating" /> : <ShieldOff size={14} />}
                {t('app.resumeBypass')}
              </button>}
            </div>
          )}
          {!question && <>
          <TurnPanel state={controls} busy={sending || terminalLocked || busy} act={action => void actOnTurn(action)}/>
          {snapshot?.workspaceId === workspaceId && snapshot.sessionId === sessionId && <BtwPanel key={`btw:${activityScope}`} state={snapshot.btw}
            busy={sending || terminalLocked || busy} act={action => void actOnTurn(action)}/>}
          {snapshot?.goal && snapshot.workspaceId === workspaceId && snapshot.sessionId === sessionId && <GoalStatus key={`goal:${activityScope}`} goal={snapshot.goal} open={goalOpen}
            onOpenChange={setGoalOpen} canClear={canSend && !sending && !!paneId && !snapshot.goal.history} onClear={() => void clearGoal()}
            clearNote={workspace?.agent === "agy" ? t('agy.goalHowToEnd') : undefined} />}
          <TurnProgress snapshot={snapshot} working={activeStatus === "working"} />
          <form
            className={`composer${composerFocus.lock.disabled ? " composer-inactive" : ""}${attachments.dragging ? " composer-drop" : ""}`}
            data-drop-hint={workspace?.kind === "ssh" ? t('app.dropUpload') : t('app.dropReference')}
            data-can-send={canSend || undefined} data-in-turn={inTurn || undefined} data-btw-busy={btwBusy || undefined}
            onSubmit={(event) => {
              event.preventDefault();
              if (!uploading) void send();
            }}
          >
            {attachments.strip}
            <div className="composer-input">
            <textarea
              ref={inputRef}
              aria-label={t('app.messageLabel', agentWords(workspace?.agent))}
              placeholder={promptSuggestion ?? composerPlaceholder({
                workspace: !!workspace, sessionId: !!sessionId, snapshot: !!snapshot, paneId: !!paneId,
                canSend, inTurn, compacting, steerOnly, sleeping: !!snapshot?.sleeping, terminalLocked, draftOccupied: !!controls?.draftOccupied,
                settingBusy: settingUIBusy || !!snapshot?.settingBusy, trustBusy: !!snapshot?.trustBusy,
                questionBusy, rewind: !!controls?.rewind, busy, permission: !!permission,
                status: activeStatus, navigationStatus: snapshot?.navigationStatus,
                draft: isDraft, folderResolving: !!workspace && !sessionId && folderResolving,
                launching: launch?.phase === "creating", pendingFirst: !!launch && launch.phase !== "creating",
                hostBlocked: hostBlocked ? t('hostTools.composerBlocked', { ...machineParams(hostName), tools: toolList(hostLacks) }) : undefined,
                agent: cliOf(workspace),
              })}
              {...attachments.inputProps(completion.inputProps)}
              onPaste={attachments.onPaste}
              value={attachments.text}
              disabled={composerFocus.lock.disabled}
              aria-disabled={!canType || undefined}
              rows={1}
              onKeyDown={(event) => {
                if (imeOwnsKey(event.nativeEvent, completion.composing) || completion.onKeyDown(event) || attachments.onKeyDown(event)) return;
                // Esc closes the side question first, as in Claude Code.
                if (event.key === 'Escape' && snapshot?.btw?.open && !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey) {
                  event.preventDefault();
                  void actOnTurn({ kind: 'btwClose' });
                  return;
                }
                if (promptSuggestion && event.currentTarget.value === '' && event.key === 'Tab' &&
                    !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey) {
                  event.preventDefault();
                  event.stopPropagation();
                  document.execCommand("insertText", false, promptSuggestion);
                  return;
                }
                // Shift + either Enter starts a new line. macOS has no native newline for
                // Shift + keypad Enter, so both insert it here (undoable, like typing).
                if (isEnterKey(event) && event.shiftKey) {
                  event.preventDefault();
                  document.execCommand("insertText", false, "\n");
                  return;
                }
                // The keypad Enter submits like the main Return key.
                if (isEnterKey(event) && !event.shiftKey) {
                  event.preventDefault();
                  if (uploading) { showToast(t('app.stillUploading')); return; }
                  void send(steerOnly || ((event.ctrlKey || event.metaKey) && !compacting) ? "steer" : "queue");
                }
              }}
            />
            {attachments.layer}
            </div>
            {completion.popup}
            <div className="composer-toolbar">
            <button type="button" className="composer-attach" aria-label={t('app.addFile')} disabled={!canType || rewindOpen}
              {...tip(t('app.addFile'), workspace?.kind === "ssh"
                ? t('app.addFileSshTip')
                : t('app.addFileLocalTip', words))}
              onClick={attachments.choose}><Plus size={18} /></button>
            {attachments.fileInput}
            {/* Model and effort sit in the input box's bottom right, before the send button. */}
            <div className="composer-settings" ref={composerContext}>
              {isDraft ? <DraftSettings key={workspaceId + ":" + draftVersion} workspaceId={workspaceId} choices={draftChoices} defaultBypass={defaultDraftBypass} onChange={setDraftChoices}
                file={draftFile} onFile={setDraftFile} agent={cliOf(workspace)}
                disabled={!!launch || busy || !!disconnected} /> : <SessionSettings key={settingScope} workspaceId={workspaceId} sessionId={sessionId} paneId={paneId} status={activeStatus}
                navigationStatus={snapshot?.navigationStatus} nativeInputReady={snapshot?.settingsInputReady}
                pendingSettingCommand={snapshot?.pendingSettingCommand} settings={snapshot?.settings}
                statusLineManaged={statusLineManaged} statusLine={statusLine}
                settingBusy={!!question || questionBusy || sending || busy || snapshot?.settingBusy || snapshot?.trustBusy || terminalLocked}
                relaunchBlocked={relaunchBlocked(snapshot)}
                onBusyChange={value => { if (value) keepShownChat(); setSettingOperationBusy(settingScope, value); }}/>}
            </div>
            <div className="composer-controls">
                {/* During a reply a draft can wait for the turn or steer it now. */}
                {turnDraft && <>
                  {!steerOnly && <button type="button" className="composer-turn-action" aria-label={t('app.queue')}
                    {...(compacting ? tip(t('app.queue'), t('app.queueCompactingTip'))
                      : tip(t('app.queue'), t('app.queueTip', words)))}
                    disabled={!canSend || sending || uploading} onClick={() => void send("queue")}><ListEnd size={17} /></button>}
                  {!compacting && <button type="button" className="composer-turn-action" aria-label={t('app.steer')}
                    {...tip(t('app.steer'), t(steerOnly ? 'app.steerOnlyTip' : 'app.steerTip', words))}
                    disabled={!canSend || sending || uploading} onClick={() => void send("steer")}><Navigation size={15} /></button>}
                </>}
                {/* A prompt a stop put back is sent from here, even while Claude Code stays busy with background work. */}
                {((activeStatus === "working" && !restoredDraft) || controls?.canStop || sendingPrompt || stopIntent) ? (
                  <button
                    type="button"
                    className="interrupt-button"
                    onClick={requestStop}
                    data-stopping={stopIntent ? '' : undefined}
                    data-pending-send={sendingPrompt ? '' : undefined}
                    disabled={!!stopIntent || !(controls?.canStop || sendingPrompt) || !paneId || !snapshot?.panePid || terminalLocked || (sending && !sendingPrompt) || busy || settingUIBusy}
                    {...tip(t('app.stop'), t('app.stopTip', words))}
                    aria-label={t('app.stop')}
                  >
                    <Square size={13} fill="currentColor" />
                  </button>
                ) : !turnDraft && (
                  <button
                    className="send-button"
                    type="submit"
                    disabled={!canType || !draft.trim() || sending || uploading}
                    aria-label={inTurn ? t('app.queue') : t('app.send')}
                    {...(inTurn ? tip(t('app.queue'), t('app.queueInTurnTip')) : tip(t('app.send'), t('app.sendTip')))}
                  >
                    {sending || launch ? (
                      <Loader2 size={18} className="rotating" />
                    ) : (
                      <ArrowUp size={19} />
                    )}
                  </button>
                )}
            </div>
            </div>
          </form>
          </>}
          {/* Under the input box: rewind at the left; at the right this pane's status row (permission mode, context and
              cache, subscription windows), so each split pane shows its own. */}
          <div className="composer-footnote">
            {paneId && snapshot && (snapshot.historyPage?.hasOlder || snapshot.messages.some(m => m.rewindUuid)) && <button className="rewind-launch" type="button"
              aria-label={t('app.rewind')} aria-haspopup="dialog" disabled={!canRewind} onClick={openRewind}
              {...tip(t('app.rewind'), t('app.rewindTip'))}><History size={15}/></button>}
            {!isDraft && <div className="composer-context">
              <SessionTelemetryDisplay executionMode={snapshot?.executionMode} executionModeLastObserved={snapshot?.executionModeLastObserved}
                contextUsage={snapshot?.contextUsage} statusLineManaged={statusLineManaged} statusLine={statusLine}
                endpointBilling={snapshot?.endpointBilling} showCacheTtl={prefs.showCacheTtl} showSubscriptionQuota={prefs.showSubscriptionQuota}
                account={machineAccount?.record && !machineAccount.entry?.reason ? { record: machineAccount.record, usage: machineAccount.record.usage, machine: machineAccount.key } : undefined}
                timeZone={timeZone} onTogglePlanMode={workspace?.agent === 'codex' && snapshot?.settingsInputReady && !sending && !question && !permission
                  ? () => void actOnTurn({ kind: 'planMode', on: snapshot.executionMode?.mode !== 'plan' }) : undefined}/>
            </div>}
          </div>
          {!question && rewindOpen && snapshot && <RewindPicker snapshot={snapshot} busy={sending || busy || terminalLocked}
            onClose={() => setRewindScope(undefined)} onLoadEarlier={async () => {
              if (snapshot.historyPage?.hasOlder) await loadEarlierMessages(snapshot.historyPage.cursor);
            }} onSelect={async uuid => { setRewindScope(undefined); await actOnTurn({kind:'rewindTo', uuid}); }}/>}
        </div>
        </div>
        </div>
        <RightPanel view={view} scope={panel.scope} layout={panelLayout} workspaces={primary ? workspaces : undefined} platform={info.platform} demo={!!info.demo} vscode={!!info.vscode} primary={primary} />
        </div>
      </main>
      </SplitWorkspace>
      </div>
      {handoffOpen && workspace && session?.historySourceIds?.length ? <HandoffHistoryDialog key={activityScope} workspace={workspace} tipId={sessionId} view={view}
        sources={session.historySourceIds} replyDetail={prefs.replyDetail} showThinkingAsText={prefs.showThinkingAsText}
        sizeMiB={prefs.historyPageMiB} onClose={() => setHandoffScope(undefined)} /> : null}
      {workspaceModal && !info.demo && (
        <WorkspaceDialog
          workspace={"id" in workspaceModal ? workspaceModal : undefined}
          machine={"machine" in workspaceModal ? workspaceModal.machine : undefined}
          agent={"id" in workspaceModal ? workspaceAgent(workspaceModal) : tab}
          workspaces={merged && !("id" in workspaceModal) ? workspaces : agentWorkspaces(workspaces, "id" in workspaceModal ? workspaceAgent(workspaceModal) : tab)}
          defaultAgents={merged && !("id" in workspaceModal) ? installedClis("machine" in workspaceModal ? workspaceModal.machine.endpoint : undefined) : undefined}
          onSaveMany={merged ? saveWorkspaces : undefined}
          platform={info.platform}
          onClose={() => setWorkspaceModal(null)}
          onSave={saveWorkspace}
          onRemove={removeWorkspace}
        />
      )}
      {bindingOpen && (
        <BindingDialog
          discovery={discovery}
          current={sessionId}
          busy={busy}
          onClose={() => setBindingOpen(false)}
          onBind={async (id) => {
            setBusy(true);
            markActionSettling(workspaceId, sessionId);
            try {
              await window.desktop.bindSession(workspaceId, sessionId, id);
              await refresh(workspaceId);
              await openSession(workspaceId, sessionId);
              setBindingOpen(false);
            } catch (e) {
              setError(errorText(e));
            } finally {
              setBusy(false);
            }
          }}
        />
      )}
      {settingsEditor && <SettingsFileEditor {...settingsEditor} />}
      {overrides && <SettingsOverrideDialog {...overrides} />}
      {helpOpen && <HelpDialog onClose={() => setHelpOpen(false)} />}
      {releaseNotesOpen && <ReleaseNotesDialog current={info.version} onClose={() => setReleaseNotesOpen(false)} />}
      {primary && loaded && !layoutAsked && <SidebarLayoutPrompt onChoose={layout => setDesktop({ sidebarLayout: layout })} />}
      {layoutAsked && <UpdatePrompt />}
      {primary && <SshLoginHost />}
      {primary && <AccountDialogHost />}
      <DownloadTray />
      <TooltipHost />
      {diagnosticsOpen && (
        <DiagnosticsPanel onClose={() => setDiagnosticsOpen(false)} />
      )}
      {historyImportOpen && !info.demo && (
        <HistoryImportDialog
          agent={discoverCli}
          onAgent={merged ? setDiscoverAgent : undefined}
          workspaces={agentWorkspaces(workspaces, discoverCli)}
          local={!sshOnly(info.platform)}
          machines={merged ? sshMachines(mergedConnections(prefs.connections), workspaces) : sshMachines(tabConnections, tabWorkspaces)}
          initial={historyImport ? historyImport.initial : undefined}
          onClose={() => { setHistoryImport(false); setDiscoverAgent(undefined); }}
          onImport={importHistoryProjects}
          onView={selectWorkspace}
        />
      )}
    </div>
  );
  // Messages in this pane name its conversation's CLI (agents.ts AgentContext).
  // What this pane's conversation opens beside it goes through its side panel interface (right-panel-api.ts).
  const provided = <AgentContext.Provider value={paneAgent}><RightPanelContext.Provider value={panel.api}>{content}</RightPanelContext.Provider></AgentContext.Provider>;
  if (!primary) return provided;
  return (
    <div className="desktop-window">
      <WindowTitlebar workspaces={workspaces} platform={info.platform} states={workspaceStates}
        snapshot={prefs.active === "primary" ? snapshot : otherSnapshot}
        origin={stableHandlers.tabOrigin}
        actions={stableHandlers.titleActions}
        machine={stableHandlers.titleMachine} onOpenChat={stableHandlers.titleOpenChat} onNewChat={newChat} />
      {provided}
      <ContextMenuHost />
      <QuitPromptHost platform={info.platform} />
    </div>
  );
}

/** aria-expanded on the status tag while the machine menu it opened is shown (the tag stays visible meanwhile,
 * workbench-layout.css). The menu is a popover: its own opening, then its closing, clear the mark; a menu closing that
 * was already open before (dismissed by this click) is not it. */
function expandedWhileMenuOpen(trigger: HTMLElement) {
  trigger.setAttribute("aria-expanded", "true");
  let opened = false;
  const toggled = (event: Event) => {
    if (!(event.target instanceof Element) || !event.target.matches(".context-menu")) return;
    const state = (event as ToggleEvent).newState;
    if (state === "open") { opened = true; return; }
    if (!opened) return;
    document.removeEventListener("toggle", toggled, true);
    trigger.removeAttribute("aria-expanded");
  };
  document.addEventListener("toggle", toggled, true);
}

/** The pane's connection state: a button opening the machine's connection actions, or (no folder) just the state. */
function ConnectionState({ className, state, title, tip: hover, onClick, children }: { className: string; state: string; title?: string;
  tip?: ReturnType<typeof tip>; onClick?(event: React.MouseEvent<HTMLElement>): void; children: React.ReactNode }) {
  if (!onClick) return <span className={className} data-state={state} title={title}>{children}</span>;
  return <button type="button" className={className} data-state={state} title={title} aria-haspopup="menu" {...hover} onClick={onClick}>{children}</button>;
}
