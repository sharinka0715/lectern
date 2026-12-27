import { memo, useMemo } from "react";
import { Columns2, Plus } from "lucide-react";
import type { SessionSnapshot, Workspace } from "../shared/types";
import {
  archiveKey,
  mergeSplit,
  orderProjects,
  sameChat,
  specialTabKind,
  splitChat,
  openChat,
  useDesktopState,
} from "./desktop-state";
import { ChatTabs } from "./ChatTabs";
import { CommandCenter } from "./CommandCenter";
import { tabTitle } from "./chat-tabs";
import type { PickAction } from "./command-center";
import type { WorkspaceDiscoveryState } from "./workspace-discovery-cache";
import { LecternMark } from "./LecternMark";
import { tip } from "./Tooltip";
import "./window-titlebar.css";
import { t } from '../shared/i18n';

interface Props {
  workspaces: Workspace[];
  platform: string;
  /** The folders' conversations, for the command center and tab labels. */
  states: Record<string, WorkspaceDiscoveryState>;
  snapshot?: SessionSnapshot;
  origin(workspace: Workspace): string;
  machine(workspace: Workspace): string;
  actions: PickAction[] | (() => PickAction[]);
  onOpenChat(workspace: Workspace, sessionId: string): void;
  onNewChat(): void;
}

/** Single 40px Chrome-style top tab strip: top-level conversation tabs (flush active tab), `+` new tab,
 * window drag runway, compact search icon (CommandCenter) and split-view toggle. */
export const WindowTitlebar = memo(function WindowTitlebar({ workspaces, platform, states, snapshot, origin, machine, actions, onOpenChat, onNewChat }: Props) {
  const state = useDesktopState();
  const selected = state.panes[state.active];
  const workspace = workspaces.find((w) => w.id === selected?.workspaceId);
  const ordered = useMemo(() => orderProjects(workspaces, state.projectOrder), [workspaces, state.projectOrder]);
  const archived = useMemo(() => new Set(state.archivedSessions.map(item => archiveKey(item.workspaceId, item.sessionId))), [state.archivedSessions]);
  const sources = useMemo(() => ({ workspaces: ordered, states, machine,
    archived: (workspaceId: string, sessionId: string) => archived.has(archiveKey(workspaceId, sessionId)) }), [ordered, states, machine, archived]);

  function openFolder(item: Workspace) {
    if (item.id !== workspace?.id)
      openChat(state.active, { workspaceId: item.id, sessionId: "", title: "" });
  }
  function toggleSplit() {
    if (state.split) {
      mergeSplit();
      return;
    }
    const candidate = state.tabs.primary.find(tab => !sameChat(tab, state.panes.primary));
    if (candidate) splitChat(candidate, "right");
    else if (workspace) splitChat({ workspaceId: workspace.id, sessionId: "", title: "", draft: true }, "right");
    else if (ordered[0]) splitChat({ workspaceId: ordered[0].id, sessionId: "", title: "", draft: true }, "right");
  }

  const special = specialTabKind(selected);
  const chatTitle = special === "settings" ? t('prefs.title') : special === "usage" ? t('usage.tab')
    : selected?.sessionId ? states[selected.workspaceId]?.data?.sessions.find(s => s.id === selected.sessionId)?.title
    || selected.title || tabTitle(state, selected) || t('app.newChat') : selected?.draft ? t('app.newChat') : undefined;
  const label = chatTitle ?? workspace?.name ?? t('workbench.commandCenterPlaceholder');
  const detail = chatTitle && workspace ? workspace.name : undefined;
  const canSplit = state.split || state.tabs.primary.length > 1 || ordered.length > 0;
  return (
    <header className="window-titlebar" data-platform={platform} aria-label={t('workbench.titlebar')}>
      <div className="window-titlebar-safe">
        <div className="titlebar-tabs-zone">
          {platform !== "darwin" && <LecternMark className="titlebar-mark" small />}
          <ChatTabs
            chrome
            view={state.active}
            workspaces={workspaces}
            states={states}
            snapshot={snapshot}
            origin={origin}
            mac={platform === "darwin"}
          />
          <button
            type="button"
            className="titlebar-button titlebar-new-tab"
            aria-label={t('workbench.newTab')}
            {...tip(t('workbench.newTab'), platform === "darwin" ? "⌘N" : "Ctrl+N")}
            onClick={onNewChat}
          >
            <Plus size={15} />
          </button>
        </div>
        <div className="titlebar-drag-runway" aria-hidden="true" />
        <div className="titlebar-end" role="toolbar" aria-label={t('workbench.layoutControls')}>
          <CommandCenter
            compact
            sources={sources}
            actions={actions}
            label={label}
            detail={detail}
            mac={platform === "darwin"}
            onOpenChat={onOpenChat}
            onOpenFolder={openFolder}
          />
          <button
            type="button"
            className="titlebar-button"
            aria-label={state.split ? t('workbench.splitExit') : t('workbench.splitToggle')}
            aria-pressed={state.split}
            data-on={state.split || undefined}
            disabled={!canSplit}
            {...tip(state.split ? t('workbench.splitExit') : t('workbench.splitToggle'))}
            onClick={toggleSplit}
          >
            <Columns2 size={15} />
          </button>
        </div>
      </div>
    </header>
  );
});
