// The merged sidebar (Settings › Project folders › Sidebar layout, desktop-state's sidebarLayout "merged"): the three
// CLIs' machines, folders and conversations in one tree. A machine is one per address (machineKey); a folder row is a
// group of the CLIs' folders with the same machine and path (trailing slashes aside, compared as written), each CLI's
// folder (a Workspace with its `agent`) a member. Nothing here is stored: the members stay the folders they were.
import type { SessionInfo, Workspace } from "../shared/types";
import { SHOWN_CLIS, cliOf, type CliKind } from "../shared/cli-kinds";
import { machineKey } from "./workspace-machines";
import type { ConnectionProfile } from "./desktop-state";
import { compareSidebarSessions } from "./sidebar-status";

/** Claude Code, Antigravity, Codex: the order a group's members and a machine's names are taken in. */
export const cliRank = (kind: CliKind) => {
  const rank = (SHOWN_CLIS as readonly CliKind[]).indexOf(kind);
  return rank < 0 ? SHOWN_CLIS.length : rank;
};
const byCli = <T extends { agent?: Workspace["agent"] }>(items: readonly T[]) =>
  [...items].sort((a, b) => cliRank(cliOf(a)) - cliRank(cliOf(b)));
/** A folder's path as groups compare it: without trailing slashes ("/" stays), otherwise as written. */
export const folderPathKey = (cwd: string) => cwd.length > 1 ? cwd.replace(/\/+$/, "") || "/" : cwd;
/** The group a folder belongs to: its machine and path. */
export const folderGroupKey = (workspace: Pick<Workspace, "kind" | "host" | "port" | "cwd">) =>
  JSON.stringify([machineKey(workspace), folderPathKey(workspace.cwd)]);

export interface FolderGroup {
  key: string;
  /** Its folders in the CLIs' order (Claude Code, Antigravity, Codex), the same CLI's in the sidebar's order. */
  members: Workspace[];
  /** The first member: the row's name, path and data-workspace-id. */
  lead: Workspace;
}
/** `workspaces` in the sidebar's order (orderProjects): one group per machine and path, in the order of each group's
 * first folder there, so a group stands where the earliest of its folders does in the project order. */
export function folderGroups(workspaces: readonly Workspace[]): FolderGroup[] {
  const groups = new Map<string, Workspace[]>();
  for (const workspace of workspaces) {
    const key = folderGroupKey(workspace), list = groups.get(key);
    if (list) list.push(workspace);
    else groups.set(key, [workspace]);
  }
  return [...groups].map(([key, list]) => {
    const members = byCli(list);
    return { key, members, lead: members[0] };
  });
}
/** The group of `workspace` among `workspaces` (itself alone when it is not among them). */
export function groupOf(workspaces: readonly Workspace[], workspace: Workspace): FolderGroup {
  const key = folderGroupKey(workspace);
  const members = byCli(workspaces.filter(item => folderGroupKey(item) === key));
  const list = members.some(item => item.id === workspace.id) ? members : [workspace];
  return { key, members: list, lead: list[0] };
}

/** One saved machine per address, where the list first has it, named as the first CLI's (Claude Code, Antigravity,
 * Codex) saved machine names it. */
export function mergedConnections(connections: readonly ConnectionProfile[]): ConnectionProfile[] {
  const machines = new Map<string, ConnectionProfile[]>();
  for (const profile of connections) {
    const key = machineKey({ kind: "ssh", host: profile.host, port: profile.port }), list = machines.get(key);
    if (list) list.push(profile);
    else machines.set(key, [profile]);
  }
  return [...machines.values()].map(list => ({ ...list[0], name: byCli(list)[0].name }));
}

/**
 * The project order (every folder's id) after group `from` is dragged onto group `to`: `from`'s folders move together
 * to where `to` is (after it when dragged down, before it when dragged up, as moveProject moves one folder) and every
 * group's folders end up side by side. `ordered`: every folder's id in the sidebar's order; `groups`: every group, in
 * that order. Undefined when there is nothing to move.
 */
export function movedGroupOrder(ordered: readonly string[], groups: readonly FolderGroup[], from: string, to: string, edge?: "before" | "after"): string[] | undefined {
  const keys = groups.map(group => group.key);
  if (from === to || !keys.includes(from) || !keys.includes(to)) return;
  const next = keys.filter(key => key !== from);
  const at = edge ? next.indexOf(to) + (edge === "after" ? 1 : 0) : keys.indexOf(to);
  next.splice(at, 0, from);
  const byKey = new Map(groups.map(group => [group.key, group]));
  const rank = new Map(ordered.map((id, index) => [id, index]));
  const position = (workspace: Workspace) => rank.get(workspace.id) ?? Infinity;
  return next.flatMap(key => [...byKey.get(key)!.members].sort((a, b) => position(a) - position(b)).map(workspace => workspace.id));
}

/** First in sidebar time order. Preserve the first item on ties without sorting the whole folder. */
export function newestSession(sessions: readonly SessionInfo[] | undefined): SessionInfo | undefined {
  let first: SessionInfo | undefined;
  for (const item of sessions ?? []) if (!first || compareSidebarSessions(item, first) < 0) first = item;
  return first;
}

/** The member a new chat in the group starts with: the current CLI's (the one last used: desktop-state's sidebarAgent),
 * else the one whose conversation was updated last, else the first. `newest`: a member's latest conversation. */
export function draftMember(group: Pick<FolderGroup, "members" | "lead">, current: CliKind, newest: (workspace: Workspace) => SessionInfo | undefined): Workspace {
  const own = group.members.find(member => cliOf(member) === current);
  if (own) return own;
  let best: { member: Workspace; session: SessionInfo } | undefined;
  for (const member of group.members) {
    const session = newest(member);
    if (session && (!best || compareSidebarSessions(session, best.session) < 0)) best = { member, session };
  }
  return best?.member ?? group.lead;
}
/** The member the folder's "edit" opens: the current CLI's, else the first. */
export const editMember = (group: Pick<FolderGroup, "members" | "lead">, current: CliKind) =>
  group.members.find(member => cliOf(member) === current) ?? group.lead;

/** The conversations of a group's members together, newest first (compareSidebarSessions), each with its folder. */
export function groupSessions(members: readonly Workspace[], sessionsOf: (workspace: Workspace) => readonly SessionInfo[]) {
  return members.flatMap(workspace => sessionsOf(workspace).map(session => ({ workspace, session })))
    .sort((a, b) => compareSidebarSessions(a.session, b.session));
}
/** How many conversations the group lists: the most any member was set to (a group's "show more" sets them all). */
export function groupListed(members: readonly Workspace[], listed: Readonly<Record<string, number>>, initial: number) {
  return Math.max(initial, ...members.map(member => listed[member.id] ?? initial));
}
/** A group is open when any member is (opening it opens them all). */
export const groupOpen = (members: readonly Workspace[], expanded: ReadonlySet<string>) => members.some(member => expanded.has(member.id));
