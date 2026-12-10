import { importableSshAlias, type SshConfigHost } from "../shared/ssh-config";
import type { AgentKind, ConnectionProfile } from "./desktop-state";
import { agentField, profileAgent } from "./agents";

export type SshImportStatus = "available" | "saved" | "unsupported";
export interface SshImportRow { host: SshConfigHost; status: SshImportStatus }

/** A machine is identified by host and port; an alias imported without a port
 * is the same machine as one typed by hand with that alias and no port. */
/** `agent`: the sidebar tab the machines are imported into; a host saved on the other tab is still available here. */
export function sshImportRows(hosts: SshConfigHost[], connections: ConnectionProfile[], agent: AgentKind = "claude"): SshImportRow[] {
  const saved = new Set(connections.filter(c => c.port === undefined && profileAgent(c) === agent).map(c => c.host));
  return hosts.map(host => ({
    host,
    status: !importableSshAlias(host.alias) ? "unsupported" : saved.has(host.alias) ? "saved" : "available",
  }));
}

export function filterSshImportRows(rows: SshImportRow[], query: string): SshImportRow[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return rows;
  return rows.filter(({ host }) => [host.alias, host.hostName, host.user, host.proxyJump]
    .some(value => value?.toLowerCase().includes(needle)));
}

/** New profiles keep the alias as both name and host, so OpenSSH resolves the rest. */
export function importSshConnections(chosen: Iterable<string>, rows: SshImportRow[], connections: ConnectionProfile[],
  newId: () => string = () => crypto.randomUUID(), agent: AgentKind = "claude"): ConnectionProfile[] {
  const wanted = new Set(chosen), next = [...connections];
  for (const { host, status } of rows) {
    if (status !== "available" || !wanted.has(host.alias)) continue;
    if (next.some(c => c.host === host.alias && c.port === undefined && profileAgent(c) === agent)) continue;
    next.push({ id: newId(), name: host.alias, host: host.alias, ...agentField(agent) });
  }
  return next;
}
