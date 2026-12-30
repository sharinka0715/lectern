// userData/accounts.json: the Codex and Antigravity accounts Lectern has seen, each one's latest quota, and what each
// machine's CLI was last found signed in as (shared/accounts.ts). No credential is ever kept here: those stay on their
// machines. Written as the workspace store is (a temporary file renamed over it, 0600), a little after changes so a
// stream of quota readings is one write; a file that cannot be read is an empty store.
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { announceUsage } from './quota-observations';
import {
  ACCOUNT_CLIS, accountKey, isAccountCli, type AccountCli, type AccountIdentity, type AccountRecord, type AccountUsage, type AccountsMachine,
  type AccountsState, type MachineCliAccounts,
} from '../shared/accounts';
import type { WorkspaceEndpoint } from '../shared/types';

interface StoreFile { version: 1; accounts: AccountRecord[]; machines: AccountsMachine[]; keychainGranted: string[] }
const WRITE_DELAY_MS = 2_000;

const valid = (record: unknown): record is AccountRecord => {
  const value = record as AccountRecord;
  return !!value && typeof value === 'object' && isAccountCli(value.cli) && typeof value.email === 'string' && value.key === accountKey(value);
};

export class AccountsStore {
  private accounts = new Map<string, AccountRecord>();
  private machines = new Map<string, AccountsMachine>();
  private granted = new Set<string>();
  private writes: Promise<void> = Promise.resolve();
  private timer?: ReturnType<typeof setTimeout>;
  constructor(private readonly directory: string) {}
  private get file() { return path.join(this.directory, 'accounts.json'); }

  async load(): Promise<void> {
    try {
      const content = JSON.parse(await readFile(this.file, 'utf8')) as Partial<StoreFile>;
      for (const record of Array.isArray(content.accounts) ? content.accounts : []) if (valid(record)) this.accounts.set(record.key, record);
      for (const machine of Array.isArray(content.machines) ? content.machines : [])
        if (machine && typeof machine.key === 'string' && machine.endpoint && typeof machine.clis === 'object') this.machines.set(machine.key, machine);
      for (const key of Array.isArray(content.keychainGranted) ? content.keychainGranted : []) if (typeof key === 'string') this.granted.add(key);
    } catch { /* no file yet, or unreadable: start empty */ }
  }

  /** Everything, copied (`live`: whether a usage reading counts as live now). */
  state(live: (usage: AccountUsage, record: AccountRecord) => boolean = () => false): AccountsState {
    return {
      accounts: [...this.accounts.values()].map(record => structuredClone({ ...record, ...(record.usage && { usage: { ...record.usage, live: live(record.usage, record) } }) })),
      machines: [...this.machines.values()].map(machine => structuredClone(machine)),
      keychainGranted: [...this.granted],
    };
  }
  account(key: string): AccountRecord | undefined { return this.accounts.get(key); }
  list(): AccountRecord[] { return [...this.accounts.values()]; }
  machine(key: string): AccountsMachine | undefined { return this.machines.get(key); }
  cli(machine: string, cli: AccountCli): MachineCliAccounts | undefined { return this.machines.get(machine)?.clis[cli]; }

  /** An identity seen on a machine: its record (new, or its plan brought up to date). Returns its key. */
  remember(identity: AccountIdentity, now = Date.now()): string {
    const key = accountKey(identity), record = this.accounts.get(key);
    const { cli, email, workspace, plan } = identity;
    this.accounts.set(key, record ? { ...record, ...(plan && { plan }), lastSeen: now }
      : { key, cli, email, ...(workspace && { workspace }), ...(plan && { plan }), firstSeen: now, lastSeen: now });
    this.changed();
    return key;
  }
  /** A machine's CLI as just checked (or as a switch left it). */
  setMachine(machine: string, endpoint: WorkspaceEndpoint, cli: AccountCli, value: MachineCliAccounts, system?: string): void {
    const entry = this.machines.get(machine) ?? { key: machine, endpoint: { kind: endpoint.kind, ...(endpoint.host && { host: endpoint.host }), ...(endpoint.port && { port: endpoint.port }) }, clis: {} };
    this.machines.set(machine, { ...entry, ...(system && { system }), clis: { ...entry.clis, [cli]: value } });
    this.changed();
  }
  /** A quota reading of an account: kept when it is at least as recent as the one kept. */
  observe(key: string, usage: Omit<AccountUsage, 'live'>): boolean {
    const record = this.accounts.get(key);
    if (!record || (record.usage && record.usage.at > usage.at)) return false;
    const sample = { ...usage };
    this.accounts.set(key, { ...record, usage: sample });
    if (!announceUsage(record.usage, sample)) { this.pendingTimestamp = true; return false; }
    this.changed();
    return true;
  }
  /** The account is being switched away from: its latest reading is what it had before the switch. */
  markBeforeSwitch(key: string): AccountUsage | undefined {
    const record = this.accounts.get(key);
    if (!record?.usage) return undefined;
    this.accounts.set(key, { ...record, usage: { ...record.usage, beforeSwitch: true } });
    this.changed();
    return record.usage;
  }
  grantKeychain(machine: string): void { if (!this.granted.has(machine)) { this.granted.add(machine); this.changed(); } }
  /** Forget an account everywhere Lectern lists it (its sign-ins on machines are removed by the caller). */
  forget(key: string): void {
    this.accounts.delete(key);
    for (const machine of this.machines.values()) for (const cli of ACCOUNT_CLIS) {
      const entry = machine.clis[cli];
      if (entry) machine.clis[cli] = { ...entry, saved: entry.saved.filter(item => item !== key), expired: entry.expired?.filter(item => item !== key) };
    }
    this.changed();
  }

  private pendingTimestamp = false;
  private changed(): void {
    if (this.timer) return;
    this.timer = setTimeout(() => { this.timer = undefined; void this.write(); }, WRITE_DELAY_MS);
    this.timer.unref?.();
  }
  private write(): Promise<void> {
    this.pendingTimestamp = false;
    const contents = JSON.stringify({ version: 1, accounts: [...this.accounts.values()], machines: [...this.machines.values()], keychainGranted: [...this.granted] } satisfies StoreFile, null, 2);
    this.writes = this.writes.catch(() => {}).then(async () => {
      await mkdir(this.directory, { recursive: true, mode: 0o700 });
      await writeFile(`${this.file}.tmp`, contents, { mode: 0o600 });
      await rename(`${this.file}.tmp`, this.file);
    });
    return this.writes;
  }
  /** Pending changes are on disk (shutdown, tests). */
  async flush(): Promise<void> {
    if (this.timer || this.pendingTimestamp) { clearTimeout(this.timer); this.timer = undefined; await this.write(); }
    await this.writes.catch(() => {});
  }
}
