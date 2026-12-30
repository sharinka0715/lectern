import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import type { Backend } from '../backend';
import { diagnostic, errorDetails } from '../diagnostics';
import { EFFORT_LEVELS, type EffortLevel, type ModelCatalog, type ModelCatalogState } from '../shared/model-catalog';
import type { Workspace } from '../shared/types';
import { t } from '../shared/i18n';

export const settingKinds = ['model', 'effort'] as const;

/** A machine's model list plus option IDs that stay the same while the app runs,
 * so a menu the renderer holds still names the same row when it is clicked. */
export interface CatalogEntry {
  catalog?: ModelCatalog;
  error?: string;
  loading?: Promise<ModelCatalog>;
  /** Bumped when launch preferences change, so a read started before is redone. */
  generation: number;
  /** Asked to read again while a read ran: one more read follows it. */
  again?: boolean;
  rowIds: string[];
  effortIds: Record<EffortLevel, string>;
}

/** How long switches stay quiet before the machine's lists are read again (refreshMachineSoon). */
export const REFRESH_SETTLE_MS = 1500;
const later = (fire: () => void, ms: number) => { const timer = setTimeout(fire, ms); timer.unref?.(); return timer; };
/** The machine part of catalogKey: every configuration file of one machine starts with it. */
const machineKey = (workspace: Workspace) => catalogKey(workspace).slice(0, -'null]'.length);

/** One configuration of Claude Code on one machine: the endpoint, and the
 * conversation's optional settings file. */
export function catalogKey(workspace: Workspace, file: string | null = null): string {
  // Each CLI lists its own models on the same machine: Workspace.agent (shared/cli-kinds.ts), null for Claude Code.
  return JSON.stringify([workspace.kind, workspace.kind === 'ssh' ? workspace.host : null, workspace.kind === 'ssh' ? workspace.port ?? null : null,
    workspace.agent ?? null, file]);
}

/** Model and effort lists read once per machine and configuration through the
 * SDK probe (no tmux pane), on startup or the first successful connection, and
 * kept until the app quits, except that a model or effort switched in a
 * conversation reads the machine's lists again (Claude Code saves the switch as
 * the default of new sessions). A failed read is retried only when asked again. */
export class ModelCatalogs extends EventEmitter {
  private readonly entries = new Map<string, CatalogEntry>();
  /** When each machine's lists were last asked to be read again (refreshMachine). */
  private readonly refreshedAt = new Map<string, number>();
  /** Reads waiting for switches to settle (refreshMachineSoon), by machine. */
  private readonly soon = new Map<string, { workspace: Workspace; timer: ReturnType<typeof setTimeout> }>();
  /** Switches typing now (hold). */
  private holds = 0;
  /** refreshMachineSoon's wait (tests shorten it). */
  settleMs = REFRESH_SETTLE_MS;
  private closed = false;

  constructor(private readonly backend: Pick<Backend, 'probeModelCatalog'>) { super(); }

  private entry(workspace: Workspace, file: string | null): CatalogEntry {
    const key = catalogKey(workspace, file);
    let entry = this.entries.get(key);
    if (!entry) {
      entry = { generation: 0, rowIds: [], effortIds: Object.fromEntries(EFFORT_LEVELS.map(level => [level, randomUUID()])) as Record<EffortLevel, string> };
      this.entries.set(key, entry);
    }
    return entry;
  }

  get(workspace: Workspace, file: string | null = null): CatalogEntry | undefined {
    return this.entries.get(catalogKey(workspace, file));
  }

  state(workspace: Workspace, file: string | null = null): ModelCatalogState {
    const entry = this.get(workspace, file);
    if (entry?.catalog) return { status: 'ready', catalog: entry.catalog };
    if (entry?.error && !entry.loading) return { status: 'failed', error: entry.error };
    return { status: 'loading' };
  }

  // A catalog can back many tabs. Keep the subscribers scoped to its machine,
  // CLI and settings file so that an unrelated probe never wakes these tabs.
  private readonly subscribers = new WeakMap<CatalogEntry, Set<() => void>>();
  subscribe(workspace: Workspace, file: string | null, notify: () => void) {
    const entry = this.entry(workspace, file);
    let listeners = this.subscribers.get(entry);
    if (!listeners) this.subscribers.set(entry, listeners = new Set());
    listeners.add(notify);
    return () => { listeners.delete(notify); };
  }
  private notify(entry: CatalogEntry) {
    const listeners = this.subscribers.get(entry);
    if (listeners) for (const listener of [...listeners]) listener();
  }

  /** The cached list, or one probe shared by every concurrent caller. */
  read(workspace: Workspace, file: string | null = null): Promise<ModelCatalog> {
    if (this.closed) return Promise.reject(new Error(t('main.appQuitting')));
    const entry = this.entry(workspace, file);
    if (entry.catalog) return Promise.resolve(entry.catalog);
    if (entry.loading) return entry.loading;
    return this.start(workspace, entry, file);
  }

  private start(workspace: Workspace, entry: CatalogEntry, file: string | null): Promise<ModelCatalog> {
    const loading = this.probe(workspace, entry, file).finally(() => {
      entry.loading = undefined;
      if (this.closed) return;
      this.notify(entry);
      if (entry.again) {
        entry.again = false;
        void this.start(workspace, entry, file).catch(() => {});
      }
    });
    entry.loading = loading;
    this.notify(entry);
    return loading;
  }

