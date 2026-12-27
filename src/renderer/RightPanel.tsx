import { useCallback, useMemo, useRef } from "react";
import type { ActivityKind, SessionActivity } from "../shared/activity";
import type { ChatView, MessageAttachment, Workspace } from "../shared/types";
import type { ArtifactTarget } from "./ArtifactDrawer";
import { pathBasename } from "./artifact-paths";
import { desktopState, sidePanelFor, updateSidePanel, updateSidePanelFor, useDesktopState, type SideOwner, type SidePanel, type SideTab } from "./desktop-state";
import { sessionScopeKey } from "./tabs/session-layout";
import type { OpenOptions, RightPanelApi, SideTarget } from "./right-panel-api";
import { noteOpened, revealTasks, useFeedChat } from "./side-feed";
import { openedSide, sideKeys, sideShows, toggledList, type SideOpenOptions } from "./tabs/side-layout";
import { tabTitle } from "./chat-tabs";
import { t } from "../shared/i18n";
export { RightPanel } from "./SidePanelView";

/** What the transcript and the task details ask to preview, as a side panel target. */
export const sideTargetOf = (target: ArtifactTarget): SideTarget => "path" in target ? { kind: "file", path: target.path, lines: target.lines }
  : { kind: "attachment", file: target.attachment };

const linesLabel = (lines?: { start: number; end: number }) => lines ? lines.start === lines.end ? `:${lines.start}` : `:${lines.start}-${lines.end}` : "";
/** A conversation's list tab: its 活动 or 文件. */
export const listTab = (kind: "activity" | "files", owner: SideOwner): SideTab =>
  ({ key: sideKeys.list(kind, owner), kind, title: t(kind === "activity" ? "files.activity" : "files.files"), owner });
/** A file's tab: the same from whichever conversation, by its folder and path. */
export const fileTab = (workspaceId: string, path: string, lines?: { start: number; end: number }): SideTab =>
  ({ key: sideKeys.file(workspaceId, path), kind: "file", title: pathBasename(path) + linesLabel(lines), path, ...(lines && { lines: [lines.start, lines.end] }) });
export const attachmentTab = (owner: SideOwner, file: Pick<MessageAttachment, "id" | "name">): SideTab =>
  ({ key: sideKeys.attachment(owner, file.id), kind: "attachment", title: file.name, owner, path: file.id });
/** A subagent's, background shell's, monitor's or schedule's tab, by the task column's key of it. */
export const taskTab = (owner: SideOwner, kind: SessionActivity["kind"], id: string, title: string): SideTab =>
  ({ key: sideKeys.task(kind, owner, id), kind, title, owner, path: id });
/** The folder a file tab reads through (its key names it). */
export const fileWorkspace = (tab: SideTab) => tab.key.slice("file:".length, tab.key.indexOf(":", "file:".length));

/** Opens in the side panel: a preview unless kept, or the preview setting is off (every open keeps). */
export function openSide(tab: SideTab, options: SideOpenOptions = {}, scope?: string) {
  const keep = options.keep || !desktopState().previewTabs;
  noteOpened(tab.key);
  const mutate = (panel: SidePanel) => openedSide(panel, tab, { ...options, keep });
  if (scope) updateSidePanelFor(scope, mutate);
  else updateSidePanel(mutate);
}

interface PanelOptions {
  workspace?: Workspace;
  workspaceId: string;
  sessionId: string;
  view: ChatView;
  /** The conversation's subagents, background shells and monitors. */
  items: SessionActivity[];
  /** Claude Code 2.1.310+: `items` has every subagent of the session. */
  listed: boolean;
}
/** One pane's way into the window's side panel. */
export interface PanelState {
  api: RightPanelApi;
  /** The conversation's own side panel scope key. */
  scope?: string;
  /** The conversation's own side panel state. */
  panel: SidePanel;
  /** Whether this conversation's own side panel is open. */
  shown: boolean;
  /** Nothing to forget: each conversation owns its own side panel across switches. */
  reset(): void;
}

/**
 * A pane's per-conversation side panel interface: activity, files and open documents belong strictly to
 * this conversation (`scope`). Switching tabs swaps to the other conversation's own panel automatically.
 */
export function useRightPanelState({ workspace, workspaceId, sessionId, view, items, listed }: PanelOptions): PanelState {
  const state = useDesktopState();
  // A new chat not started yet has its folder's list too (its tab's session is "" until the first message).
  const owner = useMemo(() => workspaceId ? { workspaceId, sessionId } : undefined, [workspaceId, sessionId]);
  const scope = useMemo(() => sessionScopeKey(owner), [owner]);
  const panel = sidePanelFor(state, scope);
  const title = owner ? tabTitle(state, { ...owner, title: "" }) : "";
  const fed = useMemo(() => owner && workspace?.id === owner.workspaceId ? { owner, workspace, title, items, listed } : undefined,
    [owner, workspace, title, items, listed]);
  useFeedChat(view, fed);
  const latest = useRef({ owner, workspaceId, scope });
  latest.current = { owner, workspaceId, scope };
  const open = useCallback((target: SideTarget, options: OpenOptions = {}) => {
    const { owner, workspaceId, scope } = latest.current;
    if (target.kind === "file") { if (workspaceId) openSide(fileTab(workspaceId, target.path, target.lines), options, scope); return; }
    if (!owner) return;
    if (target.kind === "attachment") openSide(attachmentTab(owner, target.file), options, scope);
    else if (target.kind === "files") openSide(listTab("files", owner), options, scope);
    else if (target.kind === "activity") openSide(listTab("activity", owner), options, scope);
    else if (target.item) openSide(taskTab(owner, target.item.kind, target.item.id, target.item.title), options, scope);
    else {
      // The card's 在侧栏打开 for a kind: the conversation's 活动 tab, at that kind.
      openSide(listTab("activity", owner), options, scope);
      if (target.group) revealTasks(owner, target.group as ActivityKind);
    }
  }, []);
  const toggleList = useCallback((kind: "activity" | "files") => {
    const { owner, scope } = latest.current;
    if (owner && scope) updateSidePanelFor(scope, panel => toggledList(panel, listTab(kind, owner)));
  }, []);
  const toggle = useCallback(() => {
    const { scope } = latest.current;
    if (scope) updateSidePanelFor(scope, panel => panel.groups.some(group => group.tabs.length) ? { ...panel, open: !panel.open } : panel);
  }, []);
  const close = useCallback(() => {
    const { scope } = latest.current;
    if (scope) updateSidePanelFor(scope, panel => panel.open ? { ...panel, open: false } : panel);
  }, []);
  const shown = panel.open;
  const activityKey = owner && sideKeys.list("activity", owner), filesKey = owner && sideKeys.list("files", owner);
  const activityShown = !!activityKey && sideShows(panel, activityKey), filesShown = !!filesKey && sideShows(panel, filesKey);
  const api = useMemo<RightPanelApi>(() => ({
    owner, open, toggleList, toggle, close, shown,
    listShown: kind => kind === "files" ? filesShown : activityShown,
  }), [owner, open, toggleList, toggle, close, shown, filesShown, activityShown]);
  return { api, scope, panel, shown, reset: useCallback(() => {}, []) };
}
