// The account switch dialog (shared/accounts.ts): choose an account kept on the machine, close Lectern's conversations
// of the CLI there, check for other processes of it (a red button forces past them), the Mac keychain notice, the switch
// itself step by step, the result and "resume these N conversations". Signing in to a new account goes the same way up
// to the switch, which instead moves the current sign-in away: the user then signs in from a terminal on the machine
// and clicks Check. Opened from Settings → Accounts and from a new chat's account row (openAccountDialog).
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { AppWindow, Blocks, CheckCircle2, ChevronRight, Copy, Cpu, KeyRound, Plus, RefreshCw, RotateCcw, SquareTerminal, TriangleAlert, Unplug, X } from "lucide-react";
import { t, type MessageKey } from "../shared/i18n";
import {
  accountKey, fullAccountName, shortAccountName, usageLeft, type AccountCli, type AccountConversation, type AccountLoginCheck, type AccountProcess,
  type AccountProcessKind, type AccountRecord, type AccountStep, type AccountSwitchResult, type MachineCliAccounts,
} from "../shared/accounts";
import { accountOf, accountsState, machineCli, machineNameOf, setAccountsState, useAccounts, type AccountMachine } from "./accounts-state";
import { Avatar, CliMark, MachineIcon, SourceLine, Steps, Transfer, UsageBlock, accountMeta, cliName, planName, spaced, type StepState } from "./account-parts";
import { reasonText, routeText } from "./account-routes";
import { copyWithToast } from "./ContextMenu";
import { zonedPastTime } from "./quota-time";
import "./accounts.css";

export interface AccountDialogRequest { machine: AccountMachine; cli: AccountCli; mode: "switch" | "login"; target?: string }
let request: (AccountDialogRequest & { id: number }) | undefined;
let sequence = 0;
const listeners = new Set<() => void>();
const changed = () => listeners.forEach(listener => listener());
/** Open the dialog for the machine's CLI (one at a time: a new request replaces the one shown). */
export function openAccountDialog(next: AccountDialogRequest) { request = { ...next, id: ++sequence }; changed(); }
function closeAccountDialog() { request = undefined; changed(); }
export function AccountDialogHost() {
  const current = useSyncExternalStore(listener => { listeners.add(listener); return () => { listeners.delete(listener); }; }, () => request);
  return current ? <AccountDialog key={current.id} {...current} /> : null;
}

type Phase = "pick" | "lectern" | "closing" | "scanning" | "found" | "mac" | "switching" | "done" | "failed" | "lost" | "login" | "login-done" | "login-cancel";
type CloseState = { state: "pending" | "closing" | "closed" | "failed"; error?: string };
const errorText = (error: unknown) => String(error instanceof Error ? error.message : error).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, "");
const operation = () => crypto.randomUUID().replace(/-/g, "").slice(0, 24);

/** Whether the machine's CLI can be switched at all, and why not. */
export function switchBlock(entry: MachineCliAccounts | undefined, cli: AccountCli): string | undefined {
  if (!entry) return undefined;
  if (entry.reason) return routeText(entry, cli);
  if (entry.route === "account" || entry.route === "signed-out" || (entry.route === "unverified" && entry.current)) return undefined;
  return entry.route === "unknown" || entry.route === "missing" ? undefined : routeText(entry, cli);
}

