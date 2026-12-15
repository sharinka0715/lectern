// Settings → Accounts: every Codex and Antigravity account Lectern knows, its latest usage and where that came from,
// and the machines it is signed in on (by account), or each machine's CLIs and their accounts (by machine). Switching
// and signing in anew open the switch dialog (AccountSwitchDialog.tsx); a saved sign-in can be removed from a machine.
import { useEffect, useState, type MouseEvent } from "react";
import { Check, Copy, Ellipsis, Info, LockKeyhole, LogIn, Plug, Plus, RefreshCw, Repeat2, Trash2, TriangleAlert, UsersRound } from "lucide-react";
import { t } from "../shared/i18n";
import { ACCOUNT_CLIS, NO_ACCOUNT_ROUTES, fullAccountName, shortAccountName, type AccountCli, type AccountRecord, type AccountsState } from "../shared/accounts";
import type { Workspace } from "../shared/types";
import type { ConnectionProfile } from "./desktop-state";
import { accountMachines, accountOf, machineCli, machineReachable, refreshMachines, setAccountsState, useAccounts, type AccountMachine } from "./accounts-state";
import { Avatar, CliMark, MachineIcon, SourceLine, UsageBlock, accountMeta, cliName, spaced } from "./account-parts";
import { routeText } from "./account-routes";
import { openAccountDialog, switchBlock } from "./AccountSwitchDialog";
import { confirmAction, copyWithToast, showContextMenu, type MenuEntry } from "./ContextMenu";
import { connectSshMachine, useMachineConnections } from "./ssh-machines";
import { zonedPastTime } from "./quota-time";

const VIEW_KEY = "lectern.accounts.view";
type View = "accounts" | "machines";
const icon = (Icon: typeof Check) => <Icon size={14} />;
const errorText = (error: unknown) => String(error instanceof Error ? error.message : error).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, "");

/** Pick a reachable machine, then open the sign-in dialog there. */
function signInSomewhere(event: MouseEvent, machines: AccountMachine[], cli: AccountCli, except: string[] = []) {
  showContextMenu(event, machines.filter(machine => !except.includes(machine.key)).map(machine => ({
    label: machine.name, icon: <MachineIcon local={machine.local} size={14} />, disabled: !machineReachable(machine), ...(!machineReachable(machine) && { hint: t("accounts.notConnected") }),
    onSelect: () => openAccountDialog({ machine, cli, mode: "login" }),
  })), t("accounts.pickMachine"));
}

export function AccountsSettings({ platform, demo, connections, workspaces }: { platform: string; demo?: boolean; connections: ConnectionProfile[]; workspaces: Workspace[] }) {
  const state = useAccounts();
  useMachineConnections();
  const machines = accountMachines(platform, connections, workspaces, state);
  const [view, setView] = useState<View>(() => localStorage.getItem(VIEW_KEY) === "machines" ? "machines" : "accounts");
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");
  const refresh = () => {
    if (demo) return;
    setRefreshing(true); setError("");
    void refreshMachines(machines).catch(cause => setError(t("accounts.checkFailed", { detail: errorText(cause) }))).finally(() => setRefreshing(false));
  };
  useEffect(refresh, []);
  const choose = (next: View) => { setView(next); localStorage.setItem(VIEW_KEY, next); };
  const empty = !state.accounts.length;
  return <div className="acct-settings" data-view={view}>
    <h3>{t("accounts.tab")}</h3>
    <p className="acct-intro">{t(demo ? "accounts.demo" : "accounts.intro")}</p>
    {!demo && <>
      <div className="acct-toolbar">
        {!empty && <div className="segmented acct-view-switch" role="radiogroup" aria-label={t("accounts.viewLabel")}>
          {(["accounts", "machines"] as const).map(item => <button key={item} type="button" role="radio" aria-checked={view === item}
            className={view === item ? "selected" : ""} onClick={() => choose(item)}>{t(item === "accounts" ? "accounts.viewAccounts" : "accounts.viewMachines")}</button>)}
        </div>}
        <span className="spacer" />
        <button type="button" className="pref-action acct-head-action" disabled={refreshing} onClick={refresh}>
          <RefreshCw size={13} className={refreshing ? "rotating" : undefined} />{refreshing ? t("accounts.refreshing") : t("accounts.recheck")}</button>
      </div>
      {error && <p className="form-error">{error}</p>}
      {empty ? <Empty machines={machines} /> : view === "accounts"
        ? ACCOUNT_CLIS.map(cli => <ByAccount key={cli} cli={cli} state={state} machines={machines} />)
        : machines.map(machine => <MachineCard key={machine.key} machine={machine} state={state} />)}
      <p className="acct-privacy"><LockKeyhole size={13} aria-hidden="true" />{t("accounts.privacy")}</p>
    </>}
  </div>;
}

