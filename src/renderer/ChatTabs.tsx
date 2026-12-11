import { useEffect, useLayoutEffect, useRef, useState, type DragEvent } from "react";
import { X } from "lucide-react";
import type { ChatView, SessionInfo, SessionSnapshot, SidebarStatusObservation, Workspace } from "../shared/types";
import { cliName, t } from "../shared/i18n";
import { workspaceAgent } from "./agents";
import { mixedAgents, otherView, tabIndex, tabLabel, tabStep } from "./chat-tabs";
import { showContextMenu } from "./ContextMenu";
import {
  archiveKey, beginChatDrag, chatDragType, closeChatTab, closeOtherChatTabs, endChatDrag, focusChat, openChat, placeChatTab,
  readDraggedChat, sameChat, splitChat, useDesktopState, type ChatTarget,
} from "./desktop-state";
import { sessionSidebarState, type SidebarSessionState } from "./sidebar-status";
import { chatDroppedEvent } from "./SplitWorkspace";
import { markNavigated } from "./ssh-machines";
import { tip } from "./Tooltip";
import type { WorkspaceDiscoveryState } from "./workspace-discovery-cache";
import { agentMarks } from "./agent-marks";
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

/** Where a conversation dragged over the strip would go: before the tab under the pointer's left half. */
function dropIndex(strip: HTMLElement, x: number) {
  const tabs = [...strip.querySelectorAll<HTMLElement>(".chat-tab")];
  const at = tabs.findIndex(tab => { const box = tab.getBoundingClientRect(); return x < box.left + box.width / 2; });
  return at < 0 ? tabs.length : at;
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
export function ChatTabs({ view, workspaces, states, snapshot, origin, mac }: Props) {
  const prefs = useDesktopState();
  const observations = useObservations();
  const strip = useRef<HTMLDivElement>(null);
  const [dropAt, setDropAt] = useState<number>();
  const byId = new Map(workspaces.map(item => [item.id, item]));
  // Tabs of folders this window does not list (the demo shares the user's preferences) stay unshown.
  const all = prefs.tabs[view], tabs = all.filter(tab => byId.has(tab.workspaceId));
  const shown = prefs.panes[view];
  const shownAt = tabIndex(tabs, shown);
  const agentOf = (tab: ChatTarget) => { const workspace = byId.get(tab.workspaceId); return workspace && workspaceAgent(workspace); };
  // Claude Code and Antigravity conversations open side by side (either pane): each tab names its CLI.
  const mixed = mixedAgents(prefs, agentOf);
  // The shown tab stays in sight when the strip scrolls.
  useEffect(() => {
    const box = strip.current, tab = box?.querySelectorAll<HTMLElement>(".chat-tab")[shownAt];
    if (!box || !tab) return;
    if (tab.offsetLeft < box.scrollLeft) box.scrollLeft = tab.offsetLeft;
    else if (tab.offsetLeft + tab.offsetWidth > box.scrollLeft + box.clientWidth) box.scrollLeft = tab.offsetLeft + tab.offsetWidth - box.clientWidth;
  }, [shownAt, tabs.length]);
  // The selected tint is one block sliding from tab to tab (chat-tabs.css). It slides when another tab is shown (and
  // follows that tab's own changes for as long as the slide lasts); otherwise, as tabs resize or get new titles, it
  // jumps with them so it never trails behind.
  const indicator = useRef<HTMLSpanElement>(null);
  const placed = useRef<{ key?: string; geometry: string; slideUntil: number }>({ geometry: "", slideUntil: 0 });
  const tabKey = (tab: ChatTarget) => tab.workspaceId + "\n" + tab.sessionId;
  const shownKey = shownAt >= 0 ? tabKey(tabs[shownAt]) : undefined, tabKeys = tabs.map(tabKey).join("\t");
  useLayoutEffect(() => {
    const box = strip.current, mark = indicator.current;
    if (!box || !mark) return;
    const place = () => {
      const tab = shownAt < 0 ? undefined : box.querySelectorAll<HTMLElement>(".chat-tab")[shownAt];
      const geometry = tab?.offsetWidth ? [tab.offsetLeft, tab.offsetTop, tab.offsetWidth, tab.offsetHeight].join(" ") : "";
      const last = placed.current, now = performance.now();
      if (geometry === last.geometry && shownKey === last.key) return;
      const moved = shownKey !== last.key;
      const slide = !!geometry && !!last.geometry && (moved || now < last.slideUntil);
      placed.current = { key: shownKey, geometry, slideUntil: moved ? now + 450 : last.slideUntil };
      mark.toggleAttribute("data-slide", slide);
      mark.hidden = !geometry;
      if (!geometry) return;
      const [x, y, width, height] = geometry.split(" ");
      for (const [name, value] of [["--indicator-x", x], ["--indicator-y", y], ["--indicator-w", width], ["--indicator-h", height]])
        mark.style.setProperty(name, value + "px");
    };
    place();
    // A tab's size changes with its title, the strip's with the pane; either moves the shown tab.
    const observer = new ResizeObserver(place);
    observer.observe(box);
    for (const tab of box.querySelectorAll(".chat-tab")) observer.observe(tab);
    return () => observer.disconnect();
  }, [shownAt, shownKey, tabKeys]);
  const show = (tab: ChatTarget) => { markNavigated(); openChat(view, tab); focusChat(view); };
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
  const moveFocus = (event: React.KeyboardEvent, at: number) => {
    const to = event.key === "ArrowRight" ? at + 1 : event.key === "ArrowLeft" ? at - 1
      : event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1 : -1;
    if (to < 0 || to >= tabs.length || !["ArrowRight", "ArrowLeft", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    strip.current?.querySelectorAll<HTMLElement>(".chat-tab-main")[to]?.focus();
  };
  const dragOver = (event: DragEvent<HTMLDivElement>) => {
    if (!event.dataTransfer.types.includes(chatDragType)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    setDropAt(dropIndex(event.currentTarget, event.clientX));
  };
  const drop = (event: DragEvent<HTMLDivElement>) => {
    if (!event.dataTransfer.types.includes(chatDragType)) return;
    event.preventDefault();
    event.stopPropagation();
    const at = dropIndex(event.currentTarget, event.clientX);
    setDropAt(undefined);
    const chat = readDraggedChat(event.dataTransfer);
    window.dispatchEvent(new Event(chatDroppedEvent));
    if (chat) placeChatTab(chat, view, indexOf(at));
  };
  return (
    <div ref={strip} className="chat-tabs" role="tablist" aria-label={t('workbench.tabs')} data-focused={focused || undefined}
      onDragOver={dragOver} onDrop={drop}
      onDragLeave={event => { if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) setDropAt(undefined); }}
      onWheel={event => { if (event.deltaY && !event.deltaX) event.currentTarget.scrollLeft += event.deltaY; }}>
      <span ref={indicator} className="chat-tabs-indicator" aria-hidden="true" />
      {tabs.map((tab, at) => {
        const workspace = byId.get(tab.workspaceId), session = tab.sessionId ? states[tab.workspaceId]?.data?.sessions.find(item => item.id === tab.sessionId) : undefined;
        const label = tabLabel(tab, workspace, session), state = status(tab, session), selected = at === shownAt;
        const agent = mixed ? agentOf(tab) : undefined;
        const note = [state?.label, workspace && origin(workspace), !tab.sessionId && tab.draft && t('workbench.draftTab')].filter(Boolean).join(" · ");
        return (
          <div key={tabKey(tab)} className="chat-tab" data-shown={selected || undefined}
            data-drop={dropAt === at || undefined} draggable
            onDragStart={event => beginChatDrag(event.dataTransfer, { ...tab, title: label })}
            onDragEnd={() => { endChatDrag(); setDropAt(undefined); }}
            onMouseDown={event => { if (event.button === 1) event.preventDefault(); }}
            onAuxClick={event => { if (event.button === 1) { event.preventDefault(); closeChatTab(view, tab); } }}
            onContextMenu={event => menu(event, tab, at)}>
            <button type="button" className="chat-tab-main" role="tab" aria-selected={selected} tabIndex={selected || shownAt < 0 && !at ? 0 : -1}
              title={note ? `${label}\n${note}` : label} onClick={() => show(tab)} onKeyDown={event => moveFocus(event, at)}>
              {state?.dot && <span className={`session-status-dot state-${state.dot}${state.dot === "background" && state.unread ? " state-unread" : ""}`} aria-hidden="true" />}
              <span className={`chat-tab-title${!tab.sessionId && tab.draft ? " draft" : ""}`}>{label}</span>
            </button>
            {agent && <img className="chat-tab-agent" data-agent={agent} src={agentMarks[agent]} alt={cliName(agent)} {...tip(cliName(agent))}
              draggable={false} onClick={() => show(tab)} />}
            <button type="button" className="chat-tab-close" aria-label={t('workbench.closeTab')} title={t('workbench.closeTab')} tabIndex={-1}
              onClick={() => closeChatTab(view, tab)}><X size={13} /></button>
          </div>
        );
      })}
      {dropAt !== undefined && dropAt >= tabs.length && <span className="chat-tab-end-drop" aria-hidden="true" />}
    </div>
  );
}
