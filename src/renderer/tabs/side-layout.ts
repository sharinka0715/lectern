import type { SideGroup, SideOwner, SidePanel, SideTab } from "../desktop-state";
import { planOpen } from "./preview-rule";

/**
 * The right panel's tabs (UI v3, T03), as chat-tabs.ts is for the conversations': one or two groups, each a strip
 * with one shown tab and at most one preview tab; a key in one group only. The panel opens what it is given in the
 * active group (the one last used), a preview unless asked to keep it (planOpen, VS Code's rule). Lists (a
 * conversation's activity and files) are never previews. Pure functions: the caller saves the result.
 */
export const LIST_KINDS = new Set<SideTab["kind"]>(["activity", "files"]);
/** Two groups side by side need 320 each; narrower, they show one above the other (the stored direction stays). */
export const COLUMN_MIN = 320;
export const RATIO_MIN = .2, RATIO_MAX = .8;
const EMPTY: SideGroup = { tabs: [], shown: null };

export const sameOwner = (a?: SideOwner, b?: SideOwner) => !!a && !!b && a.workspaceId === b.workspaceId && a.sessionId === b.sessionId;
/** The group holding `key`, or -1. */
export function groupOf(panel: SidePanel, key: string): number {
  return panel.groups.findIndex(group => group.tabs.some(tab => tab.key === key));
}
export function findTab(panel: SidePanel, key: string): SideTab | undefined {
  for (const group of panel.groups) for (const tab of group.tabs) if (tab.key === key) return tab;
  return undefined;
}
/** The panel with these groups: an emptied group goes (the other fills the panel), with none left the panel closes. */
function withGroups(panel: SidePanel, groups: SideGroup[], active: number = panel.active): SidePanel {
  const kept = groups.filter(group => group.tabs.length);
  if (!kept.length) return { ...panel, open: false, groups: [EMPTY], active: 0 };
  const at = kept.indexOf(groups[active]);
  return { ...panel, groups: kept.length > 1 ? [kept[0], kept[1]] : [kept[0]], active: (at < 0 ? 0 : at) as 0 | 1 };
}
const unpinned = (tab: SideTab): SideTab => { if (!tab.preview) return tab; const { preview: _preview, ...rest } = tab; return rest; };

/** The tab after `key` closes in `group`: the right neighbour, else the left one. */
function nextShown(tabs: readonly SideTab[], key: string): string | null {
  const at = tabs.findIndex(tab => tab.key === key);
  return (tabs[at + 1] ?? tabs[at - 1])?.key ?? null;
}

export interface SideOpenOptions {
  /** Open it to stay (a double click, Enter, a drop, the preview setting off); else as its group's preview tab. */
  keep?: boolean;
  /** Ctrl/⌘ + click: in the other group, split off below when there is none. */
  beside?: boolean;
  /** The tab it was opened from (a link in a file or a subagent's conversation): kept first when it is the preview
   * tab of the group the new one goes into, which would otherwise take its place (VS Code's navigation rule). */
  from?: string;
}
/**
 * Shows `tab`: where it is already open (in either group; kept when asked, its lines and title updated), else in the
 * active group, or the other one `beside`, by the preview rule. The panel opens and that group becomes active.
 */