function AccountDialog({ machine, cli, mode: firstMode, target: firstTarget }: AccountDialogRequest) {
  const state = useAccounts();
  const entry = machineCli(state, machine.key, cli);
  const [mode, setMode] = useState(firstMode);
  const [phase, setPhase] = useState<Phase>(() => entry?.pending?.kind === "switch" ? "lost" : entry?.pending?.kind === "login" ? "login" : "pick");
  const [checking, setChecking] = useState(true);
  const [target, setTarget] = useState(firstTarget);
  /** The account in use when the dialog opened (the switch's "now"); a pending sign-in's earlier account. */
  const [fromKey, setFromKey] = useState(() => entry?.pending?.from ?? entry?.current);
  const [conversations, setConversations] = useState<AccountConversation[]>([]);
  const [closing, setClosing] = useState<Record<string, CloseState>>({});
  const [closed, setClosed] = useState<{ workspaceId: string; sessionId: string }[]>([]);
  const [processes, setProcesses] = useState<AccountProcess[]>([]);
  const [steps, setSteps] = useState<Partial<Record<AccountStep, { state: StepState; detail?: string }>>>({});
  const [result, setResult] = useState<AccountSwitchResult>();
  const [check, setCheck] = useState<AccountLoginCheck & { busy?: boolean }>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const op = useRef(operation());
  // The machine's CLI as it is now (the dialog opens on the last known state, then reads it again).
  useEffect(() => {
    let live = true;
    void window.desktop.refreshAccounts([machine.endpoint], [cli]).then(next => {
      if (!live) return;
      setAccountsState(next);
      const now = machineCli(next, machine.key, cli);
      if (now?.pending?.kind === "switch") setPhase(current => current === "pick" ? "lost" : current);
      if (now?.pending?.kind === "login") { setPhase(current => current === "pick" ? "login" : current); setFromKey(key => key ?? now.pending?.from); }
      else if (!fromKey) setFromKey(now?.current);
    }, cause => { if (live) setError(errorText(cause)); }).finally(() => { if (live) setChecking(false); });
    return () => { live = false; };
  }, []);
  useEffect(() => window.desktop.onAccountsProgress(update => {
    if (update.op === op.current) setSteps(current => ({ ...current, [update.step]: { state: update.state === "running" ? "running" : update.state, ...(update.detail && { detail: update.detail }) } }));
  }), []);
  const from = accountOf(state, fromKey), to = accountOf(state, target);
  const machineName = (key: string) => key === machine.key ? machine.name : machineNameOf(key);
  /** The saved account with the most quota left (the suggested target). */
  const bestKey = useMemo(() => {
    const choices = (entry?.saved ?? []).filter(key => !entry?.expired?.includes(key)).flatMap(key => accountOf(state, key) ?? []);
    return choices.sort((a, b) => usageLeft(b.usage) - usageLeft(a.usage))[0]?.key;
  }, [entry, state]);
  useEffect(() => { if (!target && bestKey && phase === "pick") setTarget(bestKey); }, [bestKey, target, phase]);
  const running = phase === "switching" || phase === "closing" || busy;
  const close = () => { if (!running) closeAccountDialog(); };
  const fail = (cause: unknown) => { setError(errorText(cause)); setBusy(false); };

  /** After the choice: Lectern's own conversations first. */
  async function start(nextMode = mode) {
    setMode(nextMode); setError(""); setBusy(true);
    try {
      const list = await window.desktop.accountConversations(machine.endpoint, cli);
      setConversations(list); setBusy(false);
      if (list.length) setPhase("lectern"); else await scan(nextMode);
    } catch (cause) { fail(cause); }
  }
  async function closeAll() {
    setPhase("closing"); setError("");
    let failed = false;
    for (const conversation of conversations) {
      const id = conversation.paneId;
      if (closing[id]?.state === "closed") continue;
      setClosing(current => ({ ...current, [id]: { state: "closing" } }));
      try {
        const resume = await window.desktop.closeAccountConversation(conversation);
        setClosed(current => [...current, resume]);
        setClosing(current => ({ ...current, [id]: { state: "closed" } }));
      } catch (cause) { failed = true; setClosing(current => ({ ...current, [id]: { state: "failed", error: errorText(cause) } })); }
    }
    if (!failed) await scan(mode); else setPhase("lectern");
  }
  /** Other programs of the CLI on the machine: none goes on at once; some wait for the user (or the red button). */
  async function scan(nextMode = mode) {
    setPhase("scanning"); setError("");
    try {
      const found = await window.desktop.scanAccountProcesses(machine.endpoint, cli);
      setProcesses(found);
      if (found.length) setPhase("found"); else afterScan(nextMode);
    } catch (cause) { setError(t("accounts.scanFailed", { detail: errorText(cause) })); setPhase("found"); }
  }
  /** This Mac's keychain notice when the sign-in is (also) there, else the switch. */
  function afterScan(nextMode = mode) {
    if (machine.local && machineCli(accountsState(), machine.key, cli)?.keychain) setPhase("mac"); else void run(nextMode);
  }
  async function run(nextMode = mode) {
    setPhase("switching"); setSteps({}); setError(""); setResult(undefined);
    op.current = operation();
    try {
      const outcome = nextMode === "login" ? await window.desktop.beginAccountLogin(op.current, machine.endpoint, cli)
        : await window.desktop.switchAccount(op.current, machine.endpoint, cli, target!);
      setResult(outcome);
      setPhase(outcome.ok ? nextMode === "login" ? "login" : "done" : outcome.reason === "lost" ? "lost" : "failed");
    } catch (cause) { setError(errorText(cause)); setPhase("failed"); }
  }
  async function recover() {
    setBusy(true); setError("");
    op.current = operation();
    try {
      const outcome = await window.desktop.recoverAccountSwitch(op.current, machine.endpoint, cli);
      setResult(outcome);
      if (outcome.ok) { if (outcome.identity) setTarget(accountKey(outcome.identity)); setPhase("done"); }
      else setPhase(outcome.reason === "lost" ? "lost" : "failed");
    } catch (cause) { setError(errorText(cause)); }
    setBusy(false);
  }
  async function checkLogin() {
    setCheck(current => ({ ...(current ?? { state: "signed-out" }), busy: true }));
    try {
      const outcome = await window.desktop.checkAccountLogin(machine.endpoint, cli);
      setCheck(outcome);
      if (outcome.state === "signed-in") { setTarget(accountKey(outcome.identity)); setPhase("login-done"); }
    } catch (cause) { setCheck({ state: "error", detail: errorText(cause) }); }
  }
  /** Give the new sign-in up: when the user signed in meanwhile, ask what becomes of it first. */
  async function cancelLogin(keep?: boolean) {
    setBusy(true); setError("");
    try {
      if (keep === undefined) {
        const now = machineCli(await window.desktop.refreshAccounts([machine.endpoint], [cli]).then(next => { setAccountsState(next); return next; }), machine.key, cli);
        if (now?.route === "account" && now.current && now.current !== fromKey) { setBusy(false); setPhase("login-cancel"); return; }
      }
      op.current = operation();
      const outcome = await window.desktop.cancelAccountLogin(op.current, machine.endpoint, cli, keep === true);
      setBusy(false);
      if (outcome.ok) closeAccountDialog(); else { setResult(outcome); setPhase("failed"); }
    } catch (cause) { fail(cause); }
  }
  const [resume, setResume] = useState<{ busy?: boolean; done?: number; failed?: string[] }>();
  /** The conversations closed for the switch, resumed (now with the new account), only when the user asks. */
  async function resumeAll() {
    setResume({ busy: true });
    const failed: string[] = [];
    let done = 0;
    for (const item of closed) {
      try { await window.desktop.resumeSession(item.workspaceId, item.sessionId, operation()); done++; }
      catch (cause) { failed.push(errorText(cause)); }
    }
    setResume({ done, failed });
  }

  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const element = dialog.current!;
    if (!element.open) element.showModal();
    element.focus();
    return () => element.close();
  }, []);
  const name = (account?: AccountRecord) => account ? shortAccountName(account) : t("accounts.transferNew");
  const words = { cli: cliName(cli), machine: spaced(machine.name) };
  const title = phase === "done" ? t("accounts.titleDone", { name: name(to) }) : phase === "found" ? t("accounts.titleFound", words)
    : phase === "mac" ? t(cli === "agy" ? "accounts.titleMac" : "accounts.titleMacCodex")
    : phase === "login" ? t("accounts.titleLogin", words) : phase === "login-cancel" ? t("accounts.titleLoginCancel", words)
    : phase === "switching" && mode === "login" ? t("accounts.titleLoginStash") : t(TITLES[phase]);
  const body = bodyFor(phase);
  return <dialog ref={dialog} tabIndex={-1} className="modal acct-dialog" data-phase={phase} data-mode={mode} aria-labelledby="acct-dialog-title"
    onCancel={event => { event.preventDefault(); close(); }}>
    <div className="modal-header">
      <div>
        <span className="eyebrow acct-eyebrow"><CliMark cli={cli} size={12} />{cliName(cli)}<span aria-hidden="true">·</span>
          <MachineIcon local={machine.local} size={12} />{machine.name}</span>
        <h2 id="acct-dialog-title">{title}</h2>
      </div>
      <button type="button" className="icon-button" aria-label={t("accounts.close")} onClick={close} disabled={running}><X size={15} /></button>
    </div>
    {body.content}
    {error && <p className="form-error acct-error" role="alert">{error}</p>}
    <div className="modal-footer">{body.footer}</div>
  </dialog>;

  function bodyFor(current: Phase): Body {
    switch (current) {
      case "pick": return pickBody();
      case "lectern": case "closing": return lecternBody(current === "closing");
      case "scanning": return { content: <><Transfer from={from} to={to} newAccount={mode === "login"} /><Steps steps={[
        { key: "closed", text: t(conversations.length ? "accounts.scanClosed" : "accounts.scanNone"), state: "done" },
        { key: "scan", text: t("accounts.scanStep", words), detail: t("accounts.scanDetail"), state: "running" }]} /></>,
        footer: <><Spacer /><button type="button" className="secondary-button" onClick={close}>{t("accounts.cancel")}</button></> };
      case "found": return foundBody();
      case "mac": return macBody();
      case "switching": return { content: <><Transfer from={from} to={to} newAccount={mode === "login"} /><Steps steps={stepRows()} />
        <p className="acct-footnote">{t("accounts.switchingNote", words)}</p></>,
        footer: <><Spacer /><button type="button" className="secondary-button" disabled>{t("accounts.cancel")}</button></> };
      case "done": return doneBody();
      case "failed": return failedBody();
      case "lost": return lostBody();
      case "login": return loginBody();
      case "login-cancel": return loginCancelBody();
      case "login-done": return loginDoneBody();
    }
  }

  function pickBody(): Body {
    const blocked = switchBlock(entry, cli);
    const rows = [...entry?.current ? [entry.current] : [], ...entry?.saved ?? []].flatMap(key => accountOf(state, key) ?? []);
    const chosen = target && entry?.saved.includes(target) && !entry.expired?.includes(target) ? target : undefined;
    return {
      content: blocked ? <div className="acct-callout" data-tone="warn"><TriangleAlert size={15} aria-hidden="true" /><p>{blocked}</p></div> : <>
        <p className="modal-description">{t("accounts.pickHelp", words)}</p>
        {checking && !entry ? <p className="acct-text acct-checking" role="status">{t("accounts.checking")}</p> :
        <div className="acct-pick" role="radiogroup" aria-label={t("accounts.pickLabel")}>
          {rows.map(account => <PickRow key={account.key} account={account} current={account.key === entry?.current}
            chosen={account.key === chosen} best={account.key === bestKey} expired={!!entry?.expired?.includes(account.key)}
            machineName={machineName} onChoose={() => setTarget(account.key)} onSignIn={() => void start("login")} />)}
          <button type="button" className="acct-pick-row acct-pick-new" disabled={checking || busy} onClick={() => void start("login")}>
            <span className="acct-pick-plus" aria-hidden="true"><Plus size={15} /></span>
            <span className="acct-pick-text"><span className="acct-pick-name">{t("accounts.newAccount")}</span>
              <span className="acct-pick-meta">{t("accounts.newAccountMeta", words)}</span></span>
            <ChevronRight size={15} aria-hidden="true" />
          </button>
        </div>}
        {!checking && !entry?.saved.length && <p className="acct-footnote">{t("accounts.pickNone", words)}</p>}
        <p className="acct-footnote">{t("accounts.pickFootnote", words)}</p>
      </>,
      footer: <><Spacer /><button type="button" className="secondary-button" onClick={close}>{t("accounts.cancel")}</button>
        {!blocked && <button type="button" className="primary-button" disabled={!chosen || checking || busy}
          onClick={() => void start("switch")}>{chosen ? t("accounts.switchTo", { name: name(accountOf(state, chosen)) }) : t("accounts.titlePick")}</button>}</>,
    };
  }

  function lecternBody(closingNow: boolean): Body {
    const failed = conversations.some(item => closing[item.paneId]?.state === "failed");
    const replying = conversations.find(item => item.activity === "working" && closing[item.paneId]?.state !== "closed");
    const done = conversations.filter(item => closing[item.paneId]?.state === "closed").length;
    return {
      content: <>
        <Transfer from={from} to={to} newAccount={mode === "login"} />
        <p className="acct-text">{t(closingNow ? "accounts.closingText" : "accounts.lecternText", { ...words, count: conversations.length })}</p>
        <ul className="acct-list">{conversations.map(item => <ConversationRow key={item.paneId} conversation={item} close={closing[item.paneId]} />)}</ul>
        {!closingNow && replying && <div className="acct-callout" data-tone="warn"><TriangleAlert size={15} aria-hidden="true" />
          <p>{t("accounts.replyingWarn", { title: replying.title || replying.folder })}</p></div>}
      </>,
      footer: closingNow ? <div className="acct-progress" role="status"><span>{t("accounts.closedCount", { done, count: conversations.length })}</span>
        <span className="progress" role="progressbar" aria-valuenow={done} aria-valuemax={conversations.length}>
          <i style={{ width: `${conversations.length ? done / conversations.length * 100 : 0}%` }} /></span></div>
        : <><button type="button" className="secondary-button" onClick={() => { setPhase("pick"); setMode("switch"); }}>{t("accounts.back")}</button><Spacer />
          <button type="button" className="secondary-button" onClick={close}>{t("accounts.cancel")}</button>
          <button type="button" className="primary-button" onClick={() => void closeAll()}>
            {failed ? t("accounts.retry") : t("accounts.closeAndContinue", { count: conversations.length - done })}</button></>,
    };
  }

  function foundBody(): Body {
    return {
      content: <>
        <Transfer from={from} to={to} newAccount={mode === "login"} />
        {processes.length > 0 && <>
          <p className="acct-text">{t("accounts.foundText", { name: from ? shortAccountName(from) : cliName(cli) })}</p>
          <ul className="acct-procs">{processes.map(item => <ProcessRow key={item.pid} cli={cli} process={item} />)}</ul>
        </>}
        <div className="acct-risk" role="note">
          <TriangleAlert size={16} aria-hidden="true" />
          <div><strong>{t("accounts.riskTitle")}</strong><p>{t("accounts.riskText")}</p></div>
        </div>
      </>,
      footer: <><button type="button" className="secondary-button" onClick={() => { setPhase("pick"); setMode("switch"); }}>{t("accounts.back")}</button><Spacer />
        <button type="button" className="secondary-button" onClick={() => void scan()}><RefreshCw size={14} />{t("accounts.recheck")}</button>
        <button type="button" className="danger-button" onClick={() => afterScan()}>{t(mode === "login" ? "accounts.forceLogin" : "accounts.force")}</button></>,
    };
  }

  function macBody(): Body {
    const granted = state.keychainGranted.includes(machine.key), item = cli === "agy" ? "gemini" : "Codex Auth";
    return {
      content: <>
        <Transfer from={from} to={to} newAccount={mode === "login"} />
        <p className="acct-text">{cli === "codex" ? t("accounts.macCodexText") : mode === "login" ? t("accounts.macLoginText") : t("accounts.macText", { email: to?.email ?? "" })}</p>
        <div className="acct-callout" data-tone="info"><KeyRound size={16} aria-hidden="true" />
          {granted ? <p>{t("accounts.macGranted")}</p> : <div><strong>{t("accounts.macPromptTitle")}</strong>
            <p>{t("accounts.macPromptText", { item })}</p><p className="acct-muted">{t("accounts.macPromptNote")}</p></div>}
        </div>
      </>,
      footer: <><button type="button" className="secondary-button" onClick={() => { setPhase("pick"); setMode("switch"); }}>{t("accounts.back")}</button><Spacer />
        <button type="button" className="secondary-button" onClick={close}>{t("accounts.cancel")}</button>
        <button type="button" className="primary-button" onClick={() => void run()}>{t("accounts.continueSwitch")}</button></>,
    };
  }

  function stepRows(): { key: string; text: ReactNode; state: StepState }[] {
    const of = (key: AccountStep): StepState => steps[key]?.state ?? "pending";
    const rows: { key: AccountStep; text: string }[] = mode === "login"
      ? [{ key: "usage", text: from ? t("accounts.stepUsage", { name: name(from) }) : t("accounts.stepUsageNone", words) },
        { key: "stash", text: t("accounts.stepSignOut", words) }]
      : [{ key: "usage", text: from ? t("accounts.stepUsage", { name: name(from) }) : t("accounts.stepUsageNone", words) },
        ...from ? [{ key: "stash" as const, text: t("accounts.stepStash", { ...words, name: name(from) }) }] : [],
        { key: "place", text: t("accounts.stepPlace", { name: name(to) }) }, { key: "verify", text: t("accounts.stepVerify", words) },
        ...steps.restore ? [{ key: "restore" as const, text: t("accounts.stepRestore", { name: from ? name(from) : t("accounts.transferNone") }) }] : []];
    return rows.map(row => ({ key: row.key, text: row.text, state: of(row.key) }));
  }
  function resumeRow() {
  const resumed = resume?.done, resumeFailures = resume?.failed ?? [];
  return closed.length > 0 && <div className="acct-resume" data-resume={resumed !== undefined ? "done" : resume?.busy ? "busy" : "ready"}>
    <span>{resumed !== undefined ? [t("accounts.resumed", { count: resumed }), ...resumeFailures.length ? [t("accounts.resumeFailed", { count: resumeFailures.length, reason: resumeFailures[0]! })] : []].join(" ")
      : t("accounts.resumeText", { count: closed.length })}</span>
    {resumed === undefined && <button type="button" className="secondary-button acct-small-button" disabled={resume?.busy} onClick={() => void resumeAll()}>
      {resume?.busy ? t("accounts.resuming") : t("accounts.resumeButton", { count: closed.length })}</button>}
  </div>;
  }
  function doneButton() { return <button type="button" className="primary-button" onClick={() => closeAccountDialog()}>{t("accounts.done")}</button>; }

  function doneBody(): Body {
    const leftUsage = from?.usage;
    return {
      content: <>
        <div className="acct-result" data-tone="success"><CheckCircle2 size={22} aria-hidden="true" /><div>
          <strong>{t("accounts.doneNow", { cli: cliName(cli), email: to?.email ?? "" })}</strong>
          {to && <p>{t("accounts.doneChecked", { cli: cliName(cli), full: [fullAccountName(to), planName(to.plan)].filter(Boolean).join(" · ") })}</p>}
        </div></div>
        <section className="acct-section"><h4>{t("accounts.usageOf")}</h4><UsageBlock usage={to?.usage} /><SourceLine usage={to?.usage} machineName={machineName} /></section>
        {from && from.key !== to?.key && <section className="acct-section"><h4>{t("accounts.doneLeft", { name: name(from) })}</h4><UsageBlock usage={leftUsage} bare /></section>}
        {resumeRow()}
      </>,
      footer: <><Spacer />{doneButton()}</>,
    };
  }

  function failedBody(): Body {
    const outcome = result, reason = outcome?.reason;
    const why = reason === "rejected" ? t("accounts.failRejected", { name: name(to), cli: cliName(cli) })
      : reason === "mismatch" && outcome?.identity ? t("accounts.failMismatch", { cli: cliName(cli), other: fullAccountName(outcome.identity), name: name(to) })
      : reason === "missing-slot" ? t("accounts.failMissing", { ...words, name: name(to) })
      : reason === "unsupported" ? t("accounts.failUnsupported", { reason: reasonText(outcome?.detail ?? "other", cli) })
      : t("accounts.failError", { detail: outcome?.detail ?? error ?? "" });
    return {
      content: <>
        <Transfer from={from} to={to} newAccount={mode === "login"} />
        {Object.keys(steps).length > 0 && <Steps steps={stepRows()} />}
        {outcome?.restored === true && <div className="acct-result" data-tone="restored"><RotateCcw size={18} aria-hidden="true" /><div>
          <strong>{t("accounts.restoredTitle")}</strong>
          <p>{from ? t("accounts.restoredText", { ...words, full: fullAccountName(from) }) : t("accounts.restoredNone", words)}</p></div></div>}
        {outcome?.restored === false && <div className="acct-callout" data-tone="warn"><TriangleAlert size={15} aria-hidden="true" /><div>
          <strong>{t("accounts.notRestoredTitle")}</strong><p>{t("accounts.notRestoredText", words)}</p></div></div>}
        <p className="acct-text acct-why">{why}</p>
        {resumeRow()}
      </>,
      footer: <><Spacer /><button type="button" className="secondary-button" onClick={() => closeAccountDialog()}>{t("accounts.close")}</button>
        {outcome?.restored === false && <button type="button" className="secondary-button" disabled={busy} onClick={() => void recover()}><RefreshCw size={14} />{t("accounts.recheck")}</button>}
        {reason === "rejected" && to && <button type="button" className="primary-button" onClick={() => { setMode("login"); void run("login"); }}>{t("accounts.signInAgain", { name: name(to) })}</button>}</>,
    };
  }

  function lostBody(): Body {
    return {
      content: <>
        <Transfer from={from} to={to} newAccount={mode === "login"} />
        {Object.keys(steps).length > 0 && <Steps steps={stepRows()} />}
        <div className="acct-callout" data-tone="warn"><Unplug size={16} aria-hidden="true" /><div>
          <strong>{t("accounts.lostTitle", words)}</strong><p>{t("accounts.lostText", words)}</p></div></div>
      </>,
      footer: <><Spacer /><button type="button" className="secondary-button" onClick={() => closeAccountDialog()}>{t("accounts.close")}</button>
        <button type="button" className="primary-button" disabled={busy} onClick={() => void recover()}><RefreshCw size={14} />{t("accounts.recheck")}</button></>,
    };
  }

  function loginBody(): Body {
    const command = cli === "codex" ? "codex login" : "agy login";
    const message = check?.busy ? undefined : check?.state === "signed-out" && check !== undefined ? t("accounts.stillSignedOut", words)
      : check?.state === "no-account" ? t("accounts.loginNoAccount", { cli: cliName(cli), route: routeText({ route: check.route }, cli) })
      : check?.state === "error" ? t("accounts.loginError", { detail: check.detail }) : undefined;
    return {
      content: <>
        <p className="modal-description">{t("accounts.loginText", { ...words, from: from ? t("accounts.loginFromKept", { name: name(from) }) : "" })}</p>
        <ol className="acct-login">
          <li><span className="acct-login-num">1</span><div><span>{t("accounts.loginRun", words)}</span>
            <div className="acct-copy-field" data-command=""><code>{command}</code>
              <button type="button" className="icon-button" aria-label={t("menu.copy")} onClick={() => void copyWithToast(command)}><Copy size={14} /></button></div>
            <small>{t(cli === "codex" ? "accounts.loginHintCodex" : "accounts.loginHintAgy")}</small></div></li>
          <li><span className="acct-login-num">2</span><div><span>{t("accounts.loginStepCheck")}</span></div></li>
        </ol>
        {machine.local && cli === "agy" && entry?.keychain && <p className="acct-footnote">{t("accounts.macLoginText")}</p>}
        {message && <p className="acct-text acct-login-message" role="status">{message}</p>}
      </>,
      footer: <><button type="button" className="secondary-button" disabled={busy || check?.busy} onClick={() => void cancelLogin()}>
        {from ? t("accounts.loginCancel", { name: name(from) }) : t("accounts.loginCancelPlain")}</button><Spacer />
        <button type="button" className="primary-button" disabled={busy || check?.busy} onClick={() => void checkLogin()}>
          {check?.busy ? t("accounts.checking") : t("accounts.check")}</button></>,
    };
  }

  function loginCancelBody(): Body {
    const now = accountOf(state, entry?.current);
    return {
      content: <p className="acct-text">{t("accounts.loginCancelText", { ...words, full: now ? fullAccountName(now) : "", name: name(from) })}</p>,
      footer: <><button type="button" className="secondary-button" disabled={busy} onClick={() => { setPhase("login"); void checkLogin(); }}>{t("accounts.loginUseIt")}</button><Spacer />
        <button type="button" className="secondary-button" disabled={busy} onClick={() => void cancelLogin(false)}>{t("accounts.loginDiscard")}</button>
        <button type="button" className="primary-button" disabled={busy} onClick={() => void cancelLogin(true)}>{t("accounts.loginKeep")}</button></>,
    };
  }

  function loginDoneBody(): Body {
    const signedIn = check?.state === "signed-in" ? check : undefined, account = to;
    const full = signedIn ? fullAccountName(signedIn.identity) : account ? fullAccountName(account) : "";
    return {
      content: <>
        <div className="acct-result" data-tone="success"><CheckCircle2 size={22} aria-hidden="true" /><div>
          <strong>{signedIn?.same ? t("accounts.loginSame", { ...words, full }) : signedIn?.known ? t("accounts.titleLoginDone") : t("accounts.loginNew", { full })}</strong>
          {signedIn?.known && !signedIn.same && <p>{t("accounts.loginKnown", { ...words, full })}</p>}
        </div></div>
        <section className="acct-section"><h4>{t("accounts.usageOf")}</h4><UsageBlock usage={account?.usage} /><SourceLine usage={account?.usage} machineName={machineName} /></section>
        <p className="acct-footnote">{t("accounts.loginInUse", words)}</p>
        {resumeRow()}
      </>,
      footer: <><Spacer />{doneButton()}</>,
    };
  }
}

