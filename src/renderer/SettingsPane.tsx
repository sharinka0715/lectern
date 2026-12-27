import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  ArchiveRestore,
  ChevronDown,
  ChevronRight,
  Filter,
  Palette,
  RefreshCw,
  RotateCcw,
  Search,
  Server,
  SlidersHorizontal,
  Star,
  Text,
  UsersRound,
  Volume2,
  X,
} from "lucide-react";
import { SHOWN_CLIS, type CliKind } from "../shared/cli-kinds";
import { agentLabel } from "./agents";
import { agentMarks } from "./agent-marks";
import { previewCompletionSound } from "./completion-sound";
import {
  clampSidebarWidth,
  commitSidebarWidth,
  NAV_HANDLE_RAIL_WIDTH,
  setSidebarDraftWidth,
  SIDEBAR_DEFAULT_WIDTH,
  SIDEBAR_MAX_WIDTH,
  SIDEBAR_MIN_WIDTH,
  useSharedSidebarWidth,
} from "./sidebar-width";
import { autoCompactEffectPreview, autoCompactThresholdProblem } from "../shared/compact-threshold";
import type { DialogHookStatus } from "../shared/dialog-hooks";
import { MAX_HISTORY_PAGE_MIB, MIN_HISTORY_PAGE_MIB } from "../shared/history-paging";
import { t, type LocalePreference, type MessageKey } from "../shared/i18n";
import { promptCacheTtlPreset, promptCacheTtlPresets, type PromptCacheTtlPreset } from "../shared/prompt-cache";
import { MAX_SIDEBAR_LIST_COUNT, MIN_SIDEBAR_LIST_COUNT } from "../shared/sidebar-paging";
import type { LocaleState, Workspace } from "../shared/types";
import { AccountsSettings } from "./AccountsSettings";
import { CliPathsSettings } from "./CliPathsSettings";
import { CodePreview } from "./CodePreview";
import { useDefaultSettingsFiles } from "./default-settings-files";
import {
  chatLayoutRanges,
  composerLineRange,
  desktopState,
  maxConversationWidth,
  previewRanges,
  previewToggles,
  rowSpacingRange,
  setDesktop,
  useDesktopState,
  type AgentKind,
  type SidebarLayout,
} from "./desktop-state";
import { DefaultLaunchModeSection, DefaultSettingsFilesSection } from "./NewChatDefaultsSettings";
import { PetSettings } from "./PetSettings";
import { QuitPreferenceSetting } from "./QuitDialog";
import { timeZoneChoices } from "./quota-time";
import {
  categoryLabelKey,
  categoryOfSection,
  countModifiedSettings,
  filterSettingsCatalog,
  MANAGE_PANELS,
  PREFERENCE_TREE,
  SETTING_ITEMS,
  subsectionLabelKey,
  type ManagePanelId,
  type PreferenceGroupId,
  type SettingItemMeta,
  type SettingsCheckContext,
} from "./settings-catalog";
import {
  useSettingsNavigation,
  type SettingsCategoryId,
  type SettingsSectionId,
  type SettingsSubsectionId,
} from "./settings-navigation";
import { ArchivedSessionsPanel, MachinesAndProjectsPanel } from "./SettingsManagePanels";
import { ThemeFontSettings, ThemeSection } from "./theme/ThemeSection";
import { tip } from "./Tooltip";
import { UpdateSettings } from "./UpdatePrompt";
import "./settings-pane.css";

const cacheTtlLabels: Record<PromptCacheTtlPreset, MessageKey> = {
  default: "prefs.cacheTtlDefault",
  "both-5m": "prefs.cacheTtlBoth5m",
  "both-1h": "prefs.cacheTtlBoth1h",
  "main-1h-other-5m": "prefs.cacheTtlMain1hOther5m",
};

const previewSample = () => `${t("prefs.sampleCode")}
def summarize(path: str, limit: int = 20) -> dict:
    rows = [line.strip() for line in open(path, encoding="utf-8") if line.strip()]
    return {"path": path, "count": len(rows), "preview": rows[:limit], "note": "${t("prefs.sampleCodeNote")}"}
`;

function hookStatusText(status: DialogHookStatus): MessageKey {
  if (status.state === "active") return "prefs.dialogHooksActive";
  if (status.state === "waiting") return "prefs.dialogHooksWaiting";
  if (status.state === "unavailable") return status.reason === "no-folder" ? "prefs.dialogHooksNoFolder" : "prefs.dialogHooksNotLaunched";
  return "prefs.dialogHooksOff";
}

const PREF_ICONS: Record<PreferenceGroupId, typeof Palette> = {
  appearance: Palette,
  chat: Text,
  session: SlidersHorizontal,
};

const MANAGE_ICONS: Record<ManagePanelId, typeof Server> = {
  "manage.projects": Server,
  "manage.accounts": UsersRound,
  "manage.trash": ArchiveRestore,
  "manage.updates": RefreshCw,
};

