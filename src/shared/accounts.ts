// Codex and Antigravity CLI accounts: who each machine's CLI is signed in as, the accounts Lectern has stored there
// (on that machine only, ~/.lectern/accounts/<cli>/<slot>/, never on this computer), and each account's latest quota.
// Claude Code has none of this. The target side is src/backend/account-scripts.ts, the main process
// src/main/accounts-service.ts and accounts-store.ts, the screens src/renderer/Accounts*.tsx.
import type { AgyQuotaGroup, QuotaWindow, SubscriptionWindow, WorkspaceEndpoint } from './types';

export type AccountCli = 'codex' | 'agy';
export const ACCOUNT_CLIS: readonly AccountCli[] = ['codex', 'agy'];
export const isAccountCli = (value: unknown): value is AccountCli => value === 'codex' || value === 'agy';

/** Who an account is: Codex CLI by email and ChatGPT workspace (the same email's personal and team workspaces are two
 * accounts; a personal one has no workspace name), Antigravity CLI by email. The plan is shown, never compared. */
export interface AccountIdentity { cli: AccountCli; email: string; workspace?: string; plan?: string }

/** The account's key (identity without the plan): stable across machines and sign-ins. */
export function accountKey(identity: Pick<AccountIdentity, 'cli' | 'email' | 'workspace'>): string {
  return JSON.stringify([identity.cli, identity.email.trim().toLowerCase(), identity.cli === 'codex' ? identity.workspace?.trim() ?? '' : '']);
}

/** How a machine's CLI is signed in. `account`: a ChatGPT / Google account (switchable); `apikey`, `custom` (Codex
 * with another model provider), `gateway` (AGY_LLM_GATEWAY_URL), `adc` (Application Default Credentials): no account
 * to switch; `unverified`: signed in, but the sign-in could not be checked (a refused token, no network);
 * `unsupported`: signed in where Lectern cannot move it (`reason`); `missing`: the CLI is not installed there. */
export type AccountRoute = 'account' | 'signed-out' | 'apikey' | 'custom' | 'gateway' | 'adc' | 'other' | 'unverified' | 'unsupported' | 'missing' | 'unknown';
export const NO_ACCOUNT_ROUTES: readonly AccountRoute[] = ['apikey', 'custom', 'gateway', 'adc', 'other'];

/** Why a sign-in cannot be moved (AccountRoute `unsupported`, or a switch refused). */
export type AccountUnsupported = 'keyring-linux' | 'keyring-mac' | 'agy-remote-mac' | 'secrets-backend' | 'symlink' | 'elsewhere';

/** An account's latest quota: Codex CLI's windows, or Antigravity CLI's two groups; where and when it was read. */
export interface AccountUsage {
  windows?: QuotaWindow[];
  groups?: Partial<Record<AgyQuotaGroup, { fiveHour?: SubscriptionWindow; sevenDay?: SubscriptionWindow }>>;
  plan?: string;
  /** Milliseconds: when the figures were read. */
  at: number;
  /** The machine (endpointKey) and conversation they came from. */
  machine: string;
  workspaceId?: string;
  sessionId?: string;
  title?: string;
  /** Recorded as the account was switched away from (the reading kept, its time unchanged). */
  beforeSwitch?: boolean;
  /** Sent only: a conversation of the account reported them within the last two minutes and still runs. */
  live?: boolean;
}

/** One CLI on one machine: how it is signed in, the account in use, the ones stored there. */
export interface MachineCliAccounts {
  route: AccountRoute;
  /** The account in use (AccountRoute `account`; also the last one known while `unverified`). */
  current?: string;
  /** Accounts whose sign-in Lectern keeps on the machine, ready to switch to. */
  saved: string[];
  /** Saved accounts whose sign-in was refused when switched to: sign in again. */
  expired?: string[];
  reason?: AccountUnsupported;
  /** This Mac: the sign-in is (also) in the keychain (Antigravity's, shared with its desktop app; Codex's keyring store). */
  keychain?: boolean;
  /** A switch or a new sign-in that has not finished (the machine's marker). */
  pending?: { kind: 'switch' | 'login'; from?: string; to?: string };
  checkedAt: number;
  /** The sign-in file's fingerprint at that check (inode:size:mtime, or `absent`): a conversation poll reporting another
   * one is what makes Lectern check again unprompted. */
  stamp?: string;
  /** The check failed (the machine unreachable, an unreadable reply). */
  error?: string;
}

/** A machine's CLIs (endpointKey `key`), as last checked. `system`: uname -s ("Darwin", "Linux"). */
export interface AccountsMachine { key: string; endpoint: WorkspaceEndpoint; system?: string; clis: Partial<Record<AccountCli, MachineCliAccounts>> }

/** An account Lectern has seen on some machine, with its latest quota. */
export interface AccountRecord extends AccountIdentity { key: string; usage?: AccountUsage; firstSeen: number; lastSeen: number }

