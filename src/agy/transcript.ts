import { createHash } from 'node:crypto';
import type { JsonRecord } from '../core/jsonl';
import { agyImageMentions } from './attachments';

/**
 * Antigravity CLI writes one JSON object per step to
 * `~/.gemini/antigravity-cli/brain/<conversation>/.system_generated/logs/transcript.jsonl`.
 * Lectern's projection (TranscriptStore, MessageDisplay) reads Claude Code records, so each
 * step becomes Claude-shaped records here.
 *
 * Ids come from the line's byte position (stable across reads; the file is only appended to).
 * After a rewind agy appends the new steps with step indices again, so a step's parent is the
 * most recent earlier line whose index is one less (AgyTopology walks lines in file order), or
 * less still where agy left steps out.
 */
export interface AgyStep {
  step_index: number;
  source?: string;
  type?: string;
  status?: string;
  created_at?: string;
  content?: string;
  thinking?: string;
  error?: string;
  model?: string;
  input_tokens?: number;
  output_tokens?: number;
  cache_read_tokens?: number;
  tool_calls?: { name?: string; args?: Record<string, unknown> }[];
  /** A command's exit code, on its result (agy 1.5.30). */
  exit_code?: number;
  /** Files attached to a prompt (images pasted or dropped in the box): agy's own copies on the machine. */
  media?: { mime_type?: string; uri?: string }[];
}

/** A token count agy wrote: a whole number, else nothing. */
const count = (value: unknown): number | undefined => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;

function uuidFrom(text: string): string {
  const hex = createHash('sha1').update(text).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-${(8 | parseInt(hex[16], 16) & 3).toString(16)}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/** The id of a line's last record: a hash of the conversation and the line's byte offset, the offset itself in its
 * last 12 hex digits (lineOffset reads it back: the turn rail's scan walks back from such a record, turn-index.ts). */
export function lineId(conversation: string, offset: number): string {
  const hash = uuidFrom(`agy:${conversation}:@${offset}`);
  return `${hash.slice(0, 24)}${offset.toString(16).padStart(12, '0')}`;
}
/** The byte offset of the line `id` names (lineId), if it is one of this conversation's line ids. */
export function lineOffset(conversation: string, id: string): number | undefined {
  const match = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-([0-9a-f]{12})$/.exec(id);
  const offset = match ? parseInt(match[1], 16) : NaN;
  return Number.isSafeInteger(offset) && lineId(conversation, offset) === id ? offset : undefined;
}
/** The compaction boundary record of the CHECKPOINT line at `offset` (translateStep). */
export const boundaryId = (conversation: string, offset: number) => uuidFrom(`${lineId(conversation, offset)}:boundary`);
const toolId = (planner: string, index: number) => `toolu_agy_${planner.replace(/-/g, '').slice(0, 16)}_${index}`;

/** What a line needs from the lines before it: its id, its parent's, the ids of the tool calls it makes or answers. */
export interface StepLink { id: string; parent: string | null; calls?: string[]; answers?: string }
/** A line as the topology sees it (a full line, or the awk index's summary of one). */
export interface LineMeta { offset: number; step: number; type?: string; calls: number }
/** How many recent tool calls the topology remembers by the step that answers them (`callAt`). */
const RECENT_CALLS = 256;
export class AgyTopology {
  private _goal?: string;
  private readonly goalAtStep = new Map<number, string | undefined>();
  private lastGoalStep = -1;
  /** The goal agy is working toward as of the lines read so far (from `/goal <condition>` or a continuation). */
  get goal(): string | undefined { return this._goal; }
  set goal(value: string | undefined) {
    this._goal = value;
    if (value === undefined) { this.goalAtStep.clear(); this.lastGoalStep = -1; }
  }
  /** Active goal on the current branch before `stepIndex` (rolls back to parent step on rewind). */
  goalBefore(stepIndex: number): string | undefined {
    if (stepIndex <= this.lastGoalStep) {
      let inherited: string | undefined;
      for (let s = stepIndex - 1; s >= 0; s--) if (this.goalAtStep.has(s)) { inherited = this.goalAtStep.get(s); break; }
      for (const s of [...this.goalAtStep.keys()]) if (s >= stepIndex) this.goalAtStep.delete(s);
      this._goal = inherited;
    }
    return this._goal;
  }
  recordGoal(stepIndex: number, value: string | undefined) {
    this._goal = value;
    this.goalAtStep.set(stepIndex, value);
    this.lastGoalStep = stepIndex;
  }
  /** A background command's name (its toolSummary, else the command) by its task id ("task-<step>"), from the call
   * read here; a notification names the task only. */
  readonly taskNames = new Map<string, string>();
  /** The background tasks a schedule call started ("task-<step>"): a one-shot timer ends when it fires. */
  readonly schedules = new Map<string, { once: boolean }>();
  /** Per-command metadata for distinguishing short same-turn parallel commands from long/daemon background tasks. */
  readonly taskMeta = new Map<string, { daemon?: boolean; reminded?: boolean; sameTurn: boolean; startedAt?: string }>();
  /** The step translated last, and whether it was a typed /compact: a compaction right after one is the user's. */
  lastStep?: { index: number; compact: boolean };
  /** Mark all running commands as outliving their originating turn (on user turn boundary or reply without tool calls). */
  endTurnTasks() { for (const meta of this.taskMeta.values()) meta.sameTurn = false; }
  private readonly latest = new Map<number, string>();
  /** The tool call each step answers (agy numbers a background task after that step: "task-<step>"). */
  private readonly calls = new Map<number, string>();
  private pending?: { planner: string; first: number; count: number };
  constructor(private readonly conversation: string) {}
  /** The tool call answered at `step` (one of the RECENT_CALLS latest). */
  callAt(step: number): string | undefined { return this.calls.get(step); }
  /** The step that answers a tool call (one of the RECENT_CALLS latest). */
  stepOf(call: string): number | undefined { for (const [step, id] of this.calls) if (id === call) return step; }
  /** Repoints any latest step pointing to `fromId` so subsequent steps chain after `toId` (e.g. a fork boundary record). */
  redirectLatest(fromId: string, toId: string) {
    for (const [step, id] of this.latest) if (id === fromId) this.latest.set(step, toId);
  }
  advance(line: LineMeta, conversation = this.conversation): StepLink {
    const id = lineId(conversation, line.offset);
    // agy may leave a step out of its transcript (1.5.28: a model call that failed is shown, not written; the next
    // input takes the index after it): then the nearest earlier step there is.
    let parent: string | null = null;
    for (let step = line.step - 1; step >= 0 && parent === null; step--) parent = this.latest.get(step) ?? null;
    this.latest.set(line.step, id);
    const link: StepLink = { id, parent };
    if (line.type === 'PLANNER_RESPONSE') {
      this.pending = line.calls ? { planner: id, first: line.step + 1, count: line.calls } : undefined;
      if (line.calls) link.calls = Array.from({ length: line.calls }, (_, index) => toolId(id, index));
      link.calls?.forEach((call, index) => {
        this.calls.delete(line.step + 1 + index);
        this.calls.set(line.step + 1 + index, call);
      });
      while (this.calls.size > RECENT_CALLS) this.calls.delete(this.calls.keys().next().value!);
    } else if (line.type === 'GENERIC' && this.pending && line.step >= this.pending.first && line.step < this.pending.first + this.pending.count) {
      link.answers = toolId(this.pending.planner, line.step - this.pending.first);
    }
    return link;
  }
}

/** The typed text of a USER_INPUT step: agy wraps it with metadata for the model. */
export function userRequest(content: string): string {
  const match = /<USER_REQUEST>\n?([\s\S]*?)\n?<\/USER_REQUEST>/.exec(content);
  return match ? match[1] : content;
}

/** agy writes tool arguments as JSON text ("\"echo hi\""); plain strings stay as they are. */
export function toolArgs(args: Record<string, unknown> | undefined): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(args ?? {})) {
    if (typeof value !== 'string') { out[key] = value; continue; }
    try { out[key] = JSON.parse(value); } catch { out[key] = value; }
  }
  return out;
}

