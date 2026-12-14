import type { ChatView, SessionInfo, Workspace } from "../shared/types";
import { t } from "../shared/i18n";
import type { AgentKind, ChatTarget, SplitEdge } from "./desktop-state";
import { applyOpen, planOpen } from "./tabs/preview-rule";

/**
 * Each pane keeps the conversations opened in it as tabs, in order; `panes[view]` is the
 * one it shows. A conversation has one tab at most, in one pane: opening it again shows
 * that tab. The secondary pane has none while the screen is not split.
 */
export interface PaneLayout {
  split: boolean;
  active: ChatView;
  panes: Record<ChatView, ChatTarget | null>;
  tabs: Record<ChatView, ChatTarget[]>;
}
export type LayoutPatch = Partial<PaneLayout>;
export const otherView = (view: ChatView): ChatView => view === "primary" ? "secondary" : "primary";
const same = (a: ChatTarget | null | undefined, b: ChatTarget | null | undefined) =>
  !!a && !!b && a.workspaceId === b.workspaceId && a.sessionId === b.sessionId;
export const tabIndex = (tabs: readonly ChatTarget[], chat: ChatTarget | null | undefined) =>
  chat ? tabs.findIndex(tab => same(tab, chat)) : -1;
/** `chat` as a kept tab, or as a preview tab. */
export function asPreview(chat: ChatTarget, preview: boolean | undefined): ChatTarget {
  if (!!chat.preview === !!preview) return chat;
  if (preview) return { ...chat, preview: true };
  const { preview: _, ...kept } = chat;
  return kept;
}
/** The newer target, keeping the known title while the newer one has none yet, and the tab's preview state (T02). */
const merged = (old: ChatTarget, chat: ChatTarget): ChatTarget => asPreview({ ...chat, title: chat.title || old.title }, old.preview);
const views = (layout: Pick<PaneLayout, "split">): ChatView[] => layout.split ? ["primary", "secondary"] : ["primary"];

/** The pane with a tab of this conversation (the secondary one only while split). */
export function tabIn(layout: Pick<PaneLayout, "split" | "tabs">, chat: ChatTarget | null): ChatView | undefined {
  return views(layout).find(view => tabIndex(layout.tabs[view], chat) >= 0);
}
/** The tabs a stored or patched layout implies: each shown conversation among its pane's tabs, none twice. */
export function normalizedTabs(layout: PaneLayout): Record<ChatView, ChatTarget[]> {
  const pane = (view: ChatView, before: readonly ChatTarget[]) => {
    if (view === "secondary" && !layout.split) return [];
    const shown = layout.panes[view], elsewhere = layout.split ? layout.panes[otherView(view)] : null;
    const list: ChatTarget[] = [];
    for (const tab of layout.tabs[view]) {
      // Not twice in a pane, not the other pane's shown one, and an earlier pane's tab wins.
      if (tabIndex(list, tab) >= 0 || same(tab, elsewhere) || !same(tab, shown) && tabIndex(before, tab) >= 0) continue;
      list.push(tab);
    }
    const at = tabIndex(list, shown);
    if (shown && at < 0) list.push(shown);
    else if (shown && list[at] !== shown) list[at] = merged(list[at], shown);
    // One preview tab per pane, as VS Code has one per editor group: any other one stays.
    let preview = false;
    for (const [i, tab] of list.entries()) if (tab.preview) { if (preview) list[i] = asPreview(tab, false); preview = true; }
    return list;
  };
  const primary = pane("primary", []), secondary = pane("secondary", primary);
  const unchanged = (view: ChatView, list: ChatTarget[]) =>
    list.length === layout.tabs[view].length && list.every((tab, i) => tab === layout.tabs[view][i]);
  return unchanged("primary", primary) && unchanged("secondary", secondary) ? layout.tabs : { primary, secondary };
}

/**
 * Shows `chat` in `view`: its tab there (kept now when `keep`, else as it was), or a new one right of the shown tab
 * (tabs/preview-rule.ts). Not `keep`: the new tab is the pane's preview tab, replacing the one there (T02).
 */
