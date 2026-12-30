// Account switching and per-account quota in the main process (shared/accounts.ts). Each step runs on the machine
// (backend/accounts.ts); this decides the order, checks who the CLI says it is after each move, puts the earlier sign-in
// back when a switch fails, and keeps userData/accounts.json (accounts-store.ts) up to date: who each machine's CLI is
// signed in as, the accounts kept there, and each account's latest quota from any running conversation on any machine.
import { t } from '../shared/i18n';
import { touchSession } from './quota-observations';
import { endpointKey } from '../shared/quit';
import type { WorkspaceEndpoint } from '../shared/types';
import {
  LIVE_USAGE_MS, accountKey, isAccountCli, usageFromStatusLine, type AccountCli, type AccountConversation, type AccountIdentity, type AccountLoginCheck,
  type AccountProcess, type AccountRecord, type AccountStep, type AccountStepProgress, type AccountSwitchResult, type AccountUnsupported, type AccountUsage,
  type AccountsState, type MachineCliAccounts,
} from '../shared/accounts';
import { slotName, type AccountOps, type CliStatus, type StepReply } from '../backend/accounts';
import type { AccountsStore } from './accounts-store';

export interface AccountsDeps {
  ops: Pick<AccountOps, 'status' | 'scan' | 'stash' | 'place' | 'commit' | 'discard' | 'forget'>;
  store: AccountsStore;
  /** Lectern's running conversations of the CLI on the machine. */
  conversations(endpoint: WorkspaceEndpoint, cli: AccountCli): Promise<AccountConversation[]>;
  /** Close one (checked to be the same conversation first); the conversation to resume it as. */
  close(conversation: AccountConversation): Promise<{ workspaceId: string; sessionId: string }>;
  /** The state changed (pushed to the window). */
  emit(state: AccountsState): void;
  progress(update: AccountStepProgress): void;
  /** A conversation's title as the sidebar has it (for where a reading came from). */
  title?(workspaceId: string, sessionId: string): string | undefined;
  now?: () => number;
}

/** The identity of a record (without its bookkeeping). */
const identityOf = (record: AccountRecord): AccountIdentity =>
  ({ cli: record.cli, email: record.email, ...(record.workspace && { workspace: record.workspace }), ...(record.plan && { plan: record.plan }) });
const message = (error: unknown) => (error instanceof Error ? error.message : String(error)).split('\n')[0].slice(0, 300);

/** Why the machine's sign-in cannot be switched by Lectern, as far as its check tells. */
export function unsupportedReason(endpoint: WorkspaceEndpoint, cli: AccountCli, status: Pick<CliStatus, 'active' | 'system' | 'store' | 'route' | 'items'>): AccountUnsupported | undefined {
  if (status.active === 'symlink') return 'symlink';
  const remoteMac = status.system === 'Darwin' && endpoint.kind !== 'local';
  if (cli === 'agy') {
    if (remoteMac) return 'agy-remote-mac';
    if (status.route === 'account' && status.active === 'absent' && !status.items.length) return 'elsewhere';
    return undefined;
  }
  if (status.store === 'keyring' && status.system !== 'Darwin') return 'keyring-linux';
  // Its value (a long JSON) cannot go back through `security -i` without its arguments (account-scripts.ts KEYCHAIN_VALUE_MAX).
  if ((status.store === 'keyring' || status.store === 'auto') && status.system === 'Darwin') return 'keyring-mac';
  if (status.route === 'account' && status.active === 'absent' && !status.items.length) return 'elsewhere';
  return undefined;
}

export class AccountsService {
  /** Running conversations of Codex / Antigravity, by `workspaceId\nsessionId`: when they last reported running. */
  private readonly running = new Map<string, number>();
  private readonly checks = new Map<string, Promise<MachineCliAccounts>>();
  /** The sign-in file's fingerprint Lectern last checked the machine's CLI at (or decided to), by machine\ncli. */
  private readonly stamps = new Map<string, string>();
  /** Machines (machine\ncli) with a switch or a new sign-in under way: their checks and readings wait. */
  private readonly busy = new Set<string>();
  private emitTimer?: ReturnType<typeof setTimeout>;
  constructor(private readonly deps: AccountsDeps) {}
  private now() { return this.deps.now?.() ?? Date.now(); }
  private get store() { return this.deps.store; }
  private get ops() { return this.deps.ops; }

