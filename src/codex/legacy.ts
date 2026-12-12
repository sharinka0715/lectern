import type { JsonRecord } from '../core/jsonl';
import { t } from '../shared/i18n';
import {
  agentMessage, callDrafts, callShape, CodexTopology, commandText, hidden, imageBlock, isInjected, notice, outputImages, outputText, reviewText,
  subagentDrafts, tokenSample, toolResult, toolUse, withTruncationNote, type CodexLine, type CodexTranslateContext, type Draft,
} from './transcript';

/**
 * A rollout an older Codex CLI wrote in the legacy history mode (session_meta.history_mode "legacy", 0.162 and before;
 * research/storage.md §2.4): no ordinals and no items for tool runs. Prompts, replies and reasoning come from its
 * user_message / agent_message / agent_reasoning events, tool calls from the model's function_call (… _output) items,
 * a compaction from its compacted line. Shown in reduced form, said so once at its start.
 *
 * Records are named `<rollout>@<byte offset>` (`:<n>` for a line's earlier ones) and linked in file order; the first
 * line read hangs off `previous` (the record of the line before it, when the caller knows it) or the topology's last.
 */
export interface CodexLegacyContext extends CodexTranslateContext { previous?: string | null }
export const legacyId = (rollout: string, offset: number) => `${rollout}@${offset}`;

const object = (value: unknown): JsonRecord => value && typeof value === 'object' && !Array.isArray(value) ? value as JsonRecord : {};
const text = (value: unknown): string | undefined => typeof value === 'string' ? value : undefined;
const xml = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const json = (value: string | undefined): JsonRecord => { try { return object(JSON.parse(value ?? '')); } catch { return {}; } };

/** Whether a rollout is a legacy one: its session_meta says so, or its lines carry no ordinal. */
export function isLegacyRollout(firstLine: string): boolean {
  try {
    const value = object(JSON.parse(firstLine));
    return object(value.payload).history_mode === 'legacy' || value.type === 'session_meta' && typeof value.ordinal !== 'number';
  } catch { return false; }
}

/** A legacy tool call: commands as Bash (exec_command, shell, shell_command, local_shell_call), the rest as transcript.ts shows them. */
function legacyCall(payload: JsonRecord): Draft[] {
  const id = text(payload.call_id) ?? text(payload.id) ?? 'call', args = json(text(payload.arguments));
  if (payload.type === 'local_shell_call') return [toolUse(id, 'Bash', { command: commandText(object(payload.action).command) })];
  if (payload.name === 'exec_command' && typeof args.cmd === 'string') return [toolUse(id, 'Bash', { command: args.cmd })];
  if ((payload.name === 'shell' || payload.name === 'shell_command') && args.command !== undefined)
    return [toolUse(id, 'Bash', { command: typeof args.command === 'string' ? args.command : commandText(args.command) })];
  if (payload.type === 'custom_tool_call' && payload.name === 'apply_patch') return [toolUse(id, 'apply_patch', { patch: text(payload.input) ?? '' })];
  return callDrafts(payload, { ...callShape(payload), shown: true });
}
/** A legacy tool output: its text (and images); a command that exited non-zero is an error. */
function legacyOutput(payload: JsonRecord): Draft {
  const body = withTruncationNote(outputText(payload.output)), images = outputImages(payload.output);
  const code = /(?:^|\n)(?:Process exited with code|Exit code:?) (-?\d+)/.exec(body)?.[1];
  return toolResult(text(payload.call_id) ?? '', images.length ? [...(body ? [{ type: 'text', text: body }] : []), ...images] : body, code !== undefined && code !== '0');
}