export function openedTab(layout: PaneLayout, view: ChatView, chat: ChatTarget, { keep = true }: { keep?: boolean } = {}): LayoutPatch {
  const list = layout.tabs[view], at = tabIndex(list, chat);
  let tabs: ChatTarget[];
  if (at >= 0) tabs = list.map((tab, i) => i === at ? asPreview(merged(tab, chat), !keep && tab.preview) : tab);
  else {
    const plan = planOpen({ count: list.length, shown: tabIndex(list, layout.panes[view]), preview: list.findIndex(tab => tab.preview) }, keep);
    tabs = applyOpen(list, plan, asPreview(chat, plan.preview));
  }
  const shown = tabs[tabIndex(tabs, chat)];
  return { panes: { ...layout.panes, [view]: shown }, tabs: { ...layout.tabs, [view]: tabs } };
}
/** The preview tab of `chat` in `view` kept (a double click on its title, Keep Open, worked in); undefined: no change. */
export function keptTab(layout: PaneLayout, view: ChatView, chat: ChatTarget): LayoutPatch | undefined {
  const list = layout.tabs[view], at = tabIndex(list, chat);
  if (at < 0 || !list[at].preview) return undefined;
  const tabs = list.map((tab, i) => i === at ? asPreview(tab, false) : tab);
  return { tabs: { ...layout.tabs, [view]: tabs }, panes: { ...layout.panes, [view]: same(layout.panes[view], chat) ? tabs[at] : layout.panes[view] } };
}
/**
 * What the pane shows instead of its shown tab, in that tab: a new session id after /clear, a
 * started draft, a folder's newest conversation. When the pane has a tab of it already, that
 * tab is shown and the replaced one goes. Null closes the shown tab.
 */
export function replacedTab(layout: PaneLayout, view: ChatView, chat: ChatTarget | null): LayoutPatch {
  const list = layout.tabs[view], current = tabIndex(list, layout.panes[view]);
  if (!chat) return current >= 0 ? closedTab(layout, view, list[current], { keepPane: true })
    : { panes: { ...layout.panes, [view]: null } };
  const at = tabIndex(list, chat);
  let tabs: ChatTarget[];
  if (at >= 0) tabs = list.flatMap((tab, i) => i === at ? [merged(tab, chat)] : i === current ? [] : [tab]);
  // In place: the tab stays a preview tab or a kept one (the callers keep it when that comes of working in it).
  else if (current >= 0) tabs = list.map((tab, i) => i === current ? asPreview(chat, tab.preview) : tab);
  else tabs = [...list, chat];
  return { panes: { ...layout.panes, [view]: tabs[tabIndex(tabs, chat)] }, tabs: { ...layout.tabs, [view]: tabs } };
}
/**
 * Closes the tab of `chat` in `view`: its right neighbour (else left) shows if it was shown.
 * The last tab of a split pane closes the pane, unless `keepPane`.
 */
export function closedTab(layout: PaneLayout, view: ChatView, chat: ChatTarget, { keepPane = false } = {}): LayoutPatch {
  const list = layout.tabs[view], at = tabIndex(list, chat);
  if (at < 0) return {};
  const tabs = list.filter((_, i) => i !== at);
  if (!tabs.length && layout.split && !keepPane) return closedPane(layout, view);
  const shown = same(layout.panes[view], chat) ? tabs[at] ?? tabs[at - 1] ?? null : layout.panes[view];
  return { panes: { ...layout.panes, [view]: shown }, tabs: { ...layout.tabs, [view]: tabs } };
}
/** Closes the tabs of `view` but `keep`'s ("关闭其他"), or the ones right of it ("关闭右侧"). */
export function closedOtherTabs(layout: PaneLayout, view: ChatView, keep: ChatTarget, which: "others" | "right"): LayoutPatch {
  const list = layout.tabs[view], at = tabIndex(list, keep);
  if (at < 0) return {};
  const tabs = which === "others" ? [list[at]] : list.slice(0, at + 1);
  const shown = tabIndex(tabs, layout.panes[view]) >= 0 ? layout.panes[view] : list[at];
  return { panes: { ...layout.panes, [view]: shown }, tabs: { ...layout.tabs, [view]: tabs } };
}
/** Closes a split pane with its tabs; the other one stays alone, as the primary pane. */
export function closedPane(layout: PaneLayout, view: ChatView): LayoutPatch {
  const kept = otherView(view);
  return { split: false, active: "primary", panes: { primary: layout.panes[kept], secondary: null },
    tabs: { primary: layout.tabs[kept], secondary: [] } };
}

