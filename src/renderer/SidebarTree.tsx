import { memo, useEffect, useId, useMemo, useRef, useState, type DragEvent, type ReactNode } from "react";
import { workspaceMachines, type WorkspaceMachine } from "./workspace-machines";
import { cliOf } from "../shared/cli-kinds";
import { folderGroups, groupListed, groupOpen, groupSessions, mergedConnections, movedGroupOrder } from "./sidebar-merge";
import { agentMarks } from "./agent-marks";
import { agentLabel } from "./agents";
import { Laptop, FolderPlus, LogIn } from "lucide-react";
import "./machine-tree.css";
import { archiveKey, beginChatDrag, collapseGroup, collapseMachine, endChatDrag, listFolder, listGroup, machineDragType, maxPinnedSessions, moveMachine, moveProject, orderMachines, orderProjects, pinSession, setDesktop, unpinSession, useDesktopState, workspaceDragType, type ConnectionProfile,
  type ChatTarget, type SidebarFolds, type SidebarGroup, type SidebarSortMode } from "./desktop-state";
import {
  Activity,
  ArrowDownWideNarrow,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronsUp,
  Clock,
  Folder,
  Loader2,
  MessagesSquare,
  MessageSquareDot,
  MoreHorizontal,
  Pencil,
  Pin,
  PinOff,
  Plus,
  RefreshCw,
  Server,
} from "lucide-react";
import type { SessionInfo, SessionSnapshot, SidebarStatusObservation, Workspace } from "../shared/types";
import { SessionRenameDialog } from "./SessionRenameDialog";
import type { WorkspaceDiscoveryState } from "./workspace-discovery-cache";
import { aggregateSidebarState, compareActiveSidebarSessions, compareSidebarSessions, isResumedSidebarSession, prioritySidebarGroup, sessionSidebarState, type SidebarSessionState } from "./sidebar-status";
import { showContextMenu } from "./ContextMenu";
import { folderMenu, machineMenu, sessionMenu, type SidebarMenuActions } from "./sidebar-menus";
import { HoverPrefetch } from "./sidebar-prefetch";
import { matchesSidebarQuery, pinnedSidebarRows } from "./sidebar-pins";
import { revisitTreeSession } from "./sidebar-receipts";
import { machineDisconnected, useMachineConnections, type MachineConnection } from "./ssh-machines";
import { PetSummaryPublisher, petSessionStatus } from "./pet-summary";
import { hostMissing, useHostTools } from "./host-tools";
import { isMissingToolsError, toolList } from "../shared/host-tools";
import { needsSshLogin } from "./ssh-login";
import { t } from '../shared/i18n';

const globalPageSize = 25;
const sortLabels = { projects: 'sidebar.sortProjects', recent: 'sidebar.sortRecent', priority: 'sidebar.sortPriority' } as const;
const groupLabels = { pinned: 'sidebar.pinnedGroup', recent: 'sidebar.allConversationsGroup', active: 'sidebar.inProgress', open: 'sidebar.openConversations', other: 'sidebar.otherConversations' } as const;
const groupIcons = { pinned: Pin, recent: Clock, active: Activity, open: MessageSquareDot, other: MessagesSquare };

export function SidebarSortButton({ mode }: { mode: SidebarSortMode }) {
  const label = t('sidebar.sortConversations');
  const current = t(sortLabels[mode]);
  return <button type="button" className="icon-button" aria-label={label} aria-description={current}
    aria-haspopup="menu" title={t('sidebar.sortCurrent', { mode: current })}
    onClick={event => showContextMenu(event, (['projects', 'recent', 'priority'] as const).map(sort => ({
      label: t(sortLabels[sort]), icon: sort === mode ? <Check size={14} /> : undefined,
      onSelect: () => setDesktop({ sidebarSort: sort }),
    })), label)}>
    <ArrowDownWideNarrow size={15} aria-hidden="true" />
  </button>;
}

type DropEdge = "before" | "after";
function dropEdgeOf(event: DragEvent<HTMLElement>, fallback?: DropEdge): DropEdge {
  const rect = event.currentTarget.getBoundingClientRect();
  if (event.clientY > 0 || rect.height === 0) return event.clientY < rect.top + rect.height / 2 ? "before" : "after";
  return fallback ?? "after";
}

