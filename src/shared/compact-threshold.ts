// Where a CLI compacts the conversation on its own, in context tokens: the context ring under the input box is full
// there. Probe: scripts/cc-matrix/probe-compact-threshold.mjs (Claude Code); agy's values were measured offline per model.
import { CLI_KINDS, type CliKind } from './cli-kinds';
import type { MessageKey } from './i18n';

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

/** Antigravity CLI 1.6.0's built-in fallback thresholds (used before a live status-line share is observed, or on agy
 * <= 1.5.29). Measured offline through the loopback gateway against every model in `agy models`:
 * - Claude Opus 5.5 / Sonnet 5.5: 840,000
 * - Gemini Neon / Carbon (with or without "4", renamed in 1.6.0) and Neon/Carbon Orchestrators: 512,000
 * - Gemini Helium, Gemini Hydrogen, Gemini 4 Argon, Gemini 3.x, GPT-OSS, unknown models: 256,000. */
export const AGY_COMPACT_DEFAULT = 256_000;
const AGY_COMPACT_MODELS: [RegExp, number][] = [
  [/\bclaude[- ](?:opus|sonnet)[- ]5[.-]5\b/iu, 840_000],
  [/\bgemini[- ](?:4[- ])?(?:neon|carbon)\b/iu, 512_000],
  [/\borchestrator\s*\(\s*(?:neon|carbon)\s*\)/iu, 512_000],
  [/\bgemini-pro-orchestrator(?:-neon)?(?=$|[^a-z0-9-])/iu, 512_000],
];
export function agyModelCompactThreshold(model: string): number {
  return AGY_COMPACT_MODELS.find(([pattern]) => pattern.test(model))?.[1] ?? AGY_COMPACT_DEFAULT;
}

export interface AgyCompactObservation {
  version?: string;
  inputTokens?: number;
  usedPercentage?: number;
  cachedTokens?: number;
}

/** From agy 1.5.30 onward, `context_window.used_percentage` is `total_input_tokens / auto_compact_threshold * 100`
 * (unrounded float64). Earlier versions divided by `context_window_size` instead. */
export function agyReportsCompactShare(version?: string): boolean {
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(version?.trim() ?? '');
  if (!match) return false;
  const major = Number(match[1]), minor = Number(match[2]), patch = Number(match[3]);
  return major > 1 || (major === 1 && (minor > 5 || (minor === 5 && patch >= 30)));
}

