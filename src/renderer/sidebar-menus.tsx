import { Archive, ChevronDown, ChevronRight, ChevronsUp, Columns2, Copy, ExternalLink, FolderOpen, FolderPlus, Hash, History, LogIn, Mail, MailOpen, MessageSquare, Pencil, Pin, PinOff, Plug, Plus, RefreshCw, RotateCw, Settings2, SquareTerminal, Trash2, Unplug } from "lucide-react";
import type { SessionInfo, Workspace } from "../shared/types";
import type { SshMasterState } from "../shared/ssh-connections";
import { confirmAction, copyWithToast, promptText, showToast, type MenuEntry } from "./ContextMenu";
import { desktopState, maxPinnedSessions, pinSession, setDesktop, unpinSession, type AgentKind, type ConnectionProfile } from "./desktop-state";
import { CLI_DISPLAY, agentField, profileAgent } from "./agents";
import { revisitTreeSession, setTreeSessionUnread } from "./sidebar-receipts";
import type { WorkspaceMachine } from "./workspace-machines";
import { agentWords, joinList, t } from '../shared/i18n';
import { CLI_INFO, SHOWN_CLIS, cliOf, type CliKind } from '../shared/cli-kinds';
import { connectSshMachine, disconnectSshMachine, sshDisconnectHint } from './ssh-machines';

/** Everything a sidebar right-click can do; App supplies the implementations. */
export interface SidebarMenuActions {
  platform: string;
  demo: boolean;
  busy: boolean;
  /** Every saved machine (both tabs); `agent` is the sidebar tab the menu belongs to. */
  connections: ConnectionProfile[];
  agent: AgentKind;
  /** The merged sidebar (sidebar-merge.ts): a machine's rename and removal are every CLI's. */
  merged?: boolean;
  addFolder(machine: WorkspaceMachine): void;
  login(machine: WorkspaceMachine): void;
  editConnections(): void;
  /** Discover the conversations on this machine (HistoryImportDialog). */
  importHistory(machine: WorkspaceMachine): void;
  newSession(workspace: Workspace): void;
  refresh(workspace: Workspace): void;
  scanHistory(workspace: Workspace): void;
  editWorkspace(workspace: Workspace): void;
  saveWorkspace(workspace: Workspace): Promise<unknown>;
  removeWorkspace(id: string): Promise<void>;
  open(workspace: Workspace, sessionId: string): void;
  openBeside(workspace: Workspace, session: SessionInfo): void;
  openInNewWindow?(workspace: Workspace, session: SessionInfo): void;
  moveFromWindow?(windowId: string, workspace: Workspace, session: SessionInfo): void;
  /** Show it read afresh (opened if it is not): what Lectern read of it goes, its pane and session stay. */
  reload(workspace: Workspace, sessionId: string): void;
  editConversationSettings(workspace: Workspace, session: SessionInfo): void;
  /** Hide from the sidebar (Settings → 回收站 restores); the target's files stay. */
  archiveSession(workspace: Workspace, session: SessionInfo): void;
}

const icon = (Icon: typeof Copy) => <Icon size={14} />;
const address = (machine: WorkspaceMachine) => `${machine.endpoint.host}${machine.endpoint.port ? `:${machine.endpoint.port}` : ""}`;
export const revealLabel = (platform: string) => t(platform === "darwin" ? 'sidebar.revealMac' : platform === "win32" ? 'sidebar.revealWindows' : 'sidebar.revealOther');

export function machineMenu(machine: WorkspaceMachine, actions: SidebarMenuActions, master?: SshMasterState): MenuEntry[] {
  const remote = machine.endpoint.kind === "ssh";
  const target = { host: machine.endpoint.host!, port: machine.endpoint.port };
  const same = (c: ConnectionProfile) => c.host === machine.endpoint.host && c.port === machine.endpoint.port;
  // Merged, the machine is every CLI's: its saved connections all.
  const profiles = actions.connections.filter(c => same(c) && (actions.merged || profileAgent(c) === actions.agent));
  return [
    { label: t('sidebar.addFolder'), icon: icon(FolderPlus), disabled: actions.demo, onSelect: () => actions.addFolder(machine) },
    remote && master !== "disconnected" && { label: t('sidebar.loginMachine'), icon: icon(LogIn), disabled: actions.demo, onSelect: () => actions.login(machine) },
    remote && (master === "disconnected"
      ? { label: t('prefs.sshConnect'), icon: icon(Plug), onSelect: () => connectSshMachine(target, machine.name) }
      : { label: t('sidebar.disconnectSsh'), icon: icon(Unplug), disabled: actions.demo || master !== "private",
        hint: master && sshDisconnectHint(master), onSelect: () => disconnectSshMachine(target, machine.name, actions.agent) }),
    { label: t('sidebar.discoverLocal'), icon: icon(History), disabled: actions.demo, onSelect: () => actions.importHistory(machine) },
    "separator",
    remote && { label: t('sidebar.rename'), icon: icon(Pencil), disabled: actions.demo, onSelect: () => renameMachine(machine, profiles, actions.connections, actions.merged ? SHOWN_CLIS : [actions.agent]) },
    remote && { label: t('sidebar.copyHost'), icon: icon(Copy), onSelect: () => copyWithToast(address(machine)) },
    remote && { label: t('sidebar.editSsh'), icon: icon(Settings2), disabled: actions.demo, onSelect: actions.editConnections },
    "separator",
    remote && { label: t('sidebar.removeMachine'), icon: icon(Trash2), danger: true, disabled: actions.demo, onSelect: () => removeMachine(machine, profiles, actions) },
  ].filter(Boolean) as MenuEntry[];
}

