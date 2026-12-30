// Settings → Usage: the model requests each machine's CLIs (Claude Code, Codex, Antigravity) recorded, kept in userData/usage/ so that a scan
// reads only what was written since the last one (backend/usage-scan.ts), and summed into buckets for the page.
// A transcript Claude Code removed later (cleanupPeriodDays) keeps its requests here: the usage happened.
import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setImmediate as yieldToMain } from 'node:timers/promises';
import { promisify } from 'node:util';
import { gunzip, gzip } from 'node:zlib';
import type { HistoryTarget } from '../shared/types';
import { addToBuckets, PRICES, requestPricer, type UsageBucket, type UsageCli, type UsageMachineState, type UsageProgress, type UsageReport, type UsageRequest } from '../shared/usage';
import { compressed, usageBatches, usageSession, type UsageFileRead, type UsageListing, type UsageReadPlan } from '../backend/usage-scan';
import { USAGE_CLIS } from '../shared/usage';

type Row = [id: string, at: string, model: string, input: number, write5m: number, write1h: number, cacheRead: number, output: number, reasoning: number];
interface FileEntry { inode: string; size: number; consumed: number; cwd: string; state?: string; parent?: string; rows: Row[] }
interface MachineCache { version: 1; machine: string; cli: UsageCli; config: string; scannedAt?: number; files: Record<string, FileEntry> }

const toRow = (r: UsageRequest): Row => [r.id, r.at, r.model, r.input, r.cacheWrite5m, r.cacheWrite1h, r.cacheRead, r.output, r.reasoning];
const fromRow = ([id, at, model, input, cacheWrite5m, cacheWrite1h, cacheRead, output, reasoning]: Row): UsageRequest =>
  ({ id, at, model, input, cacheWrite5m, cacheWrite1h, cacheRead, output, reasoning });

export interface UsageScanner {
  list(target: HistoryTarget, cli: UsageCli): Promise<UsageListing>;
  read(target: HistoryTarget, plans: UsageReadPlan[], cli: UsageCli): Promise<UsageFileRead[]>;
}

/** The machine key the renderer uses (renderer/workspace-machines.ts machineKey). */
export function usageMachineKey(target: HistoryTarget): string {
  return target.kind === 'ssh' ? JSON.stringify(['ssh', target.host, target.port ?? null]) : 'local';
}

/** Which reads a listing needs against what is cached: new files from the start, grown ones from where the last read
 * stopped (with the state it left), replaced or shortened ones (another inode, smaller than read) again from the
 * start. A compressed file does not change: it is read once, whole. */
export function usagePlans(listing: UsageListing, files: Record<string, FileEntry>): UsageReadPlan[] {
  return listing.files.flatMap(file => {
    const entry = files[file.path];
    if (compressed(file.path)) return entry && entry.inode === file.inode ? [] : [{ path: file.path, offset: 0, size: file.size }];
    if (!entry || entry.inode !== file.inode || file.size < entry.consumed) return file.size ? [{ path: file.path, offset: 0, size: file.size }] : [];
    return file.size > entry.consumed ? [{ path: file.path, offset: entry.consumed, size: file.size, ...(entry.state && { state: entry.state }) }] : [];
  });
}

const MIN_RESCAN_MS = 60_000;
const compress = promisify(gzip);
const decompress = promisify(gunzip);
const MAX_PARALLEL_MACHINES = 4;

export class UsageService {
  private loading?: Promise<void>;
  private progress?: NodeJS.Timeout;
  private revision = 0;
  private refreshing = 0;
  private buckets = new Map<string, UsageBucket[]>();
  private unsaved = new Set<string>();
  private caches = new Map<string, MachineCache>();
  private states = new Map<string, UsageMachineState>();
  private running = new Map<string, Promise<void>>();
  private writes: Promise<void> = Promise.resolve();
  constructor(private readonly directory: string, private readonly scanner: UsageScanner, private readonly emit: (progress: UsageProgress) => void) {}

