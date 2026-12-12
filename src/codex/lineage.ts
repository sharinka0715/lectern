import type { JsonRecord } from '../core/jsonl';
import { rolloutIdOf, type CodexTranslateContext } from './transcript';

/**
 * A Codex thread's history across rollout files (research/storage.md §3.4–3.8). A rewind writes a new file
 * (`…-<thread>_<rollout>.jsonl`) whose first line's session_meta.history_base names the file it continues
 * ({thread_id: <that file's rollout id>, end_ordinal_exclusive, end_byte_offset}): the history is that file's first
 * end_byte_offset bytes, then this file. A /fork's new thread does the same with the source thread's current file
 * (and forked_from_id). So a thread is a chain of segments, oldest first; each but the last is a prefix of its file.
 * A subagent's file copies its parent's history in instead (ordinals below subagent_history_start_ordinal).
 */

/** What a rollout's first line (its session_meta) says about where it belongs. */
export interface CodexSessionMeta {
  /** The thread id (the same in a rewind's file; a fork's or a subagent's own). */
  id: string;
  /** The root thread (a subagent's is its parent's root). */
  sessionId?: string;
  timestamp?: string; cwd?: string; originator?: string; cliVersion?: string;
  /** "cli", "vscode", "exec", or the subagent's spawn ({subagent: …}) as written. */
  source?: unknown; threadSource?: string;
  /** "paginated" (0.177.3) or "legacy" (older Codex CLI, no ordinals). */
  historyMode?: string;
  ordinal?: number;
  historyBase?: { rollout: string; endOrdinal: number; endByte: number };
  forkedFrom?: { thread: string; ordinal?: number };
  parentThread?: string; subagentStart?: number;
  /** A mid-turn fork (a side chat): shown without the history it forked from (thread-store rollout_lineage.rs hides_parent). */
  attached?: boolean;
  agentPath?: string; agentNickname?: string; agentRole?: string;
}

const object = (value: unknown): JsonRecord => value && typeof value === 'object' && !Array.isArray(value) ? value as JsonRecord : {};
const text = (value: unknown): string | undefined => typeof value === 'string' && value ? value : undefined;
const count = (value: unknown): number | undefined => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;

/** A rollout's session_meta (its first line), or undefined when the line is not one. */
export function sessionMeta(line: string): CodexSessionMeta | undefined {
  let value: JsonRecord;
  try { value = object(JSON.parse(line)); } catch { return; }
  const meta = object(value.payload), id = text(meta.id);
  if (value.type !== 'session_meta' || !id) return;
  const base = object(meta.history_base), spawn = object(object(object(meta.source).subagent).thread_spawn);
  const rollout = text(base.thread_id), endOrdinal = count(base.end_ordinal_exclusive), endByte = count(base.end_byte_offset);
  const forked = text(meta.forked_from_id);
  return { id: id.toLowerCase(), ...(text(meta.session_id) && { sessionId: text(meta.session_id)!.toLowerCase() }),
    ...(text(meta.timestamp) && { timestamp: text(meta.timestamp) }), ...(text(meta.cwd) && { cwd: text(meta.cwd) }),
    ...(text(meta.originator) && { originator: text(meta.originator) }), ...(text(meta.cli_version) && { cliVersion: text(meta.cli_version) }),
    ...(meta.source !== undefined && { source: meta.source }), ...(text(meta.thread_source) && { threadSource: text(meta.thread_source) }),
    ...(text(meta.history_mode) && { historyMode: text(meta.history_mode) }), ...(count(value.ordinal) !== undefined && { ordinal: count(value.ordinal) }),
    ...(rollout && endOrdinal !== undefined && endByte !== undefined && { historyBase: { rollout: rollout.toLowerCase(), endOrdinal, endByte } }),
    ...(forked && { forkedFrom: { thread: forked.toLowerCase(), ...(count(meta.forked_from_ordinal_exclusive) !== undefined && { ordinal: count(meta.forked_from_ordinal_exclusive) }) } }),
    ...(text(meta.parent_thread_id) ?? text(spawn.parent_thread_id) ? { parentThread: (text(meta.parent_thread_id) ?? text(spawn.parent_thread_id))!.toLowerCase() } : {}),
    ...(count(meta.subagent_history_start_ordinal) !== undefined && { subagentStart: count(meta.subagent_history_start_ordinal) }),
    ...(meta.attached_thread === true && { attached: true }),
    ...(text(meta.agent_path) ?? text(spawn.agent_path) ? { agentPath: text(meta.agent_path) ?? text(spawn.agent_path) } : {}),
    ...(text(meta.agent_nickname) ?? text(spawn.agent_nickname) ? { agentNickname: text(meta.agent_nickname) ?? text(spawn.agent_nickname) } : {}),
    ...(text(meta.agent_role) ?? text(spawn.agent_role) ? { agentRole: text(meta.agent_role) ?? text(spawn.agent_role) } : {}) };
}

/** What kind of thread a rollout holds: a conversation of its own, a subagent's, Codex's automatic reviewer's (guardian),
 * an attached side chat (/side), or a non-interactive `codex exec` run. */
