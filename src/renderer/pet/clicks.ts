export const doubleClickWindowMs = 250;

export function classifyPetClick(intervalMs: number): 'single' | 'double' {
  return intervalMs >= 0 && intervalMs < doubleClickWindowMs ? 'double' : 'single';
}
