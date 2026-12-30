import { useSyncExternalStore } from "react";
import type { ChatView, SavedReadingPosition, WindowBootstrap, WindowTabSummary } from "../shared/types";
import { sanitizeReadingPosition } from "../shared/reading-position";
import { sessionScopeKey, type SessionLayoutPreference } from "./tabs/session-layout";
import { isCliAgent, isShownCli, type CliAgent, type CliKind } from "../shared/cli-kinds";
import { autoCompactThresholdsOf, defaultAutoCompactThresholds, type AutoCompactThresholds } from "../shared/compact-threshold";
import { defaultLaunchModes, defaultLaunchModesOf, type DefaultLaunchModes } from "../shared/launch-defaults";
import { DEFAULT_HISTORY_PAGE_MIB, historyPageSizeMiB } from '../shared/history-paging';
import { DEFAULT_SIDEBAR_INITIAL_COUNT, DEFAULT_SIDEBAR_MORE_COUNT, sidebarInitialCount, sidebarMoreCount } from '../shared/sidebar-paging';
import { markNavigated } from "./ssh-machines";
import { zonePreference } from "./quota-time";
import { promptCacheTtlPreset, promptCacheTtlPresetOf, type PromptCacheTtlPreset } from "../shared/prompt-cache";
import { fontChoiceOf, type FontSource } from "../shared/theme/fonts";
import { glassPreferenceOf, type GlassPreference } from "../shared/glass";
import { isCustomThemeId, isPreset } from "../shared/theme/presets";
import { defaultPetPreferences, petPreferencesOf, type PetPreferences } from "../shared/pet";
import { normalizedSide } from "./tabs/side-layout";
/** Made whole by the side panel's own rules (tabs/side-layout.ts). */
export { normalizedSide };
import { closedOtherTabs, closedTab, keptTab, normalizedTabs, openedTab, placedTab, replacedTab, retitledTabs,
  tabIn, type LayoutPatch } from "./chat-tabs";

export const SPECIAL_TAB_WORKSPACE = "__lectern__";
export type SpecialTabKind = "settings" | "usage";
export interface ChatTarget {
  workspaceId: string;
  sessionId: string;
  title: string;
  /** A new chat in this folder that has not started yet (sessionId is ""). No
   * tmux pane or Claude process exists until its first message is sent. */
  draft?: true;
  /** VS Code's preview tab (UI v3 T02): opened with a single click, replaced by the next one. At most one per pane
   * (normalizedTabs); a property of the tab in `tabs[view]`, not of `panes[view]`. Kept across restarts. */
  preview?: true;
  /** Non-conversation editor tab (Settings or Usage), shown in the pane's tab strip. */
  special?: SpecialTabKind;
}
export function specialTabKind(tab: ChatTarget | null | undefined): SpecialTabKind | undefined {
  if (!tab || tab.workspaceId !== SPECIAL_TAB_WORKSPACE) return undefined;
  return tab.sessionId === "settings" || tab.sessionId === "usage" ? tab.sessionId : undefined;
}
export const isSpecialTab = (tab: ChatTarget | null | undefined): boolean => specialTabKind(tab) !== undefined;
export const specialTabTarget = (kind: SpecialTabKind, title = ""): ChatTarget => ({
  workspaceId: SPECIAL_TAB_WORKSPACE,
  sessionId: kind,
  title,
  special: kind,
});
/** Whose a side panel tab is: a conversation (UI v3 T03). Its tabs go when the conversation has no tab in either pane. */
export interface SideOwner { workspaceId: string; sessionId: string }
export const sideTabKinds = ["activity", "files", "file", "attachment", "agent", "shell", "monitor", "schedule"] as const;
export type SideTabKind = typeof sideTabKinds[number];
/** A tab of the side panel. A file's tab is the same whichever conversation opened it (no owner). */
export interface SideTab {
  /** 'file:<host>:<path>'; a conversation's: '<kind>:<archiveKey>[:<task or attachment id>]'. */
  key: string;
  kind: SideTabKind;
  title: string;
  owner?: SideOwner;
  path?: string;
  lines?: [number, number];
  /** At most one per group; kept across restarts, as VS Code does. */
  preview?: true;
  /** The file tree's open folders. */
  expanded?: string[];
}
export interface SideGroup { tabs: SideTab[]; shown: string | null }
/** Each conversation has its own side panel with one or two groups of tabs. */
export interface SidePanel {
  open: boolean;
  groups: [SideGroup] | [SideGroup, SideGroup];
  /** The group things open in: the one last used. */
  active: 0 | 1;
  /** Two groups one above the other, or side by side. */
  direction: "rows" | "columns";
  /** The first group's share, 0.2–0.8. */
  ratio: number;
  /** The panel's width with one column of groups, and with two side by side (none: the stylesheet's default). */
  width?: number;
  widthColumns?: number;
  /** The panel's height when stacked above the chat. */
  height?: number;
  /** Explicit per-conversation layout override (auto | side | stack). */
  layout?: SessionLayoutPreference;
}
export const defaultSidePanel: SidePanel = { open: false, groups: [{ tabs: [], shown: null }], active: 0, direction: "rows", ratio: 0.5 };
export type ReplyDetail = "compact" | "individual";
export type SidebarSortMode = "projects" | "recent" | "priority";
export type SplitDirection = "columns" | "rows";
/** A conversation taken out of Lectern's sidebar. Its files on the target are untouched. */
export interface ArchivedSession { workspaceId: string; sessionId: string; title: string; archivedAt: string }
export interface PinnedSession { workspaceId: string; sessionId: string; title: string; pinnedAt: string }
export const maxPinnedSessions = 50;
export const archiveKey = (workspaceId: string, sessionId: string) => `${workspaceId}\n${sessionId}`;
/** Pinned in any mode, plus one group for 最近更新 or three for 进行中优先 (in progress, open, the rest). */
export const sidebarGroups = ["pinned", "recent", "active", "open", "other"] as const;
export type SidebarGroup = typeof sidebarGroups[number];
/**
 * What the user opened and closed in the sidebar, kept across sort modes and restarts.
 * Each part holds only what differs from the default: folders start closed, machines
 * and groups open, lists at their first page.
 */
export interface SidebarFolds {
  /** Project folders listing their conversations, by workspace id. */
  expandedFolders: string[];
  /** Machines folded away, by machine key (workspace-machines.ts' `machineKey`). */
  collapsedMachines: string[];
  /** Groups of the lists across projects folded away. */
  collapsedGroups: SidebarGroup[];
  /** How many conversations a folder lists once "展开更多" was used, by workspace id. */
  folderListed: Record<string, number>;
  /** How many conversations a group lists once "展开更多" was used. */
  groupListed: Partial<Record<SidebarGroup, number>>;
}
/** Before 0.2.3 only the expanded folders were kept, under a key of their own. */
export const legacyExpandedKey = "lectern.expanded-projects.v1";
/** Before UI v3 the file preview's width, the side panel's now (`side.width`). */
export const legacyArtifactWidthKey = "lectern.artifact.width";
const noFolds: SidebarFolds = { expandedFolders: [], collapsedMachines: [], collapsedGroups: [], folderListed: {}, groupListed: {} };
const foldLimit = 1000;
const keyList = (value: unknown) => Array.isArray(value)
  ? [...new Set(value.filter((item): item is string => typeof item === "string" && item.length > 0 && item.length <= 1024))].slice(-foldLimit)
  : [];
