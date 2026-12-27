import { memo, useEffect, useRef, useState } from "react";
import { ChartColumn, Columns2, ExternalLink, Settings } from "lucide-react";
import type { ChatView, SessionInfo, SessionSnapshot, SidebarStatusObservation, Workspace } from "../shared/types";
import { cliName, t } from "../shared/i18n";
import { workspaceAgent } from "./agents";
import { otherView, tabIndex, tabLabel, tabStep } from "./chat-tabs";
import { showContextMenu } from "./ContextMenu";
import {
  archiveKey, beginChatDrag, chatDragType, closeChatTab, closeOtherChatTabs, currentWindowId, draggedChatPayload, endChatDrag, focusChat, isSpecialTab, keepChatTab, openChat, placeChatTab,
  receiveTabState, sameChat, snapshotTabState, specialTabKind, splitChat, useDesktopState, type ChatTarget,
} from "./desktop-state";
import { peekReading, seedTransferredReading } from "./reading-position";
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
  /** Chrome top window tab strip mode: displays both panes' tabs together and supports tear-off to new windows. */
  chrome?: boolean;
}

/** Whether a dragend pointer landed clearly outside this browser window (triggering Chrome-style tear-off). */
function outsideWindow(event: React.DragEvent<HTMLElement>, margin = 24): boolean {
  const { screenX, screenY } = event;
  if (!Number.isFinite(screenX) || !Number.isFinite(screenY) || (screenX === 0 && screenY === 0)) return false;
  const left = window.screenX, top = window.screenY;
  const right = left + window.outerWidth, bottom = top + window.outerHeight;
  return screenX < left - margin || screenX > right + margin || screenY < top - margin || screenY > bottom + margin;
}

