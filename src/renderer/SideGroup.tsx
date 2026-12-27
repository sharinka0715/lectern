import { Activity, useLayoutEffect, useRef, useState, type CSSProperties, type DragEvent, type ReactNode } from "react";
import { Activity as ActivityIcon, Check, Columns2, Ellipsis, File, FileCode, FileImage, FileJson, FileText, FolderOpen, PanelRightClose, Paperclip, Rows2 } from "lucide-react";
import { showContextMenu, type MenuEntry } from "./ContextMenu";
import { prefersReducedMotion } from "./content-fade";
import { updateSidePanelFor, useDesktopState, type SidePanel, type SideTab } from "./desktop-state";
import type { SessionLayoutPreference, SessionPanelMode } from "./tabs/session-layout";
import { fileKind, type FileKind } from "./file-kind";
import { feedOf, openedJustNow, useSideFeed, type ChatFeed } from "./side-feed";
import { SideContent, taskItem } from "./SideContent";
import { activityIcons } from "./ActivityList";
import { TabStrip, type StripTab } from "./tabs/TabStrip";
import { closedSide, flippedSide, keptSide, mergedSide, movedSide, ownersShown, shownSide, splitSide } from "./tabs/side-layout";
import { tabTitle } from "./chat-tabs";
import { t } from "../shared/i18n";

/** The side panel's own drag type: its tabs do not drop on the conversations' strips, nor theirs here. */
export const sideDragType = "application/x-lectern-side-tab";
let dragged: string | undefined;
const fileIcons: Record<FileKind, typeof File> = { script: FileCode, data: FileJson, doc: FileText, style: FileCode, media: FileImage, other: File };
/** What each task tab last showed (its activity's state and times): newer than that while hidden is unread. */
const seen = new Map<string, string>();
const signature = (item: ReturnType<typeof taskItem>) => item ? [item.status, item.updatedAt, item.endedAt, item.toolUses, item.schedule?.runs].join(":") : "";
/** Past the content's fade (--dur-2): the mark goes without an animationend. */
const TAB_ENTER_MS = 400;

interface Props {
  scope: string;
  panel: SidePanel;
  mode: SessionPanelMode;
  index: 0 | 1;
  style?: CSSProperties;
  /** A low panel: only the strip shows. */
  folded: boolean;
  columns: boolean;
  /** The panel can be wide enough for two groups side by side. */
  wide: boolean;
  /** The last group: its strip ends with 收起右侧栏. */
  last: boolean;
  /** The tabs whose content stays mounted (the most recently shown ones). */
  kept: ReadonlySet<string>;
}

/** A tab as its strip draws it: what it is (an icon, a task's state), its conversation when the panel holds several. */
function stripTab(tab: SideTab, panel: SidePanel, feed: ChatFeed | undefined, owners: boolean, chatTitle: string, shown: boolean): StripTab {
  let lead: ReactNode, status: ReactNode, owner: string | undefined, unread = false;
  if (tab.kind === "activity") lead = <ActivityIcon aria-hidden="true" />;
  else if (tab.kind === "files") lead = <FolderOpen aria-hidden="true" />;
  else if (tab.kind === "attachment") lead = <Paperclip aria-hidden="true" />;
  else if (tab.kind === "file") {
    const kind = fileKind(tab.path ?? tab.title), Icon = fileIcons[kind];
    lead = <Icon className="side-tab-icon" data-kind={kind} aria-hidden="true" />;
    // Two files of one name: the folder above each, after its name (VS Code's way).
    const name = tab.path?.split("/").at(-1);
    const twin = panel.groups.some(group => group.tabs.some(other => other !== tab && other.kind === "file" && other.path?.split("/").at(-1) === name));
    if (twin && tab.path?.includes("/")) owner = tab.path.split("/").at(-2);
  } else {
    const item = taskItem(feed, tab), Icon = activityIcons[tab.kind as keyof typeof activityIcons] ?? activityIcons.agent;
    // Its kind's icon first (as its group's in the activity list), its state after the title.
    lead = <Icon aria-hidden="true" />;
    status = <i className="side-tab-dot" data-state={item?.status ?? "unobserved"} aria-hidden="true" />;
    const now = signature(item);
    if (shown || !seen.has(tab.key)) seen.set(tab.key, now);
    unread = !shown && seen.get(tab.key) !== now;
  }
  if (tab.owner && owners) owner = chatTitle;
  const project = feed?.workspace.name;
  const tooltip = tab.owner ? t("files.tabTip", { title: tab.kind === "activity" ? t("files.activity") : tab.kind === "files" ? t("files.files") : tab.title,
    chat: chatTitle, project: project ?? "" }) : tab.path;
  // A list's title is the app's word for it, in the language shown now.
  const title = tab.kind === "activity" ? t("files.activity") : tab.kind === "files" ? t("files.files") : tab.title;
  return { key: tab.key, title, tooltip, preview: !!tab.preview, owner, unread, lead, status };
}