const listedCount = (value: unknown) => Number.isInteger(value) && (value as number) > 0 && (value as number) <= 100_000;
/** Reads the stored folds; without them, the expanded folders of the legacy key. Anything malformed is dropped. */
export function sidebarFoldsOf(value: unknown, legacyExpanded?: string | null): SidebarFolds {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    try { return { ...noFolds, expandedFolders: keyList(JSON.parse(legacyExpanded ?? "[]")) }; } catch { return noFolds; }
  }
  const stored = value as Record<keyof SidebarFolds, unknown>;
  const counts = (value: unknown) => value && typeof value === "object" && !Array.isArray(value)
    ? Object.entries(value).filter(([key, count]) => key.length > 0 && key.length <= 1024 && listedCount(count)).slice(-foldLimit) : [];
  return {
    expandedFolders: keyList(stored.expandedFolders),
    collapsedMachines: keyList(stored.collapsedMachines),
    collapsedGroups: sidebarGroups.filter(group => keyList(stored.collapsedGroups).includes(group)),
    folderListed: Object.fromEntries(counts(stored.folderListed)),
    groupListed: Object.fromEntries(counts(stored.groupListed).filter(([group]) => (sidebarGroups as readonly string[]).includes(group))),
  };
}
export interface ConnectionProfile {
  id: string;
  name: string;
  host: string;
  port?: number;
  /** The CLI whose tab the machine is in (shared/cli-kinds.ts); absent: Claude Code's. Each tab keeps its own list. */
  agent?: CliAgent;
}
/** The CLI a sidebar tab, folder or machine belongs to. */
export type AgentKind = CliKind;
export const sidebarLayouts = ["separate", "merged"] as const;
export type SidebarLayout = typeof sidebarLayouts[number];
export const isSidebarLayout = (value: unknown): value is SidebarLayout => (sidebarLayouts as readonly unknown[]).includes(value);
/** The three CLIs in one tree (Settings › Project folders › Sidebar layout). */
export const sidebarMerged = (layout: Pick<DesktopState, "sidebarLayout">) => layout.sidebarLayout === "merged";
export const defaultChatLayout = {
  chatLineHeight: 130,
  composerLineHeight: 135,
  toolSummaryFontSize: 13,
  conversationWidth: 1000,
};
export const maxConversationWidth = 1200;
// `label` is a message key (shown with t()).
export const chatLayoutRanges = [
  { key: "chatLineHeight", label: "prefs.chatLineHeight", min: 120, max: 190, step: 5, unit: "%" },
  { key: "composerLineHeight", label: "prefs.composerLineHeight", min: 120, max: 190, step: 5, unit: "%" },
  { key: "toolSummaryFontSize", label: "prefs.toolSummaryFontSize", min: 11, max: 18, step: 1, unit: " px" },
  { key: "conversationWidth", label: "prefs.conversationWidth", min: 800, max: maxConversationWidth, step: 20, unit: " px" },
] as const;
type ChatLayout = typeof defaultChatLayout;
/** The right-hand file preview. Sizes are absolute, like the tool summary size. UI v3 (layoutRev 1) made the panel
 * denser, as VS Code's editor: code and text 12 px (the user's choice; were 13 and 15), code lines 130% (was 140), text
 * lines 135% (was 140). */
export const defaultPreview = {
  previewCodeFontSize: 12,
  previewCodeLineHeight: 130,
  previewTextFontSize: 12,
  previewTextLineHeight: 135,
  previewWrap: true,
  previewLineNumbers: true,
  previewHighlight: true,
};
/** The defaults before layoutRev 1: a saved value equal to one of them was most likely never chosen, and moves on. */
const previewDefaultsBefore = { previewCodeFontSize: 13, previewCodeLineHeight: 140, previewTextFontSize: 15, previewTextLineHeight: 140 } as const;
/** The revision of the layout defaults the preferences were saved under (none: before UI v3). */
export const layoutRevision = 1;
/** The revision of the default of Codex CLI's non-blocking questions (1: on). */
export const codexQuestionsRevision = 1;
export const previewRanges = [
  { key: "previewCodeFontSize", label: "prefs.previewCodeFontSize", min: 10, max: 18, step: 1, unit: " px" },
  { key: "previewCodeLineHeight", label: "prefs.previewCodeLineHeight", min: 120, max: 200, step: 5, unit: "%" },
  { key: "previewTextFontSize", label: "prefs.previewTextFontSize", min: 12, max: 20, step: 1, unit: " px" },
  { key: "previewTextLineHeight", label: "prefs.previewTextLineHeight", min: 130, max: 200, step: 5, unit: "%" },
] as const;
export const previewToggles = [
  { key: "previewWrap", label: "prefs.previewWrap" },
  { key: "previewLineNumbers", label: "prefs.previewLineNumbers" },
  { key: "previewHighlight", label: "prefs.previewHighlight" },
] as const;
type PreviewSettings = typeof defaultPreview;
export interface DesktopState extends ChatLayout, PreviewSettings {
  theme: "system" | "light" | "dark";
  colorTheme: string;
  /** Lectern's own fonts (packaged, the same on every platform), the computer's, or installed families of one's choosing
   * (the custom ones count only under "custom", and are kept for switching back). */
  fontSource: FontSource;
  customUiFont: string;
  customMonoFont: string;
  /** Settings › Appearance › Transparency: translucent floating panels where the GPU composites, or always solid. */
  glass: GlassPreference;
  pet: PetPreferences;
  fontSize: number;
  /** Percent of the usual height and vertical padding of interface rows (--ui-spacing). */
  rowSpacing: number;
  /** The message box grows with its text up to this many lines, then scrolls. */
  composerMaxLines: number;
  replyDetail: ReplyDetail;
  showThinkingAsText: boolean;
  /** inline: `/model <alias>` / `/effort <level>`, saved as Claude's default for new
   * sessions. menu: the native picker, this session only. */
  settingSwitch: "inline" | "menu";
  /** Lectern-launched sessions turn on dynamic workflows so /effort offers Ultracode. */
  enableWorkflows: boolean;
  /** Prompt-cache lifetimes for the Claude processes Lectern starts; "default" sets nothing. */
  promptCacheTtlPreset: PromptCacheTtlPreset;
  /** Recording-only Claude Code hooks for question and permission dialogs in the processes Lectern
   * starts (backend/dialog-hooks.ts); off by default. */
  dialogHooks: boolean;
  /** Codex CLI's non-blocking questions in the sessions Lectern starts; on by default since 2026-12-14 (off: blocking
   * questions only, codex/blocking-questions.ts). */
  codexAsyncQuestions: boolean;
  /** The default `codexAsyncQuestions` was saved under (codexQuestionsRevision; none: off by default then). */
  codexQuestionsRev: number;
  /** Default launch mode for new chats, per CLI (normal vs full access; Settings → Session). */
  defaultLaunchMode: DefaultLaunchModes;
  /** Custom auto-compact threshold per CLI passed on launch/reopen (empty = CLI default; Settings → Session). */
  autoCompactThresholds: AutoCompactThresholds;
  warnSettingsOverrides: boolean;
  historyPageMiB: number;
  showCacheTtl: boolean;
  showSubscriptionQuota: boolean;
  /** Play a distinct chime when a reply completely finishes (no background tasks running); off by default. */
  completionSound: boolean;
  /** The zone of the 7d refill time and replies' end times: "" this computer's, "machine" each conversation's machine's
   * own (quota-time.ts MACHINE_ZONE), or a whole-hour UTC offset as IANA's Etc/GMT zone ("Etc/GMT-8" is UTC+8). A
   * region's zone saved before ("Asia/Shanghai") is read as its offset now (zonePreference). */
  quotaTimeZone: string;
  sidebarOpen: boolean;
  sidebarSort: SidebarSortMode;
  /** Filter the sidebar to live/resumed conversations (hiding saved history). */
  sidebarResumedOnly: boolean;
  /** Default number of newest conversations listed per folder before "展开更多". */
  sidebarInitialCount: number;
  /** Number of additional conversations revealed per click of "展开更多". */
  sidebarMoreCount: number;
  /** The sidebar's tab: Claude Code's machines and folders, or Antigravity's. In the merged layout, the CLI last used
   * (the one a new chat starts with: sidebar-merge.ts draftMember). */
  sidebarAgent: AgentKind;
  /** Settings › Project folders › Sidebar layout: each CLI's machines and folders on its own activity bar view
   * ("separate"), or all three in one tree (sidebar-merge.ts). None: not chosen yet, shown as separate while the
   * first-launch question (SidebarLayoutPrompt.tsx) asks; a profile from before the choice existed has none either. */
  sidebarLayout?: SidebarLayout;
  sidebarFolds: SidebarFolds;
  /** Selected account key per CLI shown in the sidebar bottom-left subscription quota bar (defaults to first added). */
  sidebarQuotaAccounts: Partial<Record<CliKind, string>>;
  /** Preferred Antigravity quota group shown in the compact sidebar quota bar ("gemini" or "3p"). */
  sidebarAgyQuotaGroup: "gemini" | "3p";
  split: boolean;
  direction: SplitDirection;
  ratio: number;
  active: ChatView;
  panes: Record<ChatView, ChatTarget | null>;
  /** Each pane's open conversations, in tab order; `panes[view]` is the shown one (chat-tabs.ts). */
  tabs: Record<ChatView, ChatTarget[]>;
  projectOrder: string[];
  machineOrder: string[];
  connections: ConnectionProfile[];
  /** Conversations hidden from the sidebar; restorable from Settings → 回收站. */
  archivedSessions: ArchivedSession[];
  pinnedSessions: PinnedSession[];
  /** A single click opens a conversation, file or task in the pane's one preview tab, which the next one replaces
   * (VS Code's workbench.editor.enablePreview); off: every open keeps its tab. Settings › Chat layout. */
  previewTabs: boolean;
  /** The note on preview tabs (T04) was shown, once, when the first preview tab appeared. */
  previewTabsHinted: boolean;
  /** Which layout defaults the saved values were chosen under (layoutRevision). */
  layoutRev: number;
  /** The active conversation's side panel mirror (kept for backwards compatibility). */
  side: SidePanel;
  /** Per-conversation side panels keyed by sessionScopeKey(chat): activity, files and open docs belong to each chat. */
  sidePanels: Record<string, SidePanel>;
}
export const defaultFontSize = 18;
export const composerLineRange = { min: 3, max: 30 } as const;
export const rowSpacingRange = { min: 80, max: 150, step: 5 } as const;
export const defaultAppearance = {
  theme: "system",
  colorTheme: "paper",
  fontSource: "lectern",
  customUiFont: "",
  customMonoFont: "",
  glass: "auto",
  fontSize: defaultFontSize,
  rowSpacing: 100,
  composerMaxLines: 10,
  replyDetail: "compact",
  showThinkingAsText: false,
  showCacheTtl: true,
  showSubscriptionQuota: true,
  completionSound: false,
  quotaTimeZone: "",
} as const;
export const defaultSessionOptions = { settingSwitch: "inline", enableWorkflows: true, promptCacheTtlPreset: "default", dialogHooks: false, codexAsyncQuestions: true, warnSettingsOverrides: true, defaultLaunchMode: defaultLaunchModes(), autoCompactThresholds: defaultAutoCompactThresholds() } as const;
const defaults: DesktopState = {
  ...defaultAppearance,
  ...defaultSessionOptions,
  ...defaultChatLayout,
  ...defaultPreview,
  pet: defaultPetPreferences,
  historyPageMiB: DEFAULT_HISTORY_PAGE_MIB,
  sidebarOpen: true,
  sidebarSort: "projects",
  sidebarResumedOnly: false,
  sidebarInitialCount: DEFAULT_SIDEBAR_INITIAL_COUNT,
  sidebarMoreCount: DEFAULT_SIDEBAR_MORE_COUNT,
  sidebarAgent: "claude",
  sidebarFolds: noFolds,
  sidebarQuotaAccounts: {},
  sidebarAgyQuotaGroup: "gemini",
  split: false,
  direction: "columns",
  ratio: 0.5,
  active: "primary",
  panes: { primary: null, secondary: null },
  tabs: { primary: [], secondary: [] },
  projectOrder: [],
  machineOrder: [],
  connections: [],
  archivedSessions: [],
  pinnedSessions: [],
  previewTabs: true,
  previewTabsHinted: false,
  layoutRev: layoutRevision,
  codexQuestionsRev: codexQuestionsRevision,
  side: defaultSidePanel,
  sidePanels: {},
};
export const desktopPreferencesKey = "lectern.desktop.preferences.v1";
export const conversationPanelsKey = "lectern.conversation-panels.v1";
let activeWindowId = "main";
export const currentWindowId = () => activeWindowId;
const listeners = new Set<() => void>();
const bounded = (value: unknown, min: number, max: number, fallback: number) =>
  typeof value === "number" && Number.isFinite(value)
    ? Math.min(max, Math.max(min, value))
    : fallback;
