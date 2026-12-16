import { SettingsFileEditor, settingsText } from './ConversationSettingsDialog';
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Box, Check, ChevronDown, Loader2, RefreshCw, Shield, ShieldOff, X } from "lucide-react";
import { defaultEffortFor, defaultModelChoice, effortDescription, effortsFor, validLaunchChoices, type LaunchChoices, type ModelCatalogState } from "../shared/model-catalog";
import { tip } from "./Tooltip";
import { useEntrance } from "./entrance";
import { settingCard } from "./TipCard";
import { reportActionError } from "./diagnostics";
import { agentWords, t, type MessageKey } from '../shared/i18n';
import type { CliKind } from '../shared/cli-kinds';
import { orchestratorRoles, orchestratorSaved } from '../shared/agy-orchestrator';
import { CLI_DISPLAY } from './agents';

type Kind = "model" | "effort";
const names = (kind: Kind) => t(kind === "model" ? 'settings.model' : 'settings.effort');
/** A new chat's choices: its model and effort, and (`bypass`) an explicit per-draft override of whether its CLI starts
 * with full access (undefined follows the CLI's default in Settings → Session). */
export type DraftChoices = LaunchChoices & { bypass?: boolean };
/** What full access is for each CLI: its flag, what still asks, what it shows first. */
export const BYPASS_TIP: Record<CliKind, MessageKey> = { claude: 'app.resumeBypassTip', agy: 'agy.resumeBypassTip', codex: 'codex.resumeBypassTip' };
/** The model and effort the catalog still offers, the launch mode override kept. */
const withLaunch = (next: LaunchChoices, choices: DraftChoices): DraftChoices =>
  choices.bypass === undefined ? next : { ...next, bypass: choices.bypass };
const errorText = (error: unknown) => String(error instanceof Error ? error.message : error)
  .replace(/^Error invoking remote method '[^']+': (?:Error: )?/, "");

/** Model and effort for a new chat that has not started. The lists are the
 * machine's (read once per run, and again when a switch in a conversation saved
 * new defaults); the choice applies to this chat's launch only and is never saved
 * as a default. */