function highlightText(text: string, terms: readonly string[]): ReactNode {
  const clean = terms.filter(Boolean);
  if (!clean.length) return text;
  const escaped = clean.map(term => term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const pattern = new RegExp(`(${escaped.join("|")})`, "giu");
  const parts = text.split(pattern);
  if (parts.length === 1) return text;
  return parts.map((part, i) => (i % 2 === 1 ? <mark key={i}>{part}</mark> : part));
}

function AutoCompactInput({
  cli,
  saved,
  resetEpoch,
  ariaLabel,
  descId,
  placeholder,
}: {
  cli: CliKind;
  saved: string;
  resetEpoch: number;
  ariaLabel: string;
  descId: string;
  placeholder: string;
}) {
  const [draft, setDraft] = useState(saved);
  const [showError, setShowError] = useState(false);
  useEffect(() => { setDraft(saved); setShowError(false); }, [saved, resetEpoch]);
  const problem = autoCompactThresholdProblem(cli, draft);
  const preview = autoCompactEffectPreview(cli, draft);
  const save = (next: string) => {
    const trimmed = next.trim();
    if (!autoCompactThresholdProblem(cli, trimmed)) {
      setDesktop({ autoCompactThresholds: { ...desktopState().autoCompactThresholds, [cli]: trimmed } });
    }
  };
  return (
    <div className="vsc-compact-field">
      <input
        type="text"
        className="vsc-text-input"
        data-auto-compact-cli={cli}
        aria-label={ariaLabel}
        aria-describedby={descId}
        aria-invalid={showError && problem ? true : undefined}
        placeholder={placeholder}
        value={draft}
        onChange={e => {
          const next = e.currentTarget.value;
          setDraft(next);
          if (!autoCompactThresholdProblem(cli, next)) {
            setShowError(false);
            save(next);
          }
        }}
        onBlur={() => {
          const trimmed = draft.trim();
          if (!autoCompactThresholdProblem(cli, trimmed)) {
            setDraft(trimmed);
            setShowError(false);
            save(trimmed);
          } else {
            setShowError(true);
          }
        }}
        onKeyDown={e => { if (e.key === "Enter" && problem) setShowError(true); }}
      />
      {preview && <code className="vsc-compact-preview">{preview}</code>}
      {showError && problem && <span className="vsc-field-error" role="alert">{t(problem)}</span>}
    </div>
  );
}

export function SettingsPane({
  workspaces,
  agent,
  platform,
  demo,
  hookStatus,
  onClose,
}: {
  workspaces: Workspace[];
  agent: AgentKind;
  platform: string;
  demo?: boolean;
  hookStatus?: DialogHookStatus;
  onClose(): void;
}) {
  const settings = useDesktopState();
  const defaultFiles = useDefaultSettingsFiles();
  const navReq = useSettingsNavigation();
  const handledSeq = useRef(0);
  const rootRef = useRef<HTMLElement>(null);
  const tocDrag = useRef<{ id: number; startX: number; startWidth: number } | null>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const streamRef = useRef<HTMLDivElement>(null);
  const sharedSidebar = useSharedSidebarWidth();
  const [tocDragging, setTocDragging] = useState(false);
  const [paneWidth, setPaneWidth] = useState(() => window.innerWidth);
  const [isLeftPane, setIsLeftPane] = useState(true);

  useLayoutEffect(() => {
    const node = rootRef.current;
    if (!node) return;
    setIsLeftPane(node.closest(".desk-pane")?.getAttribute("data-view") !== "secondary");
    const measure = () => setPaneWidth(node.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  const [zoneChoices] = useState(() => timeZoneChoices());
  const [language, setLanguage] = useState<LocaleState>();
  const [query, setQuery] = useState("");
  const [modifiedToggle, setModifiedToggle] = useState(false);
  const [activeCategory, setActiveCategory] = useState<SettingsCategoryId>("common");
  const [activeSub, setActiveSub] = useState<SettingsSubsectionId | undefined>();
  const [expanded, setExpanded] = useState<Record<PreferenceGroupId, boolean>>({
    appearance: true,
    chat: true,
    session: true,
  });
  const [pendingScroll, setPendingScroll] = useState<string | undefined>();
  const [newMachineSeq, setNewMachineSeq] = useState(0);
  const [resetEpoch, setResetEpoch] = useState(0);

  useEffect(() => {
    let live = true;
    void window.desktop.localeState().then(state => { if (live) setLanguage(state); }).catch(() => {});
    const off = window.desktop.onLocaleChange(state => { if (live) setLanguage(state); });
    return () => { live = false; off(); };
  }, []);

  // Respond to external navigation requests (tray petSettings, HostToolsNotice cliPaths, Add SSH, Cmd+F).
  useEffect(() => {
    if (navReq.seq <= handledSeq.current) return;
    handledSeq.current = navReq.seq;
    if (navReq.focusSearch) {
      requestAnimationFrame(() => { searchInput.current?.focus(); searchInput.current?.select(); });
    }
    if (navReq.query !== undefined) {
      setQuery(navReq.query);
      setModifiedToggle(false);
    }
    if (navReq.section) {
      setQuery("");
      setModifiedToggle(false);
      navigateTo(navReq.section);
    }
    if (navReq.newMachine) {
      setQuery("");
      setModifiedToggle(false);
      setActiveCategory("manage.projects");
      setActiveSub(undefined);
      setNewMachineSeq(seq => seq + 1);
    }
  }, [navReq]);

  function navigateTo(section: SettingsSectionId) {
    const cat = categoryOfSection(section);
    setActiveCategory(cat);
    if (cat === "appearance" || cat === "chat" || cat === "session") {
      setExpanded(cur => (cur[cat] ? cur : { ...cur, [cat]: true }));
    }
    if (section !== cat) {
      setActiveSub(section as SettingsSubsectionId);
      setPendingScroll(section);
    } else {
      setActiveSub(undefined);
      setPendingScroll("__top__");
    }
  }

  useEffect(() => {
    if (!pendingScroll) return;
    const target = pendingScroll;
    setPendingScroll(undefined);
    requestAnimationFrame(() => {
      const box = streamRef.current;
      if (!box) return;
      if (target === "__top__") { box.scrollTop = 0; return; }
      const el = box.querySelector<HTMLElement>(`[data-settings-subsection="${target}"]`);
      el?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  }, [pendingScroll, activeCategory, query, modifiedToggle]);

  const defaultFilesCount = useMemo(
    () => defaultFiles.reduce((sum, entry) => sum + Object.values(entry.files).filter(Boolean).length, 0),
    [defaultFiles],
  );
  const checkCtx: SettingsCheckContext = useMemo(
    () => ({ languagePref: language?.preference, defaultFilesCount }),
    [language?.preference, defaultFilesCount],
  );

  const modifiedCount = useMemo(() => countModifiedSettings(settings, checkCtx), [settings, checkCtx]);
  const filtered = useMemo(
    () => filterSettingsCatalog(query, modifiedToggle, settings, checkCtx),
    [query, modifiedToggle, settings, checkCtx],
  );
  const filtering = filtered.parsed.terms.length > 0 || filtered.parsed.modifiedOnly;
  const terms = filtered.parsed.terms;

  // Modified indicators per preference group (for TOC dots).
  const groupModified = useMemo(() => {
    const map: Record<PreferenceGroupId, boolean> = { appearance: false, chat: false, session: false };
    for (const item of SETTING_ITEMS) {
      if (item.isModified?.(settings, checkCtx)) map[item.category] = true;
    }
    return map;
  }, [settings, checkCtx]);

  // Match counts per category/subsection while filtering.
  const matchCounts = useMemo(() => {
    const byCat = new Map<PreferenceGroupId, number>();
    const bySub = new Map<SettingsSubsectionId, number>();
    for (const item of filtered.items) {
      byCat.set(item.category, (byCat.get(item.category) ?? 0) + 1);
      bySub.set(item.subsection, (bySub.get(item.subsection) ?? 0) + 1);
    }
    return { byCat, bySub };
  }, [filtered.items]);

  // Scroll-spy for subsections when browsing a preference group.
  function handleStreamScroll() {
    if (filtering || (activeCategory !== "appearance" && activeCategory !== "chat" && activeCategory !== "session")) return;
    const box = streamRef.current;
    if (!box) return;
    const heads = [...box.querySelectorAll<HTMLElement>("[data-settings-subsection]")];
    const top = box.getBoundingClientRect().top + 36;
    let chosen: SettingsSubsectionId | undefined;
    for (const head of heads) {
      if (head.getBoundingClientRect().top <= top) chosen = head.dataset.settingsSubsection as SettingsSubsectionId;
    }
    if (chosen && chosen !== activeSub) setActiveSub(chosen);
  }

  function resetSetting(item: SettingItemMeta) {
    if (item.id === "language") {
      void window.desktop.setLocalePreference("system").then(setLanguage);
      return;
    }
    item.reset?.();
    setResetEpoch(n => n + 1);
  }

  function renderControl(item: SettingItemMeta): { desc?: ReactNode; descId?: string; control: ReactNode; embedded?: boolean } {
    switch (item.id) {
      case "language":
        return {
          control: (
            <select
              className="picker"
              aria-label={t("prefs.languageLabel")}
              value={language?.preference ?? "system"}
              disabled={!language}
              onChange={e => void window.desktop.setLocalePreference(e.target.value as LocalePreference).then(setLanguage)}
            >
              <option value="system">{t("prefs.languageSystem", { name: t(language?.system === "en" ? "prefs.languageEn" : "prefs.languageZh") })}</option>
              <option value="zh-CN">{t("prefs.languageZh")}</option>
              <option value="en">{t("prefs.languageEn")}</option>
            </select>
          ),
        };
      case "theme":
        return {
          control: (
            <select
              className="picker"
              aria-label={t("prefs.themeLabel")}
              value={settings.theme}
              onChange={e => setDesktop({ theme: e.target.value as typeof settings.theme })}
            >
              <option value="system">{t("prefs.themeSystem")}</option>
              <option value="light">{t("prefs.themeLight")}</option>
              <option value="dark">{t("prefs.themeDark")}</option>
            </select>
          ),
        };
      case "glass":
        return {
          desc: highlightText(t("prefs.glassHint"), terms),
          control: (
            <select
              className="picker"
              aria-label={t("prefs.glass")}
              value={settings.glass}
              onChange={e => setDesktop({ glass: e.target.value === "off" ? "off" : "auto" })}
            >
              <option value="auto">{t("prefs.glassAuto")}</option>
              <option value="off">{t("prefs.glassOff")}</option>
            </select>
          ),
        };
      case "colorTheme":
        return { embedded: true, control: <div className="settings-embedded pref-section"><ThemeSection /></div> };
      case "fonts":
        return { embedded: true, control: <div className="settings-embedded pref-section"><ThemeFontSettings /></div> };
      case "fontSize":
        return {
          control: (
            <>
              <input
                aria-label={t("prefs.fontSize")}
                type="range"
                min="14"
                max="20"
                step="1"
                value={settings.fontSize}
                onChange={e => setDesktop({ fontSize: +e.target.value })}
              />
              <output>{settings.fontSize} px</output>
            </>
          ),
        };
      case "rowSpacing":
        return {
          desc: highlightText(t("prefs.rowSpacingHelp"), terms),
          control: (
            <>
              <input
                aria-label={t("prefs.rowSpacing")}
                type="range"
                min={rowSpacingRange.min}
                max={rowSpacingRange.max}
                step={rowSpacingRange.step}
                value={settings.rowSpacing}
                aria-valuetext={`${settings.rowSpacing}%`}
                onChange={e => setDesktop({ rowSpacing: e.currentTarget.valueAsNumber })}
              />
              <output>{settings.rowSpacing}%</output>
            </>
          ),
        };
      case "composerMaxLines":
        return {
          control: (
            <>
              <input
                aria-label={t("prefs.composerMax")}
                type="range"
                min={composerLineRange.min}
                max={composerLineRange.max}
                step="1"
                value={settings.composerMaxLines}
                aria-valuetext={t("prefs.lines", { count: settings.composerMaxLines })}
                onChange={e => setDesktop({ composerMaxLines: +e.target.value })}
              />
              <output>{t("prefs.lines", { count: settings.composerMaxLines })}</output>
            </>
          ),
        };
      case "sidebarLayout":
        return {
          desc: highlightText(t("merged.layoutHelp"), terms),
          control: (
            <select
              className="picker"
              aria-label={t("merged.layout")}
              value={settings.sidebarLayout ?? "separate"}
              onChange={e => setDesktop({ sidebarLayout: e.target.value as SidebarLayout })}
            >
              <option value="separate">{t("merged.layoutSeparate")}</option>
              <option value="merged">{t("merged.layoutMerged")}</option>
            </select>
          ),
        };
      case "sidebarPaging":
        return {
          desc: highlightText(t("prefs.sidebarPagingHelp", { min: MIN_SIDEBAR_LIST_COUNT, max: MAX_SIDEBAR_LIST_COUNT }), terms),
          control: (
            <>
              <span className="vsc-inline-pair">
                <span>{t("prefs.sidebarInitialCount")}</span>
                <input
                  key={`init-${resetEpoch}`}
                  type="number"
                  aria-label={t("prefs.sidebarInitialCount")}
                  min={MIN_SIDEBAR_LIST_COUNT}
                  max={MAX_SIDEBAR_LIST_COUNT}
                  step={1}
                  required
                  defaultValue={settings.sidebarInitialCount}
                  onChange={e => {
                    const value = e.currentTarget.valueAsNumber;
                    if (e.currentTarget.validity.valid && Number.isInteger(value)) setDesktop({ sidebarInitialCount: value });
                  }}
                  onBlur={e => { e.currentTarget.value = String(settings.sidebarInitialCount); }}
                />
                <span className="vsc-unit">{t("prefs.chatCountUnit")}</span>
              </span>
              <span className="vsc-inline-pair">
                <span>{t("prefs.sidebarMoreCount")}</span>
                <input
                  key={`more-${resetEpoch}`}
                  type="number"
                  aria-label={t("prefs.sidebarMoreCount")}
                  min={MIN_SIDEBAR_LIST_COUNT}
                  max={MAX_SIDEBAR_LIST_COUNT}
                  step={1}
                  required
                  defaultValue={settings.sidebarMoreCount}
                  onChange={e => {
                    const value = e.currentTarget.valueAsNumber;
                    if (e.currentTarget.validity.valid && Number.isInteger(value)) setDesktop({ sidebarMoreCount: value });
                  }}
                  onBlur={e => { e.currentTarget.value = String(settings.sidebarMoreCount); }}
                />
                <span className="vsc-unit">{t("prefs.chatCountUnit")}</span>
              </span>
            </>
          ),
        };
      case "previewTabs":
        return {
          desc: highlightText(t("prefs.previewTabsNote"), terms),
          control: (
            <label className="vsc-toggle-row">
              <input
                type="checkbox"
                className="switch"
                aria-label={t("prefs.previewTabs")}
                checked={settings.previewTabs}
                onChange={e => setDesktop({ previewTabs: e.currentTarget.checked })}
              />
              <span>{t("prefs.previewTabs")}</span>
            </label>
          ),
        };
      case "pet":
        return { embedded: true, control: <div className="settings-embedded pref-section"><PetSettings platform={platform} /></div> };
      case "chatLayout":
        return {
          desc: highlightText(t("prefs.chatLayoutHelp"), terms),
          control: (
            <div className="vsc-ranges-grid">
              {chatLayoutRanges.map(({ key, label, min, max, step, unit }) => (
                <label key={key} className="vsc-range-row">
                  <span>{t(label)}</span>
                  <span>
                    <input
                      type="range"
                      aria-label={t(label)}
                      min={min}
                      max={max}
                      step={step}
                      value={settings[key]}
                      aria-valuetext={`${settings[key]}${unit}`}
                      onChange={e => setDesktop({ [key]: e.currentTarget.valueAsNumber })}
                    />
                    <output>{settings[key]}{unit}</output>
                  </span>
                </label>
              ))}
              <figure className="pref-chat-preview">
                <figcaption>{t("prefs.layoutPreview")}</figcaption>
                <div className="pref-preview-column" style={{ width: `${100 * settings.conversationWidth / maxConversationWidth}%` }}>
                  <div className="message-content"><div className="markdown">{t("prefs.sampleReply")}<br />{t("prefs.sampleReplyNext")}</div></div>
                  <details className="tool-block">
                    <summary><span>Read</span><span className="tool-state">{t("prefs.sampleDone")}</span></summary>
                    <div className="tool-detail"><pre>README.md</pre></div>
                  </details>
                  <div className="composer"><textarea readOnly rows={2} aria-label={t("prefs.sampleInputLabel")} value={t("prefs.sampleInput")} /></div>
                </div>
              </figure>
            </div>
          ),
        };
      case "replyDetail":
        return {
          control: (
            <select
              className="picker"
              aria-label={t("prefs.replyDetail")}
              value={settings.replyDetail}
              onChange={e => setDesktop({ replyDetail: e.target.value as typeof settings.replyDetail })}
            >
              <option value="compact">{t("prefs.replyCompact")}</option>
              <option value="individual">{t("prefs.replyIndividual")}</option>
            </select>
          ),
        };
      case "showThinkingAsText":
        return {
          control: (
            <label className="vsc-toggle-row">
              <input
                type="checkbox"
                className="switch"
                aria-label={t("prefs.showThinkingAsText")}
                checked={settings.showThinkingAsText}
                onChange={e => setDesktop({ showThinkingAsText: e.currentTarget.checked })}
              />
              <span>{t("prefs.showThinkingAsText")}</span>
            </label>
          ),
        };
      case "showCacheTtl":
        return {
          control: (
            <label className="vsc-toggle-row">
              <input
                type="checkbox"
                className="switch"
                aria-label={t("prefs.showCacheTtl")}
                checked={settings.showCacheTtl}
                onChange={e => setDesktop({ showCacheTtl: e.currentTarget.checked })}
              />
              <span>{t("prefs.showCacheTtl")}</span>
            </label>
          ),
        };
      case "showSubscriptionQuota":
        return {
          control: (
            <label className="vsc-toggle-row">
              <input
                type="checkbox"
                className="switch"
                aria-label={t("prefs.showQuota")}
                checked={settings.showSubscriptionQuota}
                onChange={e => setDesktop({ showSubscriptionQuota: e.currentTarget.checked })}
              />
              <span>{t("prefs.showQuota")}</span>
            </label>
          ),
        };
      case "completionSound":
        return {
          desc: highlightText(t("prefs.completionSoundHelp"), terms),
          control: (
            <div className="vsc-sound-setting">
              <label className="vsc-toggle-row">
                <input
                  type="checkbox"
                  className="switch"
                  aria-label={t("prefs.completionSound")}
                  checked={settings.completionSound}
                  onChange={e => setDesktop({ completionSound: e.currentTarget.checked })}
                />
                <span>{t("prefs.completionSound")}</span>
              </label>
              <div className="vsc-sound-previews">
                {SHOWN_CLIS.map(cli => (
                  <button
                    key={cli}
                    type="button"
                    className="vsc-sound-preview-btn"
                    data-sound-cli={cli}
                    aria-label={t("prefs.completionSoundPreview", { cli: agentLabel(cli) })}
                    onClick={() => previewCompletionSound(cli)}
                  >
                    {agentMarks[cli] && <img src={agentMarks[cli]} alt="" draggable={false} />}
                    <span>{agentLabel(cli)}</span>
                    <Volume2 size={13} aria-hidden="true" />
                  </button>
                ))}
              </div>
            </div>
          ),
        };
      case "quotaTimeZone":
        return {
          desc: highlightText(t("prefs.quotaHelp"), terms),
          control: (
            <select
              className="picker"
              aria-label={t("prefs.quotaZoneLabel")}
              value={settings.quotaTimeZone}
              onChange={e => setDesktop({ quotaTimeZone: e.target.value })}
            >
              {zoneChoices.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
            </select>
          ),
        };
      case "previewSettings":
        return {
          desc: highlightText(t("prefs.previewHelp"), terms),
          control: (
            <div className="vsc-ranges-grid">
              {previewRanges.map(({ key, label, min, max, step, unit }) => (
                <label key={key} className="vsc-range-row">
                  <span>{t(label)}</span>
                  <span>
                    <input
                      type="range"
                      aria-label={t(label)}
                      min={min}
                      max={max}
                      step={step}
                      value={settings[key]}
                      aria-valuetext={`${settings[key]}${unit}`}
                      onChange={e => setDesktop({ [key]: e.currentTarget.valueAsNumber })}
                    />
                    <output>{settings[key]}{unit}</output>
                  </span>
                </label>
              ))}
              {previewToggles.map(({ key, label }) => (
                <label key={key} className="vsc-toggle-row">
                  <input
                    type="checkbox"
                    className="switch"
                    aria-label={t(label)}
                    checked={settings[key]}
                    onChange={e => setDesktop({ [key]: e.currentTarget.checked })}
                  />
                  <span>{t(label)}</span>
                </label>
              ))}
              <figure className="pref-code-preview">
                <figcaption>{t("prefs.codePreview")}</figcaption>
                <CodePreview
                  className="artifact-text"
                  name="sample.py"
                  highlight={settings.previewHighlight}
                  lineNumbers={settings.previewLineNumbers}
                  wrap={settings.previewWrap}
                  text={previewSample()}
                />
              </figure>
            </div>
          ),
        };
      case "historyPageMiB":
        return {
          desc: highlightText(t("prefs.pageSizeHelp", { min: MIN_HISTORY_PAGE_MIB, max: MAX_HISTORY_PAGE_MIB }), terms),
          control: (
            <span className="vsc-inline-pair">
              <input
                key={`hist-${resetEpoch}`}
                type="number"
                aria-label={t("prefs.pageSize")}
                min={MIN_HISTORY_PAGE_MIB}
                max={MAX_HISTORY_PAGE_MIB}
                step="any"
                required
                defaultValue={settings.historyPageMiB}
                onChange={e => { if (e.currentTarget.validity.valid) setDesktop({ historyPageMiB: e.currentTarget.valueAsNumber }); }}
                onBlur={e => { e.currentTarget.value = String(settings.historyPageMiB); }}
              />
              <span className="vsc-unit">MiB</span>
            </span>
          ),
        };
      case "defaultLaunchMode":
        return { embedded: true, control: <div className="settings-embedded pref-section"><DefaultLaunchModeSection /></div> };
      case "defaultSettingsFiles":
        return {
          embedded: true,
          control: <div className="settings-embedded pref-section"><DefaultSettingsFilesSection platform={platform} connections={settings.connections} workspaces={workspaces} /></div>,
        };
      case "settingSwitch":
        return {
          desc: highlightText(t("prefs.switchHelp"), terms),
          control: (
            <select
              className="picker"
              aria-label={t("prefs.settingSwitch")}
              value={settings.settingSwitch}
              onChange={e => setDesktop({ settingSwitch: e.target.value === "menu" ? "menu" : "inline" })}
            >
              <option value="inline">{t("prefs.switchInline")}</option>
              <option value="menu">{t("prefs.switchMenu")}</option>
            </select>
          ),
        };
      case "warnSettingsOverrides":
        return {
          control: (
            <label className="vsc-toggle-row">
              <input
                type="checkbox"
                className="switch"
                aria-label={t("conversationSettings.warn")}
                checked={settings.warnSettingsOverrides}
                onChange={e => setDesktop({ warnSettingsOverrides: e.currentTarget.checked })}
              />
              <span>{t("conversationSettings.warn")}</span>
            </label>
          ),
        };
      case "quitPreferences":
        return { embedded: true, control: <div className="settings-embedded pref-section"><QuitPreferenceSetting resetKey={resetEpoch} /></div> };
      case "promptCacheTtl":
        return {
          descId: "prompt-cache-ttl-help",
          desc: (
            <>
              {highlightText(t("prefs.cacheTtlDefaultHelp"), terms)}
              <br />
              {highlightText(t("prefs.cacheTtlHelp"), terms)}
            </>
          ),
          control: (
            <select
              className="picker"
              aria-label={t("prefs.cacheTtl")}
              aria-describedby="prompt-cache-ttl-help"
              value={settings.promptCacheTtlPreset}
              onChange={e => setDesktop({ promptCacheTtlPreset: promptCacheTtlPreset(e.target.value) })}
            >
              {promptCacheTtlPresets.map(preset => <option key={preset} value={preset}>{t(cacheTtlLabels[preset])}</option>)}
            </select>
          ),
        };
      case "dialogHooks":
        return {
          desc: (
            <>
              {highlightText(t("prefs.dialogHooksHelp"), terms)}
              {hookStatus && <span className="pref-hook-status" data-hook-state={hookStatus.state} role="status" style={{ display: "block", marginTop: 4 }}>{t(hookStatusText(hookStatus))}</span>}
            </>
          ),
          control: (
            <label className="vsc-toggle-row">
              <input
                type="checkbox"
                className="switch"
                aria-label={t("prefs.dialogHooks")}
                checked={settings.dialogHooks}
                onChange={e => setDesktop({ dialogHooks: e.currentTarget.checked })}
              />
              <span>{t("prefs.dialogHooks")}</span>
            </label>
          ),
        };
      case "enableWorkflows":
        return {
          desc: highlightText(t("prefs.workflowsHelp"), terms),
          control: (
            <label className="vsc-toggle-row">
              <input
                type="checkbox"
                className="switch"
                aria-label={t("prefs.enableWorkflows")}
                checked={settings.enableWorkflows}
                onChange={e => setDesktop({ enableWorkflows: e.currentTarget.checked })}
              />
              <span>{t("prefs.enableWorkflows")}</span>
            </label>
          ),
        };
      case "claudeAutoCompact":
        return {
          descId: "claude-auto-compact-help",
          desc: highlightText(t("prefs.autoCompactClaudeHelp"), terms),
          control: (
            <AutoCompactInput
              cli="claude"
              saved={settings.autoCompactThresholds.claude}
              resetEpoch={resetEpoch}
              ariaLabel={`${t("prefs.subClaude")} — ${t("prefs.autoCompactTitle")}`}
              descId="claude-auto-compact-help"
              placeholder={t("prefs.autoCompactPlaceholderTokensOrPct")}
            />
          ),
        };
      case "agyAutoCompact":
        return {
          descId: "agy-auto-compact-help",
          desc: highlightText(t("prefs.autoCompactAgyHelp"), terms),
          control: (
            <AutoCompactInput
              cli="agy"
              saved={settings.autoCompactThresholds.agy}
              resetEpoch={resetEpoch}
              ariaLabel={`${t("prefs.subAgy")} — ${t("prefs.autoCompactTitle")}`}
              descId="agy-auto-compact-help"
              placeholder={t("prefs.autoCompactPlaceholderTokensOrPct")}
            />
          ),
        };
      case "codexAsyncQuestions":
        return {
          descId: "codex-async-questions-help",
          desc: highlightText(t("prefs.codexAsyncQuestionsHelp"), terms),
          control: (
            <label className="vsc-toggle-row">
              <input
                type="checkbox"
                className="switch"
                aria-label={t("prefs.codexAsyncQuestions")}
                aria-describedby="codex-async-questions-help"
                checked={settings.codexAsyncQuestions}
                onChange={e => setDesktop({ codexAsyncQuestions: e.currentTarget.checked })}
              />
              <span>{t("prefs.codexAsyncQuestions")}</span>
            </label>
          ),
        };
      case "codexAutoCompact":
        return {
          descId: "codex-auto-compact-help",
          desc: highlightText(t("prefs.autoCompactCodexHelp"), terms),
          control: (
            <AutoCompactInput
              cli="codex"
              saved={settings.autoCompactThresholds.codex}
              resetEpoch={resetEpoch}
              ariaLabel={`${t("prefs.subCodex")} — ${t("prefs.autoCompactTitle")}`}
              descId="codex-auto-compact-help"
              placeholder={t("prefs.autoCompactPlaceholderTokensOnly")}
            />
          ),
        };
      case "cliPaths":
        return {
          embedded: true,
          control: <div className="settings-embedded pref-section"><CliPathsSettings platform={platform} demo={demo} connections={settings.connections} workspaces={workspaces} /></div>,
        };
    }
  }

  function renderItemCard(item: SettingItemMeta, showCrumb: boolean) {
    const modified = !!item.isModified?.(settings, checkCtx);
    const canReset = modified && (item.id === "language" || !!item.reset);
    const { desc, descId, control, embedded } = renderControl(item);
    const crumb = showCrumb
      ? `${t(categoryLabelKey(item.category))} › ${t(subsectionLabelKey(item.subsection))}：`
      : `${t(subsectionLabelKey(item.subsection))}：`;
    return (
      <article key={item.id} className="vsc-item" data-setting-id={item.id} data-modified={modified ? "true" : undefined}>
        <div className="vsc-item-head">
          <span className="vsc-item-crumb">{highlightText(crumb, terms)}</span>
          <span className="vsc-item-title">{highlightText(t(item.titleKey), terms)}</span>
          {modified && <span className="vsc-mod-pill">{t("prefs.modifiedBadge")}</span>}
          {canReset && (
            <button type="button" className="vsc-reset-btn" onClick={() => resetSetting(item)}>
              <RotateCcw size={12} aria-hidden="true" />
              {t("prefs.resetItem")}
            </button>
          )}
        </div>
        {desc && <p className="vsc-item-desc" id={descId}>{desc}</p>}
        <div className={embedded ? undefined : "vsc-item-control"}>{control}</div>
      </article>
    );
  }

  const modKey = platform === "darwin" ? "⌘" : "Ctrl+";
  const isManageView = activeCategory.startsWith("manage.");
  const railInset = !settings.sidebarOpen && isLeftPane ? NAV_HANDLE_RAIL_WIDTH : 0;
  const minSettingsStreamWidth = 420;
  const tocLimit = Math.max(SIDEBAR_MIN_WIDTH, Math.min(SIDEBAR_MAX_WIDTH, paneWidth + railInset - minSettingsStreamWidth));
  const clampToc = (value: number) => clampSidebarWidth(value, tocLimit);
  const effectiveRailWidth = clampToc(sharedSidebar.draft ?? sharedSidebar.preferred);
  const tocWidth = Math.max(SIDEBAR_MIN_WIDTH - railInset, effectiveRailWidth - railInset);
  const stopTocDrag = () => {
    tocDrag.current = null;
    setTocDragging(false);
    setSidebarDraftWidth(null);
  };

  return (
    <section ref={rootRef} className="desktop-settings" role="region" aria-label={t("prefs.title")} data-settings-view={filtering ? "search" : activeCategory}>
      <div className="settings-toc-shell" style={{ width: tocWidth }}>
        <nav id="settings-sidebar" className="settings-toc" aria-label={t("prefs.categories")}>
          {filtering ? (
            <>
              <div className="settings-toc-label">
                {t("prefs.matchingCategories", { count: filtered.items.length + filtered.panels.length })}
              </div>
              {PREFERENCE_TREE.filter(cat => (matchCounts.byCat.get(cat.id) ?? 0) > 0).map(cat => {
                const Icon = PREF_ICONS[cat.id];
                const matchingSubs = cat.children.filter(sub => (matchCounts.bySub.get(sub.id) ?? 0) > 0);
                return (
                  <div key={cat.id}>
                    <button
                      type="button"
                      className="settings-toc-btn"
                      onClick={() => {
                        const first = matchingSubs[0];
                        if (first) setPendingScroll(first.id);
                      }}
                    >
                      <Icon size={14} aria-hidden="true" />
                      <span>{t(cat.labelKey)}</span>
                      <span className="settings-toc-count">{matchCounts.byCat.get(cat.id)}</span>
                    </button>
                    {matchingSubs.map(sub => (
                      <button
                        key={sub.id}
                        type="button"
                        className="settings-toc-btn settings-toc-child"
                        onClick={() => setPendingScroll(sub.id)}
                      >
                        <span>{t(sub.labelKey)}</span>
                        <span className="settings-toc-count">{matchCounts.bySub.get(sub.id)}</span>
                      </button>
                    ))}
                  </div>
                );
              })}
              {filtered.panels.length > 0 && (
                <>
                  <div className="settings-toc-divider" />
                  <div className="settings-toc-label">{t("prefs.relatedPanels")}</div>
                  {filtered.panels.map(panel => {
                    const Icon = MANAGE_ICONS[panel.id];
                    return (
                      <button
                        key={panel.id}
                        type="button"
                        className="settings-toc-btn"
                        onClick={() => { setQuery(""); setModifiedToggle(false); navigateTo(panel.id); }}
                      >
                        <Icon size={14} aria-hidden="true" />
                        <span>{t(panel.labelKey)}</span>
                      </button>
                    );
                  })}
                </>
              )}
            </>
          ) : (
            <>
              <button
                type="button"
                className="settings-toc-btn"
                aria-current={activeCategory === "common" ? "page" : undefined}
                onClick={() => navigateTo("common")}
              >
                <Star size={14} aria-hidden="true" />
                <span>{t("prefs.groupCommon")}</span>
              </button>
              <div className="settings-toc-label">{t("prefs.groupPreferences")}</div>
              {PREFERENCE_TREE.map(cat => {
                const Icon = PREF_ICONS[cat.id];
                const isOpen = expanded[cat.id];
                const active = activeCategory === cat.id;
                return (
                  <div key={cat.id}>
                    <div className="settings-toc-row" data-active={active && !activeSub ? "true" : undefined}>
                      <button
                        type="button"
                        className="settings-toc-chevron"
                        aria-expanded={isOpen}
                        aria-label={t(isOpen ? "prefs.collapseCategory" : "prefs.expandCategory", { name: t(cat.labelKey) })}
                        onClick={() => setExpanded(cur => ({ ...cur, [cat.id]: !cur[cat.id] }))}
                      >
                        {isOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                      </button>
                      <button
                        type="button"
                        className="settings-toc-btn"
                        aria-current={active && !activeSub ? "page" : undefined}
                        onClick={() => navigateTo(cat.id)}
                      >
                        <Icon size={14} aria-hidden="true" />
                        <span>{t(cat.labelKey)}</span>
                        {groupModified[cat.id] && <span className="settings-toc-dot" aria-hidden="true" />}
                      </button>
                    </div>
                    {isOpen && cat.children.map(sub => (
                      <button
                        key={sub.id}
                        type="button"
                        className="settings-toc-btn settings-toc-child"
                        aria-current={active && activeSub === sub.id ? "location" : undefined}
                        onClick={() => navigateTo(sub.id)}
                      >
                        <span>{t(sub.labelKey)}</span>
                      </button>
                    ))}
                  </div>
                );
              })}
              <div className="settings-toc-divider" />
              <div className="settings-toc-label">{t("prefs.groupManage")}</div>
              {MANAGE_PANELS.map(panel => {
                const Icon = MANAGE_ICONS[panel.id];
                return (
                  <button
                    key={panel.id}
                    type="button"
                    className="settings-toc-btn"
                    aria-current={activeCategory === panel.id ? "page" : undefined}
                    onClick={() => navigateTo(panel.id)}
                  >
                    <Icon size={14} aria-hidden="true" />
                    <span>{t(panel.labelKey)}</span>
                  </button>
                );
              })}
            </>
          )}
        </nav>
        <div
          className="sidebar-separator"
          role="separator"
          aria-label={t("workbench.resizeSidebar")}
          aria-controls="settings-sidebar"
          aria-orientation="vertical"
          aria-valuemin={SIDEBAR_MIN_WIDTH}
          aria-valuemax={tocLimit}
          aria-valuenow={effectiveRailWidth}
          aria-valuetext={t("workbench.pixels", { width: effectiveRailWidth })}
          title={t("workbench.resizeSidebarTitle")}
          onDoubleClick={() => commitSidebarWidth(SIDEBAR_DEFAULT_WIDTH)}
          tabIndex={0}
          data-dragging={tocDragging || undefined}
          onPointerDown={event => {
            if (!event.isPrimary || event.button !== 0 || tocDrag.current) return;
            event.preventDefault();
            event.currentTarget.focus({ preventScroll: true });
            event.currentTarget.setPointerCapture(event.pointerId);
            tocDrag.current = { id: event.pointerId, startX: event.clientX, startWidth: effectiveRailWidth };
            setTocDragging(true);
            setSidebarDraftWidth(effectiveRailWidth);
          }}
          onPointerMove={event => {
            const start = tocDrag.current;
            if (start?.id === event.pointerId) setSidebarDraftWidth(clampToc(start.startWidth + event.clientX - start.startX));
          }}
          onPointerUp={event => {
            const start = tocDrag.current;
            if (start?.id !== event.pointerId) return;
            const next = clampToc(start.startWidth + event.clientX - start.startX);
            tocDrag.current = null;
            setTocDragging(false);
            if (next !== start.startWidth) commitSidebarWidth(next);
            else setSidebarDraftWidth(null);
          }}
          onPointerCancel={event => { if (tocDrag.current?.id === event.pointerId) stopTocDrag(); }}
          onLostPointerCapture={event => { if (tocDrag.current?.id === event.pointerId) stopTocDrag(); }}
          onKeyDown={event => {
            if (tocDrag.current || event.altKey || event.ctrlKey || event.metaKey) return;
            let next: number;
            switch (event.key) {
              case "ArrowLeft": next = clampToc(effectiveRailWidth - 16); break;
              case "ArrowRight": next = clampToc(effectiveRailWidth + 16); break;
              case "Home": next = SIDEBAR_MIN_WIDTH; break;
              case "End": next = tocLimit; break;
              default: return;
            }
            event.preventDefault();
            if (next !== effectiveRailWidth) commitSidebarWidth(next);
          }}
        />
      </div>

      <div className="settings-main">
        <header className="settings-topbar">
          <div className="settings-search-row">
            <div className="settings-search-box">
              <Search size={15} aria-hidden="true" />
              <input
                ref={searchInput}
                type="search"
                aria-label={t("prefs.searchLabel")}
                placeholder={t("prefs.searchPlaceholder")}
                value={query}
                onChange={e => setQuery(e.currentTarget.value)}
                onKeyDown={e => {
                  if (e.key === "Escape" && (query || modifiedToggle)) {
                    e.preventDefault();
                    e.stopPropagation();
                    setQuery("");
                    setModifiedToggle(false);
                  }
                }}
              />
              {filtering && (
                <span className="settings-search-count" role="status">
                  {t("prefs.searchMatchCount", { count: filtered.items.length + filtered.panels.length })}
                </span>
              )}
              {query && (
                <button type="button" className="icon-button settings-search-clear" aria-label={t("prefs.searchClear")} onClick={() => { setQuery(""); searchInput.current?.focus(); }}>
                  <X size={13} />
                </button>
              )}
            </div>
            <button
              type="button"
              className="settings-modified-chip"
              aria-pressed={filtered.parsed.modifiedOnly}
              onClick={() => {
                if (filtered.parsed.modifiedOnly && !modifiedToggle) {
                  setQuery(q => q.replace(/@modified/giu, "").trim());
                } else {
                  setModifiedToggle(on => !on);
                }
              }}
            >
              <Filter size={13} aria-hidden="true" />
              <span>{t("prefs.modifiedOnly")}</span>
              {modifiedCount > 0 && <span className="settings-modified-badge">{modifiedCount}</span>}
            </button>
            <button
              type="button"
              className="icon-button settings-close-btn"
              aria-label={t("prefs.close")}
              {...tip(t("prefs.close"), `${modKey}W`)}
              onClick={onClose}
            >
              <X size={15} />
            </button>
          </div>
          <div className="settings-meta-row">
            <span>{t("prefs.shortcutsHint", { open: `${modKey},`, close: `${modKey}W` })}</span>
          </div>
        </header>
        <div ref={streamRef} className="settings-stream" onScroll={handleStreamScroll}>
          <div className={`settings-stream-inner${isManageView ? " wide" : ""}`}>
            {filtering ? (
              <>
                <div className="settings-group-head">
                  <h3>
                    {filtered.parsed.terms.length > 0
                      ? t("prefs.searchResults", { query: filtered.parsed.rawText })
                      : t("prefs.modifiedHeading")}
                  </h3>
                  <span className="settings-group-sub">
                    {t("prefs.searchMatchCount", { count: filtered.items.length + filtered.panels.length })}
                  </span>
                </div>
                {filtered.items.length === 0 && filtered.panels.length === 0 ? (
                  <p className="settings-empty-state">
                    {t(filtered.parsed.terms.length > 0 ? "prefs.searchEmpty" : "prefs.modifiedEmpty")}
                  </p>
                ) : (
                  <>
                    {(() => {
                      let lastSub: SettingsSubsectionId | undefined;
                      return filtered.items.map(item => {
                        const markSub = item.subsection !== lastSub;
                        lastSub = item.subsection;
                        return (
                          <div key={item.id} data-settings-subsection={markSub ? item.subsection : undefined}>
                            {renderItemCard(item, true)}
                          </div>
                        );
                      });
                    })()}
                    {filtered.panels.map(panel => {
                      const Icon = MANAGE_ICONS[panel.id];
                      return (
                        <div key={panel.id} className="settings-jump-card">
                          <span className="settings-jump-icon"><Icon size={16} aria-hidden="true" /></span>
                          <div className="settings-jump-body">
                            <div className="vsc-item-title">{highlightText(t(panel.labelKey), terms)}</div>
                            <p className="vsc-item-desc">{highlightText(t(panel.descKey), terms)}</p>
                          </div>
                          <button
                            type="button"
                            className="pref-action settings-jump-btn"
                            onClick={() => { setQuery(""); setModifiedToggle(false); navigateTo(panel.id); }}
                          >
                            {t("prefs.openManagePanel")}
                          </button>
                        </div>
                      );
                    })}
                  </>
                )}
              </>
            ) : activeCategory === "common" ? (
              <>
                <div className="settings-group-head">
                  <h3>{t("prefs.groupCommon")}</h3>
                  <span className="settings-group-sub">{t("prefs.commonSubtitle")}</span>
                </div>
                {SETTING_ITEMS.filter(item => item.common).map(item => renderItemCard(item, true))}
              </>
            ) : activeCategory === "appearance" || activeCategory === "chat" || activeCategory === "session" ? (
              <>
                {(() => {
                  const cat = PREFERENCE_TREE.find(entry => entry.id === activeCategory)!;
                  return (
                    <>
                      <div className="settings-group-head">
                        <h3>{t(cat.labelKey)}</h3>
                      </div>
                      {cat.children.map(sub => {
                        const subItems = SETTING_ITEMS.filter(item => item.subsection === sub.id);
                        return (
                          <section key={sub.id} data-settings-subsection={sub.id}>
                            <h4 className="settings-subhead">{t(sub.labelKey)}</h4>
                            {subItems.map(item => renderItemCard(item, false))}
                          </section>
                        );
                      })}
                    </>
                  );
                })()}
              </>
            ) : activeCategory === "manage.projects" ? (
              <MachinesAndProjectsPanel
                workspaces={workspaces}
                agent={agent}
                platform={platform}
                demo={demo}
                newMachineSeq={newMachineSeq}
                onNewMachineDone={() => { setNewMachineSeq(0); onClose(); }}
              />
            ) : activeCategory === "manage.accounts" ? (
              <div className="settings-manage-page pref-section">
                <AccountsSettings platform={platform} demo={demo} connections={settings.connections} workspaces={workspaces} />
              </div>
            ) : activeCategory === "manage.trash" ? (
              <ArchivedSessionsPanel workspaces={workspaces} />
            ) : activeCategory === "manage.updates" ? (
              <div className="settings-manage-page pref-section">
                <UpdateSettings />
              </div>
            ) : null}
          </div>
        </div>
      </div>
    </section>
  );
}
