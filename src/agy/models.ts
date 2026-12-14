// agy's models as Lectern's model and effort menus. `agy models` lists one row per variant ("id<TAB>label"); a
// signed-in account's models come in reasoning-effort variants ("gemini-4-neon-high<TAB>Gemini 4 Neon (High)"),
// which agy's own /model picker shows as one row with an effort gauge. Lectern does the same: one row per base
// model (`/model gemini-4-neon`), its variants' levels as the efforts; a launch names the variant (agyVariant).
import { EFFORT_LEVELS, defaultEffortFor, defaultModelChoice, isAgyOrchestratorName, isEffortLevel, type AgyOrchestrator, type EffortLevel, type LaunchChoices, type ModelCatalog,
  type ModelChoice } from '../shared/model-catalog';

const SUFFIX = /^(.*\S)\s+\((low|medium|high|xhigh|max)\)$/i;

/** "Gemini 4 Neon (High)" → { base: "Gemini 4 Neon", effort: "high" }; a name without an effort suffix stays whole. */
export function agyModelName(label: string): { base: string; effort?: EffortLevel } {
  const match = SUFFIX.exec(label.trim());
  const effort = match?.[2].toLowerCase();
  return match && isEffortLevel(effort) ? { base: match[1], effort } : { base: label.trim() };
}

/** The row Lectern's model menu lists a reported model under: "Gemini 4 Neon" for "Gemini 4 Neon (High)",
 * "Orchestrator" for "Orchestrator (Neon)"; none for a name that is its own row. */
export function agyModelFamily(name: string): string | undefined {
  if (isAgyOrchestratorName(name)) return 'Orchestrator';
  const { base, effort } = agyModelName(name);
  return effort ? base : undefined;
}

/** `agy models` output: the "id<TAB>label" rows (progress and errors go to stderr). */
export function parseAgyModelList(text: string): { id: string; label: string }[] {
  return text.split('\n').flatMap(line => {
    const match = /^(\S+)\t(.+)$/.exec(line.trim());
    return match ? [{ id: match[1], label: match[2].trim() }] : [];
  });
}

/** The Orchestrator rows' key in agyModelChoices (no model name starts with a control character). */
const ORCHESTRATOR = '\u0001orchestrator';

/** What agyModelChoices knows besides the list: the Orchestrator's saved Planner and Executor, and the model a new
 * session starts with (`agy -p /model`). */
export interface AgySaved { orchestrator?: AgyOrchestrator; current?: { id?: string; label?: string } }

/** The variant the Orchestrator row switches to: the one a new session starts with, else the first listed. Which one
 * hardly matters: on a Google AI Pro account (agy 1.5.27) `/model` to any of "Orchestrator (Neon/Carbon/Argon)" keeps
 * the saved Planner and Executor ("orchestrator" in settings.json), and the /model panel shows those for each. */
function orchestratorVariant(variants: { id: string; label: string }[], saved: AgySaved): string {
  const current = saved.current && variants.find(row => row.id === saved.current!.id || row.label === saved.current!.label);
  return (current ?? variants[0]).id;
}

/** The variants grouped as agy's picker groups them: the same name before an effort suffix, and ids that are one
 * base id plus "-<level>" (or the base id itself). Anything else, and a lone variant, stays its own row. The
 * Orchestrator variants are one row "Orchestrator", where the first is listed, as in agy's /model panel: no effort
 * of its own (the Planner and Executor each have one, set in the terminal's /model). */
export function agyModelChoices(list: { id: string; label: string }[], saved: AgySaved = {}): ModelChoice[] {
  const groups = new Map<string, { id: string; label: string; effort?: EffortLevel; baseId: string }[]>();
  for (const row of list) {
    const { base, effort } = agyModelName(row.label);
    const baseId = effort && row.id.toLowerCase().endsWith(`-${effort}`) ? row.id.slice(0, -effort.length - 1) : row.id;
    const key = isAgyOrchestratorName(row.label) ? ORCHESTRATOR : effort ? base : `\0${row.id}`;
    groups.set(key, [...groups.get(key) ?? [], { ...row, effort, baseId }]);
  }
  return [...groups.entries()].flatMap(([key, rows]) => {
    if (key === ORCHESTRATOR) return [{ value: orchestratorVariant(rows, saved), label: 'Orchestrator', efforts: [], orchestrator: { ...saved.orchestrator } }];
    const value = rows[0].baseId;
    const grouped = rows.length > 1 && rows.every(row => row.effort && row.baseId === value) && new Set(rows.map(row => row.effort)).size === rows.length;
    if (!grouped) return rows.map(row => ({ value: row.id, label: row.label, efforts: [] }));
    const efforts = EFFORT_LEVELS.filter(level => rows.some(row => row.effort === level));
    return [{ value, label: agyModelName(rows[0].label).base, efforts }];
  });
}

