// Renderer copy of Claude Code per-account quota state, mirrored from main process via IPC.
import { useSyncExternalStore } from "react";
import type { ClaudeQuotaState } from "../shared/claude-quota";
import { machineReachable, type AccountMachine } from "./accounts-state";

const EMPTY: ClaudeQuotaState = { accounts: [] };
let state: ClaudeQuotaState = EMPTY;
let started = false;
const listeners = new Set<() => void>();
function changed() { listeners.forEach(fn => fn()); }

export function setClaudeQuotaState(next: ClaudeQuotaState | undefined) {
  if (!next || next === state) return;
  state = next;
  changed();
}

function start() {
  if (started || !window.desktop?.claudeQuotaState) return;
  started = true;
  window.desktop.onClaudeQuotaChanged?.(setClaudeQuotaState);
  void window.desktop.claudeQuotaState().then(setClaudeQuotaState, () => {});
}

export function useClaudeQuota(): ClaudeQuotaState {
  start();
  return useSyncExternalStore(
    listener => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    () => state,
  );
}

export async function refreshClaudeMachines(machines: AccountMachine[]): Promise<void> {
  if (!window.desktop?.refreshClaudeQuota) return;
  const reachable = machines.filter(machineReachable).map(m => m.endpoint);
  if (reachable.length) setClaudeQuotaState(await window.desktop.refreshClaudeQuota(reachable));
}
