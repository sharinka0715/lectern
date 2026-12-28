// Claude Code per-account subscription quota (5-hour and 7-day windows) observed from running
// conversations across local and SSH machines. No credentials are ever read or stored: only the
// non-secret oauthAccount profile (email, organization, plan) and latest quota window percentages.
import type { SubscriptionWindow } from './types';

export interface ClaudeAccountProfile {
  email?: string;
  organization?: string;
  plan?: string;
}

export interface ClaudeQuotaUsage {
  fiveHour?: SubscriptionWindow;
  sevenDay?: SubscriptionWindow;
  /** Milliseconds: when these figures were observed. */
  at: number;
  /** Endpoint key of the machine where the conversation ran. */
  machine: string;
  workspaceId?: string;
  sessionId?: string;
  title?: string;
  /** True when a running conversation reported these figures within LIVE_USAGE_MS. */
  live?: boolean;
}

export interface ClaudeQuotaRecord {
  key: string;
  cli: 'claude';
  /** Email from oauthAccount when known; empty string for machine-fallback entries. */
  email: string;
  organization?: string;
  plan?: string;
  /** Machines (endpointKey) currently observed using this Claude account. */
  machines: string[];
  usage?: ClaudeQuotaUsage;
  firstSeen: number;
  lastSeen: number;
}

export interface ClaudeQuotaState {
  accounts: ClaudeQuotaRecord[];
}

export function claudeAccountKey(identity: { email?: string; organization?: string; machine?: string }): string {
  const email = identity.email?.trim().toLowerCase() ?? '';
  if (email) return JSON.stringify(['claude', email, identity.organization?.trim() ?? '']);
  return JSON.stringify(['claude-machine', identity.machine ?? 'local']);
}

export function isMachineFallbackClaudeKey(key: string): boolean {
  return key.startsWith('["claude-machine",');
}

export function shortClaudeAccountName(record: Pick<ClaudeQuotaRecord, 'email' | 'organization'>, fallback: string): string {
  if (!record.email) return fallback;
  const local = record.email.split('@')[0] || record.email;
  return record.organization ? `${local} · ${record.organization}` : local;
}
