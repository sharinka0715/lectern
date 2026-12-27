import { t, type LocalePreference, type MessageKey } from "../shared/i18n";
import { DEFAULT_HISTORY_PAGE_MIB } from "../shared/history-paging";
import { defaultLaunchModes } from "../shared/launch-defaults";
import { defaultPetPreferences } from "../shared/pet";
import { DEFAULT_SIDEBAR_INITIAL_COUNT, DEFAULT_SIDEBAR_MORE_COUNT } from "../shared/sidebar-paging";
import {
  defaultAppearance,
  defaultChatLayout,
  defaultPreview,
  defaultSessionOptions,
  desktopState,
  setDesktop,
  type DesktopState,
} from "./desktop-state";
import type { SettingsCategoryId, SettingsSectionId, SettingsSubsectionId } from "./settings-navigation";

export type PreferenceGroupId = "appearance" | "chat" | "session";
export type ManagePanelId = "manage.projects" | "manage.accounts" | "manage.trash" | "manage.updates";

export interface SubsectionMeta {
  id: SettingsSubsectionId;
  category: PreferenceGroupId;
  labelKey: MessageKey;
}

export interface CategoryMeta {
  id: PreferenceGroupId;
  labelKey: MessageKey;
  children: readonly SubsectionMeta[];
}

export const PREFERENCE_TREE: readonly CategoryMeta[] = [
  {
    id: "appearance",
    labelKey: "prefs.catAppearance",
    children: [
      { id: "appearance.theme", category: "appearance", labelKey: "prefs.subTheme" },
      { id: "appearance.density", category: "appearance", labelKey: "prefs.subDensity" },
      { id: "appearance.sidebar", category: "appearance", labelKey: "prefs.subSidebar" },
      { id: "appearance.pet", category: "appearance", labelKey: "pet.tab" },
    ],
  },
  {
    id: "chat",
    labelKey: "prefs.catChat",
    children: [
      { id: "chat.layout", category: "chat", labelKey: "prefs.tabChatLayout" },
      { id: "chat.messages", category: "chat", labelKey: "prefs.subMessages" },
      { id: "chat.preview", category: "chat", labelKey: "prefs.tabPreview" },
      { id: "chat.history", category: "chat", labelKey: "prefs.tabHistory" },
    ],
  },
  {
    id: "session",
    labelKey: "prefs.catSession",
    children: [
      { id: "session.defaults", category: "session", labelKey: "prefs.subDefaults" },
      { id: "session.interaction", category: "session", labelKey: "prefs.subInteraction" },
      { id: "session.claude", category: "session", labelKey: "prefs.subClaude" },
      { id: "session.agy", category: "session", labelKey: "prefs.subAgy" },
      { id: "session.codex", category: "session", labelKey: "prefs.subCodex" },
      { id: "session.cliPaths", category: "session", labelKey: "cliPaths.tab" },
    ],
  },
];

export interface ManagePanelMeta {
  id: ManagePanelId;
  labelKey: MessageKey;
  descKey: MessageKey;
  keywords: readonly string[];
}

export const MANAGE_PANELS: readonly ManagePanelMeta[] = [
  {
    id: "manage.projects",
    labelKey: "prefs.manageProjects",
    descKey: "prefs.sshHelp",
    keywords: ["ssh", "host", "machine", "remote", "server", "connection", "config", "import", "project", "folder", "order", "controlmaster"],
  },
  {
    id: "manage.accounts",
    labelKey: "accounts.tab",
    descKey: "accounts.intro",
    keywords: ["account", "login", "sign", "chatgpt", "openai", "google", "codex", "antigravity", "agy", "quota", "switch"],
  },
  {
    id: "manage.trash",
    labelKey: "prefs.tabTrash",
    descKey: "prefs.trashHelp",
    keywords: ["trash", "archive", "restore", "deleted", "hidden"],
  },
  {
    id: "manage.updates",
    labelKey: "update.settingsTab",
    descKey: "update.autoCheckHint",
    keywords: ["update", "version", "release", "check", "auto", "download"],
  },
];

