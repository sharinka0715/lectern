// The turn rail's data (TurnRail.tsx): one turn per prompt and a line at each compaction, and where they go.
// Kept apart from the component so the unit tests can load it.
import { turnOpening } from "../shared/turn-opening";
import { answerText } from "../shared/reply-process";
import type { ChatMessage, TurnScan } from "../shared/types";

/** A turn on the rail: `messageId` once loaded (its prompt's message), else only the index entry's `uuid`. */
export interface RailTurn { key: string; uuid?: string; messageId?: string; prompt: string; reply?: string; timestamp?: string }
/** A compaction: a line above turn `before` (`turns.length`: below the last one). */
export interface RailCompaction { key: string; before: number; at?: string }
export interface Rail { turns: RailTurn[]; compactions: RailCompaction[] }

const openings = new WeakMap<ChatMessage, string>();
/** Unchanged messages keep their objects across snapshots (stable-messages.ts): their openings are kept too. A reply's
 * is that of what it shows with its work folded (an Antigravity CLI answer, answerText), else of its text. */
function openingOf(message: ChatMessage) {
  let opening = openings.get(message);
  if (opening === undefined) openings.set(message, opening = turnOpening(answerText(message) || message.text));
  return opening;
}

/** Every loaded turn, and before them the ones the scan found back to the nearest compaction above them
 * (or the start); a line at each compaction: between loaded turns, above the first loaded one when the
 * loaded history starts at one, or above the scanned ones when the scan stopped at one. Reading older pages
 * past that compaction brings the stretch before it, back to the one before (the next scan). */
export function railTurns(messages: readonly ChatMessage[], scan: TurnScan): Rail {
  const loaded: RailTurn[] = [], shown = new Set<string>(), compactions: RailCompaction[] = [], seen = new Set<string>();
  // Two compactions with no turn between them: one line.
  const line = (before: number, compaction: { uuid: string; at?: string }) => {
    seen.add(compaction.uuid);
    const item = { key: "compact:" + compaction.uuid, before, ...(compaction.at && { at: compaction.at }) };
    // The pass visits boundaries in increasing order.
    if (compactions.at(-1)?.before === before) compactions[compactions.length - 1] = item;
    else compactions.push(item);
  };
  if (messages[0]?.afterCompact) line(0, messages[0].afterCompact);
  for (let i = 0; i < messages.length; i++) {
    const message = messages[i];
    if (message.role === "user") {
      if (message.recordUuid) shown.add(message.recordUuid);
      let reply: string | undefined;
      for (let j = i + 1; j < messages.length && messages[j].role !== "user" && reply === undefined; j++)
        if (messages[j].role === "assistant" && messages[j].text.trim()) reply = openingOf(messages[j]);
      loaded.push({ key: message.id, uuid: message.recordUuid, messageId: message.id, prompt: openingOf(message), reply, timestamp: message.timestamp });
    }
    if (message.compactAfter) line(loaded.length, message.compactAfter);
  }
  // A scan from before the pages read since reached its compaction is stale: its turns are loaded now.
  const fresh = !scan.compaction || !seen.has(scan.compaction.uuid);
  const earlier = (fresh ? scan.entries : []).filter(entry => !shown.has(entry.uuid))
    .map(entry => ({ key: "index:" + entry.uuid, uuid: entry.uuid, prompt: entry.prompt, reply: entry.reply, timestamp: entry.timestamp }));
  for (const item of compactions) item.before += earlier.length;
  if (fresh && scan.compaction && !compactions.some(item => item.before === 0)) compactions.unshift({ key: "compact:" + scan.compaction.uuid, before: 0,
    ...(scan.compaction.timestamp && { at: scan.compaction.timestamp }) });
  return { turns: [...earlier, ...loaded], compactions };
}

/** Card text can change every frame. Only rebuild dots and the DOM index if a target moves. */
export function sameRailLayout(a: Rail, b: Rail) {
  if (a.turns.length !== b.turns.length || a.compactions.length !== b.compactions.length) return false;
  for (let i = 0; i < a.turns.length; i++) {
    const x = a.turns[i], y = b.turns[i];
    if (x.key !== y.key || x.messageId !== y.messageId) return false;
  }
  return a.compactions.every((x, i) => x.key === b.compactions[i].key && x.before === b.compactions[i].before);
}

/** Dots this far apart (px) while they fit in 70% of the height; closer than DOT_GAP they turn into ticks.
 * A compaction's line has a gap of its own (LINE_GAP, less when many share the room) so it shows between ticks. */
export const SPACING = 20, DOT_GAP = 10, FILL = 0.7, PAD = 8, LINE_GAP = 14;
/** Where each turn (`turns`) and each compaction line (`lines`, in the order of `before`) sits down a rail
 * `space` px tall, from the top of its track; `height`: from the first to the last of them. */
export function railLayout(count: number, before: readonly number[], space: number) {
  const fit = space * FILL, gaps = before.length;
  const gap = gaps ? Math.max(2, Math.min(LINE_GAP, fit / 3 / gaps)) : 0;
  const step = count > 1 ? Math.max(0, Math.min(SPACING, (fit - gaps * gap) / (count - 1))) : 0;
  const turns: number[] = [], lines: number[] = [];
  let next = 0, y = PAD;
  for (let i = 0; i <= count; i++) {
    if (i > 0) y = turns[i - 1] + (i < count ? step : 0);
    for (; next < gaps && before[next] <= i; next++) {
      lines.push(i === 0 ? PAD + gap / 2 : i === count ? turns[i - 1] + gap / 2 : turns[i - 1] + (step + gap) / 2);
      y += gap;
    }
    if (i < count) turns.push(y);
  }
  const end = Math.max(turns.at(-1) ?? PAD, lines.at(-1) !== undefined && before.at(-1)! >= count ? (turns.at(-1) ?? PAD) + gap : PAD);
  return { height: end - PAD, step, ticks: count > 1 && step < DOT_GAP, turns, lines };
}

/** The turn nearest to `y` (from the top of the track), by its place in `positions` (in order). */
export function nearestTurn(positions: readonly number[], y: number) {
  let low = 0, high = positions.length - 1;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (positions[middle] < y) low = middle + 1; else high = middle;
  }
  return low > 0 && y - positions[low - 1] < positions[low] - y ? low - 1 : low;
}

/** Once there are at least two ticks per CSS pixel they overlap. Paint
 * each continuous strip once. Leave the precise positions in railLayout
 * for pointer hit testing, keyboard selection, arrows and the hover card. */
export function railBands(turns: ReadonlyArray<Pick<RailTurn, "messageId">>, layout: ReturnType<typeof railLayout>) {
  if (turns.length < 2 || layout.step > 0.5) return;
  const bands: { from: number; to: number; unloaded: boolean }[] = [];
  for (let index = 0; index < turns.length; index++) {
    const previous = bands.at(-1), unloaded = !turns[index].messageId;
    // A compaction always adds at least two pixels between neighbors.
    if (previous && previous.unloaded === unloaded && layout.turns[index] - layout.turns[index - 1] <= 1)
      previous.to = index;
    else bands.push({ from: index, to: index, unloaded });
  }
  return bands;
}