/**
 * Puts the tab of `chat` at `index` of `view` and shows it there (a drag onto a tab strip), moved
 * from wherever it was; a split pane left without tabs closes. Without `index`, a tab already in
 * `view` stays where it is and one from elsewhere goes right of the shown tab.
 */
export function placedTab(layout: PaneLayout, chat: ChatTarget, view: ChatView, index?: number): LayoutPatch {
  const from = tabIn(layout, chat);
  if (from === view && index === undefined) return { ...openedTab(layout, view, chat), active: view };
  const tabs = { ...layout.tabs }, panes = { ...layout.panes };
  // A moved tab always stays, as in VS Code (appendix E).
  let moved = asPreview(chat, false), at = index;
  if (from) {
    const i = tabIndex(tabs[from], chat);
    moved = asPreview(merged(tabs[from][i], chat), false);
    tabs[from] = tabs[from].filter((_, j) => j !== i);
    if (from === view && at !== undefined && i < at) at -= 1;
    if (from !== view && same(panes[from], chat)) panes[from] = tabs[from][i] ?? tabs[from][i - 1] ?? null;
  }
  const list = [...tabs[view]];
  const position = at === undefined ? (tabIndex(list, panes[view]) + 1 || list.length) : Math.max(0, Math.min(at, list.length));
  list.splice(position, 0, moved);
  tabs[view] = list;
  panes[view] = moved;
  const placed: PaneLayout = { ...layout, tabs, panes, active: view };
  if (from && from !== view && !tabs[from].length && layout.split) return closedPane(placed, from);
  return { tabs, panes, active: view };
}
/**
 * Opens `chat` beside: while split, as a tab of the pane at `edge`; otherwise in a new pane there,
 * its tab moving out of the shown pane (not its only tab). A conversation a pane shows gets the focus.
 */
export function splitLayout(layout: PaneLayout, chat: ChatTarget | null, edge: SplitEdge): LayoutPatch {
  const first = edge === "left" || edge === "top";
  const shown = chat && views(layout).find(view => same(layout.panes[view], chat));
  if (layout.split) return shown ? { active: shown } : chat ? placedTab(layout, chat, first ? "primary" : "secondary") : {};
  const list = layout.tabs.primary, at = tabIndex(list, chat);
  if (shown && list.length <= 1) return { active: "primary" };
  const rest = at >= 0 ? list.filter((_, i) => i !== at) : list;
  const kept = shown ? rest[at] ?? rest[at - 1] ?? null : layout.panes.primary;
  const fresh = chat ? [asPreview(at >= 0 ? merged(list[at], chat) : chat, false)] : [];
  return {
    split: true, active: first ? "primary" : "secondary",
    panes: first ? { primary: fresh[0] ?? null, secondary: kept } : { primary: kept, secondary: fresh[0] ?? null },
    tabs: first ? { primary: fresh, secondary: rest } : { primary: rest, secondary: fresh },
  };
}
/** What dropping a dragged conversation on an edge of the workspace does. */
export type ChatDropPlan =
  | { kind: "split" }
  | { kind: "open"; view: ChatView }
  | { kind: "merge"; view: ChatView }
  | { kind: "none" };
/**
 * One pane: any conversation but its only tab splits the screen. Two: a conversation goes to the
 * pane on that side as its shown tab, moving from the other pane if it was there; that pane closes
 * when it was its only tab ("merge"). Dropping a pane's shown conversation on its side does nothing.
 */
