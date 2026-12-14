import { reportDiagnostic } from './diagnostics';
import type { ArtifactReference, ArtifactReferenceResult, ArtifactResolution, Workspace } from '../shared/types';

const HIT_TTL = 30_000;
const RETRY_TTL = 2000;
/** A check that gave no answer (the machine did not answer in time, was not reachable yet, or its search
 * was cut short) is asked again while a link still waits for it: Lectern just opened, a whole transcript
 * checked at once, is when that happens, and nothing else would ever ask again. */
const RETRY_DELAYS = [2000, 5000, 15_000, 30_000, 60_000];
// Share the previous per-transcript budget across the window. Paths can be long,
// and repeated transcripts should not make memory grow for the life of the app.
const CACHE_LIMIT = 2048;
const encoder = new TextEncoder();

type Resolve = (id: string, references: ArtifactReference[], identity: string) => Promise<ArtifactReferenceResult[]>;
/** A batch without an answer for `unanswered` of its references (`error`: the check failed). */
type Unanswered = (report: { workspaceId: string; references: number; unanswered: number; error?: string; retry: number }) => void;
type Listener = (match: ArtifactResolution) => void;
interface Entry {
  key: string;
  reference: ArtifactReference;
  /** Checks in a row that gave no answer (RETRY_DELAYS). */
  retries: number;
  retry?: ReturnType<typeof setTimeout>;
  bytes: number;
  match?: ArtifactResolution;
  expires: number;
  pending: boolean;
  listeners: Set<Listener>;
  release: () => void;
}

function candidate(path: string, cwd?: string) {
  if (!path || path.length > 4096) return undefined;
  const pathBytes = encoder.encode(path).length;
  if (pathBytes > 4096) return undefined;
  const cwdBytes = cwd && cwd.length <= 4096 ? encoder.encode(cwd).length : Infinity;
  return cwd && cwdBytes <= 4096
    ? { key: cwd + '\0' + path, reference: { path, cwd }, bytes: cwdBytes + pathBytes }
    : { key: path, reference: path, bytes: pathBytes };
}

export class ArtifactReferenceCache {
  private readonly lookups = new Map<string, ReturnType<ArtifactReferenceCache['makeLookup']>>();
  private readonly recent = new Set<Entry>();
  private identities?: Set<string>;

  constructor(private readonly resolve: Resolve, private readonly now = Date.now, private readonly limit = CACHE_LIMIT,
    private readonly retryDelays: readonly number[] = RETRY_DELAYS, private readonly unanswered?: Unanswered) {}

  forWorkspace(id: string, identity: string) {
    let lookup = this.lookups.get(identity);
    if (!lookup) {
      lookup = this.makeLookup(id, identity);
      this.lookups.set(identity, lookup);
    }
    return lookup;
  }

  syncWorkspaces(workspaces: readonly Workspace[]) {
    this.identities = new Set(workspaces.map(workspace => JSON.stringify(workspace)));
    for (const [identity, lookup] of this.lookups) {
      if (this.identities.has(identity)) continue;
      this.lookups.delete(identity);
      lookup.invalidate();
    }
  }

  private touch(entry: Entry) {
    this.recent.delete(entry);
    this.recent.add(entry);
    if (this.recent.size <= this.limit) return;
    const oldest = this.recent.values().next().value!;
    this.recent.delete(oldest);
    oldest.release();
  }