const stepStatus: Record<string, 'pending' | 'in_progress' | 'completed'> = { pending: 'pending', in_progress: 'in_progress', done: 'completed', skipped: 'completed', failed: 'completed' };

/** agy's tools under the names Lectern already draws (command card, diff, file links, task list). */
export function claudeTool(name: string, args: Record<string, unknown>): { name: string; input: Record<string, unknown> } {
  const text = (key: string) => typeof args[key] === 'string' ? args[key] as string : undefined;
  switch (name) {
    case 'run_command':
      return { name: 'Bash', input: { command: text('CommandLine') ?? '', ...(text('toolSummary') && { description: text('toolSummary') }), ...(args.IsDaemon === true && { daemon: true }) } };
    case 'read_file':
      return { name: 'Read', input: { file_path: text('Path') ?? '', ...(typeof args.StartLine === 'number' && { offset: args.StartLine }),
        ...(typeof args.StartLine === 'number' && typeof args.EndLine === 'number' && { limit: args.EndLine - args.StartLine + 1 }) } };
    case 'write_file':
      return { name: 'Write', input: { file_path: text('Path') ?? '', content: text('Content') ?? '' } };
    case 'edit_file':
      return { name: 'Edit', input: { file_path: text('Path') ?? '', old_string: text('Target') ?? '', new_string: text('Replacement') ?? '' } };
    case 'search_web':
      return { name: 'WebSearch', input: { query: text('query') ?? '' } };
    case 'invoke_subagent': {
      // Always in the background: agy tells the agent when the subagent goes idle (a system message).
      const model = text('Model');
      return { name: 'Agent', input: { description: text('Role') ?? '', subagent_type: text('TypeName') ?? '', prompt: text('Prompt') ?? '',
        run_in_background: true, ...(model && model !== 'inherit' && { model }) } };
    }
    case 'send_message':
      return { name: 'SendMessage', input: { to: text('Recipient') ?? '', message: text('Message') ?? '' } };
    case 'schedule': {
      // A one-shot timer (DurationSeconds) or a cron (CronExpression, MaxIterations): a background task that sends the
      // agent its Prompt each time it fires (core/session-activity.ts: a "schedule" activity).
      const seconds = typeof args.DurationSeconds === 'number' ? args.DurationSeconds : undefined;
      const runs = typeof args.MaxIterations === 'number' ? args.MaxIterations : undefined;
      const rawCondition = text('TimerCondition')?.trim();
      const condition = rawCondition && rawCondition !== 'never' ? agyTaskId(rawCondition) ?? rawCondition : undefined;
      return { name: 'Schedule', input: { prompt: text('Prompt') ?? '', ...(seconds !== undefined && { delay_seconds: seconds }),
        ...(text('CronExpression') && { cron: text('CronExpression') }), ...(runs !== undefined && { max_runs: runs }),
        ...(args.IsDaemon === true && { daemon: true }), ...(condition && { timer_condition: condition }) } };
    }
    case 'manage_task': {
      // Killing or checking one background command: Claude Code's TaskStop and TaskOutput (core/session-activity.ts).
      const task = agyTaskId(text('TaskId') ?? '');
      const action = text('Action');
      if (task && action === 'kill') return { name: 'TaskStop', input: { task_id: task } };
      if (task && action === 'status') return { name: 'TaskOutput', input: { task_id: task } };
      return { name, input: args };
    }
    case 'update_steps': {
      const steps = Array.isArray(args.steps) ? args.steps : [];
      return { name: 'TodoWrite', input: { todos: steps.flatMap(step => {
        const item = step && typeof step === 'object' ? step as Record<string, unknown> : {};
        const status = stepStatus[String(item.status)];
        return typeof item.title === 'string' && status ? [{ content: item.title, status, activeForm: item.title }] : [];
      }) } };
    }
    case 'ask_question': {
      const questions = Array.isArray(args.questions) ? args.questions : [];
      return { name: 'AskUserQuestion', input: { questions: questions.flatMap(entry => {
        const item = entry && typeof entry === 'object' ? entry as Record<string, unknown> : {};
        const options = Array.isArray(item.options) ? item.options.filter((option): option is string => typeof option === 'string') : [];
        return typeof item.question === 'string' ? [{ question: item.question, header: '', multiSelect: item.is_multi_select === true,
          options: options.map(label => ({ label, description: '' })) }] : [];
      }) } };
    }
    default:
      return { name, input: args };
  }
}

