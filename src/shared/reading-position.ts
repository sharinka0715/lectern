import type { SavedReadingPosition } from './types';

/** Accept the same position in a native window transfer and an HTML tab drop. */
export function sanitizeReadingPosition(raw: unknown): SavedReadingPosition | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const item = raw as Record<string, unknown>;
  if (typeof item.message !== 'string' || typeof item.after !== 'number' || typeof item.offset !== 'number') return undefined;
  if (!Number.isFinite(item.after) || !Number.isFinite(item.offset)) return undefined;
  return {
    message: item.message.slice(0, 512),
    ...(typeof item.turn === 'string' ? { turn: item.turn.slice(0, 256) } : {}),
    after: Math.max(0, Math.round(item.after)),
    offset: Math.round(item.offset),
  };
}
