// Where a CLI compacts the conversation on its own, in context tokens: the context ring under the input box is full
// there. Probe: scripts/cc-matrix/probe-compact-threshold.mjs (Claude Code); agy's values were measured offline per model.

/** The threshold and how Lectern knows it: `override` (AGY_CLI_AUTO_COMPACT_OVERRIDE; Codex CLI's
 * model_auto_compact_token_limit below its cap), `model` (Antigravity CLI's built-in value for the model; Codex CLI's
 * from its catalog), `window` (Claude Code: the model's window, less what it keeps free), `estimate` (Claude Code: its
 * auto-compact window, inferred from the share its status line rounds; Codex CLI: from the window it reports). */
export interface CompactThreshold {
  tokens: number; source: 'override' | 'model' | 'window' | 'estimate'; override?: string;
  /** How the override is set, as shown (Codex CLI: "model_auto_compact_token_limit = 200000"); absent: Antigravity CLI's
   * environment variable with `override`. */
  setting?: string;
}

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

/** Codex CLI 0.177.3 (protocol/src/openai_models.rs auto_compact_token_limit, core/src/session/context_window.rs): it
 * compacts once the context reaches min(the limit, 90% of the model's window W), the limit being
 * model_auto_compact_token_limit when configured (`configured`), else the catalog's auto_compact_token_limit. The
 * window it reports (token_count's model_context_window, /status) is W × effective_context_window_percent (95) / 100:
 * without W from the catalog (a model it hides), W comes back from that one (`reported`), and the cap is an estimate. */
export function codexCompactThreshold(context: { window?: number; percent?: number; autoCompactLimit?: number; configured?: boolean } | undefined,
  reported?: number): CompactThreshold | undefined {
  const percent = context?.percent ?? 95, limit = context?.autoCompactLimit;
  const window = context?.window ?? (reported && percent > 0 ? Math.round(reported * 100 / percent) : undefined);
  const cap = window !== undefined ? Math.floor(window * 9 / 10) : undefined;
  const setting = context?.configured && limit !== undefined ? { setting: `model_auto_compact_token_limit = ${limit}` } : {};
  if (limit !== undefined && (cap === undefined || limit < cap)) return { tokens: limit, source: context?.configured ? 'override' : 'model', ...setting };
  if (cap === undefined) return;
  return { tokens: cap, source: context?.window !== undefined ? 'model' : 'estimate' };
}

/** The window Codex CLI reports for a model: W × effective_context_window_percent / 100 (usable_context_window). */
export function codexReportedWindow(context: { window?: number; percent?: number } | undefined): number | undefined {
  return context?.window !== undefined ? Math.floor(context.window * (context.percent ?? 95) / 100) : undefined;
}
