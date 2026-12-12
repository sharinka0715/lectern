// Codex CLI rollout fixtures (tests/fixtures/codex/transcripts/<scenario>/) read as the Codex backend would.
import { readdirSync, readFileSync } from 'node:fs';
import { MessageDisplay } from '../../src/core/message-display';
import type { JsonRecord } from '../../src/core/jsonl';
import { codexLineage, rolloutOf, segmentContext, type CodexLineage, type CodexSessionMeta } from '../../src/codex/lineage';
import { CodexTopology, translateLines, type CodexLine, type CodexTranslateContext } from '../../src/codex/transcript';

export interface Fixture { name: string; rollout: string; meta: CodexSessionMeta; bytes: Buffer }
/** A scenario's rollout files. */
export function fixtures(scenario: string): Fixture[] {
  const dir = new URL(`../fixtures/codex/transcripts/${scenario}/`, import.meta.url);
  return readdirSync(dir).filter(name => name.endsWith('.jsonl')).sort().map(name => {
    const bytes = readFileSync(new URL(name, dir)), found = rolloutOf(name, bytes.toString('utf8', 0, bytes.indexOf(10)))!;
    return { name, ...found, bytes };
  });
}
/** The complete lines of `bytes` from `start` to `end`, with their offsets. */
export function linesOf(bytes: Buffer, start = 0, end = bytes.length): CodexLine[] {
  const lines: CodexLine[] = [];
  for (let at = start; at < end;) {
    const stop = bytes.indexOf(10, at);
    if (stop < 0 || stop >= end) break;
    lines.push({ text: bytes.toString('utf8', at, stop), offset: at });
    at = stop + 1;
  }
  return lines;
}
/** The history `current` ends, oldest segment first, with each segment's file. */
export function lineageOf(files: Fixture[], current: Fixture): { lineage: CodexLineage; parts: { file: Fixture; context: CodexTranslateContext; end: number }[] } {
  const lineage = codexLineage(current, rollout => files.find(file => file.rollout === rollout)?.meta);
  return { lineage, parts: lineage.segments.map(segment => {
    const file = files.find(item => item.rollout === segment.rollout)!;
    return { file, context: segmentContext(segment, { sessionId: current.meta.id }), end: segment.end ?? file.bytes.length };
  }) };
}
/** Every record of the history, read in one go. */
export function readAll(files: Fixture[], current: Fixture): JsonRecord[] {
  return lineageOf(files, current).parts.flatMap(part => translateLines(linesOf(part.file.bytes, 0, part.end), part.context, new CodexTopology()));
}
export const encode = (records: JsonRecord[]) => Buffer.from(records.map(record => JSON.stringify(record)).join('\n') + (records.length ? '\n' : ''));
export function project(records: JsonRecord[], sessionId: string) {
  const display = new MessageDisplay(sessionId);
  display.ingestJsonl(encode(records), true, false);
  return display.getMessages();
}