  private fileFor(machine: string, cli: UsageCli) {
    return path.join(this.directory, `${cli}-${createHash('sha256').update(machine).digest('hex').slice(0, 16)}.json.gz`);
  }

  /** The first Usage tab and its concurrent refresh share this read. Normal chat never loads these files. */
  load(): Promise<void> {
    return this.loading ??= this.loadCaches();
  }

  private async loadCaches(): Promise<void> {
    let names: string[] = [];
    try { names = await readdir(this.directory); } catch { return; }
    for (const name of names.filter(item => item.endsWith('.json.gz'))) {
      try {
        const cache = JSON.parse((await decompress(await readFile(path.join(this.directory, name)))).toString('utf8')) as MachineCache;
        if (cache?.version !== 1 || typeof cache.machine !== 'string' || !cache.files || typeof cache.files !== 'object') continue;
        if (!USAGE_CLIS.includes(cache.cli)) continue;
        this.buckets.set(`${cache.cli}\0${cache.machine}`, await aggregate(cache));
        this.revision++;
        this.caches.set(`${cache.cli}\0${cache.machine}`, cache);
        this.states.set(`${cache.cli}\0${cache.machine}`, { machine: cache.machine, cli: cache.cli, state: 'ok', scannedAt: cache.scannedAt, ...counts(cache) });
      } catch { /* an unreadable cache is read again from the transcripts */ }
    }
  }

  /** Scans the machines (those scanned within the last minute only when forced). Resolves when all are done. */
  async refresh(targets: HistoryTarget[], force = false): Promise<UsageReport> {
    await this.load();
    const queue = new Map(targets.map(target => [usageMachineKey(target), target])).values();
    this.refreshing++;
    try {
      await Promise.all(Array.from({ length: Math.min(MAX_PARALLEL_MACHINES, targets.length) }, async () => {
        for (const target of queue) for (const cli of USAGE_CLIS) await this.scan(target, cli, force);
      }));
    } finally {
      // running can briefly empty between CLIs of the same machine. That is not the end of a refresh.
      this.refreshing--;
      if (!this.refreshing && this.progress) this.publish(true);
    }
    return this.report();
  }

  // One refresh may start and finish dozens of machines at once. Publish progress at most
  // ten times per second, and the final result immediately when the last scan completes.
  private publish(done = false): void {
    if (done) {
      clearTimeout(this.progress);
      this.progress = undefined;
      this.emit(this.status());
    } else {
      this.progress ??= setTimeout(() => this.publish(true), 100);
    }
  }

  private scan(target: HistoryTarget, cli: UsageCli, force: boolean): Promise<void> {
    const machine = usageMachineKey(target), key = `${cli}\0${machine}`;
    const pending = this.running.get(key);
    if (pending) return pending;
    const last = this.caches.get(key)?.scannedAt;
    if (!force && last && Date.now() - last < MIN_RESCAN_MS && this.states.get(key)?.state === 'ok') return Promise.resolve();
    const run = this.scanMachine(target, machine, cli).finally(() => { this.running.delete(key); this.publish(); });
    this.running.set(key, run);
    return run;
  }