export const ChatTabs = memo(function ChatTabs({ view, workspaces, states, snapshot, origin, mac, chrome = false }: Props) {
  const prefs = useDesktopState();
  const observations = useObservations();
  const byId = new Map(workspaces.map(item => [item.id, item]));
  const visibleFilter = (tab: ChatTarget) => isSpecialTab(tab) || byId.has(tab.workspaceId);
  const primaryAll = prefs.tabs.primary, secondaryAll = prefs.split ? prefs.tabs.secondary : [];
  const entries: { tab: ChatTarget; pane: ChatView }[] = chrome
    ? [
        ...primaryAll.filter(visibleFilter).map(tab => ({ tab, pane: "primary" as const })),
        ...secondaryAll.filter(visibleFilter).map(tab => ({ tab, pane: "secondary" as const })),
      ]
    : prefs.tabs[view].filter(visibleFilter).map(tab => ({ tab, pane: view }));
  const tabs = entries.map(entry => entry.tab);
  const activeView: ChatView = chrome ? (prefs.split ? prefs.active : "primary") : view;
  const shown = prefs.panes[activeView];
  const secondaryShown = chrome && prefs.split ? prefs.panes[otherView(activeView)] : null;
  const shownAt = entries.findIndex(entry => entry.pane === activeView && sameChat(entry.tab, shown));
  const agentOf = (tab: ChatTarget) => { const workspace = byId.get(tab.workspaceId); return workspace && workspaceAgent(workspace); };
  const tabKey = (tab: ChatTarget) => tab.workspaceId + "\n" + tab.sessionId;
  const byKey = new Map(entries.map(entry => [tabKey(entry.tab), entry]));
  const showEntry = (entry: { tab: ChatTarget; pane: ChatView }) => { markNavigated(); openChat(entry.pane, entry.tab, { keep: false }); focusChat(entry.pane); };
  const closeEntry = (entry: { tab: ChatTarget; pane: ChatView }) => {
    const remaining = prefs.tabs.primary.length + (prefs.split ? prefs.tabs.secondary.length : 0);
    closeChatTab(entry.pane, entry.tab);
    if (remaining <= 1 && currentWindowId() !== "main") void window.desktop?.closeCurrentWindow?.();
  };
  const detachEntry = async (
    entry: { tab: ChatTarget; pane: ChatView },
    screenX?: number,
    screenY?: number,
    options?: { fromDrag?: boolean; singleTab?: boolean },
  ) => {
    const payload = snapshotTabState(entry.tab);
    const readingPosition = peekReading(entry.tab);
    const remaining = prefs.tabs.primary.length + (prefs.split ? prefs.tabs.secondary.length : 0);
    // Keep the tab & reader alive until main process pins the reader and creates/merges into the destination window.
    const result = await window.desktop?.detachTabToWindow?.({
      ...payload,
      ...(readingPosition ? { readingPosition } : {}),
      screenX,
      screenY,
      sidebarOpen: false,
      ...(options?.fromDrag ? { fromDrag: true } : {}),
      ...(options?.singleTab ? { singleTab: true } : {}),
    });
    if (!result || result.action === "noop") return;
    closeChatTab(entry.pane, entry.tab);
    if (remaining <= 1 && (result.action === "merged" || currentWindowId() !== "main")) {
      void window.desktop?.closeCurrentWindow?.();
    }
  };
  const step = useRef<(by: 1 | -1) => void>(undefined);
  step.current = by => { if (entries.length > 1) showEntry(entries[(Math.max(shownAt, 0) + by + entries.length) % entries.length]); };
  const focused = chrome || prefs.active === view;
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
  const dropTargetFor = (at: number): { pane: ChatView; index: number } => {
    if (!chrome || !prefs.split) {
      const all = prefs.tabs[view];
      return { pane: view, index: at < tabs.length ? tabIndex(all, tabs[at]) : all.length };
    }
    const primaryShownCount = entries.filter(entry => entry.pane === "primary").length;
    if (at < primaryShownCount) {
      return { pane: "primary", index: tabIndex(primaryAll, entries[at].tab) };
    }
    const secIdx = at - primaryShownCount;
    const secShown = entries.filter(entry => entry.pane === "secondary");
    return { pane: "secondary", index: secIdx < secShown.length ? tabIndex(secondaryAll, secShown[secIdx].tab) : secondaryAll.length };
  };
  const menu = (event: React.MouseEvent, entry: { tab: ChatTarget; pane: ChatView }, at: number) => showContextMenu(event, [
    ...entry.tab.preview ? [{ label: t('workbench.keepTabOpen'), onSelect: () => keepChatTab(entry.pane, entry.tab) }, "separator" as const] : [],
    { label: t('workbench.closeTab'), onSelect: () => closeEntry(entry) },
    { label: t('workbench.closeOtherTabs'), disabled: tabs.length <= 1, onSelect: () => closeOtherChatTabs(entry.pane, entry.tab, "others") },
    { label: t('workbench.closeTabsRight'), disabled: at >= tabs.length - 1, onSelect: () => closeOtherChatTabs(entry.pane, entry.tab, "right") },
    "separator",
    { label: t('workbench.moveTabToNewWindow'), icon: <ExternalLink size={14} />, disabled: tabs.length <= 1, onSelect: () => detachEntry(entry) },
    prefs.split ? { label: t('workbench.moveTabToOtherPane'), onSelect: () => placeChatTab(entry.tab, otherView(entry.pane)) }
      : { label: t('workbench.openTabBeside'), disabled: tabs.length <= 1, onSelect: () => splitChat(entry.tab, "right") },
  ], t('workbench.tabs'));
  const status = (tab: ChatTarget, session: SessionInfo | undefined): SidebarSessionState | undefined => session && sessionSidebarState(session, {
    snapshot: sameChat(tab, shown) && snapshot?.workspaceId === tab.workspaceId && snapshot.sessionId === tab.sessionId ? snapshot : undefined,
    observation: observations.get(archiveKey(tab.workspaceId, tab.sessionId)),
    selected: sameChat(tab, shown),
    scanError: states[tab.workspaceId]?.error,
    unread: states[tab.workspaceId]?.unreadSessionIds?.has(tab.sessionId),
  });
  const stripTabs: StripTab[] = entries.map(({ tab, pane }) => {
    const isPairedSecondary = chrome && prefs.split && pane !== activeView && sameChat(tab, secondaryShown);
    const special = specialTabKind(tab);
    if (special) {
      const title = special === "settings" ? t('prefs.title') : t('usage.tab');
      const tooltip = special === "settings" ? t('app.settingsTitle') : t('app.usageTitle');
      return {
        key: tabKey(tab), title, tooltip, secondary: isPairedSecondary, pane,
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
      key: tabKey(tab), title: label, tooltip: lines, preview: tab.preview, muted: !tab.sessionId && tab.draft, secondary: isPairedSecondary, pane,
      lead: agent && <img className="chat-tab-agent" data-agent={agent} src={agentMarks[agent]} alt="" aria-hidden="true" {...tip(cliName(agent))} draggable={false} />,
      status: <>
        {isPairedSecondary && <Columns2 size={12} className="chat-tab-split-glyph" aria-hidden="true" />}
        {state?.dot && <span className={`session-status-dot state-${state.dot}${state.dot === "background" && state.unread ? " state-unread" : ""}`} aria-hidden="true" />}
      </>,
    };
  });
  const of = (key: string, act: (entry: { tab: ChatTarget; pane: ChatView }) => void) => { const entry = byKey.get(key); if (entry) act(entry); };
  return <TabStrip variant={chrome ? "chrome" : "chat"} tabs={stripTabs} shown={shownAt >= 0 ? tabKey(entries[shownAt].tab) : undefined} label={t('workbench.tabs')} focused={focused}
    onShow={key => of(key, showEntry)} onKeep={key => of(key, entry => keepChatTab(entry.pane, entry.tab))} onClose={key => of(key, closeEntry)}
    onMenu={(event, key, at) => of(key, entry => menu(event, entry, at))}
    drag={{
      type: chatDragType,
      begin: (data, key) => of(key, entry => beginChatDrag(data, { ...entry.tab, title: stripTabs[entries.indexOf(entry)]?.title ?? entry.tab.title }, peekReading(entry.tab))),
      end: (event, key) => {
        endChatDrag();
        if (!chrome) return;
        if (event.dataTransfer.dropEffect !== "none") return;
        if (!outsideWindow(event)) return;
        of(key, entry => void detachEntry(entry, event.screenX, event.screenY, { fromDrag: true, singleTab: entries.length <= 1 }));
      },
      read: data => data.getData(chatDragType),
      drop: (text, at) => {
        window.dispatchEvent(new Event(chatDroppedEvent));
        const payload = draggedChatPayload(text);
        if (!payload) return;
        const dest = dropTargetFor(at);
        if (payload.sourceWindowId && payload.sourceWindowId !== currentWindowId()) {
          void (async () => {
            if (!payload.chat.special && payload.chat.workspaceId && payload.chat.sessionId) {
              await window.desktop?.holdTabTransfer?.(payload.chat.workspaceId, payload.chat.sessionId).catch(() => {});
            }
            if (payload.readingPosition) seedTransferredReading(payload.chat, payload.readingPosition);
            receiveTabState({ tab: { workspaceId: payload.chat.workspaceId, sessionId: payload.chat.sessionId, title: payload.chat.title, ...(payload.chat.draft ? { draft: true } : {}), ...(payload.chat.special ? { special: payload.chat.special } : {}) }, sidePanel: payload.sidePanel, insertIndex: dest.index }, dest.pane);
            void window.desktop?.removeTabFromWindow?.(payload.sourceWindowId!, payload.chat);
          })();
          return;
        }
        placeChatTab(payload.chat, dest.pane, dest.index);
      },
    }} />;
});
