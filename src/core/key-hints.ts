/**
 * A native dialog's key-hint row ("↑/↓ to navigate · Enter to select · Esc to cancel") as its hints.
 * Claude Code 2.1.340 reorders them (navigation first, then the action, Esc last: "Tab to amend · Esc to
 * cancel", "↑/↓ to navigate · Enter to select · Esc to cancel") and gives more dialogs one ("Enter to
 * confirm · Esc to go back" under the rewind confirmation), so dialogs are told by which hints their
 * row has, never by their order.
 *
 * 2.1.341 writes the keys' names in lower case ("enter to confirm · esc to cancel", "shift+tab to …",
 * "c to copy · f to fork · esc to close"); earlier releases "Enter", "Esc", "Tab", "shift+Tab". So a hint
 * is compared with its key's name in any case, and with what the key does exactly as written.
 */
// A key ("Esc", "↑/↓", "shift+Tab", "ctrl+g", "Tab/Arrow keys"), "to", what it does; never a question.
const hintPart = /^(\S+(?: \S+)?) to (\S(?:.*[^?\s])?)$/u;

/** The row's hints as written, or undefined when any part of it is no hint. */
export function keyHints(row: string): string[] | undefined {
  const parts = row.trim().split(/ [·•] /u);
  return parts.length && parts.every(part => hintPart.test(part)) ? parts : undefined;
}

/** A hint as compared: its key's name in lower case, what it does as written ("Esc to cancel" → "esc to cancel"). */
function hintName(hint: string): string {
  const parts = hintPart.exec(hint.trim());
  return parts ? `${parts[1].toLowerCase()} to ${parts[2]}` : hint.trim();
}

/** The key a hint names, in lower case ("Esc to cancel" → "esc", "↑/↓ to navigate" → "↑/↓"). */
export const hintKey = (hint: string) => hintPart.exec(hint.trim())?.[1].toLowerCase();

/** The row has every one of these hints (any order, others allowed). */
export function hasHints(row: string, ...wanted: string[]): boolean {
  const hints = keyHints(row)?.map(hintName);
  return !!hints && wanted.every(hint => hints.includes(hintName(hint)));
}

/** The row has exactly these hints, in any order. */
export function onlyHints(row: string, ...wanted: string[]): boolean {
  return keyHints(row)?.length === wanted.length && hasHints(row, ...wanted);
}

/** The row has at least one of these hints. */
export function hasAnyHint(row: string, ...wanted: string[]): boolean {
  return wanted.some(hint => hasHints(row, hint));
}

/** `text` names one of these hints somewhere, as a whole: in a row a narrow pane wrapped, or among other text. */
export function mentionsHint(text: string, ...wanted: string[]): boolean {
  const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\/]/gu, '\\$&');
  return wanted.some(hint => {
    const parts = hintPart.exec(hint)!, action = ` to ${parts[2]}`;
    // Any case for the whole hint first, then what the key does as written.
    const pattern = new RegExp(`(?<![\\p{L}\\p{N}+/])${escape(parts[1])}${escape(action)}(?![\\p{L}\\p{N}])`, 'giu');
    return [...text.matchAll(pattern)].some(match => match[0].endsWith(action));
  });
}