type Body = { content: ReactNode; footer: ReactNode };
const Spacer = () => <div className="spacer" />;
const TITLES: Record<Phase, MessageKey> = {
  pick: "accounts.titlePick", lectern: "accounts.titleLectern", closing: "accounts.titleClosing", scanning: "accounts.titleScanning",
  found: "accounts.titleFound", mac: "accounts.titleMac", switching: "accounts.titleSwitching", done: "accounts.titleDone", failed: "accounts.titleFailed",
  lost: "accounts.titleLost", login: "accounts.titleLogin", "login-done": "accounts.titleLoginDone", "login-cancel": "accounts.titleLoginCancel",
};

function PickRow({ account, current, chosen, best, expired, machineName, onChoose, onSignIn }: {
  account: AccountRecord; current: boolean; chosen: boolean; best: boolean; expired: boolean; machineName: (key: string) => string; onChoose(): void; onSignIn(): void;
}) {
  const meta = accountMeta(account);
  return <label className="acct-pick-row" data-account={account.email} data-current={current || undefined} data-chosen={chosen || undefined} data-expired={expired || undefined}>
    <input type="radio" name="acct-pick" className="acct-radio" checked={chosen} disabled={current || expired} onChange={onChoose} />
    <Avatar account={account} />
    <span className="acct-pick-text">
      <span className="acct-pick-name">
        <span>{account.email}</span>
        {current && <span className="acct-tag" data-tone="current">{t("accounts.tagCurrent")}</span>}
        {best && !current && <span className="acct-tag" data-tone="best">{t("accounts.tagBest")}</span>}
      </span>
      {meta && <span className="acct-pick-meta">{meta}</span>}
      {expired ? <span className="acct-pick-warn"><TriangleAlert size={12} />{t("accounts.pickExpired")}</span>
        : <><UsageBlock usage={account.usage} bare /><SourceLine usage={account.usage} machineName={machineName} short /></>}
    </span>
    {expired && <button type="button" className="secondary-button acct-small-button" onClick={event => { event.preventDefault(); onSignIn(); }}>{t("accounts.signInAgainShort")}</button>}
  </label>;
}

