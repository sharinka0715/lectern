// Where a CLI compacts the conversation on its own, in context tokens: the context ring under the input box is full
// there. Probe: scripts/cc-matrix/probe-compact-threshold.mjs (Claude Code); agy's values were measured offline per model.

/** The threshold and how Lectern knows it: `override` (AGY_CLI_AUTO_COMPACT_OVERRIDE), `model` (Antigravity CLI's
 * built-in value for the model), `window` (Claude Code: the model's window, less what it keeps free), `estimate`
 * (Claude Code: its auto-compact window, inferred from the share its status line rounds). */
export interface CompactThreshold { tokens: number; source: 'override' | 'model' | 'window' | 'estimate'; override?: string }

/** Claude Code keeps min(max output, 20,000) for the reply and 13,000 more free: it compacts at its auto-compact window
 * less 33,000 (2.1.334 and 2.1.337 code; 2.1.332, 2.1.341 and 2.1.345 measured: 67,000 with a 100,000 window). */
export const CLAUDE_COMPACT_RESERVE = 33_000;
export function claudeCompactThreshold(window: number, source: 'window' | 'estimate'): CompactThreshold | undefined {
  return window > CLAUDE_COMPACT_RESERVE ? { tokens: window - CLAUDE_COMPACT_RESERVE, source } : undefined;
}

/** Antigravity CLI 1.5.29's built-in thresholds (its model_profiles, CASCADE_USE_EXPERIMENT_CHECKPOINTER's
 * max_token_limit), by the model it runs: Gemini 4 Neon and Carbon 512,000, every other model (Gemini 4 Hydrogen and
 * Argon, the Gemini 3.x models, Claude, GPT-OSS, an Orchestrator, a model agy does not know) 256,000. Measured offline
 * through an enterprise gateway, each model on its own; agy names a known model by id ("gemini-4-neon") or by its
 * display name ("Gemini 4 Neon (High)"). */
export const AGY_COMPACT_DEFAULT = 256_000;
const AGY_COMPACT_MODELS: [RegExp, number][] = [[/\bgemini[- ]4[- ](?:neon|carbon)\b/iu, 512_000]];
export function agyModelCompactThreshold(model: string): number {
  return AGY_COMPACT_MODELS.find(([pattern]) => pattern.test(model))?.[1] ?? AGY_COMPACT_DEFAULT;
}

/** AGY_CLI_AUTO_COMPACT_OVERRIDE as agy reads it: a token count ("700000"), with k, K or M ("50k", "0.5M"), or a share
 * of the model's window ("80%", "12.5%"); one that is not such, is 0, or is over the window (or 100%) agy ignores. */
export function agyCompactOverride(value: string, window?: number): number | undefined {
  const match = /^(\d+(?:\.\d+)?)([kKM%]?)$/u.exec(value.trim());
  if (!match) return;
  const amount = Number(match[1]), unit = match[2];
  if (unit === '%' && (!window || amount > 100)) return;
  const tokens = Math.round(unit === '%' ? window! * amount / 100 : amount * (unit === 'M' ? 1e6 : unit ? 1e3 : 1));
  return tokens > 0 && (!window || tokens <= window) ? tokens : undefined;
}

/** Antigravity CLI's threshold: the override when agy runs with one it takes, else its value for the model. */
export function agyCompactThreshold(model: string, window?: number, override?: string): CompactThreshold {
  const tokens = override === undefined ? undefined : agyCompactOverride(override, window);
  return tokens !== undefined ? { tokens, source: 'override', override: override!.trim() } : { tokens: agyModelCompactThreshold(model), source: 'model' };
}
