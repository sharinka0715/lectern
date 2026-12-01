import type { SessionInfo, Workspace } from "../shared/types";
import { archiveKey, type PinnedSession } from "./desktop-state";

interface LoadedSidebarSession {
  workspace: Workspace;
  session: SessionInfo;
  machineName: string;
  machineHost?: string;
}

/** The query has already been trimmed and converted to lowercase by the sidebar. */
export function matchesSidebarQuery(query: string, ...values: (string | undefined)[]) {
  return !query || values.some(value => value?.toLocaleLowerCase().includes(query));
}

/** A pin can outlive the loaded data. Return only the rows available now, in pin order. */
export function pinnedSidebarRows<Row extends LoadedSidebarSession>(
  pins: readonly PinnedSession[], loaded: readonly Row[], query = "",
): Row[] {
  const byKey = new Map(loaded.map(row => [archiveKey(row.workspace.id, row.session.id), row]));
  return pins.flatMap(({ workspaceId, sessionId }) => {
    const row = byKey.get(archiveKey(workspaceId, sessionId));
    return row && matchesSidebarQuery(query, row.machineName, row.machineHost, row.workspace.name, row.workspace.cwd, row.session.title)
      ? [row] : [];
  });
}