export function planChatDrop(layout: PaneLayout, chat: ChatTarget | null, edge: SplitEdge): ChatDropPlan {
  if (!layout.split) return chat && same(layout.panes.primary, chat) && layout.tabs.primary.length <= 1 ? { kind: "none" } : { kind: "split" };
  const side: ChatView = edge === "left" || edge === "top" ? "primary" : "secondary", other = otherView(side);
  if (chat && same(chat, layout.panes[side])) return { kind: "none" };
  if (chat && tabIndex(layout.tabs[other], chat) >= 0 && layout.tabs[other].length <= 1) return { kind: "merge", view: side };
  return { kind: "open", view: side };
}

/**
 * The tabs (and shown conversations) named as their folders list them now, `titleOf` (undefined: not listed, the name
 * stays); undefined when none changes. Kept with the layout, the names show after a restart until the folders are
 * read again, where an unnamed tab said 「新对话」 meanwhile (tabLabel, tabTitle).
 */
export function retitledTabs(layout: Pick<PaneLayout, "panes" | "tabs">, titleOf: (chat: ChatTarget) => string | undefined): LayoutPatch | undefined {
  let changed = false;
  const named = (chat: ChatTarget): ChatTarget => {
    const title = chat.sessionId ? titleOf(chat) : undefined;
    if (!title || title === chat.title) return chat;
    changed = true;
    return { ...chat, title };
  };
  const tabs = { primary: layout.tabs.primary.map(named), secondary: layout.tabs.secondary.map(named) };
  const panes = { primary: layout.panes.primary && named(layout.panes.primary), secondary: layout.panes.secondary && named(layout.panes.secondary) };
  return changed ? { panes, tabs } : undefined;
}
/** The name the tab of `chat` was last given (retitledTabs; "" for none), for the title bar and the breadcrumbs while
 * its folder has not been read. */
export function tabTitle(layout: Pick<PaneLayout, "tabs">, chat: ChatTarget | null | undefined): string {
  for (const list of [layout.tabs.primary, layout.tabs.secondary]) {
    const at = tabIndex(list, chat);
    if (at >= 0 && list[at].title) return list[at].title;
  }
  return "";
}
/** The tab's name: the conversation's title as the sidebar has it, else the one it was last given. */
export function tabLabel(tab: ChatTarget, workspace: Workspace | undefined, session: SessionInfo | undefined) {
  if (tab.sessionId) return session?.title || tab.title || t('app.newChat');
  // A new chat names its folder: two folders' new chats are told apart.
  return tab.draft ? (workspace ? t('workbench.draftTabIn', { folder: workspace.name }) : t('app.newChat')) : workspace?.name || tab.title || t('app.chat');
}

/**
 * Whether the window's tabs (both panes) hold conversations of both CLIs, Claude Code and Antigravity CLI: then
 * each tab shows its CLI's mark. `agentOf` is a tab's CLI (its folder's), none for a folder this window does not list.
 */
export function mixedAgents(layout: Pick<PaneLayout, "split" | "tabs">, agentOf: (tab: ChatTarget) => AgentKind | undefined) {
  const kinds = new Set<AgentKind>();
  for (const view of views(layout)) for (const tab of layout.tabs[view]) {
    const kind = agentOf(tab);
    if (kind) kinds.add(kind);
  }
  return kinds.size > 1;
}

/** Ctrl+Tab / Ctrl+PageDown (⌘⇧] on macOS) shows the next tab, with Shift / PageUp (⌘⇧[) the previous one. */
export function tabStep(event: Pick<KeyboardEvent, "key" | "code" | "ctrlKey" | "metaKey" | "shiftKey" | "altKey" | "target">, mac: boolean): 1 | -1 | 0 {
  if (event.altKey || typeof Element !== "undefined" && event.target instanceof Element && event.target.closest(".xterm")) return 0;
  if (event.ctrlKey && !event.metaKey) {
    if (event.key === "Tab") return event.shiftKey ? -1 : 1;
    if (!event.shiftKey && event.key === "PageDown") return 1;
    if (!event.shiftKey && event.key === "PageUp") return -1;
  }
  if (mac && event.metaKey && event.shiftKey && !event.ctrlKey) {
    if (event.code === "BracketRight") return 1;
    if (event.code === "BracketLeft") return -1;
  }
  return 0;
}
