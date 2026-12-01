import { petAnimationRows, type PetMood, type PetSummary } from '../../shared/pet';

type Row = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;
type PetAction = 'wave' | 'jump';
type DragRow = 1 | 2;
const moodRows = { idle: 0, failed: 5, waiting: 6, working: 7, review: 8 } as const;
const jumpCooldown = 1500;

export interface PetAnimation {
  mood: PetMood;
  row: Row;
  frame: number;
  elapsed: number;
  reduced: boolean;
  action?: PetAction;
  queuedWaves: number;
  jumpedAt?: number;
  drag?: DragRow;
}

export function createAnimation(reduced = false): PetAnimation {
  return { mood: 'idle', row: 0, frame: 0, elapsed: 0, reduced, queuedWaves: 0 };
}

const start = (state: PetAnimation, row: Row): PetAnimation => ({ ...state, row, frame: 0, elapsed: 0 });

export function animationMood(state: PetAnimation, { mood }: Pick<PetSummary, 'mood'>) {
  if (mood === state.mood) return state;
  if (state.drag || state.action) return { ...state, mood };
  return start({ ...state, mood }, moodRows[mood]);
}

export function animationWave(state: PetAnimation) {
  if (state.reduced || state.drag) return state;
  if (!state.action) return start({ ...state, action: 'wave' }, 3);
  return state.queuedWaves < 2 ? { ...state, queuedWaves: state.queuedWaves + 1 } : state;
}

export function animationPointerEnter(state: PetAnimation, now: number) {
  if (state.reduced || state.drag || now - (state.jumpedAt ?? -Infinity) < jumpCooldown) return state;
  const queuedWaves = Math.min(2, state.queuedWaves + (state.action === 'wave' ? 1 : 0));
  return start({ ...state, action: 'jump', queuedWaves, jumpedAt: now }, 4);
}

export function animationDrag(state: PetAnimation, movement: 'start' | 'end' | number) {
  if (movement === 'end') return start({ ...state, drag: undefined }, moodRows[state.mood]);
  if (movement === 'start') return start({ ...state, action: undefined, queuedWaves: 0, drag: 1 }, 1);
  if (!state.drag || Math.abs(movement) < 1) return state;
  const row = movement > 0 ? 1 : 2;
  return state.drag === row ? state : start({ ...state, drag: row }, row);
}

export function animationReduced(state: PetAnimation, reduced: boolean) {
  if (state.reduced === reduced) return state;
  return start({ ...state, reduced, action: undefined, queuedWaves: 0 }, state.drag ?? moodRows[state.mood]);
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
    else if (current.queuedWaves) current = start({ ...current, action: 'wave', queuedWaves: current.queuedWaves - 1 }, 3);
    else if (current.action) current = start({ ...current, action: undefined }, moodRows[current.mood]);
    else current = { ...current, frame: 0 };
  }
}
