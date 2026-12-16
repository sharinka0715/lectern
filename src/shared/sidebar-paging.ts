export const DEFAULT_SIDEBAR_INITIAL_COUNT = 5;
export const DEFAULT_SIDEBAR_MORE_COUNT = 10;
export const MIN_SIDEBAR_LIST_COUNT = 1;
export const MAX_SIDEBAR_LIST_COUNT = 100;

function validSidebarListCount(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isInteger(value) && value >= MIN_SIDEBAR_LIST_COUNT && value <= MAX_SIDEBAR_LIST_COUNT
    ? value : fallback;
}

export function sidebarInitialCount(value?: unknown): number {
  return validSidebarListCount(value, DEFAULT_SIDEBAR_INITIAL_COUNT);
}

export function sidebarMoreCount(value?: unknown): number {
  return validSidebarListCount(value, DEFAULT_SIDEBAR_MORE_COUNT);
}
