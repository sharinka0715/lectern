// What a running Codex CLI conversation shows under Lectern's input box (docs/adding-a-cli.md, step 5): its model and
// level, its context against where it compacts, its quota, and its permission mode — from Codex's status line
// (status-line.ts: Lectern starts Codex with model, reasoning, run-state, context-used, five-hour-limit, weekly-limit,
// approval-mode, permissions, fast-mode, thread-id), the conversation's newest token_count (transcript.ts tokenSample:
// the last request's context, the window Codex reports, the quota at that response) and the machine's model list
// (models.ts: each model's window and auto-compact limit with the configuration's overrides).
import type { ExecutionModeObservation } from '../core/session-telemetry';
import { codexCompactThreshold, codexReportedWindow } from '../shared/compact-threshold';
import { t, type MessageKey } from '../shared/i18n';
import type { CodexRoute, ModelCatalog } from '../shared/model-catalog';
import type { EndpointBilling, NativeStatusLineObservation, QuotaWindow } from '../shared/types';
import type { CodexLimitWindow, CodexStatusLine } from './status-line';
import type { CodexTokenSample } from './transcript';

/** Codex's name for a window of `minutes` (tui/src/chatwidget/rate_limits.rs get_limits_duration: within 5% of 5 hours, a
 * day, a week, 30 days, a year), else "usage" for the primary and "secondary usage" for the secondary. */
export function codexWindowLabel(minutes: number | undefined, secondary: boolean): string {
  const near = (expected: number) => minutes !== undefined && minutes >= expected * 0.95 && minutes <= expected * 1.05;
  const named = ([[300, '5h'], [1440, 'daily'], [10_080, 'weekly'], [43_200, 'monthly'], [525_600, 'annual']] as const).find(([length]) => near(length));
  return named?.[1] ?? (secondary ? 'secondary usage' : 'usage');
}
/** A named window's length, for a window only the status line shows. */
const LABEL_MINUTES: Record<string, number> = { '5h': 300, daily: 1440, weekly: 10_080, monthly: 43_200, annual: 525_600 };

/** token_count's rate_limits as windows: the "codex" limit's primary and secondary (a model's own limit, another
 * limit_id, is not what the status line shows), each with its length, used share and reset time. */
export function codexRateLimitWindows(rateLimits: Record<string, unknown> | undefined): { windows: QuotaWindow[]; plan?: string } | undefined {
  if (!rateLimits || (rateLimits.limit_id !== undefined && rateLimits.limit_id !== null && rateLimits.limit_id !== 'codex')) return;
  const windows = (['primary', 'secondary'] as const).flatMap(name => {
    const window = rateLimits[name] && typeof rateLimits[name] === 'object' ? rateLimits[name] as Record<string, unknown> : undefined;
    if (!window || typeof window.used_percent !== 'number' || !Number.isFinite(window.used_percent)) return [];
    const minutes = typeof window.window_minutes === 'number' && window.window_minutes > 0 ? window.window_minutes : undefined;
    const resetsAt = typeof window.resets_at === 'number' && window.resets_at > 0 ? window.resets_at : undefined;
    return [{ label: codexWindowLabel(minutes, name === 'secondary'), usedPercentage: window.used_percent,
      ...(minutes !== undefined && { minutes }), ...(resetsAt !== undefined && { resetsAt }) }];
  });
  const plan = typeof rateLimits.plan_type === 'string' && rateLimits.plan_type.trim() ? rateLimits.plan_type.trim() : undefined;
  return { windows, ...(plan && { plan }) };
}

/**
 * The quota to show: the windows the newest token_count reports (which windows the account has, their lengths and
 * reset times), each with the status line's share when that differs (Codex reads its quota again every 60 seconds and
 * shows it there, rounded); with no token_count yet, the status line's windows alone (no reset times). The status
 * line keeps a window the server has stopped reporting (research: a 5h window still shown after the server reported
 * only the weekly one), so with a token_count its other windows are left out. `now`: seconds, for a reset that passed.
 */
