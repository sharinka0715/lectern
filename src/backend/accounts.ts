// Account switching on a machine (shared/accounts.ts), through Transport: account-scripts.ts's commands, their
// replies as types. Every command runs with privateContent: neither its text (identities) nor its stderr goes into
// diagnostics, and none of them prints a credential (they only move it on the machine).
import { createHash } from 'node:crypto';
import type { Transport } from './transport';
import type { Workspace, WorkspaceEndpoint } from '../shared/types';
import { accountKey, type AccountCli, type AccountIdentity, type AccountProcess, type AccountProcessKind, type AccountRoute } from '../shared/accounts';
import {
  accountCommitScript, accountDiscardScript, accountForgetScript, accountPlaceScript, accountScanScript, accountStashScript, accountStatusScript,
  elapsedSeconds, parseAccountReply, parseCredentialStamp, type AccountScriptOptions,
} from './account-scripts';

/** The slot an account's sign-in is kept in on a machine: a hash of its key, so the path names no one. */
export function slotName(key: string): string { return createHash('sha256').update(key).digest('hex').slice(0, 16); }

const ROUTES: readonly AccountRoute[] = ['account', 'signed-out', 'apikey', 'custom', 'gateway', 'adc', 'other', 'unverified', 'unsupported', 'missing', 'unknown'];

/** What accountStatusScript found. */
export interface CliStatus {
  system?: string;
  route: AccountRoute;
  identity?: AccountIdentity;
  /** Codex: the workspace was looked up (account/read's workspaceRouting); without it a missing name is not proof of a personal workspace. */
  workspaceKnown?: boolean;
  /** Why the sign-in could not be checked (Antigravity: "rejected" or "network"; Codex: the app-server's message). */
  verify?: string;
  /** Codex: cli_auth_credentials_store. */
  store?: string;
  /** The sign-in file's fingerprint (account-scripts.ts credentialStampScript). */
  stamp?: string;
  active: 'present' | 'absent' | 'symlink';
  /** Keychain items (their slot file names) where the CLI keeps its sign-in on this Mac. */
  items: string[];
  slots: { slot: string; holds: boolean; identity?: AccountIdentity }[];
  pending?: { kind: 'switch' | 'login'; from: string; to?: string };
}

const text = (value: unknown, limit = 320) => typeof value === 'string' && value.trim() && value.length <= limit ? value.trim() : undefined;

/** An identity as a slot's `id` file or account/read gives it; undefined for anything else. */
export function identityOf(cli: AccountCli, value: unknown): AccountIdentity | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const record = value as Record<string, unknown>;
  const email = text(record.email);
  if (!email || !email.includes('@') || /[\s\0]/.test(email)) return undefined;
  const workspace = cli === 'codex' ? text(record.workspace ?? record.workspaceName, 200) : undefined;
  const plan = cli === 'codex' ? text(record.plan ?? record.planType, 64) : undefined;
  return { cli, email, ...(workspace && { workspace }), ...(plan && { plan }) };
}

function json(value: string | undefined): unknown {
  try { return value ? JSON.parse(value) : undefined; } catch { return undefined; }
}

/** accountStatusScript's reply. */
export function parseCliStatus(cli: AccountCli, output: string): CliStatus {
  const fields = parseAccountReply(output), one = (key: string) => fields.get(key)?.[0];
  const route = (ROUTES as readonly string[]).includes(one('route') ?? '') ? one('route') as AccountRoute : 'unknown';
  const identity = route === 'account' ? identityOf(cli, cli === 'codex' ? json(one('account')) : { email: one('email') }) : undefined;
  const slots = (fields.get('slot') ?? []).flatMap(line => {
    const [slot, holds] = line.split(' ');
    if (!/^[0-9a-f]{16}$/.test(slot ?? '')) return [];
    const id = (fields.get('slot_id') ?? []).find(entry => entry.startsWith(`${slot} `))?.slice(slot.length + 1);
    const known = identityOf(cli, json(id));
    return [{ slot, holds: holds === '1', ...(known && { identity: known }) }];
  });
  const [kind, from, to] = (one('pending') ?? '').split(' ');
  const active = one('active');
  return {
    ...(one('system') && { system: one('system') }), route: route === 'account' && !identity ? 'unknown' : route,
    ...(identity && { identity }), ...(cli === 'codex' && identity && { workspaceKnown: one('routing') === '1' }),
    ...(one('verify') && { verify: one('verify') }), ...(one('store') && { store: one('store') }),
    ...(parseCredentialStamp(one('stamp') ?? '') && { stamp: parseCredentialStamp(one('stamp') ?? '') }),
    active: active === 'present' || active === 'symlink' ? active : 'absent', items: fields.get('item') ?? [], slots,
    ...((kind === 'switch' || kind === 'login') && from && /^[0-9a-f]{16}$/.test(from) && {
      pending: { kind, from, ...(to && /^[0-9a-f]{16}$/.test(to) && { to }) } }),
  };
}