function MachineSection({ machine, searchOpen, demo, add, login, menu, connection, onNavigate, onOpen, dragOver, onDragStart, onDragOver, onDragLeave, onDragEnd, onDrop, children }: {
  machine: WorkspaceMachine; searchOpen: boolean; demo: boolean; add(): void; login?(): void; menu?: SidebarMenuActions;
  connection?: MachineConnection; onNavigate?(): void; onOpen?(): void;
  dragOver?: DropEdge;
  onDragStart?(event: DragEvent<HTMLDivElement>): void;
  onDragOver?(event: DragEvent<HTMLDivElement>): void;
  onDragLeave?(event: DragEvent<HTMLDivElement>): void;
  onDragEnd?(): void;
  onDrop?(event: DragEvent<HTMLDivElement>): void;
  children: ReactNode;
}) {
  // Kept in the preferences: a machine stays folded across sort modes and restarts.
  const collapsed = useDesktopState().sidebarFolds.collapsedMachines.includes(machine.key);
  const setCollapsed = (value: boolean) => collapseMachine(machine.key, value);
  const open = !collapsed || searchOpen;
  const id = useId();
  const remote = machine.endpoint.kind === "ssh";
  const address = remote ? `${machine.endpoint.host}${machine.endpoint.port ? `:${machine.endpoint.port}` : ""}` : undefined;
  const disconnected = connection?.state === "disconnected";
  const problem = remote && connection && "message" in connection ? connection : undefined;
  // A machine without tmux or Claude Code (see host-tools.ts) is marked like a connection problem.
  // A machine with no folders yet is checked for Claude Code; otherwise for the CLIs its folders use.
  const agents = [...new Set(machine.folders.map(cliOf))];
  const lacks = hostMissing(useHostTools()(machine.endpoint), agents.length ? agents : undefined);
  return <section className="machine-section" aria-label={machine.name} data-machine-key={machine.key} data-connection={remote ? connection?.state : undefined}
    data-missing-tools={lacks.join(" ") || undefined} data-drag-over={dragOver}
    onDragOver={onDragOver} onDragLeave={onDragLeave} onDrop={onDrop}>
    <div className="machine-heading" draggable
      onDragStart={onDragStart} onDragEnd={onDragEnd}
      onContextMenu={menu && (event => {
      const actions = { ...menu, addFolder: () => { setCollapsed(false); add(); } };
      const state = disconnected ? "disconnected" : undefined;
      const updated = remote && !demo && !disconnected
        ? window.desktop.sshMasterState({ host: machine.endpoint.host!, port: machine.endpoint.port }).then(master => machineMenu(machine, actions, master))
        : undefined;
      showContextMenu(event, machineMenu(machine, actions, state), machine.name, updated);
    })}>
      <button type="button" className="machine-toggle" aria-expanded={open} aria-controls={id}
        aria-label={t('sidebar.collapseMachine', { open: String(open), name: machine.name })} title={t(open ? 'sidebar.collapse' : 'sidebar.expand')}
        onClick={() => { setCollapsed(open); onNavigate?.(); }}>
        {open ? <ChevronDown size={12}/> : <ChevronRight size={12}/>}
      </button>
      <button type="button" className="machine-open" aria-label={t('sidebar.newChatOnMachine', { name: machine.name })}
        title={[address || machine.name, problem?.message, t(machine.folders.length ? 'sidebar.clickNewChat' : 'sidebar.clickAddFolder')].filter(Boolean).join("\n")}
        onClick={() => { setCollapsed(false); onNavigate?.(); onOpen?.(); }}>
        {remote ? <Server size={15}/> : <Laptop size={15}/>}<strong>{machine.name}</strong>
        {disconnected && <span className="machine-connection state-disconnected">{t('prefs.sshDisconnected')}</span>}
        {problem && <span className={`machine-connection state-${problem.state}`}>{t(problem.state === "login" ? 'sidebar.stateLogin' : problem.state === "unsupported" ? 'sidebar.stateUnsupported' : 'sidebar.stateOffline')}</span>}
        {!disconnected && !problem && lacks.length > 0 && <span className="machine-connection state-missing" title={t('hostTools.badgeTitle', { tools: toolList(lacks) })}>{t('hostTools.badge')}</span>}
      </button>
      {remote && login && !disconnected && <button type="button" className="icon-button machine-login" aria-label={t('sidebar.login', { name: machine.name })} data-attention={!!problem || undefined}
        title={t('sidebar.loginTitle')} disabled={demo} onClick={login}><LogIn size={15}/></button>}
      <button type="button" className="icon-button machine-add" aria-label={t('sidebar.addFolderOn', { name: machine.name })}
        title={t('sidebar.addFolder')} disabled={demo} onClick={() => { setCollapsed(false); add(); }}><FolderPlus size={15}/></button>
    </div>
    {open && <div className="machine-folders" id={id}>
      {children}
      {!machine.folders.length && <span className="machine-empty">{t('sidebar.noFolders')}</span>}
    </div>}
  </section>;
}

const hoverPrefetch = new HoverPrefetch((workspaceId, sessionId) => {
  void window.desktop.prefetchSession?.(workspaceId, sessionId).catch(() => { /* Opening reads it normally. */ });
});

function repeatedTitles(sessions: readonly SessionInfo[]) {
  const seen = new Set<string>(), duplicates = new Set<string>();
  for (const { title } of sessions) {
    if (seen.has(title)) duplicates.add(title);
    seen.add(title);
  }
  return duplicates;
}

/** How a conversation opens from the sidebar (T02): `keep`, to stay rather than in the pane's preview tab; `focus`, with
 * the keyboard going to its input box. */
export interface ChatOpen { keep?: boolean; focus?: boolean }

