// The model and effort choices Claude Code offers on a machine, as its SDK
// reports them (initialize + get_settings), without opening the TUI.
import { t } from './i18n';

/** Every CLI's reasoning efforts, in the order their menus list them: Claude Code's and Antigravity CLI's are low … max;
 * Codex CLI also has none, minimal, ultra and persistent (gpt-6.3-astra's long-running level), and lists persistent
 * before max and ultra (its picker keeps those two under "More reasoning…"; Alt+. goes xhigh → persistent → max). */
export const EFFORT_LEVELS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'persistent', 'max', 'ultra'] as const;
export type EffortLevel = typeof EFFORT_LEVELS[number];
export const isEffortLevel = (value: unknown): value is EffortLevel =>
  typeof value === 'string' && (EFFORT_LEVELS as readonly string[]).includes(value);
/** Claude Code's levels (`--effort`, its SDK's supportedEffortLevels): what its model probe and launch accept. */
export const CLAUDE_EFFORT_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'] as const satisfies readonly EffortLevel[];
export const isClaudeEffortLevel = (value: unknown): value is EffortLevel =>
  typeof value === 'string' && (CLAUDE_EFFORT_LEVELS as readonly string[]).includes(value);

/** A model value that can be passed as one argv item: an alias, an ID, or a
 * gateway ID such as `codex/gpt-6-sol` or `claude-fable-5-1[1m]`. Never an option. */
export const MODEL_VALUE = /^[A-Za-z0-9][A-Za-z0-9._:/@+[\]-]{0,199}$/;
export const isModelValue = (value: unknown): value is string => typeof value === 'string' && MODEL_VALUE.test(value);

export interface ModelChoice {
  /** What `--model` and `/model` take: `default`, an alias, or a model ID. */
  value: string;
  /** The wire model this row resolves to, when the CLI reports it. */
  resolvedModel?: string;
  /** Exactly the native menu row's name and description. */
  label: string;
  description?: string;
  /** Effort levels the model accepts, in the native slider's order. Empty: no effort control. */
  efforts: EffortLevel[];
  /** The level the model runs at when none is chosen: Antigravity CLI through an enterprise model gateway (the variant
   * its model list names, "Gemini 4 Carbon (Medium)"), Codex CLI (its catalog's default_reasoning_level). Absent: the
   * CLI's own default, no level. */
  defaultEffort?: EffortLevel;
  /** What a level does on this model, as the CLI's menu says it (Codex CLI: "Keep working on long-running tasks").
   * Absent: the menu shows the level alone. */
  effortNotes?: Partial<Record<EffortLevel, string>>;
  /** Antigravity CLI's Orchestrator: its variants ("Orchestrator (Neon)") as one row, as agy's /model panel lists
   * them, with the Planner and Executor saved in the machine's settings (each a model at an effort, set in the
   * terminal's /model). Nothing saved: empty. */
  orchestrator?: AgyOrchestrator;
}

/** An Orchestrator's saved roles, as agy names them in its settings ("Claude Opus 5.5 (High)"). */
export interface AgyOrchestrator { planner?: string; executor?: string }

/** "Orchestrator", "Orchestrator (Neon)": the names agy gives its Orchestrator variants. */
export const isAgyOrchestratorName = (name: string | undefined): boolean => !!name && /^Orchestrator(?:\s+\([^()]+\))?$/.test(name.trim());

export interface ModelCatalog {
  /** When the machine was asked (ISO). The list stays until the app quits. */
  observedAt: string;
  /** The Claude Code version that answered. */
  version?: string;
  models: ModelChoice[];
  /** What a new session on this machine starts with when nothing is chosen. */
  defaults: {
    /** The resolved model ID, e.g. claude-opus-5-5. */
    model?: string;
    /** The `model` setting as written, e.g. opus. */
    settingModel?: string;
    effort?: EffortLevel;
    ultracodeAvailable?: boolean;
  };
  /** Antigravity CLI through an enterprise model gateway (AGY_LLM_GATEWAY_URL): the effort is chosen when it starts
   * (`--effort`); agy can neither change nor report it mid-conversation. */
  gateway?: boolean;
  /** Codex CLI: where its list came from and what the machine's configuration says (src/codex/models.ts). */
  codex?: CodexCatalogInfo;
}

/** How a Codex CLI on a machine is signed in and where its requests go: `subscription` (the built-in OpenAI provider with
 * a ChatGPT sign-in: the only one with quota), `api` (the built-in provider with an API key), `gateway` (another
 * model_provider), `signed-out`, `unknown` (`codex login status` said something else, or could not run). */
export type CodexRoute = 'subscription' | 'api' | 'gateway' | 'signed-out' | 'unknown';