export type SettingItemId =
  | "language"
  | "theme"
  | "glass"
  | "colorTheme"
  | "fonts"
  | "fontSize"
  | "rowSpacing"
  | "composerMaxLines"
  | "sidebarLayout"
  | "sidebarPaging"
  | "previewTabs"
  | "pet"
  | "chatLayout"
  | "replyDetail"
  | "showThinkingAsText"
  | "showCacheTtl"
  | "showSubscriptionQuota"
  | "completionSound"
  | "quotaTimeZone"
  | "previewSettings"
  | "historyPageMiB"
  | "defaultLaunchMode"
  | "defaultSettingsFiles"
  | "settingSwitch"
  | "warnSettingsOverrides"
  | "quitPreferences"
  | "promptCacheTtl"
  | "dialogHooks"
  | "enableWorkflows"
  | "claudeAutoCompact"
  | "agyAutoCompact"
  | "codexAsyncQuestions"
  | "codexAutoCompact"
  | "cliPaths";

export interface SettingsCheckContext {
  languagePref?: LocalePreference;
  defaultFilesCount?: number;
}

export interface SettingItemMeta {
  id: SettingItemId;
  category: PreferenceGroupId;
  subsection: SettingsSubsectionId;
  common?: true;
  titleKey: MessageKey;
  descKeys?: readonly MessageKey[];
  keywords: readonly string[];
  isModified?: (state: DesktopState, ctx?: SettingsCheckContext) => boolean;
  reset?: () => void;
}

const sameLaunchModes = (a: DesktopState["defaultLaunchMode"]) => {
  const d = defaultLaunchModes();
  return a.claude === d.claude && a.agy === d.agy && a.codex === d.codex;
};

const samePet = (a: DesktopState["pet"]) =>
  (Object.keys(defaultPetPreferences) as (keyof typeof defaultPetPreferences)[]).every(key => a[key] === defaultPetPreferences[key]);