const ACTIVITY: Record<AccountConversation["activity"], MessageKey> = {
  working: "accounts.activityWorking", waiting: "accounts.activityWaiting", idle: "accounts.activityIdle", unknown: "accounts.activityUnknown",
};
const CLOSE: Record<CloseState["state"], MessageKey> = { pending: "accounts.closePending", closing: "accounts.closeClosing", closed: "accounts.closeClosed", failed: "accounts.closeFailed" };
function ConversationRow({ conversation, close }: { conversation: AccountConversation; close?: CloseState }) {
  const activity = conversation.background && conversation.activity !== "working" ? "background" : conversation.activity;
  return <li className="acct-list-row" data-close={close?.state}>
    <span className="acct-dot" data-activity={activity} aria-hidden="true" />
    <span className="acct-list-text">
      <span className="acct-list-title">{conversation.title || conversation.sessionId.slice(0, 8)}</span>
      <span className="acct-list-meta"><span>{conversation.folder}</span>
        <span data-activity={activity}>{t(activity === "background" ? "accounts.activityBackground" : ACTIVITY[conversation.activity])}</span></span>
      {close?.error && <span className="acct-list-error">{close.error}</span>}
    </span>
    {close && <span className="acct-list-side" data-close={close.state}>{t(CLOSE[close.state])}</span>}
  </li>;
}

