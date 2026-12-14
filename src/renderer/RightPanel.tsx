import { useCallback, useMemo, useRef, useState } from "react";
import type { ActivityKind, SessionActivity } from "../shared/activity";
import type { ChatView, Workspace } from "../shared/types";
import { ArtifactDrawer, type ArtifactTarget } from "./ArtifactDrawer";
import { useDesktopState } from "./desktop-state";
import type { RightPanelApi, SideTarget } from "./right-panel-api";
import { TaskColumn } from "./TaskColumn";

/** A side panel target as the file preview takes it. */
const previewOf = (target: SideTarget): ArtifactTarget | undefined => target.kind === "file" ? { path: target.path, lines: target.lines }
  : target.kind === "attachment" ? { attachment: target.file } : target.kind === "files" ? { path: target.folder ?? "." } : undefined;

/** What the transcript and the task details ask to preview, as a side panel target. */
export const sideTargetOf = (target: ArtifactTarget): SideTarget => "path" in target ? { kind: "file", path: target.path, lines: target.lines }
  : { kind: "attachment", file: target.attachment };

interface PanelOptions {
  workspaceId: string;
  sessionId: string;
  /** The conversation's subagents, background shells and monitors (the task column's entries). */
  items: SessionActivity[];
  /** The floating activity card: whether it is shown, and opening or closing it (the 「活动」 button, for now). */
  activity: { shown: boolean; choose(open: boolean): void };
}
/** One pane's side panel: what it shows and how it opens (RightPanelApi), with what the pane itself needs. */
export interface PanelState {
  api: RightPanelApi;
  /** A file or folder preview, or the task column, is shown beside the conversation. */
  shown: boolean;
  /** Forgets the file preview (the pane switching conversation, or 「返回对话」). */
  reset(): void;
  /** For RightPanel. */
  preview?: { trail: ArtifactTarget[] };
  tasks?: { key?: string; kind?: ActivityKind; focus: number };
  select(key: string): void;
  closeTasks(): void;
  closePreview(): void;
  back(): void;
}

/**
 * The side panel of a pane (UI v3 T01, D-0: the file preview and the task column as they were, moved out of App.tsx; B
 * turns it into the window's side panel with tabs). `open`'s `keep` and `beside` are not used yet.
 */
