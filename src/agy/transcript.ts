import { createHash } from 'node:crypto';
import type { JsonRecord } from '../core/jsonl';

/**
 * Antigravity CLI writes one JSON object per step to
 * `~/.gemini/antigravity-cli/brain/<conversation>/.system_generated/logs/transcript.jsonl`.
 * Lectern's projection (TranscriptStore, MessageDisplay) reads Claude Code records, so each
 * step becomes Claude-shaped records here.
 *
 * Ids come from the line's byte position (stable across reads; the file is only appended to).
 * After a rewind agy appends the new steps with step indices again, so a step's parent is the
 * most recent earlier line whose index is one less (AgyTopology walks lines in file order).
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
}

function uuidFrom(text: string): string {
  const hex = createHash('sha1').update(text).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-${(8 | parseInt(hex[16], 16) & 3).toString(16)}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/** The id of a line's last record. */
export function lineId(conversation: string, offset: number): string { return uuidFrom(`agy:${conversation}:@${offset}`); }
const toolId = (planner: string, index: number) => `toolu_agy_${planner.replace(/-/g, '').slice(0, 16)}_${index}`;

/** What a line needs from the lines before it: its id, its parent's, the ids of the tool calls it makes or answers. */
export interface StepLink { id: string; parent: string | null; calls?: string[]; answers?: string }
/** A line as the topology sees it (a full line, or the awk index's summary of one). */
export interface LineMeta { offset: number; step: number; type?: string; calls: number }
export class AgyTopology {
  private readonly latest = new Map<number, string>();
  private pending?: { planner: string; first: number; count: number };
  constructor(private readonly conversation: string) {}
  advance(line: LineMeta): StepLink {
    const id = lineId(this.conversation, line.offset);
    const parent = line.step > 0 ? this.latest.get(line.step - 1) ?? null : null;
    this.latest.set(line.step, id);
    const link: StepLink = { id, parent };
    if (line.type === 'PLANNER_RESPONSE') {
      this.pending = line.calls ? { planner: id, first: line.step + 1, count: line.calls } : undefined;
      if (line.calls) link.calls = Array.from({ length: line.calls }, (_, index) => toolId(id, index));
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
      return { name: 'Bash', input: { command: text('CommandLine') ?? '', ...(text('toolSummary') && { description: text('toolSummary') }) } };
    case 'read_file':
      return { name: 'Read', input: { file_path: text('Path') ?? '', ...(typeof args.StartLine === 'number' && { offset: args.StartLine }),
        ...(typeof args.StartLine === 'number' && typeof args.EndLine === 'number' && { limit: args.EndLine - args.StartLine + 1 }) } };
    case 'write_file':
      return { name: 'Write', input: { file_path: text('Path') ?? '', content: text('Content') ?? '' } };
    case 'edit_file':
      return { name: 'Edit', input: { file_path: text('Path') ?? '', old_string: text('Target') ?? '', new_string: text('Replacement') ?? '' } };
    case 'search_web':
      return { name: 'WebSearch', input: { query: text('query') ?? '' } };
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

/** A tool step's body without agy's "Created At / Completed At" header; terminal line ends become \n. */
export function toolResultText(content: string): string {
  return content.replace(/^Created At: [^\n]*\n(?:Completed At: [^\n]*\n)?/, '').replace(/\r\n/g, '\n');
}

/** `sessionId`: the id Lectern shows the conversation under (a new chat's own id), written on every record. */
export interface TranslateContext { conversation: string; cwd?: string; sessionId?: string }

/** One agy step as Claude-shaped records; the last one has the line's id. */
export function translateStep(step: AgyStep, context: TranslateContext, link: StepLink): JsonRecord[] {
  const { cwd } = context;
  const base = (part?: string) => ({ uuid: part ? uuidFrom(`${link.id}:${part}`) : link.id, timestamp: step.created_at,
    sessionId: context.sessionId ?? context.conversation, isSidechain: false, ...(cwd && { cwd }) });
  const chain = (records: JsonRecord[]): JsonRecord[] => records.map((record, index) =>
    ({ ...record, parentUuid: index === 0 ? link.parent : records[index - 1].uuid }));
  const meta = (): JsonRecord[] => chain([{ ...base(), type: 'system', subtype: 'agy_step', isMeta: true, agyType: step.type }]);
  switch (step.type) {
    case 'USER_INPUT': {
      if (step.source !== 'USER_EXPLICIT') return meta();
      const text = userRequest(step.content ?? '');
      // agy records a typed /compact as input; Claude Code's bare command record reads as the command.
      if (/^\/compact(?:\s|$)/.test(text.trim())) return chain([{ ...base(), type: 'user', message: { role: 'user', content: text.trim() } }]);
      return chain([{ ...base(), type: 'user', promptSource: 'typed', origin: { kind: 'human' }, message: { role: 'user', content: text } }]);
    }
    case 'CHECKPOINT': {
      // A compaction (/compact or automatic): its summary for the model. Claude Code's boundary and summary records.
      const boundary = { ...base('boundary'), type: 'system', subtype: 'compact_boundary', parentUuid: null,
        logicalParentUuid: link.parent, compactMetadata: { trigger: 'manual' } };
      return [boundary, { ...base(), type: 'user', parentUuid: boundary.uuid, isCompactSummary: true, isVisibleInTranscriptOnly: true,
        message: { role: 'user', content: step.content ?? '' } }];
    }
    case 'PLANNER_RESPONSE': return chain(plannerRecords(step, base, link));
    case 'GENERIC': {
      const failed = step.status === 'CANCELED' || step.status === 'INVALID' || step.status === 'ERROR';
      const text = step.error ? step.error : toolResultText(step.content ?? '');
      return chain([{ ...base(), type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: link.answers ?? `${link.id}:orphan`,
        content: text, is_error: failed || /^Command exited with code [1-9]/.test(text) }] } }]);
    }
    case 'ERROR_MESSAGE':
      return chain([{ ...base(), type: 'assistant', isApiErrorMessage: true,
        message: { id: `agy-error-${link.id}`, role: 'assistant', model: '<synthetic>', stop_reason: 'stop_sequence', content: [{ type: 'text', text: `API Error: ${step.error ?? ''}`.trim() }] } }]);
    default:
      return meta();
  }
}

type Base = (part?: string) => JsonRecord;
function plannerRecords(step: AgyStep, base: Base, link: StepLink): JsonRecord[] {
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
  const reply: JsonRecord = { ...base(canceled ? 'reply' : undefined), type: 'assistant',
    message: { id: `agy-${link.id}`, role: 'assistant', model: step.model ?? 'agy', content,
      stop_reason: canceled ? null : calls.length ? 'tool_use' : 'end_turn', usage } };
  if (!canceled) return [reply];
  // agy keeps what had streamed and marks the step canceled; Claude Code's own marker shows "Interrupted".
  return [...(content.length ? [reply] : []),
    { ...base(), type: 'user', message: { role: 'user', content: [{ type: 'text', text: '[Request interrupted by user]' }] } }];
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
    return translateStep(step, context, topology.advance(lineMeta(line, step)));
  });
}