const PROCESS_NAMES: Record<AccountProcessKind, MessageKey> = {
  terminal: "accounts.procTerminal", daemon: "accounts.procDaemon", "app-server": "accounts.procAppServer", editor: "accounts.procEditor",
  desktop: "accounts.procDesktop", "remote-control": "accounts.procRemoteControl", acp: "accounts.procAcp", other: "accounts.procOther",
};
const PROCESS_HOW: Record<AccountProcessKind, MessageKey> = {
  terminal: "accounts.howTerminal", daemon: "accounts.howDaemon", "app-server": "accounts.howAppServer", editor: "accounts.howEditor",
  desktop: "accounts.howDesktop", "remote-control": "accounts.howRemoteControl", acp: "accounts.howAcp", other: "accounts.howOther",
};
const PROCESS_ICONS: Record<AccountProcessKind, typeof Cpu> = {
  terminal: SquareTerminal, daemon: Cpu, "app-server": Cpu, editor: Blocks, desktop: AppWindow, "remote-control": Cpu, acp: Blocks, other: Cpu,
};
function ProcessRow({ cli, process }: { cli: AccountCli; process: AccountProcess }) {
  const Icon = PROCESS_ICONS[process.kind];
  return <li className="acct-proc" data-pid={process.pid} data-kind={process.kind}>
    <span className="acct-proc-icon" aria-hidden="true"><Icon size={15} /></span>
    <span className="acct-proc-text">
      <span className="acct-proc-head"><strong>{t(PROCESS_NAMES[process.kind], { cli: cliName(cli) })}</strong><span>PID {process.pid}</span>
        {process.started && <span>{t("accounts.procStarted", { time: zonedPastTime(Date.parse(process.started) / 1000, Date.now() / 1000) })}</span>}</span>
      <code className="acct-proc-command" title={process.command}>{process.command}</code>
      <span className="acct-proc-how">{t(PROCESS_HOW[process.kind])}</span>
    </span>
  </li>;
}