  state(): AccountsState { return this.store.state((usage, record) => this.isLive(usage, record)); }
  /** A reading is live while its conversation still runs, reported within LIVE_USAGE_MS, and its machine still uses the
   * account (a conversation resumed after a switch runs with another one). */
  private isLive(usage: AccountUsage, record: AccountRecord): boolean {
    const seen = usage.workspaceId && usage.sessionId ? this.running.get(`${usage.workspaceId}\n${usage.sessionId}`) : undefined;
    const now = this.now();
    return seen !== undefined && now - seen < LIVE_USAGE_MS && now - usage.at < LIVE_USAGE_MS && !usage.beforeSwitch
      && this.store.cli(usage.machine, record.cli)?.current === record.key;
  }
  private emitSoon(): void {
    if (this.emitTimer) return;
    this.emitTimer = setTimeout(() => { this.emitTimer = undefined; this.deps.emit(this.state()); }, 500);
    this.emitTimer.unref?.();
  }
  private emitNow(): AccountsState {
    if (this.emitTimer) { clearTimeout(this.emitTimer); this.emitTimer = undefined; }
    const state = this.state();
    this.deps.emit(state);
    return state;
  }

  /** Check the machine's CLI (one check at a time per machine and CLI; a caller during one shares it). */
  check(endpoint: WorkspaceEndpoint, cli: AccountCli): Promise<MachineCliAccounts> {
    const key = `${endpointKey(endpoint)}\n${cli}`;
    let pending = this.checks.get(key);
    if (!pending) {
      pending = this.checkNow(endpoint, cli).finally(() => this.checks.delete(key));
      this.checks.set(key, pending);
    }
    return pending;
  }
  private async checkNow(endpoint: WorkspaceEndpoint, cli: AccountCli): Promise<MachineCliAccounts> {
    const machine = endpointKey(endpoint), before = this.store.cli(machine, cli);
    try { return this.apply(endpoint, cli, await this.ops.status(endpoint, cli)); }
    catch (error) {
      const value: MachineCliAccounts = { ...(before ?? { route: 'unknown', saved: [] }), checkedAt: this.now(), error: message(error) };
      this.store.setMachine(machine, endpoint, cli, value);
      this.emitSoon();
      return value;
    }
  }
  /** Check several machines and both CLIs (Settings → Accounts opening, the refresh button). */
  async refresh(endpoints: WorkspaceEndpoint[], clis: readonly AccountCli[] = ['codex', 'agy']): Promise<AccountsState> {
    await Promise.all(endpoints.flatMap(endpoint => clis.map(cli => this.check(endpoint, cli).catch(() => undefined))));
    return this.emitNow();
  }

  /** A check's result into the store: the account in use (a sign-in that could not be checked keeps the one known
   * before), the accounts kept there (by their slot's identity, or a known account's slot name), the marker. */
  private apply(endpoint: WorkspaceEndpoint, cli: AccountCli, status: CliStatus, expire?: string): MachineCliAccounts {
    const machine = endpointKey(endpoint), before = this.store.cli(machine, cli), now = this.now();
    const current = status.identity ? this.store.remember(status.identity, now) : status.route === 'unverified' ? before?.current : undefined;
    const bySlot = new Map<string, string>();
    for (const slot of status.slots) if (slot.identity) bySlot.set(slot.slot, this.store.remember(slot.identity, now));
    for (const record of this.store.list()) if (record.cli === cli && !bySlot.has(slotName(record.key))) bySlot.set(slotName(record.key), record.key);
    const saved = [...new Set(status.slots.flatMap(slot => slot.holds && bySlot.has(slot.slot) ? [bySlot.get(slot.slot)!] : []))].filter(key => key !== current);
    const expired = [...new Set([...before?.expired ?? [], ...expire ? [expire] : []])].filter(key => saved.includes(key));
    const from = status.pending && bySlot.get(status.pending.from), to = status.pending?.to && bySlot.get(status.pending.to);
    const reason = unsupportedReason(endpoint, cli, status) ?? (before?.reason === 'elsewhere' && before.current === current ? 'elsewhere' : undefined);
    const localMac = endpoint.kind === 'local' && status.system === 'Darwin';
    const keychain = status.items.length > 0 || localMac && (cli === 'agy' || status.store === 'keyring' || status.store === 'auto');
    const value: MachineCliAccounts = {
      route: status.route, ...(current && { current }), saved, ...(expired.length && { expired }), ...(reason && { reason }), ...(keychain && { keychain }),
      ...(status.pending && { pending: { kind: status.pending.kind, ...(from && { from }), ...(to && { to }) } }), checkedAt: now,
      ...(status.stamp && { stamp: status.stamp }),
    };
    if (status.stamp) this.stamps.set(`${machine}\n${cli}`, status.stamp);
    this.store.setMachine(machine, endpoint, cli, value, status.system);
    this.emitSoon();
    return value;
  }
  private markElsewhere(endpoint: WorkspaceEndpoint, cli: AccountCli): void {
    const machine = endpointKey(endpoint), entry = this.store.cli(machine, cli);
    if (entry) this.store.setMachine(machine, endpoint, cli, { ...entry, reason: 'elsewhere' });
  }
  /** Run `work` with the machine's CLI held (one switch or sign-in at a time; its checks wait). */
  private async held<T>(endpoint: WorkspaceEndpoint, cli: AccountCli, work: () => Promise<T>): Promise<T> {
    const key = `${endpointKey(endpoint)}\n${cli}`;
    if (this.busy.has(key)) throw new Error(t('accounts.busy'));
    this.busy.add(key);
    try { await this.checks.get(key)?.catch(() => undefined); return await work(); }
    finally { this.busy.delete(key); this.emitNow(); }
  }
  private step(op: string, step: AccountStep, state: AccountStepProgress['state'], detail?: string) {
    this.deps.progress({ op, step, state, ...(detail && { detail }) });
  }

