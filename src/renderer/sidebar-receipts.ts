import type { ReplyBaselines, SessionInfo, TranscriptPosition, Workspace } from '../shared/types';

/** `lectern`: when a scan last saw a Lectern pane run the conversation (ms). `legacy`: an unread mark saved before
 * 0.5.1, which counted replies however the conversation ran: shown again only if a Lectern pane runs the conversation
 * at its next scan, else dropped. */
type Receipt = TranscriptPosition & { seen: number; unread?: number; lectern?: number; legacy?: true };
const visibleMark = (r?: Receipt) => r?.unread !== undefined && !r.legacy;
type SavedEntry = [id: string, receipt: Receipt | null, manuallyUnread?: true];
const validOffset = (n: unknown): n is number => Number.isSafeInteger(n) && Number(n) >= 0;
const missing: NonNullable<SessionInfo['replyProgress']> = { inode: 'missing', offset: 0 };
/** A reply found finished this long after a scan last saw a Lectern pane run the conversation still counts as the
 * pane's: it ended before the pane closed, between two scans of the folder (one with a running conversation is read
 * every 10 seconds). */
export const PANE_GRACE_MS = 60_000;
/** How often a running conversation's `lectern` time is saved again. */
const STAMP_MS = 10_000;

/** Lectern runs the conversation now: a pane it started, or one the user bound to it. Discovery gives a conversation
 * a pane only then; one running in a terminal of the user's own, or only saved, has none. Only such conversations
 * are Lectern's to mark unread (user 2026-12-15: what runs elsewhere is not Lectern's business). */
export const lecternRuns = (session: Pick<SessionInfo, 'paneId'>) => !!session.paneId;

/** One workspace's durable, content-free positions. Absence from a scan does not
 * delete a receipt: an SSH mount or a limited listing may reappear later. A reply marks its
 * conversation unread only when it ended while a Lectern pane ran it (lecternRuns); the mark
 * then stays after the pane is gone, until the conversation is read. */
export class ReplyReceipts {
  private entries = new Map<string, Receipt>();
  private manuallyUnread = new Set<string>();
  // Discovery replaces, never mutates, session lists. Do not rescan every
  // other folder for each loading transition, or keep retired lists alive.
  private projected?: WeakMap<readonly SessionInfo[], ReadonlySet<string>>;
  unreadFor(sessions: readonly SessionInfo[]): ReadonlySet<string> {
    const cached = this.projected?.get(sessions);
    if (cached) return cached;
    const ids = new Set<string>();
    for (const session of sessions) if (this.unread(session.id)) ids.add(session.id);
    (this.projected ??= new WeakMap()).set(sessions, ids);
    return ids;
  }

  private record(id: string, receipt: Receipt) {
    if (this.projected && visibleMark(this.entries.get(id)) !== visibleMark(receipt)) this.projected = undefined;
    this.entries.set(id, receipt);
  }

  private includesMarksOf(other: ReplyReceipts) {
    for (const id of other.manuallyUnread) if (!this.unread(id)) return false;
    for (const [id, receipt] of other.entries) if (visibleMark(receipt) && !this.unread(id)) return false;
    return true;
  }

  sameMarks(other: ReplyReceipts) {
    return this.includesMarksOf(other) && other.includesMarksOf(this);
  }
  /** `legacy`: saved by a version before 0.5.1 (sidebar-receipts.v1). */
  constructor(saved?: string, legacy = false) {
    if (saved) try {
      for (const [id, r, manual] of JSON.parse(saved)) {
        if (typeof id !== 'string') continue;
        if (r && typeof r.inode === 'string' && validOffset(r.offset) && validOffset(r.seen) &&
            (r.unread === undefined || validOffset(r.unread) && r.unread > r.seen)) {
          const { inode, offset, seen, unread } = r as Receipt, lectern = !legacy && validOffset(r.lectern) && r.lectern > 0 ? r.lectern : undefined;
          this.entries.set(id, { inode, offset, seen, ...(unread !== undefined && { unread }), ...(lectern && { lectern }),
            ...(unread !== undefined && (legacy || r.legacy === true) && { legacy: true as const }) });
        }
        if (manual === true) this.manuallyUnread.add(id);
      }
    } catch { /* Invalid preferences are not evidence of a reply. */ }
  }
  serialize() {
    // Keep the existing pair for transcript positions. A manual flag can
    // stand on its own before this chat has a scanned position.
    const rows = Array.from(this.entries, ([id, r]): SavedEntry => this.manuallyUnread.has(id) ? [id, r, true] : [id, r]);
    for (const id of this.manuallyUnread) if (!this.entries.has(id)) rows.push([id, null, true]);
    return JSON.stringify(rows);
  }
  baselines(): ReplyBaselines {
    return Object.fromEntries(Array.from(this.entries, ([id, r]) => [id, { inode: r.inode, offset: Math.max(r.offset, r.seen) }]));
  }
  /** A mark saved before 0.5.1 shows only once a scan finds a Lectern pane running the conversation. */
  unread(id: string) {
    return this.manuallyUnread.has(id) || visibleMark(this.entries.get(id));
  }