function SessionRow({ workspace, session, state, duplicate, selected, splitOpen, origin, pinned = false, mark = false, otherWindow, pinLimitReached, onSelect, onRename, menuActions }: {
  workspace: Workspace;
  /** The merged sidebar: its CLI's mark after the knot, before the title (the CLI named in its label and tip). */
  mark?: boolean;
  session: SessionInfo;
  state: SidebarSessionState;
  duplicate: boolean;
  selected: boolean;
  /** The split pane without the focus shows it: pale blue, apart from the focused pane's. */
  splitOpen?: boolean;
  /** Machine and folder in full, on their own line in the lists across projects. */
  origin?: string;
  pinned?: boolean;
  otherWindow?: { windowId: string; index: number };
  pinLimitReached: boolean;
  onSelect(workspace: Workspace, id: string, options?: ChatOpen): void;
  onRename(target: { workspaceId: string; session: SessionInfo }): void;
  menuActions?: SidebarMenuActions;
}) {
  const title = session.title || t('app.newChat');
  const pinDisabled = !pinned && pinLimitReached;
  const PinIcon = pinned ? PinOff : Pin;
  const identity = [session.historySegmentCount && t('sidebar.segments', { count: session.historySegmentCount }),
    session.forkParentId && t('sidebar.branch'), duplicate && session.id.slice(0, 8)].filter(Boolean).join(' ');
  const rename = () => onRename({ workspaceId: workspace.id, session });
  const open = (options?: ChatOpen) => {
    hoverPrefetch.leave();
    revisitTreeSession(workspace, session.id);
    if (otherWindow && !options?.keep) {
      void window.desktop?.focusWindowTab?.(otherWindow.windowId, workspace.id, session.id);
      return;
    }
    onSelect(workspace, session.id, options);
  };
  const titleText = `${session.titleSource === "prompt" ? t('sidebar.firstMessage') : ""}${title}`;
  const branch = session.forkParentId && t('sidebar.branchFrom', { id: session.forkParentId });
  const waitingFirstRecord = session.paneId && !session.path && t('sidebar.waitingFirstRecord');
  const inOtherPane = !selected && !!splitOpen;
  const splitNote = inOtherPane && t('sidebar.splitOpen');
  const unreadNote = state.unread && state.label !== t('sidebar.unread') && t('sidebar.unread');
  const backgroundNote = state.backgroundLabel && !state.detail.includes(state.backgroundLabel) && state.backgroundLabel;
  const unreadRing = state.dot === 'background' && state.unread;
  const cli = cliOf(workspace), cliName = mark ? agentLabel(cli) : undefined;
  const name = <>
    <span className="session-title">{title}</span>
    {identity && <small>{identity}</small>}
  </>;
  const status = <span className="session-row-status">
    <span className="session-state-label">{state.label}</span>
    {state.dot && <span className={`session-status-dot state-${state.dot}${unreadRing ? ' state-unread' : ''}`} aria-hidden="true" />}
  </span>;
  return (
    <div className="session-row-wrap">
      <button
        className={`session-row${selected ? " active" : ""}${inOtherPane ? " split-open" : ""}`}
        draggable
        onDragStart={event => beginChatDrag(event.dataTransfer, { workspaceId: workspace.id, sessionId: session.id, title })}
        onDragEnd={endChatDrag}
        // VS Code's explorer (T02): a click opens it in the pane's preview tab and leaves the focus here; a double click,
        // the middle button or Enter opens it to stay (Enter and the double click then go to its input box); Space
        // previews, the focus staying.
        onClick={() => open()}
        onDoubleClick={() => open({ keep: true, focus: true })}
        onMouseDown={event => { if (event.button === 1) event.preventDefault(); }}
        onAuxClick={event => { if (event.button === 1) { event.preventDefault(); open({ keep: true }); } }}
        onMouseEnter={() => { if (!selected) hoverPrefetch.point(workspace.id, session.id); }}
        onFocus={() => { if (!selected) hoverPrefetch.point(workspace.id, session.id); }}
        onMouseLeave={() => hoverPrefetch.leave()}
        onBlur={() => hoverPrefetch.leave()}
        onContextMenu={menuActions && (event => showContextMenu(event, sessionMenu(workspace, session, { ...menuActions, rename }, state.unread, pinned, otherWindow), title))}
        aria-keyshortcuts="F2"
        onKeyDown={event => {
          if (event.key === "F2") {
            event.preventDefault();
            rename();
          } else if ((event.key === "Enter" || event.key === " ") && !event.repeat && !event.altKey && !event.ctrlKey && !event.metaKey) {
            event.preventDefault();
            open(event.key === "Enter" ? { keep: true, focus: true } : undefined);
          }
        }}
        aria-current={selected ? "page" : undefined}
        aria-label={[title, cliName, identity, origin, state.label, state.backgroundLabel, unreadNote, state.loading && t('sidebar.loading'), splitNote].filter(Boolean).join(t('sidebar.ariaJoin'))}
        aria-busy={state.loading || undefined}
        title={[titleText, cliName, origin, splitNote, session.id, branch, state.detail, backgroundNote, waitingFirstRecord].filter(Boolean).join("\n")}
        data-workspace-id={workspace.id}
        data-session-id={session.id}
        data-session-live={state.live}
        data-session-persisted={!!session.path}
        data-status={state.kind}
        data-session-state={state.kind}
        data-sleeping={state.sleeping || undefined}
        data-background={state.background || undefined}
        data-unread={state.unread || undefined}
        data-loading={state.loading || undefined}
        data-split-open={inOtherPane || undefined}
        data-agent={mark ? cli : undefined}
      >
        {mark && <img className="session-agent-mark" src={agentMarks[cli]} alt="" draggable={false} />}
        {origin || state.backgroundLabel ?
          <span className="session-lines">
            <span className="session-line">{name}</span>
            {origin && <small className="session-origin">{origin}</small>}
            {state.backgroundLabel && <span className="session-background-label">{state.backgroundLabel}</span>}
          </span> : name}
        {otherWindow && <span className="session-window-badge" title={t('workbench.openInWindowTip', { n: otherWindow.index })}>{t('workbench.openInWindow', { n: otherWindow.index })}</span>}
        {status}
      </button>
      <button
        type="button"
        className="icon-button session-pin"
        title={t(pinned ? 'sidebar.unpin' : pinDisabled ? 'sidebar.pinLimit' : 'sidebar.pin')}
        aria-label={t(pinned ? 'sidebar.unpinOf' : 'sidebar.pinOf', { title })}
        disabled={pinDisabled}
        onClick={() => {
          if (pinned) unpinSession(workspace.id, session.id);
          else pinSession({ workspaceId: workspace.id, sessionId: session.id, title });
        }}
      >
        <PinIcon size={13} aria-hidden="true" />
      </button>
      <button
        type="button"
        className="icon-button session-rename"
        title={t('sidebar.renameSession')}
        aria-label={t('sidebar.renameSessionOf', { title })}
        onClick={rename}
      >
        <Pencil size={13} />
      </button>
    </div>
  );
}

/** A folder's notes under its conversations: not scanned yet, or why it could not be read. `mark`: the merged tree's
 * line for one member of a group, led by its CLI's mark and naming it. */
function MemberNotes({ member, entry, mark = false, machine, listed, demo, onScanHistory, onLogin, onRefresh }: {
  member: Workspace; entry?: WorkspaceDiscoveryState; mark?: boolean; machine: WorkspaceMachine; listed: boolean; demo: boolean;
  onScanHistory?(workspace: Workspace): void; onLogin?(machine: WorkspaceMachine): void; onRefresh(workspaceId: string): void;
}) {
  const cli = cliOf(member);
  const text = (note: string) => mark ? t('merged.noteOf', { cli: agentLabel(cli), note }) : note;
  const icon = mark && <img className="tree-note-mark" src={agentMarks[cli]} alt="" draggable={false} />;
  const agent = mark ? cli : undefined;
  return <>
    {member.historyScan === false && !entry?.error && (
      <div className="tree-note tree-note-scan" data-agent={agent}>
        <span>{icon}{text(t(listed ? 'sidebar.historyNotScanned' : 'sidebar.folderNotScanned'))}</span>
        <button className="tree-note-action" disabled={!onScanHistory} onClick={() => onScanHistory?.(member)}>{t('sidebar.scanAll')}</button>
      </div>
    )}
    {entry?.error && (
      <div
        className="tree-note tree-note-error"
        title={entry.error}
        data-agent={agent}
      >
        {icon}
        <span>{text(t(needsSshLogin(entry.error) ? 'sidebar.needsLogin' : isMissingToolsError(entry.error) ? 'hostTools.folderNote' : 'sidebar.connectionUnknown'))}</span>
        {member.kind === "ssh" && onLogin && needsSshLogin(entry.error) && <button className="tree-note-action"
          aria-label={t('sidebar.login', { name: machine.name })} title={t('sidebar.loginWithin', { name: machine.name })} disabled={demo}
          onClick={() => onLogin(machine)}>{t('sidebar.loginShort')}</button>}
        <button
          className="icon-button"
          aria-label={t('sidebar.retryFolder', { name: mark ? `${member.name} (${agentLabel(cli)})` : member.name })}
          onClick={() => onRefresh(member.id)}
          disabled={entry.loading}
        >
          <RefreshCw size={12} />
        </button>
      </div>
    )}
  </>;
}

interface GlobalRow { key: string; state: SidebarSessionState; selected: boolean; splitOpen: boolean }

