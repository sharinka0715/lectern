import type { ActivityReadTarget, ActivitySample } from '../core/session-activity';
import type { ActivityState } from '../shared/activity';
import { activityReadScript } from '../backend/activity-files';
import { taskFileScript, type TaskOutputWindow } from '../backend/task-output-files';
import { quoteShell as q } from '../backend/transport';
import { AGY_DIR, agySqliteScript } from './discovery';
import { agyDatabasePath, protobufFields, stepUpdated } from './step-times';

/**
 * Antigravity CLI's commands. One still running after its wait (run_command's WaitMsBeforeAsync, at most 10 s)
 * goes on as a background task, "<conversation>/task-<step>", whose output agy writes to
 * brain/<conversation>/.system_generated/tasks/task-<step>.log (transcript.ts reads the launch and the end).
 * While a command runs in the foreground agy shows no output and no line count (only with ctrl+o); its output so
 * far is in the command's step of agy's own conversation database, which agy updates about once a second.
 */
const CONVERSATION = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const TASK = /^task-\d{1,9}$/;
/** A step's payload is read up to this size (larger: no output shown for it). */
export const STEP_OUTPUT_BYTES = 256 * 1024;
/** Maximum payload size fetched when decoding a finished background task's structured outcome. */
const TASK_STATE_BYTES = 64 * 1024;
const GENERIC_STEP_TYPE = 132;

const taskDir = (conversation: string) => `${AGY_DIR}/brain/${q(conversation)}/.system_generated/tasks`;

/** A window of a background task's log (Backend.readTaskOutput). */
export function agyTaskOutputScript(conversation: string, taskId: string, window: TaskOutputWindow): string {
  if (!CONVERSATION.test(conversation) || !TASK.test(taskId)) throw new Error('Invalid task output');
  return taskFileScript(`${taskId}.log`, window, `lectern_task_read ${taskDir(conversation)} && exit 0`);
}

/** The tails of running background tasks' logs, in the session poll (the activity card's output). */
export function agyActivityScript(conversation: string, targets: ActivityReadTarget[]): string {
  if (!CONVERSATION.test(conversation)) return '';
  return activityReadScript(targets.filter(target => target.kind === 'shell' && TASK.test(target.taskId))
    .map(target => ({ ...target, dirs: [taskDir(conversation)], file: `${target.taskId}.log` })));
}

/** The payloads of the steps of commands running in the foreground, from agy's database of the conversation
 * (agySqliteScript: sqlite3, else Python off macOS): JSON rows { idx, n: size, p: hex of the first STEP_OUTPUT_BYTES }. */
export function agyStepOutputScript(conversation: string, steps: number[]): string {
  const list = [...new Set(steps)].filter(step => Number.isSafeInteger(step) && step >= 0).slice(0, 4);
  if (!CONVERSATION.test(conversation) || !list.length) return '';
  return agySqliteScript(agyDatabasePath(conversation),
    q(`select idx, length(step_payload) as n, hex(substr(step_payload, 1, ${STEP_OUTPUT_BYTES})) as p from steps where idx in (${list.join(', ')})`));
}

/** agyStepOutputScript's answer: each step's payload size and its bytes (the first STEP_OUTPUT_BYTES). */
export function parseStepPayloads(text: string): Map<number, { size: number; payload: Buffer }> {
  const payloads = new Map<number, { size: number; payload: Buffer }>();
  let rows: unknown;
  try { rows = JSON.parse(text.trim() || '[]'); } catch { return payloads; }
  for (const row of Array.isArray(rows) ? rows : []) {
    const item = row && typeof row === 'object' ? row as Record<string, unknown> : {};
    const step = Number(item.idx), size = Number(item.n), hex = typeof item.p === 'string' ? item.p : '';
    if (Number.isSafeInteger(step) && step >= 0 && Number.isSafeInteger(size) && /^(?:[0-9A-Fa-f]{2})*$/.test(hex)) payloads.set(step, { size, payload: Buffer.from(hex, 'hex') });
  }
  return payloads;
}

