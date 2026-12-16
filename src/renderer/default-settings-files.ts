// Renderer cache of per-machine, per-CLI default settings files for new chats (ConversationSettingsStore in main).
// Loaded once at startup so new chat drafts pick up the configured file synchronously without flashing "Default configuration",
// and updated live whenever Settings → Session saves changes.
import { useSyncExternalStore } from 'react';
import { sameMachine } from '../shared/cli-paths';
import { defaultSettingsFileFor, type DefaultSettingsFiles, type DefaultSettingsFilesEntry } from '../shared/launch-defaults';
import type { CliKind } from '../shared/cli-kinds';
import type { WorkspaceEndpoint } from '../shared/types';

let entries: DefaultSettingsFilesEntry[] = [];
const listeners = new Set<() => void>();
const notify = () => { listeners.forEach(fn => fn()); };

export const defaultSettingsFilesState = () => entries;
export const subscribeDefaultSettingsFiles = (fn: () => void) => {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
};
export const useDefaultSettingsFiles = () => useSyncExternalStore(subscribeDefaultSettingsFiles, defaultSettingsFilesState);

/** Loads the persisted entries from the main process; safe to call when the bridge is mocked without it. */
export async function loadDefaultSettingsFiles(): Promise<DefaultSettingsFilesEntry[]> {
  try {
    const list = await window.desktop?.defaultSettingsFiles?.();
    if (Array.isArray(list)) {
      entries = list;
      notify();
    }
  } catch { /* Keep the last known list. */ }
  return entries;
}

/** Saves `target` machine's per-CLI default settings files via IPC and updates every open draft immediately. */
export async function saveDefaultSettingsFiles(target: WorkspaceEndpoint, files: DefaultSettingsFiles): Promise<DefaultSettingsFiles> {
  const saved = await window.desktop.setDefaultSettingsFiles(target, files);
  const machine = target.kind === 'ssh' ? { kind: 'ssh' as const, host: target.host, ...(target.port && { port: target.port }) } : { kind: 'local' as const };
  entries = [
    ...entries.filter(entry => !sameMachine(entry, machine)),
    ...Object.keys(saved).length ? [{ ...machine, files: saved }] : [],
  ];
  notify();
  return saved;
}

/** Convenience lookup against the current renderer cache. */
export function currentDefaultSettingsFile(
  machine: Pick<WorkspaceEndpoint, 'kind' | 'host' | 'port'> | undefined,
  cli: CliKind,
): string | null {
  return machine ? defaultSettingsFileFor(entries, machine, cli) : null;
}