/** A background task's own part of agy's id ("<conversation>/task-12" → "task-12"; a bare "task-12" stays). */
export function agyTaskId(value: string): string | undefined {
  return /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/)?(task-\d{1,9})$/.exec(value.trim())?.[1];
}
/** A command that went on in the background: agy's result names the task ("…with task id: <conversation>/task-2"). */
export function backgroundTask(text: string): string | undefined {
  const id = /^Tool is running as a background task with task id: (\S+)$/m.exec(text)?.[1];
  return id ? agyTaskId(id) : undefined;
}

/** A tool step's body without agy's "Created At / Completed At / Duration" header; terminal line ends become \n. */
export function toolResultText(content: string): string {
  return content.replace(/^Created At: [^\n]*\n(?:Completed At: [^\n]*\n(?:Duration: [^\n]*\n)?)?/, '').replace(/\r\n/g, '\n');
}
/** Whether a command's result says it failed: its exit code (agy 1.5.30 writes it), else its words. A long output's result
 * opens with agy's note on where the whole output is, the exit line after it. */
const LONG_OUTPUT_NOTE = /^The tool's output was truncated[^\n]*\n\nHere is a preview[^\n]*\n/;
export function commandFailed(step: AgyStep, text: string): boolean {
  if (typeof step.exit_code === 'number' && Number.isSafeInteger(step.exit_code)) return step.exit_code !== 0;
  return /^Command exited with code [1-9]/.test(text.replace(LONG_OUTPUT_NOTE, ''));
}
/** When a tool step ended (its "Completed At" header, local time with offset), as an ISO time. */
export function toolCompletedAt(content: string): string | undefined {
  const at = /^Created At: [^\n]*\nCompleted At: ([^\n]+)\n/.exec(content)?.[1];
  const time = at ? Date.parse(at) : NaN;
  return Number.isFinite(time) ? new Date(time).toISOString() : undefined;
}

/** `sessionId`: the id Lectern shows the conversation under (a new chat's own id), written on every record.
 * `agentId`: the conversation is that subagent's own (records are a sidechain, as Claude Code's subagent files). */
export interface TranslateContext { conversation: string; cwd?: string; sessionId?: string; agentId?: string;
  /** When a reply step ended (ISO), when known: agy's database (step-times.ts); the transcript has only start times. */
  endOf?: (step: AgyStep) => string | undefined;
  /** A record that ends a turn (turn_duration) or marks a stopped reply but has no time yet: the end was not known when
   * read (the live read asks again, AgyBackend; `untimed` gives the record with its time). */
  unended?: (record: JsonRecord, step: AgyStep) => void }

/** A turn's end record read before its time was known (TranslateContext.unended), with the time: the same record (id,
 * parent), now with when the step ended, which replaces it in the projection. */
export const untimed = (record: JsonRecord, at: string): JsonRecord => {
  const meta = record.subtype === 'compact_boundary' ? record.compactMetadata as JsonRecord | undefined : undefined;
  const started = typeof meta?.startedAt === 'string' ? Date.parse(meta.startedAt) : NaN;
  return { ...record, timestamp: at, ...(meta && Number.isFinite(started) && { compactMetadata: { ...meta, durationMs: Math.max(0, Date.parse(at) - started) } }) };
};

