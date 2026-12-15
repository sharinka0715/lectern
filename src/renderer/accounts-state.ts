// The window's copy of the accounts state (shared/accounts.ts): fetched once, then pushed by the main process on every
// change (lectern:accounts). The machines the screens list, with the names the sidebar gives them.
import { useEffect, useSyncExternalStore } from "react";
import type { AccountCli, AccountRecord, AccountsState, MachineCliAccounts } from "../shared/accounts";
import type { Workspace, WorkspaceEndpoint } from "../shared/types";
import { sshOnly } from "../shared/supported-targets";
import { t } from "../shared/i18n";
import type { ConnectionProfile } from "./desktop-state";
import { machineConnection, sshMachines } from "./ssh-machines";
import { machineKey } from "./workspace-machines";

const EMPTY: AccountsState = { accounts: [], machines: [], keychainGranted: [] };
let state: AccountsState = EMPTY;
let started = false;
const listeners = new Set<() => void>();
function changed() { listeners.forEach(listener => listener()); }

/** Take a newer state (an IPC call's answer; pushes come in through the subscription). */
export function setAccountsState(next: AccountsState | undefined) {
  if (!next || next === state) return;
  state = next;
  changed();
}
function start() {
  if (started || !window.desktop?.accountsState) return;
  started = true;
  window.desktop.onAccountsChanged(setAccountsState);
  void window.desktop.accountsState().then(setAccountsState, () => {});
}
export function useAccounts(): AccountsState {
  start();
  return useSyncExternalStore(listener => { listeners.add(listener); return () => { listeners.delete(listener); }; }, () => state);
}
export const accountsState = () => state;

export const accountOf = (from: AccountsState, key: string | undefined): AccountRecord | undefined =>
  key === undefined ? undefined : from.accounts.find(account => account.key === key);
export const machineCli = (from: AccountsState, machine: string, cli: AccountCli): MachineCliAccounts | undefined =>
  from.machines.find(entry => entry.key === machine)?.clis[cli];

/** A machine the account screens list. */
export interface AccountMachine { key: string; name: string; endpoint: WorkspaceEndpoint; local: boolean }

/** This computer (not on Windows), every SSH machine of the sidebar, and machines only the accounts state knows. */
export function accountMachines(platform: string, connections: ConnectionProfile[], workspaces: Workspace[], known: AccountsState = state): AccountMachine[] {
  const machines: AccountMachine[] = [
    ...sshOnly(platform) ? [] : [{ key: "local", name: t('accounts.local'), endpoint: { kind: "local" as const }, local: true }],
    ...sshMachines(connections, workspaces).map(machine => {
      const endpoint: WorkspaceEndpoint = { kind: "ssh", host: machine.host, ...(machine.port && { port: machine.port }) };
      return { key: machineKey(endpoint), name: machine.name, endpoint, local: false };
    }),
  ];
  for (const entry of known.machines) if (!machines.some(machine => machine.key === entry.key) && entry.endpoint.kind === "ssh" && entry.endpoint.host)
    machines.push({ key: entry.key, name: `${entry.endpoint.host}${entry.endpoint.port ? `:${entry.endpoint.port}` : ""}`, endpoint: entry.endpoint, local: false });
  rememberMachineNames(machines);
  return machines;
}
/** Reachable now: this computer, or an SSH machine whose last check succeeded. */
export const machineReachable = (machine: AccountMachine) => machine.local || machineConnection(machine.key)?.state === "ok";

/** Check the reachable machines (Settings → Accounts opening, its refresh). */
export async function refreshMachines(machines: AccountMachine[], clis?: AccountCli[]): Promise<void> {
  const reachable = machines.filter(machineReachable).map(machine => machine.endpoint);
  if (reachable.length) setAccountsState(await window.desktop.refreshAccounts(reachable, clis));
}

/** Machine names by key, as the screens last listed them (a reading's source names its machine). */
const names = new Map<string, string>();
export function rememberMachineNames(machines: readonly AccountMachine[]) { for (const machine of machines) names.set(machine.key, machine.name); }
export function machineNameOf(key: string): string {
  if (key === "local") return t('accounts.local');
  const known = names.get(key);
  if (known) return known;
  try { const [, host, port] = JSON.parse(key) as [string, string, number | null]; return port ? `${host}:${port}` : host; } catch { return key; }
}

const requested = new Map<string, number>();
/** The account a folder's machine uses for its CLI (Codex, Antigravity). Checked (the CLI asked, through the main
 * process) when Lectern does not know it yet, and with `onShow` (a new chat's account row) each time the row appears
 * (once per 30 seconds per machine); otherwise the last check stands. A machine not connected is left alone. */
export function useMachineAccount(workspace?: Pick<Workspace, "kind" | "host" | "port" | "agent">, onShow = false):
  { key: string; cli: AccountCli; endpoint: WorkspaceEndpoint; entry?: MachineCliAccounts; record?: AccountRecord } | undefined {
  const known = useAccounts();
  const cli = workspace?.agent === "codex" || workspace?.agent === "agy" ? workspace.agent : undefined;
  const key = workspace ? machineKey(workspace) : "";
  const entry = cli ? machineCli(known, key, cli) : undefined;
  const endpoint: WorkspaceEndpoint | undefined = workspace && (workspace.kind === "ssh" ? { kind: "ssh", host: workspace.host, ...(workspace.port && { port: workspace.port }) } : { kind: "local" });
  useEffect(() => {
    if (!cli || !endpoint || (entry && !onShow) || !window.desktop?.refreshAccounts) return;
    if (endpoint.kind === "ssh" && machineConnection(key)?.state !== "ok") return;
    const id = `${key}\n${cli}`;
    if (Date.now() - (requested.get(id) ?? 0) < (onShow ? 30_000 : 10 * 60_000)) return;
    requested.set(id, Date.now());
    void window.desktop.refreshAccounts([endpoint], [cli]).then(setAccountsState, () => {});
  }, onShow ? [key, cli] : [key, cli, !!entry]);
  if (!cli || !endpoint) return undefined;
  const record = entry && (entry.route === "account" || entry.route === "unverified") ? accountOf(known, entry.current) : undefined;
  return { key, cli, endpoint, ...(entry && { entry }), ...(record && { record }) };
}
