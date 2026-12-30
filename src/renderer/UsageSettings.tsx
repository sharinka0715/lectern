// Settings → Usage: the tokens each machine's CLIs (Claude Code, Codex, Antigravity) recorded (main/usage-service.ts), summed by day, model,
// folder, conversation and machine, with the cost estimated at OpenRouter's prices (shared/usage.ts).
import { useEffect, useMemo, useState } from "react";
import { RefreshCw, TriangleAlert } from "lucide-react";
import { getLocale, localeTag, t } from "../shared/i18n";
import { sshOnly } from "../shared/supported-targets";
import type { Workspace, WorkspaceEndpoint } from "../shared/types";
import { bucketDay, emptyTotals, addTotals, groupUsage, totalTokens, USAGE_CLIS, type UsageBucket, type UsageCli, type UsageReport, type UsageTotals } from "../shared/usage";
import { CLI_INFO } from "../shared/cli-kinds";
import type { ConnectionProfile } from "./desktop-state";
import { machineConnection, sshMachines, useMachineConnections } from "./ssh-machines";
import { machineKey } from "./workspace-machines";
import { zonedPastTime } from "./quota-time";
import { tip } from "./Tooltip";
import { watchUsage } from "./usage-reader";
import "./usage.css";

interface Machine { key: string; name: string; endpoint: WorkspaceEndpoint }
type Range = "7" | "30" | "90" | "all";
const RANGE_KEY = "lectern.usage.range";
const errorText = (error: unknown) => String(error instanceof Error ? error.message : error).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, "");

// Reuse the formatters across all table cells. A locale change invalidates each lazily.
function format(options?: Intl.NumberFormatOptions) {
  let tag: string | undefined, formatter: Intl.NumberFormat | undefined;
  return (value: number) => {
    const next = localeTag();
    if (!formatter || tag !== next) {
      formatter = new Intl.NumberFormat(next, options);
      tag = next;
    }
    return formatter.format(value);
  };
}
const usd = { style: "currency", currency: "USD", currencyDisplay: "narrowSymbol" } as const;
const dollars = format({ ...usd, maximumFractionDigits: 0 });
const cents = format({ ...usd, maximumFractionDigits: 2 });
const money = (value: number) => value > 0 && value < 0.01 ? "<$0.01" : value >= 100 ? dollars(value) : cents(value);
const compact = format({ notation: "compact", maximumFractionDigits: 1 });
const whole = format();
/** The local day of an hour bucket (the offset at that hour, so a change of daylight saving time falls right). */
const localDay = (hour: string) => bucketDay(hour, -new Date(Date.parse(`${hour}:00:00Z`)).getTimezoneOffset());
const today = () => { const now = new Date(); return new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 10); };
const shiftDay = (day: string, days: number) => new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const folderName = (cwd: string) => cwd ? cwd.replace(/\/+$/, "").split("/").pop() || cwd : t("usage.noFolder");