const AGENT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** What agy hands an agent between turns: "[Message] timestamp=… sender=<conversation or system> priority=… content=…". */
export function agyMessage(content: string): { sender: string; at?: string; text: string } | undefined {
  const match = /<SYSTEM_MESSAGE>\n\[Message\] timestamp=(\S*) sender=(\S+) priority=\S+ content=([\s\S]*?)\n?<\/SYSTEM_MESSAGE>\s*$/.exec(content);
  return match ? { at: match[1] || undefined, sender: match[2], text: match[3] } : undefined;
}
const xml = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
/** A subagent's message or its going idle, as Claude Code's task notification (core/session-activity.ts reads it). */
function subagentNotice(message: { sender: string; text: string }): string | undefined {
  const idle = /^Subagent ([0-9a-f-]{36}) has gone idle\.(?: This was the subagent's most recent response: ([\s\S]*))?$/.exec(message.text);
  if (message.sender === 'system' && idle && AGENT_ID.test(idle[1]))
    return `<task-notification>\n<task-id>${idle[1]}</task-id>\n<status>completed</status>\n<summary>${xml(`Subagent ${idle[1]} has gone idle.`)}</summary>\n`
      + `${idle[2] ? `<result>${xml(idle[2])}</result>\n` : ''}</task-notification>`;
  if (AGENT_ID.test(message.sender))
    return `<task-notification>\n<task-id>${message.sender}</task-id>\n<summary>${xml(`Message from subagent ${message.sender}`)}</summary>\n<result>${xml(message.text)}</result>\n</task-notification>`;
}
/** agy's goal loop: a stop hook blocks the end of each reply with this system message until the reply
 * says <!-- GOAL_COMPLETE --> (or <!-- GOAL_CANCELLED -->, when the user asked to cancel). */
export function goalContinuation(content: string): { condition: string; continuation?: number } | undefined {
  if (!/<SYSTEM_MESSAGE>\nStop hook blocked termination: You are still working toward the user's goal\./.test(content)) return;
  const condition = /\nOriginal request: ([\s\S]*?)\n?<\/SYSTEM_MESSAGE>\s*$/.exec(content)?.[1];
  const continuation = Number(/\nContinuation: #(\d+)/.exec(content)?.[1]);
  return condition === undefined ? undefined : { condition, ...Number.isSafeInteger(continuation) && { continuation } };
}
const GOAL_MARKER = /\s*<!-- GOAL_(COMPLETE|CANCELLED) -->\s*/g;
const AGY_GOAL_SLASH_META = /\n\/goal is a \[Slash Command\]:\n/;
/** The goal typed as `/goal <condition>` (agy runs the bare command too, as a goal with no condition). */
export const goalSet = (text: string) => /^\/goal(?:\s+([\s\S]*\S))?\s*$/i.exec(text.trim())?.[1];
/** The goal activated by a USER_INPUT step: leading `/goal <condition>`, or any prompt agy's metadata expanded `/goal` for. */
export function goalFromUserInput(content: string): string | undefined {
  const text = userRequest(content);
  const direct = goalSet(text);
  if (direct !== undefined) return direct;
  if (AGY_GOAL_SLASH_META.test(content)) return text.replace(/^\/goal\s*/iu, '').trim();
}
/** Synthetic cleared record placed at a fork boundary when an ancestor had an active goal (agy 1.6.4 cancels it on fork). */
export function forkGoalClearedRecord(conversation: string, sessionId: string, parent: string | null, condition: string, timestamp?: string): JsonRecord {
  return { uuid: uuidFrom(`agy:fork-goal-clear:${conversation}`), parentUuid: parent, ...(timestamp && { timestamp }),
    sessionId, isSidechain: false, type: 'attachment', attachment: { type: 'goal_status', met: true, sentinel: true, condition } };
}

/** Same-turn non-daemon commands finishing cleanly under this threshold backfill their original Bash card instead of
 * emitting a standalone background task notification. */
const SHORT_PARALLEL_MS = 20_000;
function parseAgyDurationMs(text: string): number | undefined {
  const raw = /^Duration:\s*([^\n]+)$/m.exec(text)?.[1]?.trim();
  if (!raw) return;
  if (/^\d+(?:\.\d+)?ms$/i.test(raw)) return Math.round(Number(raw.slice(0, -2)));
  const match = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+(?:\.\d+)?)s)?$/i.exec(raw);
  if (!match || (!match[1] && !match[2] && !match[3])) return;
  return Math.round(((Number(match[1] ?? 0) * 3600) + (Number(match[2] ?? 0) * 60) + Number(match[3] ?? 0)) * 1000);
}
function agyTaskResultBody(text: string): string {
  return text
    .replace(/^Task id "[^"\n]+" finished with result:\r?\n?/u, '')
    .replace(/^Duration:[^\n]*\r?\n?/mu, '')
    .replace(/\r\n/g, '\n')
    .trim();
}
function shortParallelTaskResult(message: { sender: string; at?: string; text: string }, stepAt: string | undefined, topology?: AgyTopology): { call: string; task: string; content: string } | undefined {
  const task = agyTaskId(message.sender);
  if (!task || !topology || topology.schedules.has(task)) return;
  const ended = /^Task id "[^"\n]+" (finished|was canceled|failed)\b/.exec(message.text);
  if (!ended || ended[1] !== 'finished') return;
  const code = /^Command exited with code (-?\d+)\.?$/m.exec(message.text)?.[1];
  if (code !== undefined && code !== '0') return;
  const meta = topology.taskMeta.get(task);
  if (!meta?.sameTurn || meta.daemon || meta.reminded) return;
  const call = topology.callAt(Number(task.slice(5)));
  if (!call) return;
  const endMs = Date.parse(message.at ?? stepAt ?? ''), startMs = Date.parse(meta.startedAt ?? '');
  const durationMs = parseAgyDurationMs(message.text) ?? (Number.isFinite(endMs) && Number.isFinite(startMs) && endMs >= startMs ? endMs - startMs : undefined);
  if (durationMs === undefined || durationMs >= SHORT_PARALLEL_MS) return;
  topology.taskMeta.delete(task);
  return { call, task, content: agyTaskResultBody(message.text) || 'Command exited with code 0.' };
}

/** A background command's end ("Task id \"<conversation>/task-2\" finished with result: … Command exited with code 3.", or
 * "… was canceled with result: …"), as Claude Code's task notification. `topology`: its name and call, when read here. */
