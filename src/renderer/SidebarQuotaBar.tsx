import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, RefreshCw, X } from "lucide-react";
import type { CliKind } from "../shared/cli-kinds";
import { t } from "../shared/i18n";
import type { AgyQuotaGroup, Workspace } from "../shared/types";
import { accountMachines, machineNameOf, refreshMachines, useAccounts } from "./accounts-state";
import { accountTone } from "./account-parts";
import { agentLabel } from "./agents";
import { agentMarks } from "./agent-marks";
import { refreshClaudeMachines, useClaudeQuota } from "./claude-quota-state";
import { setDesktop, useDesktopState, type ConnectionProfile } from "./desktop-state";
import { MACHINE_ZONE, quotaCountdown, shownZone, zonedPastTime, zonedResetTime, type Zone } from "./quota-time";
import {
  buildSidebarQuota, compactQuotaParts, quotaAgeBucket, QUOTA_CLIS,
  type QuotaGroupSummary, type QuotaWindowRemaining, type SidebarQuotaAccount,
} from "./sidebar-quota";
import { tip } from "./Tooltip";
import "./sidebar-quota.css";

type PopTab = "all" | CliKind;

function formatUpdatedTime(updatedAt: number, now: number, zone?: Zone): string {
  const age = quotaAgeBucket(updatedAt, now);
  const ago = age.kind === "justNow"
    ? t("sidebar.quotaJustNow")
    : age.kind === "minutes"
      ? t("sidebar.quotaMinsAgo", { count: age.count })
      : age.kind === "hours"
        ? t("sidebar.quotaHoursAgo", { count: age.count })
        : t("sidebar.quotaDaysAgo", { count: age.count });
  const clock = zonedPastTime(updatedAt / 1000, now / 1000, zone);
  return `${ago} (${clock})`;
}

function updatedLine(account: SidebarQuotaAccount, now: number, zone?: Zone): string {
  if (!account.updatedAt) return t("sidebar.quotaUpdatedNever");
  const time = formatUpdatedTime(account.updatedAt, now, zone);
  const machine = account.sourceMachine ? machineNameOf(account.sourceMachine) : undefined;
  if (account.live) {
    return machine
      ? t("sidebar.quotaUpdatedLiveMachine", { time, machine })
      : t("sidebar.quotaUpdatedLive", { time });
  }
  return machine
    ? t("sidebar.quotaUpdatedAtMachine", { time, machine })
    : t("sidebar.quotaUpdatedAt", { time });
}

function resetCaption(win: QuotaWindowRemaining, now: number, zone?: Zone): string {
  if (win.passed) return t("sidebar.quotaPendingReset");
  if (win.resetsAt === undefined) return t("accounts.resetUnknown");
  const left = win.resetsAt - now / 1000;
  return win.minutes < 1440
    ? t("accounts.resetsIn", { left: quotaCountdown(left) })
    : t("accounts.resetsAt", { time: zonedResetTime(win.resetsAt, now / 1000, zone) });
}

function chipTooltip(
  cli: CliKind,
  summary: { selected?: SidebarQuotaAccount; shownGroup?: QuotaGroupSummary; activeAgyGroup?: AgyQuotaGroup },
  now: number,
  zone?: Zone,
): { title: string; detail: string } {
  const cliTitle = agentLabel(cli);
  const acc = summary.selected;
  if (!acc) return { title: cliTitle, detail: t("sidebar.quotaNoCliAccounts", { cli: cliTitle }) };
  const groupTag = cli === "agy" && summary.activeAgyGroup
    ? ` · ${t(summary.activeAgyGroup === "3p" ? "sidebar.quotaGroup3p" : "sidebar.quotaGroupGemini")}`
    : "";
  const title = `${cliTitle} · ${acc.label}${groupTag}`;
  const parts = compactQuotaParts(summary.shownGroup);
  const lines: string[] = [];
  if (parts.fiveHour) {
    const val = parts.fiveHour.passed ? t("sidebar.quotaPendingReset") : `${parts.fiveHour.remaining}%`;
    lines.push(`${t("sidebar.quota5hLeft", { value: val })}${parts.fiveHour.passed ? "" : ` (${resetCaption(parts.fiveHour, now, zone)})`}`);
  }
  if (parts.sevenDay) {
    const val = parts.sevenDay.passed ? t("sidebar.quotaPendingReset") : `${parts.sevenDay.remaining}%`;
    lines.push(`${t("sidebar.quota7dLeft", { value: val })}${parts.sevenDay.passed ? "" : ` (${resetCaption(parts.sevenDay, now, zone)})`}`);
  }
  if (!lines.length) lines.push(t("sidebar.quotaNoReading"));
  lines.push(updatedLine(acc, now, zone));
  lines.push(t("sidebar.quotaPickHint"));
  return { title, detail: lines.join("\n") };
}