/** `profiles`: the machine's saved connections renamed (the tab's one; merged, every CLI's); none: one is saved for
 * each of `agents` (the tab's CLI; merged, every CLI). */
async function renameMachine(machine: WorkspaceMachine, profiles: ConnectionProfile[], connections: ConnectionProfile[], agents: readonly AgentKind[]) {
  const name = await promptText({ title: t('sidebar.renameMachine'), label: t('sidebar.displayName'), value: machine.name, maxLength: 100 });
  if (!name || name === machine.name) return;
  const { host, port } = machine.endpoint;
  setDesktop({ connections: profiles.length ? connections.map(c => profiles.includes(c) ? { ...c, name } : c)
    : [...connections, ...agents.map(agent => ({ id: crypto.randomUUID(), name, host: host!, port, ...agentField(agent) }))] });
}

async function removeMachine(machine: WorkspaceMachine, profiles: ConnectionProfile[], actions: SidebarMenuActions) {
  const folders = machine.folders.length;
  const what = folders ? t('sidebar.removeMachineFolders', { count: folders }) : t('sidebar.removeMachineOnly');
  const ok = await confirmAction({ title: t('sidebar.removeMachineTitle', { name: machine.name }), danger: true, confirmLabel: t('sidebar.remove'),
    message: actions.merged ? t('merged.removeMachineSafe', { what }) : t('sidebar.removeMachineSafe', { ...agentWords(actions.agent), what }) });
  if (!ok) return;
  for (const folder of machine.folders) await actions.removeWorkspace(folder.id);
  if (profiles.length) setDesktop({ connections: desktopState().connections.filter(c => !profiles.some(p => p.id === c.id)) });
  showToast(t('sidebar.machineRemoved', { name: machine.name }));
}

/** `members`: the merged sidebar's folder row (sidebar-merge.ts), the CLIs' folders at its path, `workspace` the first;
 * refreshing, scanning, renaming and removing act on all of them. */
export function folderMenu(workspace: Workspace, open: boolean, actions: SidebarMenuActions & { toggle(): void; collapseSessions?(): void }, members?: Workspace[]): MenuEntry[] {
  const location = workspace.kind === "ssh" ? `${workspace.host}:${workspace.cwd}` : workspace.cwd;
  const all = members ?? [workspace], unscanned = all.filter(member => member.historyScan === false);
  return [
    { label: t('sidebar.newChat'), icon: icon(Plus), disabled: actions.busy, onSelect: () => actions.newSession(workspace) },
    { label: t(open ? 'sidebar.collapse' : 'sidebar.expand'), icon: icon(open ? ChevronRight : ChevronDown), onSelect: actions.toggle },
    actions.collapseSessions && { label: t('sidebar.collapseChats'), icon: icon(ChevronsUp), hint: t('sidebar.keepFirst', { count: desktopState().sidebarInitialCount }), onSelect: actions.collapseSessions },
    { label: t('sidebar.refreshList'), icon: icon(RefreshCw), onSelect: () => { for (const member of all) actions.refresh(member); } },
    unscanned.length > 0 && { label: t('sidebar.scanAll'), icon: icon(History), onSelect: () => { for (const member of unscanned) actions.scanHistory(member); } },
    "separator",
    { label: t('sidebar.rename'), icon: icon(Pencil), disabled: actions.demo, onSelect: async () => {
      const name = await promptText({ title: t('sidebar.renameFolder'), label: t('sidebar.displayName'), value: workspace.name, maxLength: 100 });
      if (name && name !== workspace.name) for (const member of all) await actions.saveWorkspace({ ...member, name });
    } },
    { label: t('sidebar.editFolder'), icon: icon(Settings2), disabled: actions.demo, onSelect: () => actions.editWorkspace(workspace) },
    { label: t('sidebar.copyPath'), icon: icon(Copy), onSelect: () => copyWithToast(workspace.cwd) },
    workspace.kind === "ssh" && { label: t('sidebar.copyHostPath'), icon: icon(Copy), onSelect: () => copyWithToast(location) },
    workspace.kind === "local" && { label: revealLabel(actions.platform), icon: icon(FolderOpen), disabled: actions.demo, onSelect: () => window.desktop.revealWorkspace(workspace.id) },
    "separator",
    { label: t('sidebar.removeFromSidebar'), icon: icon(Trash2), danger: true, disabled: actions.demo, onSelect: async () => {
      const ok = await confirmAction({ title: t('sidebar.removeFolderTitle', { name: workspace.name }), danger: true, confirmLabel: t('sidebar.remove'),
        message: members ? t('merged.removeFolderMessage', { clis: joinList(members.map(member => CLI_INFO[cliOf(member)].label)) })
          : t('sidebar.removeFolderMessage', agentWords(workspace.agent)) });
      if (ok) for (const member of all) await actions.removeWorkspace(member.id);
    } },
  ].filter(Boolean) as MenuEntry[];
}

