// Pieces the account screens share (Settings → Accounts, the switch dialog, a new chat's account row): avatars,
// usage bars, where a reading came from. Styles in accounts.css.
import { ArrowRight, Check, Laptop, LoaderCircle, Server, X } from "lucide-react";
import type { ReactNode } from "react";
import { getLocale, t, type MessageKey } from "../shared/i18n";
import {
  windowPassed, type AccountCli, type AccountIdentity, type AccountRecord, type AccountUsage,
} from "../shared/accounts";
import type { AgyQuotaGroup, SubscriptionWindow } from "../shared/types";
import { quotaCountdown, zonedPastTime, zonedResetTime } from "./quota-time";
import { agentMarks } from "./agent-marks";

export const cliName = (cli: AccountCli) => t(cli === "codex" ? "accounts.nameCodex" : "accounts.nameAgy");
/** A Latin name inside Chinese running text gets a space on each side ("来自 gpu-box 上的"); English as it is. */
export const spaced = (name: string) => getLocale() === "en" || !/^[\x21-\x7e]/.test(name) ? name : ` ${name} `;

/** "Team", "Plus": Codex's plan_type with a capital (self_serve_business_usage_based → Self Serve Business Usage Based). */
export const planName = (plan?: string) => plan?.split(/[_\s]+/).filter(Boolean).map(word => word[0]!.toUpperCase() + word.slice(1)).join(" ");
/** "Acme 工作区 · Team", "个人空间 · Plus"; nothing for Antigravity. */
export function accountMeta(account: Pick<AccountIdentity, "cli" | "workspace" | "plan">): string {
  if (account.cli !== "codex") return "";
  return [account.workspace ? t("accounts.workspace", { name: account.workspace }) : t("accounts.personal"), planName(account.plan)].filter(Boolean).join(" · ");
}
/** One of six tones, the same for an account everywhere. */
export function accountTone(key: string): number {
  let hash = 0;
  for (const char of key) hash = (hash * 31 + char.charCodeAt(0)) | 0;
  return Math.abs(hash) % 6;
}

export function CliMark({ cli, size = 14 }: { cli: AccountCli; size?: number }) {
  return <img className="acct-cli-mark" src={agentMarks[cli]} alt="" width={size} height={size} draggable={false} />;
}
export function MachineIcon({ local, size = 14 }: { local: boolean; size?: number }) {
  return local ? <Laptop size={size} aria-hidden="true" /> : <Server size={size} aria-hidden="true" />;
}
export function Avatar({ account, size = "m" }: { account: Pick<AccountRecord, "key" | "email">; size?: "s" | "m" | "l" }) {
  return <span className="acct-avatar" data-size={size} data-tone={accountTone(account.key)} aria-hidden="true">{(account.email[0] ?? "?").toUpperCase()}</span>;
}

/** One window as the screens show it: its name, the used share, when it resets. */
export interface UsageWindow { key: string; label: string; window: SubscriptionWindow; minutes?: number }
const GROUP_NAMES: Record<AgyQuotaGroup, MessageKey> = { gemini: "agy.quotaGemini", "3p": "agy.quotaThirdParty" };
export function windowLabel(minutes: number | undefined, label?: string): string {
  if (minutes === undefined) return label === "5h" ? t("accounts.window5h") : label === "weekly" ? t("accounts.windowWeek") : t("accounts.windowOther");
  if (Math.abs(minutes - 300) <= 15) return t("accounts.window5h");
  if (Math.abs(minutes - 10_080) <= 504) return t("accounts.windowWeek");
  return minutes < 1368 ? t("accounts.windowHours", { n: Math.max(1, Math.round(minutes / 60)) }) : t("accounts.windowDays", { n: Math.max(1, Math.round(minutes / 1440)) });
}
/** The usage's windows: Codex's in order, or Antigravity's groups (each its 5-hour and weekly window). */
export function usageGroups(usage: AccountUsage): { name?: string; group?: AgyQuotaGroup; windows: UsageWindow[] }[] {
  if (usage.windows) return [{ windows: usage.windows.map((window, index) => ({ key: `${index}`, label: windowLabel(window.minutes, window.label), window, minutes: window.minutes })) }];
  return (["gemini", "3p"] as const).flatMap(group => {
    const own = usage.groups?.[group];
    if (!own) return [];
    const windows: UsageWindow[] = [
      ...own.fiveHour ? [{ key: `${group}-5h`, label: t("accounts.window5h"), window: own.fiveHour, minutes: 300 }] : [],
      ...own.sevenDay ? [{ key: `${group}-7d`, label: t("accounts.windowWeek"), window: own.sevenDay, minutes: 10_080 }] : []];
    return windows.length ? [{ name: t(GROUP_NAMES[group]), group, windows }] : [];
  });
}