/** Everything the screens show (Settings → Accounts, the switch dialog, the status line, a new chat). */
export interface AccountsState {
  accounts: AccountRecord[];
  machines: AccountsMachine[];
  /** Machines where a Mac keychain switch went through once (the authorization dialog is not expected again). */
  keychainGranted: string[];
}

/** A program on the machine that holds the CLI's sign-in (not one of Lectern's conversations). */
export type AccountProcessKind = 'terminal' | 'daemon' | 'app-server' | 'editor' | 'desktop' | 'remote-control' | 'acp' | 'other';
export interface AccountProcess { pid: number; kind: AccountProcessKind; /** ISO time, from ps etime. */ started?: string; command: string }

/** One of Lectern's conversations that has to close first (and can be resumed after). */
export interface AccountConversation {
  workspaceId: string; sessionId: string; title: string; folder: string; paneId: string; panePid?: number;
  activity: 'working' | 'waiting' | 'idle' | 'unknown'; background?: boolean;
}

/** The steps of a switch (and of setting a new sign-in up): keep the leaving account's quota, move its sign-in into
 * its slot, move the target's in, check who the CLI says it is. */
export type AccountStep = 'usage' | 'stash' | 'place' | 'verify' | 'restore';
export interface AccountStepProgress { op: string; step: AccountStep; state: 'running' | 'done' | 'failed'; detail?: string }

/** How a switch ended. `restored`: it failed and the earlier sign-in is back (checked); `lost`: the machine could not be
 * reached part way (its marker stays; checking again finishes or undoes it). */
export interface AccountSwitchResult {
  ok: boolean; failedStep?: AccountStep;
  reason?: 'rejected' | 'mismatch' | 'still-signed-in' | 'unsupported' | 'missing-slot' | 'lost' | 'error';
  /** Who the CLI reported (a mismatch), or the account now in use. */
  identity?: AccountIdentity;
  restored?: boolean; detail?: string;
}

/** A new sign-in (Settings, the switch dialog): the earlier one moved away, the machine signed out, the user signs in
 * in a terminal there; `check` then tells who it is. */
export type AccountLoginCheck =
  | { state: 'signed-out' }
  | { state: 'signed-in'; identity: AccountIdentity; known: boolean; same: boolean }
  | { state: 'no-account'; route: AccountRoute }
  | { state: 'error'; detail: string };

/** Short name: the email's local part, and the Codex workspace ("alice · Acme"). */
export function shortAccountName(identity: Pick<AccountIdentity, 'email' | 'workspace'>): string {
  const local = identity.email.split('@')[0] || identity.email;
  return identity.workspace ? `${local} · ${identity.workspace}` : local;
}
export function fullAccountName(identity: Pick<AccountIdentity, 'email' | 'workspace'>): string {
  return identity.workspace ? `${identity.email} · ${identity.workspace}` : identity.email;
}

/** The quota a running conversation's status line reports, as an account's usage: Codex CLI's windows (with their
 * plan), Antigravity CLI's groups (only signed in with a Google account: agyQuota). Undefined without quota. */
export function usageFromStatusLine(cli: AccountCli, line: { quotaWindows?: QuotaWindow[]; quotaPlan?: string;
  agyQuota?: { groups: Partial<Record<AgyQuotaGroup, { fiveHour?: SubscriptionWindow; sevenDay?: SubscriptionWindow }>> };
  nonSubscriptionRoute?: string } | undefined, at: number): Omit<AccountUsage, 'machine'> | undefined {
  if (!line || line.nonSubscriptionRoute) return undefined;
  // A running conversation's status line is kept current by its CLI (Codex reads its quota every minute): the reading's
  // time is when it was seen.
  const when = at;
  if (cli === 'codex') return line.quotaWindows?.length
    ? { windows: line.quotaWindows.map(window => ({ ...window })), ...(line.quotaPlan && { plan: line.quotaPlan }), at: when } : undefined;
  const groups = line.agyQuota?.groups;
  return groups && Object.values(groups).some(group => group?.fiveHour || group?.sevenDay) ? { groups: structuredClone(groups), at: when } : undefined;
}

/** How long a conversation's reading counts as live (it still runs and reported within this). */
export const LIVE_USAGE_MS = 2 * 60_000;

/** A window whose reset time has passed: its share is from the last period (shown as "waiting for a new reading"). */
export const windowPassed = (window: SubscriptionWindow, now = Date.now()) => window.resetsAt !== undefined && window.resetsAt * 1000 <= now;

/** The least quota left in any window of the usage (100 when there is none, a passed window counted as unused): the
 * switch dialog suggests the account with the most left. */
export function usageLeft(usage: AccountUsage | undefined, now = Date.now()): number {
  if (!usage) return -1;
  const windows: SubscriptionWindow[] = [...usage.windows ?? [], ...Object.values(usage.groups ?? {}).flatMap(group => [group?.fiveHour, group?.sevenDay])
    .filter((window): window is SubscriptionWindow => !!window)];
  return windows.reduce((least, window) => Math.min(least, windowPassed(window, now) ? 100 : 100 - window.usedPercentage), 100);
}