/** A slider's value: bounded, then on one of its steps. */
const stepped = (value: unknown, { min, max, step }: { min: number; max: number; step: number }, fallback: number) =>
  min + Math.round((bounded(value, min, max, fallback) - min) / step) * step;

function target(value: unknown): ChatTarget | null {
  if (!value || typeof value !== "object") return null;
  const row = value as Partial<ChatTarget>;
  return typeof row.workspaceId === "string" &&
    typeof row.sessionId === "string" &&
    typeof row.title === "string"
    ? {
        workspaceId: row.workspaceId,
        sessionId: row.sessionId,
        title: row.title,
        ...(row.draft === true && row.sessionId === "" && { draft: true as const }),
        // Tabs saved before preview tabs have none: they all stay (T04).
        ...(row.preview === true && { preview: true as const }),
        ...(row.workspaceId === SPECIAL_TAB_WORKSPACE && (row.sessionId === "settings" || row.sessionId === "usage")
          && { special: row.sessionId as SpecialTabKind }),
      }
    : null;
}
const maxTabs = 200;
const maxSavedPanels = 200;
const targets = (value: unknown): ChatTarget[] => Array.isArray(value)
  ? value.map(target).filter((tab): tab is ChatTarget => !!tab).slice(0, maxTabs) : [];

const text = (value: unknown, max = 4096): value is string => typeof value === "string" && value.length > 0 && value.length <= max;
function sideTab(value: unknown): SideTab | null {
  if (!value || typeof value !== "object") return null;
  const row = value as Record<string, unknown>, owner = row.owner as Record<string, unknown> | undefined;
  if (!text(row.key) || !(sideTabKinds as readonly unknown[]).includes(row.kind) || typeof row.title !== "string") return null;
  const lines = Array.isArray(row.lines) && row.lines.length === 2 && row.lines.every(n => Number.isInteger(n) && n > 0) ? row.lines as [number, number] : undefined;
  return {
    key: row.key, kind: row.kind as SideTabKind, title: row.title,
    ...(owner && typeof owner === "object" && typeof owner.workspaceId === "string" && typeof owner.sessionId === "string"
      && { owner: { workspaceId: owner.workspaceId, sessionId: owner.sessionId } }),
    ...(text(row.path) && { path: row.path }),
    ...(lines && { lines }),
    ...(row.preview === true && { preview: true as const }),
    ...(Array.isArray(row.expanded) && { expanded: row.expanded.filter(item => text(item)).slice(0, 1000) as string[] }),
  };
}
function sideGroup(value: unknown): SideGroup {
  const row = value && typeof value === "object" ? value as Record<string, unknown> : {};
  const tabs = Array.isArray(row.tabs) ? row.tabs.map(sideTab).filter((tab): tab is SideTab => !!tab).slice(0, maxTabs) : [];
  return { tabs, shown: text(row.shown) ? row.shown : null };
}
const sideWidth = (value: unknown) => Number.isInteger(value) && (value as number) >= 200 && (value as number) <= 4000 ? value as number : undefined;
const sideHeight = (value: unknown) => Number.isInteger(value) && (value as number) >= 160 && (value as number) <= 2400 ? value as number : undefined;
const sideLayoutPref = (value: unknown): SessionLayoutPreference | undefined =>
  value === "auto" || value === "side" || value === "stack" ? value : undefined;
/**
 * The stored side panel; anything malformed takes its default. Before UI v3 the file preview kept only its width, under
 * a key of its own (`legacyWidth`, ArtifactDrawer's 'lectern.artifact.width').
 */
export function sidePanelOf(value: unknown, legacyWidth?: string | null): SidePanel {
  const row = value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
  const groups = Array.isArray(row?.groups) && row.groups.length ? row.groups.slice(0, 2).map(sideGroup) : [{ tabs: [], shown: null }];
  const width = sideWidth(row ? row.width : legacyWidth == null ? undefined : Number(legacyWidth)), widthColumns = sideWidth(row?.widthColumns);
  const height = sideHeight(row?.height), layout = sideLayoutPref(row?.layout);
  return normalizedSide({
    open: row?.open === true,
    groups: groups as SidePanel["groups"],
    active: row?.active === 1 ? 1 : 0,
    direction: row?.direction === "columns" ? "columns" : "rows",
    ratio: bounded(row?.ratio, 0.2, 0.8, 0.5),
    ...(width && { width }),
    ...(widthColumns && { widthColumns }),
    ...(height && { height }),
    ...(layout && { layout }),
  });
}
function sidePanelsOf(value: unknown): Record<string, SidePanel> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const result: Record<string, SidePanel> = {};
  for (const [scope, raw] of Object.entries(value as Record<string, unknown>).slice(-maxSavedPanels)) {
    if (!scope || scope.length > 2048 || scope === "__proto__") continue;
    const panel = sidePanelOf(raw);
    if (panel.groups.some(g => g.tabs.length) || panel.width || panel.widthColumns || panel.height || panel.layout) result[scope] = panel;
  }
  return result;
}
function migrateLegacySide(legacy: SidePanel, activeScope?: string): Record<string, SidePanel> {
  if (!legacy.groups.some(g => g.tabs.length)) return {};
  const buckets = new Map<string, SideTab[]>();
  for (const group of legacy.groups) {
    for (const tab of group.tabs) {
      const scope = tab.owner ? sessionScopeKey(tab.owner) : activeScope;
      if (!scope) continue;
      const list = buckets.get(scope) ?? [];
      list.push(tab);
      buckets.set(scope, list);
    }
  }
  const result: Record<string, SidePanel> = {};
  for (const [scope, tabs] of buckets) {
    const shown = legacy.groups[legacy.active]?.shown;
    result[scope] = normalizedSide({
      ...legacy,
      groups: [{ tabs, shown: shown && tabs.some(t => t.key === shown) ? shown : (tabs[0]?.key ?? null) }],
      active: 0,
    });
  }
  return result;
}
/** The side panel without the tabs of conversations `open` says are no longer open in either pane (a file's tab has no
 * owner and stays). The same object when none goes. */