export function useRightPanelState({ workspaceId, sessionId, items, activity }: PanelOptions): PanelState {
  const [artifact, setArtifact] = useState<{ workspaceId: string; sessionId: string; trail: ArtifactTarget[] }>();
  const opener = useRef<HTMLElement | null>(null);
  const drawer = artifact?.workspaceId === workspaceId && artifact.sessionId === sessionId ? artifact : undefined;
  const scope = JSON.stringify([workspaceId, sessionId]);
  // The task column of this chat: which subagent, shell or monitor it shows, the kind the card
  // asked for without naming one, and a counter that focuses it.
  const [taskColumn, setTaskColumn] = useState<{ scope: string; key?: string; kind?: ActivityKind; focus: number }>();
  const taskShown = taskColumn?.scope === scope && sessionId ? taskColumn : undefined;
  const latest = useRef({ workspaceId, sessionId, items, activity, scope, drawer: !!drawer });
  latest.current = { workspaceId, sessionId, items, activity, scope, drawer: !!drawer };
  const openArtifact = useCallback((target: ArtifactTarget) => {
    const { workspaceId, sessionId, drawer } = latest.current;
    if (!drawer && document.activeElement instanceof HTMLElement) opener.current = document.activeElement;
    setArtifact(previous => {
      const trail = previous?.workspaceId === workspaceId && previous.sessionId === sessionId ? previous.trail : [];
      const last = trail.at(-1);
      // The file already shown: a citation moves it to those lines, otherwise nothing changes.
      if (last && 'path' in last && 'path' in target && last.path === target.path) {
        return target.lines && JSON.stringify(target.lines) !== JSON.stringify(last.lines) ? { workspaceId, sessionId, trail: [...trail.slice(0, -1), target] } : previous;
      }
      if (last && 'attachment' in last && 'attachment' in target && last.attachment.id === target.attachment.id) return previous;
      return { workspaceId, sessionId, trail: [...trail, target] };
    });
  }, []);
  const openTask = useCallback((item?: SessionActivity, kind?: ActivityKind) => {
    const { scope, items } = latest.current;
    setTaskColumn(previous => {
      const same = previous?.scope === scope;
      // A kind without an entry keeps the one shown when it is of that kind.
      const keep = same && previous.key && (!kind || items.find(entry => entry.id === previous.key)?.kind === kind || kind === 'agent' && previous.key.startsWith('agent:'));
      return { scope, focus: (previous?.focus ?? 0) + 1, kind: item?.kind ?? kind, key: item?.id ?? (keep ? previous.key : undefined) };
    });
  }, []);
  const closePreview = useCallback(() => {
    setArtifact(undefined);
    if (opener.current?.isConnected) opener.current.focus({ preventScroll: true });
  }, []);
  const reset = useCallback(() => setArtifact(undefined), []);
  const close = useCallback(() => { setArtifact(undefined); setTaskColumn(undefined); }, []);
  const open = useCallback((target: SideTarget) => {
    if (target.kind === "task") openTask(target.item, target.group);
    else if (target.kind === "activity") latest.current.activity.choose(true);
    else { const preview = previewOf(target); if (preview) openArtifact(preview); }
  }, [openTask, openArtifact]);
  const toggleList = useCallback((kind: "activity" | "files") => {
    const { drawer, activity } = latest.current;
    if (kind === "activity") activity.choose(!activity.shown);
    else if (drawer) closePreview();
    else openArtifact({ path: "." });
  }, [closePreview, openArtifact]);
  const filesShown = !!drawer, activityShown = activity.shown, shown = !!drawer || !!taskShown;
  const owner = useMemo(() => workspaceId && sessionId ? { workspaceId, sessionId } : undefined, [workspaceId, sessionId]);
  const api = useMemo<RightPanelApi>(() => ({
    owner, open, toggleList, close, shown,
    listShown: kind => kind === "files" ? filesShown : activityShown,
    toggle: () => { if (shown) close(); else open({ kind: "files" }); },
  }), [owner, open, toggleList, close, shown, filesShown, activityShown]);
  return {
    api, shown, reset, closePreview,
    preview: drawer && { trail: drawer.trail },
    tasks: taskShown,
    select: useCallback((key: string) => setTaskColumn(previous => previous && { ...previous, key }), []),
    closeTasks: useCallback(() => setTaskColumn(undefined), []),
    back: useCallback(() => setArtifact(previous => previous && previous.trail.length > 1 ? { ...previous, trail: previous.trail.slice(0, -1) } : previous), []),
  };
}

/** What a pane shows beside its conversation: the task column, then the file preview (the activity card floats inside
 * the conversation). */
export function RightPanel({ panel, workspace, sessionId, view, items, listed }: {
  panel: PanelState;
  workspace?: Workspace;
  sessionId: string;
  view: ChatView;
  items: SessionActivity[];
  /** Claude Code 2.1.310+: `items` has every subagent of the session. */
  listed: boolean;
}) {
  const prefs = useDesktopState();
  const { tasks, preview } = panel;
  const scope = JSON.stringify([workspace?.id ?? "", sessionId]);
  const openArtifact = (target: ArtifactTarget) => panel.api.open(sideTargetOf(target));
  return <>
    {tasks && workspace && <TaskColumn key={scope} workspace={workspace} sessionId={sessionId} view={view} items={items} listed={listed}
      selected={tasks.key} kind={tasks.kind} focusToken={tasks.focus} replyDetail={prefs.replyDetail} showThinkingAsText={prefs.showThinkingAsText}
      sizeMiB={prefs.historyPageMiB} openArtifact={openArtifact} onSelect={panel.select} onClose={panel.closeTasks} />}
    {/* Each split pane keeps its own file panel beside its chat (the activity card floats inside it). */}
    {preview && workspace && <ArtifactDrawer key={JSON.stringify([workspace.id, sessionId, preview.trail.length, preview.trail.at(-1)])}
      workspace={workspace} sessionId={sessionId} target={preview.trail.at(-1)!} canGoBack={preview.trail.length > 1}
      onClose={panel.closePreview} onOpen={(path, lines) => panel.api.open({ kind: "file", path, lines })} onBack={panel.back} />}
  </>;
}