function taskNotice(message: { sender: string; text: string }, topology?: AgyTopology): string | undefined {
  const task = agyTaskId(message.sender);
  const ended = task && /^Task id "[^"\n]+" (finished|was canceled|failed)\b/.exec(message.text);
  if (!task || !ended) return;
  const code = /^Command exited with code (-?\d+)\.?$/m.exec(message.text)?.[1];
  const status = ended[1] === 'was canceled' ? 'killed' : ended[1] === 'failed' || (code !== undefined && code !== '0') ? 'failed' : 'completed';
  const name = topology?.taskNames.get(task), kind = topology?.schedules.has(task) ? 'Scheduled prompt' : 'Background command';
  const label = name ? `${kind} "${name}"` : kind;
  const summary = status === 'killed' ? `${label} was stopped` : status === 'failed'
    ? `${label} failed${code !== undefined ? ` with exit code ${code}` : ''}` : `${label} completed${code !== undefined ? ` (exit code ${code})` : ''}`;
  const call = topology?.callAt(Number(task.slice(5)));
  return `<task-notification>\n<task-id>${task}</task-id>\n${call ? `<tool-use-id>${call}</tool-use-id>\n` : ''}<status>${status}</status>\n`
    + `<summary>${xml(summary)}</summary>\n</task-notification>`;
}

/** The other messages a background task sends the agent, as Claude Code's task notifications: a long command's
 * reminder ("Background command is still running after 300s: …", run_command's NotificationTimeoutSeconds; it runs on),
 * a cron's end ("Cron schedule completed after reaching its maximum of 2 iterations."), and a schedule firing: its
 * Prompt, a cron's with " (iteration N)" (agy sends nothing else from a task; a one-shot timer ends as it fires). */
function taskMessageNotice(message: { sender: string; text: string }, topology?: AgyTopology): string | undefined {
  const task = agyTaskId(message.sender);
  if (!task) return;
  const call = topology?.callAt(Number(task.slice(5))), text = message.text.trim();
  const notice = (body: string) => `<task-notification>\n<task-id>${task}</task-id>\n${call ? `<tool-use-id>${call}</tool-use-id>\n` : ''}${body}</task-notification>`;
  const still = /^Background command is still running after (\d+)s\b/.exec(text);
  if (still) {
    const meta = topology?.taskMeta.get(task);
    if (meta) meta.reminded = true;
    const name = topology?.taskNames.get(task);
    return notice(`<event>${xml(`Still running after ${still[1]}s`)}</event>\n<summary>${xml(`Background command${name ? ` "${name}"` : ''} is still running after ${still[1]}s`)}</summary>\n`);
  }
  const done = /^Cron schedule completed after reaching its maximum of (\d+) iterations?\.?$/.exec(text);
  if (done) return notice(`<status>completed</status>\n<summary>${xml(`Scheduled prompt finished after ${done[1]} runs`)}</summary>\n`);
  const fired = /^([\s\S]*?) \(iteration (\d+)\)$/.exec(text), prompt = fired ? fired[1] : text;
  const once = topology?.schedules.get(task)?.once === true;
  return notice(`${once ? '<status>completed</status>\n' : ''}<event>${xml(fired ? `${prompt} (run ${fired[2]})` : prompt)}</event>\n`
    + `<summary>${xml(fired ? `Scheduled prompt fired (run ${fired[2]}): ${prompt}` : `Scheduled prompt fired: ${prompt}`)}</summary>\n`);
}

/** A tool result that names a subagent: its launch (invoke_subagent) or a message that wakes it (send_message). */
function subagentResult(text: string): JsonRecord | undefined {
  const created = /^Created the following subagent:\n(\{[\s\S]*?\})/.exec(text);
  if (created) {
    let id: unknown;
    try { id = (JSON.parse(created[1]) as JsonRecord).conversationId; } catch { return; }
    return typeof id === 'string' && AGENT_ID.test(id) ? { agentId: id, status: 'async_launched', isAsync: true } : undefined;
  }
  const sent = /^Message sent to "([0-9a-f-]{36})"\.?\s*$/.exec(text);
  if (sent && AGENT_ID.test(sent[1])) return { success: true, resumedAgentId: sent[1] };
}