export const SETTING_ITEMS: readonly SettingItemMeta[] = [
  // Appearance & UI -> Theme & Fonts
  {
    id: "language",
    category: "appearance",
    subsection: "appearance.theme",
    common: true,
    titleKey: "prefs.language",
    keywords: ["language", "locale", "chinese", "english", "i18n", "zh", "en"],
    isModified: (_s, ctx) => !!ctx?.languagePref && ctx.languagePref !== "system",
  },
  {
    id: "theme",
    category: "appearance",
    subsection: "appearance.theme",
    common: true,
    titleKey: "prefs.theme",
    keywords: ["theme", "mode", "light", "dark", "system", "appearance"],
    isModified: s => s.theme !== defaultAppearance.theme,
    reset: () => setDesktop({ theme: defaultAppearance.theme }),
  },
  {
    id: "glass",
    category: "appearance",
    subsection: "appearance.theme",
    titleKey: "prefs.glass",
    descKeys: ["prefs.glassHint"],
    keywords: ["glass", "blur", "transparency", "translucent", "gpu"],
    isModified: s => s.glass !== defaultAppearance.glass,
    reset: () => setDesktop({ glass: defaultAppearance.glass }),
  },
  {
    id: "colorTheme",
    category: "appearance",
    subsection: "appearance.theme",
    titleKey: "theme.scheme",
    keywords: ["color", "palette", "scheme", "preset", "paper", "custom", "theme"],
    isModified: s => s.colorTheme !== defaultAppearance.colorTheme,
    reset: () => setDesktop({ colorTheme: defaultAppearance.colorTheme }),
  },
  {
    id: "fonts",
    category: "appearance",
    subsection: "appearance.theme",
    titleKey: "theme.fontSource",
    descKeys: ["theme.fontSourceHelp"],
    keywords: ["font", "family", "mono", "sans", "typeface", "inter", "jetbrains"],
    isModified: s => s.fontSource !== defaultAppearance.fontSource || !!s.customUiFont || !!s.customMonoFont,
    reset: () => setDesktop({ fontSource: defaultAppearance.fontSource, customUiFont: "", customMonoFont: "" }),
  },

  // Appearance & UI -> Size & Density
  {
    id: "fontSize",
    category: "appearance",
    subsection: "appearance.density",
    common: true,
    titleKey: "prefs.fontSize",
    keywords: ["font", "size", "scale", "px", "zoom"],
    isModified: s => s.fontSize !== defaultAppearance.fontSize,
    reset: () => setDesktop({ fontSize: defaultAppearance.fontSize }),
  },
  {
    id: "rowSpacing",
    category: "appearance",
    subsection: "appearance.density",
    common: true,
    titleKey: "prefs.rowSpacing",
    descKeys: ["prefs.rowSpacingHelp"],
    keywords: ["spacing", "density", "compact", "height", "padding", "row"],
    isModified: s => s.rowSpacing !== defaultAppearance.rowSpacing,
    reset: () => setDesktop({ rowSpacing: defaultAppearance.rowSpacing }),
  },
  {
    id: "composerMaxLines",
    category: "appearance",
    subsection: "appearance.density",
    titleKey: "prefs.composerMax",
    keywords: ["composer", "input", "textarea", "height", "lines"],
    isModified: s => s.composerMaxLines !== defaultAppearance.composerMaxLines,
    reset: () => setDesktop({ composerMaxLines: defaultAppearance.composerMaxLines }),
  },

  // Appearance & UI -> Sidebar & Tabs
  {
    id: "sidebarLayout",
    category: "appearance",
    subsection: "appearance.sidebar",
    common: true,
    titleKey: "merged.layout",
    descKeys: ["merged.layoutHelp"],
    keywords: ["sidebar", "merged", "separate", "layout", "cli", "tree"],
    isModified: s => s.sidebarLayout === "merged",
    reset: () => setDesktop({ sidebarLayout: "separate" }),
  },
  {
    id: "sidebarPaging",
    category: "appearance",
    subsection: "appearance.sidebar",
    common: true,
    titleKey: "prefs.sidebarInitialCount",
    descKeys: ["prefs.sidebarMoreCount", "prefs.sidebarPagingHelp"],
    keywords: ["sidebar", "paging", "count", "more", "limit", "resumed"],
    isModified: s => s.sidebarInitialCount !== DEFAULT_SIDEBAR_INITIAL_COUNT || s.sidebarMoreCount !== DEFAULT_SIDEBAR_MORE_COUNT,
    reset: () => setDesktop({ sidebarInitialCount: DEFAULT_SIDEBAR_INITIAL_COUNT, sidebarMoreCount: DEFAULT_SIDEBAR_MORE_COUNT }),
  },
  {
    id: "previewTabs",
    category: "appearance",
    subsection: "appearance.sidebar",
    titleKey: "prefs.previewTabs",
    descKeys: ["prefs.previewTabsNote"],
    keywords: ["tab", "preview", "italic", "click", "pin"],
    isModified: s => s.previewTabs !== true,
    reset: () => setDesktop({ previewTabs: true }),
  },

  // Appearance & UI -> Pet
  {
    id: "pet",
    category: "appearance",
    subsection: "appearance.pet",
    titleKey: "pet.tab",
    keywords: ["pet", "desktop", "mascot", "window", "overlay"],
    isModified: s => !samePet(s.pet),
    reset: () => setDesktop({ pet: defaultPetPreferences }),
  },

  // Chat & Preview -> Chat Layout
  {
    id: "chatLayout",
    category: "chat",
    subsection: "chat.layout",
    titleKey: "prefs.tabChatLayout",
    descKeys: ["prefs.chatLayoutHelp", "prefs.chatLineHeight", "prefs.composerLineHeight", "prefs.toolSummaryFontSize", "prefs.conversationWidth"],
    keywords: ["chat", "layout", "width", "line", "height", "tool", "summary", "typography"],
    isModified: s => s.chatLineHeight !== defaultChatLayout.chatLineHeight
      || s.composerLineHeight !== defaultChatLayout.composerLineHeight
      || s.toolSummaryFontSize !== defaultChatLayout.toolSummaryFontSize
      || s.conversationWidth !== defaultChatLayout.conversationWidth,
    reset: () => setDesktop(defaultChatLayout),
  },

  // Chat & Preview -> Messages & Status Bar
  {
    id: "replyDetail",
    category: "chat",
    subsection: "chat.messages",
    titleKey: "prefs.replyDetail",
    descKeys: ["prefs.replyCompact", "prefs.replyIndividual"],
    keywords: ["reply", "detail", "compact", "individual", "tool", "fold"],
    isModified: s => s.replyDetail !== defaultAppearance.replyDetail,
    reset: () => setDesktop({ replyDetail: defaultAppearance.replyDetail }),
  },
  {
    id: "showThinkingAsText",
    category: "chat",
    subsection: "chat.messages",
    common: true,
    titleKey: "prefs.showThinkingAsText",
    keywords: ["thinking", "reasoning", "thought", "expand", "text"],
    isModified: s => s.showThinkingAsText !== defaultAppearance.showThinkingAsText,
    reset: () => setDesktop({ showThinkingAsText: defaultAppearance.showThinkingAsText }),
  },
  {
    id: "showCacheTtl",
    category: "chat",
    subsection: "chat.messages",
    titleKey: "prefs.showCacheTtl",
    keywords: ["cache", "ttl", "status", "timer", "prompt"],
    isModified: s => s.showCacheTtl !== defaultAppearance.showCacheTtl,
    reset: () => setDesktop({ showCacheTtl: defaultAppearance.showCacheTtl }),
  },
  {
    id: "showSubscriptionQuota",
    category: "chat",
    subsection: "chat.messages",
    common: true,
    titleKey: "prefs.showQuota",
    keywords: ["quota", "subscription", "billing", "5h", "7d", "usage", "status"],
    isModified: s => s.showSubscriptionQuota !== defaultAppearance.showSubscriptionQuota,
    reset: () => setDesktop({ showSubscriptionQuota: defaultAppearance.showSubscriptionQuota }),
  },
  {
    id: "completionSound",
    category: "chat",
    subsection: "chat.messages",
    common: true,
    titleKey: "prefs.completionSound",
    descKeys: ["prefs.completionSoundHelp"],
    keywords: ["sound", "audio", "chime", "bell", "ring", "tone", "notification", "complete", "done", "finish"],
    isModified: s => s.completionSound !== defaultAppearance.completionSound,
    reset: () => setDesktop({ completionSound: defaultAppearance.completionSound }),
  },
  {
    id: "quotaTimeZone",
    category: "chat",
    subsection: "chat.messages",
    titleKey: "prefs.quotaZone",
    descKeys: ["prefs.quotaHelp"],
    keywords: ["timezone", "zone", "utc", "time", "reset", "7d", "quota"],
    isModified: s => s.quotaTimeZone !== defaultAppearance.quotaTimeZone,
    reset: () => setDesktop({ quotaTimeZone: defaultAppearance.quotaTimeZone }),
  },

  // Chat & Preview -> File & Code Preview
  {
    id: "previewSettings",
    category: "chat",
    subsection: "chat.preview",
    titleKey: "prefs.tabPreview",
    descKeys: ["prefs.previewHelp", "prefs.previewCodeFontSize", "prefs.previewWrap", "prefs.previewLineNumbers", "prefs.previewHighlight"],
    keywords: ["preview", "code", "file", "markdown", "syntax", "highlight", "wrap", "line", "numbers"],
    isModified: s => s.previewCodeFontSize !== defaultPreview.previewCodeFontSize
      || s.previewCodeLineHeight !== defaultPreview.previewCodeLineHeight
      || s.previewTextFontSize !== defaultPreview.previewTextFontSize
      || s.previewTextLineHeight !== defaultPreview.previewTextLineHeight
      || s.previewWrap !== defaultPreview.previewWrap
      || s.previewLineNumbers !== defaultPreview.previewLineNumbers
      || s.previewHighlight !== defaultPreview.previewHighlight,
    reset: () => setDesktop(defaultPreview),
  },

  // Chat & Preview -> History Loading
  {
    id: "historyPageMiB",
    category: "chat",
    subsection: "chat.history",
    titleKey: "prefs.pageSize",
    descKeys: ["prefs.pageSizeHelp"],
    keywords: ["history", "page", "mib", "scroll", "older", "transcript", "load"],
    isModified: s => s.historyPageMiB !== DEFAULT_HISTORY_PAGE_MIB,
    reset: () => setDesktop({ historyPageMiB: DEFAULT_HISTORY_PAGE_MIB }),
  },

  // Session & CLIs -> New Chat Defaults
  {
    id: "defaultLaunchMode",
    category: "session",
    subsection: "session.defaults",
    common: true,
    titleKey: "prefs.defaultLaunchModeTitle",
    descKeys: ["prefs.defaultLaunchModeHelp"],
    keywords: ["launch", "bypass", "permission", "normal", "default", "claude", "codex", "antigravity", "agy"],
    isModified: s => !sameLaunchModes(s.defaultLaunchMode),
    reset: () => setDesktop({ defaultLaunchMode: defaultLaunchModes() }),
  },
  {
    id: "defaultSettingsFiles",
    category: "session",
    subsection: "session.defaults",
    common: true,
    titleKey: "prefs.defaultSettingsFilesTitle",
    descKeys: ["prefs.defaultSettingsFilesHelp"],
    keywords: ["settings", "config", "profile", "toml", "json", "file", "provider", "api", "claude", "codex", "antigravity", "agy"],
    isModified: (_s, ctx) => (ctx?.defaultFilesCount ?? 0) > 0,
  },

  // Session & CLIs -> Interaction & Quit
  {
    id: "settingSwitch",
    category: "session",
    subsection: "session.interaction",
    titleKey: "prefs.settingSwitch",
    descKeys: ["prefs.switchHelp"],
    keywords: ["model", "effort", "switch", "inline", "menu", "claude"],
    isModified: s => s.settingSwitch !== defaultSessionOptions.settingSwitch,
    reset: () => setDesktop({ settingSwitch: defaultSessionOptions.settingSwitch }),
  },
  {
    id: "warnSettingsOverrides",
    category: "session",
    subsection: "session.interaction",
    titleKey: "conversationSettings.warn",
    keywords: ["override", "warn", "settings", "statusline", "config"],
    isModified: s => s.warnSettingsOverrides !== defaultSessionOptions.warnSettingsOverrides,
    reset: () => setDesktop({ warnSettingsOverrides: defaultSessionOptions.warnSettingsOverrides }),
  },
  {
    id: "quitPreferences",
    category: "session",
    subsection: "session.interaction",
    titleKey: "quit.settingLabel",
    descKeys: ["quit.settingHelp"],
    keywords: ["quit", "close", "exit", "window", "confirm", "idle"],
  },

  // Session & CLIs -> Claude Code
  {
    id: "promptCacheTtl",
    category: "session",
    subsection: "session.claude",
    titleKey: "prefs.cacheTtl",
    descKeys: ["prefs.cacheTtlDefaultHelp", "prefs.cacheTtlHelp"],
    keywords: ["claude", "cache", "ttl", "prompt", "5m", "1h", "lifetime"],
    isModified: s => s.promptCacheTtlPreset !== defaultSessionOptions.promptCacheTtlPreset,
    reset: () => setDesktop({ promptCacheTtlPreset: defaultSessionOptions.promptCacheTtlPreset }),
  },
  {
    id: "dialogHooks",
    category: "session",
    subsection: "session.claude",
    titleKey: "prefs.dialogHooks",
    descKeys: ["prefs.dialogHooksHelp"],
    keywords: ["claude", "hook", "hooks", "dialog", "question", "permission"],
    isModified: s => s.dialogHooks !== defaultSessionOptions.dialogHooks,
    reset: () => setDesktop({ dialogHooks: defaultSessionOptions.dialogHooks }),
  },
  {
    id: "enableWorkflows",
    category: "session",
    subsection: "session.claude",
    titleKey: "prefs.enableWorkflows",
    descKeys: ["prefs.workflowsHelp"],
    keywords: ["claude", "workflow", "workflows", "ultracode", "effort", "subagent"],
    isModified: s => s.enableWorkflows !== defaultSessionOptions.enableWorkflows,
    reset: () => setDesktop({ enableWorkflows: defaultSessionOptions.enableWorkflows }),
  },
  {
    id: "claudeAutoCompact",
    category: "session",
    subsection: "session.claude",
    common: true,
    titleKey: "prefs.autoCompactTitle",
    descKeys: ["prefs.autoCompactClaudeHelp"],
    keywords: ["claude", "compact", "autocompact", "threshold", "context", "window", "token", "override", "CLAUDE_CODE_AUTO_COMPACT_WINDOW", "CLAUDE_AUTOCOMPACT_PCT_OVERRIDE"],
    isModified: s => !!s.autoCompactThresholds.claude,
    reset: () => setDesktop({ autoCompactThresholds: { ...desktopState().autoCompactThresholds, claude: "" } }),
  },

  // Session & CLIs -> Antigravity
  {
    id: "agyAutoCompact",
    category: "session",
    subsection: "session.agy",
    common: true,
    titleKey: "prefs.autoCompactTitle",
    descKeys: ["prefs.autoCompactAgyHelp"],
    keywords: ["antigravity", "agy", "compact", "autocompact", "threshold", "context", "window", "token", "override", "AGY_CLI_AUTO_COMPACT_OVERRIDE"],
    isModified: s => !!s.autoCompactThresholds.agy,
    reset: () => setDesktop({ autoCompactThresholds: { ...desktopState().autoCompactThresholds, agy: "" } }),
  },

  // Session & CLIs -> Codex
  {
    id: "codexAsyncQuestions",
    category: "session",
    subsection: "session.codex",
    titleKey: "prefs.codexAsyncQuestions",
    descKeys: ["prefs.codexAsyncQuestionsHelp"],
    keywords: ["codex", "async", "question", "non-blocking", "blocking", "request_user_input"],
    isModified: s => s.codexAsyncQuestions !== defaultSessionOptions.codexAsyncQuestions,
    reset: () => setDesktop({ codexAsyncQuestions: defaultSessionOptions.codexAsyncQuestions }),
  },
  {
    id: "codexAutoCompact",
    category: "session",
    subsection: "session.codex",
    common: true,
    titleKey: "prefs.autoCompactTitle",
    descKeys: ["prefs.autoCompactCodexHelp"],
    keywords: ["codex", "compact", "autocompact", "threshold", "context", "window", "token", "limit", "model_auto_compact_token_limit"],
    isModified: s => !!s.autoCompactThresholds.codex,
    reset: () => setDesktop({ autoCompactThresholds: { ...desktopState().autoCompactThresholds, codex: "" } }),
  },

  // Session & CLIs -> CLI Paths
  {
    id: "cliPaths",
    category: "session",
    subsection: "session.cliPaths",
    titleKey: "cliPaths.tab",
    descKeys: ["cliPaths.intro"],
    keywords: ["cli", "path", "binary", "executable", "claude", "codex", "antigravity", "agy", "nvm"],
  },
];