export function codexQuota(line: CodexStatusLine | undefined, rateLimits: Record<string, unknown> | undefined, now = Date.now() / 1000):
  { windows: QuotaWindow[]; plan?: string } | undefined {
  const shown = [line?.fiveHour, line?.weekly, ...line?.otherLimits ?? []].filter((window): window is CodexLimitWindow => !!window);
  const reported = codexRateLimitWindows(rateLimits);
  if (!reported) return shown.length ? { windows: shown.map(window => ({ label: window.label, usedPercentage: window.usedPercent,
    ...(LABEL_MINUTES[window.label] !== undefined && { minutes: LABEL_MINUTES[window.label] }) })) } : undefined;
  const windows = reported.windows.map(window => {
    const live = shown.find(item => item.label === window.label);
    // The same figure rounded (the status line's comes from Codex's own quota read, whole shares: 12.5% used shows
    // "87% left") keeps the token_count's exact one.
    if (!live || Math.abs(100 - window.usedPercentage - live.leftPercent) < 1) return window;
    // Newer than the token_count: its share, and its reset time only while that is still ahead (else a new period).
    const { resetsAt, ...rest } = window;
    return { ...rest, usedPercentage: live.usedPercent, ...(resetsAt !== undefined && resetsAt > now && { resetsAt }) };
  });
  return { windows, ...(reported.plan && { plan: reported.plan }) };
}

/** Where the conversation's figures come from, for codexObservation. */
export interface CodexObservationInput {
  /** The conversation (the thread id Codex shows, or Lectern's id for it). */
  sessionId: string;
  /** The status line on the current screen. */
  line?: CodexStatusLine;
  /** The conversation's newest token_count (none before the first reply). */
  sample?: CodexTokenSample;
  /** The machine's list (codexModelCatalog), for the model's slug, window and auto-compact limit. */
  catalog?: ModelCatalog;
  /** Per-pane `-c model_auto_compact_token_limit=<tokens>` passed by Lectern at launch (overrides catalog/config). */
  compactLimit?: number;
  /** Seconds since the epoch (tests). */
  now?: number;
}

/**
 * The status line observation of a Codex conversation (NativeStatusLineObservation): the model by its slug (the status
 * line shows its name; `modelId` falls back to the name for a model the list leaves out), its level, the context —
 * the last request's total tokens (token_count.last_token_usage.total_tokens) against the window Codex reports (W × 95%)
 * and the auto-compact threshold (min(limit, W × 90%)), so the ring is full where Codex compacts and the hover card has
 * both bars — and, signed in with ChatGPT only, the quota windows (codexQuota), at least as recent as the token_count
 * (the status line's shares are never older than it: Codex updates them from the same response). Before the first
 * reply the status line's "Context N% used" stands in (Codex counts it past a fixed 12,000-token baseline).
 */
export function codexObservation(input: CodexObservationInput): NativeStatusLineObservation | undefined {
  const { sessionId, line, sample, catalog, compactLimit, now = Date.now() / 1000 } = input;
  if (line?.animating) return;
  const row = line?.model !== undefined ? catalog?.models.find(item => item.label === line.model || item.value === line.model) : undefined;
  const modelId = row?.value ?? line?.model;
  if (!modelId) return;
  const baseContext = catalog?.codex?.context[modelId];
  const context = compactLimit !== undefined && compactLimit > 0
    ? { ...baseContext, autoCompactLimit: compactLimit, configured: true }
    : baseContext;
  const capacity = sample?.windowTokens ?? codexReportedWindow(context);
  const threshold = codexCompactThreshold(context, capacity);
  const route: CodexRoute | undefined = catalog?.codex?.route;
  // Only a ChatGPT sign-in has quota; a route Lectern could not tell shows what Codex reports.
  const quota = route === 'subscription' || route === 'unknown' || route === undefined ? codexQuota(line, sample?.rateLimits, now) : undefined;
  const at = sample?.at ? Date.parse(sample.at) / 1000 : NaN;
  const effort = line?.reasoning && line.reasoning !== 'default' ? line.reasoning : undefined;
  return {
    // The list's name for it: Codex shows the slug until its catalog has the model ("gpt-fake" in a fresh sign-in).
    sessionId, modelId, ...((row?.label ?? line?.model) && { modelName: row?.label ?? line!.model }), ...(effort && { effort }),
    ...(capacity !== undefined && { contextWindowSize: capacity }),
    ...(sample?.contextTokens !== undefined ? { inputTokens: sample.contextTokens }
      : line?.contextUsedPercent !== undefined ? { usedPercentage: line.contextUsedPercent } : {}),
    ...(threshold && { compactThreshold: threshold }),
    ...(quota?.windows.length && { quotaWindows: quota.windows, ...(quota.plan && { quotaPlan: quota.plan }),
      ...(Number.isFinite(at) && sample?.rateLimits && { quotaAsOf: Math.floor(Math.min(at, now)) }) }),
    ...(route === 'gateway' && { nonSubscriptionRoute: 'custom' as const }),
    ...(catalog?.version && { version: catalog.version }),
  };
}