/** One agy step as Claude-shaped records; the last one has the line's id. `topology`: what the lines before it said. */
export function translateStep(step: AgyStep, context: TranslateContext, link: StepLink, goal?: string, topology?: AgyTopology): JsonRecord[] {
  const { cwd } = context;
  const base = (part?: string) => ({ uuid: part ? uuidFrom(`${link.id}:${part}`) : link.id, timestamp: step.created_at,
    sessionId: context.sessionId ?? context.conversation, isSidechain: !!context.agentId, ...(context.agentId && { agentId: context.agentId }), ...(cwd && { cwd }) });
  const chain = (records: JsonRecord[]): JsonRecord[] => records.map((record, index) =>
    ({ ...record, parentUuid: index === 0 ? link.parent : records[index - 1].uuid }));
  const meta = (): JsonRecord[] => chain([{ ...base(), type: 'system', subtype: 'agy_step', isMeta: true, agyType: step.type }]);
  // Whether the step before was a typed /compact (unknown when it was not read with this one, or out of order).
  const prior = topology?.lastStep;
  if (topology) topology.lastStep = { index: step.step_index, compact: step.type === 'USER_INPUT' && step.source === 'USER_EXPLICIT'
    && /^\/compact(?:\s|$)/.test(userRequest(step.content ?? '').trim()) };
  // The record `id` among these, if it ends the turn or marks a stopped reply and has no time yet: reported (unended).
  const unended = (records: JsonRecord[], id: string): JsonRecord[] => {
    const record = records.find(item => item.uuid === id);
    if (record && record.timestamp === undefined && (record.subtype === 'turn_duration' || record.type === 'user')) context.unended?.(record, step);
    return records;
  };
  // Claude Code's goal records (core/goal-records.ts), which Lectern's goal pill and events read.
  const goalStatus = (part: string | undefined, status: JsonRecord): JsonRecord => ({ ...base(part), type: 'attachment', attachment: { type: 'goal_status', ...status } });
  switch (step.type) {
    case 'USER_INPUT': {
      if (step.source !== 'USER_EXPLICIT') return meta();
      topology?.endTurnTasks();
      const text = userRequest(step.content ?? '');
      // agy records a typed /compact as input; Claude Code's bare command record reads as the command.
      if (/^\/compact(?:\s|$)/.test(text.trim())) return chain([{ ...base(), type: 'user', message: { role: 'user', content: text.trim() } }]);
      const prompt = { ...base(), type: 'user', promptSource: 'typed', origin: { kind: 'human' }, message: { role: 'user', content: promptContent(text, step.media) } };
      const condition = goalFromUserInput(step.content ?? '');
      // `/goal <condition>` sets the goal and starts working toward it in the same turn.
      return chain(condition !== undefined ? [goalStatus('goal', { met: false, sentinel: true, condition }), prompt] : [prompt]);
    }
    case 'CHECKPOINT': {
      // A compaction (/compact or automatic): its summary for the model. Claude Code's boundary and summary records.
      // As Claude Code's: when it ended (agy's database; its start until known, asked again meanwhile), how long it took and what
      // started it; and what Claude Code does not keep, the compaction request's own usage (agy writes it on the line).
      const trigger = !prior || prior.index >= step.step_index ? undefined : prior.compact ? 'manual' : 'auto';
      const end = context.endOf?.(step), started = Date.parse(step.created_at ?? '');
      const usage = count(step.input_tokens) !== undefined && count(step.output_tokens) !== undefined
        ? { inputTokens: step.input_tokens, outputTokens: step.output_tokens, ...(count(step.cache_read_tokens) !== undefined && { cacheReadTokens: step.cache_read_tokens }) } : undefined;
      const boundary: JsonRecord = { ...base('boundary'), timestamp: end ?? step.created_at, type: 'system', subtype: 'compact_boundary', parentUuid: null, logicalParentUuid: link.parent,
        compactMetadata: { ...(trigger && { trigger }), ...(Number.isFinite(started) && { startedAt: step.created_at }),
          ...(end && Number.isFinite(started) && { durationMs: Math.max(0, Date.parse(end) - started) }), ...(usage && { usage }) } };
      if (!end && Number.isFinite(started)) context.unended?.(boundary, step);
      return [boundary, { ...base(), type: 'user', parentUuid: boundary.uuid, isCompactSummary: true, isVisibleInTranscriptOnly: true,
        message: { role: 'user', content: step.content ?? '' } }];
    }
    case 'PLANNER_RESPONSE': {
      const marker = [...(step.content ?? '').matchAll(GOAL_MARKER)].at(-1)?.[1];
      if (step.status === 'CANCELED' && goal !== undefined) {
        // Esc pauses agy's goal (even if a marker already streamed before Esc): the next message goes on with it.
        const clean = marker ? { ...step, content: (step.content ?? '').replace(GOAL_MARKER, ' ').trim() } : step;
        const records = plannerRecords(clean, base, link, context.endOf?.(step));
        const paused = { ...base('paused'), type: 'system', subtype: 'informational', content: 'Goal paused · the next message continues it' };
        return unended(chain([...records.slice(0, -1), paused, records.at(-1)!]), link.id);
      }
      // A reply with no tool call left ends the turn (with a goal, only the one that ends it: agy's stop hook sends the
      // others back to work): Claude Code's turn_duration record, which the reply's end time and duration come from.
      // The turn is over whether or not its end is known (the transcript says when steps start; a live read may come
      // before agy's database has the end, and asks again): without it the record has no time and none is shown. A
      // subagent's conversation has none, as Claude Code's subagent transcripts.
      const endAt = context.endOf?.(step);
      if (step.status === 'DONE' && !step.tool_calls?.length) topology?.endTurnTasks();
      const ends = !context.agentId && step.status === 'DONE' && !step.tool_calls?.length && (goal === undefined || !!marker);
      const end = (part?: string): JsonRecord[] => ends ? [{ ...base(part), timestamp: endAt, type: 'system', subtype: 'turn_duration' }] : [];
      const reply: Base = ends ? part => base(part ?? 'reply') : base;
      const slot = (records: JsonRecord[], part?: string) => unended(records, part ? uuidFrom(`${link.id}:${part}`) : link.id);
      if (!marker) return slot(chain([...plannerRecords(step, reply, link, endAt, goal !== undefined), ...end()]));
      const stripped = { ...step, content: (step.content ?? '').replace(GOAL_MARKER, ' ').trim() };
      if (goal === undefined || step.status === 'CANCELED') return slot(chain([...plannerRecords(stripped, reply, link, endAt), ...end()]));
      // The goal ends with this reply: met, or cancelled at the user's request. The goal record keeps the line's id.
      return slot(chain([...plannerRecords(stripped, part => base(part ?? 'reply'), link), ...end('duration'),
        goalStatus(undefined, marker === 'COMPLETE' ? { met: true, condition: goal } : { met: true, sentinel: true, condition: goal })]), 'duration');
    }
    case 'GENERIC': {
      const failed = step.status === 'CANCELED' || step.status === 'INVALID' || step.status === 'ERROR';
      const text = step.error ? step.error : toolResultText(step.content ?? '');
      // A command still running after its wait went on in the background: Claude Code's background shell.
      const task = failed ? undefined : backgroundTask(text);
      const detail = failed ? undefined : task ? { backgroundTaskId: task } : subagentResult(text);
      // A tool step cancelled (Esc while it ran, a question left open when agy quit) or refused at its permission prompt
      // (1.5.27: an error saying so) ends the turn: agy shows "Interrupted", at the time the step ended.
      const stopped = step.status === 'CANCELED' || step.status === 'ERROR' && /\bdenied permission\b/i.test(step.error ?? '');
      const result: JsonRecord = { ...base(stopped ? 'result' : undefined), type: 'user', message: { role: 'user', content: [{ type: 'tool_result',
        tool_use_id: link.answers ?? `${link.id}:orphan`, content: text, is_error: failed || commandFailed(step, text) }] }, ...(detail && { toolUseResult: detail }) };
      if (!stopped) return chain([result]);
      const at = toolCompletedAt(step.content ?? '');
      const paused = goal !== undefined ? [{ ...base('paused'), ...(at && { timestamp: at }), type: 'system', subtype: 'informational', content: 'Goal paused · the next message continues it' }] : [];
      return chain([result, ...paused, { ...base(), ...(at && { timestamp: at }), type: 'user', message: { role: 'user', content: [{ type: 'text', text: '[Request interrupted by user]' }] } }]);
    }
    case 'SYSTEM_MESSAGE': {
      const continued = goalContinuation(step.content ?? '');
      // Not done yet: agy's stop hook sends the agent back to work on the goal.
      if (continued) return chain([goalStatus(undefined, { met: false, condition: continued.condition })]);
      const message = agyMessage(step.content ?? '');
      if (!message) return meta();
      // A subagent's own conversation starts with the message that launched it; later ones from the same agent wake it.
      if (context.agentId && message.sender !== 'system' && message.sender !== context.agentId && !agyTaskId(message.sender))
        return chain([{ ...base(), type: 'user', origin: { kind: 'coordinator' }, isMeta: true, message: { role: 'user', content: message.text } }]);
      const parallel = shortParallelTaskResult(message, step.created_at, topology);
      if (parallel) {
        return chain([{ ...base(), type: 'user', agyMessageSender: parallel.task, toolUseResult: { exitCode: 0 },
          message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: parallel.call, content: parallel.content, is_error: false }] } }]);
      }
      const notice = subagentNotice(message) ?? taskNotice(message, topology) ?? taskMessageNotice(message, topology);
      const sender = agyTaskId(message.sender) ?? message.sender;
      return notice ? chain([{ ...base(), type: 'user', origin: { kind: 'task-notification' }, message: { role: 'user', content: notice } }])
        : chain([{ ...base(), type: 'system', subtype: 'agy_step', isMeta: true, agyType: step.type, agyMessageSender: sender }]);
    }
    case 'ERROR_MESSAGE':
      return chain([{ ...base(), type: 'assistant', isApiErrorMessage: true,
        message: { id: `agy-error-${link.id}`, role: 'assistant', model: '<synthetic>', stop_reason: 'stop_sequence', content: [{ type: 'text', text: `API Error: ${step.error ?? ''}`.trim() }] } }]);
    default:
      return meta();
  }
}

