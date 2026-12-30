import { useLocale } from "./i18n";
import { memo, useEffect, useMemo, useState, type DragEvent } from "react";
import { Plus } from "lucide-react";
import type { SessionSnapshot, Workspace } from "../shared/types";
import {
  archiveKey,
  chatDragType,
  currentWindowId,
  draggedChatPayload,
  orderProjects,
  placeChatTab,
  receiveTabState,
  specialTabKind,
  openChat,
  useDesktopState,
} from "./desktop-state";
import { seedTransferredReading } from "./reading-position";
import { chatDroppedEvent } from "./SplitWorkspace";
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
  useLocale();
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

  const special = specialTabKind(selected);
  const chatTitle = special === "settings" ? t('prefs.title') : special === "usage" ? t('usage.tab')
    : selected?.sessionId ? states[selected.workspaceId]?.data?.sessions.find(s => s.id === selected.sessionId)?.title
    || selected.title || tabTitle(state, selected) || t('app.newChat') : selected?.draft ? t('app.newChat') : undefined;
  const label = chatTitle ?? workspace?.name ?? t('workbench.commandCenterPlaceholder');
  const detail = chatTitle && workspace ? workspace.name : undefined;
  const [sidebarHoverX, setSidebarHoverX] = useState<number>();
  useEffect(() => {
    const clear = () => setSidebarHoverX(undefined);
    window.addEventListener(chatDroppedEvent, clear);
    window.addEventListener("dragend", clear);
    window.addEventListener("drop", clear);
    return () => {
      window.removeEventListener(chatDroppedEvent, clear);
      window.removeEventListener("dragend", clear);
      window.removeEventListener("drop", clear);
    };
  }, []);
  const titlebarDragOver = (event: DragEvent<HTMLElement>) => {
    if (!event.dataTransfer.types.includes(chatDragType)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    // When dragging over the titlebar runway outside .window-tabs, forward X so TabStrip opens the reserved slot at the end.
    const inStrip = event.target instanceof Element && !!event.target.closest(".window-tabs");
    setSidebarHoverX(inStrip ? undefined : event.clientX);
  };
  const titlebarDrop = (event: DragEvent<HTMLElement>) => {
    setSidebarHoverX(undefined);
    if (!event.dataTransfer.types.includes(chatDragType)) return;
    event.preventDefault();
    event.stopPropagation();
    window.dispatchEvent(new Event(chatDroppedEvent));
    const payload = draggedChatPayload(event.dataTransfer.getData(chatDragType));
    if (!payload) return;
    const tabs = [...event.currentTarget.querySelectorAll<HTMLElement>(".window-tabs .chat-tab:not([data-torn-off='true'])")];
    const at = tabs.findIndex(tab => { const box = tab.getBoundingClientRect(); return event.clientX < box.left + box.width / 2; });
    const insertIndex = at < 0 ? state.tabs.primary.length : at;
    if (payload.sourceWindowId && payload.sourceWindowId !== currentWindowId()) {
      void (async () => {
        if (!payload.chat.special && payload.chat.workspaceId && payload.chat.sessionId) {
          await window.desktop?.holdTabTransfer?.(payload.chat.workspaceId, payload.chat.sessionId).catch(() => {});
        }
        if (payload.readingPosition) seedTransferredReading(payload.chat, payload.readingPosition);
        receiveTabState({
          tab: { workspaceId: payload.chat.workspaceId, sessionId: payload.chat.sessionId, title: payload.chat.title,
            ...(payload.chat.draft ? { draft: true } : {}), ...(payload.chat.special ? { special: payload.chat.special } : {}) },
          sidePanel: payload.sidePanel,
          insertIndex,
        });
        void window.desktop?.removeTabFromWindow?.(payload.sourceWindowId!, payload.chat);
      })();
      return;
    }
    placeChatTab(payload.chat, "primary", insertIndex);
  };
  return (
    <header className="window-titlebar" data-platform={platform} aria-label={t('workbench.titlebar')}
      onDragEnter={titlebarDragOver}
      onDragOver={titlebarDragOver}
      onDragLeave={event => { if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) setSidebarHoverX(undefined); }}
      onDrop={titlebarDrop}>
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
            titlebarHoverX={sidebarHoverX}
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
        </div>
      </div>
    </header>
  );
});