/** What a process of the CLI is, from its command line (scanned with accountScanScript). */
export function processKind(cli: AccountCli, command: string): AccountProcessKind {
  if (cli === 'codex') {
    if (/\/Codex\.app\/Contents\/MacOS\//.test(command)) return 'desktop';
    if (!/(?:^|\s)app-server(?:\s|$)/.test(command)) return 'terminal';
    if (/--managed-daemon|(?:^|\s)app-server\s+daemon(?:\s|$)/.test(command)) return 'daemon';
    return /\/\.(?:vscode|cursor|windsurf|vscode-server|cursor-server|vscode-insiders)[^/]*\/extensions\/|\/extensions\/[^/]*codex/i.test(command) ? 'editor' : 'app-server';
  }
  if (/\/Antigravity\.app\/Contents\/MacOS\//.test(command) || /^(?:\S*\/)?antigravity(?:\s|$)/.test(command)) return 'desktop';
  if (/(?:^|\s)remote-control(?:\s|$)/.test(command)) return 'remote-control';
  if (/(?:^|\s)acp(?:\s|$)/.test(command)) return 'acp';
  return /(?:^|\s)mic-serve(?:\s|$)/.test(command) ? 'other' : 'terminal';
}

/** accountScanScript's reply: each process once (an npm launcher's native child is the same terminal CLI), the home
 * folder written as ~. */
export function parseProcesses(cli: AccountCli, output: string, now = Date.now()): AccountProcess[] {
  const fields = parseAccountReply(output), home = fields.get('home')?.[0];
  const rows = (fields.get('proc') ?? []).flatMap(line => {
    const [pid, ppid, etime, ...rest] = line.split('\t');
    const command = rest.join('\t').trim();
    if (!/^\d+$/.test(pid ?? '') || !command) return [];
    const seconds = elapsedSeconds(etime ?? '');
    return [{ pid: Number(pid), ppid: Number(ppid), kind: processKind(cli, command),
      ...(seconds !== undefined && { started: new Date(now - seconds * 1000).toISOString() }),
      command: home && home !== '/' ? command.split(home).join('~') : command }];
  });
  return rows.filter(row => !(row.kind === 'terminal' && rows.some(parent => parent.pid === row.ppid && parent.kind === 'terminal')))
    .map(({ ppid: _ppid, ...row }) => row);
}

/** A step's own outcome: `error` the script's code (symlink, owner, mkdir, move, keychain, occupied, missing-slot,
 * still-signed-in), `after` the route the CLI reported when it should have been signed out. */
export interface StepReply { ok: boolean; error?: string; after?: string; moved?: boolean }
function stepReply(output: string, done: string): StepReply {
  const fields = parseAccountReply(output), error = fields.get('error')?.[0], after = fields.get('after')?.[0];
  return { ok: !error && fields.get(done)?.[0] === '1' || (done === 'moved' && !error), ...(error && { error }), ...(after && { after }),
    ...(done === 'moved' && { moved: fields.get('moved')?.[0] === '1' }) };
}

/** A machine as Transport takes it, for the account commands (home folder; no project). */
export function machineWorkspace(endpoint: WorkspaceEndpoint): Workspace {
  return { id: 'accounts', name: 'accounts', kind: endpoint.kind, cwd: '~', ...(endpoint.kind === 'ssh' && { host: endpoint.host, ...(endpoint.port && { port: endpoint.port }) }) };
}

/** The account commands of one Backend: its Transport and the CLIs' commands (a test double may stand in). */
export class AccountOps {
  constructor(private readonly transport: Pick<Transport, 'run'>, private readonly commands: Record<AccountCli, string>,
    private readonly keychain?: string) {}
  private options(endpoint: WorkspaceEndpoint, cli: AccountCli): AccountScriptOptions {
    return { cli, command: this.commands[cli], local: endpoint.kind === 'local', ...(this.keychain && { keychain: this.keychain }) };
  }
  private async run(endpoint: WorkspaceEndpoint, tag: string, script: string, timeoutMs = 30_000): Promise<string> {
    const { stdout } = await this.transport.run(machineWorkspace(endpoint), script, { tag: `accounts.${tag}`, timeoutMs, maxBytes: 4 * 1024 * 1024, privateContent: true });
    return stdout.toString('utf8');
  }
  /** Who the machine's CLI is signed in as; the slots Lectern keeps there. */
  async status(endpoint: WorkspaceEndpoint, cli: AccountCli): Promise<CliStatus> {
    return parseCliStatus(cli, await this.run(endpoint, 'status', accountStatusScript(this.options(endpoint, cli)), 90_000));
  }
  async scan(endpoint: WorkspaceEndpoint, cli: AccountCli): Promise<AccountProcess[]> {
    return parseProcesses(cli, await this.run(endpoint, 'scan', accountScanScript(this.options(endpoint, cli))));
  }
  /** Move the sign-in in use into the slot of `identity` (see accountStashScript). */
  async stash(endpoint: WorkspaceEndpoint, identity: AccountIdentity, kind: 'switch' | 'login', to?: string): Promise<StepReply> {
    const id = JSON.stringify({ email: identity.email, ...(identity.workspace && { workspace: identity.workspace }), ...(identity.plan && { plan: identity.plan }) });
    const script = accountStashScript(this.options(endpoint, identity.cli), { slot: slotName(accountKey(identity)), id, kind, ...(to && { to }) });
    return stepReply(await this.run(endpoint, 'stash', script, 90_000), 'moved');
  }
  async place(endpoint: WorkspaceEndpoint, cli: AccountCli, slot: string): Promise<StepReply> {
    return stepReply(await this.run(endpoint, 'place', accountPlaceScript(this.options(endpoint, cli), slot)), 'placed');
  }
  async commit(endpoint: WorkspaceEndpoint, cli: AccountCli, drop?: string): Promise<StepReply> {
    return stepReply(await this.run(endpoint, 'commit', accountCommitScript(this.options(endpoint, cli), drop)), 'committed');
  }
  async discard(endpoint: WorkspaceEndpoint, cli: AccountCli): Promise<StepReply> {
    return stepReply(await this.run(endpoint, 'discard', accountDiscardScript(this.options(endpoint, cli))), 'discarded');
  }
  async forget(endpoint: WorkspaceEndpoint, cli: AccountCli, slot: string): Promise<StepReply> {
    return stepReply(await this.run(endpoint, 'forget', accountForgetScript(this.options(endpoint, cli), slot)), 'forgotten');
  }
}
