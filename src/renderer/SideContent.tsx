import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Bot, ListCollapse, MessageSquare, RefreshCw } from "lucide-react";
import type { SessionActivity } from "../shared/activity";
import type { Workspace } from "../shared/types";
import { ActivityList, findTask, useTaskGroups, type TaskOpen } from "./ActivityList";
import { Tally } from "./ActivityPanel";
import type { LineRange } from "./artifact-paths";
import { showToast } from "./ContextMenu";
import { chatTabIn, focusChat, openChat, sidePanelFor, updateSidePanelFor, useDesktopState, type SideOwner, type SideTab } from "./desktop-state";
import { FileTree } from "./FileTree";
import { FileView } from "./FileView";
import { attachmentTab, fileTab, fileWorkspace, openSide, taskTab } from "./RightPanel";
import { feedOf, useReveal, useSideFeed, type ChatFeed } from "./side-feed";
import { SubagentDetail } from "./SubagentDetail";
import { closedSide, patchedSide, sideShows, type SideOpenOptions } from "./tabs/side-layout";
import { tabTitle } from "./chat-tabs";
import type { TaskEntry } from "./task-entries";
import { TaskOutputDetail } from "./TaskOutputDetail";
import { VsCodeIcon } from "./VsCodeIcon";
import { localeTag, t } from "../shared/i18n";

/** A task tab's activity: its id is the task column's key (a subagent's may be `agent:<agent id>`). */
export function taskItem(feed: ChatFeed | undefined, tab: SideTab): SessionActivity | undefined {
  const id = tab.path ?? "";
  return feed?.items.find(item => item.id === id || !!item.taskId && id === "agent:" + item.taskId);
}
/** Shows a conversation in the pane that has its tab (the path row's first part). */
function showChat(owner: SideOwner, title: string) {
  const chat = { ...owner, title }, view = chatTabIn(chat);
  if (!view) return;
  openChat(view, chat);
  focusChat(view);
}
/** The path row's first part for a conversation's tab: its name, a click away from it. */
function ChatCrumb({ owner, title }: { owner: SideOwner; title: string }) {
  return <button type="button" title={title} onClick={() => showChat(owner, title)}><MessageSquare aria-hidden="true" /><span>{title}</span></button>;
}
/** A conversation no screen shows: its activity stopped updating (UI v3, T03). */
function StaleNote({ chat }: { chat: ChatFeed | undefined }) {
  if (!chat || chat.view) return null;
  const time = new Date(chat.at).toLocaleTimeString(localeTag(), { hour: "2-digit", minute: "2-digit", hour12: false });
  return <p className="side-note" role="status">{t("files.stale", { time })}</p>;
}
const useNow = (running: boolean) => {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [running]);
  return now;
};

const lineRange = (lines?: [number, number]): LineRange | undefined => lines && { start: lines[0], end: lines[1] };
const openFile = (workspace: Workspace, from: string, scope: string) => (path: string, lines: LineRange | undefined, how: SideOpenOptions = {}) =>
  openSide(fileTab(workspace.id, path, lines), { ...how, from }, scope);

/** A conversation's 活动 tab: its tasks by kind; each opens in a tab of its own. */
function ActivityTab({ tab, owner, chat, title, scope }: { tab: SideTab; owner: SideOwner; chat?: ChatFeed; title: string; scope: string }) {
  const panel = sidePanelFor(useDesktopState(), scope), live = !!chat?.view;
  const groups = useTaskGroups(chat, live), reveal = useReveal(owner);
  const items = chat?.items ?? [];
  const keyOf = (entry: TaskEntry) => taskTab(owner, entry.kind, entry.key, entry.title).key;
  // With two groups a list stays in sight: what it opens goes to the other group (as the explorer beside the editors).
  const open = (entry: TaskEntry, how: TaskOpen) => openSide(taskTab(owner, entry.kind, entry.key, entry.title),
    { ...how, beside: how.beside || panel.groups.length > 1, from: tab.key }, scope);
  return <div className="side-slot side-activity">
    <div className="side-crumbs"><div className="side-path"><ChatCrumb owner={owner} title={title} /><span>{t("files.activity")}</span></div>
      {items.length > 0 && <span className="side-facts"><Tally items={items} align="start" /></span>}</div>
    <StaleNote chat={chat} />
    {chat ? <ActivityList feed={chat} groups={groups} reveal={reveal} onOpen={open} shown={entry => sideShows(panel, keyOf(entry))} />
      : <p className="subagent-note">{t("activity.taskNone")}</p>}
  </div>;
}