  setUnread(id: string, unread: boolean): boolean {
    if (unread) {
      if (this.manuallyUnread.has(id)) return false;
      this.manuallyUnread.add(id);
      this.projected = undefined;
      return true;
    }
    const manual = this.revisit(id);
    const r = this.entries.get(id);
    if (r?.unread === undefined) return manual;
    const { legacy: _legacy, unread: _unread, ...rest } = r;
    this.record(id, { ...rest, seen: Math.max(r.seen, r.offset, r.unread) });
    return true;
  }

  /** An explicit open clears the marker. Automatic reads only advance receipts. */
  revisit(id: string) {
    if (!this.manuallyUnread.delete(id)) return false;
    this.projected = undefined;
    return true;
  }

  /** A folder scan's sighting of the conversation (`now`: this machine's clock, ms). Its replies finished since the
   * last sighting mark it unread only when a Lectern pane runs it (lecternRuns), or ran it at a sighting within
   * PANE_GRACE_MS (the reply ended before the pane closed). Otherwise the receipt only moves past them: a conversation
   * run in a terminal of the user's own, or one Lectern ran before, gets no mark from replies there. */
  observe(session: SessionInfo, now = Date.now()): boolean {
    const runs = lecternRuns(session);
    const p = session.replyProgress ?? (!session.path && runs ? missing : undefined);
    const old = this.entries.get(session.id);
    let r: Receipt | undefined = old && { ...old };
    if (r?.legacy) {
      // Saved before 0.5.1: kept for a conversation a Lectern pane runs now, else its reply is taken as read.
      delete r.legacy;
      if (!runs && r.unread !== undefined) { r.seen = Math.max(r.seen, r.unread); delete r.unread; }
    }
    // An empty pre-JSONL pane can acquire a real file. A temporarily missing
    // file on a previously seen pane is not a new conversation or a read.
    if (p && !(p.inode === 'missing' && old)) {
      const counts = runs || (old?.lectern !== undefined && now - old.lectern >= 0 && now - old.lectern <= PANE_GRACE_MS);
      const fresh = !r || r.inode !== p.inode || p.reset;
      // Discovery reports the newest reply finished past the last position seen; one ending at or before the end of
      // the file seen last time came from a cached read (agy, Codex history) and was weighed then.
      const done = counts && p.completedThrough !== undefined && (fresh || p.completedThrough > r!.offset) ? p.completedThrough : undefined;
      if (fresh || !r)
        r = { inode: p.inode, offset: p.offset, seen: done === undefined ? p.offset : 0, ...(old?.lectern && { lectern: old.lectern }) };
      r.offset = Math.max(r.offset, p.offset);
      if (done !== undefined && done > r.seen) r.unread = Math.max(r.unread ?? 0, done);
    }
    if (!r) return false;
    if (runs && (r.lectern === undefined || now - r.lectern >= STAMP_MS || now < r.lectern)) r.lectern = now;
    if (old && old.inode === r.inode && old.offset === r.offset && old.unread === r.unread && old.seen === r.seen
      && old.lectern === r.lectern && old.legacy === r.legacy) return false;
    this.record(session.id, r);
    return true;
  }
  hasFile(id: string, inode: string) { return this.entries.get(id)?.inode === inode; }
  read(id: string, p: TranscriptPosition): boolean {
    if (!validOffset(p.offset)) return false;
    const old = this.entries.get(id);
    if (old && p.inode === 'missing') return false;
    const r: Receipt = old?.inode === p.inode ? { ...old } : { inode: p.inode, offset: p.offset, seen: 0, ...(old?.lectern && { lectern: old.lectern }) };
    if (old?.inode === p.inode && p.offset <= r.seen) return false;
    r.seen = Math.max(r.seen, p.offset);
    if (r.unread !== undefined && r.unread <= r.seen) { delete r.unread; delete r.legacy; }
    this.record(id, r);
    return true;
  }
}

// One window can be reading at most one chat. Keep the latest offset in memory
// and cap full-workspace writes during continuous generation, even if it never pauses.
let queued: {
  scope: string; receipts: ReplyReceipts; id: string; position: TranscriptPosition;
  timer: ReturnType<typeof setTimeout>;
} | undefined;
function cancelRead(scope: string) {
  if (queued?.scope !== scope) return;
  clearTimeout(queued.timer);
  queued = undefined;
}
export function flushTreeReads() {
  if (queued) store(queued.scope, queued.receipts);
}

