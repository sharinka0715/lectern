// agy's models as Lectern's model and effort menus. `agy models` lists one row per variant ("id<TAB>label"); a
// signed-in account's models come in reasoning-effort variants ("gemini-4-neon-high<TAB>Gemini 4 Neon (High)"),
// which agy's own /model picker shows as one row with an effort gauge. Lectern does the same: one row per base
// model (`--model gemini-4-neon`, which agy accepts with `--effort`), its variants' levels as the efforts.
import { EFFORT_LEVELS, defaultModelChoice, isEffortLevel, type EffortLevel, type LaunchChoices, type ModelCatalog, type ModelChoice } from '../shared/model-catalog';

const SUFFIX = /^(.*\S)\s+\((low|medium|high|xhigh|max)\)$/i;

/** "Gemini 4 Neon (High)" → { base: "Gemini 4 Neon", effort: "high" }; a name without an effort suffix stays whole. */
export function agyModelName(label: string): { base: string; effort?: EffortLevel } {
  const match = SUFFIX.exec(label.trim());
  const effort = match?.[2].toLowerCase();
  return match && isEffortLevel(effort) ? { base: match[1], effort } : { base: label.trim() };
}

/** `agy models` output: the "id<TAB>label" rows (progress and errors go to stderr). */
export function parseAgyModelList(text: string): { id: string; label: string }[] {
  return text.split('\n').flatMap(line => {
    const match = /^(\S+)\t(.+)$/.exec(line.trim());
    return match ? [{ id: match[1], label: match[2].trim() }] : [];
  });
}

/** The variants grouped as agy's picker groups them: the same name before an effort suffix, and ids that are one
 * base id plus "-<level>" (or the base id itself). Anything else, and a lone variant, stays its own row. */
export function agyModelChoices(list: { id: string; label: string }[]): ModelChoice[] {
  const groups = new Map<string, { id: string; label: string; effort?: EffortLevel; baseId: string }[]>();
  for (const row of list) {
    const { base, effort } = agyModelName(row.label);
    const baseId = effort && row.id.toLowerCase().endsWith(`-${effort}`) ? row.id.slice(0, -effort.length - 1) : row.id;
    const key = effort ? base : `\0${row.id}`;
    groups.set(key, [...groups.get(key) ?? [], { ...row, effort, baseId }]);
  }
  return [...groups.values()].flatMap(rows => {
    const value = rows[0].baseId;
    const grouped = rows.length > 1 && rows.every(row => row.effort && row.baseId === value) && new Set(rows.map(row => row.effort)).size === rows.length;
    if (!grouped) return rows.map(row => ({ value: row.id, label: row.label, efforts: [] }));
    const efforts = EFFORT_LEVELS.filter(level => rows.some(row => row.effort === level));
    return [{ value, label: agyModelName(rows[0].label).base, efforts }];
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
    ?? (model.id ? models.find(row => row.efforts.some(level => `${row.value}-${level}` === model.id)) : undefined);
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

/** `gateway`: agy runs through an enterprise model gateway (AGY_LLM_GATEWAY_URL set where it runs). */
export function agyModelCatalog(list: string, current: string, version?: string, gateway = false): ModelCatalog {
  const models = gateway ? agyGatewayModelChoices(parseAgyModelList(list)) : agyModelChoices(parseAgyModelList(list));
  const now = parseAgyCurrentModel(current);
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

/** The level a gateway conversation runs at: what Lectern started it with while it runs that model (agy applies
 * `--effort` to the launch model only), else the model's own default. */
export function agyGatewayEffort(models: ModelChoice[], current: number | undefined, launch: { model?: string; effort?: EffortLevel }): EffortLevel | undefined {
  const row = current === undefined ? undefined : models[current];
  if (!row) return launch.model === undefined ? launch.effort : undefined;
  return launch.effort && (launch.model === undefined || launch.model === row.value) ? launch.effort : row.defaultEffort;
}
