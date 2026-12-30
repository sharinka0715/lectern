import { petAnimationRows, type PetMood, type PetSummary } from '../../shared/pet';

type Row = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;
type PetAction = 'wave' | 'jump';
type DragRow = 1 | 2;
const moodRows = { idle: 0, failed: 5, waiting: 6, working: 7, review: 8 } as const;

export interface PetAnimation {
  mood: PetMood;
  row: Row;
  frame: number;
  elapsed: number;
  reduced: boolean;
  action?: PetAction;
  queuedWaves: number;
  /** The pointer is over the pet: it keeps jumping between other actions. */
  hovered: boolean;
  drag?: DragRow;
}

export function createAnimation(reduced = false): PetAnimation {
  return { mood: 'idle', row: 0, frame: 0, elapsed: 0, reduced, queuedWaves: 0, hovered: false };
}

const start = (state: PetAnimation, row: Row): PetAnimation => ({ ...state, row, frame: 0, elapsed: 0 });
/** After an action or a drag: jump again while the pointer stays, else the mood's loop. */
const rest = (state: PetAnimation): PetAnimation => state.hovered && !state.reduced
  ? start({ ...state, action: 'jump' }, 4) : start({ ...state, action: undefined }, moodRows[state.mood]);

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

/** The pointer over the pet starts jumping (after a wave in progress), repeated until it leaves. */
export function animationPointerEnter(state: PetAnimation) {
  if (state.hovered) return state;
  const hovered = { ...state, hovered: true };
  return state.reduced || state.drag || state.action ? hovered : start({ ...hovered, action: 'jump' }, 4);
}

/** The jump in progress finishes, then the mood's loop resumes. */
export function animationPointerLeave(state: PetAnimation) {
  return state.hovered ? { ...state, hovered: false } : state;
}

export function animationDrag(state: PetAnimation, movement: 'start' | 'end' | number) {
  if (movement === 'end') return rest({ ...state, drag: undefined, action: undefined });
  if (movement === 'start') return start({ ...state, action: undefined, queuedWaves: 0, drag: 1 }, 1);
  if (!state.drag || Math.abs(movement) < 1) return state;
  const row = movement > 0 ? 1 : 2;
  return state.drag === row ? state : start({ ...state, drag: row }, row);
}

export function animationReduced(state: PetAnimation, reduced: boolean) {
  if (state.reduced === reduced) return state;
  return start({ ...state, reduced, action: undefined, queuedWaves: 0 }, state.drag ?? moodRows[state.mood]);
}

/** Wake only when a new sprite frame is due. Late callbacks use elapsed time below. */
export function nextFrameMs(state: PetAnimation) {
  return Math.max(1, Math.ceil(petAnimationRows[state.row].durations[state.frame] - state.elapsed));
}

export function advanceAnimation(state: PetAnimation, delta: number): PetAnimation {
  if (state.reduced || delta <= 0) return state;
  let elapsed = state.elapsed + delta;
  let current = state;
  while (true) {
    const durations: readonly number[] = petAnimationRows[current.row].durations;
    const looping = !current.action || current.action === 'jump' && current.hovered && !current.queuedWaves;
    if (looping && current.frame === 0) elapsed %= durations.reduce((sum, duration) => sum + duration, 0);
    const duration = durations[current.frame];
    if (elapsed < duration) return { ...current, elapsed };
    elapsed -= duration;
    if (current.frame + 1 < durations.length) current = { ...current, frame: current.frame + 1 };
    else if (current.queuedWaves) current = start({ ...current, action: 'wave', queuedWaves: current.queuedWaves - 1 }, 3);
    else if (current.action) current = rest(current);
    else current = { ...current, frame: 0 };
  }
}