/** A prompt's text and the files attached to it, as Claude Code's file-backed blocks (core/transcript-attachments.ts).
 * When there are as many as images the text @-mentions, Lectern attached them for those mentions (agy/attachments.ts),
 * which already show them; otherwise (attached in the terminal) each shows as its own. */
function promptContent(text: string, media: AgyStep['media']): string | JsonRecord[] {
  const files = (Array.isArray(media) ? media : []).filter(file => typeof file?.uri === 'string' && file.uri.startsWith('/'));
  if (!files.length || files.length === agyImageMentions(text).length) return text;
  return [{ type: 'text', text }, ...files.map(file => {
    const mime = typeof file.mime_type === 'string' ? file.mime_type.toLowerCase() : 'application/octet-stream';
    return { type: mime.startsWith('image/') ? 'image' : 'document', path: file.uri, source: { type: 'file', media_type: mime } };
  })];
}

type Base = (part?: string) => JsonRecord;
/** `endAt`: when the step ended, if known: a cancelled one's interruption is at that time, else at none (no time shown).
 * `waits`: the reply continues without waiting for user input (e.g. an active /goal step before completion). */
function plannerRecords(step: AgyStep, base: Base, link: StepLink, endAt?: string, waits = false): JsonRecord[] {
  const calls = step.tool_calls ?? [];
  const content: JsonRecord[] = [];
  if (step.thinking?.trim()) content.push({ type: 'thinking', thinking: step.thinking, signature: '' });
  if (step.content?.trim()) content.push({ type: 'text', text: step.content.replace(/\n+$/, '') });
  calls.forEach((call, index) => {
    const tool = claudeTool(call.name ?? 'tool', toolArgs(call.args));
    content.push({ type: 'tool_use', id: link.calls?.[index] ?? `${link.id}:call:${index}`, name: tool.name, input: tool.input });
  });
  const canceled = step.status === 'CANCELED';
  const usage = { input_tokens: (step.input_tokens ?? 0) - (step.cache_read_tokens ?? 0), output_tokens: step.output_tokens ?? 0,
    cache_read_input_tokens: step.cache_read_tokens ?? 0, cache_creation_input_tokens: 0 };
  // agy's loop goes on while the model calls tools and ends with the step that calls none (written once complete): that
  // step is the answer (unless it continues an active goal), the ones before it its process (folded under the answer).
  // A cancelled step is neither: the turn stopped there.
  const role = canceled ? undefined : calls.length ? 'process' : step.status === 'DONE' ? (waits ? 'process' : 'answer') : undefined;
  const reply: JsonRecord = { ...base(canceled ? 'reply' : undefined), type: 'assistant', ...(role && { agyStep: role }),
    message: { id: `agy-${link.id}`, role: 'assistant', model: step.model ?? 'agy', content,
      stop_reason: canceled ? null : calls.length ? 'tool_use' : 'end_turn', usage } };
  if (!canceled) return [reply];
  // agy keeps what had streamed and marks the step canceled; Claude Code's own marker shows "Interrupted".
  return [...(content.length ? [reply] : []),
    { ...base(), timestamp: endAt, type: 'user', message: { role: 'user', content: [{ type: 'text', text: '[Request interrupted by user]' }] } }];
}