  /** Read the list again in the background; the cached one stays until the new one is in (a
   * failed read keeps it). Asked while a read runs, one more read follows that one. */
  refresh(workspace: Workspace, file: string | null = null): void {
    if (this.closed) return;
    const entry = this.entry(workspace, file);
    if (entry.loading) { entry.again = true; return; }
    void this.start(workspace, entry, file).catch(() => {});
  }

  /** Every list of the machine that was asked for, whatever its configuration file: a switch is
   * saved in the user's own settings, under every one. `unlessWithinMs`: not when the machine's
   * lists were asked to be read again that recently (one switch seen twice). */
  refreshMachine(workspace: Workspace, unlessWithinMs = 0): void {
    const machine = machineKey(workspace), now = Date.now();
    this.cancelSoon(machine);
    if (unlessWithinMs && now - (this.refreshedAt.get(machine) ?? -Infinity) < unlessWithinMs) return;
    this.refreshedAt.set(machine, now);
    for (const [key, entry] of this.entries) {
      if (!key.startsWith(machine) || !entry.catalog && !entry.loading) continue;
      this.refresh(workspace, JSON.parse(key).at(-1) as string | null);
    }
  }

  /** refreshMachine once switches have settled: `afterMs` after the last call and no switch still
   * typing (`hold`). A run of switches reads once, and the probe (a Claude Code process of its own)
   * does not compete with the keys of the next switch. Already asked within `unlessWithinMs`: not again. */
  refreshMachineSoon(workspace: Workspace, { afterMs = this.settleMs, unlessWithinMs = 0 } = {}): void {
    if (this.closed) return;
    const machine = machineKey(workspace);
    if (unlessWithinMs && !this.soon.has(machine) && Date.now() - (this.refreshedAt.get(machine) ?? -Infinity) < unlessWithinMs) return;
    this.cancelSoon(machine);
    const fire = () => {
      if (this.holds > 0) { this.soon.set(machine, { workspace, timer: later(fire, afterMs) }); return; }
      this.soon.delete(machine);
      this.refreshMachine(workspace);
    };
    this.soon.set(machine, { workspace, timer: later(fire, afterMs) });
  }
  private cancelSoon(machine: string) {
    clearTimeout(this.soon.get(machine)?.timer);
    this.soon.delete(machine);
  }
  /** A switch types into a conversation: a pending read waits until `release`. */
  hold(): () => void {
    this.holds++;
    let released = false;
    return () => { if (!released) { released = true; this.holds--; } };
  }

  /** The list once the reads in flight (and those queued after them) are done; a read waiting for
   * switches to settle starts at once (a new chat checks its choices against the new defaults). */
  async settled(workspace: Workspace, file: string | null = null): Promise<ModelCatalog | undefined> {
    const pending = this.soon.get(machineKey(workspace));
    if (pending) this.refreshMachine(pending.workspace);
    const entry = this.get(workspace, file);
    while (entry?.loading && !this.closed) await entry.loading.catch(() => {});
    return entry?.catalog;
  }

  /** One probe; if launch preferences changed while it ran (a list read with
   * the old dynamic-workflows setting), it reads again before anyone sees it. */
  private probe(workspace: Workspace, entry: CatalogEntry, file: string | null): Promise<ModelCatalog> {
    const generation = entry.generation;
    return Promise.resolve().then(() => this.backend.probeModelCatalog(workspace, file)).then(catalog => {
      if (this.closed) throw new Error(t('main.appQuitting'));
      if (entry.generation !== generation) return entry.catalog ?? this.probe(workspace, entry, file);
      entry.catalog = catalog;
      entry.error = undefined;
      // Rows keep their IDs if the same list is read again (a configuration change).
      entry.rowIds = catalog.models.map((_, index) => entry.rowIds[index] ?? randomUUID());
      // For the new-chat pickers, which hold the list they were given.
      this.emit('updated', entry);
      return catalog;
    }, error => {
      if (!this.closed && entry.generation !== generation) return entry.catalog ?? this.probe(workspace, entry, file);
      entry.error = error instanceof Error ? error.message : String(error);
      diagnostic.event('settings.model_catalog.failed', { workspaceId: workspace.id, error: errorDetails(error) }, 'warn');
      throw error;
    });
  }

  /** Use the same probe result the user just authorized in the settings editor. */
  remember(workspace: Workspace, file: string | null, catalog: ModelCatalog) {
    const entry = this.entry(workspace, file);
    entry.generation++;
    entry.error = undefined;
    entry.catalog = catalog;
    entry.rowIds = catalog.models.map((_, index) => entry.rowIds[index] ?? randomUUID());
    this.notify(entry);
    this.emit('updated', entry);
  }

  /** Read in the background unless a list is cached, loading, or failed before. */
  warm(workspace: Workspace, file: string | null = null): void {
    const entry = this.get(workspace, file);
    if (this.closed || entry?.catalog || entry?.loading || entry?.error) return;
    void this.read(workspace, file).catch(() => {});
  }

  /** Launch preferences changed (dynamic workflows): read again, keeping row IDs.
   * A read in flight is redone with the new preferences. */
  refreshAll(): void {
    for (const entry of this.entries.values()) {
      entry.generation += 1;
      entry.catalog = undefined;
      entry.error = undefined;
      this.notify(entry);
    }
  }

  async dispose(): Promise<void> {
    this.closed = true;
    for (const machine of [...this.soon.keys()]) this.cancelSoon(machine);
    this.removeAllListeners();
    await Promise.allSettled([...this.entries.values()].map(entry => entry.loading));
    this.entries.clear();
  }
}
