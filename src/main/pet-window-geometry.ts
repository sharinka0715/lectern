import type { PetLayout, PetSize } from '../shared/pet';

export interface Point { x: number; y: number }
export interface Rect extends Point, PetSize {}
export interface PetDisplay { id: number; workArea: Rect }
export const petPanelGap = 8;

export function nearestPetDisplay(sprite: Rect, displays: readonly PetDisplay[]): PetDisplay {
  const x = sprite.x + sprite.width / 2, y = sprite.y + sprite.height / 2;
  const distance = ({ workArea: area }: PetDisplay) =>
    Math.max(area.x - x, 0, x - area.x - area.width) ** 2 +
    Math.max(area.y - y, 0, y - area.y - area.height) ** 2;
  return displays.reduce((nearest, display) => distance(display) < distance(nearest) ? display : nearest);
}

export function clampPet(sprite: Rect, { workArea: area }: PetDisplay): Rect {
  return {
    ...sprite,
    x: Math.round(Math.max(area.x, Math.min(sprite.x, area.x + area.width - sprite.width))),
    y: Math.round(Math.max(area.y, Math.min(sprite.y, area.y + area.height - sprite.height))),
  };
}

export function defaultPetPosition(size: PetSize, display: PetDisplay): Rect {
  const area = display.workArea;
  return clampPet({ ...size, x: area.x + area.width - size.width - 24, y: area.y + area.height - size.height - 24 }, display);
}

export function restorePetPosition(size: PetSize, saved: unknown, displays: readonly PetDisplay[], primary: PetDisplay): Rect {
  if (saved && typeof saved === 'object') {
    const position = saved as { version?: unknown; displayId?: unknown; x?: number; y?: number };
    const display = displays.find(item => item.id === position.displayId);
    if (position.version === 1 && display && Number.isFinite(position.x) && Number.isFinite(position.y))
      return clampPet({ ...size, x: position.x!, y: position.y! }, display);
  }
  return defaultPetPosition(size, primary);
}

export function resizePet(sprite: Rect, size: PetSize, displays: readonly PetDisplay[]): Rect {
  return clampPet({
    ...size, x: sprite.x + (sprite.width - size.width) / 2, y: sprite.y + sprite.height - size.height,
  }, nearestPetDisplay(sprite, displays));
}

export function layoutPet(sprite: Rect, displays: readonly PetDisplay[], panel: PetSize): PetLayout & { bounds: Rect } {
  const area = nearestPetDisplay(sprite, displays).workArea;
  const align = sprite.x + sprite.width / 2 > area.x + area.width / 2 ? 'right' : 'left';
  const vertical = sprite.y - area.y >= panel.height + petPanelGap ? 'above' : 'below';
  if (!panel.width || !panel.height) return { align, vertical, bounds: sprite };
  const width = Math.max(sprite.width, panel.width);
  const extraHeight = panel.height + petPanelGap;
  return {
    align, vertical,
    bounds: {
      x: align === 'right' ? sprite.x - (width - sprite.width) : sprite.x,
      y: vertical === 'above' ? sprite.y - extraHeight : sprite.y,
      width,
      height: sprite.height + extraHeight,
    },
  };
}
