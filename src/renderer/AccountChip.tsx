// The status line's account chip (Codex, Antigravity): the account the conversation's machine uses, and its hover card
// with that account's usage and where it comes from (a running conversation on any machine: live; else the latest
// reading). Only this account: the others are listed in Settings → Accounts and the switch dialog. Not a button:
// switching happens in a new chat's account row or in Settings.
import { Clock } from "lucide-react";
import { t } from "../shared/i18n";
import { fullAccountName, shortAccountName, windowPassed, type AccountCli, type AccountRecord, type AccountUsage } from "../shared/accounts";
import type { AgyQuotaGroup, NativeStatusLineObservation } from "../shared/types";
import type { TipCardData, TipItem } from "./TipCard";
import { tip } from "./Tooltip";
import { Avatar, accountMeta, cliName, level, planName, resetText, sourceParts, usageGroups } from "./account-parts";
import { machineNameOf } from "./accounts-state";

/** The card: who, the plan, this account's windows, where the figures come from, where to switch. */
export function accountCard(cli: AccountCli, account: AccountRecord, usage?: AccountUsage): TipCardData {
  const meta = accountMeta({ ...account, plan: undefined });
  const items: TipItem[] = usage ? usageGroups(usage).flatMap(group => group.windows.map((item): TipItem => {
    const passed = windowPassed(item.window), used = Math.round(item.window.usedPercentage);
    return { kind: "meter", label: group.name ? `${group.name} · ${item.label}` : item.label, value: passed ? t("accounts.pendingReading") : `${used}%`,
      ...(!passed && { percent: used, level: level(used) }), name: item.label,
      foot: passed ? [{ text: t("accounts.passed") }] : [{ icon: "reset", text: resetText(item), end: t("accounts.left", { value: `${100 - used}%` }) }] };
  })) : [{ kind: "text", text: t("accounts.noUsage"), tone: "muted" }];
  const source = usage && sourceParts(usage, machineNameOf);
  return {
    title: t("accounts.cardTitle", { cli: cliName(cli) }), ...(account.plan && { value: planName(account.plan) }),
    subtitle: meta ? `${account.email} · ${meta}` : account.email,
    sections: [{ items }],
    notes: [...source ? [t(usage!.live ? "accounts.cardLive" : "accounts.cardCached", source)] : [], t("accounts.cardSwitchWhere")],
  };
}

export function AccountChip({ cli, account, usage }: { cli: AccountCli; account: AccountRecord; usage?: AccountUsage }) {
  const card = accountCard(cli, account, usage), cached = !!usage && !usage.live;
  return <span className="telemetry-item telemetry-account" data-cached={cached || undefined} data-account={account.email}
    {...tip(t("accounts.chipTitle", { cli: cliName(cli), full: fullAccountName(account) }), card.notes?.join("\n"), card)}>
    <Avatar account={account} size="s" />
    <span className="telemetry-account-name">{shortAccountName(account)}</span>
    {cached && <Clock size={11} role="img" aria-label={t("accounts.cachedIcon")} />}
  </span>;
}

/** A status line without quota of its own (the conversation is not running), with the account's latest reading:
 * Codex's windows, or Antigravity's groups with the Gemini group's windows on the line. */
export function statusLineWithUsage(cli: AccountCli, line: NativeStatusLineObservation | undefined, usage: AccountUsage | undefined, sessionId: string): NativeStatusLineObservation | undefined {
  if (!usage || line?.quotaWindows?.length || line?.fiveHour || line?.sevenDay) return line;
  const base = line ?? ({ sessionId, modelId: "" } as NativeStatusLineObservation);
  if (cli === "codex") return usage.windows?.length ? { ...base, quotaWindows: usage.windows, ...(usage.plan && { quotaPlan: usage.plan }), quotaAsOf: Math.floor(usage.at / 1000) } : line;
  const groups = usage.groups;
  const current: AgyQuotaGroup = groups?.gemini ? "gemini" : "3p", shown = groups?.[current];
  return shown ? { ...base, ...(shown.fiveHour && { fiveHour: shown.fiveHour }), ...(shown.sevenDay && { sevenDay: shown.sevenDay }),
    agyQuota: { current, groups: groups! }, quotaAsOf: Math.floor(usage.at / 1000) } : line;
}
