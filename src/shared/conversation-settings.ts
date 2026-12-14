import type { WorkspaceEndpoint } from './types';
import { isEffortLevel, isModelValue, type EffortLevel, type ModelCatalog } from './model-catalog';

export interface SettingsLaunch { id: string; nonce: string }
export interface SettingsInspection { launch?: boolean; sessionId?: string; nonce?: string }
/** A new chat's first send: `bypass` starts its CLI with full access (Claude Code's and Antigravity CLI's
 * --dangerously-skip-permissions, Codex CLI's --dangerously-bypass-approvals-and-sandbox), as a resume with full access does. */
export interface NewConversationOptions { model?: string; effort?: string; validateMessage?: string; settingsFile?: string | null; launch?: SettingsLaunch; bypass?: boolean }
/** Antigravity CLI through an enterprise model gateway: the model and effort a conversation runs with, given at launch
 * (agy can't change the effort mid-conversation, and resumes on its default model unless told). */
export interface AgyLaunchChoices { model?: string; effort?: EffortLevel }
export interface ConversationSettingsRecord { settingsFile: string | null }
/** A stored AgyLaunchChoices as far as it is valid (a model value and effort level only). */
export function agyLaunchChoices(value: unknown): AgyLaunchChoices | undefined {
  if (!value || typeof value !== 'object') return;
  const { model, effort } = value as Record<string, unknown>;
  return { ...(isModelValue(model) && { model }), ...(isEffortLevel(effort) && { effort }) };
}
export interface SettingsOverride { key: string; userValue: string; lecternValue: string }
export interface SettingsOverrideSource { file: string; items: SettingsOverride[] }
export interface SettingsValidationIssue { file: string; path: string; message: string }
export interface SettingsFileValidation {
  settingsFile: string | null;
  overrides: SettingsOverrideSource[];
  error?: string;
  issues?: SettingsValidationIssue[];
  catalog?: ModelCatalog;
}

export const conversationSettingsKey = (target: WorkspaceEndpoint, sessionId: string) =>
  JSON.stringify([target.kind, target.host ?? null, target.port ?? null, sessionId]);
/** The settings files applied before on one machine for one CLI (the settings dialog's list): paths only, newest first. */
export const RECENT_SETTINGS_FILES_MAX = 12;
export const recentSettingsFilesKey = (target: WorkspaceEndpoint, cli: string) =>
  JSON.stringify([target.kind, target.host ?? null, target.port ?? null, cli]);
/** `files` with `file` first (once), at most RECENT_SETTINGS_FILES_MAX; or (`remove`) without it. */
export function recentSettingsFiles(files: readonly string[], file: string, remove = false): string[] {
  return [...(remove ? [] : [file]), ...files.filter(item => item !== file)].slice(0, RECENT_SETTINGS_FILES_MAX);
}