  /**
   * Switch the machine's CLI to `key` (an account kept there): keep the leaving account's quota as before the switch,
   * move its sign-in into its slot, move the target's in, check who the CLI says it is. Anything else than the target
   * (a refused token, another account) is moved back out and the earlier sign-in put back and checked. A machine lost
   * part way keeps its marker (`lost`): recover() finishes or undoes it.
   */
  switchTo(op: string, endpoint: WorkspaceEndpoint, cli: AccountCli, key: string): Promise<AccountSwitchResult> {
    return this.held(endpoint, cli, async () => {
      let step: AccountStep = 'usage';
      try {
        const target = this.store.account(key);
        if (!target || target.cli !== cli) throw new Error(t('accounts.unknownAccount'));
        this.step(op, 'usage', 'running');
        const status = await this.ops.status(endpoint, cli), now = this.apply(endpoint, cli, status);
        const refused = this.refusal(status, now);
        if (refused) { this.step(op, 'usage', 'failed', refused); return { ok: false, failedStep: 'usage', reason: 'unsupported', detail: refused }; }
        const from = now.current ? this.store.account(now.current) : undefined, toSlot = slotName(key);
        if (from?.key === key) { this.step(op, 'usage', 'done'); return { ok: true, identity: identityOf(target) }; }
        if (!status.slots.some(slot => slot.slot === toSlot && slot.holds)) {
          this.step(op, 'usage', 'failed'); return { ok: false, failedStep: 'usage', reason: 'missing-slot' };
        }
        if (from) this.store.markBeforeSwitch(from.key);
        this.step(op, 'usage', 'done');
        step = 'stash'; this.step(op, 'stash', 'running');
        if (from) {
          if (status.active !== 'present' && !status.items.length) {
            this.markElsewhere(endpoint, cli);
            this.step(op, 'stash', 'failed', 'elsewhere');
            return { ok: false, failedStep: 'stash', reason: 'unsupported', detail: 'elsewhere', restored: true };
          }
          const stashed = await this.ops.stash(endpoint, identityOf(from), 'switch', toSlot);
          if (!stashed.ok) return this.stashFailed(op, endpoint, cli, stashed);
        }
        this.step(op, 'stash', 'done');
        step = 'place'; this.step(op, 'place', 'running');
        const placed = await this.ops.place(endpoint, cli, toSlot);
        if (!placed.ok) {
          this.step(op, 'place', 'failed', placed.error);
          const restored = await this.putBack(op, endpoint, cli, from);
          return { ok: false, failedStep: 'place', reason: placed.error === 'missing-slot' ? 'missing-slot' : 'error', ...(placed.error && { detail: placed.error }), restored };
        }
        this.step(op, 'place', 'done');
        step = 'verify'; this.step(op, 'verify', 'running');
        const after = await this.ops.status(endpoint, cli);
        if (after.route === 'account' && after.identity && accountKey(after.identity) === key) {
          await this.ops.commit(endpoint, cli);
          this.apply(endpoint, cli, { ...after, pending: undefined });
          if (endpoint.kind === 'local' && after.system === 'Darwin' && after.items.length) this.store.grantKeychain(endpointKey(endpoint));
          this.step(op, 'verify', 'done');
          return { ok: true, identity: after.identity };
        }
        this.step(op, 'verify', 'failed', after.verify);
        // Not the target: what is there goes back out (into its own account's slot when it is another account).
        const wrong = after.route === 'account' ? after.identity : undefined;
        if (after.active === 'present' || after.items.length) await this.ops.stash(endpoint, wrong ?? identityOf(target), 'switch', from ? slotName(from.key) : undefined);
        const restored = await this.putBack(op, endpoint, cli, from, wrong ? undefined : key);
        return { ok: false, failedStep: 'verify', reason: wrong ? 'mismatch' : 'rejected', ...(wrong && { identity: wrong }), restored, ...(after.verify && { detail: after.verify }) };
      } catch (error) {
        this.step(op, step, 'failed', message(error));
        return { ok: false, failedStep: step, reason: step === 'usage' ? 'error' : 'lost', detail: message(error) };
      }
    });
  }

