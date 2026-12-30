// Streaming updates can reuse an entire prefix across both IPC hops. Fresh reads, old history
// pages and tab transfers can still bring new objects, matched by id to keep memoized rows stable.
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

/** Restore the previous objects. When a direct page response and the event stream supply
 * distinct clones, the previous source identifies rows already compared on the last update. */
export function reuseMessages(previous: ChatMessage[] | undefined, next: ChatMessage[] | undefined,
  previousSource?: ChatMessage[]): ChatMessage[] | undefined {
  if (!previous || !next || previous === next) return next;
  // Most updates change only the last row. A prepend or reorder still needs the id lookup.
  let byId: Map<string, ChatMessage> | undefined;
  let result: ChatMessage[] | undefined;
  for (let i = 0; i < next.length; i++) {
    const message = next[i];
    let old: ChatMessage | undefined = previous[i];
    if (old === message || (!old && !byId)) continue;
    if (old?.id !== message.id) {
      byId ??= new Map(previous.map(item => [item.id, item]));
      old = byId.get(message.id);
    }
    if (old && (previousSource?.[i] === message || sameValue(old, message))) (result ??= next.slice())[i] = old;
  }
  return result ?? next;
}