/** A Codex model's context, as its catalog row gives it with the configuration's overrides applied. */
export interface CodexModelContext {
  /** The model's window W: model_context_window when set (no more than max_context_window), else the catalog's. */
  window?: number;
  /** effective_context_window_percent (95 when the catalog says nothing): Codex reports W × this / 100 as the window. */
  percent: number;
  /** The auto-compact limit before the 90% cap: model_auto_compact_token_limit when set (`configured`), else the catalog's. */
  autoCompactLimit?: number;
  configured?: boolean;
}

export interface CodexCatalogInfo {
  /** $CODEX_HOME on the machine: a list is one machine's, one CLI's and one CODEX_HOME's. */
  home: string;
  /** models_cache.json (what Codex last fetched for the account), model_catalog_json (the configuration's own file), or
   * the catalog built into codex (`codex debug models --bundled`, when neither is there or readable). */
  source: 'cache' | 'catalog-json' | 'bundled';
  route: CodexRoute;
  /** model_provider as configured ("openai" when unset). */
  provider: string;
  /** service_tier as configured ("default", "fast", "flex"). */
  serviceTier?: string;
  /** Each listed model's context, and the configured model's (by slug) when the list leaves it out. */
  context: Record<string, CodexModelContext>;
  /** The `--profile` the list was read with (its `<name>.config.toml` over config.toml). */
  profile?: string;
  /** config.toml still selects a legacy profile (`profile = "name"`): Codex 0.177.3 refuses to start with it. */
  legacyProfile?: string;
}

/** A renderer request for a machine's lists, and what it gets back. */
export type ModelCatalogState = { status: 'loading' } | { status: 'ready'; catalog: ModelCatalog } | { status: 'failed'; error: string };

/** Choices made in a new-chat draft; applied only to that session's launch. */
export interface LaunchChoices { model?: string; effort?: EffortLevel }

/** The row a new session starts on: the setting's row, else the `default` row. */
export function defaultModelChoice(catalog: ModelCatalog): ModelChoice | undefined {
  const { settingModel, model } = catalog.defaults;
  return (settingModel !== undefined ? catalog.models.find(row => row.value === settingModel) : undefined)
    ?? catalog.models.find(row => row.value === 'default')
    ?? (model !== undefined ? catalog.models.find(row => row.resolvedModel === model || row.value === model) : undefined);
}

/** Effort levels offered for a model row, or for the default row when none is chosen. */
export function effortsFor(catalog: ModelCatalog, value?: string): EffortLevel[] {
  const row = value === undefined ? defaultModelChoice(catalog) : catalog.models.find(item => item.value === value);
  return row?.efforts ?? [];
}

/** The level a new session on a model row (the default row when none is chosen) starts at without a chosen one: the
 * machine's setting when that model takes it (never through an Antigravity CLI gateway, where `--effort` is per launch),
 * else the row's own default level (Codex CLI's default_reasoning_level, a gateway variant's). */
export function defaultEffortFor(catalog: ModelCatalog, value?: string): EffortLevel | undefined {
  const row = value === undefined ? defaultModelChoice(catalog) : catalog.models.find(item => item.value === value);
  const levels = row?.efforts ?? [];
  const setting = catalog.gateway ? undefined : catalog.defaults.effort;
  const level = setting !== undefined && levels.includes(setting) ? setting : row?.defaultEffort;
  return level !== undefined && levels.includes(level) ? level : undefined;
}

/** A level's words in the level menus: the CLI's own (Codex CLI's catalog: "Keep working on long-running tasks") after
 * Lectern's note for a level that runs long (persistent) or uses quota faster (max, ultra). Only a row that describes its
 * levels (`effortNotes`: Codex CLI's) has any; Claude Code's and Antigravity CLI's levels show alone. */
export function effortDescription(row: ModelChoice | undefined, level: EffortLevel): string | undefined {
  if (!row?.effortNotes) return;
  const note = level === 'persistent' ? t('codexModels.persistentNote') : level === 'max' || level === 'ultra' ? t('codexModels.fasterUsageNote') : undefined;
  return [note, row.effortNotes[level]].filter(Boolean).join(' · ') || undefined;
}

/** Drop choices the catalog no longer offers (another folder, a changed machine). */
export function validLaunchChoices(catalog: ModelCatalog | undefined, choices: LaunchChoices): LaunchChoices {
  if (!catalog) return {};
  const model = choices.model !== undefined && catalog.models.some(row => row.value === choices.model) ? choices.model : undefined;
  const effort = choices.effort !== undefined && effortsFor(catalog, model).includes(choices.effort) ? choices.effort : undefined;
  return { ...(model !== undefined && model !== 'default' && { model }), ...(effort !== undefined && { effort }) };
}