/** A legacy line's records. */
function legacyDrafts(value: JsonRecord, context: CodexTranslateContext, topology: CodexTopology, record: string): Draft[] {
  const payload = object(value.payload), at = text(value.timestamp);
  if (value.type === 'session_meta') return [notice(`<summary>${xml(t('codexTranscript.legacy'))}</summary>\n`)];
  if (value.type === 'compacted') return [{ type: 'system', subtype: 'compact_boundary', content: 'Conversation compacted', compactMetadata: {} },
    { type: 'user', isCompactSummary: true, isVisibleInTranscriptOnly: true, message: { role: 'user', content: text(payload.message) ?? '' } }];
  if (value.type === 'response_item') {
    if (payload.type === 'function_call' || payload.type === 'custom_tool_call' || payload.type === 'local_shell_call') return legacyCall(payload);
    if (payload.type === 'function_call_output' || payload.type === 'custom_tool_call_output') return [legacyOutput(payload)];
    return [hidden(`legacy:${String(payload.type)}`)];
  }
  if (value.type !== 'event_msg') return [hidden(`legacy:${String(value.type)}`)];
  switch (payload.type) {
    case 'task_started': topology.start(text(payload.turn_id) ?? '', undefined, true); return [hidden('task_started')];
    case 'task_complete': return context.agentId ? [hidden('task_complete')]
      : [{ type: 'system', subtype: 'turn_duration', ...(typeof payload.duration_ms === 'number' && { durationMs: payload.duration_ms }) }];
    case 'turn_aborted': return [{ type: 'user', message: { role: 'user', content: [{ type: 'text', text: '[Request interrupted by user]' }] } }];
    case 'user_message': {
      const message = text(payload.message) ?? '', images = (Array.isArray(payload.images) ? payload.images : []).map(imageBlock).filter(Boolean) as JsonRecord[];
      if (isInjected(message) || !message.trim() && !images.length) return [hidden('legacy:injected')];
      return [{ type: 'user', promptSource: 'typed', origin: { kind: 'human' }, message: { role: 'user', content: images.length ? [...images, { type: 'text', text: message }] : message } }];
    }
    case 'agent_message': return agentMessage({ content: [{ type: 'Text', text: text(payload.message) ?? '' }], phase: payload.phase });
    case 'agent_reasoning': {
      const thinking = text(payload.text)?.trim();
      return thinking ? [{ type: 'assistant', agyStep: 'process', message: { content: [{ type: 'thinking', thinking, signature: '' }], stop_reason: null } }] : [hidden('reasoning')];
    }
    case 'token_count': context.tokens?.(tokenSample(payload, at, record)); return [hidden('token_count')];
    case 'thread_rolled_back': return [notice(`<summary>${xml(t('codexTranscript.rolledBack', { count: Number(payload.num_turns) || 0 }))}</summary>\n`)];
    case 'exited_review_mode': { const body = reviewText(object(payload.review_output)); return body ? [{ type: 'assistant', message: { content: [{ type: 'text', text: body }], stop_reason: 'end_turn' } }] : [hidden('review')]; }
    case 'item_completed': {
      const item = object(payload.item);
      if (item.type === 'Plan' && text(item.text)?.trim()) return [{ type: 'assistant', message: { content: [{ type: 'text', text: item.text }], stop_reason: 'end_turn' } }];
      return item.type === 'SubAgentActivity' ? subagentDrafts(item) : [hidden(`legacy:${String(item.type)}`)];
    }
    default: return [hidden(`legacy:${String(payload.type)}`)];
  }
}

/** Legacy lines in file order as Claude-shaped records, linked one after another. */
export function translateLegacyLines(lines: CodexLine[], context: CodexLegacyContext, topology = new CodexTopology()): JsonRecord[] {
  topology.legacy = true;
  let parent: string | null = topology.last ?? context.previous ?? null;
  return lines.flatMap(line => {
    let value: JsonRecord;
    try { value = object(JSON.parse(line.text)); } catch { return []; }
    const id = legacyId(context.rollout, line.offset), drafts = legacyDrafts(value, context, topology, id), cwd = context.cwd;
    const records = drafts.map((draft, index): JsonRecord => {
      const uuid = index === drafts.length - 1 ? id : `${id}:${index}`, record: JsonRecord = { uuid, timestamp: text(value.timestamp), sessionId: context.sessionId,
        isSidechain: !!context.agentId, ...(context.agentId && { agentId: context.agentId }), ...(cwd && { cwd }), ...draft, parentUuid: parent };
      if (record.type === 'assistant') record.message = { id: `codex-${uuid}`, role: 'assistant', model: 'codex', ...object(record.message) };
      if (record.subtype === 'compact_boundary') { record.logicalParentUuid = parent; record.parentUuid = null; }
      parent = uuid;
      return record;
    });
    topology.last = parent ?? undefined;
    return records;
  });
}
