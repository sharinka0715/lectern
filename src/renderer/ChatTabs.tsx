import { useLocale } from "./i18n";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import { ChartColumn, ExternalLink, Settings } from "lucide-react";
import type { ChatView, SessionInfo, SessionSnapshot, SidebarStatusObservation, TabDragHoverEvent, Workspace } from "../shared/types";
import { cliName, t } from "../shared/i18n";
import { workspaceAgent } from "./agents";
import { tabIndex, tabLabel, tabStep } from "./chat-tabs";
import { showContextMenu } from "./ContextMenu";
import {
  archiveKey, beginChatDrag, chatDragType, closeChatTab, closeOtherChatTabs, currentChatDrag, currentWindowId, draggedChatPayload, endChatDrag, focusChat, isSpecialTab, keepChatTab, openChat, placeChatTab,
  receiveTabState, sameChat, snapshotTabState, specialTabKind, useDesktopState, type AgentKind, type ChatTarget,
} from "./desktop-state";
import { peekReading, seedTransferredReading } from "./reading-position";
import { sessionSidebarState, type SidebarSessionState } from "./sidebar-status";
import { chatDroppedEvent } from "./SplitWorkspace";
import { markNavigated } from "./ssh-machines";
import { tip } from "./Tooltip";
import type { WorkspaceDiscoveryState } from "./workspace-discovery-cache";
import { agentMarks } from "./agent-marks";
import { TabStrip, type ChromeTabDrag, type StripTab } from "./tabs/TabStrip";
import { computeHoverSlotIndex } from "./tabs/tab-drag-math";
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
  /** Chrome top window tab strip mode: pointer-driven tear-off, inline reorder, and reserved merge slot. */
  chrome?: boolean;
  /** ClientX when a sidebar item is dragged over the empty titlebar runway. */
  titlebarHoverX?: number;
}

function leadIconFor(agent?: string, special?: "settings" | "usage") {
  if (special === "settings") return <Settings size={14} className="chat-tab-special" aria-hidden="true" />;
  if (special === "usage") return <ChartColumn size={14} className="chat-tab-special" aria-hidden="true" />;
  const mark = agent ? agentMarks[agent as AgentKind] : undefined;
  return mark ? <img className="chat-tab-agent" data-agent={agent} src={mark} alt="" aria-hidden="true" draggable={false} /> : undefined;
}