const ledgers = new Map<string, { scope: string; receipts: ReplyReceipts }>();
const listeners = new Set<() => void>();
export function onReceiptChange(fn: () => void) { listeners.add(fn); return () => { listeners.delete(fn); }; }
/** v2 (0.5.1): marks only for replies a Lectern pane ran; v1 marked any conversation's (ReplyReceipts' `legacy`). */
function storageKey(scope: string, version = 2) { return `lectern.sidebar-receipts.v${version}:${scope}`; }
function store(scope: string, receipts: ReplyReceipts) {
  cancelRead(scope);
  try { localStorage.setItem(storageKey(scope), receipts.serialize()); } catch { /* Read-only profile. */ }
}
export function workspaceReceipts(ws: Workspace) {
  // Keep the old null slot so previously read conversations stay read.
  const scope = JSON.stringify([ws.id, ws.kind, ws.host, ws.port, ws.cwd, null]);
  let entry = ledgers.get(ws.id);
  if (entry?.scope !== scope) {
    if (entry && queued?.scope === entry.scope) flushTreeReads();
    let saved: string | undefined, legacy: string | undefined;
    try {
      saved = localStorage.getItem(storageKey(scope)) ?? undefined;
      if (saved === undefined) legacy = localStorage.getItem(storageKey(scope, 1)) ?? undefined;
    } catch { /* No persistent storage. */ }
    entry = { scope, receipts: new ReplyReceipts(saved ?? legacy, legacy !== undefined) };
    ledgers.set(ws.id, entry);
    if (legacy !== undefined) {
      // Moved over once: what was read stays read, its unread marks wait for the next scan (ReplyReceipts.observe).
      store(scope, entry.receipts);
      try { localStorage.removeItem(storageKey(scope, 1)); } catch { /* Read-only profile. */ }
    }
  }
  return entry;
}
export function observeTreeSessions(ws: Workspace, sessions: SessionInfo[]) {
  const { scope, receipts } = workspaceReceipts(ws);
  let changed = false, repaint = false;
  for (const session of sessions) {
    const unread = receipts.unread(session.id);
    if (receipts.observe(session)) changed = true;
    if (unread !== receipts.unread(session.id)) repaint = true;
  }
  if (changed) store(scope, receipts);
  if (repaint) listeners.forEach(fn => fn());
}
export function readTreeSession(ws: Workspace, id: string, position: TranscriptPosition, streaming = false) {
  const { scope, receipts } = workspaceReceipts(ws), unread = receipts.unread(id);
  if (queued && (queued.scope !== scope || queued.id !== id)) flushTreeReads();
  const coalesce = streaming && receipts.hasFile(id, position.inode);
  if (!receipts.read(id, position)) {
    if (!coalesce) flushTreeReads(); // The final message can keep its last streamed offset.
    return;
  }
  if (!coalesce || unread !== receipts.unread(id)) store(scope, receipts);
  else if (queued) queued.position = position;
  else queued = { scope, receipts, id, position, timer: setTimeout(flushTreeReads, 1000) };
  if (unread !== receipts.unread(id)) listeners.forEach(fn => fn());
}

export function setTreeSessionUnread(ws: Workspace, id: string, unread: boolean) {
  const { scope, receipts } = workspaceReceipts(ws);
  if (!receipts.setUnread(id, unread)) return;
  store(scope, receipts);
  listeners.forEach(fn => fn());
}
export function revisitTreeSession(ws: Workspace, id: string) {
  const { scope, receipts } = workspaceReceipts(ws);
  if (!receipts.revisit(id)) return;
  store(scope, receipts);
  listeners.forEach(fn => fn());
}
export function forgetTreeReceipts(id: string) {
  const entry = ledgers.get(id);
  if (entry) cancelRead(entry.scope);
  if (entry) try { for (const version of [1, 2]) localStorage.removeItem(storageKey(entry.scope, version)); } catch { /* Read-only profile. */ }
  ledgers.delete(id);
}
/** Immediately mark a live completed reply unread so the blue dot aligns 1:1 with the completion chime. */
export function markLiveCompletionUnread(ws: Workspace, id: string, position: TranscriptPosition, now = Date.now()): boolean {
  const { scope, receipts } = workspaceReceipts(ws);
  const wasUnread = receipts.unread(id);
  const changed = receipts.observe({
    id,
    title: '',
    mapping: 'exact',
    paneId: 'live',
    replyProgress: { inode: position.inode, offset: position.offset, completedThrough: position.offset },
  }, now);
  if (changed) store(scope, receipts);
  const nowUnread = receipts.unread(id);
  if (wasUnread !== nowUnread) listeners.forEach(fn => fn());
  return !wasUnread && nowUnread;
}
/** Reload receipts updated by another Electron window via localStorage `storage` events. */
export function syncTreeReceiptsFromStorage(key: string) {
  const prefix = 'lectern.sidebar-receipts.v2:';
  if (!key.startsWith(prefix)) return;
  const scope = key.slice(prefix.length);
  let touched = false;
  for (const [id, entry] of ledgers) {
    if (entry.scope !== scope) continue;
    let saved: string | undefined;
    try { saved = localStorage.getItem(key) ?? undefined; } catch { /* ignore */ }
    const receipts = new ReplyReceipts(saved);
    if (queued?.scope === scope) {
      // Merge only the active offset. Respect newer marks, deleted workspaces and file rotation.
      if (receipts.hasFile(queued.id, queued.position.inode) && receipts.read(queued.id, queued.position))
        queued.receipts = receipts;
      else cancelRead(scope);
    }
    ledgers.set(id, { scope, receipts });
    // Newer offsets must reach the next scan even when the sidebar
    // still has exactly the same dots (common during a streamed reply).
    if (!receipts.sameMarks(entry.receipts)) touched = true;
  }
  if (touched) listeners.forEach(fn => fn());
}
