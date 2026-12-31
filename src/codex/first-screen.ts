import type { JsonRecord } from '../core/jsonl';
import { isTranscriptTurnStart } from '../core/transcript-store';
import type { HistoryCursor, HistoryPage } from '../backend/transcript-pages';

/**
 * A Codex CLI conversation's first screen, as Claude Code's (backend/transcript-pages.ts select: the last 24 turns or 256
 * rows). A rewind or a /fork starts a new rollout file holding only the turns since (lineage.ts), and the first read of a
 * thread (read.ts codexWindowScript) is its current file from a turn's start: after a rewind that can be one turn. So when
 * that read reaches its file's start, it goes on into the files before it with older pages (CodexBackend.readOlderHistory's
 * own), each cut at a turn's start, until the screen holds that many turns or rows or the history starts.
 */
export interface ScreenCount { turns: number; rows: number }
/** Claude Code's: a screen holds this many turns, or rows (tests read with less). */
export const FIRST_SCREEN: Readonly<ScreenCount> = { turns: 24, rows: 256 };
/** The first older page read for it (then 4x the last), and the most read for it in all. */
export const FIRST_EXTRA_BYTES = 1024 * 1024;
export const MAX_EXTRA_BYTES = 16 * 1024 * 1024;

/** What records add to a screen: turns (a person's prompt or command: core/transcript-store.ts isTranscriptTurnStart)
 * and rows (each record but the ones that stand for a line Codex keeps for itself: transcript.ts hidden). */
export function screenCount(records: Iterable<JsonRecord>, sessionId: string): ScreenCount {
  let turns = 0, rows = 0;
  for (const record of records) {
    if (record.subtype === 'codex_line') continue;
    rows++;
    if (isTranscriptTurnStart(record, sessionId)) turns++;
  }
  return { turns, rows };
}
export const screenFull = (count: ScreenCount, limit = FIRST_SCREEN) => count.turns >= limit.turns || count.rows >= limit.rows;
const plus = (a: ScreenCount, b: ScreenCount): ScreenCount => ({ turns: a.turns + b.turns, rows: a.rows + b.rows });

/** A rollout line's records in an older page, and where the line starts in the history (lineage.ts logicalOffset). */
export interface PageLine { offset: number; records: JsonRecord[] }
/** An older page as CodexBackend reads it: its lines' records; where it starts in the history and where its turns do
 * (the page's start first when it is one); where the page before it ends (none: the history starts here). */
export interface TurnPage { lines: PageLine[]; start: number; turnStarts: number[]; olderCursor?: HistoryCursor; skipped?: number }

/** A page's lines as Lectern's history page: each record written once; `lineStarts` where each line's records start. */
export function historyPage(lines: readonly PageLine[], olderCursor?: HistoryCursor): HistoryPage {
  const parts: Buffer[] = [], lineStarts: { at: number; offset: number }[] = [];
  let at = 0;
  for (const line of lines) {
    if (!line.records.length) continue;
    lineStarts.push({ at, offset: line.offset });
    for (const record of line.records) { const bytes = Buffer.from(JSON.stringify(record) + '\n'); parts.push(bytes); at += bytes.length; }
  }
  return { jsonl: Buffer.concat(parts, at), lineStarts, ...(olderCursor && { olderCursor }) };
}

/** The part of `page` the first screen takes before what it shows (`shown`): from the latest of the page's turn starts
 * with which the screen is full, else all of it (`full` false: read on before it). `cursor`: the read's cursor (the
 * part's olderCursor is it at the part's start). */
export function firstScreenPart(page: TurnPage, shown: ScreenCount, sessionId: string, cursor: HistoryCursor, limit = FIRST_SCREEN): { lines: PageLine[]; count: ScreenCount; full: boolean; olderCursor?: HistoryCursor } {
  const counts = page.lines.map(line => screenCount(line.records, sessionId));
  const starts = [...new Set(page.turnStarts)].filter(start => start >= page.start).sort((a, b) => b - a);
  let suffix: ScreenCount = { turns: 0, rows: 0 }, index = page.lines.length;
  for (const start of starts) {
    while (index > 0 && page.lines[index - 1].offset >= start) suffix = plus(suffix, counts[--index]);
    const count = plus(shown, suffix);
    if (screenFull(count, limit)) return { lines: page.lines.slice(index), count, full: true, ...(start > 0 && { olderCursor: { ...cursor, before: start } }) };
  }
  return { lines: page.lines, count: plus(shown, counts.reduce(plus, { turns: 0, rows: 0 })), full: false, ...(page.olderCursor && { olderCursor: page.olderCursor }) };
}
