import { memo, useEffect, useRef, useState } from "react";
import { ChartColumn, Settings } from "lucide-react";
import type { ChatView, SessionInfo, SessionSnapshot, SidebarStatusObservation, Workspace } from "../shared/types";
import { cliName, t } from "../shared/i18n";
import { workspaceAgent } from "./agents";
import { otherView, tabIndex, tabLabel, tabStep } from "./chat-tabs";
import { showContextMenu } from "./ContextMenu";
import {
  archiveKey, beginChatDrag, chatDragType, closeChatTab, closeOtherChatTabs, endChatDrag, focusChat, isSpecialTab, keepChatTab, openChat, placeChatTab,
  draggedChatOf, sameChat, specialTabKind, splitChat, useDesktopState, type ChatTarget,
} from "./desktop-state";
import { sessionSidebarState, type SidebarSessionState } from "./sidebar-status";
import { chatDroppedEvent } from "./SplitWorkspace";
import { markNavigated } from "./ssh-machines";
import { tip } from "./Tooltip";
import type { WorkspaceDiscoveryState } from "./workspace-discovery-cache";
import { agentMarks } from "./agent-marks";
import { TabStrip, type StripTab } from "./tabs/TabStrip";
import "./chat-tabs.css";


/** The sidebar's activity of each conversation, pushed by the main process. */
function useObservations() {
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
  return observations;
}

interface Props {
  view: ChatView;
  workspaces: Workspace[];
  states: Record<string, WorkspaceDiscoveryState>;
  /** The pane's snapshot: the shown tab's activity is read from it first. */
  snapshot?: SessionSnapshot;
  /** Folder and machine of a tab's conversation, for its tooltip. */
  origin(workspace: Workspace): string;
  mac: boolean;
}

/** The conversations open in a pane, as tabs above it (like a browser's): click to show, ×, the middle
 * button or the menu to close, drag to reorder, to the other pane, or to an edge to split. */