/**
 * One group of the side panel (UI v3, T03 and V02): its strip of document tabs with the group's keys at its end, then
 * the shown tab's content. The contents of recently shown tabs stay mounted, hidden (<Activity>): showing one again
 * reads nothing again and keeps its scroll. Tabs drag along the strip, to the other group, or to this group's lower
 * (or right) edge to split it off.
 */
export function SideGroupView({ scope, panel, mode, index, style, folded, columns, wide, last, kept }: Props) {
  const group = panel.groups[index]!, active = panel.active === index, two = panel.groups.length > 1;
  const state = useDesktopState(), feed = useSideFeed();
  const owners = ownersShown(panel);
  const mutate = (change: (current: SidePanel) => SidePanel) => updateSidePanelFor(scope, change);
  const tabs = group.tabs.map(tab => {
    const chat = feedOf(feed, tab.owner);
    return stripTab(tab, panel, chat, owners, tab.owner ? chat?.title || tabTitle(state, { ...tab.owner, title: "" }) || t("app.chat") : "", group.shown === tab.key && !folded);
  });
  const shown = group.tabs.find(tab => tab.key === group.shown);
  const body = useRef<HTMLDivElement>(null);
  // Another tab shown: its content fades in (side-panel.css); not when the group first shows (panel-enter has it).
  const lastShown = useRef(group.shown);
  useLayoutEffect(() => {
    const node = body.current;
    if (lastShown.current === group.shown || !node) { lastShown.current = group.shown; return; }
    lastShown.current = group.shown;
    if (prefersReducedMotion()) return;
    node.setAttribute("data-tab-enter", "");
    const timer = window.setTimeout(() => node.removeAttribute("data-tab-enter"), TAB_ENTER_MS);
    return () => { window.clearTimeout(timer); node.removeAttribute("data-tab-enter"); };
  }, [group.shown]);
  // The group used last is the active one (what opens goes there); its strip's own keys (split, more, hide) do not count.
  const activate = (event: React.SyntheticEvent) => {
    if (active || (event.target as Element).closest?.(".side-actions")) return;
    mutate(panel => panel.groups.length > 1 ? { ...panel, active: index } : panel);
  };
  const split = (key: string, direction: SidePanel["direction"]) => mutate(panel => splitSide(panel, key, direction));
  const setLayoutPref = (layout: SessionLayoutPreference) => mutate(panel => ({ ...panel, layout: layout === "auto" ? undefined : layout }));
  function tabMenu(event: React.MouseEvent, key: string) {
    const tab = group.tabs.find(item => item.key === key);
    if (!tab) return;
    const alone = !two && group.tabs.length < 2;
    const entries: (MenuEntry | false | "separator")[] = [
      !!tab.preview && { label: t("files.keepOpen"), onSelect: () => mutate(panel => keptSide(panel, key)) },
      { label: t("files.closeTab"), onSelect: () => mutate(panel => closedSide(panel, key)) },
      group.tabs.length > 1 && { label: t("files.closeOthers"), onSelect: () => mutate(panel => group.tabs.reduce((next, other) => other.key === key ? next : closedSide(next, other.key), panel)) },
      "separator",
      !two && !alone && { label: t("files.splitDown"), icon: <Rows2 size={14} />, onSelect: () => split(key, "rows") },
      !two && !alone && wide && { label: t("files.splitRight"), icon: <Columns2 size={14} />, onSelect: () => split(key, "columns") },
      two && { label: t("files.moveToOtherGroup"), onSelect: () => mutate(panel => splitSide(panel, key)) },
    ];
    showContextMenu(event, entries, tab.title);
  }
  function moreMenu(event: React.MouseEvent) {
    const entries: (MenuEntry | false | "separator")[] = [
      !!shown && !two && group.tabs.length > 1 && { label: t("files.splitDown"), icon: <Rows2 size={14} />, onSelect: () => split(shown.key, "rows") },
      !!shown && !two && group.tabs.length > 1 && wide && { label: t("files.splitRight"), icon: <Columns2 size={14} />, onSelect: () => split(shown.key, "columns") },
      !!shown && two && { label: t("files.moveToOtherGroup"), onSelect: () => mutate(panel => splitSide(panel, shown.key)) },
      two && { label: t("files.joinGroups"), onSelect: () => mutate(mergedSide) },
      two && wide && { label: t(panel.direction === "rows" ? "files.arrangeColumns" : "files.arrangeRows"), onSelect: () => mutate(flippedSide) },
      "separator",
      { label: t("files.layoutAuto"), icon: !panel.layout || panel.layout === "auto" ? <Check size={14} /> : undefined, onSelect: () => setLayoutPref("auto") },
      { label: t("files.layoutSide"), icon: panel.layout === "side" ? <Check size={14} /> : <Columns2 size={14} />, onSelect: () => setLayoutPref("side") },
      { label: t("files.layoutStack"), icon: panel.layout === "stack" ? <Check size={14} /> : <Rows2 size={14} />, onSelect: () => setLayoutPref("stack") },
    ];
    if (entries.some(Boolean)) showContextMenu(event, entries, t("files.more"));
  }
  // A side tab dragged over the content: where it would go. The lower 40% (the right 40% where two columns fit) splits
  // it off into a new group; elsewhere it moves to this group's end. A group's only tab onto itself does nothing.
  const [drop, setDrop] = useState<"bottom" | "right" | "center">();
  const dropAt = (event: DragEvent<HTMLElement>) => {
    if (!dragged || !event.dataTransfer.types.includes(sideDragType)) return undefined;
    const box = event.currentTarget.getBoundingClientRect(), own = group.tabs.some(tab => tab.key === dragged);
    const edge = !two && (event.clientY > box.top + box.height * .6 ? "bottom" : wide && event.clientX > box.left + box.width * .6 ? "right" : undefined);
    if (edge) return own && group.tabs.length < 2 ? undefined : edge;
    return own ? undefined : "center";
  };
  const dropLabel = drop === "bottom" ? t("files.newGroupBelow") : drop === "right" ? t("files.newGroupRight") : t("files.moveToOtherGroup");
  return <section className="side-group" data-active={active || undefined} data-folded={folded || undefined} style={style}
    aria-label={two ? t("files.sideGroup", { n: index + 1 }) : undefined} onPointerDownCapture={activate} onFocusCapture={activate}>
    <div className="side-tabbar">
      <TabStrip variant="doc" tabs={tabs} shown={group.shown ?? undefined} label={t("files.sideTabs")} focused={active}
        onShow={key => mutate(panel => shownSide(panel, key))} onKeep={key => mutate(panel => keptSide(panel, key))}
        onClose={key => mutate(panel => closedSide(panel, key))} onMenu={tabMenu}
        drag={{
          type: sideDragType,
          begin(data, key) { dragged = key; data.setData(sideDragType, key); data.effectAllowed = "move"; },
          end() { dragged = undefined; },
          read: data => data.getData(sideDragType) || undefined,
          drop: (key, at) => mutate(panel => movedSide(panel, key, index, at)),
        }} />
      <div className="side-actions" role="toolbar" aria-label={t("workbench.editorActions")}>
        <button type="button" className="side-action" aria-label={t("files.split")} title={t("files.splitTitle")}
          disabled={!shown || !two && group.tabs.length < 2}
          onClick={event => shown && (two ? mutate(panel => splitSide(panel, shown.key)) : split(shown.key, event.altKey && wide ? "columns" : "rows"))}>
          {columns ? <Columns2 /> : <Rows2 />}</button>
        <button type="button" className="side-action" aria-label={t("files.more")} title={t("files.more")} aria-haspopup="menu" onClick={moreMenu}><Ellipsis /></button>
        {last && <button type="button" className="side-action" aria-label={t("files.hideSidePanel")} title={`${t("files.hideSidePanel")} (Ctrl+Alt+B)`}
          onClick={() => mutate(panel => ({ ...panel, open: false }))}><PanelRightClose /></button>}
      </div>
    </div>
    <div ref={body} className="side-body"
      onDoubleClick={() => { const key = openedJustNow(); if (key && group.tabs.some(tab => tab.key === key && tab.preview)) mutate(panel => keptSide(panel, key)); }}
      onDragOver={event => { const at = dropAt(event); if (!at) return; event.preventDefault(); event.dataTransfer.dropEffect = "move"; setDrop(at); }}
      onDragLeave={event => { if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) setDrop(undefined); }}
      onDrop={event => {
        const at = dropAt(event), key = event.dataTransfer.getData(sideDragType);
        setDrop(undefined);
        if (!at || !key) return;
        event.preventDefault();
        mutate(panel => at === "center" ? movedSide(panel, key, index) : splitSide(panel, key, at === "right" ? "columns" : "rows"));
      }}>
      {group.tabs.filter(tab => tab.key === group.shown || kept.has(tab.key)).map(tab =>
        <Activity key={tab.key} mode={tab.key === group.shown ? "visible" : "hidden"}><SideContent tab={tab} group={index} scope={scope} /></Activity>)}
      {drop && <div className="split-drop over side-drop" data-edge={drop} aria-hidden="true">{dropLabel}</div>}
    </div>
  </section>;
}
