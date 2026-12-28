// Pure aggregation & selection model for the sidebar bottom-left subscription quota bar.
// Unifies Claude Code, Antigravity, and Codex accounts in addition order (firstSeen ascending),
// computes remaining quota percentages (5h + weekly, or weekly-only when 5h is absent), and
// resolves each harness's pinned/default displayed account.
import type { CliKind } from "../shared/cli-kinds";
import {
  shortAccountName, windowPassed, type AccountRecord, type AccountsState,
} from "../shared/accounts";
import { shortClaudeAccountName, type ClaudeQuotaRecord, type ClaudeQuotaState } from "../shared/claude-quota";
import type { AgyQuotaGroup, QuotaWindow, SubscriptionWindow } from "../shared/types";
import { accountMeta, planName } from "./account-parts";

export const QUOTA_CLIS: readonly CliKind[] = ["claude", "agy", "codex"];

export type RemainingLevel = "low" | "mid" | "warn" | "high";

export function remainingLevel(remaining: number): RemainingLevel {
  if (remaining <= 10) return "high";
  if (remaining <= 30) return "warn";
  if (remaining <= 60) return "mid";
  return "low";
}

export interface QuotaWindowRemaining {
  kind: "5h" | "7d";
  /** Whole remaining percentage (0..100); undefined when reset time has already passed. */
  remaining?: number;
  passed: boolean;
  level?: RemainingLevel;
  resetsAt?: number;
  minutes: number;
  raw: SubscriptionWindow;
}

export interface QuotaGroupSummary {
  group?: AgyQuotaGroup;
  fiveHour?: QuotaWindowRemaining;
  sevenDay?: QuotaWindowRemaining;
}

export interface SidebarQuotaAccount {
  key: string;
  cli: CliKind;
  email: string;
  label: string;
  detail?: string;
  machines: string[];
  firstSeen: number;
  lastSeen: number;
  groups: QuotaGroupSummary[];
  live: boolean;
  updatedAt?: number;
  sourceMachine?: string;
  sourceTitle?: string;
  beforeSwitch?: boolean;
}

export interface SidebarQuotaCliSummary {
  cli: CliKind;
  accounts: SidebarQuotaAccount[];
  selected?: SidebarQuotaAccount;
  /** The quota group currently shown in the compact bottom-left chip. */
  shownGroup?: QuotaGroupSummary;
  /** Effective Antigravity group displayed when cli === "agy". */
  activeAgyGroup?: AgyQuotaGroup;
}

function toRemaining(kind: "5h" | "7d", window: SubscriptionWindow | undefined, minutes: number, now: number): QuotaWindowRemaining | undefined {
  if (!window) return undefined;
  const passed = windowPassed(window, now);
  if (passed) return { kind, passed: true, resetsAt: window.resetsAt, minutes, raw: window };
  const used = Math.min(100, Math.max(0, window.usedPercentage));
  const remaining = Math.round(100 - used);
  return { kind, remaining, passed: false, level: remainingLevel(remaining), resetsAt: window.resetsAt, minutes, raw: window };
}

function codexWindows(windows: QuotaWindow[] | undefined, now: number): QuotaGroupSummary[] {
  if (!windows?.length) return [];
  const fiveRaw = windows.find(w => (w.minutes !== undefined && Math.abs(w.minutes - 300) <= 15) || w.label === "5h");
  const weekRaw = windows.find(w => w !== fiveRaw && ((w.minutes !== undefined && Math.abs(w.minutes - 10_080) <= 504) || w.label === "weekly"));
  const fiveHour = toRemaining("5h", fiveRaw, fiveRaw?.minutes ?? 300, now);
  const sevenDay = toRemaining("7d", weekRaw, weekRaw?.minutes ?? 10_080, now);
  return fiveHour || sevenDay ? [{ ...(fiveHour && { fiveHour }), ...(sevenDay && { sevenDay }) }] : [];
}

function agyGroups(record: AccountRecord, now: number): QuotaGroupSummary[] {
  const groups = record.usage?.groups;
  if (!groups) return [];
  const out: QuotaGroupSummary[] = [];
  for (const group of ["gemini", "3p"] as const) {
    const own = groups[group];
    if (!own) continue;
    const fiveHour = toRemaining("5h", own.fiveHour, 300, now);
    const sevenDay = toRemaining("7d", own.sevenDay, 10_080, now);
    if (fiveHour || sevenDay) out.push({ group, ...(fiveHour && { fiveHour }), ...(sevenDay && { sevenDay }) });
  }
  return out;
}

function claudeGroups(record: ClaudeQuotaRecord, now: number): QuotaGroupSummary[] {
  const u = record.usage;
  if (!u) return [];
  const fiveHour = toRemaining("5h", u.fiveHour, 300, now);
  const sevenDay = toRemaining("7d", u.sevenDay, 10_080, now);
  return fiveHour || sevenDay ? [{ ...(fiveHour && { fiveHour }), ...(sevenDay && { sevenDay }) }] : [];
}

function byAdditionOrder(a: SidebarQuotaAccount, b: SidebarQuotaAccount): number {
  return a.firstSeen - b.firstSeen || a.key.localeCompare(b.key);
}