/** Derives the exact auto-compact threshold from an agy >= 1.5.30 status-line sample (`0 < usedPercentage < 100`). */
export function agyObservedCompactThreshold(
  observation: Pick<AgyCompactObservation, 'version' | 'inputTokens' | 'usedPercentage'>,
  window?: number,
): number | undefined {
  if (!agyReportsCompactShare(observation.version)) return undefined;
  const { inputTokens, usedPercentage } = observation;
  if (inputTokens === undefined || usedPercentage === undefined) return undefined;
  if (!Number.isSafeInteger(inputTokens) || inputTokens <= 0) return undefined;
  if (!Number.isFinite(usedPercentage) || usedPercentage <= 0 || usedPercentage >= 100) return undefined;
  const raw = inputTokens * 100 / usedPercentage;
  const tokens = Math.round(raw);
  if (!Number.isSafeInteger(tokens) || tokens <= 0) return undefined;
  if (window !== undefined && window > 0 && tokens > window) return undefined;
  if (Math.abs(raw - tokens) > 1e-2) return undefined;
  return tokens;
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

/** Antigravity CLI's threshold: explicit override when valid, else dynamically derived from agy >= 1.5.30's
 * unrounded status-line share, else the last observed value cached for that model, else the static fallback table. */
export function agyCompactThreshold(
  model: string,
  window?: number,
  override?: string,
  observation?: AgyCompactObservation,
): CompactThreshold {
  const tokens = override === undefined ? undefined : agyCompactOverride(override, window);
  if (tokens !== undefined) return { tokens, source: 'override', override: override!.trim() };
  const observed = observation ? agyObservedCompactThreshold(observation, window) : undefined;
  if (observed !== undefined) return { tokens: observed, source: 'model' };
  const cached = observation?.cachedTokens;
  if (cached !== undefined && Number.isSafeInteger(cached) && cached > 0 && (!window || cached <= window)) {
    return { tokens: cached, source: 'model' };
  }
  return { tokens: agyModelCompactThreshold(model), source: 'model' };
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

/** Per-CLI custom auto-compact thresholds configured in Settings → Session (empty string = CLI default). */
export type AutoCompactThresholds = Record<CliKind, string>;
export const defaultAutoCompactThresholds = (): AutoCompactThresholds => ({ claude: '', agy: '', codex: '' });
export const CLAUDE_AUTO_COMPACT_MIN_TOKENS = 100_000;
export const CODEX_AUTO_COMPACT_MIN_TOKENS = 1_000;
const MAX_AUTO_COMPACT_TOKENS = 100_000_000;

/** Parses a Claude Code threshold: percentage ("80%", 1–100) → CLAUDE_AUTOCOMPACT_PCT_OVERRIDE, or token count
 * ("200000", "200K", "0.5M", ≥ 100,000) → CLAUDE_CODE_AUTO_COMPACT_WINDOW. */
export function parseClaudeAutoCompact(value: string): { kind: 'window'; tokens: number } | { kind: 'percent'; percent: string } | undefined {
  const trimmed = value.trim();
  const match = /^(\d+(?:\.\d+)?)([kKM%]?)$/u.exec(trimmed);
  if (!match) return undefined;
  const amount = Number(match[1]), unit = match[2];
  if (!Number.isFinite(amount) || amount <= 0) return undefined;
  if (unit === '%') return amount >= 1 && amount <= 100 ? { kind: 'percent', percent: match[1] } : undefined;
  const tokens = Math.round(amount * (unit === 'M' ? 1e6 : unit ? 1e3 : 1));
  return Number.isSafeInteger(tokens) && tokens >= CLAUDE_AUTO_COMPACT_MIN_TOKENS && tokens <= MAX_AUTO_COMPACT_TOKENS
    ? { kind: 'window', tokens } : undefined;
}

/** Claude Code env overrides derived from Settings → Session's auto-compact threshold (none when empty/invalid). */
export function claudeAutoCompactEnv(value: string | undefined): Record<string, string> | undefined {
  const parsed = value ? parseClaudeAutoCompact(value) : undefined;
  if (!parsed) return undefined;
  return parsed.kind === 'percent'
    ? { CLAUDE_AUTOCOMPACT_PCT_OVERRIDE: parsed.percent }
    : { CLAUDE_CODE_AUTO_COMPACT_WINDOW: String(parsed.tokens) };
}

/** Validates an Antigravity CLI AGY_CLI_AUTO_COMPACT_OVERRIDE value ("300K", "0.5M", "500000", "80%"). */
export function parseAgyAutoCompact(value: string): string | undefined {
  const trimmed = value.trim();
  const match = /^(\d+(?:\.\d+)?)([kKM%]?)$/u.exec(trimmed);
  if (!match) return undefined;
  const amount = Number(match[1]), unit = match[2];
  if (!Number.isFinite(amount) || amount <= 0) return undefined;
  if (unit === '%') return amount <= 100 ? trimmed : undefined;
  const tokens = Math.round(amount * (unit === 'M' ? 1e6 : unit ? 1e3 : 1));
  return Number.isSafeInteger(tokens) && tokens > 0 && tokens <= MAX_AUTO_COMPACT_TOKENS ? trimmed : undefined;
}

/** Parses a Codex CLI model_auto_compact_token_limit value ("200000", "200K", "0.5M" → integer tokens; no "%"). */
export function parseCodexAutoCompact(value: string): number | undefined {
  const trimmed = value.trim();
  const match = /^(\d+(?:\.\d+)?)([kKM]?)$/u.exec(trimmed);
  if (!match) return undefined;
  const amount = Number(match[1]), unit = match[2];
  if (!Number.isFinite(amount) || amount <= 0) return undefined;
  const tokens = Math.round(amount * (unit === 'M' ? 1e6 : unit ? 1e3 : 1));
  return Number.isSafeInteger(tokens) && tokens >= CODEX_AUTO_COMPACT_MIN_TOKENS && tokens <= MAX_AUTO_COMPACT_TOKENS ? tokens : undefined;
}

/** Validation message key for a user-typed threshold (undefined when empty or valid). */
export function autoCompactThresholdProblem(cli: CliKind, value: string): MessageKey | undefined {
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  if (cli === 'claude') return parseClaudeAutoCompact(trimmed) ? undefined : 'prefs.autoCompactClaudeInvalid';
  if (cli === 'agy') return parseAgyAutoCompact(trimmed) ? undefined : 'prefs.autoCompactAgyInvalid';
  return parseCodexAutoCompact(trimmed) ? undefined : 'prefs.autoCompactCodexInvalid';
}

/** Preview of the exact CLI env var or flag Lectern will pass when launching/reopening a chat. */
export function autoCompactEffectPreview(cli: CliKind, value: string): string | undefined {
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  if (cli === 'claude') {
    const env = claudeAutoCompactEnv(trimmed);
    if (!env) return undefined;
    const [k, v] = Object.entries(env)[0];
    return `${k}=${v}`;
  }
  if (cli === 'agy') {
    const parsed = parseAgyAutoCompact(trimmed);
    return parsed ? `AGY_CLI_AUTO_COMPACT_OVERRIDE=${parsed}` : undefined;
  }
  const tokens = parseCodexAutoCompact(trimmed);
  return tokens !== undefined ? `-c model_auto_compact_token_limit=${tokens}` : undefined;
}

/** Reads a saved/received per-CLI threshold map; missing or invalid entries fall back to empty (CLI default). */
export function autoCompactThresholdsOf(value: unknown): AutoCompactThresholds {
  const result = defaultAutoCompactThresholds();
  if (!value || typeof value !== 'object' || Array.isArray(value)) return result;
  const record = value as Record<string, unknown>;
  for (const kind of CLI_KINDS) {
    const raw = typeof record[kind] === 'string' ? record[kind].trim() : '';
    if (raw && !autoCompactThresholdProblem(kind, raw)) result[kind] = raw;
  }
  return result;
}
