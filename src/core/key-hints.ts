/**
 * A native dialog's key-hint row ("↑/↓ to navigate · Enter to select · Esc to cancel") as its hints.
 * Claude Code 2.1.340 reorders them (navigation first, then the action, Esc last: "Tab to amend · Esc to
 * cancel", "↑/↓ to navigate · Enter to select · Esc to cancel") and gives more dialogs one ("Enter to
 * confirm · Esc to go back" under the rewind confirmation), so dialogs are told by which hints their
 * row has, never by their order.
 */
export function keyHints(row: string): string[] | undefined {
  const parts = row.trim().split(' · ');
  // A key ("Esc", "↑/↓", "shift+Tab", "ctrl+g", "Tab/Arrow keys"), "to", what it does; never a question.
  return parts.length && parts.every(part => /^\S+(?: \S+)? to \S(?:.*[^?\s])?$/u.test(part)) ? parts : undefined;
}

/** The row has every one of these hints (any order, others allowed). */
export function hasHints(row: string, ...wanted: string[]): boolean {
  const hints = keyHints(row);
  return !!hints && wanted.every(hint => hints.includes(hint));
}