export function sessionMenu(workspace: Workspace, session: SessionInfo, actions: SidebarMenuActions & { rename(): void }, unread = false, pinned = false, otherWindow?: { windowId: string; index: number }): MenuEntry[] {
  const title = session.title || t('app.newChat'), running = !!session.paneId;
  const pinDisabled = !pinned && desktopState().pinnedSessions.length >= maxPinnedSessions;
  // Another CLI's conversation under the id it gives it ("agy:<id>", "codex:<thread>"); a new chat's own id until then.
  const kind = cliOf(workspace), conversation = kind !== "claude" && session.path?.startsWith(`${kind}:`) ? session.path.slice(kind.length + 1) : session.id;
  const resume = RESUME_COMMAND[cliOf(workspace)]?.(conversation);
  return [
    { label: t('sidebar.open'), icon: icon(MessageSquare), onSelect: () => {
      revisitTreeSession(workspace, session.id);
      actions.open(workspace, session.id);
    } },
    ...(otherWindow && actions.moveFromWindow ? [{ label: t('workbench.moveToThisWindow'), icon: icon(MessageSquare), onSelect: () => {
      revisitTreeSession(workspace, session.id);
      actions.moveFromWindow!(otherWindow.windowId, workspace, session);
    } }] : []),
    { label: t('sidebar.openBeside'), icon: icon(Columns2), onSelect: () => {
      revisitTreeSession(workspace, session.id);
      actions.openBeside(workspace, session);
    } },
    ...(actions.openInNewWindow ? [{ label: t('workbench.openInNewWindow'), icon: icon(ExternalLink), onSelect: () => {
      revisitTreeSession(workspace, session.id);
      actions.openInNewWindow!(workspace, session);
    } }] : []),
    { label: t('sidebar.reloadChat'), icon: icon(RotateCw), onSelect: () => {
      revisitTreeSession(workspace, session.id);
      actions.reload(workspace, session.id);
    } },
    { label: t(unread ? 'sidebar.markRead' : 'sidebar.markUnread'), icon: icon(unread ? MailOpen : Mail),
      onSelect: () => setTreeSessionUnread(workspace, session.id, !unread) },
    { label: t(pinned ? 'sidebar.unpin' : 'sidebar.pin'), icon: icon(pinned ? PinOff : Pin), disabled: pinDisabled,
      hint: pinDisabled ? t('sidebar.pinLimit') : undefined,
      onSelect: () => {
        if (pinned) unpinSession(workspace.id, session.id);
        else pinSession({ workspaceId: workspace.id, sessionId: session.id, title });
      } },
    "separator",
    { label: t('sidebar.rename'), icon: icon(Pencil), hint: "F2", onSelect: actions.rename },
    ...CLI_DISPLAY[cliOf(workspace)].settingsFile ? [{ label: t('conversationSettings.edit'), icon: icon(Settings2), onSelect: () => actions.editConversationSettings(workspace, session) }] : [],
    { label: t('sidebar.copyTitle'), icon: icon(Copy), onSelect: () => copyWithToast(title) },
    { label: t('sidebar.copySessionId'), icon: icon(Hash), onSelect: () => copyWithToast(conversation) },
    ...resume ? [{ label: t('sidebar.copyResume'), icon: icon(SquareTerminal), onSelect: () => copyWithToast(`cd ${shellQuote(workspace.cwd)} && ${resume}`, t('sidebar.copiedResume')) }] : [],
    "separator",
    { label: t('sidebar.archive'), icon: icon(Archive), disabled: actions.demo || running, hint: running ? t('sidebar.running') : undefined,
      onSelect: () => actions.archiveSession(workspace, session) },
  ];
}

/** The command that resumes a saved conversation (its id as the CLI knows it) in a terminal; none: not offered. */
const RESUME_COMMAND: Record<CliKind, ((conversation: string) => string) | undefined> = {
  claude: id => `claude --resume ${id}`,
  agy: conversation => `agy --conversation=${conversation}`,
  codex: thread => `codex resume ${thread}`,
};

function shellQuote(value: string) {
  if (value === "~" || value.startsWith("~/")) return value.replace(/[^\w~/.-]/g, ch => `\\${ch}`);
  return /^[\w/.-]+$/.test(value) ? value : `'${value.replace(/'/g, `'\\''`)}'`;
}
