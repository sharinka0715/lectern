import { t } from '../../shared/i18n';
import { petTargetKey, type PetEvent, type PetPreferences, type PetSessionItem } from '../../shared/pet';

const bubbleDuration = 8000;
const priority = { waiting: 3, error: 2, done: 1 };
const preferences = { waiting: 'notifyWaiting', error: 'notifyError', done: 'notifyDone' } as const;
const bubbleLabels = {
  waiting: ['pet.bubbleWaiting', 'pet.privateWaiting'],
  error: ['pet.bubbleError', 'pet.privateError'],
  done: ['pet.bubbleDone', 'pet.privateDone'],
} as const;

export interface BubbleState {
  current?: { event: PetEvent; remaining: number };
  queue: readonly PetEvent[];
  seen: ReadonlySet<number>;
  hovered: boolean;
  at: number;
}
type BubblePolicy = { prefs: PetPreferences; dnd: boolean; mainFocused: boolean };

export const createBubbles = (now = 0): BubbleState => ({ queue: [], seen: new Set(), hovered: false, at: now });
const bubble = (event: PetEvent) => ({ event, remaining: bubbleDuration });

export function dismissBubble(state: BubbleState, now: number): BubbleState {
  const [next, ...queue] = state.queue;
  return { ...state, current: next ? bubble(next) : undefined, queue, hovered: !!next && state.hovered, at: now };
}

export function advanceBubbles(state: BubbleState, now: number): BubbleState {
  if (!state.current || state.hovered) return { ...state, at: now };
  const remaining = state.current.remaining - Math.max(0, now - state.at);
  if (remaining <= 0) return dismissBubble(state, now);
  return { ...state, at: now, current: { ...state.current, remaining } };
}

export function hoverBubble(state: BubbleState, hovered: boolean, now: number): BubbleState {
  return { ...advanceBubbles(state, now), hovered: hovered && !!state.current };
}

export function receiveBubbles(
  state: BubbleState, events: readonly PetEvent[], items: readonly PetSessionItem[], policy: BubblePolicy, now: number,
) {
  const kinds = new Map(items.map(item => [petTargetKey(item), item.kind]));
  const valid = (event: PetEvent) => kinds.get(petTargetKey(event)) === (event.kind === 'done' ? 'unread' : event.kind);
  const fresh: PetEvent[] = [];
  const seen = events.length ? new Set(state.seen) : undefined;
  const allowed: PetEvent[] = [];
  for (const event of events) {
    if (!seen || seen.has(event.id)) continue;
    seen.add(event.id);
    fresh.push(event);
    if (!policy.dnd && policy.prefs[preferences[event.kind]] && !(policy.prefs.quietWhenFocused && policy.mainFocused) && valid(event)) allowed.push(event);
  }

  const replacements = new Set(allowed.map(petTargetKey));
  let next: BubbleState = { ...state, seen: seen ?? state.seen, queue: state.queue.filter(event => valid(event) || replacements.has(petTargetKey(event))) };
  if (next.current && (!valid(next.current.event) || !next.hovered && now - next.at >= next.current.remaining)) {
    const index = next.queue.findIndex(valid);
    next = {
      ...next, current: index >= 0 ? bubble(next.queue[index]) : undefined, hovered: index >= 0 && next.hovered,
      at: now, queue: next.queue.filter((_, i) => i !== index),
    };
  } else next = advanceBubbles(next, now);

  for (const event of allowed) {
    const key = petTargetKey(event);
    const match = next.queue.findIndex(queued => petTargetKey(queued) === key);
    if (!next.current || priority[event.kind] >= priority[next.current.event.kind]) {
      next = { ...next, current: bubble(event), at: now, queue: next.queue.filter((_, index) => index !== match) };
    } else if (match >= 0) {
      next.queue = next.queue.map((queued, index) => index === match ? event : queued);
    } else if (next.queue.length < 3) {
      next.queue = [...next.queue, event];
    }
  }
  return { state: next, fresh };
}

export function bubbleText(event: PetEvent, showTitles: boolean) {
  const [named, hidden] = bubbleLabels[event.kind];
  return {
    title: showTitles ? t(named, { title: event.title }) : t(hidden),
    location: showTitles ? t('pet.location', { machine: event.machine, folder: event.folder }) : undefined,
  };
}