/** A subagent's conversation, or a shell's, monitor's or schedule's command and output, read while its conversation is on a screen. */
function TaskTab({ tab, owner, chat, title, scope }: { tab: SideTab; owner: SideOwner; chat?: ChatFeed; title: string; scope: string }) {
  const prefs = useDesktopState(), live = !!chat?.view;
  const groups = useTaskGroups(chat, live), entry = findTask(groups, tab.path ?? "");
  const now = useNow(entry?.status === "running");
  const path = <ChatCrumb owner={owner} title={title} />;
  if (!chat || !entry) return <div className="side-slot">
    <div className="side-crumbs" title={tab.title}><div className="side-path">{path}<span><span>{tab.title}</span></span></div></div>
    {chat ? <p className="side-note" role="status">{t("files.taskGone")}</p> : <StaleNote chat={chat} />}
  </div>;
  const workspace = chat.workspace, view = chat.view ?? "primary", from = tab.key;
  const openArtifact = (target: { path: string; lines?: LineRange } | { attachment: { id: string; name: string } }) => "path" in target
    ? openFile(workspace, from, scope)(target.path, target.lines) : openSide(attachmentTab(owner, target.attachment), { from }, scope);
  const subagent = entry.item?.subagent && groups.agent.find(row => row.agent?.agentId === entry.item!.subagent!.id);
  return <div className="side-slot side-task" data-task-column>
    {entry.agent ? <SubagentDetail entry={entry.agent} now={now} workspace={workspace} sessionId={owner.sessionId} view={view} replyDetail={prefs.replyDetail}
      showThinkingAsText={prefs.showThinkingAsText} sizeMiB={prefs.historyPageMiB} openArtifact={openArtifact} live={live} path={path} note={<StaleNote chat={chat} />} />
      : entry.item && <TaskOutputDetail item={entry.item} now={now} workspace={workspace} sessionId={owner.sessionId} view={view} openArtifact={openArtifact}
        live={live} path={path} note={<StaleNote chat={chat} />} onOpenSubagent={subagent ? () => openSide(taskTab(owner, "agent", subagent.key, subagent.title), { from }, scope) : undefined} />}
  </div>;
}

/** A conversation's 文件 tab: its working folder as a tree; its open folders kept with the tab. */
function FilesTab({ tab, owner, workspace, title, platform, demo, vscode, scope }: { tab: SideTab; owner: SideOwner; workspace?: Workspace; title: string; platform: string; demo: boolean; vscode: boolean; scope: string }) {
  const two = sidePanelFor(useDesktopState(), scope).groups.length > 1;
  const [refresh, setRefresh] = useState(0);
  const [count, setCount] = useState<number>();
  const expanded = tab.expanded ?? [];
  const setExpanded = useCallback((paths: string[]) => updateSidePanelFor(scope, panel => patchedSide(panel, tab.key, { expanded: paths })), [scope, tab.key]);
  const openInVsCode = async () => {
    if (!workspace) return;
    try {
      await window.desktop.openArtifactInVsCode(workspace.id, ".", { kind: "directory" });
    } catch (error) {
      const msg = String(error instanceof Error ? error.message : error).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, "");
      showToast(msg, 4500);
    }
  };
  return <div className="side-slot side-files">
    <div className="side-crumbs"><div className="side-path"><ChatCrumb owner={owner} title={title} />
      <span title={workspace?.cwd}><span>{workspace?.name ?? ""}</span></span></div>
      {count !== undefined && <span className="side-facts">{t("files.itemCount", { count })}</span>}
      <span className="side-tools">
        {vscode && workspace && <button type="button" className="side-tool" disabled={demo} aria-label={t("files.openInVsCode")}
          title={t(workspace.kind === "ssh" ? "files.openInVsCodeSshHint" : "files.openInVsCode")} onClick={() => void openInVsCode()}><VsCodeIcon /></button>}
        <button type="button" className="side-tool" aria-label={t("files.refresh")} title={t("files.refresh")} onClick={() => setRefresh(value => value + 1)}><RefreshCw /></button>
        <button type="button" className="side-tool" aria-label={t("files.collapseAll")} title={t("files.collapseAll")} disabled={!expanded.length}
          onClick={() => setExpanded([])}><ListCollapse /></button>
      </span>
    </div>
    {workspace ? <FileTree workspaceId={workspace.id} local={workspace.kind === "local"} platform={platform} demo={demo} vscode={vscode} expanded={expanded} onExpanded={setExpanded} refresh={refresh} onCount={setCount}
      onOpen={(path, how) => openFile(workspace, tab.key, scope)(path, undefined, { ...how, beside: how.beside || two })} /> : <p className="side-note">{t("files.reading")}</p>}
  </div>;
}

/** One tab's content, by its kind. */
export function SideContent({ tab, scope }: { tab: SideTab; group: 0 | 1; scope: string }) {
  const feed = useSideFeed(), state = useDesktopState();
  const chat = feedOf(feed, tab.owner);
  const close = () => updateSidePanelFor(scope, panel => closedSide(panel, tab.key));
  if (tab.kind === "file") {
    const workspace = feed.workspaces.find(item => item.id === fileWorkspace(tab));
    if (!workspace || !tab.path) return <div className="side-slot"><p className="side-note">{t("files.reading")}</p></div>;
    return <FileView workspace={workspace} target={{ path: tab.path, lines: lineRange(tab.lines) }} onOpen={openFile(workspace, tab.key, scope)} onClose={close} />;
  }
  const owner = tab.owner;
  if (!owner) return null;
  const title = chat?.title || tabTitle(state, { ...owner, title: "" }) || t("app.chat");
  const workspace = chat?.workspace ?? feed.workspaces.find(item => item.id === owner.workspaceId);
  if (tab.kind === "attachment") return workspace ? <FileView workspace={workspace} sessionId={owner.sessionId} target={{ attachment: { id: tab.path ?? "", name: tab.title } }}
    owner={{ name: title, show: () => showChat(owner, title) }} onOpen={openFile(workspace, tab.key, scope)} onClose={close} /> : null;
  if (tab.kind === "files") return <FilesTab tab={tab} owner={owner} workspace={workspace} title={title} platform={feed.platform} demo={feed.demo} vscode={feed.vscode} scope={scope} />;
  if (tab.kind === "activity") return <ActivityTab tab={tab} owner={owner} chat={chat} title={title} scope={scope} />;
  return <TaskTab tab={tab} owner={owner} chat={chat} title={title} scope={scope} />;
}