function MeterRow({ win, now, zone }: { win: QuotaWindowRemaining; now: number; zone?: Zone }) {
  const label = win.kind === "5h" ? t("accounts.window5h") : t("accounts.windowWeek");
  const rem = win.remaining;
  return (
    <div className="sq-meter" data-level={win.passed ? undefined : win.level} data-passed={win.passed || undefined}>
      <span className="sq-meter-label">{label}</span>
      <span className="sq-meter-track" role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={rem ?? 0}>
        {!win.passed && rem !== undefined && <i style={{ width: `${rem}%` }} />}
      </span>
      <span className="sq-meter-val">{win.passed || rem === undefined ? "--" : `${rem}%`}</span>
      <span className="sq-meter-reset">{resetCaption(win, now, zone)}</span>
    </div>
  );
}

function AccountQuotaCard({
  account,
  selected,
  activeAgyGroup,
  now,
  zone,
  onSelect,
}: {
  account: SidebarQuotaAccount;
  selected: boolean;
  activeAgyGroup?: AgyQuotaGroup;
  now: number;
  zone?: Zone;
  onSelect: (cli: CliKind, key: string, agyGroup?: AgyQuotaGroup) => void;
}) {
  const initial = (account.email[0] || account.label[0] || "?").toUpperCase();
  const machineLabels = account.machines.map(machineNameOf);
  const updatedText = updatedLine(account, now, zone);
  const hasAgyGroups = account.cli === "agy" && account.groups.length > 0;

  return (
    <div
      className="sq-card"
      data-selected={selected || undefined}
      data-account-key={account.key}
      role="button"
      tabIndex={0}
      aria-pressed={selected}
      onClick={() => onSelect(account.cli, account.key)}
      onKeyDown={e => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onSelect(account.cli, account.key);
        }
      }}
    >
      <div className="sq-card-head">
        <span className="acct-avatar" data-size="s" data-tone={accountTone(account.key)} aria-hidden="true">{initial}</span>
        <div className="sq-card-id">
          <div className="sq-card-name" title={account.email || account.label}>{account.email || account.label}</div>
          {(account.detail || machineLabels.length > 0) && (
            <div className="sq-card-meta">
              {account.detail && <span>{account.detail}</span>}
              {machineLabels.map(name => <span key={name} className="sq-machine-tag">{name}</span>)}
            </div>
          )}
        </div>
        {selected && (
          <span className="sq-shown-badge">
            <Check size={11} aria-hidden="true" />
            {t("sidebar.quotaShowing")}
          </span>
        )}
      </div>

      {hasAgyGroups ? (
        <div className="sq-agy-groups">
          {account.groups.map(group => {
            const g = group.group!;
            const groupActive = selected && activeAgyGroup === g;
            return (
              <div
                key={g}
                className="sq-agy-group"
                data-active={groupActive || undefined}
                role="button"
                tabIndex={0}
                aria-pressed={groupActive}
                onClick={e => { e.stopPropagation(); onSelect("agy", account.key, g); }}
                onKeyDown={e => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    e.stopPropagation();
                    onSelect("agy", account.key, g);
                  }
                }}
              >
                <div className="sq-agy-group-head">
                  <span className="sq-agy-group-name">{t(g === "3p" ? "sidebar.quotaGroup3p" : "sidebar.quotaGroupGemini")}</span>
                  {groupActive && <span className="sq-group-dot" aria-hidden="true" />}
                </div>
                {group.fiveHour && <MeterRow win={group.fiveHour} now={now} zone={zone} />}
                {group.sevenDay && <MeterRow win={group.sevenDay} now={now} zone={zone} />}
              </div>
            );
          })}
        </div>
      ) : account.groups[0] ? (
        <div className="sq-meters">
          {account.groups[0].fiveHour && <MeterRow win={account.groups[0].fiveHour} now={now} zone={zone} />}
          {account.groups[0].sevenDay && <MeterRow win={account.groups[0].sevenDay} now={now} zone={zone} />}
        </div>
      ) : (
        <div className="sq-no-reading">{t("sidebar.quotaNoReading")}</div>
      )}

      <div className="sq-source" data-live={account.live || undefined}>
        <span className="sq-source-dot" aria-hidden="true" />
        <span className="sq-source-text" title={updatedText}>{updatedText}</span>
      </div>
    </div>
  );
}