export function DraftSettings({ workspaceId, choices, defaultBypass = false, onChange, disabled, file, onFile, agent }: {
  workspaceId: string; choices: DraftChoices; defaultBypass?: boolean; onChange(next: DraftChoices): void; disabled?: boolean; file: string | null; onFile(next: string | null): void;
  /** The folder's CLI (Claude Code when absent): its names, and its wording for the settings file. */
  agent?: CliKind;
}) {
  const [state, setState] = useState<ModelCatalogState>({ status: "loading" });
  const [openKind, setOpenKind] = useState<Kind | "file" | "launch">();
  const container = useRef<HTMLDivElement>(null);
  const fileMenu = useRef<HTMLElement>(null), choiceMenu = useRef<HTMLElement>(null), launchMenu = useRef<HTMLElement>(null);
  // Each menu's entrance plays as it opens (entrance.ts).
  useEntrance(fileMenu, openKind === "file");
  const choosing = openKind === "model" || openKind === "effort" ? openKind : undefined;
  useEntrance(choiceMenu, !!choosing);
  useEntrance(launchMenu, openKind === "launch");
  const load = (retry = false) => {
    let live = true;
    setState({ status: "loading" });
    window.desktop.modelCatalog(workspaceId, retry, file).then(next => { if (live) setState(next); }, error => {
      reportActionError(error, "读取模型列表失败");
      if (live) setState({ status: "failed", error: errorText(error) });
    });
    return () => { live = false; };
  };
  useEffect(() => load(), [workspaceId, file]);
  // Read again after a model or effort switch elsewhere (new defaults): the cached list, without a loading state.
  useEffect(() => {
    let live = true;
    const off = window.desktop.onModelCatalogUpdated?.(() => {
      window.desktop.modelCatalog(workspaceId, false, file).then(next => { if (live && next.status === "ready") setState(next); }, () => {});
    });
    return () => { live = false; off?.(); };
  }, [workspaceId, file]);
  const catalog = state.status === "ready" ? state.catalog : undefined;
  // Another folder or machine may not offer the earlier choice.
  useEffect(() => {
    if (!catalog) return;
    const valid = validLaunchChoices(catalog, choices);
    if (valid.model !== choices.model || valid.effort !== choices.effort) onChange(withLaunch(valid, choices));
  }, [catalog, choices, onChange]);
  useEffect(() => {
    if (!openKind) return;
    const outside = (event: PointerEvent) => { if (event.target instanceof Node && !container.current?.contains(event.target)) setOpenKind(undefined); };
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); setOpenKind(undefined); } };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => { document.removeEventListener("pointerdown", outside); document.removeEventListener("keydown", escape); };
  }, [openKind]);
  useLayoutEffect(() => {
    const menu = fileMenu.current;
    const anchor = menu?.offsetParent;
    if (!menu || !anchor) return;
    const dock = anchor.closest('.composer-area');
    const area = anchor.closest('.main-area');
    const measure = () => {
      // The upper edge moves as the editor grows, while the bottom stays anchored.
      const top = area?.getBoundingClientRect().top ?? 0;
      menu.style.setProperty('--settings-file-space', `${menu.getBoundingClientRect().bottom - top}px`);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(anchor);
    if (dock) observer.observe(dock);
    if (area) observer.observe(area);
    window.addEventListener('resize', measure);
    return () => { observer.disconnect(); window.removeEventListener('resize', measure); };
  }, [openKind]);
  const defaultRow = catalog && defaultModelChoice(catalog);
  const modelRow = catalog?.models.find(row => row.value === choices.model);
  const levels = catalog ? effortsFor(catalog, choices.model) : [];
  // The machine's level when the model takes it, else the model's own (Codex CLI's; Antigravity CLI through an
  // enterprise model gateway: none for a model it doesn't know).
  const defaultEffort = catalog ? defaultEffortFor(catalog, choices.model) : undefined;
  // Antigravity CLI's Orchestrator: its saved Planner and Executor, each with its own effort (set in the terminal).
  const orchestrator = (modelRow ?? (choices.model === undefined ? defaultRow : undefined))?.orchestrator;
  const saved = orchestrator && orchestratorSaved(orchestrator);
  const label = (kind: Kind) => kind === "model"
    ? modelRow?.label ?? (defaultRow ? t('settings.defaultValue', { value: defaultRow.label }) : names("model"))
    : choices.effort ?? (defaultEffort ? t('settings.defaultValue', { value: defaultEffort }) : names("effort"));
  const rows = choosing === "model"
    ? [{ key: "", value: undefined, label: t('settings.default'), description: defaultRow ? t('settings.defaultModelFor', { label: defaultRow.label }) : t('settings.defaultModel') },
      ...(catalog?.models ?? []).filter(row => row.value !== "default").map(row => ({ key: row.value, value: row.value, label: row.label,
        description: row.description ?? (row.orchestrator && orchestratorRoles(row.orchestrator)) }))]
    : [{ key: "", value: undefined, label: t('settings.default'), description: defaultEffort ? t('settings.defaultEffortFor', { label: defaultEffort }) : t('settings.defaultEffort') },
      ...levels.map(level => ({ key: level, value: level, label: level, description: effortDescription(modelRow ?? (choices.model === undefined ? defaultRow : undefined), level) }))];
  const bypass = choices.bypass ?? defaultBypass;
  const launchLabel = t(bypass ? 'app.startBypass' : 'app.startNormally');
  const launchRows = [{ key: "normal", label: t('app.startNormally'), description: t('app.launchNormalHelp', agentWords(agent)) },
    { key: "bypass", label: t('app.startBypass'), description: t(BYPASS_TIP[agent ?? "claude"]) }] as const;
  function choose(value: string | undefined) {
    if (openKind === "model") onChange(withLaunch(validLaunchChoices(catalog, { model: value, effort: choices.effort }), choices));
    else onChange({ ...choices, effort: value as LaunchChoices["effort"] });
    setOpenKind(undefined);
  }
  return <div className="session-settings draft-settings" ref={container} data-draft-settings={state.status}>
    {(["model", "effort"] as const).map(kind => <button key={kind} type="button" className={`session-setting-trigger${openKind === kind ? " selected" : ""}`}
      data-setting-kind={kind} aria-label={t('settings.choose', { kind })} aria-haspopup="dialog" aria-expanded={openKind === kind}
      disabled={disabled || (kind === "effort" && !!catalog && !levels.length)}
      {...tip(t('settings.draftTitle', { kind, label: label(kind) }), kind === "effort" && catalog && !levels.length
        ? saved ? t('agy.orchestratorEffort', { saved }) : t('settings.effortUnsupported')
        : `${kind === "model" && saved ? `${t('agy.orchestratorModel', { saved })}\n` : ""}${t(kind === "model" ? 'settings.draftModelHelp' : 'settings.draftEffortHelp', agentWords(agent))}\n${t('settings.draftScope', agentWords(agent))}`,
        settingCard(t(kind === "model" ? 'settings.model' : 'settings.effort'), label(kind), kind === "effort" && catalog && !levels.length
          ? [saved ? t('agy.orchestratorEffort', { saved }) : t('settings.effortUnsupported')]
          : [t(kind === "model" ? 'settings.draftModelHelp' : 'settings.draftEffortHelp', agentWords(agent)),
            kind === "model" && saved ? t('agy.orchestratorModel', { saved }) : ""],
          undefined, t('settings.draftScope', agentWords(agent))))}
      onClick={() => setOpenKind(openKind === kind ? undefined : kind)}>
      {kind === "model" && <span className="mini-claude" aria-hidden="true"><Box size={14} strokeWidth={1.7} /></span>}
      <span>{label(kind)}</span>{state.status === "loading" && openKind === kind ? <Loader2 size={11} className="rotating" /> : <ChevronDown size={11} />}
    </button>)}
    {/* Full access, as the resume bar's 「完全放行续接」: starts from Settings → Session's per-CLI default. */}
    <button type="button" className={`session-setting-trigger launch-mode-trigger${openKind === "launch" ? " selected" : ""}`}
      data-setting-kind="launch" data-launch-mode={bypass ? "bypass" : "normal"} aria-label={t('app.launchModeChoose')} aria-haspopup="dialog"
      aria-expanded={openKind === "launch"} disabled={disabled}
      {...tip(t('app.launchModeTip', { label: launchLabel }), `${t(bypass ? BYPASS_TIP[agent ?? "claude"] : 'app.launchNormalHelp', agentWords(agent))}\n${t('app.launchModeFooter')}`)}
      onClick={() => setOpenKind(openKind === "launch" ? undefined : "launch")}>
      {bypass ? <ShieldOff size={13} aria-hidden="true" /> : <Shield size={13} aria-hidden="true" />}<span>{launchLabel}</span><ChevronDown size={11} />
    </button>
    {CLI_DISPLAY[agent ?? "claude"].settingsFile && <button type="button" className={"session-setting-trigger" + (openKind === "file" ? " selected" : "")}
      data-setting-kind="file" aria-label={settingsText('conversationSettings.title', agent)} aria-haspopup="dialog" aria-expanded={openKind === "file"}
      disabled={disabled} {...tip(file ?? t('conversationSettings.default'), settingsText('conversationSettings.help', agent))}
      onClick={() => setOpenKind(openKind === "file" ? undefined : "file")}>
      <span>{file ? file.split("/").at(-1) : t('conversationSettings.default')}</span><ChevronDown size={11} />
    </button>}
    {openKind === "file" && <section ref={fileMenu} className="session-setting-menu settings-file-menu" role="dialog" aria-label={settingsText('conversationSettings.title', agent)} data-setting-menu="file">
      <div className="setting-menu-heading"><strong>{settingsText('conversationSettings.title', agent)}</strong>
        <button className="icon-button" type="button" aria-label={t('settings.closeMenu')} onClick={() => setOpenKind(undefined)}><X size={14} /></button>
      </div>
      <SettingsFileEditor workspaceId={workspaceId} agent={agent} initial={file} mode="draft" onApply={(next, result) => {
        if (result) {
          onChange(withLaunch(validLaunchChoices(result, choices), choices));
          setState({ status: 'ready', catalog: result });
        }
        onFile(next);
      }} />
    </section>}
    {openKind === "launch" && <section ref={launchMenu} className="session-setting-menu launch-mode-menu" role="dialog" aria-label={t('app.launchModeChoose')} data-setting-menu="launch">
      <div className="setting-menu-heading"><strong>{t('app.launchModeTitle')}</strong>
        <button className="icon-button" type="button" aria-label={t('settings.closeMenu')} onClick={() => setOpenKind(undefined)}><X size={14} /></button></div>
      <div className="setting-options" role="listbox" aria-label={t('app.launchModeTitle')}>
        {launchRows.map(row => {
          const chosen = (bypass ? "bypass" : "normal") === row.key;
          return <button type="button" className="setting-option" role="option" key={row.key} data-option-value={row.key} aria-selected={chosen}
            onClick={() => { onChange({ model: choices.model, effort: choices.effort, bypass: row.key === "bypass" }); setOpenKind(undefined); }}
            title={`${row.label}\n${row.description}`}>
            {row.key === "bypass" ? <ShieldOff size={14} aria-hidden="true" /> : <Shield size={14} aria-hidden="true" />}
            <span><strong>{row.label}</strong><small>{row.description}</small></span>{chosen ? <Check size={13} /> : null}
          </button>;
        })}
      </div>
      <div className="setting-menu-footer"><span role="status">{t('app.launchModeFooter')}</span></div>
    </section>}
    {choosing && <section ref={choiceMenu} className="session-setting-menu" role="dialog" aria-label={t('settings.choose', { kind: choosing })} data-setting-menu={choosing}>
      <div className="setting-menu-heading"><strong>{names(choosing)}</strong>
        <button className="icon-button" type="button" aria-label={t('settings.closeMenu')} onClick={() => setOpenKind(undefined)}><X size={14} /></button></div>
      {state.status === "loading" && <div className="setting-menu-loading" role="status"><Loader2 size={15} className="rotating" /><span>{t('settings.readingModels')}</span></div>}
      {state.status === "failed" && <div className="setting-menu-error" role="alert">{state.error}</div>}
      {catalog && <div className="setting-options" role="listbox" aria-label={t('settings.available', { kind: openKind })}>
        {rows.map(row => {
          const chosen = (choosing === "model" ? choices.model : choices.effort) === row.value;
          return <button type="button" className="setting-option" role="option" key={row.key} data-option-value={row.key} aria-selected={chosen}
            onClick={() => choose(row.value)} title={row.description ? `${row.label}\n${row.description}` : row.label}>
            <span><strong>{row.label}</strong>{row.description && <small>{row.description}</small>}</span>{chosen ? <Check size={13} /> : null}
          </button>;
        })}
      </div>}
      <div className="setting-menu-footer"><span role="status">{t(state.status === "failed" ? 'settings.retryOrDefault' : 'settings.draftFooter')}</span>
        {state.status === "failed" && <button className="icon-button" type="button" aria-label={t('settings.reread', { kind: choosing })} title={t('settings.rereadTitle')}
          onClick={() => load(true)}><RefreshCw size={13} /></button>}</div>
    </section>}
  </div>;
}
