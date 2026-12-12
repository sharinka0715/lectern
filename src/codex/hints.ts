/**
 * Key hint rows of Codex CLI's dialogs and panels (0.177.3), read into key and action whatever their form:
 * "enter select · esc back", "enter/esc confirm · ^c quit", "Press enter to confirm or esc to cancel",
 * "tab to add notes | enter to submit answer | ←/→ to navigate questions | esc to interrupt",
 * "tab or esc to clear notes | enter to submit answer", "enter to submit all | ⌃p / ⌃n change question".
 * Codex's keymap can rename the keys; the actions stay as written. Compared by key and action, never by order.
 */
export interface CodexHint { key: string; action: string }

const KEY = /^(?:enter\/tab|enter\/esc|enter|esc|tab|space|\^[a-z]|⌃[a-z](?: \/ ⌃[a-z])?|(?:shift|alt|ctrl)\+\S+|←\/→|↑\/↓(?:\/[a-z]\/[a-z])?|f\d{1,2}|[a-z?↵←→↑↓])$/u;
const PIECE = /^(⌃[a-z] \/ ⌃[a-z]|\S+)(?:\s+(?:(?:to|for)\s+)?(\S.*))?$/u;

/** The row's hints, or undefined when any part of it is no hint (a sentence, a title). */
export function codexHints(row: string): CodexHint[] | undefined {
  const text = row.trim().replace(/^Press\s+/u, '');
  if (!text) return undefined;
  const hints: CodexHint[] = [];
  for (const part of text.split(/ [·|] /u)) {
    // "enter to confirm or esc to cancel"; "tab or esc to clear notes" (both keys share the action).
    const pieces = part.split(/ or /u);
    let waiting: string[] = [];
    for (const piece of pieces) {
      const match = PIECE.exec(piece.trim());
      if (!match || !KEY.test(match[1])) return undefined;
      if (!match[2]) { waiting.push(match[1]); continue; }
      for (const key of [...waiting, match[1]]) hints.push({ key: key.toLowerCase(), action: match[2].trim() });
      waiting = [];
    }
    if (waiting.length) return undefined;
  }
  return hints.length ? hints : undefined;
}

/** The row offers `key` (any action, or one that starts with `action`). */
export function offersKey(hints: CodexHint[] | undefined, key: string, action?: string): boolean {
  return !!hints?.some(hint => hint.key.split('/').includes(key) && (action === undefined || hint.action.startsWith(action)));
}

/** A dialog's or panel's last row: hints that include Enter or Esc. */
export function dialogFooter(row: string): CodexHint[] | undefined {
  const hints = codexHints(row);
  return hints && (offersKey(hints, 'enter') || offersKey(hints, 'esc')) ? hints : undefined;
}