export function UsageSettings({ platform, demo, connections, workspaces }: { platform: string; demo?: boolean; connections: ConnectionProfile[]; workspaces: Workspace[] }) {
  useMachineConnections();
  const [report, setReport] = useState<UsageReport>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [range, setRange] = useState<Range>(() => (["7", "30", "90", "all"] as const).find(item => item === localStorage.getItem(RANGE_KEY)) ?? "30");
  const [machine, setMachine] = useState("");
  const [cli, setCli] = useState<UsageCli | "">("");
  const locale = getLocale();
  const machines = useMemo<Machine[]>(() => [
    ...sshOnly(platform) ? [] : [{ key: "local", name: t("usage.local"), endpoint: { kind: "local" as const } }],
    ...sshMachines(connections, workspaces).map(item => {
      const endpoint: WorkspaceEndpoint = { kind: "ssh", host: item.host, ...(item.port && { port: item.port }) };
      return { key: machineKey(endpoint), name: item.name, endpoint };
    }),
  ], [platform, locale, connections, workspaces]);
  const refresh = (force: boolean) => {
    if (demo) return;
    // A machine the user disconnected stays so for this run (its cached usage is still shown).
    const reachable = machines.filter(item => item.endpoint.kind === "local" || machineConnection(item.key)?.state !== "disconnected");
    setBusy(true); setError("");
    void window.desktop.refreshUsage(reachable.map(item => item.endpoint), force).catch(cause => setError(errorText(cause))).finally(() => setBusy(false));
  };
  useEffect(() => {
    if (demo) return;
    const stop = watchUsage(window.desktop, setReport, cause => setError(errorText(cause)));
    refresh(false);
    return stop;
  }, [demo]);
  const pickRange = (value: Range) => { setRange(value); localStorage.setItem(RANGE_KEY, value); };

  const names = new Map(machines.map(item => [item.key, item.name]));
  const machineName = (key: string) => names.get(key) ?? (key === "local" ? t("usage.local") : (() => { try { return (JSON.parse(key) as string[])[1]; } catch { return key; } })());
  const from = range === "all" ? "" : shiftDay(today(), 1 - Number(range));
  const buckets = report?.buckets;
  const { shown, totals, unpricedModels } = useMemo(() => {
    const shown = (buckets ?? []).filter(bucket => (!machine || bucket.machine === machine)
      && (!cli || bucket.cli === cli) && (!from || localDay(bucket.hour) >= from));
    const totals = shown.reduce<UsageTotals>((sum, bucket) => addTotals(sum, bucket), emptyTotals());
    const unpricedModels = [...new Set(shown.filter(bucket => bucket.unpriced).map(bucket => bucket.model))];
    return { shown, totals, unpricedModels };
  }, [buckets, machine, cli, from]);
  const scanning = busy || report?.machines.some(item => item.state === "scanning");
  const reportMachines = useMemo(() => new Set((buckets ?? []).map(bucket => bucket.machine)), [buckets]);
  const reportClis = useMemo(() => USAGE_CLIS.filter(item => buckets?.some(bucket => bucket.cli === item)), [buckets]);
  const unreadable = (report?.machines ?? []).reduce((sum, item) => sum + (item.unreadable ?? 0), 0);
  // Status updates and background chat polls should never regroup or sort unmodified buckets.
  const tables = useMemo(() => shown.length ? <>
    <DailyChart buckets={shown} from={from} />
    <UsageTable title={t("usage.byModel")} rows={groupUsage(shown, bucket => bucket.model).map(row => ({ ...row, name: row.key }))} />
    {reportClis.length > 1 && !cli && <UsageTable title={t("usage.byCli")} rows={groupUsage(shown, bucket => bucket.cli).map(row => ({ ...row, name: CLI_INFO[row.key].label }))} />}
    {reportMachines.size > 1 && !machine && <UsageTable title={t("usage.byMachine")} rows={groupUsage(shown, bucket => bucket.machine).map(row => ({ ...row, name: machineName(row.key) }))} />}
    <UsageTable title={t("usage.byFolder")} rows={groupUsage(shown, bucket => `${bucket.machine}\0${bucket.cwd}`).map(row => {
      const [key, cwd] = row.key.split("\0");
      const several = reportMachines.size > 1 && !machine;
      return { ...row, name: several ? `${folderName(cwd)} · ${machineName(key)}` : folderName(cwd), detail: several ? `${machineName(key)}: ${cwd}` : cwd };
    })} />
    <UsageTable title={t("usage.bySession")} limit={15} rows={groupUsage(shown, bucket => `${bucket.session}\0${bucket.cwd}`).map(row => {
      const [session, cwd] = row.key.split("\0");
      return { ...row, name: `${folderName(cwd)} · ${session.slice(0, 8)}`, detail: `${cwd}\n${session}` };
    })} />
  </> : <p className="usage-empty">{t("usage.empty")}</p>,
    [shown, from, machine, cli, machines, reportMachines.size, reportClis.length, locale]);

  return <div className="usage-settings">
    <h3>{t("usage.tab")}</h3>
    <p>{t(demo ? "usage.demo" : "usage.intro")}</p>
    {!demo && <>
      <div className="usage-toolbar">
        <select aria-label={t("usage.rangeLabel")} value={range} onChange={event => pickRange(event.target.value as Range)}>
          {(["7", "30", "90", "all"] as const).map(item => <option key={item} value={item}>{t(item === "all" ? "usage.rangeAll" : `usage.range${item}`)}</option>)}
        </select>
        {reportMachines.size > 1 && <select aria-label={t("usage.machineLabel")} value={machine} onChange={event => setMachine(event.target.value)}>
          <option value="">{t("usage.allMachines")}</option>
          {[...reportMachines].map(key => <option key={key} value={key}>{machineName(key)}</option>)}
        </select>}
        {reportClis.length > 1 && <select aria-label={t("usage.cliLabel")} value={cli} onChange={event => setCli(event.target.value as UsageCli | "")}>
          <option value="">{t("usage.allClis")}</option>
          {reportClis.map(item => <option key={item} value={item}>{CLI_INFO[item].label}</option>)}
        </select>}
        <span className="spacer" />
        <button type="button" className="pref-action" disabled={!!scanning} onClick={() => refresh(true)}>
          <RefreshCw size={13} className={scanning ? "rotating" : undefined} />{scanning ? t("usage.scanning") : t("usage.refresh")}</button>
      </div>
      {error && <p className="form-error">{error}</p>}
      {!machines.length && <p>{t("usage.noMachines")}</p>}
      <div className="usage-tiles">
        <Tile label={t("usage.cost")} value={money(totals.cost)} />
        <Tile label={t("usage.tokens")} value={compact(totalTokens(totals))} detail={whole(totalTokens(totals))} />
        <Tile label={t("usage.requests")} value={whole(totals.requests)} />
        <Tile label={t("usage.cacheHit")} detail={t("usage.cacheHitDetail")}
          value={totals.cacheRead + totals.input + totals.cacheWrite ? `${Math.round(100 * totals.cacheRead / (totals.cacheRead + totals.input + totals.cacheWrite))}%` : "–"} />
      </div>
      {tables}
      {unreadable > 0 && <p className="usage-note"><TriangleAlert size={13} aria-hidden="true" />{t("usage.unreadableNote", { count: whole(unreadable) })}</p>}
      {unpricedModels.length > 0 && <p className="usage-note"><TriangleAlert size={13} aria-hidden="true" />
        {t("usage.unpricedNote", { count: whole(totals.unpriced), models: unpricedModels.join(", ") })}</p>}
      <ul className="usage-machines">
        {(report?.machines ?? []).filter(state => state.state !== "ok" || state.files).map(state => <li key={`${state.cli}:${state.machine}`} data-state={state.state}>
          <strong>{machineName(state.machine)} · {CLI_INFO[state.cli].label}</strong>
          <span>{state.state === "scanning" ? t("usage.machineScanning")
            : state.state === "error" ? t("usage.machineError", { detail: state.error ?? "" })
            : state.scannedAt ? t("usage.machineOk", { files: whole(state.files ?? 0), requests: whole(state.requests ?? 0), time: zonedPastTime(state.scannedAt / 1000, Date.now()) })
            : t("usage.machineNever")}</span>
        </li>)}
      </ul>
      {report && <p className="usage-note">{t("usage.prices", { source: "OpenRouter", date: report.pricesFetchedAt })}</p>}
    </>}
  </div>;
}