function varint(bytes: Buffer, at: number): [number, number] | undefined {
  let value = 0;
  for (let i = at, shift = 0; i < bytes.length && i < at + 10; i++, shift += 7) {
    value += (bytes[i] & 0x7f) * 2 ** shift;
    if (!(bytes[i] & 0x80)) return [value, i + 1];
  }
}
/** A protobuf message's fields (the bytes of length-delimited ones), or undefined when `bytes` is not one. */
function fields(bytes: Buffer): { field: number; bytes?: Buffer }[] | undefined {
  const list: { field: number; bytes?: Buffer }[] = [];
  for (let at = 0; at < bytes.length;) {
    const key = varint(bytes, at);
    if (!key || key[0] < 8) return;
    const field = Math.floor(key[0] / 8), wire = key[0] % 8;
    at = key[1];
    if (wire === 0) { const value = varint(bytes, at); if (!value) return; at = value[1]; list.push({ field }); }
    else if (wire === 1 || wire === 5) { at += wire === 1 ? 8 : 4; list.push({ field }); }
    else if (wire === 2) {
      const length = varint(bytes, at);
      if (!length || length[1] + length[0] > bytes.length) return;
      list.push({ field, bytes: bytes.subarray(length[1], length[1] + length[0]) });
      at = length[1] + length[0];
    } else return;
    if (at > bytes.length) return;
  }
  return list;
}
/** A command's output so far in its step's payload: the message whose field 1 is the command line, 2 the folder
 * it runs in and 4 what it printed (absent before it printed anything). */
export function commandOutput(payload: Buffer, command: string, depth = 0): string | undefined {
  const list = fields(payload);
  if (!list) return;
  const line = Buffer.from(command);
  if (list.find(item => item.field === 1)?.bytes?.equals(line) && list.some(item => item.field === 2 && item.bytes))
    return list.find(item => item.field === 4)?.bytes?.toString('utf8') ?? '';
  if (depth >= 8) return;
  for (const item of list) {
    if (!item.bytes || item.bytes.length <= line.length) continue;
    const found = commandOutput(item.bytes, command, depth + 1);
    if (found !== undefined) return found;
  }
}
/** How many lines a command printed (an unfinished last line counts). */
export function outputLines(text: string): number {
  if (!text) return 0;
  const lines = text.split('\n').length;
  return text.endsWith('\n') ? lines - 1 : lines;
}
/** The foreground commands' samples for the activity store (keyed by their tool_use ids; SessionActivityStore.samples). */
export function foregroundSamples(payloads: Map<number, { size: number; payload: Buffer }>, commands: { toolId: string; step: number; command: string }[]): ActivitySample[] {
  return commands.flatMap(({ toolId, step, command }) => {
    const read = payloads.get(step);
    if (!read || read.size > read.payload.length) return [];
    // Nothing printed yet (or still waiting for its permission): no count, as Claude Code's screen shows none either.
    const output = commandOutput(read.payload, command);
    return !output ? [] : [{ taskId: toolId, stamp: `0:${read.size}:0`, tail: output.slice(-4096), clipped: output.length > 4096, lines: outputLines(output) }];
  });
}

/** A background task step's live status in agy's conversation database (steps table: 2 = running, 3 = done, 4/5 = error, 6 = canceled). */
export interface AgyTaskState { stepType: number; stepStatus: number; created?: number; ended?: number; payload?: Buffer }

/** Live database state of running background schedules and shells (`task-<step>`): catches tasks agy cancelled or ended
 * without writing a transcript notice (TimerCondition early cancellation, /tasks cancellation, evicted one-shot timers). */
export function agyTaskStatesScript(conversation: string, targets: readonly ActivityReadTarget[]): string {
  const steps = [...new Set(targets
    .filter(target => target.running && (target.kind === 'schedule' || target.kind === 'shell') && TASK.test(target.taskId))
    .map(target => Number(target.taskId.slice(5)))
    .filter(step => Number.isSafeInteger(step) && step >= 0))].slice(0, 8);
  if (!CONVERSATION.test(conversation) || !steps.length) return '';
  return agySqliteScript(agyDatabasePath(conversation), q(
    `select idx, step_type as t, status as s, hex(metadata) as m, case when status >= 3 and length(step_payload) <= ${TASK_STATE_BYTES} then hex(step_payload) else '' end as p from steps where idx in (${steps.join(', ')})`));
}

export function parseTaskStates(text: string): Map<number, AgyTaskState> {
  const states = new Map<number, AgyTaskState>();
  const trimmed = text.trim();
  if (!trimmed || trimmed === 'none') return states;
  let rows: unknown;
  try { rows = JSON.parse(trimmed); } catch { return states; }
  for (const row of Array.isArray(rows) ? rows : []) {
    const item = row && typeof row === 'object' ? row as Record<string, unknown> : {};
    const idx = Number(item.idx), stepType = Number(item.t), stepStatus = Number(item.s);
    if (!Number.isSafeInteger(idx) || idx < 0 || !Number.isSafeInteger(stepType) || !Number.isSafeInteger(stepStatus)) continue;
    const times = typeof item.m === 'string' ? stepUpdated(item.m) : undefined;
    const hex = typeof item.p === 'string' && /^(?:[0-9A-Fa-f]{2})+$/.test(item.p) ? item.p : '';
    states.set(idx, { stepType, stepStatus, ...(times && { created: times.created, ...(times.updated !== undefined && { ended: times.updated }) }),
      ...(hex && { payload: Buffer.from(hex, 'hex') }) });
  }
  return states;
}

