import type { ChatMessage } from './types';

/** Blank lines at either end (a reply's paragraphs are joined by one); indentation that starts a line stays. */
const BLANK_START = /^(?:[ \t]*\n)+/, BLANK_END = /(?:\n[ \t]*)+$/;

/**
 * A reply's text outside its processes (ChatMessage.processes, Antigravity CLI): what it shows with them folded, its
 * answers and whatever is not part of the work before one. Copying the reply, quoting it and the turn rail's opening
 * read this. A reply without processes (every Claude Code reply) is its whole text, as it was.
 */
export function answerText(message: Pick<ChatMessage, 'text' | 'processes'>): string {
  if (!message.processes?.length) return message.text;
  const pieces: string[] = [];
  let cursor = 0;
  for (const process of message.processes) {
    pieces.push(message.text.slice(cursor, Math.max(cursor, process.from.textOffset)));
    cursor = Math.max(cursor, process.to.textOffset);
  }
  pieces.push(message.text.slice(cursor));
  return pieces.map(piece => piece.replace(BLANK_START, '').replace(BLANK_END, '')).filter(piece => piece.trim()).join('\n\n');
}