function Tile({ label, value, detail }: { label: string; value: string; detail?: string }) {
  return <div className="usage-tile" {...detail ? tip(label, detail) : {}}>
    <span>{label}</span>
    <strong>{value}</strong>
  </div>;
}

/** One bar per day (per month past four months), the cost; a day with tokens but no priced cost still shows its tokens on hover. */
function DailyChart({ buckets, from }: { buckets: UsageBucket[]; from: string }) {
  const days = groupUsage(buckets, bucket => localDay(bucket.hour));
  const first = from || days.map(day => day.key).sort()[0] || today();
  const span = Math.round((Date.parse(`${today()}T00:00:00Z`) - Date.parse(`${first}T00:00:00Z`)) / 86_400_000) + 1;
  const monthly = span > 120;
  const byKey = new Map(monthly ? groupUsage(buckets, bucket => localDay(bucket.hour).slice(0, 7)).map(row => [row.key, row.totals]) : days.map(row => [row.key, row.totals]));
  const keys: string[] = [];
  if (monthly) {
    for (let month = first.slice(0, 7); month <= today().slice(0, 7);) {
      keys.push(month);
      const [year, m] = month.split("-").map(Number);
      month = m === 12 ? `${year + 1}-01` : `${year}-${String(m + 1).padStart(2, "0")}`;
    }
  } else for (let day = first; day <= today(); day = shiftDay(day, 1)) keys.push(day);
  const max = Math.max(...keys.map(key => byKey.get(key)?.cost ?? 0), 0);
  const byTokens = max === 0;
  const value = (totals?: UsageTotals) => totals ? byTokens ? totalTokens(totals) : totals.cost : 0;
  const top = Math.max(...keys.map(key => value(byKey.get(key))), 0);
  return <section className="usage-chart-section">
    <h4>{t(byTokens ? "usage.dailyTokens" : "usage.daily")}<span>{byTokens ? compact(top) : money(top)}</span></h4>
    <div className="usage-chart" role="img" aria-label={t("usage.chartLabel")} data-bars={keys.length}>
      {keys.map(key => {
        const totals = byKey.get(key) ?? emptyTotals();
        return <div key={key} className="usage-bar-slot" {...tip(key, t("usage.barDetail", { cost: money(totals.cost), tokens: whole(totalTokens(totals)), requests: whole(totals.requests) }))}>
          <div className="usage-bar" style={{ height: top ? `${Math.max(value(totals) ? 2 : 0, 100 * value(totals) / top)}%` : 0 }} />
        </div>;
      })}
    </div>
    <div className="usage-chart-axis"><span>{keys[0]}</span><span>{keys.at(-1)}</span></div>
  </section>;
}