export function SidebarQuotaBar({
  platform,
  connections,
  workspaces,
  demo,
  onManageAccounts,
}: {
  platform: string;
  connections: ConnectionProfile[];
  workspaces: Workspace[];
  demo: boolean;
  onManageAccounts?: () => void;
}) {
  const prefs = useDesktopState();
  const accounts = useAccounts();
  const claudeQuota = useClaudeQuota();
  const [openTab, setOpenTab] = useState<PopTab | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const barRef = useRef<HTMLDivElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const [anchor, setAnchor] = useState<{ left: number; bottom: number; maxHeight: number } | null>(null);

  const machines = useMemo(
    () => accountMachines(platform, connections, workspaces, accounts),
    [platform, connections, workspaces, accounts],
  );

  useEffect(() => {
    const interval = openTab ? 30_000 : 60_000;
    const id = setInterval(() => setNow(Date.now()), interval);
    return () => clearInterval(id);
  }, [openTab]);

  const zone = useMemo(
    () => (prefs.quotaTimeZone && prefs.quotaTimeZone !== MACHINE_ZONE ? shownZone(prefs.quotaTimeZone) : undefined),
    [prefs.quotaTimeZone],
  );

  const summaries = useMemo(
    () => buildSidebarQuota(accounts, claudeQuota, prefs.sidebarQuotaAccounts, prefs.sidebarAgyQuotaGroup, machineNameOf, now),
    [accounts, claudeQuota, prefs.sidebarQuotaAccounts, prefs.sidebarAgyQuotaGroup, now],
  );

  const updateAnchor = useCallback(() => {
    const el = barRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const width = Math.min(344, window.innerWidth - 16);
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
    const bottom = Math.max(8, window.innerHeight - rect.top + 8);
    const maxHeight = Math.max(200, Math.min(480, rect.top - 16));
    setAnchor({ left, bottom, maxHeight });
  }, []);

  useEffect(() => {
    if (!openTab) return;
    updateAnchor();
    const onResize = () => updateAnchor();
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpenTab(null); };
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (target && (popRef.current?.contains(target) || barRef.current?.contains(target))) return;
      setOpenTab(null);
    };
    window.addEventListener("resize", onResize);
    window.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      window.removeEventListener("resize", onResize);
      window.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPointerDown, true);
    };
  }, [openTab, updateAnchor]);

  useEffect(() => {
    if (bodyRef.current) bodyRef.current.scrollTop = 0;
  }, [openTab]);

  const handleRefresh = useCallback(async () => {
    if (refreshing || demo) return;
    setRefreshing(true);
    try {
      await Promise.all([
        refreshMachines(machines).catch(() => undefined),
        refreshClaudeMachines(machines).catch(() => undefined),
      ]);
      setNow(Date.now());
    } finally {
      setRefreshing(false);
    }
  }, [refreshing, demo, machines]);

  const toggleTab = (tab: PopTab) => {
    setNow(Date.now());
    setOpenTab(cur => (cur === tab ? null : tab));
  };

  const selectAccount = (cli: CliKind, key: string, agyGroup?: AgyQuotaGroup) => {
    setDesktop({
      sidebarQuotaAccounts: { ...prefs.sidebarQuotaAccounts, [cli]: key },
      ...(cli === "agy" && agyGroup ? { sidebarAgyQuotaGroup: agyGroup } : {}),
    });
  };

  if (!prefs.showSubscriptionQuota) return null;

  const visibleClis: readonly CliKind[] = openTab === "all" || !openTab ? QUOTA_CLIS : [openTab];
  const totalAccounts = QUOTA_CLIS.reduce((n, cli) => n + summaries[cli].accounts.length, 0);
  const latestUpdatedAt = QUOTA_CLIS.reduce<number | undefined>((best, cli) => {
    const at = summaries[cli].selected?.updatedAt;
    return at !== undefined && (best === undefined || at > best) ? at : best;
  }, undefined);
  const barLabelTip = latestUpdatedAt !== undefined
    ? `${t("sidebar.quotaLatestUpdated", { time: formatUpdatedTime(latestUpdatedAt, now, zone) })}\n${t("sidebar.quotaOpenAll")}`
    : t("sidebar.quotaOpenAll");

  return (
    <div
      className="sidebar-quota-bar"
      ref={barRef}
      role="group"
      aria-label={t("sidebar.quotaBarLabel")}
      onPointerEnter={() => setNow(Date.now())}
    >
      <button
        type="button"
        className="sidebar-quota-label"
        aria-expanded={openTab === "all"}
        aria-label={t("sidebar.quotaOpenAll")}
        {...tip(t("sidebar.quotaTitle"), barLabelTip)}
        onClick={() => toggleTab("all")}
      >
        {t("sidebar.quotaLeftLabel")}
      </button>

      <div className="sidebar-quota-chips">
        {QUOTA_CLIS.map(cli => {
          const summary = summaries[cli];
          const parts = compactQuotaParts(summary.shownGroup);
          const { title, detail } = chipTooltip(cli, summary, now, zone);
          const expanded = openTab === cli;
          return (
            <button
              key={cli}
              type="button"
              className="sidebar-quota-chip"
              data-cli={cli}
              data-dual={parts.fiveHour && parts.sevenDay ? "" : undefined}
              aria-expanded={expanded}
              aria-label={t("sidebar.quotaOpenCli", { cli: agentLabel(cli) })}
              {...tip(title, detail)}
              onClick={() => toggleTab(cli)}
            >
              <img className="sidebar-quota-mark" src={agentMarks[cli]} alt="" width={13} height={13} draggable={false} />
              <span className="sidebar-quota-nums">
                {parts.empty ? (
                  <span className="sq-empty">--</span>
                ) : parts.fiveHour && parts.sevenDay ? (
                  <>
                    <span className="sq-num" data-level={parts.fiveHour.passed ? undefined : parts.fiveHour.level}>
                      {parts.fiveHour.passed || parts.fiveHour.remaining === undefined ? "--" : parts.fiveHour.remaining}
                    </span>
                    <span className="sq-sep">/</span>
                    <span className="sq-num" data-level={parts.sevenDay.passed ? undefined : parts.sevenDay.level}>
                      {parts.sevenDay.passed || parts.sevenDay.remaining === undefined ? "--" : parts.sevenDay.remaining}
                    </span>
                    {(!parts.fiveHour.passed || !parts.sevenDay.passed) && <span className="sq-pct">%</span>}
                  </>
                ) : (() => {
                  const only = parts.sevenDay ?? parts.fiveHour!;
                  return only.passed || only.remaining === undefined ? (
                    <span className="sq-empty">--</span>
                  ) : (
                    <>
                      <span className="sq-num" data-level={only.level}>{only.remaining}</span>
                      <span className="sq-pct">%</span>
                    </>
                  );
                })()}
              </span>
            </button>
          );
        })}
      </div>

      <button
        type="button"
        className="sidebar-quota-refresh"
        aria-label={t("sidebar.quotaRefresh")}
        disabled={refreshing || demo}
        {...tip(t("sidebar.quotaRefresh"))}
        onClick={() => void handleRefresh()}
      >
        <RefreshCw size={12} className={refreshing ? "rotating" : undefined} aria-hidden="true" />
      </button>

      {openTab && anchor && createPortal(
        <div
          ref={popRef}
          className="sidebar-quota-pop"
          role="dialog"
          aria-label={t("sidebar.quotaTitle")}
          style={{ left: anchor.left, bottom: anchor.bottom, maxHeight: anchor.maxHeight }}
        >
          <div className="sq-pop-head">
            <span className="sq-pop-title">{t("sidebar.quotaTitle")}</span>
            <div className="sq-pop-actions">
              {onManageAccounts && (
                <button
                  type="button"
                  className="sq-pop-link"
                  onClick={() => { setOpenTab(null); onManageAccounts(); }}
                >
                  {t("sidebar.quotaManageAccounts")}
                </button>
              )}
              <button
                type="button"
                className="sq-pop-icon"
                aria-label={t("sidebar.quotaRefresh")}
                disabled={refreshing || demo}
                onClick={() => void handleRefresh()}
              >
                <RefreshCw size={13} className={refreshing ? "rotating" : undefined} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="sq-pop-icon"
                aria-label={t("app.close")}
                onClick={() => setOpenTab(null)}
              >
                <X size={14} aria-hidden="true" />
              </button>
            </div>
          </div>

          <div className="sq-tabs" role="tablist" aria-label={t("sidebar.quotaTitle")}>
            <button
              type="button"
              role="tab"
              aria-selected={openTab === "all"}
              className="sq-tab"
              onClick={() => setOpenTab("all")}
            >
              {t("sidebar.quotaAllTab")}
            </button>
            {QUOTA_CLIS.map(cli => {
              const count = summaries[cli].accounts.length;
              return (
                <button
                  key={cli}
                  type="button"
                  role="tab"
                  aria-selected={openTab === cli}
                  className="sq-tab"
                  data-cli={cli}
                  onClick={() => setOpenTab(cli)}
                >
                  <img className="sidebar-quota-mark" src={agentMarks[cli]} alt="" width={12} height={12} draggable={false} />
                  <span>{cli === "claude" ? "Claude" : cli === "agy" ? "Agy" : "Codex"}</span>
                  {count > 1 && <span className="sq-tab-count">{count}</span>}
                </button>
              );
            })}
          </div>

          <div className="sq-body" ref={bodyRef}>
            {openTab === "all" && totalAccounts === 0 ? (
              <p className="sq-empty-panel">{t("sidebar.quotaNoAccounts")}</p>
            ) : (
              visibleClis.map(cli => {
                const summary = summaries[cli];
                if (openTab === "all" && summary.accounts.length === 0) return null;
                return (
                  <section key={cli} className="sq-section" data-cli={cli}>
                    {openTab === "all" && (
                      <header className="sq-section-head">
                        <img className="sidebar-quota-mark" src={agentMarks[cli]} alt="" width={13} height={13} draggable={false} />
                        <span>{agentLabel(cli)}</span>
                      </header>
                    )}
                    {summary.accounts.length === 0 ? (
                      <p className="sq-empty-panel">{t("sidebar.quotaNoCliAccounts", { cli: agentLabel(cli) })}</p>
                    ) : (
                      summary.accounts.map(account => (
                        <AccountQuotaCard
                          key={account.key}
                          account={account}
                          selected={summary.selected?.key === account.key}
                          activeAgyGroup={cli === "agy" ? summary.activeAgyGroup : undefined}
                          now={now}
                          zone={zone}
                          onSelect={selectAccount}
                        />
                      ))
                    )}
                  </section>
                );
              })
            )}
          </div>

          <div className="sq-pop-foot">{t("sidebar.quotaPassiveNote")}</div>
        </div>,
        document.body,
      )}
    </div>
  );
}