const SUBSECTION_META = new Map(PREFERENCE_TREE.flatMap(cat => cat.children.map(sub => [sub.id, sub] as const)));
const CATEGORY_META = new Map(PREFERENCE_TREE.map(cat => [cat.id, cat] as const));

export function categoryOfSection(section: SettingsSectionId): SettingsCategoryId {
  const sub = SUBSECTION_META.get(section as SettingsSubsectionId);
  return sub ? sub.category : section as SettingsCategoryId;
}

export function subsectionLabelKey(subsection: SettingsSubsectionId): MessageKey {
  return SUBSECTION_META.get(subsection)!.labelKey;
}

export function categoryLabelKey(category: PreferenceGroupId): MessageKey {
  return CATEGORY_META.get(category)!.labelKey;
}

export interface ParsedSettingsQuery {
  modifiedOnly: boolean;
  terms: string[];
  rawText: string;
}

export function parseSettingsQuery(raw: string, modifiedToggle = false): ParsedSettingsQuery {
  let modifiedOnly = modifiedToggle;
  const parts = raw.trim().split(/\s+/u).filter(Boolean);
  const terms: string[] = [];
  for (const part of parts) {
    if (part.toLowerCase() === "@modified") modifiedOnly = true;
    else terms.push(part.toLowerCase());
  }
  return { modifiedOnly, terms, rawText: terms.join(" ") };
}

