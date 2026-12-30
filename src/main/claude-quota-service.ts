// Persistent Claude Code subscription quota tracker (userData/claude-quota.json).
// Mirrors AccountsStore/AccountsService for Claude Code without altering Codex/Agy account switching.
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { announceUsage, touchSession } from './quota-observations';
import { LIVE_USAGE_MS } from '../shared/accounts';
import {
  claudeAccountKey, isMachineFallbackClaudeKey, type ClaudeAccountProfile, type ClaudeQuotaRecord,
  type ClaudeQuotaState, type ClaudeQuotaUsage,
} from '../shared/claude-quota';
import { endpointKey } from '../shared/quit';
import type { NativeStatusLineObservation, WorkspaceEndpoint } from '../shared/types';

interface StoreFile {
  version: 1;
  accounts: ClaudeQuotaRecord[];
  machines: Record<string, { key: string; checkedAt: number }>;
}

const WRITE_DELAY_MS = 2_000;
const PROFILE_TTL_MS = 10 * 60_000;

function validRecord(value: unknown): value is ClaudeQuotaRecord {
  const r = value as ClaudeQuotaRecord;
  return !!r && typeof r === 'object' && r.cli === 'claude' && typeof r.key === 'string'
    && typeof r.email === 'string' && Array.isArray(r.machines)
    && typeof r.firstSeen === 'number' && typeof r.lastSeen === 'number';
}

export class ClaudeQuotaStore {
  private readonly accounts = new Map<string, ClaudeQuotaRecord>();
  private readonly machines = new Map<string, { key: string; checkedAt: number }>();
  private writes: Promise<void> = Promise.resolve();
  private timer?: ReturnType<typeof setTimeout>;
  constructor(private readonly directory: string) {}
  private get file() { return path.join(this.directory, 'claude-quota.json'); }

  async load(): Promise<void> {
    try {
      const content = JSON.parse(await readFile(this.file, 'utf8')) as Partial<StoreFile>;
      for (const rec of Array.isArray(content.accounts) ? content.accounts : []) {
        if (validRecord(rec)) this.accounts.set(rec.key, rec);
      }
      if (content.machines && typeof content.machines === 'object') {
        for (const [m, info] of Object.entries(content.machines)) {
          if (info && typeof info.key === 'string' && typeof info.checkedAt === 'number') {
            this.machines.set(m, { key: info.key, checkedAt: info.checkedAt });
          }
        }
      }
    } catch { /* no file yet or unreadable: start empty */ }
  }

  state(live: (usage: ClaudeQuotaUsage, record: ClaudeQuotaRecord) => boolean = () => false): ClaudeQuotaState {
    return {
      accounts: [...this.accounts.values()].map(rec => structuredClone({
        ...rec,
        ...(rec.usage && { usage: { ...rec.usage, live: live(rec.usage, rec) } }),
      })),
    };
  }

  machineEntry(machine: string) { return this.machines.get(machine); }

  rememberProfile(machine: string, profile: ClaudeAccountProfile, now = Date.now()): string | undefined {
    if (!profile.email) return undefined;
    const key = claudeAccountKey({ email: profile.email, organization: profile.organization });
    const fallbackKey = claudeAccountKey({ machine });
    const fallback = this.accounts.get(fallbackKey);
    const existing = this.accounts.get(key);
    const mergedFirstSeen = Math.min(existing?.firstSeen ?? Infinity, fallback?.firstSeen ?? Infinity, now);
    const machines = [...new Set([...(existing?.machines ?? []), ...(fallback?.machines ?? []), machine])];
    let usage = existing?.usage;
    if (fallback?.usage && (!usage || fallback.usage.at >= usage.at)) usage = fallback.usage;
    this.accounts.set(key, {
      key, cli: 'claude', email: profile.email,
      ...(profile.organization && { organization: profile.organization }),
      ...(profile.plan && { plan: profile.plan }),
      machines,
      ...(usage && { usage }),
      firstSeen: Number.isFinite(mergedFirstSeen) ? mergedFirstSeen : now,
      lastSeen: Math.max(existing?.lastSeen ?? 0, fallback?.lastSeen ?? 0, now),
    });
    if (fallback && fallbackKey !== key) this.accounts.delete(fallbackKey);
    this.machines.set(machine, { key, checkedAt: now });
    this.changed();
    return key;
  }

  observe(machine: string, usage: Omit<ClaudeQuotaUsage, 'live'>, now = Date.now()): boolean {
    const mapped = this.machines.get(machine)?.key;
    const key = mapped && this.accounts.has(mapped) ? mapped : claudeAccountKey({ machine });
    const existing = this.accounts.get(key);
    if (existing?.usage && existing.usage.at > usage.at) return false;
    const sample = { ...usage };
    const machines = existing ? [...new Set([...existing.machines, machine])] : [machine];
    this.accounts.set(key, existing
      ? { ...existing, machines, usage: sample, lastSeen: Math.max(existing.lastSeen, now) }
      : { key, cli: 'claude', email: '', machines, usage: sample, firstSeen: now, lastSeen: now });
    if (!mapped && isMachineFallbackClaudeKey(key)) {
      this.machines.set(machine, { key, checkedAt: 0 });
    }
    if (!announceUsage(existing?.usage, sample)) { this.pendingTimestamp = true; return false; }
    this.changed();
    return true;
  }

  private pendingTimestamp = false;
  private changed(): void {
    if (this.timer) return;
    this.timer = setTimeout(() => { this.timer = undefined; void this.write(); }, WRITE_DELAY_MS);
    this.timer.unref?.();
  }