/** The bar colours of the status line's rings (SessionTelemetryDisplay usageLevel). */
export const level = (used: number) => used >= 90 ? "high" : used >= 70 ? "warn" : used >= 40 ? "mid" : "low";
/** When a window resets: a countdown under a day, else the time. */
export function resetText(item: UsageWindow, now = Date.now()): string {
  const at = item.window.resetsAt;
  if (at === undefined) return t("accounts.resetUnknown");
  return item.minutes !== undefined && item.minutes < 1440 ? t("accounts.resetsIn", { left: quotaCountdown(at - now / 1000) })
    : t("accounts.resetsAt", { time: zonedResetTime(at, now / 1000) });
}
export function MiniMeter({ item, bare = false }: { item: UsageWindow; bare?: boolean }) {
  const passed = windowPassed(item.window), used = Math.round(Math.min(100, Math.max(0, item.window.usedPercentage)));
  return <div className="acct-meter" data-level={passed ? undefined : level(used)} data-passed={passed || undefined}>
    <span className="acct-meter-label">{item.label}</span>
    <span className="acct-meter-track" role="meter" aria-valuenow={used} aria-valuemin={0} aria-valuemax={100} aria-label={item.label}>
      {!passed && <i style={{ width: `${used}%` }} />}
    </span>
    <span className="acct-meter-value">{passed ? t("accounts.pendingReading") : `${used}%`}</span>
    {!bare && <span className="acct-meter-reset">{passed ? t("accounts.passed") : resetText(item)}</span>}
  </div>;
}
/** An account's windows: Codex's side by side; Antigravity's two groups of two. `bare`: one line each, no reset lines. */
export function UsageBlock({ usage, bare = false }: { usage?: AccountUsage; bare?: boolean }) {
  if (!usage) return <p className="acct-usage-none">{t("accounts.noUsage")}</p>;
  const groups = usageGroups(usage);
  if (groups.some(group => group.name)) return <div className="acct-usage" data-groups="" data-bare={bare || undefined}>
    {groups.map(group => <div key={group.group} className="acct-usage-group">
      <span className="acct-usage-group-name">{group.name}</span>
      {group.windows.map(item => <MiniMeter key={item.key} item={item} bare={bare} />)}
    </div>)}
  </div>;
  return <div className="acct-usage" data-bare={bare || undefined}>{groups[0]?.windows.map(item => <MiniMeter key={item.key} item={item} bare={bare} />)}</div>;
}
/** "实时 · 10:32 · 来自 gpu-box 上的「…」" or "缓存 · …（切号前记录）". `machineName`: a machine key's name. */
export function sourceParts(usage: AccountUsage, machineName: (key: string) => string, short = false): { time: string; from: string } {
  const machine = spaced(machineName(usage.machine));
  const from = !short && usage.title ? t("accounts.fromSession", { machine, title: usage.title }) : t("accounts.fromMachine", { machine });
  return { time: zonedPastTime(usage.at / 1000, Date.now() / 1000), from: `${from.replace(/\s+$/, "")}${usage.beforeSwitch && !short ? `（${t("accounts.beforeSwitch")}）` : ""}` };
}
export function sourceText(usage: AccountUsage, machineName: (key: string) => string, short = false): string {
  const { time, from } = sourceParts(usage, machineName, short);
  return `${time} · ${from}`;
}
export function SourceLine({ usage, machineName, short = false }: { usage?: AccountUsage; machineName: (key: string) => string; short?: boolean }) {
  if (!usage) return null;
  return <p className="acct-source" data-live={usage.live || undefined}>
    <span className="acct-source-dot" aria-hidden="true" />
    <span className="acct-source-kind">{t(usage.live ? "accounts.live" : "accounts.cached")}</span>
    <span>{sourceText(usage, machineName, short)}</span>
  </p>;
}

export function AccountPill({ account, tag }: { account?: AccountRecord; tag: string }) {
  return <div className="acct-pill">
    {account ? <Avatar account={account} /> : <span className="acct-avatar" data-tone="0" aria-hidden="true">+</span>}
    <span className="acct-pill-text">
      <span className="acct-pill-tag">{tag}</span>
      <span className="acct-pill-name">{account ? account.email : t("accounts.transferNew")}</span>
      {account && accountMeta(account) && <span className="acct-pill-meta">{accountMeta(account)}</span>}
    </span>
  </div>;
}
/** Who is signed in now and who comes in, on every step after the choice. */
export function Transfer({ from, to, newAccount = false }: { from?: AccountRecord; to?: AccountRecord; newAccount?: boolean }) {
  return <div className="acct-transfer">
    {from ? <AccountPill account={from} tag={t("accounts.transferNow")} /> : <div className="acct-pill"><span className="acct-pill-text">
      <span className="acct-pill-tag">{t("accounts.transferNow")}</span><span className="acct-pill-name">{t("accounts.transferNone")}</span></span></div>}
    <ArrowRight size={16} aria-hidden="true" />
    <AccountPill account={newAccount ? undefined : to} tag={t("accounts.transferTo")} />
  </div>;
}
export type StepState = "done" | "running" | "pending" | "failed";
export function Steps({ steps }: { steps: { key: string; text: ReactNode; detail?: string; state: StepState }[] }) {
  return <ol className="acct-steps">{steps.map(step => <li key={step.key} data-step={step.key} data-state={step.state}>
    <span className="acct-step-icon" aria-hidden="true">
      {step.state === "done" ? <Check size={13} /> : step.state === "running" ? <LoaderCircle size={14} className="rotating" />
        : step.state === "failed" ? <X size={13} /> : null}
    </span>
    <span className="acct-step-text">{step.text}{step.detail && <small>{step.detail}</small>}</span>
  </li>)}</ol>;
}