/** The sign-in as Lectern's billing chip names it (ReadResult.endpointBilling). */
export function codexEndpointBilling(route: CodexRoute | undefined): EndpointBilling {
  return route === 'subscription' ? 'subscription' : route === 'api' ? 'api' : route === 'gateway' ? 'third-party' : route === 'signed-out' ? 'signed-out' : 'unknown';
}

/** Codex's permission presets (/permissions: Ask for approval, Approve for me, Full Access, Read Only) and its other
 * approval policies as Lectern's modes, each with its name for the user. */
const APPROVALS: Record<string, { mode: ExecutionModeObservation['mode']; label: MessageKey }> = {
  'Ask for approval': { mode: 'default', label: 'codexModels.modeAskForApproval' },
  'Approve for me': { mode: 'auto', label: 'codexModels.modeApproveForMe' },
  'on-request': { mode: 'default', label: 'codexModels.modeAskForApproval' },
  untrusted: { mode: 'default', label: 'codexModels.modeUntrusted' },
  'on-failure': { mode: 'default', label: 'codexModels.modeOnFailure' },
  granular: { mode: 'default', label: 'codexModels.modeGranular' },
  never: { mode: 'dontAsk', label: 'codexModels.modeNever' },
};

/**
 * The mode badge of a Codex conversation, from its status line's approval-mode and permissions items and the hint row's
 * "Plan mode (shift+tab to cycle)": Plan mode first (it plans before any edit, whatever the approvals), then the
 * permissions (Full Access: nothing asks; Read Only), then how it asks (Ask for approval, Approve for me, granular,
 * never…, in the Workspace sandbox). Samples: tests/fixtures/codex/screens/mode-*.txt, plan-mode.txt, real-start.txt
 * ("granular · Workspace"). Not shown ("Approval mode unknown" while it starts): undefined, the last mode seen stays.
 */
export function codexExecutionMode(line: CodexStatusLine | undefined, planMode = false): ExecutionModeObservation | undefined {
  const approval = line?.approval, permissions = line?.permissions;
  const evidence = `approval-mode=${approval ?? '-'}, permissions=${permissions ?? '-'}${planMode ? ', Plan mode' : ''}`;
  if (planMode) return { mode: 'plan', label: t('core.modePlan'), source: 'native-footer', evidence };
  if (!approval || approval === 'Approval mode unknown' || !permissions || permissions === 'Permissions unknown') return;
  if (permissions === 'Full Access') return { mode: 'bypassPermissions', label: t('codexModels.modeFullAccess'), source: 'native-footer', evidence };
  if (permissions === 'Read Only') return { mode: 'readOnly', label: t('core.modeReadOnly'), source: 'native-footer', evidence };
  const known = Object.hasOwn(APPROVALS, approval) ? APPROVALS[approval] : undefined;
  if (permissions === 'Workspace' && known) return { mode: known.mode, label: t(known.label), source: 'native-footer', evidence };
  // Custom permissions, a named permission profile, an approval Lectern doesn't know: Codex's own words.
  return { mode: 'other', label: `${permissions} · ${approval}`, source: 'native-footer', evidence };
}