  private write(): Promise<void> {
    this.pendingTimestamp = false;
    const contents = JSON.stringify({
      version: 1,
      accounts: [...this.accounts.values()],
      machines: Object.fromEntries(this.machines),
    } satisfies StoreFile, null, 2);
    this.writes = this.writes.catch(() => {}).then(async () => {
      await mkdir(this.directory, { recursive: true, mode: 0o700 });
      await writeFile(`${this.file}.tmp`, contents, { mode: 0o600 });
      await rename(`${this.file}.tmp`, this.file);
    });
    return this.writes;
  }

  async flush(): Promise<void> {
    if (this.timer || this.pendingTimestamp) { clearTimeout(this.timer); this.timer = undefined; await this.write(); }
    await this.writes.catch(() => {});
  }
}

export interface ClaudeQuotaDeps {
  store: ClaudeQuotaStore;
  readProfile(endpoint: WorkspaceEndpoint): Promise<ClaudeAccountProfile | undefined>;
  emit(state: ClaudeQuotaState): void;
  title?(workspaceId: string, sessionId: string): string | undefined;
  now?: () => number;
}

export class ClaudeQuotaService {
  private readonly running = new Map<string, number>();
  private readonly retryAfter = new Map<string, number>();
  private readonly checks = new Map<string, Promise<void>>();
  private emitTimer?: ReturnType<typeof setTimeout>;
  constructor(private readonly deps: ClaudeQuotaDeps) {}
  private now() { return this.deps.now?.() ?? Date.now(); }

  state(): ClaudeQuotaState {
    return this.deps.store.state((usage, rec) => this.isLive(usage, rec));
  }

  private isLive(usage: ClaudeQuotaUsage, record: ClaudeQuotaRecord): boolean {
    const seen = usage.workspaceId && usage.sessionId ? this.running.get(`${usage.workspaceId}\n${usage.sessionId}`) : undefined;
    const now = this.now();
    const mapped = this.deps.store.machineEntry(usage.machine)?.key;
    return seen !== undefined && now - seen < LIVE_USAGE_MS && now - usage.at < LIVE_USAGE_MS
      && (!mapped || mapped === record.key);
  }

  private emitSoon(): void {
    if (this.emitTimer) return;
    this.emitTimer = setTimeout(() => { this.emitTimer = undefined; this.deps.emit(this.state()); }, 500);
    this.emitTimer.unref?.();
  }

  private emitNow(): ClaudeQuotaState {
    if (this.emitTimer) { clearTimeout(this.emitTimer); this.emitTimer = undefined; }
    const s = this.state();
    this.deps.emit(s);
    return s;
  }

  private checkProfile(endpoint: WorkspaceEndpoint, force = false): Promise<void> {
    const machine = endpointKey(endpoint);
    const existing = this.deps.store.machineEntry(machine);
    if (!force && existing && existing.checkedAt > 0 && this.now() - existing.checkedAt < PROFILE_TTL_MS) {
      return Promise.resolve();
    }
    if (!force && this.now() < (this.retryAfter.get(machine) ?? 0)) return Promise.resolve();
    let pending = this.checks.get(machine);
    if (!pending) {
      // A missing profile or unavailable host must not launch another SSH command at every poll.
      this.retryAfter.set(machine, this.now() + 60_000);
      pending = this.deps.readProfile(endpoint)
        .then(profile => {
          if (profile?.email && this.deps.store.rememberProfile(machine, profile, this.now())) {
            this.retryAfter.delete(machine);
            this.emitSoon();
          }
        })
        .catch(() => undefined)
        .finally(() => { this.checks.delete(machine); });
      this.checks.set(machine, pending);
    }
    return pending;
  }

  async refresh(endpoints: WorkspaceEndpoint[]): Promise<ClaudeQuotaState> {
    await Promise.all(endpoints.map(ep => this.checkProfile(ep, true)));
    return this.emitNow();
  }

  observe(snapshot: {
    workspaceId: string;
    sessionId: string;
    paneId?: string;
    statusLine?: Pick<NativeStatusLineObservation, 'fiveHour' | 'sevenDay' | 'nonSubscriptionRoute'>;
    statusLineManaged?: boolean;
  }, workspace: WorkspaceEndpoint & { agent?: string }): void {
    if (workspace.agent && workspace.agent !== 'claude') return;
    const session = `${snapshot.workspaceId}\n${snapshot.sessionId}`, now = this.now();
    if (!snapshot.paneId) {
      if (this.running.delete(session)) this.emitSoon();
      return;
    }
    const appeared = touchSession(this.running, session, now);
    const endpoint: WorkspaceEndpoint = { kind: workspace.kind, ...(workspace.host && { host: workspace.host }), ...(workspace.port && { port: workspace.port }) };
    const machine = endpointKey(endpoint);
    const line = snapshot.statusLineManaged ? snapshot.statusLine : undefined;
    if (!line || line.nonSubscriptionRoute || (!line.fiveHour && !line.sevenDay)) return;
    void this.checkProfile(endpoint);
    const title = this.deps.title?.(snapshot.workspaceId, snapshot.sessionId);
    const changed = this.deps.store.observe(machine, {
      ...(line.fiveHour && { fiveHour: { ...line.fiveHour } }),
      ...(line.sevenDay && { sevenDay: { ...line.sevenDay } }),
      at: now,
      machine,
      workspaceId: snapshot.workspaceId,
      sessionId: snapshot.sessionId,
      ...(title && { title }),
    }, now);
    if (changed || appeared) this.emitSoon();
  }
}
