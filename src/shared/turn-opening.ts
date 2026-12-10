/** Characters of a prompt or reply opening kept for the turn rail's card. */
export const TURN_OPENING = 240;
/** Characters read for an opening at first, and at most: a longer start only while marks and runs of whitespace
 * leave fewer than TURN_OPENING (every snapshot asks again for every loaded turn: the whole of a long reply is
 * never flattened). */
const TURN_SOURCE = 512, TURN_SOURCE_MAX = 8192;

// HTML some models write (Antigravity's Gemini): a line break, comments and inline formatting tags.
const HTML_BREAKS = /<br\s*\/?>|<!--[\s\S]*?-->/gi, HTML_TAGS = /<\/?(?:b|strong|i|em|u|sup|sub|kbd|mark|small|span)(?:\s[^<>]*)?>/gi;
function flatten(text: string) {
  return text.replace(HTML_BREAKS, ' ').replace(HTML_TAGS, '').replace(/\*\*|__|`/g, '').replace(/^\s*#+\s+/, '').replace(/\s+/gu, ' ').trim();
}

/** One line of an opening: whitespace collapsed, Markdown emphasis, code and heading marks and HTML line breaks and
 * formatting tags dropped, cut at TURN_OPENING. */
export function turnOpening(text: string): string {
  for (let size = TURN_SOURCE; ; size *= 4) {
    const cut = text.length > size;
    const chars = Array.from(flatten(cut ? text.slice(0, size).replace(/[\uD800-\uDBFF]$/, '') : text));
    // The last word read may go on past the cut: TURN_OPENING characters before it are final.
    if (chars.length > TURN_OPENING + 1 || !cut) return chars.length > TURN_OPENING ? chars.slice(0, TURN_OPENING).join('') + '…' : chars.join('');
    if (size >= TURN_SOURCE_MAX) return chars.join('') + '…';
  }
}
