import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { onDisplayTick } from "./display-clock";
import { BellOff, CircleHelp, Clock, Eye, FilePen, Hand, ListChecks, RotateCw, ShieldOff, Zap, type LucideIcon } from "lucide-react";
import type { AgyQuotaGroup, EndpointBilling, NativeStatusLineObservation, QuotaWindow, SessionSnapshot, SubscriptionWindow } from "../shared/types";
import { fullResetTime, quotaCountdown, zoneTitle, zonedAsOf, zonedPastTime, zonedReset, zonedResetTime, type Zone } from "./quota-time";
import { tip } from "./Tooltip";
import type { TipCardData, TipItem, TipLevel, TipMeter } from "./TipCard";
import { agyCompactThreshold, claudeCompactThreshold } from "../shared/compact-threshold";
import { agentWords, formatNumber, t, type MessageKey, type MessageParams } from "../shared/i18n";
import { useAgent } from "./agents";
import type { CliKind } from "../shared/cli-kinds";
import { rich } from "./i18n";
import { AccountChip, statusLineWithUsage } from "./AccountChip";
import { usageFromStatusLine, type AccountRecord, type AccountUsage } from "../shared/accounts";

const number = { format: (value: number) => formatNumber(value, { maximumFractionDigits: 1 }) };

/**
 * The auto-compact window behind a native share. Claude Code rounds the share with `Math.round`, so `percent` puts the
 * window in (tokens·100/(percent+0.5), tokens·100/(percent−0.5)]; configured windows are round numbers, so answer with the
 * roundest value in that range. Below 10% the range is too wide, and 100% is clamped.
 */
export function autoCompactWindowEstimate(tokens: number, percent: number, capacity: number) {
  if (!(percent >= 10 && percent < 100) || !(tokens > 0)) return;
  const low = tokens * 100 / (percent + 0.5), high = tokens * 100 / (percent - 0.5), middle = tokens * 100 / percent;
  const inside = (value: number) => value > low && value <= high && value < capacity;
  for (const step of [1e6, 5e5, 1e5, 5e4, 1e4, 5e3, 1e3]) {
    const found = [Math.round(middle / step) * step, Math.ceil(low / step) * step].find(inside);
    if (found !== undefined) return found;
  }
  return inside(Math.round(middle)) ? Math.round(middle) : undefined;
}

const share = (percent: number) => percent > 0 && percent < 0.1 ? "<0.1%" : `${number.format(percent)}%`;
/** Antigravity CLI reports its shares with decimals, Claude Code its context share whole: an Antigravity status bar
 * shows them whole too, its hover cards to the hundredth. */
const preciseShare = (percent: number) => percent > 0 && percent < 0.01 ? "<0.01%" : percent > 99.99 && percent < 100 ? ">99.99%"
  : `${formatNumber(percent, { maximumFractionDigits: 2 })}%`;
const wholeShare = (percent: number) => `${formatNumber(Math.round(percent))}%`;
const tokenCount = (value: number) => `${number.format(value)} tokens`;
const fact = (label: MessageKey, value: string): TipItem => ({ kind: "fact", label: t(label), value });
/** A window of the context card: its name and size, then its share over a bar, coloured as the whole share the status
 * bar would show (89.6% shows 90%: red, as the card's title). */
const windowMeter = (label: MessageKey, detail: string, percent: number | undefined, value: string): TipMeter =>
  ({ kind: "meter", label: t(label), detail, value, percent, level: usageLevel(percent === undefined ? undefined : Math.round(percent)), name: t(label) });

