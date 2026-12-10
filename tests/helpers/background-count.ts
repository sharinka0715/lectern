import { readFileSync } from 'node:fs';
import type { JsonRecord } from '../../src/core/jsonl';
import { MessageDisplay } from '../../src/core/message-display';
import { SessionActivityStore } from '../../src/core/session-activity';
import { adoptSidechain } from '../../src/core/subagent-records';
import type { SessionActivity } from '../../src/shared/activity';
import type { SubagentFile } from '../../src/shared/types';

/**
 * tests/fixtures/background-count-<version>: scripts/cc-matrix/probe-background-count.mjs in the matrix
 * sandbox (real Claude Code, loopback fake API), trimmed by dropping records outside the parent chain that
 * Lectern does not read and the payload of bulky attachments. Background subagents A and B are launched,
 * then a second turn runs; A reports; C and D are launched and report together; W starts two background
 * shells, reports while they run, and again as each ends (agent-<W>.jsonl is its own transcript); S is
 * stopped with TaskStop; N launches a background subagent NN of its own and reports while it runs, NN then
 * reports; U is launched and every background subagent stopped from the terminal (ctrl+x ctrl+k); E is
 * launched, a reply is stopped with Esc, a `!` command runs; the process ends and the session is resumed.
 * stages.json: per stage, how many records the main transcript and W's had, the turn_duration records so
 * far, and every subagent's meta fields (with the time its transcript ends with the native interruption).
 */
export const BACKGROUND_VERSIONS = ['2.1.332', '2.1.337', '2.1.341'] as const;
export interface Stage { name: string; records: number; w: number; turnDurations: { at: string; agents: number; workflows: number }[];
  metas: Record<string, { description?: string; toolUseId?: string; finished?: boolean; revivedAt?: string; stoppedByUser?: boolean;
    requestShape?: string; parentAgentId?: string; interruptedAt?: string }> }
export interface Fixture { version: string; sid: string; rows: JsonRecord[]; w: string; wLines: string[]; stages: Stage[]; stage: (name: string) => Stage }

const parse = (text: string) => text.split('\n').filter(Boolean);
export function load(version: string): Fixture {
  const dir = new URL(`../fixtures/background-count-${version}/`, import.meta.url);
  const rows = parse(readFileSync(new URL('session.jsonl', dir), 'utf8')).map(line => JSON.parse(line) as JsonRecord);
  const { stages, w } = JSON.parse(readFileSync(new URL('stages.json', dir), 'utf8')) as { stages: Stage[]; w: string };
  const wLines = parse(readFileSync(new URL(`agent-${w}.jsonl`, dir), 'utf8'));
  const sid = String(rows.find(row => typeof row.sessionId === 'string')!.sessionId);
  return { version, sid, rows, w, wLines, stages, stage: name => {
    const found = stages.find(stage => stage.name === name);
    if (!found) throw new Error(`${version}: no stage ${name}`);
    return found;
  } };
}

export const encode = (rows: readonly JsonRecord[]) => rows.map(row => JSON.stringify(row) + '\n').join('');

/** When a meta file was last written, near enough: the newest main record before the first stage that
 * saw it as it is at `stage` (the poll lists the file's mtime). */
function metaWritten(fixture: Fixture, stage: Stage, agentId: string): string | undefined {
  const index = fixture.stages.indexOf(stage), now = JSON.stringify(stage.metas[agentId]);
  let first = index;
  while (first > 0 && JSON.stringify(fixture.stages[first - 1].metas[agentId]) === now) first--;
  return fixture.rows.slice(0, fixture.stages[first].records).map(row => row.timestamp).filter((at): at is string => typeof at === 'string').sort().at(-1);
}

/** The subagent folder as the poll lists it at that stage (backend/subagent-files.ts). */
export const filesAt = (fixture: Fixture, stage: Stage): SubagentFile[] => Object.entries(stage.metas).map(([agentId, meta]) => ({
  agentId, description: meta.description, toolUseId: meta.toolUseId, isBuiltIn: true, metaModifiedAt: metaWritten(fixture, stage, agentId),
  ...(meta.finished && { finished: true }), ...(meta.revivedAt && { revivedAt: meta.revivedAt }), ...(meta.stoppedByUser && { stoppedByUser: true }),
  ...(meta.interruptedAt && { interruptedAt: meta.interruptedAt }), ...(meta.requestShape === 'foreground' && { foreground: true }),
  ...(meta.parentAgentId && { parentAgentId: meta.parentAgentId }) }));

/** W's background shells as the poll reads them from its own transcript at that stage (backend/subagent-shells.ts). */
export function shellsAt(fixture: Fixture, stage: Stage): SessionActivity[] {
  const store = new SessionActivityStore(fixture.sid);
  store.ingest(fixture.wLines.slice(0, stage.w).flatMap((line): JsonRecord[] => { const row = adoptSidechain(JSON.parse(line) as JsonRecord, fixture.w); return row ? [row] : []; }));
  return store.snapshot(true).filter(item => item.kind === 'shell' && item.background === true).map(item => ({ ...item, subagent: { id: fixture.w } }));
}

/** The main transcript's first `count` records in one read. */
export function readWhole(fixture: Fixture, count: number) {
  const display = new MessageDisplay(fixture.sid);
  display.ingestJsonl(encode(fixture.rows.slice(0, count)), true, false);
  return display;
}

/** `rows` opened at record `cut`, older pages of `size` records loaded after it (Controller). */
export function paged(fixture: Fixture, rows: readonly JsonRecord[], cut: number, size: number) {
  const display = new MessageDisplay(fixture.sid);
  display.ingestJsonl(encode(rows.slice(cut)), true, cut > 0);
  for (let end = cut; end > 0;) {
    const start = Math.max(0, end - size);
    display.prependJsonl(encode(rows.slice(start, end)), start > 0, true, true);
    end = start;
  }
  return display;
}
