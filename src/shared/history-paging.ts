export const DEFAULT_HISTORY_PAGE_MIB = 3;
export const MIN_HISTORY_PAGE_MIB = 0.125;
export const MAX_HISTORY_PAGE_MIB = 32;

// UTF-8 takes at most three bytes per UTF-16 code unit. Even all-CJK records
// beyond this limit cannot fit the JSONL decoder's 16M-code-unit budget.
export const MAX_RECORD_BYTES = 3 * 16 * 1024 * 1024;

export function historyPageSizeMiB(value?: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= MIN_HISTORY_PAGE_MIB && value <= MAX_HISTORY_PAGE_MIB
    ? value : DEFAULT_HISTORY_PAGE_MIB;
}