/** A sidebar group drawn like a project folder, with the same fold and paging preferences. */
function SortGroup<Row extends GlobalRow>({ group, rows, folds, listed, moreCount, onList, forceOpen, empty, renderRow }: {
  group: SidebarGroup; rows: Row[]; folds: SidebarFolds; listed?: number; moreCount: number; onList(count?: number): void; forceOpen: boolean; empty?: string; renderRow(row: Row): ReactNode;
}) {
  const open = forceOpen || !folds.collapsedGroups.includes(group);
  const label = t(groupLabels[group]), Icon = groupIcons[group], id = `sort-group-${group}`;
  const paged = group !== "pinned";
  const limit = Math.max(globalPageSize, listed ?? globalPageSize);
  // The other split pane's conversation stays listed, like the focused one.
  const page = paged ? rows.filter((row, index) => index < limit || row.selected || row.splitOpen) : rows;
  const hidden = rows.length - page.length, collapsible = paged && open && limit > globalPageSize;
  const status = aggregateSidebarState(rows.map(row => row.state));
  const toggle = () => collapseGroup(group, open);
  return <div className="workspace-tree-group sort-group" data-sort-group={group}>
    <div className={`workspace-row${rows.some(row => row.selected) ? " active" : ""}`} data-status={status}
      data-split-open={!open && rows.some(row => row.splitOpen) ? "inside" : undefined}>
      <h2 className="sort-group-heading">
        <button type="button" className="sort-group-toggle" aria-expanded={open} aria-controls={id}
          title={t(open ? 'sidebar.collapseList' : 'sidebar.expandList')} onClick={toggle}
          onKeyDown={event => {
            if ((event.key === "ArrowRight" && !open) || (event.key === "ArrowLeft" && open)) { event.preventDefault(); toggle(); }
          }}>
          <span className="workspace-toggle">
            {open ? <ChevronDown className="workspace-chevron" size={12} /> : <ChevronRight className="workspace-chevron" size={12} />}
          </span>
          <span className="workspace-select">
            <Icon className="workspace-folder-icon" size={14} aria-hidden="true" />
            <span className="workspace-name">{label}</span>
            {status && <span className={`session-status-dot state-${status}`} aria-hidden="true" />}
          </span>
        </button>
      </h2>
    </div>
    {open && <div id={id} className="workspace-children" role="group" aria-label={label}>
      {page.map(renderRow)}
      {!rows.length && empty && <div className="tree-note"><span>{empty}</span></div>}
      {(hidden > 0 || collapsible) && <div className="tree-more-row">
        {hidden > 0 && <button type="button" className="tree-more" aria-label={t('sidebar.showMoreOf', { name: label })}
          onClick={() => onList(limit + moreCount)}>
          {t('sidebar.showMore')}<small>{t('sidebar.moreCount', { count: hidden })}</small>
        </button>}
        {collapsible && <button type="button" className="tree-more tree-collapse" aria-label={t('sidebar.collapseMoreOf', { name: label })}
          onClick={() => onList()}>{t('sidebar.collapseChats')}</button>}
      </div>}
    </div>}
  </div>;
}