interface Row { key: string; name: string; detail?: string; totals: UsageTotals }
function UsageTable({ title, rows, limit }: { title: string; rows: Row[]; limit?: number }) {
  const shown = limit ? rows.slice(0, limit) : rows;
  return <section className="usage-table-section">
    <h4>{title}</h4>
    <table className="usage-table">
      <thead><tr>
        <th>{t("usage.colName")}</th><th>{t("usage.colRequests")}</th><th>{t("usage.colInput")}</th><th>{t("usage.colCacheWrite")}</th>
        <th>{t("usage.colCacheRead")}</th><th>{t("usage.colOutput")}</th><th>{t("usage.colCost")}</th>
      </tr></thead>
      <tbody>
        {shown.map(row => <tr key={row.key}>
          <td {...row.detail ? tip(row.name, row.detail) : {}}>{row.name}</td>
          <td>{whole(row.totals.requests)}</td>
          <td>{compact(row.totals.input)}</td>
          <td>{compact(row.totals.cacheWrite)}</td>
          <td>{compact(row.totals.cacheRead)}</td>
          <td>{compact(row.totals.output)}</td>
          <td {...row.totals.unpriced && !row.totals.cost ? tip(t("usage.unpriced")) : {}}>{row.totals.unpriced && !row.totals.cost ? "–" : money(row.totals.cost)}</td>
        </tr>)}
      </tbody>
    </table>
  </section>;
}