  /** Why the machine's CLI cannot be switched now (its reason, how it is signed in), or undefined. */
  private refusal(status: CliStatus, value: MachineCliAccounts): string | undefined {
    if (value.reason) return value.reason;
    if (status.route === 'unverified') return value.current ? undefined : 'unverified';
    return status.route === 'account' || status.route === 'signed-out' ? undefined : status.route;
  }
  private async stashFailed(op: string, endpoint: WorkspaceEndpoint, cli: AccountCli, reply: StepReply): Promise<AccountSwitchResult> {
    this.step(op, 'stash', 'failed', reply.error);
    if (reply.error === 'still-signed-in') {
      // Put back by the command itself: the CLI keeps its sign-in somewhere Lectern does not move (a Linux keyring).
      this.markElsewhere(endpoint, cli);
      return { ok: false, failedStep: 'stash', reason: 'unsupported', detail: 'elsewhere', restored: true };
    }
    const from = this.store.cli(endpointKey(endpoint), cli)?.current;
    const restored = await this.putBack(op, endpoint, cli, from ? this.store.account(from) : undefined);
    return { ok: false, failedStep: 'stash', reason: 'error', ...(reply.error && { detail: reply.error }), restored };
  }
  /** Put `from` back (nothing for a machine that was signed out), check it, and drop the marker when it is. `expire`:
   * the account whose sign-in was refused (it needs signing in again on this machine). */
  private async putBack(op: string, endpoint: WorkspaceEndpoint, cli: AccountCli, from: AccountRecord | undefined, expire?: string): Promise<boolean> {
    this.step(op, 'restore', 'running');
    try {
      if (from) await this.ops.place(endpoint, cli, slotName(from.key));
      const status = await this.ops.status(endpoint, cli);
      const ok = from ? status.route === 'account' && !!status.identity && accountKey(status.identity) === from.key || status.route === 'unverified'
        : status.route === 'signed-out';
      if (ok) await this.ops.commit(endpoint, cli);
      this.apply(endpoint, cli, ok ? { ...status, pending: undefined } : status, expire);
      this.step(op, 'restore', ok ? 'done' : 'failed');
      return ok;
    } catch (error) {
      this.step(op, 'restore', 'failed', message(error));
      return false;
    }
  }

  /** A new sign-in, first step: the sign-in in use moves into its account's slot (keychain items deleted), leaving the
   * machine's CLI signed out for the user to sign in in a terminal there (`codex login`, `agy login`). */
  beginLogin(op: string, endpoint: WorkspaceEndpoint, cli: AccountCli): Promise<AccountSwitchResult> {
    return this.held(endpoint, cli, async () => {
      let step: AccountStep = 'usage';
      try {
        this.step(op, 'usage', 'running');
        const status = await this.ops.status(endpoint, cli), now = this.apply(endpoint, cli, status);
        const refused = this.refusal(status, now);
        if (refused) { this.step(op, 'usage', 'failed', refused); return { ok: false, failedStep: 'usage', reason: 'unsupported', detail: refused }; }
        const from = now.current ? this.store.account(now.current) : undefined;
        if (from) this.store.markBeforeSwitch(from.key);
        this.step(op, 'usage', 'done');
        step = 'stash'; this.step(op, 'stash', 'running');
        if (from) {
          if (status.active !== 'present' && !status.items.length) {
            this.markElsewhere(endpoint, cli);
            this.step(op, 'stash', 'failed', 'elsewhere');
            return { ok: false, failedStep: 'stash', reason: 'unsupported', detail: 'elsewhere', restored: true };
          }
          const stashed = await this.ops.stash(endpoint, identityOf(from), 'login');
          if (!stashed.ok) return this.stashFailed(op, endpoint, cli, stashed);
        }
        this.apply(endpoint, cli, await this.ops.status(endpoint, cli));
        this.step(op, 'stash', 'done');
        return { ok: true };
      } catch (error) {
        this.step(op, step, 'failed', message(error));
        return { ok: false, failedStep: step, reason: step === 'usage' ? 'error' : 'lost', detail: message(error) };
      }
    });
  }