export function threadKind(meta: CodexSessionMeta): 'main' | 'subagent' | 'guardian' | 'side' | 'exec' {
  const sub = object(object(meta.source).subagent);
  if (meta.threadSource === 'guardian_review' || sub.other === 'guardian') return 'guardian';
  if (meta.threadSource === 'subagent' || Object.keys(sub).length) return 'subagent';
  if (meta.threadSource === 'tui_side_chat') return 'side';
  return meta.source === 'exec' || meta.originator === 'codex_exec' ? 'exec' : 'main';
}

/** One file's part of a thread's history: all of the current file, the first `end` bytes of an earlier one. */
export interface CodexSegment {
  rollout: string; meta: CodexSessionMeta;
  /** The history's bytes of this file end here (the next segment's history_base.end_byte_offset); none: the current file. */
  end?: number;
  /** Where this file's byte 0 sits in the history as one byte sequence (the earlier segments' lengths summed). */
  logicalStart: number;
}
export interface CodexLineage { segments: CodexSegment[]; missing?: string }

/** The segments of the history `current` ends (oldest first): back along history_base while `find` knows the rollout it
 * names (its file's session_meta), stopping at a loop. `missing`: a rollout named but not found (the history starts later). */
export function codexLineage(current: { rollout: string; meta: CodexSessionMeta }, find: (rollout: string) => CodexSessionMeta | undefined): CodexLineage {
  const chain: Omit<CodexSegment, 'logicalStart'>[] = [{ rollout: current.rollout.toLowerCase(), meta: current.meta }];
  const seen = new Set([chain[0].rollout]);
  let base = current.meta.attached ? undefined : current.meta.historyBase, missing: string | undefined;
  while (base && base.endByte > 0 && !seen.has(base.rollout)) {
    const meta = find(base.rollout);
    if (!meta) { missing = base.rollout; break; }
    seen.add(base.rollout);
    chain.unshift({ rollout: base.rollout, meta, end: base.endByte });
    base = meta.historyBase;
  }
  let at = 0;
  const segments = chain.map(segment => { const placed = { ...segment, logicalStart: at }; at += segment.end ?? 0; return placed; });
  return { segments, ...(missing && { missing }) };
}

/** Where reading older history goes on from `at` (a file and the offset its read reached back to): the same file while
 * bytes are left before it, then the file before it in the history at the end of its part; undefined at the start. */
export function olderRead(lineage: CodexLineage, at: { rollout: string; before: number }): { rollout: string; before: number } | undefined {
  const index = lineage.segments.findIndex(segment => segment.rollout === at.rollout.toLowerCase());
  if (index < 0) return;
  const segment = lineage.segments[index];
  if (at.before > 0) return { rollout: segment.rollout, before: segment.end === undefined ? at.before : Math.min(at.before, segment.end) };
  const previous = lineage.segments[index - 1];
  return previous?.end ? { rollout: previous.rollout, before: previous.end } : undefined;
}
/** A file offset as a position in the whole history (TurnIndexEntry.offset), and back. */
export function logicalOffset(lineage: CodexLineage, rollout: string, offset: number): number | undefined {
  const segment = lineage.segments.find(item => item.rollout === rollout.toLowerCase());
  return segment && (segment.end === undefined || offset <= segment.end) ? segment.logicalStart + offset : undefined;
}
export function fileOffset(lineage: CodexLineage, logical: number): { rollout: string; offset: number } | undefined {
  // Each segment starts where the one before it ends.
  const segment = [...lineage.segments].reverse().find(item => logical >= item.logicalStart);
  return segment && logical >= 0 ? { rollout: segment.rollout, offset: logical - segment.logicalStart } : undefined;
}

/** How to translate a segment's lines (transcript.ts): its rollout, where its first line hangs, and for a subagent's own file
 * whose sidechain it is, where its own history starts. `sessionId`: the id Lectern shows the conversation under. */
export function segmentContext(segment: Pick<CodexSegment, 'rollout' | 'meta'>, options: { sessionId?: string; cwd?: string; subagent?: boolean } = {}): CodexTranslateContext {
  const { meta } = segment, base = meta.attached ? undefined : meta.historyBase;
  const subagent = options.subagent ?? threadKind(meta) === 'subagent';
  return { rollout: segment.rollout.toLowerCase(), sessionId: options.sessionId ?? meta.id, ...(options.cwd ?? meta.cwd ? { cwd: options.cwd ?? meta.cwd } : {}),
    ...(base && { base: { rollout: base.rollout, end: base.endOrdinal } }),
    // A side chat's first line starts its history (nothing before it is shown).
    ...(meta.attached && !subagent && { historyStart: meta.ordinal ?? 0 }),
    ...(subagent && { agentId: meta.id, ...(meta.subagentStart !== undefined && { historyStart: meta.subagentStart }), ...(meta.agentPath && { agentPath: meta.agentPath }) }) };
}
/** The rollout id of a file, with its session_meta (the first line). */
export function rolloutOf(name: string, firstLine: string): { rollout: string; meta: CodexSessionMeta } | undefined {
  const rollout = rolloutIdOf(name), meta = sessionMeta(firstLine);
  return rollout && meta ? { rollout, meta } : undefined;
}