function Empty({ machines }: { machines: AccountMachine[] }) {
  return <div className="acct-empty">
    <span className="acct-empty-icon" aria-hidden="true"><UsersRound size={22} /></span>
    <strong>{t("accounts.emptyTitle")}</strong>
    <p>{t("accounts.emptyText")}</p>
    <div className="acct-empty-actions">
      {ACCOUNT_CLIS.map(cli => <button key={cli} type="button" className="pref-action" onClick={event => signInSomewhere(event, machines, cli)}>
        <CliMark cli={cli} />{t("accounts.signInCli", { cli: cliName(cli) })}</button>)}
    </div>
    <p className="acct-empty-note">{t("accounts.emptyNote")}</p>
  </div>;
}

type Where = { machine: AccountMachine; state: "current" | "saved" | "expired" };
/** The machines the account is signed in on (in use there, or kept by Lectern). */
function placesOf(account: AccountRecord, state: AccountsState, machines: AccountMachine[]): Where[] {
  return machines.flatMap((machine): Where[] => {
    const entry = machineCli(state, machine.key, account.cli);
    if (!entry) return [];
    if (entry.current === account.key && entry.route !== "signed-out") return [{ machine, state: "current" as const }];
    if (entry.expired?.includes(account.key)) return [{ machine, state: "expired" as const }];
    return entry.saved.includes(account.key) ? [{ machine, state: "saved" as const }] : [];
  });
}

function ByAccount({ cli, state, machines }: { cli: AccountCli; state: AccountsState; machines: AccountMachine[] }) {
  const list = state.accounts.filter(account => account.cli === cli);
  const routed = machines.flatMap(machine => {
    const entry = machineCli(state, machine.key, cli);
    return entry && (entry.reason || NO_ACCOUNT_ROUTES.includes(entry.route)) ? [{ machine, text: routeText(entry, cli) }] : [];
  });
  const mac = cli === "agy" && state.machines.some(machine => machine.system === "Darwin");
  return <section className="acct-group" data-cli={cli}>
    <header className="acct-group-head">
      <CliMark cli={cli} size={16} /><h4>{cliName(cli)}</h4><span className="acct-count">{t("accounts.groupCount", { count: list.length })}</span>
      <span className="spacer" />
      <button type="button" className="pref-action acct-head-action" onClick={event => signInSomewhere(event, machines, cli)}><Plus size={14} />{t("accounts.signInNew")}</button>
    </header>
    {list.map(account => <AccountCard key={account.key} account={account} state={state} machines={machines} />)}
    {(routed.length > 0 || mac) && <ul className="acct-notes">
      {routed.map(item => <li key={item.machine.key}><Info size={13} aria-hidden="true" />{t("accounts.noteRoute", { machine: spaced(item.machine.name), cli: cliName(cli), reason: item.text })}</li>)}
      {mac && <li><Info size={13} aria-hidden="true" />{t("accounts.noteMac")}</li>}
    </ul>}
  </section>;
}

function AccountCard({ account, state, machines }: { account: AccountRecord; state: AccountsState; machines: AccountMachine[] }) {
  const meta = accountMeta(account), places = placesOf(account, state, machines);
  const nameOf = (key: string) => machines.find(machine => machine.key === key)?.name ?? key;
  return <article className="acct-card" data-account={account.email} data-cli={account.cli}>
    <div className="acct-card-head">
      <Avatar account={account} size="l" />
      <div className="acct-card-id"><strong>{account.email}</strong>{meta && <span>{meta}</span>}</div>
      <button type="button" className="icon-button" aria-label={t("accounts.menuMore", { name: fullAccountName(account) })}
        onClick={event => showContextMenu(event, [{ label: t("accounts.copyEmail"), icon: icon(Copy), onSelect: () => copyWithToast(account.email) }], fullAccountName(account))}>
        <Ellipsis size={16} /></button>
    </div>
    <div className="acct-card-usage"><UsageBlock usage={account.usage} /><SourceLine usage={account.usage} machineName={nameOf} /></div>
    <div className="acct-card-machines">
      <span className="acct-card-label">{t("accounts.signedInOn")}</span>
      {places.map(place => <MachineChip key={place.machine.key} account={account} where={place} />)}
      <button type="button" className="acct-chip acct-chip-add" onClick={event => signInSomewhere(event, machines, account.cli, places.map(place => place.machine.key))}>
        <Plus size={12} />{t("accounts.signInElsewhere")}</button>
    </div>
  </article>;
}