function machinesForAccount(accounts: AccountsState, record: AccountRecord): string[] {
  const keys: string[] = [];
  const push = (k?: string) => { if (k && !keys.includes(k)) keys.push(k); };
  for (const machine of accounts.machines) {
    const cli = machine.clis[record.cli];
    if (!cli) continue;
    if (cli.current === record.key || cli.saved.includes(record.key)) push(machine.key);
  }
  push(record.usage?.machine);
  return keys;
}

export function buildSidebarQuota(
  accounts: AccountsState,
  claude: ClaudeQuotaState,
  selectedAccounts: Partial<Record<CliKind, string>>,
  agyGroup: AgyQuotaGroup,
  machineName: (key: string) => string,
  now = Date.now(),
): Record<CliKind, SidebarQuotaCliSummary> {
  const claudeList: SidebarQuotaAccount[] = claude.accounts.map(rec => {
    const fallbackMachine = rec.machines[0] ?? rec.usage?.machine ?? "local";
    const fallbackName = machineName(fallbackMachine);
    const detail = [rec.organization, planName(rec.plan)].filter(Boolean).join(" · ") || undefined;
    return {
      key: rec.key,
      cli: "claude" as const,
      email: rec.email,
      label: shortClaudeAccountName(rec, fallbackName),
      ...(detail && { detail }),
      machines: [...new Set([...rec.machines, ...(rec.usage?.machine ? [rec.usage.machine] : [])])],
      firstSeen: rec.firstSeen,
      lastSeen: rec.lastSeen,
      groups: claudeGroups(rec, now),
      live: rec.usage?.live === true,
      updatedAt: rec.usage?.at,
      sourceMachine: rec.usage?.machine,
      sourceTitle: rec.usage?.title,
    };
  }).sort(byAdditionOrder);

  const agyList: SidebarQuotaAccount[] = accounts.accounts
    .filter(rec => rec.cli === "agy")
    .map(rec => ({
      key: rec.key,
      cli: "agy" as const,
      email: rec.email,
      label: shortAccountName(rec),
      machines: machinesForAccount(accounts, rec),
      firstSeen: rec.firstSeen,
      lastSeen: rec.lastSeen,
      groups: agyGroups(rec, now),
      live: rec.usage?.live === true,
      updatedAt: rec.usage?.at,
      sourceMachine: rec.usage?.machine,
      sourceTitle: rec.usage?.title,
      beforeSwitch: rec.usage?.beforeSwitch,
    })).sort(byAdditionOrder);

  const codexList: SidebarQuotaAccount[] = accounts.accounts
    .filter(rec => rec.cli === "codex")
    .map(rec => {
      const meta = accountMeta({ ...rec, plan: rec.usage?.plan ?? rec.plan }) || undefined;
      return {
        key: rec.key,
        cli: "codex" as const,
        email: rec.email,
        label: shortAccountName(rec),
        ...(meta && { detail: meta }),
        machines: machinesForAccount(accounts, rec),
        firstSeen: rec.firstSeen,
        lastSeen: rec.lastSeen,
        groups: codexWindows(rec.usage?.windows, now),
        live: rec.usage?.live === true,
        updatedAt: rec.usage?.at,
        sourceMachine: rec.usage?.machine,
        sourceTitle: rec.usage?.title,
        beforeSwitch: rec.usage?.beforeSwitch,
      };
    }).sort(byAdditionOrder);

  const summarize = (cli: CliKind, list: SidebarQuotaAccount[]): SidebarQuotaCliSummary => {
    const pickedKey = selectedAccounts[cli];
    const selected = (pickedKey ? list.find(a => a.key === pickedKey) : undefined) ?? list[0];
    if (!selected) return { cli, accounts: list };
    if (cli === "agy") {
      const preferred = selected.groups.find(g => g.group === agyGroup) ?? selected.groups[0];
      return { cli, accounts: list, selected, shownGroup: preferred, activeAgyGroup: preferred?.group ?? agyGroup };
    }
    return { cli, accounts: list, selected, shownGroup: selected.groups[0] };
  };

  return {
    claude: summarize("claude", claudeList),
    agy: summarize("agy", agyList),
    codex: summarize("codex", codexList),
  };
}

/** Compact chip text: "82/64%" when both 5h & 7d exist, "64%" when only 7d exists (no 5h), "--" when none. */
export function compactQuotaParts(group: QuotaGroupSummary | undefined): {
  fiveHour?: QuotaWindowRemaining;
  sevenDay?: QuotaWindowRemaining;
  empty: boolean;
} {
  if (!group || (!group.fiveHour && !group.sevenDay)) return { empty: true };
  return { fiveHour: group.fiveHour, sevenDay: group.sevenDay, empty: false };
}

export type QuotaAgeBucket =
  | { kind: "justNow" }
  | { kind: "minutes"; count: number }
  | { kind: "hours"; count: number }
  | { kind: "days"; count: number };

/** Buckets how long ago a quota reading was recorded, clamping minor clock skew to "justNow". */
export function quotaAgeBucket(updatedAt: number, now: number): QuotaAgeBucket {
  const diffSec = Math.max(0, Math.floor((now - updatedAt) / 1000));
  if (diffSec < 60) return { kind: "justNow" };
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return { kind: "minutes", count: mins };
  const hours = Math.floor(mins / 60);
  if (hours < 24) return { kind: "hours", count: hours };
  return { kind: "days", count: Math.floor(hours / 24) };
}
