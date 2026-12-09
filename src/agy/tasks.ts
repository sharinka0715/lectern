import type { ActivityReadTarget, ActivitySample } from '../core/session-activity';
import { activityReadScript } from '../backend/activity-files';
import { taskFileScript, type TaskOutputWindow } from '../backend/task-output-files';
import { quoteShell as q } from '../backend/transport';
import { AGY_DIR, agySqliteScript } from './discovery';
import { agyDatabasePath } from './step-times';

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
