import { petAnimationRows, type PetMood } from '../../shared/pet';

type Row = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;
export type PetAction = 'wave' | 'done';
type DragRow = 1 | 2;
const moodRows = { idle: 0, failed: 5, waiting: 6, working: 7, review: 8 } as const;
const actionRows = { wave: 3, done: 4 } as const;

export interface PetAnimation {
  mood: PetMood;
  row: Row;
  frame: number;
  elapsed: number;
  reduced: boolean;
  action?: PetAction;
  queue: readonly PetAction[];
  drag?: DragRow;
}

export function createAnimation(reduced = false): PetAnimation {
  return { mood: 'idle', row: 0, frame: 0, elapsed: 0, reduced, queue: [] };
}

const start = (state: PetAnimation, row: Row): PetAnimation => ({ ...state, row, frame: 0, elapsed: 0 });

export function animationMood(state: PetAnimation, mood: PetMood) {
  if (mood === state.mood) return state;
  if (state.drag) return { ...state, mood };
  return start({ ...state, mood, action: undefined, queue: [] }, moodRows[mood]);
}

export function animationAction(state: PetAnimation, action: PetAction) {
  if (state.reduced || state.drag) return state;
  if (!state.action) return start({ ...state, action }, actionRows[action]);
  return state.queue.length < 2 ? { ...state, queue: [...state.queue, action] } : state;
}

export function animationDrag(state: PetAnimation, movement: 'start' | 'end' | number) {
  if (movement === 'end') return start({ ...state, drag: undefined }, moodRows[state.mood]);
  if (movement === 'start') return start({ ...state, action: undefined, queue: [], drag: 1 }, 1);
  if (!state.drag || Math.abs(movement) < 1) return state;
  const row = movement > 0 ? 1 : 2;
  return state.drag === row ? state : start({ ...state, drag: row }, row);
}

export function animationReduced(state: PetAnimation, reduced: boolean) {
  if (state.reduced === reduced) return state;
  return start({ ...state, reduced, action: undefined, queue: [] }, state.drag ?? moodRows[state.mood]);
}

export function advanceAnimation(state: PetAnimation, delta: number): PetAnimation {
  if (state.reduced || delta <= 0) return state;
  let elapsed = state.elapsed + delta;
  let current = state;
  while (true) {
    const durations: readonly number[] = petAnimationRows[current.row].durations;
    if (!current.action && current.frame === 0) elapsed %= durations.reduce((sum, duration) => sum + duration, 0);
    const duration = durations[current.frame];
    if (elapsed < duration) return { ...current, elapsed };
    elapsed -= duration;
    if (current.frame + 1 < durations.length) current = { ...current, frame: current.frame + 1 };
    else if (current.action) {
      const [action, ...queue] = current.queue;
      current = start({ ...current, action, queue }, action ? actionRows[action] : moodRows[current.mood]);
    } else current = { ...current, frame: 0 };
  }
}