  private makeLookup(id: string, identity: string) {
    const entries = new Map<string, Entry>(), queue = new Set<Entry>();
    let invalidated = false, running = false, pending = 0;
    const allowed = () => !invalidated && (!this.identities || this.identities.has(identity));
    const enqueue = (entry: Entry) => {
      pending++;
      entry.pending = true;
      queue.add(entry);
      if (!running) { running = true; queueMicrotask(() => void drain()); }
    };
    // Asked again later while a link still shows it, a few times, further apart each time.
    /** Whether it is asked again (false: no tries left). */
    const retryLater = (entry: Entry): boolean => {
      const delay = this.retryDelays[entry.retries++];
      if (delay === undefined) return false;
      if (entry.retry) return true;
      entry.retry = setTimeout(() => {
        entry.retry = undefined;
        if (allowed() && entries.get(entry.key) === entry && entry.listeners.size && !entry.pending) enqueue(entry);
      }, delay);
      (entry.retry as { unref?: () => void }).unref?.();
      return true;
    };

    // Batch the visible transcript(s) and keep requests deduplicated even if
    // their last observer unmounts before the target machine answers.
    const drain = async () => {
      while (queue.size && allowed()) {
        const batch: Entry[] = [];
        let bytes = 0;
        for (const entry of queue) {
          if (batch.length >= 32 || bytes + entry.bytes > 16384) break;
          batch.push(entry);
          queue.delete(entry);
          bytes += entry.bytes;
        }
        let results: ArtifactReferenceResult[] = [], error: string | undefined;
        try { results = await this.resolve(id, batch.map(entry => entry.reference), identity); }
        catch (caught) { error = (caught instanceof Error ? caught.message : String(caught)).slice(0, 300); /* The last answer stays. */ }
        if (!allowed()) break;
        const open = batch.filter((_entry, index) => results[index] === undefined).length;
        if (open) this.unanswered?.({ workspaceId: id, references: batch.length, unanswered: open, ...(error && { error }), retry: Math.max(...batch.map(entry => entry.retries)) });
        batch.forEach((entry, index) => {
          const result = results[index], previous = entry.match;
          const match = result === undefined ? previous ?? null : result;
          entry.pending = false;
          pending--;
          entry.expires = this.now() + (result && result !== 'missing' ? HIT_TTL : RETRY_TTL);
          this.touch(entry);
          // Never answered and asked again: still unknown (a link shows it as written meanwhile); no tries left, not found.
          if (result === undefined) { if (retryLater(entry) && previous === undefined) return; } else entry.retries = 0;
          if (previous === match || previous && match && typeof previous === 'object' && typeof match === 'object' && previous.path === match.path) return;
          entry.match = match;
          for (const listener of entry.listeners) listener(match);
        });
      }
      running = false;
    };

    return {
      peek: (path: string, cwd?: string) => {
        const ref = candidate(path, cwd);
        return ref && allowed() ? entries.get(ref.key)?.match : undefined;
      },
      watch: (path: string, cwd: string | undefined, listener: Listener) => {
        const ref = candidate(path, cwd);
        if (!ref || !allowed()) { listener(null); return; }
        const { key, reference, bytes } = ref;
        let entry = entries.get(key);
        if (!entry) {
          if (pending >= CACHE_LIMIT) { listener(null); return; }
          entry = { key, reference, bytes, retries: 0, expires: 0, pending: false, listeners: new Set(), release: () => {
            const current = entries.get(key);
            // An evicted answer can still serve its mounted links.
            if (current && !current.listeners.size && !current.pending && !this.recent.has(current)) entries.delete(key);
          } };
          entries.set(key, entry);
        }
        const subscription = (match: ArtifactResolution) => listener(match);
        entry.listeners.add(subscription);
        if (entry.match !== undefined) {
          this.touch(entry);
          listener(entry.match);
        }
        if (!entry.pending && entry.expires <= this.now() && pending < CACHE_LIMIT) enqueue(entry);
        return () => { entry.listeners.delete(subscription); entry.release(); };
      },
      invalidate: () => {
        invalidated = true;
        queue.clear();
        for (const entry of entries.values()) {
          clearTimeout(entry.retry);
          this.recent.delete(entry);
          for (const listener of entry.listeners) listener(null);
          entry.listeners.clear();
        }
        entries.clear();
      },
    };
  }
}

export const artifactReferences = new ArtifactReferenceCache((id, references, identity) =>
  window.desktop.resolveArtifactReferences(id, references, identity), Date.now, CACHE_LIMIT, RETRY_DELAYS,
  report => reportDiagnostic({ kind: 'action', message: `file links unanswered: ${report.unanswered}/${report.references}, retry ${report.retry}${report.error ? `: ${report.error}` : ''}` }));
