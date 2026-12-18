import { useSyncExternalStore } from "react";
import { openSpecialTab } from "./desktop-state";

export type SettingsCategoryId = "common" | "appearance" | "chat" | "session" | "manage.projects" | "manage.accounts" | "manage.trash" | "manage.updates";
export type SettingsSubsectionId =
  | "appearance.theme" | "appearance.density" | "appearance.sidebar" | "appearance.pet"
  | "chat.layout" | "chat.messages" | "chat.preview" | "chat.history"
  | "session.defaults" | "session.interaction" | "session.claude" | "session.agy" | "session.codex" | "session.cliPaths";
export type SettingsSectionId = SettingsCategoryId | SettingsSubsectionId;

export interface SettingsNavRequest {
  seq: number;
  section?: SettingsSectionId;
  newMachine?: boolean;
  query?: string;
  focusSearch?: boolean;
}

const listeners = new Set<() => void>();
let current: SettingsNavRequest = { seq: 0 };

function emit(patch: Omit<SettingsNavRequest, "seq">) {
  current = { seq: current.seq + 1, ...patch };
  listeners.forEach(fn => fn());
}

export function subscribeSettingsNav(fn: () => void) {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

export const settingsNavState = () => current;
export const useSettingsNavigation = () => useSyncExternalStore(subscribeSettingsNav, settingsNavState);

/** Opens or focuses the Settings editor tab and optionally navigates to a section, search query, or new-SSH form. */
export function openSettingsTab(options: Omit<SettingsNavRequest, "seq"> = {}) {
  openSpecialTab("settings");
  if (options.section || options.newMachine || options.query !== undefined || options.focusSearch) emit(options);
}

/** Focuses the Settings search box (used by Cmd/Ctrl+F inside the Settings tab). */
export function focusSettingsSearch() {
  emit({ focusSearch: true });
}

/** Opens or focuses the standalone Usage editor tab. */
export function openUsageTab() {
  openSpecialTab("usage");
}