export const ChatTabs = memo(function ChatTabs({ view, workspaces, states, snapshot, origin, mac }: Props) {
  const prefs = useDesktopState();
  const observations = useObservations();
  const byId = new Map(workspaces.map(item => [item.id, item]));
  // Tabs of folders this window does not list (the demo shares the user's preferences) stay unshown; special tabs always show.
  const all = prefs.tabs[view], tabs = all.filter(tab => isSpecialTab(tab) || byId.has(tab.workspaceId));
  const shown = prefs.panes[view];
  const shownAt = tabIndex(tabs, shown);
  const agentOf = (tab: ChatTarget) => { const workspace = byId.get(tab.workspaceId); return workspace && workspaceAgent(workspace); };
  // Claude Code and Antigravity conversations open side by side (either pane): each tab names its CLI.
  const tabKey = (tab: ChatTarget) => tab.workspaceId + "\n" + tab.sessionId;
  const byKey = new Map(tabs.map(tab => [tabKey(tab), tab]));
  // Showing a tab (a click, Ctrl+Tab) leaves it a preview tab or a kept one.
  const show = (tab: ChatTarget) => { markNavigated(); openChat(view, tab, { keep: false }); focusChat(view); };
  // Keyboard: the focused pane steps through its tabs.
  const step = useRef<(by: 1 | -1) => void>(undefined);
  step.current = by => { if (tabs.length > 1) show(tabs[(Math.max(shownAt, 0) + by + tabs.length) % tabs.length]); };
  const focused = prefs.active === view;
  useEffect(() => {
    if (!focused) return;
    const key = (event: KeyboardEvent) => {
      const by = tabStep(event, mac);
      if (!by) return;
      event.preventDefault();
      step.current?.(by);
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [focused, mac]);
  /** The drop position among all of the pane's tabs, from the one among those shown. */
  const indexOf = (at: number) => at < tabs.length ? tabIndex(all, tabs[at]) : all.length;
  const menu = (event: React.MouseEvent, tab: ChatTarget, at: number) => showContextMenu(event, [
    // A preview tab: Keep Open first, as in VS Code.
    ...tab.preview ? [{ label: t('workbench.keepTabOpen'), onSelect: () => keepChatTab(view, tab) }, "separator" as const] : [],
    { label: t('workbench.closeTab'), onSelect: () => closeChatTab(view, tab) },
    { label: t('workbench.closeOtherTabs'), disabled: tabs.length <= 1, onSelect: () => closeOtherChatTabs(view, tab, "others") },
    { label: t('workbench.closeTabsRight'), disabled: at >= tabs.length - 1, onSelect: () => closeOtherChatTabs(view, tab, "right") },
    "separator",
    prefs.split ? { label: t('workbench.moveTabToOtherPane'), onSelect: () => placeChatTab(tab, otherView(view)) }
      : { label: t('workbench.openTabBeside'), disabled: tabs.length <= 1, onSelect: () => splitChat(tab, "right") },
  ], t('workbench.tabs'));
  const status = (tab: ChatTarget, session: SessionInfo | undefined): SidebarSessionState | undefined => session && sessionSidebarState(session, {
    snapshot: sameChat(tab, shown) && snapshot?.workspaceId === tab.workspaceId && snapshot.sessionId === tab.sessionId ? snapshot : undefined,
    observation: observations.get(archiveKey(tab.workspaceId, tab.sessionId)),
    selected: sameChat(tab, shown),
    scanError: states[tab.workspaceId]?.error,
    unread: states[tab.workspaceId]?.unreadSessionIds?.has(tab.sessionId),
  });
  const stripTabs: StripTab[] = tabs.map(tab => {
    const special = specialTabKind(tab);
    if (special) {
      const title = special === "settings" ? t('prefs.title') : t('usage.tab');
      const tooltip = special === "settings" ? t('app.settingsTitle') : t('app.usageTitle');
      return {
        key: tabKey(tab), title, tooltip,
        lead: special === "settings"
          ? <Settings size={14} className="chat-tab-special" aria-hidden="true" />
          : <ChartColumn size={14} className="chat-tab-special" aria-hidden="true" />,
      };
    }
    const workspace = byId.get(tab.workspaceId), session = tab.sessionId ? states[tab.workspaceId]?.data?.sessions.find(item => item.id === tab.sessionId) : undefined;
    const label = tabLabel(tab, workspace, session), state = status(tab, session);
    const agent = agentOf(tab);
    const note = [state?.label, workspace && origin(workspace), !tab.sessionId && tab.draft && t('workbench.draftTab')].filter(Boolean).join(" · ");
    const lines = [label, note, tab.preview && t('workbench.previewTab')].filter(Boolean).join("\n");
    return {
      key: tabKey(tab), title: label, tooltip: lines, preview: tab.preview, muted: !tab.sessionId && tab.draft,
      // Whose it is first, whichever CLIs are open; its state after the title.
      // In the tab's button: no text of its own (the tab is named by its title), its CLI on hover.
      lead: agent && <img className="chat-tab-agent" data-agent={agent} src={agentMarks[agent]} alt="" aria-hidden="true" {...tip(cliName(agent))} draggable={false} />,
      status: state?.dot && <span className={`session-status-dot state-${state.dot}${state.dot === "background" && state.unread ? " state-unread" : ""}`} aria-hidden="true" />,
    };
  });
  // A key the strip reports is one of its tabs.
  const of = (key: string, act: (tab: ChatTarget) => void) => { const tab = byKey.get(key); if (tab) act(tab); };
  return <TabStrip tabs={stripTabs} shown={shownAt >= 0 ? tabKey(tabs[shownAt]) : undefined} label={t('workbench.tabs')} focused={focused}
    onShow={key => of(key, show)} onKeep={key => of(key, tab => keepChatTab(view, tab))} onClose={key => of(key, tab => closeChatTab(view, tab))}
    onMenu={(event, key, at) => of(key, tab => menu(event, tab, at))}
    drag={{
      type: chatDragType,
      begin: (data, key) => of(key, tab => beginChatDrag(data, { ...tab, title: stripTabs[tabIndex(tabs, tab)]?.title ?? tab.title })),
      end: endChatDrag,
      // The dragged conversation, read when dropped (it may come from the sidebar or the other pane).
      read: data => data.getData(chatDragType),
      drop: (text, at) => {
        window.dispatchEvent(new Event(chatDroppedEvent));
        const chat = draggedChatOf(text);
        if (chat) placeChatTab(chat, view, indexOf(at));
      },
    }} />;
});