export function openedSide(panel: SidePanel, tab: SideTab, { keep = false, beside = false, from }: SideOpenOptions = {}): SidePanel {
  if (LIST_KINDS.has(tab.kind)) keep = true;
  const there = groupOf(panel, tab.key);
  if (there >= 0) {
    const group = panel.groups[there];
    const tabs = group.tabs.map(old => old.key !== tab.key ? old : { ...(keep ? unpinned(old) : old), title: tab.title || old.title, lines: tab.lines });
    const groups = panel.groups.map((item, index) => index === there ? { tabs, shown: tab.key } : item);
    return withGroups({ ...panel, open: true }, groups, there);
  }
  const groups = [...panel.groups];
  const target = beside ? (groups.length > 1 ? 1 - panel.active : 1) : panel.active;
  if (target >= groups.length) groups.push(EMPTY);
  if (from && !beside) groups[target] = { ...groups[target], tabs: groups[target].tabs.map(old => old.key === from ? unpinned(old) : old) };
  const group = groups[target];
  const plan = planOpen({ count: group.tabs.length, shown: group.tabs.findIndex(old => old.key === group.shown),
    preview: group.tabs.findIndex(old => old.preview) }, keep);
  const tabs = [...group.tabs];
  if (plan.remove !== undefined) tabs.splice(plan.remove, 1);
  tabs.splice(plan.index, 0, plan.preview ? { ...unpinned(tab), preview: true } : unpinned(tab));
  groups[target] = { tabs, shown: tab.key };
  return withGroups({ ...panel, open: true }, groups, target);
}
/** A preview tab kept: double-clicking its title, its menu's 保持打开, Ctrl+K Enter. */
export function keptSide(panel: SidePanel, key: string): SidePanel {
  const there = groupOf(panel, key);
  if (there < 0 || !findTab(panel, key)?.preview) return panel;
  const groups = panel.groups.map((group, index) => index !== there ? group : { ...group, tabs: group.tabs.map(tab => tab.key === key ? unpinned(tab) : tab) });
  return { ...panel, groups: groups as SidePanel["groups"] };
}
/** Shows a tab that is open (a click on it): its group becomes the active one; the panel opens. */
export function shownSide(panel: SidePanel, key: string): SidePanel {
  const there = groupOf(panel, key);
  if (there < 0) return panel;
  const groups = panel.groups.map((group, index) => index === there ? { ...group, shown: key } : group);
  return { ...panel, open: true, groups: groups as SidePanel["groups"], active: there as 0 | 1 };
}
/** Closes a tab: its group shows the right neighbour (else the left one); an emptied group goes, an empty panel closes. */
export function closedSide(panel: SidePanel, key: string): SidePanel {
  const there = groupOf(panel, key);
  if (there < 0) return panel;
  const groups = panel.groups.map((group, index) => index !== there ? group
    : { tabs: group.tabs.filter(tab => tab.key !== key), shown: group.shown === key ? nextShown(group.tabs, key) : group.shown });
  return withGroups(panel, groups);
}
/** Closes the tabs of `owner`'s conversation (its last chat tab closed); file tabs belong to no conversation and stay. */
export function ownerClosed(panel: SidePanel, owner: SideOwner): SidePanel {
  if (!panel.groups.some(group => group.tabs.some(tab => sameOwner(tab.owner, owner)))) return panel;
  return withGroups(panel, panel.groups.map(group => {
    const tabs = group.tabs.filter(tab => !sameOwner(tab.owner, owner));
    let shown = group.shown;
    if (!tabs.some(tab => tab.key === shown)) {
      const at = group.tabs.findIndex(tab => tab.key === shown);
      shown = (group.tabs.slice(at + 1).find(tab => tabs.includes(tab)) ?? group.tabs.slice(0, Math.max(at, 0)).reverse().find(tab => tabs.includes(tab)))?.key ?? null;
    }
    return { tabs, shown };
  }));
}
/** Whether the tab is on screen: the panel open and its group showing it (a list button's aria-pressed). */
export function sideShows(panel: SidePanel, key: string): boolean {
  return panel.open && panel.groups.some(group => group.shown === key);
}
/**
 * A screen's 活动 or 文件 button: opens its conversation's list at the end of the active group, shows it where it is
 * (the panel opening), or closes it when it is on screen.
 */
export function toggledList(panel: SidePanel, tab: SideTab): SidePanel {
  if (sideShows(panel, tab.key)) return closedSide(panel, tab.key);
  if (groupOf(panel, tab.key) >= 0) return shownSide(panel, tab.key);
  const groups = [...panel.groups], group = groups[panel.active];
  groups[panel.active] = { tabs: [...group.tabs, unpinned(tab)], shown: tab.key };
  return withGroups({ ...panel, open: true }, groups, panel.active);
}
/**
 * Puts the tab at `index` of group `to` (0 or 1; 1 with one group splits it off) and shows it there: a drag. A moved
 * tab is kept (VS Code pins a moved editor), within its group too when its place changed.
 */
export function movedSide(panel: SidePanel, key: string, to: number, index?: number): SidePanel {
  const from = groupOf(panel, key), tab = findTab(panel, key);
  if (from < 0 || !tab) return panel;
  const groups: SideGroup[] = [...panel.groups];
  if (to >= groups.length) groups.push(EMPTY);
  const source = groups[from].tabs, i = source.findIndex(item => item.key === key);
  let at = index ?? groups[to].tabs.length;
  if (from === to && i < at) at -= 1;
  if (from === to && at === i) return shownSide(panel, key);
  groups[from] = { tabs: source.filter(item => item.key !== key), shown: groups[from].shown === key ? nextShown(source, key) : groups[from].shown };
  const list = [...groups[to].tabs];
  list.splice(Math.max(0, Math.min(at, list.length)), 0, unpinned(tab));
  groups[to] = { tabs: list, shown: key };
  return withGroups({ ...panel, open: true }, groups, to);
}
/**
 * Moves the tab to a new group (below or to the right) or, with two groups, to the other one: the split key, the
 * menu, Ctrl+\. Not a group's only tab when there is one group (it would leave the first one empty).
 */
