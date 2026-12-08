// The turn rail's data (TurnRail.tsx): the turns since the last compaction, one per prompt, and where their
// dots go. Kept apart from the component so the unit tests can load it.
import { turnOpening } from "../shared/turn-opening";
import type { ChatMessage, TurnIndexEntry } from "../shared/types";

/** A turn on the rail: `messageId` once loaded (its prompt's message), else only the index entry's `uuid`. */
export interface RailTurn { key: string; uuid?: string; messageId?: string; prompt: string; reply?: string; timestamp?: string }

/** The turns since the last compaction: the older ones from the index (it stops at the compaction too), then
 * the loaded ones; a loaded turn replaces its index entry. Once a compaction is loaded, the turns before it are
 * not on the rail (scrolling up still shows them). */
const openings = new WeakMap<ChatMessage, string>();
/** Unchanged messages keep their objects across snapshots (stable-messages.ts): their openings are kept too. */
function openingOf(message: ChatMessage) {
  let opening = openings.get(message);
  if (opening === undefined) openings.set(message, opening = turnOpening(message.text));
  return opening;
}

export function railTurns(messages: readonly ChatMessage[], older: readonly TurnIndexEntry[]): RailTurn[] {
  let from = messages.length;
  while (from > 0 && !messages[from - 1].beforeCompact) from--;
  const loaded: RailTurn[] = [], shown = new Set<string>();
  for (let i = from; i < messages.length; i++) {
    const message = messages[i];
    if (message.role !== "user") continue;
    if (message.recordUuid) shown.add(message.recordUuid);
    let reply: string | undefined;
    for (let j = i + 1; j < messages.length && messages[j].role !== "user" && reply === undefined; j++)
      if (messages[j].role === "assistant" && messages[j].text.trim()) reply = openingOf(messages[j]);
    loaded.push({ key: message.id, uuid: message.recordUuid, messageId: message.id, prompt: openingOf(message), reply, timestamp: message.timestamp });
  }
  if (from > 0) return loaded;
  const earlier = older.filter(entry => !shown.has(entry.uuid))
    .map(entry => ({ key: "index:" + entry.uuid, uuid: entry.uuid, prompt: entry.prompt, reply: entry.reply, timestamp: entry.timestamp }));
  return [...earlier, ...loaded];
}

/** Every snapshot brings new message objects: the previous turns while nothing on the rail changed, so its
 * effects (where the reader is) do not run again on each poll. */
export function sameTurns(a: readonly RailTurn[], b: readonly RailTurn[]) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i], y = b[i];
    if (x.key !== y.key || x.messageId !== y.messageId || x.uuid !== y.uuid || x.prompt !== y.prompt || x.reply !== y.reply || x.timestamp !== y.timestamp) return false;
  }
  return true;
}

/** Dots this far apart (px) while they fit in 70% of the height; closer than DOT_GAP they turn into ticks. */
export const SPACING = 20, DOT_GAP = 10, FILL = 0.7, PAD = 8;
/** Where each turn sits on a rail `space` px tall. */
export function railLayout(count: number, space: number) {
  const height = count > 1 ? Math.max(0, Math.min(space * FILL, (count - 1) * SPACING)) : 0;
  const step = count > 1 ? height / (count - 1) : 0;
  return { height, step, ticks: count > 1 && step < DOT_GAP };
}
