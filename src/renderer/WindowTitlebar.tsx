import { useLayoutEffect, useMemo, useState } from "react";
import { ArrowLeft, ArrowRight, Columns2, PanelLeft } from "lucide-react";
import type { ChatView, Workspace } from "../shared/types";
import {
  archiveKey,
  orderProjects,
  sameChat,
  setDesktop,
  openChat,
  useDesktopState,
  type ChatTarget,
} from "./desktop-state";
import { CommandCenter } from "./CommandCenter";
import { tabTitle } from "./chat-tabs";
import type { PickAction } from "./command-center";
import type { WorkspaceDiscoveryState } from "./workspace-discovery-cache";
import { LecternMark } from "./LecternMark";
import { tip } from "./Tooltip";
import "./window-titlebar.css";
import { t } from '../shared/i18n';

type Trail = { entries: ChatTarget[]; index: number };
const emptyTrail: Trail = { entries: [], index: -1 };

function rememberVisit(trail: Trail, target: ChatTarget | null): Trail {
  if (!target || sameChat(trail.entries[trail.index] ?? null, target))
    return trail;
  const entries = trail.entries.slice(0, trail.index + 1);
  const last = entries.at(-1);
  // Opening a directory first publishes its ID and then its discovered conversation.
  if (last?.workspaceId === target.workspaceId && !last.sessionId)
    entries.pop();
  entries.push(target);
  if (entries.length > 100) entries.shift();
  return { entries, index: entries.length - 1 };
}

interface Props {
  workspaces: Workspace[];
  platform: string;
  /** The folders' conversations, for the command center. */
  states: Record<string, WorkspaceDiscoveryState>;
  machine(workspace: Workspace): string;
  actions: PickAction[];
  onOpenChat(workspace: Workspace, sessionId: string): void;
  onToggleSplit(): void;
}

/** The window's title bar, as in VS Code: back and forward beside the command center in the middle, layout
 * controls at the right; the system's window buttons keep their corner (macOS left, Windows and Linux right). */
export function WindowTitlebar({ workspaces, platform, states, machine, actions, onOpenChat, onToggleSplit }: Props) {
  const state = useDesktopState();
  const selected = state.panes[state.active];
  const workspace = workspaces.find((w) => w.id === selected?.workspaceId);
  const [trails, setTrails] = useState<Record<ChatView, Trail>>({
    primary: emptyTrail,
    secondary: emptyTrail,
  });
  const ordered = useMemo(() => orderProjects(workspaces, state.projectOrder), [workspaces, state.projectOrder]);
  const archived = useMemo(() => new Set(state.archivedSessions.map(item => archiveKey(item.workspaceId, item.sessionId))), [state.archivedSessions]);
  const sources = useMemo(() => ({ workspaces: ordered, states, machine,
    archived: (workspaceId: string, sessionId: string) => archived.has(archiveKey(workspaceId, sessionId)) }), [ordered, states, machine, archived]);

  useLayoutEffect(() => {
    setTrails((previous) => {
      const primary = rememberVisit(previous.primary, state.panes.primary);
      const secondary = state.split
        ? rememberVisit(previous.secondary, state.panes.secondary)
        : emptyTrail;
      return primary === previous.primary && secondary === previous.secondary
        ? previous
        : { primary, secondary };
    });
  }, [state.panes, state.split]);

  const trail = trails[state.active];
  // Back and forward skip a conversation the other pane has a tab of: one conversation, one pane.
  const otherTabs = state.split ? state.tabs[state.active === "primary" ? "secondary" : "primary"] : [];
  const nextIndex = (step: 1 | -1) => {
    for (
      let i = trail.index + step;
      i >= 0 && i < trail.entries.length;
      i += step
    ) {
      const entry = trail.entries[i];
      if (entry.sessionId && otherTabs.some(tab => sameChat(tab, entry))) continue;
      if (workspaces.some((w) => w.id === entry.workspaceId))
        return i;
    }
    return -1;
  };
  function navigate(index: number) {
    if (index < 0) return;
    setTrails((previous) => ({
      ...previous,
      [state.active]: { ...trail, index },
    }));
    // Its tab shows, or it opens in a new one.
    openChat(state.active, trail.entries[index]);
  }
  /** A folder from the command center: what the old folder switcher did, its conversation in the focused pane. */
  function openFolder(item: Workspace) {
    if (item.id !== workspace?.id)
      openChat(state.active, {
        workspaceId: item.id,
        sessionId: "",
        title: "",
      });
  }

  const back = nextIndex(-1);
  const forward = nextIndex(1);
  const sidebarLabel = state.sidebarOpen ? t('workbench.collapseSidebar') : t('workbench.expandSidebar');
  // The box names the focused pane's conversation and its folder.
  const chatTitle = selected?.sessionId ? states[selected.workspaceId]?.data?.sessions.find(s => s.id === selected.sessionId)?.title
    || selected.title || tabTitle(state, selected) || t('app.newChat') : selected?.draft ? t('app.newChat') : undefined;
  const label = chatTitle ?? workspace?.name ?? t('workbench.commandCenterPlaceholder');
  const detail = chatTitle && workspace ? workspace.name : undefined;
  return (
    <header className="window-titlebar" data-platform={platform} aria-label={t('workbench.titlebar')}>
      <div className="window-titlebar-safe">
        <div className="titlebar-start">
          <LecternMark className="titlebar-mark" small />
        </div>
        <div className="titlebar-center">
          <button type="button" className="titlebar-button" aria-label={t('workbench.back')} {...tip(t('workbench.back'))}
            disabled={back < 0} onClick={() => navigate(back)}>
            <ArrowLeft size={16} />
          </button>
          <button type="button" className="titlebar-button" aria-label={t('workbench.forward')} {...tip(t('workbench.forward'))}
            disabled={forward < 0} onClick={() => navigate(forward)}>
            <ArrowRight size={16} />
          </button>
          <CommandCenter sources={sources} actions={actions} label={label} detail={detail} mac={platform === "darwin"}
            onOpenChat={onOpenChat} onOpenFolder={openFolder} />
        </div>
        <div className="titlebar-end" role="toolbar" aria-label={t('workbench.layoutControls')}>
          <button type="button" className="titlebar-button" aria-label={sidebarLabel} {...tip(sidebarLabel)}
            aria-controls="workspace-sidebar" aria-expanded={state.sidebarOpen} data-on={state.sidebarOpen || undefined}
            onClick={() => setDesktop({ sidebarOpen: !state.sidebarOpen })}>
            <PanelLeft size={16} />
          </button>
          <button type="button" className="titlebar-button" aria-label={t('workbench.toggleSplit')}
            {...tip(t('workbench.toggleSplit'), state.split ? t('workbench.closeSplit') : t('workbench.openSideBySide'))}
            aria-pressed={state.split} data-on={state.split || undefined} onClick={onToggleSplit}>
            <Columns2 size={16} />
          </button>
        </div>
      </div>
    </header>
  );
}