  private async scanMachine(target: HistoryTarget, machine: string, cli: UsageCli): Promise<void> {
    const key = `${cli}\0${machine}`;
    this.states.set(key, { ...this.states.get(key), machine, cli, state: 'scanning', error: undefined });
    this.publish();
    try {
      const listing = await this.scanner.list(target, cli);
      let unreadable = 0;
      const previous = this.caches.get(key);
      let changed = !previous || previous.config !== listing.config;
      // Stage the scan. A failed batch must not leave the cached report and the read offsets out of sync.
      const cache: MachineCache = { version: 1, machine, cli, config: listing.config,
        files: changed ? {} : { ...previous!.files } };
      const sizes = new Map(listing.files.map(file => [file.path, file]));
      for (const batch of usageBatches(usagePlans(listing, cache.files))) {
        for (const read of await this.scanner.read(target, batch, cli)) {
          const stat = sizes.get(read.path)!, plan = batch.find(item => item.path === read.path)!;
          if (read.missing) continue;
          if (read.unreadable) { unreadable++; continue; }
          changed = true;
          const old = plan.offset ? cache.files[read.path] : undefined;
          cache.files[read.path] = { inode: stat.inode, size: stat.size, consumed: compressed(read.path) ? stat.size : read.consumed,
            cwd: read.cwd || old?.cwd || '', ...(read.state && { state: read.state }), rows: [...old?.rows ?? [], ...read.requests.map(toRow)] };
        }
      }
      // What the CLI's own index adds (Antigravity: the folder and the parent conversation).
      for (const [file, meta] of Object.entries(listing.meta ?? {})) {
        const entry = cache.files[file];
        if (!entry) continue;
        if ((meta.cwd && meta.cwd !== entry.cwd) || (meta.parent && meta.parent !== entry.parent)) {
          changed = true;
          cache.files[file] = { ...entry, cwd: meta.cwd || entry.cwd, parent: meta.parent || entry.parent };
        }
      }
      if (changed) {
        this.buckets.set(key, await aggregate(cache));
        this.revision++;
        this.unsaved.add(key);
      }
      cache.scannedAt = Date.now();
      this.caches.set(key, cache);
      this.states.set(key, { machine, cli, state: 'ok', scannedAt: cache.scannedAt, ...counts(cache), ...(unreadable && { unreadable }) });
      if (this.unsaved.has(key)) {
        await this.save(cache);
        this.unsaved.delete(key);
      }
    } catch (error) {
      this.states.set(key, { ...this.states.get(key), machine, cli, state: 'error', error: error instanceof Error ? error.message : String(error) });
    }
  }

  private save(cache: MachineCache): Promise<void> {
    const file = this.fileFor(cache.machine, cache.cli);
    this.writes = this.writes.catch(() => {}).then(async () => {
      await mkdir(this.directory, { recursive: true, mode: 0o700 });
      const contents = await compress(JSON.stringify(cache));
      await writeFile(`${file}.tmp`, contents, { mode: 0o600 });
      await rename(`${file}.tmp`, file);
    });
    return this.writes;
  }

  private status(): UsageProgress {
    return { revision: this.revision, machines: [...this.states.values()] };
  }

  report(): UsageReport {
    return { ...this.status(), buckets: [...this.buckets.values()].flat(),
      pricesFetchedAt: PRICES.fetchedAt, priceSource: PRICES.source };
  }

  flush(): Promise<void> { return this.writes.catch(() => {}); }
}

/** Each request counts once per machine and CLI, including resumed copies and continuation
 * blocks. Keep this work out of status-only updates. Yield during large cold builds. */
async function aggregate(cache: MachineCache): Promise<UsageBucket[]> {
  const buckets = new Map<string, UsageBucket>();
  const counted = new Set<string>();
  const cost = requestPricer(cache.cli);
  let rows = 0;
  for (const [file, entry] of Object.entries(cache.files).sort(([a], [b]) => a.localeCompare(b))) {
    const base = { machine: cache.machine, cli: cache.cli, cwd: entry.cwd, session: usageSession(cache.cli, file, entry.state, entry.parent) };
    for (const row of entry.rows) {
      if (++rows % 2048 === 0) await yieldToMain();
      if (counted.has(row[0])) continue;
      counted.add(row[0]);
      const request = fromRow(row);
      addToBuckets(buckets, base, request, cost(request));
    }
  }
  return [...buckets.values()];
}

function counts(cache: MachineCache) {
  const files = Object.values(cache.files);
  return { files: files.length, requests: files.reduce((sum, entry) => sum + entry.rows.length, 0) };
}
