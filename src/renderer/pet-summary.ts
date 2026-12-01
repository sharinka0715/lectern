import { t } from '../shared/i18n';
import { emptyPetSummary, petKinds, petTargetKey, type PetEvent, type PetKind, type PetSessionItem, type PetSummary, type PetTarget } from '../shared/pet';
import { compareSidebarGroups, compareSidebarSessions, prioritySidebarGroup, type SidebarSessionState } from './sidebar-status';

export type PetEntry = Omit<PetSessionItem, 'since'>;
type PreviousSummary = { entries: ReadonlyMap<string, Pick<PetSessionItem, 'kind' | 'since'>>; nextId: number };
type SummaryContext = { focusedChats: readonly PetTarget[]; first: boolean };

export function classifyPetSession(state: Pick<SidebarSessionState, 'kind' | 'dot' | 'background' | 'unread'>): PetKind | undefined {
  if (state.dot === 'waiting') return 'waiting';
  if (state.kind === 'error') return 'error';
  if (state.kind === 'working') return 'working';
  if (state.background) return 'background';
  if (state.unread) return 'unread';
}

export function petSessionStatus(state: SidebarSessionState): Pick<PetEntry, 'group' | 'kind'> | undefined {
  const group = prioritySidebarGroup(state);
  const kind = classifyPetSession(state) ?? (group === 'open' ? 'idle' : undefined);
  if (kind) return { group, kind };
}

const comparePetKinds = (a: PetSessionItem, b: PetSessionItem) => petKinds.indexOf(a.kind) - petKinds.indexOf(b.kind) || a.since - b.since;

export function summarize(entries: readonly PetEntry[], previous: PreviousSummary | undefined, now: number, context: SummaryContext) {
  const nextEntries = new Map<string, Pick<PetSessionItem, 'kind' | 'since'>>();
  const counts = { ...emptyPetSummary.counts };
  const items = entries.map(entry => {
    const key = petTargetKey(entry);
    const before = previous?.entries.get(key);
    const since = before?.kind === entry.kind ? before.since : now;
    nextEntries.set(key, { kind: entry.kind, since });
    counts[entry.kind]++;
    return { ...entry, title: entry.title || t('app.chat'), since };
  });
  // Keep notification order independent of the panel's sidebar order.
  const notificationOrder = [...items].sort(comparePetKinds);
  const waiting = notificationOrder.find(item => item.kind === 'waiting');
  const focused = new Set(context.focusedChats.map(petTargetKey));
  const events: PetEvent[] = [];
  let nextId = previous?.nextId ?? 1;
  for (const item of context.first ? (waiting ? [waiting] : []) : notificationOrder) {
    const target = petTargetKey(item);
    if (focused.has(target) || !context.first && previous?.entries.get(target)?.kind === item.kind) continue;
    const { kind, since: _since, group: _group, updatedAt: _updatedAt, ...entry } = item;
    if (kind === 'waiting' || kind === 'error' || kind === 'unread') {
      events.push({ ...entry, id: nextId++, kind: kind === 'unread' ? 'done' : kind, at: now });
    }
  }
  items.sort((a, b) => compareSidebarGroups(a.group, b.group) ||
    (a.group === 'other' ? comparePetKinds(a, b) : compareSidebarSessions(a, b)));
  const summary: PetSummary = {
    counts, items, events,
    mood: counts.waiting ? 'waiting' : counts.error ? 'failed' : counts.working || counts.background ? 'working' : counts.unread ? 'review' : 'idle',
  };
  return { summary, next: { entries: nextEntries, nextId } };
}

/** Keep the latest items and all events generated between two sends. */
export class PetSummaryPublisher {
  private previous?: PreviousSummary;
  private last?: { contents: string; at: number };
  private pending?: PetSummary;
  private timer?: ReturnType<typeof setTimeout>;
  private first = true;

  constructor(private readonly send: (summary: PetSummary) => void) {}

  update(entries: readonly PetEntry[], context: Omit<SummaryContext, 'first'>, initialDiscoveryReady = true) {
    const now = Date.now();
    if (!initialDiscoveryReady && this.first) {
      // Preview already discovered items while opening without replaying their old notifications.
      const { summary, next } = summarize(entries, this.previous, now, { ...context, first: true });
      summary.events = [];
      this.previous = { ...next, nextId: this.previous?.nextId ?? 1 };
      this.queue(summary, now);
      return;
    }
    const { summary, next } = summarize(entries, this.previous, now, { ...context, first: this.first });
    this.first = false;
    this.previous = next;
    this.queue(summary, now);
  }

  private queue(summary: PetSummary, now: number) {
    this.pending = { ...summary, events: [...(this.pending?.events ?? []), ...summary.events] };
    if (this.timer) return;
    const remaining = this.last ? 500 - (now - this.last.at) : 0;
    if (remaining > 0) this.timer = setTimeout(() => this.flush(), remaining);
    else this.flush();
  }

  reset() {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.pending = undefined;
    this.last = undefined;
    this.first = true;
    if (this.previous) this.previous = { ...this.previous, entries: new Map() };
  }

  private flush() {
    this.timer = undefined;
    const summary = this.pending;
    this.pending = undefined;
    if (!summary) return;
    const { events, ...rest } = summary;
    const contents = JSON.stringify(rest);
    if (events.length || contents !== this.last?.contents) {
      this.last = { contents, at: Date.now() };
      this.send(summary);
    }
  }
}