function contextDisplay({
  statusLineManaged, statusLine, contextUsage,
}: Pick<SessionSnapshot, "statusLineManaged" | "statusLine" | "contextUsage">, words: MessageParams, agent: CliKind) {
  const agy = agent === 'agy', claude = agent === 'claude';
  if (statusLineManaged && statusLine) {
    const { usedPercentage, contextWindowSize: capacity, inputTokens } = statusLine;
    if (capacity !== undefined || inputTokens !== undefined || usedPercentage !== undefined) {
      const exact = capacity !== undefined && capacity > 0 && inputTokens !== undefined ? Math.min(100, inputTokens / capacity * 100) : undefined;
      // From 2.1.336, with auto-compact on, Claude Code's share is of its auto-compact window while the capacity stays
      // the model's window: a share that the exact counters cannot round to is of that smaller window.
      // Antigravity CLI's share was of its whole window up to 1.5.29 and is of where it compacts from 1.5.30 (its
      // used_percentage, both measured): the window's share comes from its own count (total_input_tokens) instead.
      const autoWindow = claude && usedPercentage !== undefined && usedPercentage > 0 && exact !== undefined && Math.abs(usedPercentage - exact) > 0.5;
      const estimate = autoWindow ? autoCompactWindowEstimate(inputTokens!, usedPercentage!, capacity!) : undefined;
      // Where the CLI compacts on its own (compact-threshold.ts): the ring is full there.
      // Any other CLI: what its backend reports (NativeStatusLineObservation.compactThreshold; Codex CLI's is min(its
      // auto-compact limit, 90% of the model's window), the capacity the window it reports, 95% of it).
      const threshold = agy ? statusLine.compactThreshold ?? agyCompactThreshold(`${statusLine.modelId} ${statusLine.modelName ?? ''}`, capacity, undefined, {
        version: statusLine.version, inputTokens, usedPercentage,
      })
        : !claude ? statusLine.compactThreshold
        : autoWindow ? claudeCompactThreshold(estimate ?? Math.round(inputTokens! * 100 / usedPercentage!), 'estimate')
        : capacity ? claudeCompactThreshold(capacity, 'window') : undefined;
      const toCompact = threshold && inputTokens !== undefined ? Math.min(100, inputTokens / threshold.tokens * 100) : undefined;
      // Native percentages can be rounded. Only exact counters can supply a token count.
      const percent = toCompact ?? usedPercentage ?? exact;
      const autoCompact = toCompact !== undefined;
      const counts = inputTokens !== undefined || capacity !== undefined
        ? `${inputTokens === undefined ? "—" : number.format(inputTokens)} / ${threshold ? number.format(threshold.tokens) : capacity === undefined ? "—" : number.format(capacity)} tokens`
        : t('telemetry.tokensUnknown');
      // The status bar shows whole shares, its hover card Claude Code's to a tenth, Antigravity CLI's to a hundredth.
      const fine = (value: number) => agy ? preciseShare(value) : share(value);
      const percentageLabel = percent === undefined ? undefined : fine(percent);
      const unknown = t(inputTokens === undefined ? 'telemetry.usageUnknown' : 'telemetry.capacityUnknown');
      const label = percent === undefined ? unknown : percent > 0 && percent < 1 ? '<1%' : wholeShare(percent);
      // The whole window's share: the exact counters' (Antigravity CLI's own count for its conversations).
      const windowShare = exact;
      const shown = percent === undefined ? undefined : Math.round(percent);
      const compactTokens = threshold && number.format(threshold.tokens);
      const compactLine = !threshold ? null : t(threshold.source === 'estimate' ? 'telemetry.compactAtAboutUsed' : threshold.source === 'override' ? 'telemetry.compactAtCustomUsed' : 'telemetry.compactAtUsed',
        { tokens: compactTokens!, percent: toCompact === undefined ? '—' : fine(toCompact), setting: threshold.setting ?? `AGY_CLI_AUTO_COMPACT_OVERRIDE=${threshold.override ?? ''}` });
      const compactDetail = !threshold ? '' : threshold.source === 'estimate' ? t('telemetry.cardAboutTokens', { tokens: compactTokens! })
        : threshold.source === 'override' ? `${tokenCount(threshold.tokens)} · ${t('telemetry.cardCustom')}` : tokenCount(threshold.tokens);
      return {
        inputTokens, percent, counts, label, caption: t('telemetry.context'), autoCompact,
        // The share the hover card names, and the one the ring's colour follows (the number shown).
        exactLabel: percentageLabel ?? unknown, shown,
        title: [
          t('telemetry.sourceStatusLine', words),
          inputTokens === undefined ? t('telemetry.noInputYet') : t('telemetry.contextInput', { tokens: number.format(inputTokens) }),
          ...threshold ? [compactLine,
            capacity === undefined ? t('telemetry.windowUnknown') : t('telemetry.modelWindowUsed', { tokens: number.format(capacity), percent: windowShare === undefined ? '—' : fine(windowShare) }),
          ] : [
            capacity === undefined ? t('telemetry.windowUnknown') : t('telemetry.windowSize', { tokens: number.format(capacity) }),
            percentageLabel ? t('telemetry.windowUsed', { percent: percentageLabel }) : null,
          ],
        ].filter(Boolean).join("\n"),
        card: {
          title: t('telemetry.context'), value: percentageLabel ?? unknown, level: usageLevel(shown),
          subtitle: t('telemetry.sourceStatusLine', words),
          sections: [{ items: [
            // Two bars: up to where the CLI compacts (the ring's), and of the model's whole window.
            ...threshold ? [
              windowMeter('telemetry.cardCompactAt', compactDetail, toCompact, toCompact === undefined ? unknown : fine(toCompact)),
              windowMeter('telemetry.cardModelWindow', capacity === undefined ? t('telemetry.unknown') : tokenCount(capacity), windowShare, windowShare === undefined ? t('telemetry.unknown') : fine(windowShare)),
            // One window: the title row carries its share, a fact its size.
            ] : [{ kind: "meter", label: "", value: percentageLabel ?? unknown, percent, level: usageLevel(shown), name: t('telemetry.cardContextWindow') } satisfies TipMeter,
              fact('telemetry.cardCapacity', capacity === undefined ? t('telemetry.unknown') : tokenCount(capacity))],
            fact('telemetry.cardInput', inputTokens === undefined ? t('telemetry.cardNotYet') : tokenCount(inputTokens)),
          ] }],
        } satisfies TipCardData,
      };
    }
  }
  if (contextUsage) {
    const usage = contextUsage;
    return {
      inputTokens: usage.totalInputTokens, percent: undefined,
      caption: t(statusLineManaged ? 'telemetry.lastInput' : 'telemetry.contextInputCaption'),
      label: t('telemetry.capacityUnknown'), counts: `${number.format(usage.totalInputTokens)} tokens`,
      autoCompact: false,
      title: [
        t('telemetry.lastRequestInput', { tokens: number.format(usage.totalInputTokens) }),
        t('telemetry.inputBreakdown', { input: number.format(usage.inputTokens), read: number.format(usage.cacheReadInputTokens), write: number.format(usage.cacheCreationInputTokens) }),
        t('telemetry.updatedAfterReply'),
      ].join("\n"),
      card: {
        title: t(statusLineManaged ? 'telemetry.lastInput' : 'telemetry.contextInputCaption'), value: tokenCount(usage.totalInputTokens),
        sections: [{ items: [
          fact('telemetry.cardLastRequest', tokenCount(usage.totalInputTokens)), fact('telemetry.cardNewInput', number.format(usage.inputTokens)),
          fact('telemetry.cardCacheRead', number.format(usage.cacheReadInputTokens)), fact('telemetry.cardCacheWrite', number.format(usage.cacheCreationInputTokens)),
          fact('telemetry.cardCapacity', t('telemetry.unknown')),
        ] }],
        notes: [t('telemetry.updatedAfterReply')],
      } satisfies TipCardData,
    };
  }
  return { caption: t('telemetry.context'), label: t('telemetry.usageUnknown'), counts: undefined, title: t('telemetry.noContextUsage'), inputTokens: undefined, percent: undefined, autoCompact: false,
    card: { title: t('telemetry.context'), value: t('telemetry.usageUnknown'), sections: [{ items: [{ kind: "text", text: t('telemetry.noContextUsage') }] }] } satisfies TipCardData };
}

