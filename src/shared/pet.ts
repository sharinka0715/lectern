import type { Locale } from './i18n';

export type PetSource = 'builtin' | 'codex' | 'imported';
export interface PetInfo {
  key: string;
  id: string;
  displayName: string;
  description: string;
  source: PetSource;
  version: 1 | 2;
  url: string;
}

export const petSizes = {
  small: { width: 96, height: 104 },
  medium: { width: 144, height: 156 },
  large: { width: 192, height: 208 },
} as const;
export interface PetPreferences {
  enabled: boolean;
  petKey: string;
  size: keyof typeof petSizes;
  notifyWaiting: boolean;
  notifyDone: boolean;
  notifyError: boolean;
  showTitles: boolean;
  quietWhenFocused: boolean;
  overFullscreen: boolean;
}

export const defaultPetPreferences: PetPreferences = {
  enabled: false, petKey: 'builtin:folio', size: 'medium',
  notifyWaiting: true, notifyDone: true, notifyError: true,
  showTitles: true, quietWhenFocused: true, overFullscreen: false,
};

export function petPreferencesOf(value: unknown): PetPreferences {
  const stored = value && typeof value === 'object' && !Array.isArray(value) ? value as Partial<PetPreferences> : {};
  const preferences = { ...defaultPetPreferences };
  for (const key of ['enabled', 'notifyWaiting', 'notifyDone', 'notifyError', 'showTitles', 'quietWhenFocused', 'overFullscreen'] as const) {
    if (typeof stored[key] === 'boolean') preferences[key] = stored[key];
  }
  if (typeof stored.petKey === 'string' && /^(builtin|codex|imported):.{1,200}$/.test(stored.petKey)) preferences.petKey = stored.petKey;
  if (stored.size === 'small' || stored.size === 'medium' || stored.size === 'large') preferences.size = stored.size;
  return preferences;
}

export interface PetTarget { workspaceId: string; sessionId: string }
export const petTargetKey = ({ workspaceId, sessionId }: PetTarget) => JSON.stringify([workspaceId, sessionId]);
export const petKinds = ['waiting', 'error', 'working', 'background', 'unread', 'idle'] as const;
export type PetKind = typeof petKinds[number];
export type PetMood = 'waiting' | 'failed' | 'working' | 'review' | 'idle';
export interface PetSessionItem extends PetTarget {
  title: string;
  folder: string;
  machine: string;
  kind: PetKind;
  group: 'active' | 'open' | 'other';
  updatedAt?: string;
  since: number;
}
export interface PetEvent extends Omit<PetSessionItem, 'kind' | 'group' | 'updatedAt' | 'since'> {
  id: number;
  kind: 'waiting' | 'error' | 'done';
  at: number;
}
export interface PetSummary {
  mood: PetMood;
  counts: Record<PetKind, number>;
  items: PetSessionItem[];
  events: PetEvent[];
}
export const emptyPetSummary: PetSummary = {
  mood: 'idle', counts: { waiting: 0, error: 0, working: 0, background: 0, unread: 0, idle: 0 },
  items: [], events: [],
};
export interface PetWindowState {
  pet: PetInfo;
  prefs: PetPreferences;
  summary: PetSummary;
  mainFocused: boolean;
  dnd: boolean;
  dndUntil?: number;
  locale: Locale;
}
export interface PetSize { width: number; height: number }
export interface PetLayout { align: 'left' | 'right'; vertical: 'above' | 'below' }
export interface PetScreenPoint { screenX: number; screenY: number }
export interface PetWindowAPI {
  ready(): Promise<void>;
  onState(callback: (state: PetWindowState) => void): () => void;
  layout(size: PetSize): Promise<PetLayout>;
  dragStart(point: PetScreenPoint): Promise<void>;
  dragMove(point: PetScreenPoint): Promise<void>;
  dragEnd(): Promise<void>;
  open(target: PetTarget): Promise<void>;
  showMain(): Promise<void>;
  contextMenu(): Promise<void>;
}

export const petAnimationRows = [
  { name: 'idle', durations: [280, 110, 110, 140, 140, 320] },
  { name: 'running-right', durations: [120, 120, 120, 120, 120, 120, 120, 220] },
  { name: 'running-left', durations: [120, 120, 120, 120, 120, 120, 120, 220] },
  { name: 'waving', durations: [140, 140, 140, 280] },
  { name: 'jumping', durations: [140, 140, 140, 140, 280] },
  { name: 'failed', durations: [140, 140, 140, 140, 140, 140, 140, 240] },
  { name: 'waiting', durations: [150, 150, 150, 150, 150, 260] },
  { name: 'running', durations: [120, 120, 120, 120, 120, 220] },
  { name: 'review', durations: [150, 150, 150, 150, 150, 280] },
] as const;

export const petKindLabels = {
  waiting: 'pet.waiting', error: 'pet.error', working: 'pet.working',
  background: 'pet.background', unread: 'pet.unread', idle: 'pet.idle',
} as const;