  /** A new sign-in, the user says it is done: who the CLI is signed in as now. An account is kept (a new one, or the
   * known one brought up to date: an older sign-in of it kept on the machine is dropped) and the marker goes. */
  checkLogin(endpoint: WorkspaceEndpoint, cli: AccountCli): Promise<AccountLoginCheck> {
    return this.held(endpoint, cli, async () => {
      try {
        const status = await this.ops.status(endpoint, cli);
        if (status.route === 'signed-out' || status.route === 'missing') { this.apply(endpoint, cli, status); return { state: 'signed-out' }; }
        if (status.route === 'unverified') return { state: 'error', detail: status.verify ?? 'unverified' };
        if (status.route !== 'account' || !status.identity) return { state: 'no-account', route: status.route };
        const key = accountKey(status.identity), known = !!this.store.account(key), own = slotName(key);
        const same = status.pending?.from === own;
        await this.ops.commit(endpoint, cli, status.slots.some(slot => slot.slot === own && slot.holds) ? own : undefined);
        const machine = endpointKey(endpoint), entry = this.store.cli(machine, cli);
        if (entry?.expired?.includes(key)) this.store.setMachine(machine, endpoint, cli, { ...entry, expired: entry.expired.filter(item => item !== key) });
        this.apply(endpoint, cli, { ...status, pending: undefined, slots: status.slots.map(slot => slot.slot === own ? { ...slot, holds: false } : slot) });
        return { state: 'signed-in', identity: status.identity, known, same };
      } catch (error) { return { state: 'error', detail: message(error) }; }
    });
  }

  /**
   * A new sign-in given up: the earlier account goes back. If the user signed in meanwhile, `keep` decides what happens
   * to that sign-in: kept in its account's slot (switchable later), or deleted. The same account signed in again is
   * simply kept in use.
   */
  cancelLogin(op: string, endpoint: WorkspaceEndpoint, cli: AccountCli, keep: boolean): Promise<AccountSwitchResult> {
    return this.held(endpoint, cli, async () => {
      try {
        const status = await this.ops.status(endpoint, cli), fromSlot = status.pending?.kind === 'login' ? status.pending.from : undefined;
        const from = fromSlot ? this.store.list().find(record => record.cli === cli && slotName(record.key) === fromSlot) : undefined;
        if (!fromSlot || !from) { await this.ops.commit(endpoint, cli); this.apply(endpoint, cli, { ...status, pending: undefined }); return { ok: true }; }
        if (status.route === 'account' && status.identity) {
          if (slotName(accountKey(status.identity)) === fromSlot) {
            await this.ops.commit(endpoint, cli, fromSlot);
            this.apply(endpoint, cli, { ...status, pending: undefined, slots: status.slots.map(slot => slot.slot === fromSlot ? { ...slot, holds: false } : slot) });
            return { ok: true, identity: status.identity };
          }
          if (keep) await this.ops.stash(endpoint, status.identity, 'switch', fromSlot); else await this.ops.discard(endpoint, cli);
        } else if (status.route !== 'signed-out' && status.route !== 'missing') await this.ops.discard(endpoint, cli);
        const restored = await this.putBack(op, endpoint, cli, from);
        return { ok: restored, restored, ...(!restored && { reason: 'error' as const }) };
      } catch (error) { return { ok: false, reason: 'lost', detail: message(error) }; }
    });
  }