export function splitSide(panel: SidePanel, key: string, direction?: SidePanel["direction"]): SidePanel {
  const from = groupOf(panel, key);
  if (from < 0 || panel.groups.length === 1 && panel.groups[0].tabs.length < 2) return panel;
  const moved = movedSide(panel, key, panel.groups.length > 1 ? 1 - from : 1);
  return direction && panel.groups.length === 1 ? { ...moved, direction } : moved;
}
/** One group again: the second group's tabs after the first's, all kept (更多 › 合并两组). */
export function mergedSide(panel: SidePanel): SidePanel {
  if (panel.groups.length < 2) return panel;
  const [first, second] = [panel.groups[0], panel.groups[1]!];
  return { ...panel, groups: [{ tabs: [...first.tabs, ...second.tabs.map(unpinned)], shown: panel.active === 1 ? second.shown : first.shown }], active: 0 };
}
/** The groups one above the other or side by side (更多 › 改为左右排列 / 改为上下排列). */
export const flippedSide = (panel: SidePanel): SidePanel => ({ ...panel, direction: panel.direction === "rows" ? "columns" : "rows" });
export const clampedRatio = (ratio: number) => Number.isFinite(ratio) ? Math.min(RATIO_MAX, Math.max(RATIO_MIN, ratio)) : .5;
/** Side by side only where both columns get their 320 (and the hairline); else, and in a narrow window, one above the other. */
export function shownDirection(panel: Pick<SidePanel, "direction" | "groups">, width: number): SidePanel["direction"] {
  return panel.groups.length > 1 && panel.direction === "columns" && width >= 2 * COLUMN_MIN + 1 ? "columns" : "rows";
}
/**
 * A stored or changed panel made whole: one preview tab a group (the first stays), a key in one group only (the first
 * one), a shown tab that is in its group, no empty second group, the ratio within 0.2–0.8. Unchanged returns itself.
 */
export function normalizedSide(panel: SidePanel): SidePanel {
  const seen = new Set<string>();
  let changed = false;
  const groups = panel.groups.map(group => {
    let preview = false;
    const tabs = group.tabs.flatMap(tab => {
      if (seen.has(tab.key)) { changed = true; return []; }
      seen.add(tab.key);
      if (tab.preview && (preview || LIST_KINDS.has(tab.kind))) { changed = true; return [unpinned(tab)]; }
      preview ||= !!tab.preview;
      return [tab];
    });
    const shown = tabs.some(tab => tab.key === group.shown) ? group.shown : tabs[0]?.key ?? null;
    if (shown !== group.shown) changed = true;
    return changed ? { tabs, shown } : group;
  });
  const ratio = clampedRatio(panel.ratio), active = panel.active === 1 && groups.length > 1 ? 1 : 0;
  const result = withGroups({ ...panel, ratio, active }, groups, active);
  if (!changed && ratio === panel.ratio && active === panel.active && result.groups.length === panel.groups.length && result.open === panel.open) return panel;
  return result;
}
/** Whether tabs name their conversation: only while the panel holds tabs of more than one conversation. */
export function ownersShown(panel: SidePanel): boolean {
  let first: SideOwner | undefined;
  for (const group of panel.groups) for (const tab of group.tabs) {
    if (!tab.owner) continue;
    if (!first) first = tab.owner;
    else if (!sameOwner(first, tab.owner)) return true;
  }
  return false;
}
/** The tab `delta` steps from the shown one in the active group, round (Ctrl+Tab, Ctrl+Shift+Tab in the panel). */
export function steppedSide(panel: SidePanel, delta: 1 | -1): SidePanel {
  const group = panel.groups[panel.active] ?? panel.groups[0];
  if (group.tabs.length < 2) return panel;
  const at = Math.max(0, group.tabs.findIndex(tab => tab.key === group.shown));
  return shownSide(panel, group.tabs[(at + delta + group.tabs.length) % group.tabs.length].key);
}
/**
 * A restored panel without the tabs that no longer apply: a conversation no longer open (`alive` says), a task no
 * longer in its list. A file that cannot be read stays (it says so when shown).
 */
export function restoredSide(panel: SidePanel, alive: (tab: SideTab) => boolean): SidePanel {
  if (panel.groups.every(group => group.tabs.every(alive))) return panel;
  let next = panel;
  for (const group of panel.groups) for (const tab of group.tabs) if (!alive(tab)) next = closedSide(next, tab.key);
  return next;
}

/** A conversation's part of a key (its folder and session). */
export const ownerKey = (owner: SideOwner) => `${owner.workspaceId}:${owner.sessionId}`;
/** Keys: a file by its folder and path (the same tab from whichever conversation); a conversation's lists, tasks
 * and attachments by the conversation and their own id. */
export const sideKeys = {
  file: (workspaceId: string, path: string) => `file:${workspaceId}:${path}`,
  list: (kind: "activity" | "files", owner: SideOwner) => `${kind}:${ownerKey(owner)}`,
  task: (kind: SideTab["kind"], owner: SideOwner, id: string) => `${kind}:${ownerKey(owner)}:${id}`,
  attachment: (owner: SideOwner, id: string) => `attachment:${ownerKey(owner)}:${id}`,
};
/** A tab with some of its fields changed (a file tree's open folders), nothing else. */
export function patchedSide(panel: SidePanel, key: string, patch: Partial<Pick<SideTab, "expanded" | "title" | "lines">>): SidePanel {
  const there = groupOf(panel, key);
  if (there < 0) return panel;
  const groups = panel.groups.map((group, index) => index !== there ? group : { ...group, tabs: group.tabs.map(tab => tab.key === key ? { ...tab, ...patch } : tab) });
  return { ...panel, groups: groups as SidePanel["groups"] };
}