/** The row of agy's list a launch runs: a model row's variant at a level ("gemini-4-neon-high", "Gemini 4 Neon (High)" for
 * gemini-4-neon at high, the row as agyModelChoices groups it: `gemini-3.5-flash` is its own High variant), or without
 * a level a model whose name has none ("Orchestrator (Neon)"). None for anything else: agy resolves a name without
 * its level to its default model, not to that model (1.5.30). */
export function agyVariant(list: { id: string; label: string }[], model: string, effort?: EffortLevel): { id: string; label: string } | undefined {
  return list.find(row => {
    const level = agyModelName(row.label).effort;
    if (!effort) return !level && row.id === model;
    return level === effort && (row.id.toLowerCase().endsWith(`-${level}`) ? row.id.slice(0, -level.length - 1) : row.id) === model;
  });
}

/** `agy -p /model --output-format json`: the model a new session starts with (the saved default). */
export function parseAgyCurrentModel(text: string): { id?: string; label?: string; effort?: EffortLevel } | undefined {
  try {
    const data = JSON.parse(text.trim().split('\n').find(line => line.startsWith('{')) ?? '')?.command?.data;
    if (!data || typeof data !== 'object') return;
    const id = typeof data.id === 'string' && data.id ? data.id : undefined, label = typeof data.label === 'string' && data.label ? data.label : undefined;
    const effort = typeof data.effort === 'string' && isEffortLevel(data.effort.toLowerCase()) ? data.effort.toLowerCase() as EffortLevel : undefined;
    return id || label ? { ...(id && { id }), ...(label && { label }), ...(effort && { effort }) } : undefined;
  } catch { return; }
}

/** The row a model (id or name, as agy reports it) belongs to. */
export function agyModelRow(models: ModelChoice[], model: { id?: string; label?: string }): ModelChoice | undefined {
  const base = model.label ? agyModelName(model.label).base : undefined;
  return models.find(row => row.value === model.id) ?? models.find(row => row.label === model.label)
    ?? (base !== undefined ? models.find(row => row.efforts.length && row.label === base) : undefined)
    ?? (model.id ? models.find(row => row.efforts.some(level => `${row.value}-${level}` === model.id)) : undefined)
    ?? (isAgyOrchestratorName(model.label) ? models.find(row => row.orchestrator) : undefined);
}

/** A saved role: agy's model name with its effort ("Claude Opus 5.5 (High)"), shown as text. */
const role = (value: unknown) => typeof value === 'string' && value.trim() && value.length <= 200
  // eslint-disable-next-line no-control-regex
  && !/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/u.test(value) ? value.trim() : undefined;

/** The Orchestrator's Planner and Executor saved in agy's settings ("orchestrator": { "planner": …, "executor": … }):
 * the user's settings.json, then a conversation's settings file, the later one winning for each role. Unreadable
 * or missing: none. */
export function agyOrchestratorSettings(...texts: string[]): AgyOrchestrator {
  const saved: AgyOrchestrator = {};
  for (const text of texts) {
    let data: { orchestrator?: Record<string, unknown> } | undefined;
    try { data = JSON.parse(text); } catch { continue; }
    const roles = data && typeof data === 'object' && data.orchestrator && typeof data.orchestrator === 'object' ? data.orchestrator : undefined;
    const planner = role(roles?.planner), executor = role(roles?.executor);
    if (planner) saved.planner = planner;
    if (executor) saved.executor = executor;
  }
  return saved;
}

/** The levels `--effort` sets through an enterprise model gateway (agy 1.5.27: sent as thinkingLevel LOW/MEDIUM/HIGH
 * for every model, even ones it does not know; `none`, `xhigh` and `max` are refused for most). */
