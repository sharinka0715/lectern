/** Characters of a prompt or reply opening kept for the turn rail's card. */
export const TURN_OPENING = 240;

/** One line of an opening: whitespace collapsed, Markdown emphasis, code and heading marks dropped, cut at TURN_OPENING. */
export function turnOpening(text: string): string {
  const flat = text.replace(/\*\*|__|`/g, '').replace(/^\s*#+\s+/, '').replace(/\s+/gu, ' ').trim();
  const chars = Array.from(flat);
  return chars.length > TURN_OPENING ? chars.slice(0, TURN_OPENING).join('') + '…' : flat;
}
