// Default launch mode (global, per CLI) and default settings file (per machine and CLI) for new chats.
// Both apply only as the initial choices of a new chat's draft: a draft can still override or clear them for
// that one chat, and resuming a saved conversation keeps its own flow.
import { CLI_KINDS, isCliKind, type CliKind } from './cli-kinds';
import { sameMachine } from './cli-paths';
import type { MessageKey } from './i18n';
import type { WorkspaceEndpoint } from './types';

export const LAUNCH_MODES = ['normal', 'bypass'] as const;
export type LaunchMode = typeof LAUNCH_MODES[number];
export type DefaultLaunchModes = Record<CliKind, LaunchMode>;

export const defaultLaunchModes = (): DefaultLaunchModes => ({ claude: 'normal', agy: 'normal', codex: 'normal' });

/** Reads a saved per-CLI launch mode map; missing or invalid entries fall back to normal. */
export function defaultLaunchModesOf(value: unknown): DefaultLaunchModes {
  const result = defaultLaunchModes();
  if (!value || typeof value !== 'object' || Array.isArray(value)) return result;
  const record = value as Record<string, unknown>;
  for (const kind of CLI_KINDS) {
    if (record[kind] === 'bypass') result[kind] = 'bypass';
  }
  return result;
}

/** Per-CLI default settings file paths on one machine (empty / absent means use the CLI's own default). */
export type DefaultSettingsFiles = Partial<Record<CliKind, string>>;
export interface DefaultSettingsFilesEntry {
  kind: 'local' | 'ssh';
  host?: string;
  port?: number;
  files: DefaultSettingsFiles;
}

/** Matches backend/conversation-settings.ts normalizeSettingsPath: absolute or ~/ path, no control characters. */
export function settingsFilePathProblem(value: string): MessageKey | undefined {
  const file = value.trim();
  if (!file) return undefined;
  if (!(file.startsWith('/') || file.startsWith('~/')) || /[\x00-\x1f\x7f]/.test(file) || file.length > 4096) {
    return 'conversationSettings.path';
  }
  return undefined;
}

/** Validates and normalizes one machine's per-CLI default settings files; throws on invalid entries. */
export function validDefaultSettingsFiles(value: unknown): DefaultSettingsFiles {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid default settings files');
  const files: DefaultSettingsFiles = {};
  for (const [kind, raw] of Object.entries(value)) {
    if (!isCliKind(kind)) throw new Error('Invalid CLI');
    if (raw === undefined || raw === null) continue;
    if (typeof raw !== 'string') throw new Error(`Invalid ${kind} settings file`);
    const trimmed = raw.trim();
    if (!trimmed) continue;
    if (settingsFilePathProblem(trimmed)) throw new Error(`Invalid ${kind} settings file path`);
    files[kind] = trimmed;
  }
  return files;
}

/** The configured default settings file for `cli` on `machine`, or null when none is set. */
export function defaultSettingsFileFor(
  entries: readonly DefaultSettingsFilesEntry[],
  machine: Pick<WorkspaceEndpoint, 'kind' | 'host' | 'port'>,
  cli: CliKind,
): string | null {
  return entries.find(entry => sameMachine(entry, machine))?.files[cli] ?? null;
}