export const SidebarTree = memo(function SidebarTree({
  workspaces,
  connections,
  platform,
  onAddFolder,
  states,
  projectsLoaded,
  expanded,
  workspaceId,
  sessionId,
  snapshot,
  otherSnapshot,
  busy,
  demo,
  onToggle,
  onSelect,
  onRename,
  onRefresh,
  onNew,
  onEdit,
  onLogin,
  onNavigateMachine,
  onOpenMachine,
  draftWorkspaceId,
  splitOpen,
  onScanHistory,
  menuActions,
  filter = "",
  merged = false,
  onToggleGroup,
  otherWindows,
}: {
  workspaces: Workspace[];
  /** The saved SSH machines of the same tab as `workspaces` (agents.ts). */
  connections: ConnectionProfile[];
  /** Every CLI's machines, folders and conversations in one tree (sidebar-merge.ts): `workspaces` and `connections`
   * are all of them, a folder row is a group of the CLIs' folders at one path, each conversation row marked with its
   * CLI. The handlers then get the group's first folder (`onNew`, `onEdit`: App picks the member). */
  merged?: boolean;
  /** The merged tree's folder row opened or closed: all its members together. */
  onToggleGroup?(members: Workspace[], open: boolean): void;
  platform: string;
  onAddFolder(machine: WorkspaceMachine): void;
  states: Record<string, WorkspaceDiscoveryState>;
  projectsLoaded: boolean;
  expanded: Set<string>;
  workspaceId: string;
  sessionId: string;
  snapshot?: SessionSnapshot;
  otherSnapshot?: SessionSnapshot;
  busy: boolean;
  demo: boolean;
  onToggle(workspace: Workspace): void;
  onSelect(workspace: Workspace, sessionId: string, options?: ChatOpen): void;
  onRename(workspaceId: string, sessionId: string, title: string): Promise<void>;
  onRefresh(workspaceId: string): void;
  onNew(workspace: Workspace): void;
  onEdit(workspace: Workspace): void;
  onLogin?(machine: WorkspaceMachine): void;
  /** The user went to a machine, from its heading. */
  onNavigateMachine?(machine: WorkspaceMachine): void;
  /** A machine's name: a new chat there (nothing starts until it is sent). */
  onOpenMachine?(machine: WorkspaceMachine): void;
  /** The folder whose new chat the active split shows. */
  draftWorkspaceId?: string;
  /** What the split pane without the focus shows (desktop-state's `unfocusedChat`):
   * its row is marked pale blue, apart from the focused pane's. */
  splitOpen?: ChatTarget | null;
  /** Conversations currently open in another Lectern window, keyed by archiveKey(ws, sid). */
  otherWindows?: ReadonlyMap<string, { windowId: string; index: number }>;
  onScanHistory?(workspace: Workspace): void;
  /** Right-click menus for machines, folders and conversations. */
  menuActions?: SidebarMenuActions;
  filter?: string;
}) {
  const prefs = useDesktopState();
  const connectionOf = useMachineConnections();
  const [over, setOver] = useState<{ id: string; edge: DropEdge } | null>(null);
  const draggingFolder = useRef<{ id: string; machineKey: string } | null>(null);
  const [overMachine, setOverMachine] = useState<{ key: string; edge: DropEdge } | null>(null);
  const draggingMachine = useRef("");
  const pendingFolderClick = useRef<{ id: string; timer: ReturnType<typeof setTimeout>; run: () => void } | null>(null);
  const cancelFolderClick = (id?: string) => {
    const pending = pendingFolderClick.current;
    if (!pending || (id !== undefined && pending.id !== id)) return;
    clearTimeout(pending.timer);
    pendingFolderClick.current = null;
  };
  const scheduleFolderClick = (id: string, run: () => void) => {
    const pending = pendingFolderClick.current;
    if (pending) {
      clearTimeout(pending.timer);
      pendingFolderClick.current = null;
      if (pending.id !== id) pending.run();
    }
    const timer = setTimeout(() => {
      if (pendingFolderClick.current?.timer === timer) pendingFolderClick.current = null;
      run();
    }, 200);
    pendingFolderClick.current = { id, timer, run };
  };
  useEffect(() => () => cancelFolderClick(), []);
  const [rename, setRename] = useState<{ workspaceId: string; session: SessionInfo } | null>(null);
  const resumedOnly = prefs.sidebarResumedOnly;
  const initialSessions = prefs.sidebarInitialCount;
  const moreSessions = prefs.sidebarMoreCount;
  // Resumed-only mode uses its own paging counts so toggling it on always starts at `initialSessions`
  // without losing the normal view's saved "展开更多" counts.
  const [resumedFolderListed, setResumedFolderListed] = useState<Record<string, number>>({});
  const [resumedGroupListed, setResumedGroupListed] = useState<Partial<Record<SidebarGroup, number>>>({});
  useEffect(() => { if (!resumedOnly) { setResumedFolderListed({}); setResumedGroupListed({}); } }, [resumedOnly]);
  // Each folder lists `initialSessions` conversations initially; Show more adds `moreSessions` at a time.
  const shown = resumedOnly ? resumedFolderListed : prefs.sidebarFolds.folderListed;
  const groupShown = resumedOnly ? resumedGroupListed : prefs.sidebarFolds.groupListed;
  const updateGroupListed = (group: SidebarGroup, count?: number) => {
    if (!resumedOnly) { listGroup(group, count); return; }
    setResumedGroupListed(current => { const { [group]: _, ...others } = current; return count ? { ...others, [group]: count } : others; });
  };
  const [observations, setObservations] = useState<ReadonlyMap<string, SidebarStatusObservation>>(() => new Map());
  useEffect(() => window.desktop?.onSidebarStatus?.(({ workspaceId, sessionId, observation }) => {
    const key = archiveKey(workspaceId, sessionId);
    setObservations(current => {
      if (!observation && !current.has(key)) return current;
      const next = new Map(current);
      if (observation) next.set(key, observation);
      else next.delete(key);
      return next;
    });
  }), []);
  const ordered = orderProjects(workspaces, prefs.projectOrder);
  // Archived conversations leave the sidebar; a running one always stays visible.
  const archived = useMemo(() => new Set(prefs.archivedSessions.map(a => archiveKey(a.workspaceId, a.sessionId))), [prefs.archivedSessions]);
  const pinned = useMemo(() => new Set(prefs.pinnedSessions.map(p => archiveKey(p.workspaceId, p.sessionId))), [prefs.pinnedSessions]);
  const pinLimitReached = prefs.pinnedSessions.length >= maxPinnedSessions;
  const available = (workspace: Workspace) => (states[workspace.id]?.data?.sessions ?? []).filter(s => s.paneId || !archived.has(archiveKey(workspace.id, s.id)));
  const listed = (workspace: Workspace) => available(workspace).filter(s => !pinned.has(archiveKey(workspace.id, s.id)));
  const machines = orderMachines(workspaceMachines(platform, demo ? [] : merged ? mergedConnections(connections) : connections, ordered), prefs.machineOrder);
  // Every group in the sidebar's order (a drag reorders them all); a machine's are those of its folders. Apart, each
  // folder is a group of its own.
  const allGroups = merged ? folderGroups(ordered) : ordered.map(workspace => ({ key: workspace.id, members: [workspace], lead: workspace }));
  const groupsOf = (machine: WorkspaceMachine) => {
    const ids = new Set(machine.folders.map(folder => folder.id));
    return allGroups.filter(group => ids.has(group.lead.id));
  };
  const query = filter.trim().toLocaleLowerCase();
  const matches = (...values: (string | undefined)[]) => matchesSidebarQuery(query, ...values);
  const isSelected = (workspace: Workspace, session: SessionInfo) => workspace.id === workspaceId && session.id === sessionId;
  // The other split pane's conversation; a draft there has no row of its own.
  const isSplitOpen = (workspace: Workspace, session: SessionInfo) => !!splitOpen && !splitOpen.draft
    && workspace.id === splitOpen.workspaceId && session.id === splitOpen.sessionId;
  const visibleSnapshots = [snapshot, otherSnapshot];
  const displayState = (workspace: Workspace, session: SessionInfo) => {
    const entry = states[workspace.id];
    return sessionSidebarState(session, {
      snapshot: visibleSnapshots.find(item => item?.workspaceId === workspace.id && item.sessionId === session.id),
      observation: observations.get(archiveKey(workspace.id, session.id)),
      selected: isSelected(workspace, session),
      scanError: entry?.error,
      unread: entry?.unreadSessionIds?.has(session.id),
      agent: workspace.agent,
    });
  };
  const [readable, setReadable] = useState<boolean>();
  useEffect(() => window.desktop?.onWindowReadable?.(setReadable), []);
  const [petPublisher] = useState(() => new PetSummaryPublisher(summary => {
    void window.desktop?.setPetSummary?.(summary).catch(() => {});
  }));
  useEffect(() => () => petPublisher.reset(), [petPublisher, prefs.pet.enabled]);
  useEffect(() => {
    if (!prefs.pet.enabled || !projectsLoaded || readable === undefined) return;
    const foldersAvailable = workspaces.every(workspace => states[workspace.id]?.data || states[workspace.id]?.error ||
      workspace.kind === 'ssh' && machineDisconnected(workspace));
    const focusedChats = readable ? [prefs.panes.primary, prefs.split ? prefs.panes.secondary : null]
      .filter(chat => chat && !!chat.sessionId) : [];
    // Every conversation the sidebar shows, pinned ones included.
    const entries = machines.flatMap(machine => machine.folders.flatMap(workspace => available(workspace).flatMap(session => {
      const status = petSessionStatus(displayState(workspace, session));
      return status ? [{
        ...status, workspaceId: workspace.id, sessionId: session.id, title: session.title ?? '',
        folder: workspace.name, machine: machine.name, updatedAt: session.updatedAt,
      }] : [];
    })));
    petPublisher.update(entries, { focusedChats: focusedChats.filter((chat): chat is ChatTarget => !!chat) }, foldersAvailable);
  }, [petPublisher, prefs.pet.enabled, projectsLoaded, readable, workspaces, states, observations, snapshot, otherSnapshot,
    workspaceId, sessionId, prefs.panes.primary, prefs.panes.secondary, prefs.split, prefs.archivedSessions,
    prefs.projectOrder, connections, platform, demo, merged]);
  const matchesResumed = (workspace: Workspace, session: SessionInfo) =>
    !resumedOnly || isResumedSidebarSession(session, displayState(workspace, session));
  const visible = machines.flatMap(machine => {
    const machineMatch = !query || matches(machine.name, machine.endpoint.host);
    const all = groupsOf(machine);
    const groups = machineMatch ? all : all.filter(({ lead, members }) => matches(lead.name, lead.cwd) || members.some(w => listed(w).some(s => matchesResumed(w, s) && matches(s.title))));
    return machineMatch || groups.length ? [{ machine, groups, machineMatch }] : [];
  });
  const flat = prefs.sidebarSort !== 'projects';
  const priority = prefs.sidebarSort === 'priority';
  // A row's second line names its machine (as the machine headings do) and folder.
  const globalRow = (workspace: Workspace, session: SessionInfo, machineName: string, duplicate: boolean) => ({
    workspace, session,
    key: archiveKey(workspace.id, session.id),
    origin: `${machineName} · ${workspace.name}`,
    state: displayState(workspace, session),
    duplicate,
    selected: isSelected(workspace, session),
    splitOpen: isSplitOpen(workspace, session),
  });
  const pinnedRows = pinned.size ? pinnedSidebarRows(prefs.pinnedSessions, machines.flatMap(machine => machine.folders.flatMap(workspace => {
    const sessions = available(workspace).filter(session => matchesResumed(workspace, session)), duplicates = repeatedTitles(sessions);
    return sessions.map(session => ({
      workspace, session, machineName: machine.name, machineHost: machine.endpoint.host, duplicate: duplicates.has(session.title),
    }));
  })), query).map(({ workspace, session, machineName, duplicate }) => globalRow(workspace, session, machineName, duplicate)) : [];
  const globalRows = flat ? visible.flatMap(({ machine, groups, machineMatch }) => groups.flatMap(group => group.members).flatMap(workspace => {
    const folderMatches = machineMatch || matches(workspace.name, workspace.cwd);
    const sessions = listed(workspace).filter(session => matchesResumed(workspace, session)), duplicates = repeatedTitles(sessions);
    return sessions.filter(session => folderMatches || matches(session.title))
      .map(session => globalRow(workspace, session, machine.name, duplicates.has(session.title)));
  })).sort(priority ? compareActiveSidebarSessions : (a, b) => compareSidebarSessions(a.session, b.session)) : [];
  const groups: { group: SidebarGroup; rows: typeof globalRows }[] = priority
    ? (['active', 'open', 'other'] as const).map(group => ({ group, rows: globalRows.filter(row => prioritySidebarGroup(row.state) === group) }))
    : [{ group: 'recent', rows: globalRows }];
  const pinnedGroup = pinnedRows.length > 0 && <SortGroup group="pinned" rows={pinnedRows} folds={prefs.sidebarFolds} moreCount={moreSessions} onList={() => {}} forceOpen={!!query}
    renderRow={({ key, ...row }) => <SessionRow key={key} {...row} pinned mark={merged} otherWindow={otherWindows?.get(key)} pinLimitReached={pinLimitReached} onSelect={onSelect} onRename={setRename} menuActions={menuActions} />} />;
  return (
    <nav className="sidebar-tree" data-sidebar-sort={prefs.sidebarSort} data-resumed-only={resumedOnly || undefined} aria-label={t(flat ? 'sidebar.allConversations' : 'sidebar.treeLabel')}>
      {!flat && pinnedGroup}
      {flat ? <div className="sidebar-global">
        {pinnedGroup}
        {globalRows.length > 0 && groups.filter(({ group, rows }) => rows.length || (group === 'active' && !query)).map(({ group, rows }) =>
          <SortGroup key={group} group={group} rows={rows} folds={prefs.sidebarFolds} listed={groupShown[group]} moreCount={moreSessions} onList={count => updateGroupListed(group, count)} forceOpen={!!query}
            empty={group === 'active' ? t('sidebar.nothingInProgress') : undefined}
            renderRow={({ key, ...row }) => <SessionRow key={key} {...row} mark={merged} otherWindow={otherWindows?.get(key)} pinLimitReached={pinLimitReached} onSelect={onSelect} onRename={setRename} menuActions={menuActions} />} />)}
        {!globalRows.length && !pinnedRows.length && <div className="tree-note">
          <span>{t(query ? 'sidebar.noMatchingConversations' : resumedOnly ? 'sidebar.noResumedSessions' : 'sidebar.noSessions')}</span>
          {!query && (resumedOnly
            ? <button type="button" className="tree-note-action" onClick={() => setDesktop({ sidebarResumedOnly: false })}>{t('sidebar.showAllChats')}</button>
            : <button type="button" className="tree-note-action" onClick={() => setDesktop({ sidebarSort: 'projects' })}>{t('sidebar.sortProjects')}</button>)}
        </div>}
      </div> : visible.map(({ machine, groups: machineGroups, machineMatch }) => <MachineSection key={machine.key} machine={machine}
        searchOpen={!!query} demo={demo} add={() => onAddFolder(machine)} login={onLogin && (() => onLogin(machine))} menu={menuActions}
        connection={connectionOf(machine.key)} onNavigate={onNavigateMachine && (() => onNavigateMachine(machine))}
        onOpen={onOpenMachine && (() => onOpenMachine(machine))}
        dragOver={overMachine?.key === machine.key ? overMachine.edge : undefined}
        onDragStart={e => { draggingMachine.current = machine.key; e.dataTransfer.setData(machineDragType, machine.key); e.dataTransfer.effectAllowed = "move"; }}
        onDragOver={e => {
          if (!e.dataTransfer.types.includes(machineDragType) || draggingMachine.current === machine.key) return;
          e.preventDefault(); e.dataTransfer.dropEffect = "move";
          const edge = dropEdgeOf(e, overMachine?.key === machine.key ? overMachine.edge : undefined);
          setOverMachine(cur => cur?.key === machine.key && cur.edge === edge ? cur : { key: machine.key, edge });
        }}
        onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOverMachine(cur => cur?.key === machine.key ? null : cur); }}
        onDragEnd={() => { draggingMachine.current = ""; setOverMachine(null); }}
        onDrop={e => {
          if (!e.dataTransfer.types.includes(machineDragType)) return;
          e.preventDefault();
          const edge = dropEdgeOf(e, overMachine?.key === machine.key ? overMachine.edge : undefined);
          const from = e.dataTransfer.getData(machineDragType) || draggingMachine.current;
          draggingMachine.current = ""; setOverMachine(null);
          if (from && from !== machine.key) moveMachine(machines.map(item => item.key), from, machine.key, edge);
        }}>
        {machineGroups.map(group => {
        // Apart, the group is the one folder (and its row is drawn as it always was); merged, its CLIs' folders.
        const { members, lead: workspace } = group, ids = new Set(members.map(member => member.id));
        const entry = states[workspace.id];
        const openNow = merged ? groupOpen(members, expanded) : expanded.has(workspace.id);
        const open = openNow || !!query;
        const folderMatches = machineMatch || matches(workspace.name, workspace.cwd);
        const unfilteredRows = merged ? groupSessions(members, listed) : listed(workspace).map(session => ({ workspace, session }));
        const allRows = resumedOnly ? unfilteredRows.filter(({ workspace: owner, session }) => matchesResumed(owner, session)) : unfilteredRows;
        const duplicateTitles = repeatedTitles(allRows.map(row => row.session));
        const stateKey = (owner: Workspace, session: SessionInfo) => archiveKey(owner.id, session.id);
        const displayStates = new Map(allRows.map(({ workspace: owner, session }) => [stateKey(owner, session), displayState(owner, session)]));
        const matching = allRows.filter(({ session: chat }) => !query || folderMatches || chat.title?.toLocaleLowerCase().includes(query))
          .sort((a, b) => compareSidebarSessions(a.session, b.session));
        const limit = merged ? groupListed(members, shown, initialSessions) : Math.max(initialSessions, shown[workspace.id] ?? initialSessions);
        // The other split pane's conversation stays listed, like the focused one.
        const splitHere = splitOpen && ids.has(splitOpen.workspaceId) ? splitOpen : undefined;
        const sessions = query ? matching : matching.filter(({ workspace: owner, session: chat }, index) => index < limit
          || isSelected(owner, chat) || isSplitOpen(owner, chat));
        // A draft there has no row of its own: its folder is marked like a row. A conversation
        // whose row is not on show (folder collapsed, filtered out, not read yet) marks it faintly.
        const splitMark = splitHere?.draft ? "draft"
          : splitHere && !pinned.has(archiveKey(splitHere.workspaceId, splitHere.sessionId))
            && !(open && sessions.some(({ workspace: owner, session: chat }) => isSplitOpen(owner, chat))) ? "inside" : undefined;
        const splitNote = splitMark && t(splitMark === "draft" ? 'sidebar.splitOpenDraft' : 'sidebar.splitOpenInFolder');
        const hidden = matching.length - sessions.length;
        const collapsible = open && !query && limit > initialSessions;
        const collapseSessions = () => {
          if (resumedOnly) setResumedFolderListed(current => Object.fromEntries(Object.entries(current).filter(([id]) => !ids.has(id))));
          else for (const member of members) listFolder(member.id);
        };
        const listMore = () => {
          if (resumedOnly) setResumedFolderListed(current => ({ ...current, ...Object.fromEntries(members.map(member => [member.id, limit + moreSessions])) }));
          else for (const member of members) listFolder(member.id, limit + moreSessions);
        };
        const toggle = () => merged ? onToggleGroup?.(members, openNow) : onToggle(workspace);
        const folderStatus = members.some(member => states[member.id]?.error) ? 'error' : aggregateSidebarState([...displayStates.values()]);
        const folderDetail = folderStatus && t(({ error: 'sidebar.folderError', waiting: 'sidebar.folderWaiting', unread: 'sidebar.folderUnread' } as const)[folderStatus]);
        // Merged: the members that list their conversations as usual (not unscanned, not failed) decide the folder's note.
        const listing = members.filter(member => member.historyScan !== false && !states[member.id]?.error);
        const childrenId = `workspace-children-${workspace.id}`;
        return (
          <div
            className="workspace-tree-group"
            key={group.key}
            data-drag-over={over?.id === workspace.id ? over.edge : undefined}
            onDragOver={e => {
              if (!e.dataTransfer.types.includes(workspaceDragType)) return;
              if (draggingFolder.current && (draggingFolder.current.id === workspace.id || draggingFolder.current.machineKey !== machine.key)) return;
              e.preventDefault(); e.dataTransfer.dropEffect = "move";
              const edge = dropEdgeOf(e, over?.id === workspace.id ? over.edge : undefined);
              setOver(cur => cur?.id === workspace.id && cur.edge === edge ? cur : { id: workspace.id, edge });
            }}
            onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(cur => cur?.id === workspace.id ? null : cur); }}
            onDrop={e => {
              if (!e.dataTransfer.types.includes(workspaceDragType)) return;
              e.preventDefault();
              const edge = dropEdgeOf(e, over?.id === workspace.id ? over.edge : undefined);
              const from = e.dataTransfer.getData(workspaceDragType) || draggingFolder.current?.id || "";
              draggingFolder.current = null; setOver(null);
              if (!from || from === workspace.id) return;
              if (!merged) { if (machine.folders.some(w => w.id === from)) moveProject(ordered.map(w => w.id), from, workspace.id, edge); return; }
              // Merged: the dragged row's whole group moves (sidebar-merge.ts movedGroupOrder), within its machine.
              const dragged = groupsOf(machine).find(item => item.lead.id === from);
              const order = dragged && movedGroupOrder(ordered.map(w => w.id), allGroups, dragged.key, group.key, edge);
              if (order) setDesktop({ projectOrder: order });
            }}
          >
            <div
              className={`workspace-row${ids.has(workspaceId) ? " active" : ""}`}
              data-workspace-id={workspace.id}
              data-folder-members={merged ? members.map(member => member.id).join(" ") : undefined}
              data-agents={merged ? members.map(cliOf).join(" ") : undefined}
              data-status={folderStatus}
              data-split-open={splitMark}
              draggable
              onDragStart={e => { cancelFolderClick(workspace.id); draggingFolder.current = { id: workspace.id, machineKey: machine.key }; e.dataTransfer.setData(workspaceDragType, workspace.id); e.dataTransfer.effectAllowed = "move"; }}
              onDragEnd={() => { draggingFolder.current = null; setOver(null); }}
              onContextMenu={menuActions && (event => showContextMenu(event, folderMenu(workspace, open, { ...menuActions, toggle,
                collapseSessions: collapsible ? collapseSessions : undefined }, merged ? members : undefined), workspace.name))}
            >
              <button
                type="button"
                className="workspace-toggle"
                aria-label={t('sidebar.toggleFolder', { open: String(open), name: workspace.name })}
                aria-expanded={open}
                aria-controls={childrenId}
                title={t(open ? 'sidebar.collapseList' : 'sidebar.expandList')}
                onClick={() => { cancelFolderClick(workspace.id); toggle(); }}
              >
                {open ? (
                  <ChevronDown className="workspace-chevron" size={12} />
                ) : (
                  <ChevronRight className="workspace-chevron" size={12} />
                )}
              </button>
              <button
                type="button"
                className="workspace-select"
                aria-label={workspace.name}
                aria-expanded={open}
                aria-controls={childrenId}
                aria-current={draftWorkspaceId && ids.has(draftWorkspaceId) ? "page" : undefined}
                aria-description={[folderDetail, splitNote].filter(Boolean).join(t('sidebar.ariaJoin')) || undefined}
                onClick={(event) => {
                  if (event.detail === 0) { cancelFolderClick(workspace.id); toggle(); return; }
                  if (event.detail >= 2) { cancelFolderClick(workspace.id); return; }
                  scheduleFolderClick(workspace.id, toggle);
                }}
                onDoubleClick={() => {
                  cancelFolderClick(workspace.id);
                  onNew(workspace);
                }}
                onKeyDown={(event) => {
                  if (
                    (event.key === "ArrowRight" && !open) ||
                    (event.key === "ArrowLeft" && open)
                  ) {
                    event.preventDefault();
                    cancelFolderClick(workspace.id);
                    toggle();
                  }
                }}
                title={`${workspace.name}\n${workspace.kind === "ssh" ? `${workspace.host}:` : ""}${workspace.cwd}${merged ? "\n" + t('merged.folderCliList', { clis: members.map(member => agentLabel(cliOf(member))).join(" · ") }) : ""}${splitNote ? "\n" + splitNote : ""}\n${t('sidebar.clickToStart')}`}
              >
                <Folder className="workspace-folder-icon" size={14} />
                <span className="workspace-name">{workspace.name}</span>
                {folderStatus && <span className={`session-status-dot state-${folderStatus}`} aria-hidden="true" title={folderDetail} />}
              </button>
              <div className="workspace-row-actions">
                {collapsible && <button
                  type="button"
                  className="icon-button workspace-collapse-sessions"
                  aria-label={t('sidebar.collapseChatsOf', { name: workspace.name })}
                  title={t('sidebar.collapseChatsTitle', { count: initialSessions })}
                  onClick={collapseSessions}
                >
                  <ChevronsUp size={13} />
                </button>}
                <button
                  className="icon-button"
                  aria-label={t('sidebar.newChatIn', { name: workspace.name })}
                  title={t('sidebar.newChat')}
                  onClick={() => onNew(workspace)}
                >
                  <Plus size={13} />
                </button>
                <button
                  className="icon-button workspace-settings"
                  aria-label={t('sidebar.editFolderOf', { name: workspace.name })}
                  title={t(demo ? 'sidebar.demoFolderFixed' : 'sidebar.editFolderTitle')}
                  onClick={() => onEdit(workspace)}
                  disabled={demo}
                >
                  <MoreHorizontal size={13} />
                </button>
              </div>
            </div>
            {open && (
              <div
                id={childrenId}
                className="workspace-children"
                role="group"
                aria-label={t('sidebar.sessionsOf', { name: workspace.name })}
              >
                {sessions.map(({ workspace: owner, session }) => <SessionRow key={merged ? stateKey(owner, session) : session.id}
                  workspace={owner} session={session} state={displayStates.get(stateKey(owner, session))!} mark={merged}
                  otherWindow={otherWindows?.get(stateKey(owner, session))}
                  duplicate={duplicateTitles.has(session.title)} selected={isSelected(owner, session)}
                  splitOpen={isSplitOpen(owner, session)} pinLimitReached={pinLimitReached}
                  onSelect={onSelect} onRename={setRename} menuActions={menuActions} />)}
                {(hidden > 0 || collapsible) && <div className="tree-more-row">
                  {hidden > 0 && (
                    <button type="button" className="tree-more" aria-label={t('sidebar.showMoreOf', { name: workspace.name })}
                      onClick={listMore}>
                      {t('sidebar.showMore')}<small>{t('sidebar.moreCount', { count: hidden })}</small>
                    </button>
                  )}
                  {collapsible && <button type="button" className="tree-more tree-collapse" aria-label={t('sidebar.collapseMoreOf', { name: workspace.name })}
                    onClick={collapseSessions}>{t('sidebar.collapseChats')}</button>}
                </div>}
                {/* Merged: a line per member that is not scanned or failed, with its CLI's mark (sidebar-merge.ts). */}
                {merged ? members.map(member => <MemberNotes key={member.id} member={member} entry={states[member.id]} mark machine={machine}
                  listed={sessions.some(row => row.workspace.id === member.id)} demo={demo} onScanHistory={onScanHistory} onLogin={onLogin} onRefresh={onRefresh} />)
                  : <MemberNotes member={workspace} entry={entry} machine={machine} listed={sessions.length > 0} demo={demo}
                    onScanHistory={onScanHistory} onLogin={onLogin} onRefresh={onRefresh} />}
                {!sessions.length && listing.length > 0 &&
                  (listing.some(member => states[member.id]?.loading || !states[member.id]?.data) ? (
                    <div className="tree-note">
                      <Loader2 className="rotating" size={11} />
                      <span>{t('sidebar.readingSessions')}</span>
                    </div>
                  ) : resumedOnly && unfilteredRows.length > 0 ? (
                    <div className="tree-note">
                      <span>{t('sidebar.noResumedSessions')}</span>
                      <button
                        type="button"
                        className="tree-note-action"
                        onClick={() => setDesktop({ sidebarResumedOnly: false })}
                      >
                        {t('sidebar.showAllChats')}
                      </button>
                    </div>
                  ) : (
                    <div className="tree-note">
                      <span>{t('sidebar.noSessions')}</span>
                      <button
                        className="tree-note-action"
                        onClick={() => onNew(workspace)}
                      >
                        {t('sidebar.newShort')}
                      </button>
                    </div>
                  ))}
              </div>
            )}
          </div>
        );
      })}</MachineSection>)}
      {!flat && query && !visible.length && !pinnedRows.length && <div className="tree-empty">{t('sidebar.noMatches')}</div>}
      {rename && (
        <SessionRenameDialog
          session={rename.session}
          onSave={title => onRename(rename.workspaceId, rename.session.id, title)}
          onClose={() => setRename(null)}
        />
      )}
    </nav>
  );
});