export function sideWithOwners(panel: SidePanel, open: (owner: SideOwner) => boolean): SidePanel {
  if (!panel.groups.some(group => group.tabs.some(tab => tab.owner && !open(tab.owner)))) return panel;
  const groups = panel.groups.map(group => {
    const at = group.tabs.findIndex(tab => tab.key === group.shown);
    const tabs = group.tabs.filter(tab => !tab.owner || open(tab.owner));
    if (tabs.length === group.tabs.length) return group;
    // The shown tab gone: the nearest one still there to its right, else to its left.
    const shown = tabs.some(tab => tab.key === group.shown) ? group.shown
      : group.tabs.slice(at + 1).find(tab => tabs.includes(tab))?.key ?? group.tabs.slice(0, Math.max(at, 0)).reverse().find(tab => tabs.includes(tab))?.key ?? null;
    return { tabs, shown };
  });
  return normalizedSide({ ...panel, groups: groups as SidePanel["groups"] });
}
export function validHost(host: string) {
  return (
    host.length <= 255 &&
    /^(?:[A-Za-z0-9_][A-Za-z0-9_.-]*@)?[A-Za-z0-9_\[][A-Za-z0-9_.:\[\]-]*$/.test(
      host,
    )
  );
}
function pinnedSessionsOf(value: unknown): PinnedSession[] {
  if (!Array.isArray(value)) return [];
  const rows: PinnedSession[] = [], seen = new Set<string>();
  for (const item of value) {
    if (!item || typeof item !== "object") continue;
    const { workspaceId, sessionId, title, pinnedAt } = item;
    if (typeof workspaceId !== "string" || typeof sessionId !== "string"
      || typeof title !== "string" || typeof pinnedAt !== "string") continue;
    const key = archiveKey(workspaceId, sessionId);
    if (seen.has(key)) continue;
    seen.add(key);
    rows.push({ workspaceId, sessionId, title, pinnedAt });
    if (rows.length === maxPinnedSessions) break;
  }
  return rows;
}
/** The state with its tabs matching its panes (preferences from before the tabs have none), and without side panel tabs of
 * conversations no longer open in a pane (T01: a conversation's last tab closed, or a preview tab replaced). */
function activeScopeOf(layout: Pick<DesktopState, "active" | "split" | "panes">): string | undefined {
  const view: ChatView = layout.split ? layout.active : "primary";
  return sessionScopeKey(layout.panes[view]);
}
function withTabs(layout: DesktopState, previous?: DesktopState): DesktopState {
  const shown = layout.panes.primary;
  const selected = previous && !previous.split && !layout.split && previous.tabs === layout.tabs
    && (!shown || previous.panes.primary === shown || layout.tabs.primary.includes(shown));
  const tabs = selected ? layout.tabs : normalizedTabs(layout);
  let next = tabs === layout.tabs ? layout : { ...layout, tabs };
  let open: Set<string> | undefined;
  const owns = (owner: SideOwner) => {
    open ??= new Set([...tabs.primary, ...next.split ? tabs.secondary : []].map(tab => archiveKey(tab.workspaceId, tab.sessionId)));
    return open.has(archiveKey(owner.workspaceId, owner.sessionId));
  };
  const scope = activeScopeOf(next);
  if (scope && next.sidePanels[scope]) {
    const pruned = sideWithOwners(next.sidePanels[scope], owns);
    if (pruned !== next.sidePanels[scope]) next = { ...next, sidePanels: { ...next.sidePanels, [scope]: pruned } };
  }
  const scoped = scope ? next.sidePanels[scope] ?? defaultSidePanel : defaultSidePanel;
  const side = scope ? scoped : sideWithOwners(next.side, owns);
  return side === next.side ? next : { ...next, side };
}
export function loadDesktopState(storage?: Pick<Storage, "getItem">): DesktopState {
  try {
    const store = storage ?? window.localStorage;
    const p = JSON.parse(store.getItem(desktopPreferencesKey) ?? "null");
    const legacy = () => { try { return store.getItem(legacyExpandedKey); } catch { return null; } };
    const legacyWidth = () => { try { return store.getItem(legacyArtifactWidthKey); } catch { return null; } };
    const sharedPanels = () => {
      try { return sidePanelsOf(JSON.parse(store.getItem(conversationPanelsKey) ?? "null")); }
      catch { return {}; }
    };
    if (!p || typeof p !== "object") return {
      ...defaults, sidebarFolds: sidebarFoldsOf(undefined, legacy()), side: sidePanelOf(undefined, legacyWidth()),
      sidePanels: sharedPanels(),
    };
    // Each setting is read independently: a missing or invalid one takes its default.
    const layout = { ...defaultChatLayout };
    for (const { key, min, max, step } of chatLayoutRanges) {
      const value = bounded(p[key], min, max, layout[key]);
      layout[key] = min + Math.round((value - min) / step) * step;
    }
    const preview = { ...defaultPreview };
    for (const { key, min, max, step } of previewRanges) {
      const value = bounded(p[key], min, max, preview[key]);
      preview[key] = min + Math.round((value - min) / step) * step;
    }
    for (const { key } of previewToggles) preview[key] = typeof p[key] === "boolean" ? p[key] : defaultPreview[key];
    // Saved before the denser defaults: a value still at the old default takes the new one; one the user chose stays.
    if (!(Number.isInteger(p.layoutRev) && p.layoutRev >= 1))
      for (const [key, old] of Object.entries(previewDefaultsBefore) as [keyof typeof previewDefaultsBefore, number][])
        if (preview[key] === old) preview[key] = defaultPreview[key];
    const colorTheme: unknown = p.colorTheme === "lagoon" ? "sky" : p.colorTheme;
    return withTabs({
      ...layout,
      ...preview,
      theme: p.theme === "dark" || p.theme === "light" ? p.theme : "system",
      colorTheme: isPreset(colorTheme) || isCustomThemeId(colorTheme) ? colorTheme : defaultAppearance.colorTheme,
      ...fontChoiceOf(p),
      glass: glassPreferenceOf(p.glass),
      pet: petPreferencesOf(p.pet),
      fontSize: bounded(p.fontSize, 14, 20, defaultFontSize),
      rowSpacing: stepped(p.rowSpacing, rowSpacingRange, defaultAppearance.rowSpacing),
      composerMaxLines: Math.round(bounded(p.composerMaxLines, composerLineRange.min, composerLineRange.max, defaultAppearance.composerMaxLines)),
      replyDetail: p.replyDetail === "individual" ? "individual" : defaultAppearance.replyDetail,
      showThinkingAsText: p.showThinkingAsText === true,
      settingSwitch: p.settingSwitch === "menu" ? "menu" : defaultSessionOptions.settingSwitch,
      enableWorkflows: p.enableWorkflows !== false,
      // Development builds of 0.2.2 stored two separate choices; a pair that is a preset carries over.
      promptCacheTtlPreset: "promptCacheTtlPreset" in p ? promptCacheTtlPreset(p.promptCacheTtlPreset)
        : promptCacheTtlPresetOf(p.promptCacheTtl, p.subagentPromptCacheTtl),
      dialogHooks: p.dialogHooks === true,
      // Saved while off was the default (0.5.0-beta.1, beta.2 save every preference): nobody chose it, the new default holds.
      codexAsyncQuestions: Number.isInteger(p.codexQuestionsRev) && p.codexQuestionsRev >= codexQuestionsRevision ? p.codexAsyncQuestions !== false : true,
      codexQuestionsRev: codexQuestionsRevision,
      defaultLaunchMode: defaultLaunchModesOf(p.defaultLaunchMode),
      autoCompactThresholds: autoCompactThresholdsOf(p.autoCompactThresholds),
      warnSettingsOverrides: p.warnSettingsOverrides !== false,
      historyPageMiB: historyPageSizeMiB(p.historyPageMiB),
      showCacheTtl: p.showCacheTtl !== false,
      showSubscriptionQuota: p.showSubscriptionQuota !== false,
      completionSound: p.completionSound === true,
      quotaTimeZone: zonePreference(p.quotaTimeZone),
      sidebarOpen: p.sidebarOpen !== false,
      sidebarSort: p.sidebarSort === "recent" || p.sidebarSort === "priority" ? p.sidebarSort : defaults.sidebarSort,
      sidebarResumedOnly: p.sidebarResumedOnly === true,
      sidebarInitialCount: sidebarInitialCount(p.sidebarInitialCount),
      sidebarMoreCount: sidebarMoreCount(p.sidebarMoreCount),
      sidebarAgent: isShownCli(p.sidebarAgent) ? p.sidebarAgent : "claude",
      ...isSidebarLayout(p.sidebarLayout) && { sidebarLayout: p.sidebarLayout },
      sidebarFolds: sidebarFoldsOf(p.sidebarFolds, "sidebarFolds" in p ? null : legacy()),
      sidebarQuotaAccounts: (() => {
        const raw = p.sidebarQuotaAccounts;
        if (!raw || typeof raw !== "object") return {};
        const out: Partial<Record<CliKind, string>> = {};
        for (const cli of ["claude", "agy", "codex"] as const) {
          if (typeof raw[cli] === "string" && raw[cli]) out[cli] = raw[cli];
        }
        return out;
      })(),
      sidebarAgyQuotaGroup: p.sidebarAgyQuotaGroup === "3p" ? "3p" : "gemini",
      // In-window split has been retired in favor of Chrome-style multi-window splitting:
      // migrate any persisted secondary pane tabs into primary so nothing is lost on upgrade.
      split: false,
      direction: "columns",
      ratio: bounded(p.ratio, 0.25, 0.75, 0.5),
      active: "primary",
      ...(() => {
        const primaryTabs = targets(p.tabs?.primary);
        const secondaryTabs = p.split === true ? targets(p.tabs?.secondary) : [];
        const mergedTabs = [...primaryTabs];
        const pushUnique = (tab: ChatTarget | null, front = false) => {
          if (!tab || mergedTabs.some(existing => existing.workspaceId === tab.workspaceId && existing.sessionId === tab.sessionId)) return;
          if (front) mergedTabs.unshift(tab); else mergedTabs.push(tab);
        };
        for (const tab of secondaryTabs) pushUnique(tab);
        const primaryPane = target(p.panes?.primary) ?? target(p.panes?.secondary);
        if (p.split === true) {
          pushUnique(primaryPane, true);
          pushUnique(target(p.panes?.secondary));
        }
        return {
          panes: { primary: primaryPane, secondary: null },
          tabs: { primary: mergedTabs, secondary: [] },
        };
      })(),
      projectOrder: Array.isArray(p.projectOrder)
        ? p.projectOrder.filter((s: unknown) => typeof s === "string")
        : [],
      machineOrder: Array.isArray(p.machineOrder)
        ? p.machineOrder.filter((s: unknown) => typeof s === "string")
        : [],
      connections: Array.isArray(p.connections)
        ? p.connections.filter(
            (c: ConnectionProfile) =>
              c &&
              typeof c.id === "string" &&
              typeof c.name === "string" &&
              typeof c.host === "string" &&
              validHost(c.host) &&
              (c.port === undefined ||
                (Number.isInteger(c.port) && c.port > 0 && c.port <= 65535)) &&
              (c.agent === undefined || isCliAgent(c.agent)),
          )
        : [],
      archivedSessions: Array.isArray(p.archivedSessions)
        ? p.archivedSessions.filter((a: ArchivedSession) => a && typeof a.workspaceId === "string" && typeof a.sessionId === "string"
            && typeof a.title === "string" && typeof a.archivedAt === "string").slice(-5000)
        : [],
      pinnedSessions: pinnedSessionsOf(p.pinnedSessions),
      previewTabs: p.previewTabs !== false,
      previewTabsHinted: p.previewTabsHinted === true,
      layoutRev: layoutRevision,
      side: sidePanelOf(p.side, "side" in p ? null : legacyWidth()),
      sidePanels: (() => {
        const mergedPanels = { ...sidePanelsOf(p.sidePanels), ...sharedPanels() };
        if (Object.keys(mergedPanels).length) return mergedPanels;
        const legacySide = sidePanelOf(p.side, "side" in p ? null : legacyWidth());
        const panes = { primary: target(p.panes?.primary), secondary: target(p.panes?.secondary) };
        const view: ChatView = p.split === true && p.active === "secondary" ? "secondary" : "primary";
        return migrateLegacySide(legacySide, sessionScopeKey(panes[view]));
      })(),
    });
  } catch {
    return defaults;
  }
}
let state = loadDesktopState();
/** Whether the user left anything opened or closed in the sidebar before this launch: only an
 * untouched tree opens the restored chat's folder by itself. */
export const foldsKept = (folds: SidebarFolds) => folds.expandedFolders.length > 0 || folds.collapsedMachines.length > 0
  || folds.collapsedGroups.length > 0 || Object.keys(folds.folderListed).length > 0 || Object.keys(folds.groupListed).length > 0;
export const sidebarFoldsKept = foldsKept(state.sidebarFolds);
export const desktopState = () => state;
export const subscribeDesktop = (fn: () => void) => {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
};
export const useDesktopState = () =>
  useSyncExternalStore(subscribeDesktop, desktopState);

// Switching tabs in the main window should not make every other window
// restore hundreds of panels, apply fonts or redraw a transcript.
function sharedPreferences(text: string) {
  const prefs = JSON.parse(text);
  for (const key of windowOnlyKeys) delete prefs[key];
  return JSON.stringify(prefs);
}

/** Synchronize shared preferences while retaining this window's layout. */
export function reloadDesktopThemePreferences(event?: StorageEvent) {
  if (event?.key === desktopPreferencesKey && event.oldValue && event.newValue) {
    try {
      if (sharedPreferences(event.oldValue) === sharedPreferences(event.newValue)) return;
    } catch { /* use the normal recovery path for malformed preferences */ }
  }
  const fresh = loadDesktopState();
  const next = withTabs({
    ...fresh,
    tabs: state.tabs,
    panes: state.panes,
    split: state.split,
    direction: state.direction,
    ratio: state.ratio,
    active: state.active,
    sidebarOpen: state.sidebarOpen,
  });
  state = next;
  listeners.forEach(fn => fn());
}

/** Apply per-window bootstrap from Electron main once at startup (main keeps its stored session, secondary starts clean). */
export function initWindowBootstrap(bootstrap: WindowBootstrap) {
  activeWindowId = bootstrap.windowId || "main";
  if (bootstrap.primary) return;
  const initialTab = bootstrap.initialTab ? target(bootstrap.initialTab) : null;
  const previous = state.sidePanels;
  let sidePanels = previous;
  const scope = sessionScopeKey(initialTab);
  if (scope && bootstrap.initialSidePanel !== undefined) {
    sidePanels = { ...previous, [scope]: sidePanelOf(bootstrap.initialSidePanel) };
  }
  state = withTabs({
    ...state,
    sidebarOpen: bootstrap.initialSidebarOpen ?? false,
    split: false,
    active: "primary",
    tabs: { primary: initialTab ? [initialTab] : [], secondary: [] },
    panes: { primary: initialTab, secondary: null },
    sidePanels,
  });
  persistDesktop(state, { tabs: state.tabs, sidePanels }, previous);
  listeners.forEach(fn => fn());
}

/** Every preview tab kept: the panes' and every conversation side panel's groups'. */
function keptPreviews(layout: DesktopState): Pick<DesktopState, "tabs" | "panes" | "side" | "sidePanels"> {
  const kept = (chat: ChatTarget) => { if (!chat.preview) return chat; const { preview: _, ...rest } = chat; return rest; };
  const keptTab = (tab: SideTab) => { if (!tab.preview) return tab; const { preview: _, ...rest } = tab; return rest; };
  const keepPanel = (panel: SidePanel): SidePanel => {
    if (!panel.groups.some(group => group.tabs.some(tab => tab.preview))) return panel;
    const groups = panel.groups.map(group => ({ ...group, tabs: group.tabs.map(keptTab) })) as SidePanel["groups"];
    return { ...panel, groups };
  };
  let sidePanels = layout.sidePanels;
  for (const [scope, panel] of Object.entries(layout.sidePanels)) {
    const kept = keepPanel(panel);
    if (kept === panel) continue;
    if (sidePanels === layout.sidePanels) sidePanels = { ...sidePanels };
    sidePanels[scope] = kept;
  }
  return {
    tabs: { primary: layout.tabs.primary.map(kept), secondary: layout.tabs.secondary.map(kept) },
    panes: { primary: layout.panes.primary && kept(layout.panes.primary), secondary: layout.panes.secondary && kept(layout.panes.secondary) },
    side: keepPanel(layout.side),
    sidePanels,
  };
}
const windowOnlyKeys = new Set(["tabs", "panes", "split", "direction", "ratio", "active", "sidebarOpen"]);
// Older releases embedded the same panels in the primary preferences. Save
// their merged view before the first write that removes the embedded copy.
let savedPrimary = false;
type Panels = DesktopState["sidePanels"];
let lastWrite: { text: string; panels: Panels } | undefined;
let pendingPanels: Panels | undefined;
function persistPanels(previous: Panels, next: Panels, migrate: boolean) {
  const saved = localStorage.getItem(conversationPanelsKey);
  let current: Panels | undefined;
  if (saved && lastWrite?.text === saved) current = lastWrite.panels;
  else if (saved) {
    try {
      const raw = JSON.parse(saved);
      if (raw && typeof raw === "object" && !Array.isArray(raw)) current = sidePanelsOf(raw);
    } catch { /* recover from our in-memory view */ }
  }
  // Another window may have saved its panel before our storage event arrived.
  // Only change the scopes touched here, keeping the latest ones for restart.
  const panels = { ...(!current || migrate ? next : {}), ...current };
  for (const key of Object.keys(previous)) if (!Object.hasOwn(next, key)) delete panels[key];
  for (const [key, panel] of Object.entries(next)) if (panel !== previous[key]) {
    delete panels[key];
    panels[key] = panel;
  }
  const keys = Object.keys(panels);
  for (let i = 0; i < keys.length - maxSavedPanels; i++) delete panels[keys[i]];
  const text = JSON.stringify(panels);
  if (text !== saved) localStorage.setItem(conversationPanelsKey, text);
  lastWrite = { text, panels };
}
function persistDesktop(next: DesktopState, patch: Partial<DesktopState>, previous: DesktopState["sidePanels"]) {
  try {
    const main = activeWindowId === "main";
    const migrate = main && !savedPrimary;
    if (pendingPanels || next.sidePanels !== previous || (migrate && Object.keys(next.sidePanels).length)) {
      // Retain the original baseline until a write succeeds (e.g. temporary quota exhaustion).
      pendingPanels ??= previous;
      persistPanels(pendingPanels, next.sidePanels, migrate);
      pendingPanels = undefined;
    }
    const keys = Object.keys(patch);
    if (main) {
      const scoped = activeScopeOf(next);
      if (!migrate && scoped && keys.every(key => key === "side" || key === "sidePanels")) return;
      const cleanPanes = Object.fromEntries(Object.entries(next.panes).map(([view, chat]) => [view, chat && { ...chat, title: "" }]));
      localStorage.setItem(desktopPreferencesKey, JSON.stringify({
        ...next, panes: cleanPanes, sidePanels: undefined, side: scoped ? undefined : next.side,
      }));
      savedPrimary = true;
      localStorage.removeItem?.(legacyExpandedKey);
    } else {
      const changed = keys.filter(key => !windowOnlyKeys.has(key) && key !== "side" && key !== "sidePanels");
      if (!changed.length) return;
      const stored = JSON.parse(localStorage.getItem(desktopPreferencesKey) ?? "{}");
      const shared: Record<string, unknown> = { ...(stored && typeof stored === "object" ? stored : {}) };
      for (const key of changed) shared[key] = next[key as keyof DesktopState];
      localStorage.setItem(desktopPreferencesKey, JSON.stringify(shared));
    }
  } catch {
    /* Keep this window usable if storage is unavailable. */
  }
}
export function setDesktop(patch: Partial<DesktopState>) {
  const previous = state;
  state = { ...state, ...patch };
  // Preview tabs turned off: the preview tabs there are kept at once (VS Code's "Pin preview editor once user disables preview").
  if (patch.previewTabs === false) state = { ...state, ...keptPreviews(state) };
  if ("side" in patch) state = { ...state, side: normalizedSide(state.side) };
  if ("panes" in patch || "tabs" in patch || "split" in patch || "side" in patch || "sidePanels" in patch || "active" in patch) state = withTabs(state, previous);
  persistDesktop(state, patch, previous.sidePanels);
  listeners.forEach((fn) => fn());
}
export function setSidebarFolds(patch: Partial<SidebarFolds>) {
  setDesktop({ sidebarFolds: { ...state.sidebarFolds, ...patch } });
}
const toggled = <T extends string>(list: readonly T[], item: T, on: boolean) =>
  on ? [...list, item].slice(-foldLimit) : list.filter(entry => entry !== item);
export function collapseMachine(machineKey: string, collapsed: boolean) {
  if (state.sidebarFolds.collapsedMachines.includes(machineKey) !== collapsed)
    setSidebarFolds({ collapsedMachines: toggled(state.sidebarFolds.collapsedMachines, machineKey, collapsed) });
}
export function collapseGroup(group: SidebarGroup, collapsed: boolean) {
  if (state.sidebarFolds.collapsedGroups.includes(group) !== collapsed)
    setSidebarFolds({ collapsedGroups: toggled(state.sidebarFolds.collapsedGroups, group, collapsed) });
}
/** How many conversations a folder lists; none returns it to its first page. */
export function listFolder(workspaceId: string, count?: number) {
  const { [workspaceId]: _, ...others } = state.sidebarFolds.folderListed;
  setSidebarFolds({ folderListed: count ? { ...others, [workspaceId]: count } : others });
}
export function listGroup(group: SidebarGroup, count?: number) {
  const { [group]: _, ...others } = state.sidebarFolds.groupListed;
  setSidebarFolds({ groupListed: count ? { ...others, [group]: count } : others });
}
/** Drops the folds of folders and machines no longer in the sidebar; the same object when none are left over. */
export function prunedFolds(folds: SidebarFolds, workspaceIds: readonly string[], machineKeys: readonly string[]): SidebarFolds {
  const folders = new Set(workspaceIds), machines = new Set(machineKeys);
  const expandedFolders = folds.expandedFolders.filter(id => folders.has(id));
  const collapsedMachines = folds.collapsedMachines.filter(key => machines.has(key));
  const folderListed = Object.fromEntries(Object.entries(folds.folderListed).filter(([id]) => folders.has(id)));
  const same = expandedFolders.length === folds.expandedFolders.length && collapsedMachines.length === folds.collapsedMachines.length
    && Object.keys(folderListed).length === Object.keys(folds.folderListed).length;
  return same ? folds : { ...folds, expandedFolders, collapsedMachines, folderListed };
}
export function pruneSidebarFolds(workspaceIds: readonly string[], machineKeys: readonly string[]) {
  const folds = prunedFolds(state.sidebarFolds, workspaceIds, machineKeys);
  if (folds !== state.sidebarFolds) setDesktop({ sidebarFolds: folds });
}
export function sameChat(a: ChatTarget | null, b: ChatTarget | null) {
  return a?.workspaceId === b?.workspaceId && a?.sessionId === b?.sessionId;
}
/** The same conversation, and both or neither a new-chat draft. */
export function sameTarget(a: ChatTarget | null, b: ChatTarget | null) {
  return sameChat(a, b) && !!a?.draft === !!b?.draft;
}
const applyLayout = (patch: LayoutPatch) => { if (Object.keys(patch).length) setDesktop(patch); };
/**
 * What `view` shows instead of its shown tab, in that tab (see chat-tabs.ts `replacedTab`): the
 * pane following its own conversation (a new id, a started draft) or going back and forth.
 */
export function showChat(view: ChatView, chat: ChatTarget | null) {
  const shown = state.panes[view];
  // Never let an asynchronous conversation/folder update hijack an active special tab (Settings / Usage).
  if (shown && isSpecialTab(shown) && chat && !isSpecialTab(chat)) {
    const ret = specialTabReturn[view];
    if (ret && !isSpecialTab(ret)) {
      const idx = state.tabs[view].findIndex(item => sameChat(item, ret));
      const updated: ChatTarget = { ...chat, title: chat.title || ret.title, ...(state.tabs[view][idx]?.preview && { preview: true }) };
      specialTabReturn[view] = updated;
      if (idx >= 0) {
        const nextTabs = state.tabs[view].slice();
        nextTabs[idx] = updated;
        applyLayout({ tabs: { ...state.tabs, [view]: nextTabs } });
      }
    }
    return;
  }
  if (sameTarget(shown, chat) && (!chat || shown?.title === chat.title || !chat.title)) return;
  // When a draft becomes a real conversation, carry its open files/activity panel along to the new sessionId.
  if (shown?.draft && chat && !chat.draft && shown.workspaceId === chat.workspaceId && chat.sessionId) {
    const oldScope = sessionScopeKey(shown), newScope = sessionScopeKey(chat);
    if (oldScope && newScope && oldScope !== newScope && state.sidePanels[oldScope]) {
      const moved = state.sidePanels[oldScope];
      const retargeted: SidePanel = {
        ...moved,
        groups: moved.groups.map(group => ({
          ...group,
          tabs: group.tabs.map(item => item.owner && item.owner.workspaceId === chat.workspaceId && item.owner.sessionId === ""
            ? { ...item, owner: { workspaceId: chat.workspaceId, sessionId: chat.sessionId }, key: item.key.replace(`${chat.workspaceId}:`, `${chat.workspaceId}:${chat.sessionId}`) }
            : item),
        })) as SidePanel["groups"],
      };
      const nextPanels = { ...state.sidePanels, [newScope]: normalizedSide(retargeted) };
      delete nextPanels[oldScope];
      applyLayout({ ...replacedTab(state, view, chat), sidePanels: nextPanels } as Partial<DesktopState>);
      return;
    }
  }
  applyLayout(replacedTab(state, view, chat));
}
/**
 * Opens a tab of `chat` in `view`, or shows its tab there (T02). `keep` (the default): to stay, as a double click, Enter,
 * a new chat or the command center open it (a preview tab of it is kept); false: as the pane's preview tab, replacing
 * the one there, as a single click in the sidebar does. Preview tabs turned off (Settings), every open keeps.
 */
export function openChat(view: ChatView, chat: ChatTarget, { keep = true }: { keep?: boolean } = {}) {
  applyLayout(openedTab(state, view, chat, { keep: keep || !state.previewTabs }));
}
/** Remembers the tab that was active in each pane before a special tab opened, so closing it returns there. */
const specialTabReturn: Record<ChatView, ChatTarget | null> = { primary: null, secondary: null };

/** Opens (or focuses if already open) a special editor tab such as Settings or Usage. */
export function openSpecialTab(kind: SpecialTabKind, title = "") {
  const tab = specialTabTarget(kind, title);
  const existing = tabIn(state, tab);
  const view: ChatView = existing ?? (state.split ? state.active : "primary");
  const current = state.panes[view];
  if (current && !isSpecialTab(current)) specialTabReturn[view] = current;
  openChat(view, tab, { keep: true });
  focusChat(view);
}
/** The preview tab of `chat` in `view` stays (double-clicked, Keep Open, or worked in); nothing for a kept tab. */
export function keepChatTab(view: ChatView, chat: ChatTarget) {
  const patch = keptTab(state, view, chat);
  if (patch) setDesktop(patch);
}
/** Keeps `chat`'s tab wherever it is a preview tab (worked in from the sidebar: renamed, its settings file changed). */
export function keepChatTabs(chat: ChatTarget) {
  for (const view of ["primary", "secondary"] as const) keepChatTab(view, chat);
}
/** Whether `view`'s tab of `chat` is its preview tab. */
export const isPreviewTab = (layout: Pick<DesktopState, "tabs">, view: ChatView, chat: ChatTarget | null) =>
  !!chat && !!layout.tabs[view].find(tab => sameChat(tab, chat))?.preview;
export function closeChatTab(view: ChatView, chat: ChatTarget) {
  markNavigated();
  const closingShownSpecial = isSpecialTab(chat) && sameChat(state.panes[view], chat);
  const returnTo = closingShownSpecial ? specialTabReturn[view] : null;
  if (closingShownSpecial) specialTabReturn[view] = null;
  const patch = closedTab(state, view, chat);
  if (returnTo && patch.panes && patch.tabs) {
    const remaining = patch.tabs[view];
    const targetTab = remaining.find(tab => sameChat(tab, returnTo));
    if (targetTab) {
      applyLayout({ ...patch, panes: { ...patch.panes, [view]: targetTab } });
      return;
    }
  }
  applyLayout(patch);
}
export function closeOtherChatTabs(view: ChatView, keep: ChatTarget, which: "others" | "right") {
  markNavigated();
  applyLayout(closedOtherTabs(state, view, keep, which));
}
/** Moves the tab of `chat` to `index` of `view` (a drag onto a tab strip) and shows it there. */
export function placeChatTab(chat: ChatTarget, view: ChatView, index?: number) {
  markNavigated();
  applyLayout(placedTab(state, chat, view, index));
}
/** The pane with a tab of this conversation, shown or not. */
export const chatTabIn = (chat: ChatTarget) => tabIn(state, chat);
/** Each tab named as its folder lists the conversation now (chat-tabs.ts retitledTabs), kept for the next start. */
export function retitleTabs(titleOf: (chat: ChatTarget) => string | undefined) {
  const patch = retitledTabs(state, titleOf);
  if (patch) setDesktop(patch);
}
export function focusChat(view: ChatView) {
  if (view !== state.active) setDesktop({ active: view });
}
/** The pane already showing this conversation, if any (only the primary one when not split). */
export function shownIn(layout: Pick<DesktopState, "split" | "panes">, chat: ChatTarget): ChatView | undefined {
  if (sameChat(layout.panes.primary, chat)) return "primary";
  if (layout.split && sameChat(layout.panes.secondary, chat)) return "secondary";
  return undefined;
}
// A tab strip can show a local drag target before the browser exposes its payload.
let draggedChat: ChatTarget | null = null;
export function beginChatDrag(data: DataTransfer, chat: ChatTarget, readingPosition?: unknown) {
  const scope = sessionScopeKey(chat);
  const panel = scope ? state.sidePanels[scope] : undefined;
  data.setData(chatDragType, JSON.stringify({
    ...chat,
    sourceWindowId: activeWindowId,
    ...(panel ? { sidePanel: panel } : {}),
    ...(readingPosition ? { readingPosition } : {}),
  }));
  data.effectAllowed = "copyMove";
  draggedChat = chat;
}
export function endChatDrag() { draggedChat = null; }
export const currentChatDrag = () => draggedChat;
export const chatDragType = "application/x-lectern-chat";
export const workspaceDragType = "application/x-lectern-workspace";
export const machineDragType = "application/x-lectern-machine";
export interface DraggedChatPayload { chat: ChatTarget; sourceWindowId?: string; sidePanel?: unknown; readingPosition?: SavedReadingPosition }
export function draggedChatPayload(text: string): DraggedChatPayload | null {
  try {
    const raw = JSON.parse(text);
    const chat = target(raw);
    if (!chat) return null;
    const { preview: _, ...kept } = chat;
    const rp = sanitizeReadingPosition(raw.readingPosition);
    return {
      chat: kept,
      ...(typeof raw?.sourceWindowId === "string" ? { sourceWindowId: raw.sourceWindowId } : {}),
      ...(raw?.sidePanel !== undefined ? { sidePanel: raw.sidePanel } : {}),
      ...(rp ? { readingPosition: rp } : {}),
    };
  } catch {
    return null;
  }
}

/** Per-conversation side panel lookup (belongs strictly to each conversation tab). */
export function sidePanelFor(layout: Pick<DesktopState, "sidePanels" | "side">, scope: string | undefined): SidePanel {
  if (!scope) return defaultSidePanel;
  return layout.sidePanels[scope] ?? defaultSidePanel;
}
export function updateSidePanelFor(scope: string | undefined, change: (panel: SidePanel) => SidePanel) {
  if (!scope) return;
  const current = state.sidePanels[scope] ?? defaultSidePanel;
  const next = change(current);
  if (next === current) return;
  // withTabs selects the active scope; a second “side” patch would normalize twice.
  setDesktop({ sidePanels: { ...state.sidePanels, [scope]: normalizedSide(next) } });
}
/** The active conversation's side panel (legacy accessor kept for compatibility). */
export const sidePanel = (layout: Pick<DesktopState, "side" | "sidePanels" | "active" | "split" | "panes"> = state) => {
  const scope = activeScopeOf(layout);
  return scope ? sidePanelFor(layout, scope) : layout.side;
};
/** Changes the active conversation's side panel; the result is made whole (normalizedSide) and saved. */
export function updateSidePanel(change: (panel: SidePanel) => SidePanel) {
  const scope = activeScopeOf(state);
  if (scope) { updateSidePanelFor(scope, change); return; }
  const side = change(state.side);
  if (side !== state.side) setDesktop({ side });
}
/** Build a non-destructive transfer payload (tab + side panel) before committing a detach or cross-window merge. */
export function snapshotTabState(tab: ChatTarget): { tab: WindowTabSummary; sidePanel?: SidePanel } {
  const scope = sessionScopeKey(tab);
  const panel = scope ? state.sidePanels[scope] : undefined;
  const summary: WindowTabSummary = {
    workspaceId: tab.workspaceId,
    sessionId: tab.sessionId,
    title: tab.title,
    ...(tab.draft ? { draft: true as const } : {}),
    ...(tab.special ? { special: tab.special } : {}),
  };
  return { tab: summary, ...(panel ? { sidePanel: panel } : {}) };
}
/** Receive a tab transferred from another window into the active pane at `insertIndex`. */
export function receiveTabState(payload: { tab: WindowTabSummary; sidePanel?: unknown; insertIndex?: number }, targetView?: ChatView) {
  const chat = target(payload.tab);
  if (!chat) return;
  const view: ChatView = targetView ?? (state.split ? state.active : "primary");
  const scope = sessionScopeKey(chat);
  // Subscribers discard reading positions for tabs that have closed. Publish the
  // transferred panel and its tab together so the seeded position survives.
  markNavigated();
  setDesktop({
    ...placedTab(state, chat, view, payload.insertIndex),
    ...(scope && payload.sidePanel !== undefined && {
      sidePanels: { ...state.sidePanels, [scope]: sidePanelOf(payload.sidePanel) },
    }),
  });
}
export function removeTabByTarget(targetChat: { workspaceId: string; sessionId: string; special?: SpecialTabKind }) {
  const probe: ChatTarget = { workspaceId: targetChat.workspaceId, sessionId: targetChat.sessionId, title: "", ...(targetChat.special ? { special: targetChat.special } : {}) };
  const inView = tabIn(state, probe);
  if (inView) closeChatTab(inView, probe);
}
export function orderProjects<T extends { id: string }>(
  projects: T[],
  order: string[],
) {
  const rank = new Map(order.map((id, i) => [id, i]));
  return [...projects].sort(
    (a, b) => (rank.get(a.id) ?? Infinity) - (rank.get(b.id) ?? Infinity),
  );
}
/** Moves folder `from` to where `to` is among `ids` (one CLI's folders in their order). When `edge` is given,
 * places `from` directly before or after `to` to match the drop indicator; otherwise keeps legacy swap semantics. */
export function moveProject(
  ids: string[],
  from: string,
  to: string,
  edge?: "before" | "after",
) {
  if (from === to || !ids.includes(from) || !ids.includes(to)) return;
  const next = ids.filter((id) => id !== from);
  const at = edge ? next.indexOf(to) + (edge === "after" ? 1 : 0) : ids.indexOf(to);
  next.splice(at, 0, from);
  setDesktop({ projectOrder: reorderedWithin(state.projectOrder, ids, next) });
}
export function orderMachines<T extends { key: string }>(machines: T[], order: string[]) {
  const rank = new Map(order.map((key, i) => [key, i]));
  return [...machines].sort((a, b) => (rank.get(a.key) ?? Infinity) - (rank.get(b.key) ?? Infinity));
}
export function moveMachine(keys: string[], from: string, to: string, edge?: "before" | "after") {
  if (from === to || !keys.includes(from) || !keys.includes(to)) return;
  const next = keys.filter((key) => key !== from);
  const at = edge ? next.indexOf(to) + (edge === "after" ? 1 : 0) : keys.indexOf(to);
  next.splice(at, 0, from);
  setDesktop({ machineOrder: reorderedWithin(state.machineOrder, keys, next) });
}
/** The project order `order` with the places of `ids` (in that order there, the unranked ones after) refilled by `next`. */
export function reorderedWithin(order: readonly string[], ids: readonly string[], next: readonly string[]): string[] {
  const moved = new Set(ids), full = [...order, ...ids.filter(id => !order.includes(id))];
  let index = 0;
  return full.map(id => moved.has(id) ? next[index++] : id);
}
export function isPinned(layout: Pick<DesktopState, "pinnedSessions">, workspaceId: string, sessionId: string): boolean {
  const key = archiveKey(workspaceId, sessionId);
  return layout.pinnedSessions.some(p => archiveKey(p.workspaceId, p.sessionId) === key);
}
export function pinSession(entry: Omit<PinnedSession, "pinnedAt">): boolean {
  if (state.pinnedSessions.length >= maxPinnedSessions) return false;
  if (isPinned(state, entry.workspaceId, entry.sessionId)) return true;
  setDesktop({ pinnedSessions: [{ ...entry, pinnedAt: new Date().toISOString() }, ...state.pinnedSessions] });
  return true;
}
export function unpinSession(workspaceId: string, sessionId: string) {
  const key = archiveKey(workspaceId, sessionId);
  const pinnedSessions = state.pinnedSessions.filter(p => archiveKey(p.workspaceId, p.sessionId) !== key);
  if (pinnedSessions.length !== state.pinnedSessions.length) setDesktop({ pinnedSessions });
}
export function archiveSession(entry: Omit<ArchivedSession, "archivedAt">) {
  const key = archiveKey(entry.workspaceId, entry.sessionId);
  const others = state.archivedSessions.filter(a => archiveKey(a.workspaceId, a.sessionId) !== key);
  setDesktop({
    archivedSessions: [...others, { ...entry, archivedAt: new Date().toISOString() }],
    pinnedSessions: state.pinnedSessions.filter(p => archiveKey(p.workspaceId, p.sessionId) !== key),
  });
}
export function restoreSessions(keys: string[]) {
  const restore = new Set(keys);
  setDesktop({ archivedSessions: state.archivedSessions.filter(a => !restore.has(archiveKey(a.workspaceId, a.sessionId))) });
}
/** Closes the tabs `gone` matches in both panes; a pane left with none shows nothing (it stays open). */
function withoutTabs(gone: (tab: ChatTarget) => boolean): Pick<DesktopState, "panes" | "tabs"> {
  let layout: DesktopState = state;
  for (const view of ["primary", "secondary"] as const)
    for (const tab of layout.tabs[view].filter(gone))
      layout = { ...layout, ...closedTab(layout, view, tab, { keepPane: true }) };
  const panes = { primary: layout.panes.primary, secondary: layout.panes.secondary };
  for (const view of ["primary", "secondary"] as const) if (panes[view] && gone(panes[view]!)) panes[view] = null;
  return { panes, tabs: layout.tabs };
}
/** Closes the tabs of folders not in `known` (removed while Lectern was closed). */
export function closeTabsOutside(known: ReadonlySet<string>) {
  const patch = withoutTabs(tab => !isSpecialTab(tab) && !known.has(tab.workspaceId));
  if (patch.tabs !== state.tabs || patch.panes.primary !== state.panes.primary || patch.panes.secondary !== state.panes.secondary) setDesktop(patch);
}
/** Closes the tabs of a conversation taken out of the sidebar (archived). */
export function closeChatTabs(chat: ChatTarget) {
  const patch = withoutTabs(tab => sameChat(tab, chat));
  if (patch.tabs !== state.tabs || patch.panes.primary !== state.panes.primary || patch.panes.secondary !== state.panes.secondary) setDesktop(patch);
}
export function forgetProject(id: string) {
  const { [id]: _, ...folderListed } = state.sidebarFolds.folderListed;
  setDesktop({
    archivedSessions: state.archivedSessions.filter(a => a.workspaceId !== id),
    pinnedSessions: state.pinnedSessions.filter(p => p.workspaceId !== id),
    sidebarFolds: { ...state.sidebarFolds, expandedFolders: state.sidebarFolds.expandedFolders.filter(w => w !== id), folderListed },
    projectOrder: state.projectOrder.filter((w) => w !== id),
    ...withoutTabs(tab => tab.workspaceId === id),
  });
}