type Props = Pick<SessionSnapshot, 'executionMode' | 'executionModeLastObserved' | 'contextUsage' | 'statusLineManaged' | 'statusLine' | 'endpointBilling'> & {
  showCacheTtl?: boolean; showSubscriptionQuota?: boolean;
  /** The zone for the 7d refill time and the cache's expiry: the conversation's (useConversationZone); absent: this computer's. */
  timeZone?: Zone;
  /** Codex CLI: the mode badge switches Plan mode (Shift+Tab in its idle box); absent while it cannot. */
  onTogglePlanMode?: () => void;
  /** Codex, Antigravity: the account the machine's CLI uses (the chip replaces the billing one) and its latest usage,
   * shown when the conversation reports none itself (it is not running). */
  account?: { record: AccountRecord; usage?: AccountUsage; machine: string };
};

function countdown(seconds: number) {
  const s = Math.max(0, Math.ceil(seconds));
  if (s >= 86400) return t('telemetry.daysHours', { d: Math.floor(s / 86400), h: Math.floor(s % 86400 / 3600) });
  if (s >= 3600) return t('telemetry.hoursMinutes', { h: Math.floor(s / 3600), m: Math.floor(s % 3600 / 60) });
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function cacheState(line: NativeStatusLineObservation | undefined, context: SessionSnapshot['contextUsage'], now: number, words: MessageParams) {
  const cache = line?.promptCache;
  if (cache) {
    const ttl = cache.ttl ? t('telemetry.prefixTtl', { ttl: cache.ttl }) : '';
    const title = t('telemetry.cacheSource', { ...words, ttl });
    if (cache.cachingObserved === false) return { label: t('telemetry.notObserved'), title: t('telemetry.notObservedTitle') };
    if (cache.warm === false && (cache.expiresAt === undefined || cache.expiresAt > now)) return { label: t('telemetry.cold'), title };
    if (cache.expiresAt !== undefined) return { expires: cache.expiresAt, title };
    return { label: cache.ttl ? `TTL ${cache.ttl}` : t('telemetry.unknown'), title: t('telemetry.noExpiry', { title }) };
  }
  const ttl = context?.cacheCreationTtl, recorded = Date.parse(context?.timestamp ?? '');
  if (ttl && Number.isFinite(recorded) && recorded > 0 && recorded / 1000 <= now) return {
    expires: recorded / 1000 + (ttl === '5m' ? 300 : 3600), estimated: true,
    title: t('telemetry.estimatedTitle', { ttl }),
  };
  return { label: t('telemetry.unknown'), title: t('telemetry.noCacheInfo') };
}

/** The prompt cache's card: the time left over a bar that drains as the lifetime runs out (its colour turning as the
 * expiry nears), when it expires, the lifetime, and where the figures come from. */
function cacheCard(cache: ReturnType<typeof cacheState>, ttl: '5m' | '1h' | undefined, now: number, zone?: Zone): TipCardData {
  const lifetime = ttl === '5m' ? 300 : ttl === '1h' ? 3600 : undefined;
  const left = cache.expires !== undefined && cache.expires > now ? cache.expires - now : undefined;
  const share = left !== undefined && lifetime ? Math.min(100, left / lifetime * 100) : undefined;
  const level = share === undefined ? undefined : usageLevel(100 - share);
  return {
    title: t('telemetry.cardCache'), level,
    value: cache.expires === undefined ? cache.label : left === undefined ? t(cache.estimated ? 'telemetry.estimatedExpired' : 'telemetry.expired')
      : cache.estimated ? `${t('telemetry.estimated').trim()} ${countdown(left)}` : countdown(left),
    sections: [{ items: [
      // The title row carries the time left.
      ...left !== undefined ? [{ kind: "meter", label: "", value: countdown(left), percent: share, level, name: t('telemetry.cardCacheLeft'),
        foot: [{ icon: "clock", text: t('telemetry.cardExpiresAt', { time: zonedReset(cache.expires!, now, zone) }) }] } satisfies TipMeter] : [],
      ...ttl ? [fact('telemetry.cardPrefix', ttl)] : [],
    ] }],
    notes: [cache.title, t('telemetry.cacheHelp')],
  };
}

const billingLabels: Record<EndpointBilling, MessageKey> = {
  subscription: 'telemetry.billingSubscription', api: 'telemetry.billingApi', 'third-party': 'telemetry.billingThirdParty',
  'signed-out': 'telemetry.billingSignedOut', unknown: 'telemetry.billingUnknown',
};

/** What each permission mode means for the user, for its hover card. */
const modeHelp: Record<string, MessageKey> = {
  default: 'telemetry.modeDefault',
  auto: 'telemetry.modeAuto',
  plan: 'telemetry.modePlan',
  acceptEdits: 'telemetry.modeAcceptEdits',
  bypassPermissions: 'telemetry.modeBypass',
  dontAsk: 'telemetry.modeDontAsk',
};

/** Antigravity CLI's own: full access is a launch flag there, and a mode Lectern doesn't know is shown as is. */
const agyModeHelp: Record<string, MessageKey> = { ...modeHelp, bypassPermissions: 'agy.modeBypass', other: 'agy.modeOther' };

/** Codex CLI's (src/codex/observation.ts codexExecutionMode): its presets under Lectern's modes. */
const codexModeHelp: Record<string, MessageKey> = {
  default: 'codexModels.helpDefault', auto: 'codexModels.helpAuto', plan: 'codexModels.helpPlan', bypassPermissions: 'codexModels.helpFullAccess',
  readOnly: 'codexModels.helpReadOnly', dontAsk: 'codexModels.helpNever', other: 'codexModels.helpOther',
};

/** Each CLI's modes, where Lectern reads the current one, and how to switch. */
const CLI_MODE_HELP: Record<CliKind, Record<string, MessageKey>> = { claude: modeHelp, agy: agyModeHelp, codex: codexModeHelp };
const CLI_MODE_SOURCE: Record<CliKind, MessageKey> = { claude: 'telemetry.modeFromFooter', agy: 'agy.modeFromStatusLine', codex: 'codexModels.modeFromStatusLine' };
const CLI_MODE_SWITCH: Record<CliKind, MessageKey> = { claude: 'telemetry.modeSwitchHint', agy: 'telemetry.modeSwitchHint', codex: 'codexModels.modeSwitchHint' };

const modeIcons: Record<string, LucideIcon> = {
  auto: Zap, acceptEdits: FilePen, plan: ListChecks, bypassPermissions: ShieldOff, dontAsk: BellOff, default: Hand, readOnly: Eye,
};

/** How full a meter is: green while little is used, then blue, orange and red as the share nears the limit. */
export function usageLevel(percent: number | undefined): TipLevel | undefined {
  return percent === undefined ? undefined : percent >= 90 ? "high" : percent >= 70 ? "warn" : percent >= 40 ? "mid" : "low";
}

/** Same ring as the context meter: the filled arc is the used share; a dashed ring means no current figure. */
function UsageRing({ percent, tone }: { percent?: number; tone?: string }) {
  return <svg className="context-ring" data-level={tone} aria-hidden="true" width="16" height="16" viewBox="0 0 16 16">
    <circle cx="8" cy="8" r="6" stroke="var(--line-strong)" strokeDasharray={percent === undefined ? '2 2' : undefined} />
    {percent !== undefined && <circle className="ring-value" cx="8" cy="8" r="6" pathLength="100" transform="rotate(-90 8 8)"
      strokeDasharray={`${percent} 100`} />}
  </svg>;
}

/** When a window refills: the 5h window (any shorter than a day) counts down, the 7d window shows the time in the chosen zone. */
function resetTime(slot: QuotaSlot, seconds: number, now: number, zone?: Zone) {
  return slot.countdown ? quotaCountdown(seconds - now) : zonedReset(seconds, now, zone);
}

/** A quota window's place in the row: its short label ("5h", "7d"), its card's title, whether its reset counts down
 * (windows shorter than a day) or shows the time. */
interface QuotaSlot { key: string; label: string; title: string; countdown: boolean }
const fixedSlot = (label: '5h' | '7d'): QuotaSlot => ({ key: label, label, title: t('telemetry.quotaTitle', { hours: label === '5h' ? 5 : 7 }), countdown: label === '5h' });

/** Codex CLI's windows by their length (QuotaWindow.minutes: its primary is not always the 5-hour one): "5h", "7d", "1d",
 * "30d"; one of an unknown length by Codex's word for it ("usage"). */
export function quotaWindowSlot(window: QuotaWindow, index: number): QuotaSlot {
  const minutes = window.minutes;
  if (minutes === undefined) return { key: `${index}`, label: window.label, title: t('codexModels.quotaTitle', { span: t('codexModels.spanOther') }), countdown: false };
  const hours = Math.max(1, Math.round(minutes / 60)), days = Math.max(1, Math.round(minutes / 1440));
  return minutes < 1440 * 0.95
    ? { key: `${index}`, label: `${hours}h`, title: t('codexModels.quotaTitle', { span: t('codexModels.spanHours', { n: hours }) }), countdown: true }
    : { key: `${index}`, label: `${days}d`, title: t('codexModels.quotaTitle', { span: t('codexModels.spanDays', { n: days }) }), countdown: false };
}

/** Antigravity CLI's quota groups as `agy usage` names them. */
const quotaGroupNames: Record<AgyQuotaGroup, MessageKey> = { gemini: 'agy.quotaGemini', '3p': 'agy.quotaThirdParty' };

/** A window's used and remaining shares: Antigravity CLI's to the hundredth (`precise`). */
function windowShares(window: SubscriptionWindow, precise: boolean) {
  const percent = Math.min(100, Math.max(0, window.usedPercentage));
  const format = precise ? preciseShare : (value: number) => `${number.format(value)}%`;
  return { percent, used: format(percent), remaining: format(100 - percent) };
}

/** A window's lines of its hover card: what is used and when it resets. */
function windowDetail(label: string, window: SubscriptionWindow, now: number, precise: boolean, zone?: Zone) {
  if (window.resetsAt !== undefined && now >= window.resetsAt) return [t('telemetry.resetPassed')];
  const { used, remaining } = windowShares(window, precise);
  return [t('telemetry.windowUsage', { label, used, remaining }),
    window.resetsAt === undefined ? t('telemetry.resetUnknown') : t('telemetry.resetsAt', { time: fullResetTime(window.resetsAt, zone), left: countdown(window.resetsAt - now) })];
}

/** How long until a window resets, on its card: days and hours, hours and minutes, or minutes (not the cache's m:ss). */
const resetIn = (seconds: number) => seconds >= 3600 ? countdown(seconds) : t('telemetry.cardMinutes', { m: Math.max(1, Math.ceil(seconds / 60)) });

/** A window on its card: the used share over a bar, then when it resets, how long until then and what is left. A group's
 * (Antigravity CLI) carries the group's name, and a badge when the current model is in it. */
function windowItems(label: string, window: SubscriptionWindow, now: number, precise: boolean, zone?: Zone,
  group?: { name: string; current: boolean }): TipItem[] {
  const meter = { kind: "meter", label: group?.name ?? "", badge: group?.current ? t('telemetry.cardCurrent') : undefined,
    name: group ? `${group.name} · ${t('telemetry.windowUsedLabel', { label })}` : t('telemetry.windowUsedLabel', { label }) } as const;
  if (window.resetsAt !== undefined && now >= window.resetsAt) return [{ ...meter, value: t('telemetry.pendingUpdate') },
    { kind: "text", text: t('telemetry.resetPassed'), tone: "warn" }];
  const { percent, used, remaining } = windowShares(window, precise);
  return [{ ...meter, value: used, percent, level: usageLevel(precise ? Math.round(percent) : percent), foot: [{
    icon: "reset", end: t('telemetry.cardRemaining', { remaining }),
    ...window.resetsAt === undefined ? { text: t('telemetry.cardResetUnknown') } : {
      text: t('telemetry.cardResets', { time: zonedResetTime(window.resetsAt, now, zone) }), muted: t('telemetry.cacheLeft', { left: resetIn(window.resetsAt - now) }),
    },
  }] }];
}

/** `asOf`: the figures are at least this recent (seconds); absent: not known, and the card says so. `agy`: an Antigravity
 * CLI conversation (whole shares on the bar), with its quota groups when signed in with a Google account (every group's
 * window on the card). */
function quotaMeter(slot: QuotaSlot, window: SubscriptionWindow, now: number, zone?: Zone, asOf?: number,
  agy?: { quota?: NativeStatusLineObservation['agyQuota'] }, plan?: string) {
  const label = slot.label;
  const expired = window.resetsAt !== undefined && now >= window.resetsAt;
  const { percent, used, remaining } = windowShares(window, !!agy);
  const shown = agy ? wholeShare(percent) : used;
  const quota = agy?.quota, name = label === '5h' ? 'fiveHour' : 'sevenDay';
  const groups = quota ? (['gemini', '3p'] as const).flatMap(group => {
    const own = quota.groups[group]?.[name];
    return own ? [t('agy.quotaGroup', { group: t(quotaGroupNames[group]), current: group === quota.current ? 'yes' : 'no' }), ...windowDetail(label, own, now, true, zone)] : [];
  }) : [];
  const detail = [
    ...groups.length ? groups : windowDetail(label, window, now, !!agy, zone),
    asOf === undefined ? t('telemetry.asOfUnknown') : t('telemetry.asOf', { time: zonedAsOf(asOf, now, zone) }),
    ...plan ? [t('codexModels.quotaPlan', { plan })] : [],
  ].join('\n');
  const sections = quota ? (['gemini', '3p'] as const).flatMap(group => {
    const own = quota.groups[group]?.[name];
    return own ? [{ items: windowItems(label, own, now, true, zone, { name: t(quotaGroupNames[group]), current: group === quota.current }) }] : [];
  }) : [];
  const card: TipCardData = {
    title: slot.title,
    // With groups, each says its own share; the status bar's is the current one's.
    ...!sections.length && { value: expired ? t('telemetry.pendingUpdate') : shown, level: expired ? undefined : usageLevel(agy ? Math.round(percent) : percent) },
    // How recent, and the zone of that time and of every reset time on the card.
    subtitle: `${asOf === undefined ? t('telemetry.cardAsOfUnknown') : t('telemetry.cardAsOf', { time: zonedPastTime(asOf, now, zone) })} · ${
      zoneTitle(zone, now)}`,
    sections: sections.length ? sections : [{ items: windowItems(label, window, now, !!agy, zone) }],
    ...plan && { notes: [t('codexModels.quotaPlan', { plan })] },
  };
  return <span key={slot.key} className="telemetry-item session-quota-usage" data-quota-window={label} data-quota-as-of={asOf ?? ""}
    {...quota && { "data-quota-group": quota.current }}
    {...tip(slot.title, detail, card)}>
    <span>{label}</span>
    <UsageRing percent={expired ? undefined : percent} tone={expired ? undefined : usageLevel(agy ? Math.round(percent) : percent)} />
    {!expired && <progress className="telemetry-sr-only" aria-label={t('telemetry.windowUsedLabel', { label })} max={100} value={percent}
      aria-valuetext={t('telemetry.usedLeft', { used, remaining })} />}
    <span className="context-number">{expired ? t('telemetry.pendingUpdate') : shown}</span>
    {!expired && window.resetsAt !== undefined && <span className="quota-reset" aria-label={t('telemetry.resetLabel', { time: resetTime(slot, window.resetsAt, now, zone) })}>
      <RotateCw size={10} aria-hidden="true" />{resetTime(slot, window.resetsAt, now, zone)}
    </span>}
  </span>;
}

/** Marks each group that starts a line of the wrapped row (`data-line-start`): its separator dot, drawn before it, is
 * hidden there (styles.css). Set on the elements directly after layout, not through state: no extra render. */
function useLineStarts(row: React.RefObject<HTMLDivElement | null>) {
  const mark = () => {
    let top: number | undefined;
    for (const group of row.current?.querySelectorAll<HTMLElement>(':scope > .telemetry-group') ?? []) {
      const at = group.offsetTop, start = top !== undefined && at > top + 1;
      if (start !== group.hasAttribute('data-line-start')) group.toggleAttribute('data-line-start', start);
      top = at;
    }
  };
  useLayoutEffect(mark);
  useLayoutEffect(() => {
    const element = row.current;
    if (!element) return;
    const observer = new ResizeObserver(mark);
    observer.observe(element);
    for (const group of element.querySelectorAll(':scope > .telemetry-group')) observer.observe(group);
    return () => observer.disconnect();
  }, []);
}

export function SessionTelemetryDisplay({
  executionMode, executionModeLastObserved, endpointBilling, showCacheTtl: cacheShown = true, showSubscriptionQuota = true, timeZone, onTogglePlanMode, account, ...usage
}: Props) {
  const agent = useAgent(), words = agentWords(agent);
  // Only Claude Code's prompt cache has a known lifetime (Antigravity CLI reports none).
  const showCacheTtl = cacheShown && agent === 'claude';
  const help = CLI_MODE_HELP[agent];
  const context = contextDisplay(usage, words, agent);
  const ownLine = usage.statusLineManaged ? usage.statusLine : undefined;
  // The account's latest reading stands in for a conversation that reports no quota (not running).
  const accountCli = agent === 'codex' || agent === 'agy' ? agent : undefined;
  const shownAccount = accountCli ? account : undefined;
  const line = shownAccount && accountCli ? statusLineWithUsage(accountCli, ownLine, shownAccount.usage, '') : ownLine;
  const fromCache = !!shownAccount?.usage && line !== ownLine && !shownAccount.usage.live;
  const agy = agent === 'agy' ? { quota: line?.agyQuota } : undefined;
  // The chip's card: this conversation's own reading while it reports one (live), else the account's latest.
  const ownUsage = shownAccount && accountCli ? usageFromStatusLine(accountCli, ownLine, Date.now()) : undefined;
  const chipUsage: AccountUsage | undefined = ownUsage && shownAccount ? { ...ownUsage, machine: shownAccount.machine, live: true } : shownAccount?.usage;
  const now = Date.now() / 1000;
  const cache = cacheState(line, usage.contextUsage, now, words);
  const billing = line?.nonSubscriptionRoute ? 'third-party' : shownAccount ? 'subscription'
    : endpointBilling === 'api' || endpointBilling === 'third-party' ? endpointBilling
    : line?.fiveHour || line?.sevenDay || line?.quotaWindows?.length ? 'subscription' : endpointBilling ?? 'unknown';
  const showLimits = showSubscriptionQuota && billing === 'subscription';
  const activeCache = !!(showCacheTtl && cache.expires && cache.expires > now);
  // Codex CLI's windows, each by its length (none of them is assumed to be the 5-hour one).
  const lengthWindows = line?.quotaWindows?.length ? line.quotaWindows : undefined;
  const windows = [line?.fiveHour, line?.sevenDay, ...Object.values(agy?.quota?.groups ?? {}).flatMap(group => [group?.fiveHour, group?.sevenDay]),
    ...lengthWindows ?? []];
  const nextReset = showLimits && windows.some(window => window?.resetsAt !== undefined && window.resetsAt > now);
  const [, tick] = useState(0);
  const row = useRef<HTMLDivElement>(null);
  useLineStarts(row);
  useEffect(() => {
    if (!activeCache && !nextReset) return;
    return onDisplayTick(activeCache ? 1000 : 15000, () => tick(n => n + 1));
  }, [activeCache, nextReset]);
  const cacheText = cache.expires === undefined ? cache.label : cache.expires <= now ? t(cache.estimated ? 'telemetry.estimatedExpired' : 'telemetry.expired')
    : <>{cache.estimated && t('telemetry.estimated')}<Clock size={12} role="img" aria-label={t('telemetry.remaining')} />{countdown(cache.expires - now)}</>;
  const ModeIcon = (executionMode && modeIcons[executionMode.mode]) || CircleHelp;
  const sourceTitle = line?.nonSubscriptionRoute ? t('telemetry.sourceCustomRoute')
    : showLimits && (line?.fiveHour || line?.sevenDay || line?.quotaWindows?.length) ? t('telemetry.sourceSubscription', words)
    : t('telemetry.sourceLogin', words);
  const billingText = line?.nonSubscriptionRoute === 'custom' ? t('telemetry.customRoute') : t(billingLabels[billing]);
  const modeHelpText = executionMode ? (help[executionMode.mode] ? t(help[executionMode.mode], words) : undefined) : t('telemetry.modeNotShown');
  const modeSource = executionMode && t(executionModeLastObserved ? 'telemetry.modeLastSeen' : CLI_MODE_SOURCE[agent], words);
  const modeCard: TipCardData = {
    title: t('telemetry.cardMode'), value: executionMode ? executionMode.label + (executionModeLastObserved ? t('telemetry.modeLast') : "") : t('telemetry.unknown'),
    sections: [{ items: [
      ...modeHelpText ? [{ kind: "text", text: modeHelpText } as const] : [],
      ...modeSource ? [{ kind: "text", text: modeSource, icon: "info", tone: "muted" } as const] : [],
      { kind: "text", text: t(onTogglePlanMode ? 'codexDialogs.planModeHint' : CLI_MODE_SWITCH[agent]), icon: "key", tone: "muted" },
    ] }],
  };
  const ModeTag = onTogglePlanMode ? 'button' : 'span';
  const cacheTtl = line?.promptCache ? line.promptCache.ttl : cache.estimated ? usage.contextUsage?.cacheCreationTtl : undefined;
  const billingCard: TipCardData = { title: t('telemetry.cardBilling'), value: billingText, sections: [{ items: [
    { kind: "text", text: t('telemetry.billingHelp', words) }, { kind: "text", text: sourceTitle, icon: "info", tone: "muted" },
  ] }] };
  return (
    // Three groups that wrap as units on narrow chats: mode, context and cache, subscription.
    <div className="session-telemetry" ref={row}>
      <span className="telemetry-group">
      <ModeTag className="telemetry-item session-execution-mode" data-execution-mode={executionMode?.mode ?? "unknown"}
        {...onTogglePlanMode && { type: 'button' as const, onClick: onTogglePlanMode, 'aria-label': t(executionMode?.mode === 'plan' ? 'codexDialogs.planModeOff' : 'codexDialogs.planModeOn') }}
        {...tip(executionMode ? t('telemetry.modeTitle', { label: executionMode.label }) : t('telemetry.modeUnknownTitle'),
          [modeHelpText, modeSource, t(onTogglePlanMode ? 'codexDialogs.planModeHint' : CLI_MODE_SWITCH[agent])].filter(Boolean).join("\n"), modeCard)}>
        <ModeIcon size={12} aria-hidden="true" />
        {executionMode?.label ?? t('telemetry.modeUnknown')}{executionMode && executionModeLastObserved ? t('telemetry.modeLast') : ""}
      </ModeTag>
      </span>
      <span className="telemetry-group">
      <span className="telemetry-item session-context-usage" data-context-input-tokens={context.inputTokens ?? ""}
        {...tip(t('telemetry.contextTitle', { label: context.exactLabel ?? context.label }), context.title, context.card)}>
        <span>{context.caption}</span>
        <UsageRing percent={context.percent} tone={usageLevel(context.shown ?? context.percent)} />
        {context.percent !== undefined && <progress className="telemetry-sr-only" aria-label={t(context.autoCompact ? 'telemetry.autoCompactUsedLabel' : 'telemetry.contextUsedLabel')} max={100} value={context.percent}
          aria-valuetext={context.counts ? t('telemetry.labelWithCounts', { label: context.label, counts: context.counts }) : context.label} />}
        <span className="context-number">{context.label}</span>
        {context.counts && <span className="telemetry-sr-only context-counts">{context.counts}</span>}
      </span>
      {showCacheTtl && <span className="telemetry-item telemetry-chip telemetry-cache" data-cache-ttl=""
        {...tip(t('telemetry.cacheTitle', { state: cache.expires === undefined ? cache.label : cache.expires <= now ? t('telemetry.expired') : t('telemetry.cacheLeft', { left: countdown(cache.expires - now) }) }),
          `${cache.title}\n${t('telemetry.cacheHelp')}`, cacheCard(cache, cacheTtl, now, timeZone))}>{rich('telemetry.cacheChip', { state: cacheText })}</span>}
      </span>
      {showSubscriptionQuota && <span className="telemetry-group telemetry-quota" data-acct-cached={fromCache || undefined}>
      {shownAccount && accountCli && billing === 'subscription' ? <AccountChip cli={accountCli} account={shownAccount.record} usage={chipUsage} />
        : <span className="telemetry-chip telemetry-billing" data-billing-source={billing}
        {...tip(t('telemetry.billingTitle', { source: billingText }), `${sourceTitle}\n${t('telemetry.billingHelp', words)}`, billingCard)}>{billingText}</span>}
      {showLimits && line?.fiveHour && quotaMeter(fixedSlot('5h'), line.fiveHour, now, timeZone, line.quotaAsOf, agy)}
      {showLimits && line?.sevenDay && quotaMeter(fixedSlot('7d'), line.sevenDay, now, timeZone, line.quotaAsOf, agy)}
      {showLimits && lengthWindows?.map((window, index) => quotaMeter(quotaWindowSlot(window, index), window, now, timeZone, line?.quotaAsOf, undefined, line?.quotaPlan))}
      {showLimits && !line?.fiveHour && !line?.sevenDay && !lengthWindows && <span className="telemetry-item telemetry-chip" {...tip(t('telemetry.quotaMissing'), t('telemetry.quotaMissingHelp'))}>{t('telemetry.quotaMissing')}</span>}
      </span>}
    </div>
  );
}