const STATE_TEXT = { current: "accounts.stateCurrent", saved: "accounts.stateSaved", expired: "accounts.stateExpired" } as const;
/** A machine of an account: in use there, kept there, or to be signed in again; its menu switches, signs in, removes. */
function MachineChip({ account, where }: { account: AccountRecord; where: Where }) {
  const { machine, state } = where, offline = !machineReachable(machine), name = spaced(machine.name);
  const off = offline ? { disabled: true, hint: t("accounts.notConnected") } : {};
  const remove = async () => {
    if (!await confirmAction({ title: t("accounts.removeConfirm", { machine: name, name: shortAccountName(account) }), message: t("accounts.removeConfirmText"),
      confirmLabel: t("accounts.remove"), danger: true })) return;
    try { setAccountsState(await window.desktop.forgetAccount(machine.endpoint, account.cli, account.key)); }
    catch (cause) { void confirmAction({ title: t("accounts.failError", { detail: errorText(cause) }), message: "", confirmLabel: t("accounts.close") }); }
  };
  const menu = (event: MouseEvent) => {
    const entries: MenuEntry[] = state === "current"
      ? [{ label: t("accounts.menuInUse", { machine: machine.name }), icon: icon(Check), disabled: true, onSelect() {} },
        { label: t("accounts.menuSwitchAway", { machine: name }), icon: icon(Repeat2), ...off, onSelect: () => openAccountDialog({ machine, cli: account.cli, mode: "switch" }) }]
      : [state === "saved"
        ? { label: t("accounts.menuSwitchHere", { machine: name }), icon: icon(Repeat2), ...off, onSelect: () => openAccountDialog({ machine, cli: account.cli, mode: "switch", target: account.key }) }
        : { label: t("accounts.menuSignInAgain", { machine: name }), icon: icon(LogIn), ...off, onSelect: () => openAccountDialog({ machine, cli: account.cli, mode: "login" }) },
        "separator",
        { label: t("accounts.menuRemoveHere", { machine: name }), icon: icon(Trash2), danger: true, ...off, onSelect: () => void remove() }];
    showContextMenu(event, entries, `${fullAccountName(account)} · ${machine.name}`);
  };
  return <button type="button" className="acct-chip" data-state={state} data-offline={offline || undefined} data-machine={machine.key} onClick={menu}
    aria-label={`${machine.name}: ${t(STATE_TEXT[state])}`}>
    <MachineIcon local={machine.local} size={12} />
    <span className="acct-chip-name">{machine.name}</span>
    <span className="acct-chip-state">{state === "expired" && <TriangleAlert size={11} />}{t(STATE_TEXT[state])}{offline ? ` · ${t("accounts.notConnected")}` : ""}</span>
  </button>;
}

function MachineCard({ machine, state }: { machine: AccountMachine; state: AccountsState }) {
  const offline = !machineReachable(machine), known = state.machines.find(entry => entry.key === machine.key);
  const seen = Math.max(0, ...ACCOUNT_CLIS.map(cli => known?.clis[cli]?.checkedAt ?? 0));
  return <article className="acct-machine" data-offline={offline || undefined} data-machine={machine.key}>
    <header className="acct-machine-head">
      <MachineIcon local={machine.local} size={15} /><strong>{machine.name}</strong>{known?.system && <span className="acct-machine-os">{known.system === "Darwin" ? "macOS" : known.system}</span>}
      {offline && <span className="acct-tag" data-tone="muted">{seen ? t("accounts.lastKnown", { time: zonedPastTime(seen / 1000, Date.now() / 1000) }) : t("accounts.notConnected")}</span>}
      <span className="spacer" />
      {offline && machine.endpoint.kind === "ssh" && <button type="button" className="pref-action acct-head-action"
        onClick={() => void connectSshMachine({ host: machine.endpoint.host!, ...(machine.endpoint.port && { port: machine.endpoint.port }) }, machine.name)}>
        <Plug size={13} />{t("accounts.connect")}</button>}
    </header>
    {ACCOUNT_CLIS.map(cli => {
      const entry = machineCli(state, machine.key, cli), current = entry?.route === "account" || entry?.route === "unverified" ? accountOf(state, entry.current) : undefined;
      const blocked = switchBlock(entry, cli), expired = entry?.expired?.length ?? 0, others = entry?.saved.length ?? 0;
      return <div key={cli} className="acct-machine-row" data-cli={cli}>
        <span className="acct-machine-cli"><CliMark cli={cli} />{cliName(cli)}</span>
        {current ? <span className="acct-machine-account"><Avatar account={current} size="s" />
          <span><strong>{fullAccountName(current)}</strong>
            <small>{blocked ?? (others ? `${t("accounts.otherSaved", { count: others })}${expired ? t("accounts.otherExpired", { count: expired }) : ""}` : t("accounts.noneSaved"))}</small></span></span>
          : <span className="acct-machine-note">{!entry ? t("accounts.neverChecked") : blocked ?? routeText(entry, cli)}</span>}
        <span className="acct-machine-usage">{current && !blocked && <UsageBlock usage={current.usage} bare />}</span>
        {!blocked && entry && entry.route !== "missing" && <button type="button" className="pref-action acct-row-action" disabled={offline}
          onClick={() => openAccountDialog({ machine, cli, mode: current || others ? "switch" : "login" })}>
          {current || others ? t("accounts.switchShort") : t("accounts.signInShort")}</button>}
      </div>;
    })}
  </article>;
}