function itemSearchHaystack(item: SettingItemMeta): string {
  const cat = CATEGORY_META.get(item.category);
  const sub = SUBSECTION_META.get(item.subsection);
  const pieces = [
    t(item.titleKey),
    ...(item.descKeys ?? []).map(key => t(key)),
    cat ? t(cat.labelKey) : "",
    sub ? t(sub.labelKey) : "",
    ...item.keywords,
  ];
  return pieces.join(" ").toLowerCase();
}

function manageSearchHaystack(panel: ManagePanelMeta): string {
  return [t(panel.labelKey), t(panel.descKey), ...panel.keywords].join(" ").toLowerCase();
}

export function countModifiedSettings(state: DesktopState, ctx?: SettingsCheckContext): number {
  return SETTING_ITEMS.filter(item => item.isModified?.(state, ctx)).length;
}

export function filterSettingsCatalog(
  rawQuery: string,
  modifiedToggle: boolean,
  state: DesktopState,
  ctx?: SettingsCheckContext,
): {
  parsed: ParsedSettingsQuery;
  items: SettingItemMeta[];
  panels: ManagePanelMeta[];
} {
  const parsed = parseSettingsQuery(rawQuery, modifiedToggle);
  const items = SETTING_ITEMS.filter(item => {
    if (parsed.modifiedOnly && !item.isModified?.(state, ctx)) return false;
    if (!parsed.terms.length) return true;
    const hay = itemSearchHaystack(item);
    return parsed.terms.every(term => hay.includes(term));
  });
  const panels = parsed.modifiedOnly || !parsed.terms.length
    ? []
    : MANAGE_PANELS.filter(panel => {
        const hay = manageSearchHaystack(panel);
        return parsed.terms.every(term => hay.includes(term));
      });
  return { parsed, items, panels };
}
