// Every snapshot comes over IPC as new objects, also for the messages that did not change (a running
// conversation is polled every 180–250 ms). The conversation renders each message only when its object
// changes (MessageDisplay is memoized), so the messages that are the same as before keep their old object.
// The array is new with every snapshot, as before: the conversation keeps the line being read in place on
// each one (ConversationTranscript's anchor), also when only the input area below changed (content-fade-e2e).
import type { ChatMessage } from "../shared/types";

/** Structural equality of JSON-like values (what IPC carries). */
export function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!sameValue(a[i], b[i])) return false;
    return true;
  }
  if (Array.isArray(b)) return false;
  const x = a as Record<string, unknown>, y = b as Record<string, unknown>, keys = Object.keys(x);
  if (keys.length !== Object.keys(y).length) return false;
  for (const key of keys) if (!Object.prototype.hasOwnProperty.call(y, key) || !sameValue(x[key], y[key])) return false;
  return true;
}

/** `next` with each message equal to the previous one of its id replaced by that one. */
export function reuseMessages(previous: ChatMessage[] | undefined, next: ChatMessage[] | undefined): ChatMessage[] | undefined {
  if (!previous || !next || previous === next) return next;
  const byId = new Map(previous.map(message => [message.id, message]));
  return next.map(message => {
    const old = byId.get(message.id);
    return old && sameValue(old, message) ? old : message;
  });
}