  /** A switch the machine was lost during (its marker): finished when the target is in use, else the earlier account
   * put back. A new sign-in's marker is left for the sign-in dialog (checkLogin / cancelLogin). */
  recover(op: string, endpoint: WorkspaceEndpoint, cli: AccountCli): Promise<AccountSwitchResult> {
    return this.held(endpoint, cli, async () => {
      try {
        const status = await this.ops.status(endpoint, cli), pending = status.pending;
        if (!pending || pending.kind !== 'switch') { this.apply(endpoint, cli, status); return { ok: true, ...(status.identity && { identity: status.identity }) }; }
        const slotOf = (slot?: string) => slot ? this.store.list().find(record => record.cli === cli && slotName(record.key) === slot) : undefined;
        const from = slotOf(pending.from), now = status.identity ? slotName(accountKey(status.identity)) : undefined;
        if (now && (now === pending.to || now === pending.from)) {
          await this.ops.commit(endpoint, cli);
          this.apply(endpoint, cli, { ...status, pending: undefined });
          return { ok: now === pending.to, identity: status.identity, ...(now !== pending.to && { restored: true }) };
        }
        if (status.active === 'present' || status.items.length) {
          if (status.identity) await this.ops.stash(endpoint, status.identity, 'switch', pending.from);
          else return { ok: false, reason: 'error', detail: status.route };
        }
        const restored = await this.putBack(op, endpoint, cli, from);
        return { ok: false, restored, reason: restored ? 'rejected' : 'error' };
      } catch (error) { return { ok: false, reason: 'lost', detail: message(error) }; }
    });
  }

  conversations(endpoint: WorkspaceEndpoint, cli: AccountCli): Promise<AccountConversation[]> { return this.deps.conversations(endpoint, cli); }
  close(conversation: AccountConversation): Promise<{ workspaceId: string; sessionId: string }> { return this.deps.close(conversation); }
  scan(endpoint: WorkspaceEndpoint, cli: AccountCli): Promise<AccountProcess[]> { return this.ops.scan(endpoint, cli); }

  /** Remove an account's kept sign-in from a machine (not the one in use there). */
  forget(endpoint: WorkspaceEndpoint, cli: AccountCli, key: string): Promise<AccountsState> {
    return this.held(endpoint, cli, async () => {
      const machine = endpointKey(endpoint), entry = this.store.cli(machine, cli);
      if (entry?.current === key) throw new Error(t('accounts.forgetCurrent'));
      const reply = await this.ops.forget(endpoint, cli, slotName(key));
      if (!reply.ok) throw new Error(reply.error ?? 'forget');
      await this.check(endpoint, cli);
      return this.state();
    });
  }

  /**
   * A conversation's snapshot (every reader's, shown or not): a running Codex or Antigravity conversation's quota is the
   * latest reading of the account its machine's CLI is signed in as. Who that is was checked when the screens asked
   * (Settings, the switch dialog, a new chat's row) or a switch ran; unprompted, the CLI is asked again (an app-server
   * started, a token refreshed) only for a machine never checked, or when the poll's fingerprint of its sign-in file
   * (`accountStamp`) differs from the one it was checked at. Readings count once it is known.
   */
  observe(snapshot: { workspaceId: string; sessionId: string; paneId?: string; statusLine?: Parameters<typeof usageFromStatusLine>[1]; statusLineManaged?: boolean;
    accountStamp?: string },
    workspace: WorkspaceEndpoint & { agent?: string }): void {
    if (!isAccountCli(workspace.agent)) return;
    const cli = workspace.agent, session = `${snapshot.workspaceId}\n${snapshot.sessionId}`, now = this.now();
    if (!snapshot.paneId) { if (this.running.delete(session)) this.emitSoon(); return; }
    const appeared = touchSession(this.running, session, now);
    const endpoint: WorkspaceEndpoint = { kind: workspace.kind, ...(workspace.host && { host: workspace.host }), ...(workspace.port && { port: workspace.port }) };
    const machine = endpointKey(endpoint), key = `${machine}\n${cli}`;
    if (this.busy.has(key)) return;
    const entry = this.store.cli(machine, cli), seen = this.stamps.get(key) ?? entry?.stamp, stamp = snapshot.accountStamp;
    if (!entry && !this.stamps.has(key) || entry && stamp !== undefined && stamp !== seen) {
      this.stamps.set(key, stamp ?? '');
      void this.check(endpoint, cli).catch(() => undefined);
    }
    const usage = usageFromStatusLine(cli, snapshot.statusLineManaged ? snapshot.statusLine : undefined, now);
    if (!usage || !entry?.current || entry.route !== 'account') return;
    const title = this.deps.title?.(snapshot.workspaceId, snapshot.sessionId);
    if (this.store.observe(entry.current, { ...usage, machine, workspaceId: snapshot.workspaceId, sessionId: snapshot.sessionId, ...(title && { title }) }) || appeared) this.emitSoon();
  }
}