export const ChatTabs = memo(function ChatTabs({ view, workspaces, states, snapshot, origin, mac, chrome = false, titlebarHoverX }: Props) {
  useLocale();
  const prefs = useDesktopState();
  const observations = useObservations();
  const [externalHover, setExternalHover] = useState<TabDragHoverEvent>();
  useEffect(() => {
    if (!chrome) return;
    return window.desktop?.onTabDragHover?.(event => {
      setExternalHover(event.active ? event : undefined);
    });
  }, [chrome]);

  const byId = new Map(workspaces.map(item => [item.id, item]));
  const visibleFilter = (tab: ChatTarget) => isSpecialTab(tab) || byId.has(tab.workspaceId);
  const primaryAll = prefs.tabs.primary;
  const entries: { tab: ChatTarget; pane: ChatView }[] = (chrome ? primaryAll : prefs.tabs[view])
    .filter(visibleFilter)
    .map(tab => ({ tab, pane: chrome ? "primary" : view }));
  const tabs = entries.map(entry => entry.tab);
  const activeView: ChatView = chrome ? "primary" : view;
  const shown = prefs.panes[activeView];
  const shownAt = entries.findIndex(entry => entry.pane === activeView && sameChat(entry.tab, shown));
  const agentOf = (tab: ChatTarget) => { const workspace = byId.get(tab.workspaceId); return workspace && workspaceAgent(workspace); };
  const tabKey = (tab: ChatTarget) => tab.workspaceId + "\n" + tab.sessionId;
  const byKey = new Map(entries.map(entry => [tabKey(entry.tab), entry]));
  const showEntry = (entry: { tab: ChatTarget; pane: ChatView }) => { markNavigated(); openChat(entry.pane, entry.tab, { keep: false }); focusChat(entry.pane); };
  const closeEntry = (entry: { tab: ChatTarget; pane: ChatView }) => {
    const remaining = prefs.tabs.primary.length;
    closeChatTab(entry.pane, entry.tab);
    if (remaining <= 1 && currentWindowId() !== "main") void window.desktop?.closeCurrentWindow?.();
  };
  const detachEntry = async (entry: { tab: ChatTarget; pane: ChatView }) => {
    const payload = snapshotTabState(entry.tab);
    const readingPosition = peekReading(entry.tab);
    const remaining = prefs.tabs.primary.length;
    const result = await window.desktop?.detachTabToWindow?.({
      ...payload,
      ...(readingPosition ? { readingPosition } : {}),
      sidebarOpen: false,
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

  const dropIndexFor = (at: number): number => {
    const all = prefs.tabs[activeView];
    return at < tabs.length ? tabIndex(all, tabs[at]) : all.length;
  };
  const menu = (event: React.MouseEvent, entry: { tab: ChatTarget; pane: ChatView }, at: number) => showContextMenu(event, [
    ...entry.tab.preview ? [{ label: t('workbench.keepTabOpen'), onSelect: () => keepChatTab(entry.pane, entry.tab) }, "separator" as const] : [],
    { label: t('workbench.closeTab'), onSelect: () => closeEntry(entry) },
    { label: t('workbench.closeOtherTabs'), disabled: tabs.length <= 1, onSelect: () => closeOtherChatTabs(entry.pane, entry.tab, "others") },
    { label: t('workbench.closeTabsRight'), disabled: at >= tabs.length - 1, onSelect: () => closeOtherChatTabs(entry.pane, entry.tab, "right") },
    "separator",
    { label: t('workbench.moveTabToNewWindow'), icon: <ExternalLink size={14} />, disabled: tabs.length <= 1, onSelect: () => detachEntry(entry) },
  ], t('workbench.tabs'));
  const status = (tab: ChatTarget, session: SessionInfo | undefined): SidebarSessionState | undefined => session && sessionSidebarState(session, {
    snapshot: sameChat(tab, shown) && snapshot?.workspaceId === tab.workspaceId && snapshot.sessionId === tab.sessionId ? snapshot : undefined,
    observation: observations.get(archiveKey(tab.workspaceId, tab.sessionId)),
    selected: sameChat(tab, shown),
    scanError: states[tab.workspaceId]?.error,
    unread: states[tab.workspaceId]?.unreadSessionIds?.has(tab.sessionId),
  });
  const stripTabs: StripTab[] = entries.map(({ tab, pane }) => {
    const special = specialTabKind(tab);
    if (special) {
      const title = special === "settings" ? t('prefs.title') : t('usage.tab');
      const tooltip = special === "settings" ? t('app.settingsTitle') : t('app.usageTitle');
      return {
        key: tabKey(tab), title, tooltip, pane,
        lead: leadIconFor(undefined, special),
      };
    }
    const workspace = byId.get(tab.workspaceId), session = tab.sessionId ? states[tab.workspaceId]?.data?.sessions.find(item => item.id === tab.sessionId) : undefined;
    const label = tabLabel(tab, workspace, session), state = status(tab, session);
    const agent = agentOf(tab);
    const note = [state?.label, workspace && origin(workspace), !tab.sessionId && tab.draft && t('workbench.draftTab')].filter(Boolean).join(" · ");
    const lines = [label, note, tab.preview && t('workbench.previewTab')].filter(Boolean).join("\n");
    return {
      key: tabKey(tab), title: label, tooltip: lines, preview: tab.preview, muted: !tab.sessionId && tab.draft, pane,
      lead: agent && <img className="chat-tab-agent" data-agent={agent} src={agentMarks[agent]} alt="" aria-hidden="true" {...tip(cliName(agent))} draggable={false} />,
      status: state?.dot && <span className={`session-status-dot state-${state.dot}${state.dot === "background" && state.unread ? " state-unread" : ""}`} aria-hidden="true" />,
    };
  });
  const of = (key: string, act: (entry: { tab: ChatTarget; pane: ChatView }) => void) => { const entry = byKey.get(key); if (entry) act(entry); };
  const sidebarDragPreview = () => {
    const dragged = currentChatDrag();
    if (!dragged) return undefined;
    const special = specialTabKind(dragged);
    const ws = byId.get(dragged.workspaceId);
    const sess = dragged.sessionId ? states[dragged.workspaceId]?.data?.sessions.find(item => item.id === dragged.sessionId) : undefined;
    const title = special ? (special === "settings" ? t("prefs.title") : t("usage.tab")) : (dragged.title || tabLabel(dragged, ws, sess));
    return { title, lead: leadIconFor(ws && workspaceAgent(ws), special), tabWidth: 168 };
  };

  const hoverSlot = useMemo<ChromeTabDrag["hoverSlot"]>(() => {
    if (!chrome) return undefined;
    if (externalHover?.active && typeof externalHover.clientX === "number") {
      const info = externalHover.tab;
      return {
        clientX: externalHover.clientX,
        tabWidth: externalHover.tabWidth ?? info?.tabWidth ?? 168,
        title: info?.title,
        lead: leadIconFor(info?.agent, info?.special),
      };
    }
    if (typeof titlebarHoverX === "number") {
      const preview = sidebarDragPreview();
      if (preview) return { clientX: titlebarHoverX, ...preview };
    }
    return undefined;
  }, [chrome, externalHover, titlebarHoverX]);

  const latestRef = useRef({ byKey, entries, stripTabs, prefs, agentOf, dropIndexFor });
  latestRef.current = { byKey, entries, stripTabs, prefs, agentOf, dropIndexFor };

  const chromeDrag = useMemo<ChromeTabDrag | undefined>(() => !chrome ? undefined : {
    onActivate: key => {
      const entry = latestRef.current.byKey.get(key);
      if (!entry) return;
      markNavigated();
      openChat("primary", entry.tab, { keep: true });
      focusChat("primary");
    },
    reorder: (key, toVisibleIndex) => {
      const { byKey: map, entries: currentEntries, dropIndexFor: toRaw } = latestRef.current;
      const entry = map.get(key);
      if (!entry) return;
      const fromVisible = currentEntries.indexOf(entry);
      if (fromVisible < 0 || fromVisible === toVisibleIndex) return;
      // placeChatTab inserts before the target index AFTER removing the moving tab if target > source; adjust for live swap.
      const insertAt = toVisibleIndex > fromVisible ? toRaw(toVisibleIndex) + 1 : toRaw(toVisibleIndex);
      placeChatTab(entry.tab, "primary", insertAt);
    },
    startDetached: async (key, info) => {
      const { byKey: map, entries: currentEntries, stripTabs: rendered, agentOf: agentFn } = latestRef.current;
      const entry = map.get(key);
      if (!entry) return;
      const idx = currentEntries.indexOf(entry);
      const title = rendered[idx]?.title ?? entry.tab.title;
      const snapshotPayload = snapshotTabState({ ...entry.tab, title });
      const readingPosition = peekReading(entry.tab);
      await window.desktop?.tabDragStart?.({
        tab: snapshotPayload.tab,
        sidePanel: snapshotPayload.sidePanel,
        ...(readingPosition ? { readingPosition } : {}),
        singleTab: info.singleTab,
        agent: agentFn(entry.tab),
        tabWidth: info.tabWidth,
        grabOffsetX: info.grabOffsetX,
        grabOffsetY: info.grabOffsetY,
        screenX: info.screenX,
        screenY: info.screenY,
      });
    },
    moveDetached: info => {
      void window.desktop?.tabDragMove?.(info);
    },
    endDetached: async (key, info) => {
      const entry = latestRef.current.byKey.get(key);
      const remaining = latestRef.current.prefs.tabs.primary.length;
      const result = await window.desktop?.tabDragEnd?.({
        cancel: info.cancel,
        screenX: info.screenX,
        screenY: info.screenY,
      });
      if (!entry || !result) return;
      if (result.action === "detached" || result.action === "merged") {
        closeChatTab("primary", entry.tab);
        if (remaining <= 1 && (result.action === "merged" || currentWindowId() !== "main")) {
          void window.desktop?.closeCurrentWindow?.();
        }
      } else if (result.action === "reattached" && typeof result.clientX === "number") {
        // Compute target index among the non-torn-off tabs so the tab lands right inside the reserved slot.
        const stripEl = document.querySelector<HTMLElement>(".window-tabs");
        if (stripEl) {
          const originLeft = stripEl.getBoundingClientRect().left - stripEl.scrollLeft;
          const placeholder = stripEl.querySelector<HTMLElement>(".chat-tab-placeholder");
          const placeholderSpan = placeholder ? placeholder.offsetWidth + 4 : 0;
          const visibleBoxes = [...stripEl.querySelectorAll<HTMLElement>(".chat-tab:not([data-torn-off='true'])")]
            .map(el => ({ left: originLeft + el.offsetLeft, width: el.offsetWidth }));
          const at = computeHoverSlotIndex(result.clientX, visibleBoxes, undefined, placeholderSpan);
          const others = latestRef.current.prefs.tabs.primary.filter(item => !sameChat(item, entry.tab));
          const insertAt = Math.max(0, Math.min(others.length, at));
          // Re-place at exact index (accounting for entry's current position in primary tabs).
          const curRaw = tabIndex(latestRef.current.prefs.tabs.primary, entry.tab);
          placeChatTab(entry.tab, "primary", curRaw >= 0 && insertAt >= curRaw ? insertAt + 1 : insertAt);
        }
      }
    },
    hoverSlot,
  }, [chrome, hoverSlot]);

  return <TabStrip variant={chrome ? "chrome" : "chat"} tabs={stripTabs} shown={shownAt >= 0 ? tabKey(entries[shownAt].tab) : undefined} label={t('workbench.tabs')} focused={focused}
    onShow={key => of(key, showEntry)} onKeep={key => of(key, entry => keepChatTab(entry.pane, entry.tab))} onClose={key => of(key, closeEntry)}
    onMenu={(event, key, at) => of(key, entry => menu(event, entry, at))}
    chromeDrag={chromeDrag}
    drag={{
      type: chatDragType,
      begin: (data, key) => of(key, entry => beginChatDrag(data, { ...entry.tab, title: stripTabs[entries.indexOf(entry)]?.title ?? entry.tab.title }, peekReading(entry.tab))),
      end: () => { endChatDrag(); },
      read: data => data.getData(chatDragType),
      preview: sidebarDragPreview,
      drop: (text, at) => {
        window.dispatchEvent(new Event(chatDroppedEvent));
        const payload = draggedChatPayload(text);
        if (!payload) return;
        const insertIndex = dropIndexFor(at);
        if (payload.sourceWindowId && payload.sourceWindowId !== currentWindowId()) {
          void (async () => {
            if (!payload.chat.special && payload.chat.workspaceId && payload.chat.sessionId) {
              await window.desktop?.holdTabTransfer?.(payload.chat.workspaceId, payload.chat.sessionId).catch(() => {});
            }
            if (payload.readingPosition) seedTransferredReading(payload.chat, payload.readingPosition);
            receiveTabState({ tab: { workspaceId: payload.chat.workspaceId, sessionId: payload.chat.sessionId, title: payload.chat.title, ...(payload.chat.draft ? { draft: true } : {}), ...(payload.chat.special ? { special: payload.chat.special } : {}) }, sidePanel: payload.sidePanel, insertIndex }, "primary");
            void window.desktop?.removeTabFromWindow?.(payload.sourceWindowId!, payload.chat);
          })();
          return;
        }
        placeChatTab(payload.chat, "primary", insertIndex);
      },
    }} />;
});