type EndStatus = Exclude<ActivityState, 'running' | 'unobserved'>;
const fieldBytes = (list: readonly [number, number | Uint8Array][], id: number) => {
  const value = list.find(([field, data]) => field === id && data instanceof Uint8Array)?.[1];
  return value instanceof Uint8Array ? value : undefined;
};
const fieldNumber = (list: readonly [number, number | Uint8Array][], id: number) => {
  const value = list.find(([field, data]) => field === id && typeof data === 'number')?.[1];
  return typeof value === 'number' ? value : undefined;
};
const utf8 = (bytes: Uint8Array | undefined) => bytes ? Buffer.from(bytes).toString('utf8') : undefined;

/** Structured outcome from a finished GENERIC step payload (field 140 -> 2 -> 6: Schedule or RunCommand Any). */
export function genericTaskOutcome(payload: Buffer, stepStatus: number): { status?: EndStatus; exitCode?: number; summary?: string } | undefined {
  try {
    const generic = fieldBytes(protobufFields(payload), 140);
    const result = generic && fieldBytes(protobufFields(generic), 2);
    if (!result) return;
    const resultFields = protobufFields(result);
    const raw = utf8(fieldBytes(resultFields, 1))?.trim();
    const summary = raw?.replace(/^Duration: [^\n]*(?:\n|$)/, '').trim() || undefined;
    const anyBytes = fieldBytes(resultFields, 6);
    if (anyBytes) {
      const anyFields = protobufFields(anyBytes), typeUrl = utf8(fieldBytes(anyFields, 1)), detail = fieldBytes(anyFields, 2);
      if (typeUrl === 'type.googleapis.com/exa.cortex.core.tools.Schedule' && detail) {
        const outcome = utf8(fieldBytes(protobufFields(detail), 2));
        if (outcome === 'cancelled' || outcome === 'cancelled_early') return { status: 'stopped', ...(summary && { summary }) };
        if (outcome === 'fired' || outcome === 'completed') return { status: 'completed', ...(summary && { summary }) };
        if (outcome === 'failed' || outcome === 'error') return { status: 'failed', ...(summary && { summary }) };
      } else if (typeUrl === 'type.googleapis.com/exa.cortex.core.tools.RunCommand') {
        if (stepStatus === 6) return { status: 'stopped', ...(summary && { summary }) };
        if (stepStatus === 3) {
          const code = detail ? fieldNumber(protobufFields(detail), 1) : undefined;
          if (code === undefined || code === 0) return { status: 'completed', exitCode: 0, ...(summary && { summary }) };
          if (code > 0 && code < 0x80000000) return { status: 'failed', exitCode: code, ...(summary && { summary }) };
          return { status: 'stopped', ...(summary && { summary }) };
        }
      }
    }
    return summary ? { summary } : undefined;
  } catch { return; }
}

/** End-state samples for background schedules/shells whose database step is already finished/cancelled. */
export function taskStateSamples(states: ReadonlyMap<number, AgyTaskState>, targets: readonly ActivityReadTarget[], now = Date.now()): ActivitySample[] {
  const out: ActivitySample[] = [];
  for (const target of targets) {
    if (!target.running || (target.kind !== 'schedule' && target.kind !== 'shell') || !TASK.test(target.taskId)) continue;
    const state = states.get(Number(target.taskId.slice(5)));
    if (!state || state.stepType !== GENERIC_STEP_TYPE || state.stepStatus < 3) continue;
    const expected = target.createdAt ? Date.parse(target.createdAt) : NaN;
    if (Number.isFinite(expected) && (state.created === undefined || Math.abs(Math.floor(state.created / 1000) * 1000 - expected) > 2000)) continue;
    const parsed = state.payload?.length ? genericTaskOutcome(state.payload, state.stepStatus) : undefined;
    let status = parsed?.status;
    if (!status) {
      if (state.stepStatus === 6) status = 'stopped';
      else if (state.stepStatus === 4 || state.stepStatus === 5) status = 'failed';
      else if (state.stepStatus === 3) {
        if (target.kind === 'schedule') status = parsed?.summary && /\bcancel/i.test(parsed.summary) ? 'stopped' : 'completed';
        else if (state.ended !== undefined && now - state.ended >= 5000) status = 'completed';
      }
    }
    if (!status) continue;
    out.push({ taskId: target.taskId, stamp: '', tail: '', clipped: false, status,
      ...(state.ended !== undefined && { endedAt: new Date(state.ended).toISOString() }),
      ...(parsed?.summary && { summary: parsed.summary }),
      ...(parsed?.exitCode !== undefined && { exitCode: parsed.exitCode }) });
  }
  return out;
}
