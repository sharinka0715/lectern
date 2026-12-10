// What the command center's quick pick lists (CommandCenter.tsx): conversations (recent first), folders and
// actions, narrowed by what is typed. Every word typed must appear (in any order, any case) in a row's title,
// folder, machine, CLI or path; a leading ">" lists actions only, as VS Code's command palette does.
import type { ComponentType } from "react";
import type { SessionInfo, Workspace } from "../shared/types";
import type { WorkspaceDiscoveryState } from "./workspace-discovery-cache";
import { agentLabel, workspaceAgent } from "./agents";
import { t } from "../shared/i18n";

export interface PickAction {
  kind: "action";
  key: string;
  label: string;
  /** A shortcut or the current state, dimmed at the right. */
  hint?: string;
  icon?: ComponentType<{ size?: number }>;
  /** An image instead of the icon (a CLI's mark). */
  image?: string;
  run(): void;
}
export interface PickChat { kind: "chat"; key: string; workspace: Workspace; session: SessionInfo; label: string; detail: string; updated: number }
export interface PickFolder { kind: "folder"; key: string; workspace: Workspace; label: string; detail: string }
export type PickItem = PickAction | PickChat | PickFolder;
export interface PickGroup { id: "chats" | "folders" | "actions"; items: PickItem[] }

export interface PickSources {
  /** In the sidebar's order. */
  workspaces: Workspace[];
  states: Record<string, WorkspaceDiscoveryState>;
  machine(workspace: Workspace): string;
  /** Archived conversations stay out unless they still run. */
  archived(workspaceId: string, sessionId: string): boolean;
  actions: PickAction[];
}

export const searchTerms = (query: string) => query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
const matches = (terms: string[], ...texts: (string | undefined)[]) => {
  const text = texts.filter(Boolean).join("\n").toLocaleLowerCase();
  return terms.every(term => text.includes(term));
};

/** With nothing typed: this many recent conversations and folders; when searching, more. */
const browse = { chats: 10, folders: 8 }, search = { chats: 40, folders: 20 };

export function pickGroups(query: string, sources: PickSources): PickGroup[] {
  const actionsOnly = query.trimStart().startsWith(">");
  const terms = searchTerms(actionsOnly ? query.trimStart().slice(1) : query);
  const limit = terms.length ? search : browse;
  const actions = sources.actions.filter(action => matches(terms, action.label, action.hint));
  if (actionsOnly) return actions.length ? [{ id: "actions", items: actions }] : [];
  const chats: PickChat[] = [];
  for (const workspace of sources.workspaces) {
    const machine = sources.machine(workspace), cli = agentLabel(workspaceAgent(workspace));
    for (const session of sources.states[workspace.id]?.data?.sessions ?? []) {
      if (!session.paneId && sources.archived(workspace.id, session.id)) continue;
      const label = session.title || t('app.newChat');
      if (!matches(terms, label, workspace.name, machine, cli)) continue;
      chats.push({ kind: "chat", key: `chat:${workspace.id}\n${session.id}`, workspace, session, label,
        detail: `${workspace.name} · ${machine}`, updated: Date.parse(session.updatedAt ?? "") || 0 });
    }
  }
  chats.sort((a, b) => b.updated - a.updated);
  const folders: PickFolder[] = sources.workspaces
    .filter(workspace => matches(terms, workspace.name, sources.machine(workspace), workspace.cwd, agentLabel(workspaceAgent(workspace))))
    .map(workspace => ({ kind: "folder", key: `folder:${workspace.id}`, workspace, label: workspace.name,
      detail: `${sources.machine(workspace)} · ${workspace.cwd}` }));
  return ([
    { id: "chats", items: chats.slice(0, limit.chats) },
    { id: "folders", items: folders.slice(0, limit.folders) },
    { id: "actions", items: actions },
  ] satisfies PickGroup[]).filter(group => group.items.length);
}

/** The label split where the typed words occur, for highlighting. */
export function highlighted(label: string, query: string): { text: string; hit: boolean }[] {
  const terms = searchTerms(query.trimStart().replace(/^>/, ""));
  if (!terms.length) return [{ text: label, hit: false }];
  const lower = label.toLocaleLowerCase(), hits = new Array<boolean>(label.length).fill(false);
  for (const term of terms) {
    for (let at = lower.indexOf(term); at >= 0; at = lower.indexOf(term, at + term.length)) hits.fill(true, at, at + term.length);
  }
  const parts: { text: string; hit: boolean }[] = [];
  for (let i = 0; i < label.length; i++) {
    const last = parts.at(-1);
    if (last && last.hit === hits[i]) last.text += label[i];
    else parts.push({ text: label[i], hit: hits[i] });
  }
  return parts;
}