/** The goal after this step: set by `/goal <condition>`, named again by each continuation, ended by a marked reply. */
function nextGoal(step: AgyStep, goal: string | undefined): string | undefined {
  if (step.type === 'USER_INPUT' && step.source === 'USER_EXPLICIT') return goalFromUserInput(step.content ?? '') ?? goal;
  if (step.type === 'SYSTEM_MESSAGE') return goalContinuation(step.content ?? '')?.condition ?? goal;
  if (step.type === 'PLANNER_RESPONSE' && step.status !== 'CANCELED' && /<!-- GOAL_(?:COMPLETE|CANCELLED) -->/.test(step.content ?? '')) return undefined;
  return goal;
}

/** The names of the background tasks a reply's commands may become ("task-<step that answers the call>"). */
function nameTasks(step: AgyStep, topology: AgyTopology, inWindow = true) {
  (step.tool_calls ?? []).forEach((call, index) => {
    if (call.name !== 'run_command' && call.name !== 'schedule') return;
    const args = toolArgs(call.args), text = (key: string) => typeof args[key] === 'string' ? (args[key] as string).trim() : '';
    const task = `task-${step.step_index + 1 + index}`;
    if (call.name === 'schedule') topology.schedules.set(task, { once: !text('CronExpression') });
    else topology.taskMeta.set(task, { daemon: args.IsDaemon === true, sameTurn: inWindow, ...(step.created_at && { startedAt: step.created_at }) });
    const name = call.name === 'schedule' ? text('Prompt').split('\n')[0] : text('toolSummary') || text('CommandLine').split('\n')[0];
    if (name) topology.taskNames.set(task, name.slice(0, 200));
  });
  while (topology.taskNames.size > 256) topology.taskNames.delete(topology.taskNames.keys().next().value!);
  while (topology.schedules.size > 256) topology.schedules.delete(topology.schedules.keys().next().value!);
  while (topology.taskMeta.size > 256) topology.taskMeta.delete(topology.taskMeta.keys().next().value!);
}

/** What the lines before a window leave its lines (read.ts AGY_STATE_AWK's rows, oldest first): the goal being worked
 * toward, the names of the background tasks started there (a notice names its task by number only), and the step
 * right before it (a checkpoint after a typed /compact is the user's). Without them a window that starts after them (a
 * first read from the end, an older page) translated what agy did differently: a background command's end without its
 * name, a schedule's firing that did not end it, a goal's replies ending turns, a compaction neither manual nor automatic. */
export function primeTopology(topology: AgyTopology, rows: readonly { kind: 'goal' | 'tasks' | 'last'; json: string }[]) {
  for (const row of rows) {
    let step: AgyStep & { compact?: unknown };
    try { step = JSON.parse(row.json) as AgyStep; } catch { continue; }
    if (!step || typeof step !== 'object' || !Number.isSafeInteger(step.step_index)) continue;
    if (row.kind === 'last') topology.lastStep = { index: step.step_index, compact: step.compact === true };
    else if (row.kind === 'goal') topology.recordGoal(step.step_index, nextGoal(step, topology.goalBefore(step.step_index)));
    else nameTasks(step, topology, false);
  }
}

/** A complete line and where it starts in the file. */
export interface TranscriptLine { text: string; offset: number }
/** Parsed steps as the topology sees them (also for lines read only to place later ones). */
export function lineMeta(line: TranscriptLine, step: AgyStep): LineMeta {
  return { offset: line.offset, step: step.step_index, type: step.type, calls: step.type === 'PLANNER_RESPONSE' ? step.tool_calls?.length ?? 0 : 0 };
}
/** Lines in file order as Claude-shaped JSONL records; `topology` has seen every line before them. Bad lines are skipped. */
export function translateLines(lines: TranscriptLine[], context: TranslateContext, topology = new AgyTopology(context.conversation)): JsonRecord[] {
  return lines.flatMap(line => {
    if (!line.text.trim()) return [];
    let step: AgyStep;
    try { step = JSON.parse(line.text) as AgyStep; } catch { return []; }
    if (!step || typeof step !== 'object' || !Number.isSafeInteger(step.step_index) || step.step_index < 0) return [];
    const link = topology.advance(lineMeta(line, step), context.conversation), goal = topology.goalBefore(step.step_index);
    topology.recordGoal(step.step_index, nextGoal(step, goal));
    if (step.type === 'PLANNER_RESPONSE') nameTasks(step, topology);
    return translateStep(step, context, link, goal, topology);
  });
}
