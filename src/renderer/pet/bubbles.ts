import { t } from '../../shared/i18n';
import { petTargetKey, type PetEvent, type PetPreferences, type PetSessionItem } from '../../shared/pet';

const maxReminders = 20;
const priority = { waiting: 0, error: 1, done: 2 };
const preferences = { waiting: 'notifyWaiting', error: 'notifyError', done: 'notifyDone' } as const;
const bubbleLabels = {
  waiting: ['pet.bubbleWaiting', 'pet.privateWaiting'],
  error: ['pet.bubbleError', 'pet.privateError'],
  done: ['pet.bubbleDone', 'pet.privateDone'],
} as const;

export interface BubbleState {
  pending: readonly PetEvent[];
  seen: ReadonlySet<number>;
}
type BubblePolicy = { prefs: PetPreferences; dnd: boolean; mainFocused: boolean };

export const createBubbles = (): BubbleState => ({ pending: [], seen: new Set() });
export const clearBubbles = (state: BubbleState): BubbleState => ({ ...state, pending: [] });

const quiet = (policy: BubblePolicy) => policy.dnd || policy.prefs.quietWhenFocused && policy.mainFocused;

export function receiveBubbles(
  state: BubbleState, events: readonly PetEvent[], items: readonly PetSessionItem[], policy: BubblePolicy,
): BubbleState {
  const kinds = new Map(items.map(item => [petTargetKey(item), item.kind]));
  const valid = (event: PetEvent) => kinds.get(petTargetKey(event)) === (event.kind === 'done' ? 'unread' : event.kind);
  const pending = new Map(state.pending.filter(valid).map(event => [petTargetKey(event), event]));
  if (!events.length) {
    return pending.size === state.pending.length ? state : { ...state, pending: [...pending.values()] };
  }

  const seen = new Set(state.seen);
  for (const event of events) {
    if (seen.has(event.id)) continue;
    seen.add(event.id);
    if (quiet(policy) || !policy.prefs[preferences[event.kind]] || !valid(event)) continue;
    const key = petTargetKey(event);
    pending.delete(key);
    pending.set(key, event);
  }
  return { pending: [...pending.values()].slice(-maxReminders), seen };
}

export function visibleBubbles(state: BubbleState, policy: BubblePolicy, panelOpen: boolean): readonly PetEvent[] {
  if (panelOpen || quiet(policy)) return [];
  return [...state.pending].sort((a, b) => priority[a.kind] - priority[b.kind]);
}

export function bubbleText(event: PetEvent, showTitles: boolean) {
  const [named, hidden] = bubbleLabels[event.kind];
  return showTitles ? t(named, { title: event.title }) : t(hidden);
}