export const AGY_GATEWAY_EFFORTS: readonly EffortLevel[] = ['low', 'medium', 'high'];

/** An enterprise model gateway's models: one row each ("gemini-4-carbon<TAB>Gemini 4 Carbon (Medium)" for a model agy
 * knows, its default level in the name; others plain), every one taking the gateway levels at launch only. */
export function agyGatewayModelChoices(list: { id: string; label: string }[]): ModelChoice[] {
  return list.map(row => {
    const { base, effort } = agyModelName(row.label);
    const known = effort && AGY_GATEWAY_EFFORTS.includes(effort) ? effort : undefined;
    return { value: row.id, label: known ? base : row.label, efforts: [...AGY_GATEWAY_EFFORTS], ...(known && { defaultEffort: known }) };
  });
}

/** `gateway`: agy runs through an enterprise model gateway (AGY_LLM_GATEWAY_URL set where it runs). `orchestrator`:
 * the saved Planner and Executor (agyOrchestratorSettings). */
export function agyModelCatalog(list: string, current: string, version?: string, gateway = false, orchestrator?: AgyOrchestrator): ModelCatalog {
  const now = parseAgyCurrentModel(current);
  const models = gateway ? agyGatewayModelChoices(parseAgyModelList(list)) : agyModelChoices(parseAgyModelList(list), { orchestrator, current: now });
  const row = now && agyModelRow(models, now);
  const effort = gateway ? row?.defaultEffort : now?.effort ?? (now?.label ? agyModelName(now.label).effort : undefined);
  return { observedAt: new Date().toISOString(), ...(version && { version }), models, ...(gateway && { gateway }),
    defaults: { ...(row && { settingModel: row.value }), ...(now?.id && { model: now.id }), ...(row && effort && row.efforts.includes(effort) && { effort }) } };
}

/** A gateway launch's `--model` and `--effort`: the chosen ones, else the default model and its default level (agy
 * would pick the same) so the pane records what it runs at. `remembered`: a resume's, checked against the list now: a
 * model it no longer offers gives no flags (agy's default model), a level the model no longer takes its default. */
export function agyGatewayLaunch(catalog: ModelCatalog, choices: LaunchChoices, remembered = false): LaunchChoices {
  const chosen = choices.model !== undefined ? catalog.models.find(row => row.value === choices.model) : undefined;
  const row = chosen ?? (remembered && choices.model !== undefined ? undefined : defaultModelChoice(catalog));
  if (!row) return {};
  const effort = choices.effort && row.efforts.includes(choices.effort) ? choices.effort : row.defaultEffort;
  return { model: row.value, ...(effort && { effort }) };
}

/** A new chat's model and effort as agy is started with them: through a gateway agyGatewayLaunch. Signed in, a chosen
 * model or level names one variant (AgyBackend launch): a level alone is the default model's, a model with levels
 * alone runs at the level the draft shows as its default (defaultEffortFor), else agy's own rule (medium, else the
 * lowest). Nothing chosen: agy's saved default, no flags. */
export function agyLaunchChoices(catalog: ModelCatalog, choices: LaunchChoices): LaunchChoices {
  if (catalog.gateway) return agyGatewayLaunch(catalog, choices);
  if (choices.model === undefined && choices.effort === undefined) return choices;
  const row = choices.model !== undefined ? catalog.models.find(item => item.value === choices.model) : defaultModelChoice(catalog);
  if (!row) return choices;
  const effort = !row.efforts.length ? undefined
    : choices.effort ?? defaultEffortFor(catalog, row.value) ?? (row.efforts.includes('medium') ? 'medium' : row.efforts[0]);
  return { model: row.value, ...(effort && { effort }) };
}

/** The level a gateway conversation runs at: what Lectern started it with while it runs that model (agy applies
 * `--effort` to the launch model only), else the model's own default. */
export function agyGatewayEffort(models: ModelChoice[], current: number | undefined, launch: { model?: string; effort?: EffortLevel }): EffortLevel | undefined {
  const row = current === undefined ? undefined : models[current];
  if (!row) return launch.model === undefined ? launch.effort : undefined;
  return launch.effort && (launch.model === undefined || launch.model === row.value) ? launch.effort : row.defaultEffort;
}
