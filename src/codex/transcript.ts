import { mentionsShowImages, promptText } from './attachments';
import type { JsonRecord } from '../core/jsonl';
import { t } from '../shared/i18n';
import { abortedCell, cellCommands, commandCardId, commandSessions, DEFAULT_YIELD_MS, sessionIdsOf, wallTimeMs, yieldedCell } from './activity';
import { asyncQuestions, asyncReplyText, parseAsyncReplies } from './async-questions';
import { asyncQuestionKey } from '../shared/codex-async';

/**
 * Codex CLI (0.177.3) writes one rollout JSONL per thread segment: `sessions/YYYY/MM/DD/rollout-<time>-<thread>[_<rollout>].jsonl`.
 * Lectern's projection (TranscriptStore, MessageDisplay) reads Claude Code records, so each rollout line becomes
 * Claude-shaped records here (research/storage.md §2, §8).
 *
 * What shows comes from the lines Codex's own app-server projects (task_started, task_complete, turn_aborted,
 * item_completed); response_item lines only add what those lack: the model's view of a prompt's images, a tool call
 * that has no item of its own (update_plan, request_user_input, spawn_agent, unknown tools), a subagent's message.
 * Code mode (`exec`, JavaScript) runs its tools nested: each nested CommandExecution / FileChange / McpToolCall /
 * ImageView / … item becomes its own card, the cell itself only when its script calls no tool.
 *
 * Ids: every line gives records, the last named `<rollout>:<ordinal>`, the others `<rollout>:<ordinal>:<n>`; a line's
 * first record hangs off line ordinal-1 (in this segment, or the segment before it: history_base), so the chain needs
 * nothing read before and is the same however the file is read. Lines a reader needs no record from give a hidden one.
 * The translation's only memory is the current turn (CodexTopology): a read should start where no turn is open, at the
 * file's start or after a turn's end (CODEX_TURN_STARTS_AWK finds them), for it to be exact.
 */

/** A complete line of a rollout and where it starts in its file. */
export interface CodexLine { text: string; offset: number }

/** What a token_count line says: the context (the last request's total, as Codex's own indicator counts it), the
 * window, the thread's total, and the quota (ChatGPT sign-in; every window null with a custom provider). */
export interface CodexTokenSample {
  at?: string; contextTokens?: number; windowTokens?: number; totalTokens?: number;
  lastUsage?: CodexUsage; rateLimits?: JsonRecord; record: string;
}
export interface CodexUsage { input: number; cached: number; output: number; reasoning: number; total: number }

export interface CodexTranslateContext {
  /** The file's rollout id (rolloutIdOf: the last uuid in its name). */
  rollout: string;
  /** The id Lectern shows the conversation under (written on every record). */
  sessionId: string;
  cwd?: string;
  /** The file's session_meta.history_base: its first line (ordinal `end`) follows line `end - 1` of rollout `rollout`. */
  base?: { rollout: string; end: number };
  /** A subagent's own conversation: its records are a sidechain of `agentId`, as Claude Code's subagent files; lines before
   * `historyStart` (session_meta.subagent_history_start_ordinal: the parent's history copied in) give none. */
  agentId?: string;
  historyStart?: number;
  /** The agent's own path ("/root/child_one"): messages to it from another agent are its tasks. */
  agentPath?: string;
  /** token_count lines as they are read (the context ring and quota). */
  tokens?: (sample: CodexTokenSample) => void;
  /** The subagent thread a path names as of a time (the session's subagent listing: activity-backend.ts agentThread),
   * for an answer that comes in a later turn than the subagent's end. */
  agentThread?: (path: string, at?: string) => string | undefined;
}

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
/** The rollout id of a rollout file: the last uuid in its name (`…-<thread>_<rollout>.jsonl` after a rewind). */
export function rolloutIdOf(name: string): string | undefined {
  return name.replace(/^.*\//, '').match(new RegExp(UUID, 'gi'))?.at(-1)?.toLowerCase();
}
/** The record id of a line: `<rollout id>:<ordinal>` (a line's last record; the others add `:<n>`). */
export const recordId = (rollout: string, ordinal: number) => `${rollout}:${ordinal}`;
/** The rollout and ordinal a record id names (any record of the line). */
export function parseRecordId(id: string): { rollout: string; ordinal: number } | undefined {
  const match = new RegExp(`^(${UUID}):(\\d{1,12})(?::\\d+)?$`, 'i').exec(id);
  return match ? { rollout: match[1].toLowerCase(), ordinal: Number(match[2]) } : undefined;
}
/** The record before the first one of line `ordinal`: the line before it in this segment or the one before (or none). */
export function parentOf(context: Pick<CodexTranslateContext, 'rollout' | 'base' | 'historyStart'>, ordinal: number): string | null {
  const first = context.historyStart ?? context.base?.end ?? 0;
  if (ordinal > first) return recordId(context.rollout, ordinal - 1);
  if (ordinal === first && context.historyStart === undefined && context.base && context.base.end > 0) return recordId(context.base.rollout, context.base.end - 1);
  return null;
}

/** How a tool call shows: as a card of its own (`shown`) or through the item it makes; its arguments, for its output. */
export interface CallShape { name: string; namespace?: string; shown: boolean; args?: JsonRecord }
/** The turn being read: what its lines say about the ones after them. */
interface TurnState {
  id: string;
  /** False only for a synthetic mid-turn TurnState (unaligned read past MAX_WINDOW); locked once task_started,
   * turn_context, or a non-command item names the authoritative turn_id. */
  idLocked?: boolean;
  /** task_started's turn_attribution.turn_trigger ("user", "exec", "goal", null for `!`); none: a /compact of its own. */
  trigger?: string | null; attributed: boolean;
  ended: boolean; prompted: boolean; replied: boolean; cwd?: string;
  /** UserMessage items read in this turn, every one (Codex's rewind counts them so: a second one is a steer,
   * tui/src/app_backtrack.rs), when the turn started and when its last steer came (task_started's line, the steer's). */
  userMessages: number; startedAt?: string; steeredAt?: string;
  /** Whether each UserMessage item (by id) was a steer: a later snapshot of one is the same. */
  steers: Map<string, boolean>;
  /** Images in the model's view of the latest prompt (data URLs, in order), for the prompt item after it. */
  images: string[];
  /** Calls whose output has not come yet. */
  calls: Map<string, CallShape>;
  /** Items read in this turn by id: a later snapshot of one replaces it (same records, its first place). */
  items: Map<string, number>;
  /** The context before a compaction request (the last token_count before it), and the compaction's own line. */
  context?: number; preCompact?: number; compacted?: { message: string; usage?: JsonRecord };
  /** The context Codex counts after the compaction (its token_count after the compacted line: no input, the new history). */
  postCompact?: number;
  goalMet?: boolean;
  /** Lines whose cards later lines complete (a command's call, a subagent's end), by call id or agent path: their drafts
   * as emitted, to emit again changed (same ids: TranscriptStore replaces them). */
  lines: Map<string, ShownLine>;
  /** Commands shown from their call on (activity.ts), oldest first: running until their item comes, or in the background. */
  commands: RunningCommand[];
  /** clock.sleep calls shown as waits until their item comes. */
  sleeps: Set<string>;
  /** How often each command text was called in this turn (activity.ts commandCardId's `nth`). */
  ran: Map<string, number>;
  /** The background terminals' session ids this turn named so far (call outputs, Codex's command_sessions notes). */
  sessions: Set<string>;
  /** Non-blocking questions asked in this turn (shared/codex-async.ts asyncQuestionKey), in order, and those answered
   * by a reply read in it: Codex holds the rest in its view while the turn runs (CodexBackend's async answers). */
  asked: string[];
  answered: Set<string>;
}
/** A line whose drafts a later line changes. */
interface ShownLine { ordinal: number; timestamp?: string; drafts: Draft[] }
interface RunningCommand {
  id: string; command: string; yieldMs: number; state: 'running' | 'background';
  /** The call that runs it: the cell (code mode) or exec_command; its line has the card (`index` among its drafts). */
  call: string; index: number;
  /** In the background with no session id yet: its result's place among its call output's drafts (`result:<call>`). */
  unnamed?: number;
}

/** What the lines read so far say about the next ones: the current turn, nothing older (a read from a turn's start is exact). */
export class CodexTopology {
  turn?: TurnState;
  /** A legacy rollout's last record (legacy.ts: its records are named by byte offset and linked in file order). */
  last?: string;
  /** The rollout is a legacy one (legacy.ts). */
  legacy = false;
  /** Earlier lines to emit again, changed, before the line being read (its card's command ran to the background, …). */
  revisions: ShownLine[] = [];
  /** The line being read (remember). */
  at?: { ordinal: number; timestamp?: string };
  /** Each subagent path's thread as its spawn said (the latest read): a later turn's answer from it finds its card by this
   * when the session's subagent listing has no answer yet (agentMessageDrafts). */
  agents = new Map<string, string>();
  /** A /review under way (its EnteredReviewMode read, not its ExitedReviewMode): its card's id. The reviewer runs in a
   * thread of its own, whose items Codex copies into this rollout (its prompt among them: no prompt of the user's). */
  review?: string;
  /** The latest goal known in this rollout, and whether the preceding user_goal context line was a set or resume. */
  goal?: { objective: string; status: string };
  pendingGoalUserEvent?: 'set' | 'resume';
  constructor(midTurn = false) {
    if (midTurn) {
      this.start('', undefined, false);
      this.turn!.idLocked = false;
    }
  }
  start(id: string, trigger: string | null | undefined, attributed: boolean) {
    this.turn = { id, idLocked: true, trigger, attributed, ended: false, prompted: false, replied: false, userMessages: 0, steers: new Map(), ...(this.at?.timestamp && { startedAt: this.at.timestamp }),
      images: [], calls: new Map(), items: new Map(),
      lines: new Map(), commands: [], sleeps: new Set(), ran: new Map(), sessions: new Set(), asked: [], answered: new Set() };
  }
  /** `key`'s line again, its drafts changed by `change` (in place: a later change sees this one). */
  revise(key: string, change: (drafts: Draft[]) => void) {
    const shown = this.turn?.lines.get(key);
    if (!shown) return;
    change(shown.drafts);
    this.revisions = [...this.revisions.filter(line => line !== shown), shown];
  }
}

const object = (value: unknown): JsonRecord => value && typeof value === 'object' && !Array.isArray(value) ? value as JsonRecord : {};
const text = (value: unknown): string | undefined => typeof value === 'string' ? value : undefined;
const count = (value: unknown): number | undefined => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const json = (value: string | undefined): unknown => { try { return value === undefined ? undefined : JSON.parse(value); } catch { return undefined; } };
const xml = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
/** A `file://` URI as a path (Codex writes cwd and image paths so). */
export function uriPath(value: unknown): string | undefined {
  const raw = text(value);
  if (!raw || !/^file:\/\//i.test(raw)) return raw;
  try { const url = new URL(raw); return !url.hostname || url.hostname === 'localhost' ? decodeURIComponent(url.pathname) : raw; } catch { return raw; }
}
/** Text Codex marks as cut for its rollout (64 KiB of command output, MCP errors): the marker as a note to the reader. */
export const TRUNCATION_MARKER = /\n\.\.\. (command output|MCP error|MCP result) truncated for persistence \.\.\.\n/g;
export function withTruncationNote(value: string): string {
  return value.replace(TRUNCATION_MARKER, () => `\n\n${t('codexTranscript.truncated')}\n\n`);
}
/** A model's ciphertext (spawn_agent's message, an agent's NEW_TASK body with a real model): no spaces, long, base64. */
export const looksEncrypted = (value: string) => value.length >= 64 && /^[A-Za-z0-9+/=_-]+$/.test(value);

/** A record of a line before its id, parent and the fields every record has (emit). */
export type Draft = JsonRecord;
/** A parsed rollout line: its envelope (research/storage.md §2.1) and the file it is in. */
export interface Line { rollout: string; ordinal: number; timestamp?: string; type: string; payload: JsonRecord; metadata?: JsonRecord; offset: number }

/** The line's records with their ids and links: the last is the line's id, each hangs off the one before. */
function emit(drafts: Draft[], line: Line, context: CodexTranslateContext, topology: CodexTopology): JsonRecord[] {
  const id = recordId(line.rollout, line.ordinal), cwd = topology.turn?.cwd ?? context.cwd;
  const records = drafts.map((draft, index) => {
    const uuid = index === drafts.length - 1 ? id : `${id}:${index}`;
    const record: JsonRecord = { uuid, timestamp: line.timestamp, sessionId: context.sessionId, isSidechain: !!context.agentId,
      ...(context.agentId && { agentId: context.agentId }), ...(cwd && { cwd }), ...draft };
    if (record.type === 'assistant') record.message = { id: `codex-${uuid}`, role: 'assistant', model: 'codex', ...object(record.message) };
    return record;
  });
  return records.map((record, index) => record.subtype === 'compact_boundary'
    ? { ...record, parentUuid: null, logicalParentUuid: index ? records[index - 1].uuid : parentOf(context, line.ordinal) }
    : { ...record, parentUuid: index ? records[index - 1].uuid : parentOf(context, line.ordinal) });
}
/** A line nothing shows: one hidden record keeps the chain whole. */
export const hidden = (kind: string): Draft => ({ type: 'system', subtype: 'codex_line', isMeta: true, codexLine: kind });

/** @internal Draft records, shared with legacy.ts. */
export const toolUse = (id: string, name: string, input: unknown, extra: Draft = {}): Draft =>
  ({ type: 'assistant', agyStep: 'process', ...extra, message: { content: [{ type: 'tool_use', id, name, input }], stop_reason: 'tool_use' } });
export const toolResult = (id: string, content: unknown, isError: boolean, detail?: JsonRecord, extra: Draft = {}): Draft =>
  ({ type: 'user', ...extra, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content, is_error: isError }] }, ...(detail && { toolUseResult: detail }) });
/** A data URL as an embedded image block (Claude Code's shape), or undefined. */
export function imageBlock(url: unknown): JsonRecord | undefined {
  const match = /^data:(image\/[a-z0-9.+-]+);base64,(.*)$/is.exec(text(url) ?? '');
  return match ? { type: 'image', source: { type: 'base64', media_type: match[1].toLowerCase(), data: match[2] } } : undefined;
}
/** An image file on the target machine (Lectern previews it from there). */
function imageFile(path: string): JsonRecord {
  const ext = /\.([a-z0-9]+)$/i.exec(path)?.[1].toLowerCase();
  const mime = ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : ext === 'gif' ? 'image/gif' : ext === 'webp' ? 'image/webp' : 'image/png';
  return { type: 'image', path, source: { type: 'file', media_type: mime } };
}
/** The images among a tool output's items (input_image data URLs), as image blocks. */
export function outputImages(output: unknown): JsonRecord[] {
  return list(output).flatMap(item => object(item).type === 'input_image' ? [imageBlock(object(item).image_url)].filter(Boolean) as JsonRecord[] : []);
}
/** A tool output's text: a string, or its input_text items (code mode's "Script completed / Wall time / Output:" head left out). */
export function outputText(output: unknown): string {
  if (typeof output === 'string') return output;
  const parts = list(output).flatMap(item => object(item).type === 'input_text' && typeof object(item).text === 'string' ? [object(item).text as string] : []);
  if (parts.length && /^Script (?:completed|running with cell ID \d+)\nWall time [^\n]*\nOutput:\n?$/.test(parts[0])) parts.shift();
  return parts.join('\n');
}

/** Text a human did not type that Codex may hand the model as a user's message (features.md §6, research/storage.md §2.3). */
const INJECTED = /^\s*(?:<(?:user_shell_command|codex_internal_context|goal_context|skill|subagent_notification|environment_context|turn_aborted|user_instructions|hook_prompt|side_conversation|INSTRUCTIONS)\b|# AGENTS\.md instructions for |Side conversation boundary\.)/;
/** Whether a user message's text is something Codex itself injected rather than a human's prompt. */
export const isInjected = (value: string) => INJECTED.test(value);

/** A UserMessage item's content as a prompt: its text, and its images (the model's view's bytes when read with it, else the file). */
function promptContent(item: JsonRecord, images: string[]): string | JsonRecord[] {
  const parts: JsonRecord[] = [];
  let image = 0;
  for (const raw of list(item.content)) {
    const part = object(raw);
    if (part.type === 'text' && typeof part.text === 'string') parts.push({ type: 'text', text: promptText(part.text, part.text_elements) });
    else if (part.type === 'image') { const block = imageBlock(part.image_url); if (block) parts.push(block); }
    else if (part.type === 'local_image' && typeof part.path === 'string') parts.push(imageBlock(images[image++]) ?? imageFile(part.path));
    // skill and mention items name what the text already says ($name, @path).
  }
  const texts = parts.filter(part => part.type === 'text').map(part => part.text as string);
  // Images Lectern attached for the text's @-mentions (codex/attachments.ts) show through those mentions.
  const pictures = parts.length - texts.length;
  return parts.every(part => part.type === 'text') || mentionsShowImages(texts.join('\n'), pictures) ? texts.join('\n') : parts;
}

/** A command as typed: the script of `bash -lc <script>` (how Codex runs every command), else its words. */
export function commandText(command: unknown): string {
  const words = list(command).filter((word): word is string => typeof word === 'string');
  if (words.length === 3 && /(?:^|\/)(?:ba|z|da)?sh$/.test(words[0]) && /^-l?c$/.test(words[1])) return words[2];
  return words.map(word => /^[\w@%+=:,./-]+$/.test(word) ? word : `'${word.replace(/'/g, `'\\''`)}'`).join(' ');
}
/** What Codex's own cell says for a command it parsed as reading, listing or searching (parsed_cmd). */
function commandDescription(parsed: unknown): string | undefined {
  const steps = list(parsed).map(object);
  if (!steps.length || steps.some(step => step.type === 'unknown')) return;
  return steps.map(step => step.type === 'read' ? `Read ${text(step.name) ?? text(step.path) ?? ''}`.trim()
    : step.type === 'list_files' ? `List ${text(step.path) ?? '.'}` : step.type === 'search' ? `Search ${text(step.query) ?? ''}${step.path ? ` in ${text(step.path)}` : ''}`.trim()
    : text(step.cmd) ?? '').join(', ');
}
/** A CommandExecution's output as a Bash result: its text (the cut part as a note), the exit code when it failed. */
function commandOutput(item: JsonRecord): { content: string; isError: boolean } {
  const output = withTruncationNote(text(item.aggregated_output) ?? '');
  const code = typeof item.exit_code === 'number' ? item.exit_code : undefined;
  if (item.status === 'declined') return { content: output || t('codexTranscript.declined'), isError: true };
  const failed = item.status === 'failed' || code !== undefined && code !== 0;
  return { content: failed && code !== undefined ? `Exit code ${code}${output ? `\n${output}` : ''}` : output, isError: failed };
}

/** One file of a unified diff (`@@ -a,b +c,d @@` hunks) as Claude Code's structuredPatch and the text it replaces. */
export function diffPatch(diff: string): { hunks: JsonRecord[]; before: string; after: string } {
  const hunks: JsonRecord[] = [], before: string[] = [], after: string[] = [];
  let hunk: { oldStart: number; oldLines: number; newStart: number; newLines: number; lines: string[] } | undefined;
  for (const line of diff.split('\n')) {
    const head = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (head) { hunks.push(hunk = { oldStart: +head[1], oldLines: +(head[2] ?? 1), newStart: +head[3], newLines: +(head[4] ?? 1), lines: [] }); continue; }
    if (!hunk || !/^[ +-]/.test(line) || /^(?:---|\+\+\+) /.test(line) && !hunk.lines.length) continue;
    hunk.lines.push(line);
    if (line[0] !== '+') before.push(line.slice(1));
    if (line[0] !== '-') after.push(line.slice(1));
  }
  return { hunks, before: before.join('\n'), after: after.join('\n') };
}

/** A FileChange item: one card per file (Write for an added file, Edit for an update, Delete), its result the outcome. */
function fileChangeDrafts(item: JsonRecord): Draft[] {
  const id = text(item.id) ?? 'file-change', files = Object.entries(object(item.changes));
  const failed = item.status === 'failed' || item.status === 'declined';
  return files.flatMap(([path, raw], index) => {
    const change = object(raw), call = files.length > 1 ? `${id}:${index}` : id;
    const moved = text(change.move_path);
    let use: Draft, detail: JsonRecord | undefined;
    if (change.type === 'add') use = toolUse(call, 'Write', { file_path: path, content: text(change.content) ?? '' });
    else if (change.type === 'delete') use = toolUse(call, 'Delete', { file_path: path });
    else {
      const patch = diffPatch(text(change.unified_diff) ?? '');
      use = toolUse(call, 'Edit', { file_path: path, old_string: patch.before, new_string: patch.after, ...(moved && { move_path: moved }) });
      if (patch.hunks.length && !failed) detail = { filePath: path, structuredPatch: patch.hunks };
    }
    const outcome = failed ? text(item.stderr) || t('codexTranscript.patchFailed') : text(item.stdout)?.trim() || (moved ? `${path} → ${moved}` : path);
    return [use, toolResult(call, outcome, failed, detail)];
  });
}

/** An MCP result's content: its text blocks, images as image blocks. */
function mcpContent(result: JsonRecord): unknown {
  const blocks = list(result.content).map(object).map((block): JsonRecord => block.type === 'text' && typeof block.text === 'string' ? { type: 'text', text: block.text }
    : block.type === 'image' && typeof block.data === 'string' ? { type: 'image', source: { type: 'base64', media_type: text(block.mimeType) ?? 'image/png', data: block.data } }
    : { type: 'text', text: JSON.stringify(block) });
  if (!blocks.length && result.structuredContent !== undefined) return JSON.stringify(result.structuredContent, null, 2);
  return blocks.every(block => block.type === 'text') ? blocks.map(block => block.text).join('\n') : blocks;
}

/** A web search (the hosted item or the web.search extension): what was searched or opened, and the results it lists. */
function webSearchDrafts(item: JsonRecord): Draft[] {
  const id = text(item.id) ?? 'web-search', action = object(item.action);
  const query = text(item.query) || text(action.query) || list(action.queries).filter(entry => typeof entry === 'string').join(' · ') || text(action.url) || '';
  const input = { query, ...(typeof action.type === 'string' && action.type !== 'search' && { action: action.type }), ...(text(action.url) && { url: action.url }), ...(text(action.pattern) && { pattern: action.pattern }) };
  const results = list(item.results).map(object).map(result => [text(result.title), text(result.url)].filter(Boolean).join(' — ')).filter(Boolean);
  return [toolUse(id, 'WebSearch', input), toolResult(id, results.length ? results.join('\n') : t('codexTranscript.searched'), false)];
}

export const notice = (body: string): Draft => ({ type: 'user', origin: { kind: 'task-notification' }, message: { role: 'user', content: `<task-notification>\n${body}</task-notification>` } });
const firstLine = (value: string) => { const line = value.split('\n').find(part => part.trim()) ?? ''; return line.length > 120 ? `${line.slice(0, 119)}…` : line; };
/** A command that ended in the background (after its yield, or after its turn was stopped): Claude Code's task
 * notification, for the card `card` (its own id: a function call's; a cell's command's from its turn and text). */
function lateCommand(item: JsonRecord, command: string, card = text(item.id) ?? ''): Draft {
  const id = card, code = typeof item.exit_code === 'number' ? item.exit_code : undefined;
  // Ended by a signal (TERM, KILL: /stop ends them so): stopped, as Claude Code's killed shell.
  const killed = code === 143 || code === 137;
  const failed = !killed && (item.status === 'failed' || item.status === 'declined' || code !== undefined && code !== 0);
  const label = `Background command "${firstLine(command)}"`;
  const summary = killed ? `${label} was stopped (exit code ${code})` : failed ? `${label} failed${code !== undefined ? ` with exit code ${code}` : ''}`
    : `${label} completed${code !== undefined ? ` (exit code ${code})` : ''}`;
  const output = withTruncationNote(text(item.aggregated_output) ?? '').trim();
  return notice(`<task-id>${xml(text(item.process_id) ?? id)}</task-id>\n<tool-use-id>${xml(id)}</tool-use-id>\n<status>${killed ? 'killed' : failed ? 'failed' : 'completed'}</status>\n`
    + `<summary>${xml(summary)}</summary>\n${output ? `<result>${xml(output)}</result>\n` : ''}`);
}

/** Commands started and finished cleanly within the same turn under this duration are short parallel commands:
 * their output backfills the original Bash card instead of emitting a standalone task notification. */
const SHORT_PARALLEL_MS = 20_000;
function commandDurationMs(item: JsonRecord, payload?: JsonRecord): number | undefined {
  const dur = object(item.duration);
  if (typeof dur.secs === 'number' && Number.isFinite(dur.secs)) {
    const nanos = typeof dur.nanos === 'number' && Number.isFinite(dur.nanos) ? dur.nanos : 0;
    return Math.max(0, dur.secs * 1000 + Math.round(nanos / 1e6));
  }
  const started = count(payload?.started_at_ms), ended = count(payload?.completed_at_ms);
  return started !== undefined && ended !== undefined ? Math.max(0, ended - started) : undefined;
}
function isShortParallelCommand(item: JsonRecord, payload?: JsonRecord): boolean {
  const code = typeof item.exit_code === 'number' ? item.exit_code : undefined;
  if (code !== undefined && code !== 0) return false;
  if (item.status === 'failed' || item.status === 'declined') return false;
  const ms = commandDurationMs(item, payload);
  return ms !== undefined && ms < SHORT_PARALLEL_MS;
}

/** A CommandExecution item: the user's `!` command (Claude Code's bash-mode records), a late one, or a Bash card. */
function commandDrafts(item: JsonRecord, turnId: string | undefined, topology: CodexTopology, payload?: JsonRecord): Draft[] {
  const id = text(item.id) ?? 'command', command = commandText(item.command), cwd = uriPath(item.cwd);
  if (item.source === 'user_shell') {
    const { content, isError } = commandOutput(item), output = withTruncationNote(text(item.aggregated_output) ?? '');
    return [{ type: 'user', message: { role: 'user', content: `<bash-input>${command}</bash-input>` } },
      { type: 'user', message: { role: 'user', content: isError ? `<bash-stdout></bash-stdout><bash-stderr>${output || content}</bash-stderr>` : `<bash-stdout>${output}</bash-stdout><bash-stderr></bash-stderr>` } }];
  }
  const turn = topology.turn, nested = id.startsWith('exec-');
  // Between turns (none open: a read starts after a turn's end) or another turn's: it ended after its own turn, in the
  // background. A cell's command's card has its id from that turn and its text.
  if (!turn || turn.ended || turnId !== turn.id) return [lateCommand(item, command, nested && turnId ? commandCardId(turnId, command) : id)];
  const { content, isError } = commandOutput(item), description = commandDescription(item.parsed_cmd);
  turn.replied = true;
  // Its card since its call: a function call's has the item's id; a cell's, the same command (running ones first).
  const shown = turn.commands.filter(entry => nested ? entry.command === command : entry.id === id);
  const card = shown.find(entry => entry.state === 'running') ?? shown[0];
  if (card) {
    turn.commands.splice(turn.commands.indexOf(card), 1);
    if (card.state === 'background') {
      if (!isShortParallelCommand(item, payload)) return [lateCommand(item, command, card.id)];
      topology.revise(card.call, drafts => { drafts[card.index] = toolUse(card.id, 'Bash', { command, ...(description && { description }) }); });
      const processId = text(item.process_id);
      return [toolResult(card.id, content, isError, { ...(processId && { completedBackgroundTaskId: processId }), exitCode: 0 }, cwd ? { cwd } : {})];
    }
    // The card again with what ran (Codex's own description of it), its result after it.
    topology.revise(card.call, drafts => { drafts[card.index] = toolUse(card.id, 'Bash', { command, ...(description && { description }) }); });
    return [toolResult(card.id, content, isError, undefined, cwd ? { cwd } : {})];
  }
  return [toolUse(id, 'Bash', { command, ...(description && { description }) }, cwd ? { cwd } : {}), toolResult(id, content, isError, undefined, cwd ? { cwd } : {})];
}

/** A card shown from its call on (a command, a wait) and the line it is on: kept for later lines to change. */
function remember(topology: CodexTopology, key: string, drafts: Draft[]) {
  const turn = topology.turn;
  if (!turn || !topology.at) return;
  turn.lines.set(key, { ordinal: topology.at.ordinal, ...(topology.at.timestamp && { timestamp: topology.at.timestamp }), drafts });
  while (turn.lines.size > 256) turn.lines.delete(turn.lines.keys().next().value!);
}
/** A cell's commands (literal ones: activity.ts cellCommands), or exec_command's (`cell` false: the card is the call's
 * id, as its item's), as running Bash cards from the call on. A cell's card id is its turn's and its text's (the same
 * text again in the turn: numbered), which an item read in a later turn names too (commandDrafts). */
function commandCards(topology: CodexTopology, call: string, commands: { command?: string; yieldMs: number }[], cell: boolean): Draft[] {
  const turn = topology.turn;
  if (!turn) return [];
  const drafts: Draft[] = [];
  for (const { command, yieldMs } of commands) {
    if (!command) continue;
    const nth = (turn.ran.get(command) ?? 0) + 1;
    turn.ran.set(command, nth);
    const id = cell ? commandCardId(turn.id, command, nth) : call;
    turn.commands.push({ id, command, yieldMs, state: 'running', call, index: drafts.length });
    drafts.push(toolUse(id, 'Bash', { command }));
  }
  if (drafts.length) { turn.replied = true; remember(topology, call, drafts); }
  return drafts;
}

/** A subagent's start (the result of its spawn_agent call) or end (a task notification, as Claude Code's agents). */
export function subagentDrafts(item: JsonRecord, topology?: CodexTopology): Draft[] {
  const id = text(item.id) ?? '', agent = text(item.agent_thread_id) ?? '', path = text(item.agent_path) ?? '';
  if (item.kind === 'started') {
    if (path && agent) topology?.agents.set(path, agent.toLowerCase());
    return [toolResult(id, `Started ${path}`, false, { agentId: agent, status: 'async_launched', isAsync: true, agentPath: path })];
  }
  if (item.kind !== 'completed' && item.kind !== 'interrupted') return [hidden('subagent-activity')];
  const done = item.kind === 'completed', drafts = [agentEnd(agent, done ? 'completed' : 'killed', `Agent "${path}" ${done ? 'completed' : 'was stopped'}`)];
  // Its answer (FINAL_ANSWER) comes after it: in this turn when the parent waited for it (agentMessageDrafts adds it here).
  if (done && path && topology) remember(topology, `agent:${path}`, drafts);
  return drafts;
}
/** A subagent's end as function tools' multi-agent (v1) tells its parent: `<subagent_notification>` with the agent
 * (its thread id) and its status ({"completed": answer}, {"errored": text}, "interrupted", "shutdown";
 * core/src/context/subagent_notification.rs). Undefined for other text. */
export function subagentNotification(value: string): Draft | undefined {
  const body = /^\s*<subagent_notification>([\s\S]*)<\/subagent_notification>\s*$/.exec(value)?.[1];
  if (body === undefined) return;
  const report = object(json(body.trim())), agent = text(report.agent_path) ?? '', status = report.status;
  const said = object(status), answer = typeof said.completed === 'string' ? said.completed : undefined, error = text(said.errored);
  const state = 'completed' in said ? 'completed' : 'errored' in said ? 'failed' : status === 'interrupted' || status === 'shutdown' ? 'killed' : undefined;
  if (!state) return hidden('subagent-notification');
  const name = agent || 'subagent';
  return agentEnd(/^[0-9a-f-]{36}$/i.test(agent) ? agent.toLowerCase() : '', state,
    state === 'completed' ? `Agent "${name}" completed` : state === 'failed' ? `Agent "${name}" failed` : `Agent "${name}" was stopped`, answer ?? error);
}
/** A subagent's end as Claude Code's task notification: its thread, how it ended, and what it answered (`result`). */
const agentEnd = (agent: string, status: string, summary: string, result?: string): Draft =>
  notice(`${agent ? `<task-id>${xml(agent)}</task-id>\n` : ''}<status>${status}</status>\n<summary>${xml(summary)}</summary>\n${result ? `<result>${xml(result)}</result>\n` : ''}`);

/** A ContextCompaction item: Claude Code's boundary (what started it, how long it took, the context before, the compaction
 * request's own usage: Lectern's field, as Antigravity's) and the summary the model goes on from (the compacted line before it). */
function compactionDrafts(payload: JsonRecord, topology: CodexTopology): Draft[] {
  const turn = topology.turn, started = count(payload.started_at_ms), ended = count(payload.completed_at_ms);
  // A /compact of its own is a turn task_started gives no turn_attribution (its compacted line's resume_metadata names the turn before).
  const compacted = turn?.compacted, trigger = !turn ? undefined : turn.attributed ? 'auto' : 'manual';
  const meta: JsonRecord = { ...(trigger && { trigger }), ...(started !== undefined && { startedAt: new Date(started).toISOString() }),
    ...(started !== undefined && ended !== undefined && { durationMs: Math.max(0, ended - started) }),
    ...(turn?.preCompact !== undefined && { preTokens: turn.preCompact }), ...(turn?.postCompact !== undefined && { postTokens: turn.postCompact }),
    ...(compacted?.usage && { usage: compacted.usage }) };
  if (turn) { turn.compacted = undefined; turn.preCompact = undefined; turn.postCompact = undefined; }
  return [{ type: 'system', subtype: 'compact_boundary', content: 'Conversation compacted', compactMetadata: meta },
    { type: 'user', isCompactSummary: true, isVisibleInTranscriptOnly: true, message: { role: 'user', content: compacted?.message ?? '' } }];
}

/** A /review (EnteredReviewMode: what it reviews, `user_facing_hint` as Codex shows it) as Lectern's review card: a
 * CodexReview call (renderer/ReviewCard.tsx), not part of the folded work. Its findings come as the reply after it
 * (Codex writes them as an AgentMessage too), so its result is only their count and Codex's verdict. */
function reviewStarted(item: JsonRecord, topology: CodexTopology): Draft[] {
  const id = `review-${text(item.id) ?? topology.turn?.id ?? 'started'}`;
  topology.review = id;
  return [toolUse(id, 'CodexReview', { hint: text(item.user_facing_hint) ?? '', target: object(item.target) }, { agyStep: undefined })];
}
function reviewEnded(item: JsonRecord, topology: CodexTopology): Draft[] {
  const id = topology.review ?? `review-${text(item.id) ?? 'ended'}`, output = item.review_output && typeof item.review_output === 'object' ? object(item.review_output) : undefined;
  topology.review = undefined;
  // No output: stopped before the reviewer answered (Codex: "Review was interrupted").
  if (!output) return [toolResult(id, JSON.stringify({ interrupted: true }), true)];
  const findings = list(output.findings).map(object);
  return [toolResult(id, JSON.stringify({ findings: findings.length, priorities: findings.map(finding => count(finding.priority) ?? null),
    ...(text(output.overall_correctness) && { correctness: output.overall_correctness }),
    ...(typeof output.overall_confidence_score === 'number' && output.overall_confidence_score > 0 && { confidence: output.overall_confidence_score }) }), false)];
}
/** A review's findings (ExitedReviewMode.review_output) as the reply that reports them. */
export function reviewText(output: JsonRecord): string {
  const findings = list(output.findings).map(object).map(finding => {
    const where = object(finding.code_location), lines = object(where.line_range), file = text(where.absolute_file_path);
    const at = file ? ` — ${file}${count(lines.start) !== undefined ? `:${lines.start}${count(lines.end) !== undefined && lines.end !== lines.start ? `-${lines.end}` : ''}` : ''}` : '';
    return `- ${text(finding.title) ?? ''}${at}${text(finding.body) ? `\n  ${(finding.body as string).replace(/\n/g, '\n  ')}` : ''}`;
  });
  return [text(output.overall_explanation), ...findings].filter(Boolean).join('\n\n');
}

/** A reply's text: AgentMessage content (Text items), with what Codex says about its role: commentary is work
 * (Lectern folds it with the tool calls around it, as Antigravity's agyStep), final_answer the answer. */
export function agentMessage(item: JsonRecord, waits = false): Draft[] {
  const body = list(item.content).map(object).filter(part => typeof part.text === 'string').map(part => part.text as string).join('\n');
  if (!body.trim()) return [hidden('empty-message')];
  const step = item.phase === 'commentary' || item.phase === 'partial_answer' ? 'process'
    : item.phase === 'final_answer' ? (waits ? 'process' : 'answer') : undefined;
  return [{ type: 'assistant', ...(step && { agyStep: step }),
    message: { content: [{ type: 'text', text: body }], stop_reason: step === 'process' ? 'tool_use' : 'end_turn' } }];
}

/** request_user_input_async's message (async-questions.ts) as its card (AsyncQuestionCard.tsx: the call's input with
 * `async: true`, each question's place in the call); the answers come in later prompts (asyncReplies). */
function asyncQuestionDrafts(item: JsonRecord): Draft[] | undefined {
  const asked = asyncQuestions(item);
  if (!asked) return undefined;
  const id = text(item.id) ?? 'async-question';
  return [toolUse(id, 'AskUserQuestion', { async: true, questions: asked.map(question => ({ question: question.question, header: '', multiSelect: false,
    index: question.index, options: question.options.map(label => ({ label, description: '' })) })) }), toolResult(id, asked.map(question => question.question).join('\n'), false)];
}

/** An item_completed line's item as records (Codex's TurnItem, protocol/src/items.rs). */
function itemDrafts(payload: JsonRecord, topology: CodexTopology): Draft[] {
  const item = object(payload.item), id = text(item.id) ?? '', turn = topology.turn, turnId = text(payload.turn_id);
  if (turn && !turn.ended && turnId && !turn.idLocked) {
    if (item.type !== 'CommandExecution') { turn.id = turnId; turn.idLocked = true; }
    else if (!turn.id) turn.id = turnId;
  }
  const work = (drafts: Draft[]) => { if (turn && turnId === turn.id) turn.replied = true; return drafts; };
  switch (item.type) {
    case 'UserMessage': {
      // A message sent while the turn ran (Enter mid-turn: Codex's steer) is no prompt Codex rewinds to (TurnRecordFields.steer).
      const known = turn && id ? turn.steers.get(id) : undefined, steer = known ?? (!!turn && turn.userMessages > 0);
      if (turn && known === undefined) {
        turn.userMessages++;
        if (id) turn.steers.set(id, steer);
        if (steer && topology.at?.timestamp) turn.steeredAt = topology.at.timestamp;
      }
      // The reviewer's own prompt (its instructions, or Codex's text for a preset), copied from its thread.
      if (topology.review) return [hidden('review-prompt')];
      const content = promptContent(item, turn?.images ?? []);
      const words = typeof content === 'string' ? content : content.filter(part => part.type === 'text').map(part => part.text).join('\n');
      if (turn) turn.images = [];
      // An answer to async questions from Codex's own editor: what it answered, as Codex shows it.
      const reply = asyncReplyText(words);
      if (reply !== undefined) {
        if (turn) turn.prompted = true;
        // Which questions it answers (the cards show the answers: AnsweredQuestionCard.tsx).
        const replies = parseAsyncReplies(words)?.map(({ call, index, answer }) => ({ call, index, answer }));
        for (const reply of replies ?? []) turn?.answered.add(asyncQuestionKey(reply));
        return [{ type: 'user', promptSource: 'typed', origin: { kind: 'human' }, ...(steer && { steer: true }), ...(replies && { asyncReplies: replies }),
          message: { role: 'user', content: reply } }];
      }
      if (isInjected(words) || !words.trim() && typeof content === 'string') return [hidden('injected-prompt')];
      if (turn) turn.prompted = true;
      return [{ type: 'user', promptSource: 'typed', origin: { kind: 'human' }, ...(steer && { steer: true }), message: { role: 'user', content } }];
    }
    case 'AgentMessage': {
      const asked = asyncQuestionDrafts(item);
      if (asked && turn && id) for (const question of asyncQuestions(item)!) if (!turn.asked.includes(asyncQuestionKey({ call: id, index: question.index }))) turn.asked.push(asyncQuestionKey({ call: id, index: question.index }));
      return work(asked ?? agentMessage(item, topology.goal?.status === 'active'));
    }
    case 'Reasoning': {
      const thinking = [...list(item.summary_text), ...list(item.raw_content)].filter((part): part is string => typeof part === 'string' && !!part.trim()).join('\n\n');
      return thinking ? work([{ type: 'assistant', agyStep: 'process', message: { content: [{ type: 'thinking', thinking, signature: '' }], stop_reason: null } }]) : [hidden('reasoning')];
    }
    case 'Plan': return text(item.text)?.trim() ? work([{ type: 'assistant', message: { content: [{ type: 'text', text: item.text }], stop_reason: 'end_turn' } }]) : [hidden('plan')];
    case 'CommandExecution': return commandDrafts(item, turnId, topology, payload);
    case 'FileChange': return work(fileChangeDrafts(item));
    case 'McpToolCall': {
      const error = object(item.error), result = object(item.result), failed = !!text(error.message) || result.isError === true || item.status === 'failed';
      const input = item.arguments === null ? { note: t('codexTranscript.argumentsOmitted') } : item.arguments ?? {};
      return work([toolUse(id, `mcp__${text(item.server) ?? 'mcp'}__${text(item.tool) ?? 'tool'}`, input),
        toolResult(id, text(error.message) ? withTruncationNote(error.message as string) : withTruncationNote(String(mcpContent(result) ?? '')), failed)]);
    }
    case 'DynamicToolCall': {
      const name = [text(item.namespace), text(item.tool)].filter(Boolean).join('.') || 'tool';
      const body = list(item.content_items).map(object).map(part => text(part.text) ?? JSON.stringify(part)).join('\n');
      return work([toolUse(id, name, item.arguments ?? {}), toolResult(id, text(item.error) ?? body, item.success === false || !!text(item.error))]);
    }
    case 'WebSearch': return work(webSearchDrafts(item));
    case 'Extension': return work(extensionDrafts(item, payload, topology));
    case 'ImageGeneration': return work(imageGenerationDrafts(id, text(item.revised_prompt), item.result, text(item.saved_path)));
    case 'ImageView': {
      const path = uriPath(item.path) ?? '';
      return work([toolUse(id, 'Read', { file_path: path }), toolResult(id, t('codexTranscript.viewedImage', { path }), false)]);
    }
    case 'SubAgentActivity': return subagentDrafts(item, topology);
    case 'ContextCompaction': return compactionDrafts(payload, topology);
    case 'EnteredReviewMode': return reviewStarted(item, topology);
    case 'ExitedReviewMode': return reviewEnded(item, topology);
    case 'CollabAgentToolCall': case 'HookPrompt': case 'FunctionCallOutput': return [hidden(String(item.type))];
    default: return work([toolUse(id || `item-${String(item.type)}`, String(item.type ?? 'item'), item), toolResult(id || `item-${String(item.type)}`, '', false)]);
  }
}

/** A generated image: the prompt the model gave, the image (base64 PNG or a data URL) and where Codex saved it. */
function imageGenerationDrafts(id: string, prompt: string | undefined, result: unknown, saved: string | undefined): Draft[] {
  const raw = text(result) ?? '', block = raw.startsWith('data:') ? imageBlock(raw) : raw ? { type: 'image', source: { type: 'base64', media_type: 'image/png', data: raw } } : undefined;
  const content = [...(block ? [block] : []), ...(saved ? [{ type: 'text', text: saved }] : [])];
  return [toolUse(id || 'image-generation', 'ImageGeneration', { prompt: prompt ?? '' }), toolResult(id || 'image-generation', content.length ? content : '', !block && !saved)];
}
/** An Extension item (ext/items): a wait (clock.sleep), a web search or a generated image. */
function extensionDrafts(item: JsonRecord, payload: JsonRecord, topology?: CodexTopology): Draft[] {
  const id = text(item.id) ?? '';
  if (item.kind === 'web.search') return webSearchDrafts(item);
  if (item.kind === 'image_gen.generation') return imageGenerationDrafts(id, text(item.revisedPrompt) ?? text(item.revised_prompt), item.result, text(item.savedPath) ?? text(item.saved_path));
  if (item.kind === 'clock.sleep') {
    const asked = count(item.durationMs), started = count(payload.started_at_ms), ended = count(payload.completed_at_ms);
    const slept = started !== undefined && ended !== undefined ? ended - started : asked;
    const result = toolResult(id, slept === undefined ? '' : `Slept ${(slept / 1000).toFixed(1)} s`, false);
    // Its call showed it as a wait since it started (responseDrafts): the result only.
    if (topology?.turn?.sleeps.delete(id)) return [result];
    return [toolUse(id, 'Sleep', { duration_ms: asked ?? 0 }), result];
  }
  return [toolUse(id || 'extension', String(item.kind ?? 'Extension'), item), toolResult(id || 'extension', '', false)];
}

// Calls that show through the item they make (CommandExecution, FileChange, ImageView, Extension clock.sleep, an async
// question's or message's AgentMessage, McpToolCall), or are code mode's own plumbing (`wait` for a running cell, tool_search).
const THROUGH_ITEMS = new Set(['exec_command', 'write_stdin', 'apply_patch', 'view_image', 'shell', 'shell_command', 'local_shell', 'container.exec',
  'sleep', 'request_user_input_async', 'send_message_to_user_async', 'wait', 'tool_search', 'get_goal', 'create_goal', 'update_goal']);
/** How a function_call or custom_tool_call line shows (research/storage.md §2.7, features.md §0). */
export function callShape(payload: JsonRecord): CallShape {
  const name = text(payload.name) ?? 'tool', namespace = text(payload.namespace);
  if (payload.type === 'custom_tool_call') {
    // A cell whose script calls tools shows as the items they make; a script that calls none is its own card.
    if (name === 'exec') return { name, shown: !/\btools\s*\.\s*[A-Za-z_$]/.test(text(payload.input) ?? '') };
    return { name, shown: name !== 'apply_patch' };
  }
  const parsed = json(text(payload.arguments)), args = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as JsonRecord : undefined;
  const mcp = name.startsWith('mcp__') || !!namespace?.startsWith('mcp__');
  return { name, ...(namespace && { namespace }), shown: !mcp && !THROUGH_ITEMS.has(name), ...(args && { args }) };
}
const statusOf: Record<string, string> = { pending: 'pending', in_progress: 'in_progress', completed: 'completed' };
/** A shown call under the name Lectern draws it with (Agent, SendMessage, TodoWrite, AskUserQuestion), else its own. */
export function callDrafts(payload: JsonRecord, shape: CallShape): Draft[] {
  const id = text(payload.call_id) ?? text(payload.id) ?? 'call', args = shape.args ?? {};
  const arg = (key: string) => text(args[key]);
  if (payload.type === 'custom_tool_call') return [toolUse(id, shape.name, shape.name === 'exec' ? { code: text(payload.input) ?? '' } : { input: text(payload.input) ?? '' })];
  switch (shape.name) {
    case 'spawn_agent': {
      const task = arg('task_name') ?? arg('agent_type') ?? '', message = arg('message') ?? list(args.items).map(entry => text(object(entry).text) ?? '').join('\n');
      return [toolUse(id, 'Agent', { description: task, subagent_type: arg('agent_type') ?? 'default',
        prompt: !message || looksEncrypted(message) ? t('codexTranscript.encryptedTask', { name: task || '—' }) : message,
        run_in_background: true, ...(arg('model') && { model: arg('model') }), ...(arg('reasoning_effort') && { effort: arg('reasoning_effort') }) })];
    }
    case 'send_message': case 'followup_task': case 'send_input': {
      const message = arg('message') ?? '';
      return [toolUse(id, 'SendMessage', { to: arg('target') ?? arg('id') ?? list(args.targets).join(', '), message: looksEncrypted(message) ? t('codexTranscript.encryptedMessage') : message,
        ...(shape.name !== 'send_message' && { kind: shape.name }) })];
    }
    case 'update_plan':
      return [toolUse(id, 'TodoWrite', { todos: list(args.plan).map(object).flatMap(step => typeof step.step === 'string' && statusOf[String(step.status)]
        ? [{ content: step.step, status: statusOf[String(step.status)], activeForm: step.step }] : []), ...(arg('explanation') && { explanation: arg('explanation') }) })];
    case 'request_user_input':
      return [toolUse(id, 'AskUserQuestion', { questions: list(args.questions).map(object).map(question => ({ question: text(question.question) ?? '', header: text(question.header) ?? '',
        multiSelect: false, options: list(question.options).map(object).map(option => ({ label: text(option.label) ?? '', description: text(option.description) ?? '' })) })) })];
    default:
      return [toolUse(id, shape.namespace ? `${shape.namespace}.${shape.name}` : shape.name, shape.args ?? { arguments: text(payload.arguments) ?? '' })];
  }
}

/** Codex's note to the model of a user's /goal (`<codex_internal_context source="user_goal">`). */
function goalUserEvent(content: unknown[]): 'clear' | 'set' | 'resume' | undefined {
  for (const part of content.map(object)) {
    const raw = text(part.text) ?? '';
    if (!/^<codex_internal_context source="user_goal">/u.test(raw)) continue;
    if (/User cleared the goal\./u.test(raw)) return 'clear';
    if (/User set the goal:/u.test(raw)) return 'set';
    if (/User set goal status:\s*"active"\./u.test(raw)) return 'resume';
  }
}
const goalStatus = (status: JsonRecord): Draft => ({ type: 'attachment', attachment: { type: 'goal_status', ...status } });
/** A goal as Claude Code's goal records (core/goal-records.ts): set, resumed, met, paused/stalled/usage-limited, or failed. */
function goalDrafts(goal: JsonRecord, topology: CodexTopology, fresh: boolean, command = false, reason?: string): Draft[] {
  const event = topology.pendingGoalUserEvent;
  topology.pendingGoalUserEvent = undefined;
  const condition = text(goal.objective) ?? '', status = text(goal.status), turn = topology.turn;
  if (!condition) return [hidden('goal')];
  const seconds = count(goal.timeUsedSeconds), tokens = count(goal.tokensUsed);
  const metrics = { ...(seconds !== undefined && { durationMs: seconds * 1000 }), ...(tokens !== undefined && { tokens }) };
  // Set by the user between turns (/goal): Claude Code's command, the turns working toward it its turn, and its echo
  // ("Goal set: …", which Lectern reads as the set record; the command first: a page can start at it).
  if (status === 'active') {
    const resumed = event === 'resume' || (event !== 'set' && topology.goal?.objective === condition && topology.goal.status !== 'active');
    topology.goal = { objective: condition, status: 'active' };
    if (resumed) return [{ type: 'system', subtype: 'informational', content: `Goal resumed · ${firstLine(condition)}` }];
    return !(event === 'set' || fresh) ? [hidden('goal-active')] : command && (!turn || turn.ended) ? [
      { type: 'user', message: { role: 'user', content: `<command-name>/goal</command-name>\n<command-message>goal</command-message>\n<command-args>${condition}</command-args>` } },
      { type: 'user', message: { role: 'user', content: `<local-command-stdout>Goal set: ${condition}</local-command-stdout>` } }]
      : [goalStatus({ met: false, sentinel: true, condition })];
  }
  if (status === 'complete') {
    topology.goal = { objective: condition, status: 'complete' };
    if (turn?.goalMet) return [hidden('goal-met')];
    if (turn) turn.goalMet = true;
    return [goalStatus({ met: true, condition, ...metrics })];
  }
  if (status === 'paused' || status === 'blocked' || status === 'usage_limited') {
    if (topology.goal?.objective === condition && topology.goal.status === status) return [hidden(`goal-${status}`)];
    topology.goal = { objective: condition, status };
    const detail = status === 'paused' ? firstLine(condition)
      : status === 'blocked' ? (reason ? `stalled: ${firstLine(reason)}` : `stalled · ${firstLine(condition)}`)
      : `usage limit reached · ${firstLine(condition)}`;
    return [{ type: 'system', subtype: 'informational', content: `Goal paused · ${detail}` }];
  }
  if (!status) return [hidden('goal')];
  if (topology.goal?.objective === condition && topology.goal.status === status) return [hidden(`goal-${status}`)];
  topology.goal = { objective: condition, status };
  return [goalStatus({ met: false, failed: true, condition, reason: status, ...metrics })];
}

/** A tool output line: the result of a shown call; images of one that shows through its item (view_image, a cell). */
function outputDrafts(payload: JsonRecord, topology: CodexTopology): Draft[] {
  const id = text(payload.call_id) ?? '', output = payload.output, turn = topology.turn;
  // The goal a continuation turn works toward (named, with no call of its own): the turn the /goal started goes on.
  if (payload.name === 'goal_objective') return [hidden('goal-objective')];
  const shape = turn?.calls.get(id);
  turn?.calls.delete(id);
  const images = outputImages(output), body = outputText(output);
  const pictures = (): Draft[] => images.length ? [{ type: 'assistant', agyStep: 'process', message: { content: images, stop_reason: null } }] : [hidden('output')];
  if (!shape) return pictures();
  if (shape.name === 'update_goal' || shape.name === 'create_goal') {
    const goal = object(object(json(body)).goal);
    return goal.objective ? goalDrafts(goal, topology, shape.name === 'create_goal', false, text(shape.args?.reason)) : [hidden('goal')];
  }
  // A wait whose item did not come (extensionDrafts takes it when it does): the output says how it ended.
  if (turn?.sleeps.delete(id)) return [toolResult(id, body, false)];
  // Commands its call showed that have no item yet: still running in the background, or never run (settleCommands).
  const settled = settleCommands(topology, id, rawText(output));
  if (settled) {
    const drafts = settled.length ? [...settled, ...images.length ? pictures() : []] : pictures();
    if (turn?.commands.some(entry => entry.call === id && entry.unnamed !== undefined)) remember(topology, `result:${id}`, drafts);
    return drafts;
  }
  // A command still running when exec_command returned (function tools; Codex's item comes when it ends): Claude Code's
  // background Bash, its end the task notification for the same id (lateCommand).
  const running = shape.name === 'exec_command' && /^Process running with session ID (\d+)$/m.exec(body)?.[1];
  if (running) turn?.sessions.add(running);
  if (running && typeof shape.args?.cmd === 'string') return [toolUse(id, 'Bash', { command: shape.args.cmd, run_in_background: true }), toolResult(id, body, false, { backgroundTaskId: running })];
  if (!shape.shown) return pictures();
  if (shape.name === 'spawn_agent') {
    const reply = object(json(body));
    if (typeof reply.task_name === 'string') return [hidden('spawned')]; // its result is the SubAgentActivity item before it
    if (typeof reply.agent_id === 'string') {
      const nickname = text(reply.nickname);
      if (nickname) topology.revise(id, drafts => { drafts[0] = toolUse(id, 'Agent', { ...object(object(list(object(drafts[0].message).content)[0]).input), description: nickname }); });
      return [toolResult(id, body, false, { agentId: reply.agent_id, status: 'async_launched', isAsync: true, ...(nickname && { agentNickname: nickname }) })];
    }
    return [toolResult(id, body, true)];
  }
  if (shape.name === 'request_user_input') return [answeredQuestions(id, shape, body)];
  return [toolResult(id, images.length ? [...(body ? [{ type: 'text', text: body }] : []), ...images] : body, false)];
}

/** A tool output's whole text, its head included (outputText leaves code mode's "Script completed / Wall time" out). */
const rawText = (output: unknown) => typeof output === 'string' ? output
  : list(output).flatMap(item => object(item).type === 'input_text' && typeof object(item).text === 'string' ? [object(item).text as string] : []).join('');
/** The call `call` returned (`output`: its text) with commands it showed still running (no item yet): each goes on in
 * the background when the output names its session (in order), or the call was stopped (Esc does not end its
 * commands), or ran past the command's yield; one in a cell that yielded runs on in it; otherwise it never ran
 * (a branch the script did not take). `ending`: its turn ended first (they run on). Undefined: the call showed no
 * command waiting for this. */
function settleCommands(topology: CodexTopology, call: string, output: string, ending = false): Draft[] | undefined {
  const turn = topology.turn, waiting = turn?.commands.filter(entry => entry.call === call && entry.state === 'running');
  if (!turn || !waiting?.length) return;
  if (yieldedCell(output) && !ending) return [];
  const sessions = sessionIdsOf(output), stopped = ending || abortedCell(output), wall = wallTimeMs(output);
  for (const session of sessions) turn.sessions.add(session);
  const drafts: Draft[] = [];
  for (const entry of waiting) {
    const session = sessions.shift();
    if (session || stopped || wall !== undefined && wall >= entry.yieldMs - 100) {
      entry.state = 'background';
      // Named later by Codex's command_sessions note in this turn (bindSession), if one comes.
      if (!session && !ending) entry.unnamed = drafts.length;
      topology.revise(entry.call, lines => { lines[entry.index] = toolUse(entry.id, 'Bash', { command: entry.command, run_in_background: true }); });
      drafts.push(toolResult(entry.id, session ? `Process running with session ID ${session}` : t('codexTranscript.runningInBackground'), false,
        session ? { backgroundTaskId: session } : { isAsync: true }));
    } else {
      turn.commands.splice(turn.commands.indexOf(entry), 1);
      drafts.push(toolResult(entry.id, t('codexTranscript.commandNotRun'), false));
    }
  }
  return drafts;
}

/** Codex's command_sessions note (activity.ts commandSessions) in the turn: the session ids it names that the turn did not
 * know yet. When there is one, and one command of the turn went to the background without its id (its cell did not print
 * exec_command's result), that is its id: its result again with it, as a printed one's (Claude Code's backgroundTaskId,
 * which the task column reads it by while it runs). Session ids are random (unified_exec process_manager.rs): two of either
 * and none is named. Only this turn's lines decide it, so a read from any turn's start decides it the same. */
function bindSession(topology: CodexTopology, note: string) {
  const turn = topology.turn, named = commandSessions(note);
  if (!turn || !named) return;
  const fresh = [...named.running, ...named.exited].filter(id => !turn.sessions.has(id));
  for (const id of [...named.running, ...named.exited]) turn.sessions.add(id);
  const unnamed = turn.commands.filter(entry => entry.state === 'background' && entry.unnamed !== undefined);
  if (fresh.length !== 1 || unnamed.length !== 1) return;
  const [entry] = unnamed, index = entry.unnamed!, session = fresh[0];
  entry.unnamed = undefined;
  topology.revise(`result:${entry.call}`, drafts => { drafts[index] = toolResult(entry.id, `Process running with session ID ${session}`, false, { backgroundTaskId: session }); });
}

/** The turn ends with commands its calls showed still running (no output came for their call): they run on in the
 * background (a stopped turn's commands go on; settleCommands). */
function endCommands(topology: CodexTopology): Draft[] {
  const calls = new Set(topology.turn?.commands.filter(entry => entry.state === 'running').map(entry => entry.call));
  return [...calls].flatMap(call => settleCommands(topology, call, '', true) ?? []);
}

/** request_user_input's answers ({"answers":{<id>:{"answers":["Blue","user_note: …"]}}}) as Claude Code's answered
 * AskUserQuestion result (toolUseResult questions / answers / annotations: Lectern's answered-question card). */
function answeredQuestions(id: string, shape: CallShape, body: string): Draft {
  const asked = list(shape.args?.questions).map(object), answers = object(object(json(body)).answers);
  const questions = asked.map(question => ({ question: text(question.question) ?? '', header: text(question.header) ?? '', multiSelect: false,
    options: list(question.options).map(object).map(option => ({ label: text(option.label) ?? '', description: text(option.description) ?? '' })) }));
  const picked: Record<string, string> = {}, notes: Record<string, { notes: string }> = {};
  asked.forEach((question, index) => {
    const values = list(object(answers[text(question.id) ?? '']).answers).filter((value): value is string => typeof value === 'string');
    const said = values.filter(value => !value.startsWith('user_note: ')), note = values.find(value => value.startsWith('user_note: '))?.slice(11);
    const key = questions[index].question;
    if (said.length) picked[key] = said.join(', ');
    if (note) notes[key] = { notes: note };
  });
  const summary = Object.entries(picked).map(([question, answer]) => `"${question}"="${answer}"`).join(', ');
  const content = summary ? `User has answered your questions: ${summary}. You can now continue with the user's answers in mind.` : body;
  return toolResult(id, content, false, { questions, answers: picked, ...(Object.keys(notes).length > 0 && { annotations: notes }) });
}

/** What a token_count line says (research/storage.md §7.3–7.4): the caller's context ring and quota. */
export function tokenSample(payload: JsonRecord, at: string | undefined, record: string): CodexTokenSample {
  const info = object(payload.info), last = object(info.last_token_usage), total = object(info.total_token_usage);
  const usage = (value: JsonRecord): CodexUsage | undefined => count(value.total_tokens) === undefined ? undefined : { input: count(value.input_tokens) ?? 0,
    cached: count(value.cached_input_tokens) ?? 0, output: count(value.output_tokens) ?? 0, reasoning: count(value.reasoning_output_tokens) ?? 0, total: count(value.total_tokens)! };
  const lastUsage = usage(last), rateLimits = payload.rate_limits && typeof payload.rate_limits === 'object' ? payload.rate_limits as JsonRecord : undefined;
  return { record, ...(at && { at }), ...(lastUsage && { contextTokens: lastUsage.total, lastUsage }), ...(count(info.model_context_window) !== undefined && { windowTokens: count(info.model_context_window) }),
    ...(count(total.total_tokens) !== undefined && { totalTokens: count(total.total_tokens) }), ...(rateLimits && { rateLimits }) };
}

/** A message from another agent (response_item agent_message: "Message Type: …\nTask name: …\nSender: …\nPayload:\n<body>").
 * In a subagent's own conversation one to it is its task (Claude Code's coordinator message); in the parent's, a subagent's
 * answer or message is a peer message from it. A body only in encrypted_content (a real model's) shows the task's name. */
function agentMessageDrafts(payload: JsonRecord, context: CodexTranslateContext, topology: CodexTopology): Draft[] {
  const author = text(payload.author) ?? '', recipient = text(payload.recipient), parts = list(payload.content).map(object);
  const head = parts.filter(part => part.type === 'input_text').map(part => text(part.text) ?? '').join('');
  const task = /^Task name: (.*)$/m.exec(head)?.[1]?.trim(), kind = /^Message Type: (\S+)/m.exec(head)?.[1];
  const sealed = parts.filter(part => part.type === 'encrypted_content').map(part => text(part.encrypted_content) ?? '').join('\n');
  const said = (/\nPayload:\n([\s\S]*)$/.exec(head)?.[1] ?? (/^Message Type:/.test(head) ? '' : head)).trim();
  const body = said || (sealed && !looksEncrypted(sealed.trim()) ? sealed.trim() : '');
  const own = context.agentPath ?? '/root';
  if (author === own) return [hidden('own-agent-message')];
  // A subagent's answer (its final message, given to the agent that launched it): the task notification of its end, in
  // place of the end read in this turn (the parent waited for it), else a notice of its own after it.
  if (kind === 'FINAL_ANSWER' && author) {
    const ended = topology.turn?.lines.get(`agent:${author}`);
    if (ended) {
      const thread = /<task-id>([^<]*)<\/task-id>/.exec(JSON.stringify(ended.drafts[0]))?.[1] ?? '';
      topology.revise(`agent:${author}`, drafts => { drafts[0] = agentEnd(thread, 'completed', `Agent "${author}" completed`, body || undefined); });
      topology.turn!.lines.delete(`agent:${author}`);
      return [hidden('agent-answer')];
    }
    // In a later turn (it ended while the parent ran on, or after its turn): its thread from the listing, else from its
    // spawn read before (the listing can come after this line: the answer then had no card, by chance of timing).
    const thread = context.agentThread?.(author, topology.at?.timestamp) || topology.agents.get(author) || '';
    return [agentEnd(thread, 'completed', `Agent "${author}" finished`, body || t('codexTranscript.encryptedMessage'))];
  }
  if (context.agentId && (!recipient || recipient === own)) {
    const shown = body || t(kind === 'NEW_TASK' ? 'codexTranscript.encryptedTask' : 'codexTranscript.encryptedMessage', { name: task || own });
    return [{ type: 'user', origin: { kind: 'coordinator' }, isMeta: true, message: { role: 'user', content: shown } }];
  }
  return [{ type: 'user', origin: { kind: 'peer', name: author, senderTaskId: author }, message: { role: 'user', content: body || t('codexTranscript.encryptedMessage') } }];
}

/** An event_msg line's records (research/storage.md §2.4: what a paginated rollout keeps). */
function eventDrafts(payload: JsonRecord, context: CodexTranslateContext, topology: CodexTopology, record: string, at?: string): Draft[] {
  const turnId = text(payload.turn_id), turn = topology.turn, mine = !!turn && (!turn.id || turn.id === turnId);
  switch (payload.type) {
    case 'task_started': case 'turn_started': {
      const attribution = payload.turn_attribution && typeof payload.turn_attribution === 'object' ? object(payload.turn_attribution) : undefined;
      if (turnId) topology.start(turnId, attribution ? (text(attribution.turn_trigger) ?? null) : undefined, !!attribution);
      return [hidden('task_started')];
    }
    case 'task_complete': case 'turn_complete': {
      const left = mine ? endCommands(topology) : [];
      if (mine) turn!.ended = true;
      const error = object(payload.error), message = text(error.message);
      const failed: Draft[] = message ? [{ type: 'assistant', isApiErrorMessage: true, message: { model: '<synthetic>', stop_reason: 'stop_sequence', content: [{ type: 'text', text: `API Error: ${message}` }] } }] : [];
      // The turn's end and how long it took (Claude Code's turn_duration): a turn that showed something; not a /compact or `!` of its own.
      const ends = !context.agentId && (!mine || turn!.replied || turn!.prompted || !!message);
      // Codex times the whole turn; after a steer the reply shown under it is what came since (its own prompt's).
      const whole = count(payload.duration_ms), since = mine && turn!.steeredAt && turn!.startedAt ? Date.parse(turn!.steeredAt) - Date.parse(turn!.startedAt) : NaN;
      const duration = whole !== undefined && Number.isFinite(since) && since > 0 ? Math.max(0, whole - since) : whole;
      return [...left, ...failed, ...(ends ? [{ type: 'system', subtype: 'turn_duration', ...(duration !== undefined && { durationMs: duration }) }] : []),
        ...(left.length || failed.length || ends ? [] : [hidden('task_complete')])];
    }
    case 'turn_aborted': {
      const left = mine ? endCommands(topology) : [];
      if (mine) turn!.ended = true;
      return [...left, { type: 'user', message: { role: 'user', content: [{ type: 'text', text: '[Request interrupted by user]' }] } }];
    }
    case 'item_completed': return itemDrafts(payload, topology);
    case 'token_count': {
      const sample = tokenSample(payload, at, record);
      if (turn && sample.contextTokens) turn.context = sample.contextTokens;
      if (turn?.compacted && sample.contextTokens && sample.lastUsage?.input === 0) turn.postCompact = sample.contextTokens;
      context.tokens?.(sample);
      return [hidden('token_count')];
    }
    case 'thread_goal_updated': {
      const goal = object(payload.goal);
      return goalDrafts(goal, topology, count(goal.tokensUsed) === 0 && count(goal.timeUsedSeconds) === 0, true);
    }
    default: return [hidden(String(payload.type ?? 'event'))];
  }
}

/** A response_item line (the model's view): only what the items lack (research/storage.md §8.1). */
function responseDrafts(payload: JsonRecord, metadata: JsonRecord | undefined, context: CodexTranslateContext, topology: CodexTopology): Draft[] {
  const turn = topology.turn;
  switch (payload.type) {
    case 'message': {
      // A prompt's images are bytes only here (the item after it names their files).
      if (payload.role === 'user' && turn) { const images = list(payload.content).map(object).filter(part => part.type === 'input_image').map(part => text(part.image_url) ?? ''); if (images.length) turn.images = images; }
      // A subagent's end as Codex tells its parent with function tools (multi_agent_v1): its notification.
      if (payload.role === 'user') { const ended = subagentNotification(list(payload.content).map(object).map(part => text(part.text) ?? '').join('')); if (ended) return [ended]; }
      // Codex's note of its background terminals: names the one command this turn left running unnamed (bindSession).
      if (payload.role === 'developer' && turn) bindSession(topology, list(payload.content).map(object).map(part => text(part.text) ?? '').join(''));
      // The compaction request's answer: the context before it is the last count read.
      if (payload.role === 'assistant' && metadata?.compaction_output === true && turn) turn.preCompact = turn.context;
      // /goal set, resume, and clear write Codex's user_goal context notes before thread_goal_updated (clear writes only this note).
      if (payload.role === 'user') {
        const goalEvent = goalUserEvent(list(payload.content));
        if (goalEvent === 'set' || goalEvent === 'resume') { topology.pendingGoalUserEvent = goalEvent; return [hidden(`goal-user-${goalEvent}`)]; }
        if (goalEvent === 'clear') {
          const prev = topology.goal;
          topology.goal = undefined;
          if (prev && (prev.status === 'complete' || prev.status === 'budget_limited')) return [hidden('goal-cleared-after-end')];
          return [goalStatus({ met: true, sentinel: true, condition: prev?.objective ?? '' })];
        }
      }
      return [hidden(`message:${String(payload.role)}`)];
    }
    case 'compaction': case 'context_compaction': if (turn) turn.preCompact ??= turn.context; return [hidden(String(payload.type))];
    case 'function_call': case 'custom_tool_call': {
      const shape = callShape(payload), id = text(payload.call_id);
      if (turn && id) { turn.calls.set(id, shape); while (turn.calls.size > 256) turn.calls.delete(turn.calls.keys().next().value!); }
      // Commands and waits show from their call on, running until their item comes (activity.ts).
      if (turn && id && payload.type === 'custom_tool_call' && shape.name === 'exec' && !shape.shown) {
        const cards = commandCards(topology, id, cellCommands(text(payload.input) ?? ''), true);
        if (cards.length) return cards;
      }
      if (turn && id && shape.name === 'exec_command' && typeof shape.args?.cmd === 'string' && shape.args.cmd) {
        const asked = count(shape.args.yield_time_ms);
        const cards = commandCards(topology, id, [{ command: shape.args.cmd, yieldMs: asked || DEFAULT_YIELD_MS }], false);
        if (cards.length) return cards;
      }
      if (turn && id && shape.name === 'sleep' && (shape.namespace === 'clock' || !shape.namespace)) {
        turn.sleeps.add(id);
        turn.replied = true;
        return [toolUse(id, 'Sleep', { duration_ms: count(shape.args?.duration_ms) ?? 0 })];
      }
      if (!shape.shown) return [hidden(`call:${shape.name}`)];
      if (turn) turn.replied = true;
      const drafts = callDrafts(payload, shape);
      // Function tools' subagent is named in the call's output (its nickname): its card then says it.
      if (id && shape.name === 'spawn_agent' && !shape.args?.task_name) remember(topology, id, drafts);
      return drafts;
    }
    case 'function_call_output': case 'custom_tool_call_output': return outputDrafts(payload, topology);
    case 'agent_message': return agentMessageDrafts(payload, context, topology);
    default: return [hidden(String(payload.type ?? 'response_item'))];
  }
}

/** A compacted line: the summary the model goes on from (empty from OpenAI's remote compaction), what started it and the
 * compaction request's own usage; its ContextCompaction item after it is where the boundary goes. */
function compactedState(payload: JsonRecord, topology: CodexTopology) {
  const turn = topology.turn;
  if (!turn) return;
  const record = object(payload.latest_token_usage_record), used = object(record.usage);
  const own = !payload.compaction_response_id || record.response_id === payload.compaction_response_id;
  const usage = own && count(used.input_tokens) !== undefined && count(used.output_tokens) !== undefined
    ? { inputTokens: used.input_tokens, outputTokens: used.output_tokens, ...(count(used.cached_input_tokens) !== undefined && { cacheReadTokens: used.cached_input_tokens }) } : undefined;
  turn.compacted = { message: text(payload.message) ?? '', ...(usage && { usage }) };
}

/** A rollout line's envelope, or (a line that does not parse: never seen, but the chain must not break) its ordinal alone. */
export function parseLine(line: CodexLine, rollout: string): Line | undefined {
  let value: JsonRecord | undefined;
  try { value = object(JSON.parse(line.text)); } catch { value = undefined; }
  const ordinal = value ? count(value.ordinal) : Number(/^\{"timestamp":"[^"]*","ordinal":(\d{1,12}),/.exec(line.text.slice(0, 120))?.[1] ?? NaN);
  if (ordinal === undefined || !Number.isSafeInteger(ordinal)) return;
  if (!value) return { rollout, ordinal, type: 'unreadable', payload: {}, offset: line.offset };
  return { rollout, ordinal, timestamp: text(value.timestamp), type: text(value.type) ?? '', payload: object(value.payload),
    ...(typeof value.metadata === 'object' && value.metadata !== null && { metadata: object(value.metadata) }), offset: line.offset };
}

/** One rollout line as Claude-shaped records (none before a subagent's own history starts). */
export function translateLine(line: Line, context: CodexTranslateContext, topology: CodexTopology): JsonRecord[] {
  if (context.historyStart !== undefined && line.ordinal < context.historyStart) return [];
  const { payload } = line, record = recordId(line.rollout, line.ordinal), turn = topology.turn;
  topology.at = { ordinal: line.ordinal, ...(line.timestamp && { timestamp: line.timestamp }) };
  if (line.type === 'event_msg' && payload.type === 'item_completed') {
    // A later snapshot of an item (same turn and id) replaces the records of the first, where it was.
    const key = `${text(payload.turn_id) ?? ''}\u0000${text(object(payload.item).id) ?? ''}`, first = turn?.items.get(key);
    if (first !== undefined && first !== line.ordinal) {
      const again = itemDrafts(payload, topology);
      return [...emit(again, { ...line, ordinal: first }, context, topology), ...emit([hidden('item-snapshot')], line, context, topology)];
    }
    if (turn && object(payload.item).id !== undefined) turn.items.set(key, line.ordinal);
  }
  let drafts: Draft[];
  if (line.type === 'event_msg') drafts = eventDrafts(payload, context, topology, record, line.timestamp);
  else if (line.type === 'response_item') drafts = responseDrafts(payload, line.metadata, context, topology);
  else {
    if (line.type === 'turn_context' && turn) {
      const ctxTurn = text(payload.turn_id);
      if (ctxTurn && !turn.idLocked) { turn.id = ctxTurn; turn.idLocked = true; }
      if (ctxTurn === turn.id) turn.cwd = uriPath(payload.cwd) ?? turn.cwd;
    }
    if (line.type === 'compacted') compactedState(payload, topology);
    drafts = [hidden(line.type)];
  }
  // Earlier lines this one changed (a command's card now with its outcome, a subagent's end with its answer) go first,
  // under their own ids, so that whatever read had them gets them replaced.
  const revised = topology.revisions.flatMap(shown => emit(shown.drafts, { ...line, ordinal: shown.ordinal, timestamp: shown.timestamp }, context, topology));
  topology.revisions = [];
  return [...revised, ...emit(drafts, line, context, topology)];
}

/** Lines in file order (each complete, with its offset) as Claude-shaped records; `topology` carries the turn from the
 * lines before them (a fresh one for a read that starts at a turn or at the file's start). */
export function translateLines(lines: CodexLine[], context: CodexTranslateContext, topology = new CodexTopology()): JsonRecord[] {
  return lines.flatMap(raw => {
    if (!raw.text.trim()) return [];
    const line = parseLine(raw, context.rollout);
    return line ? translateLine(line, context, topology) : [];
  });
}

/** Where a read can start, one byte offset per output line: the file's start and the line after each turn's end
 * (task_complete, turn_aborted), where no turn is open (POSIX awk, LC_ALL=C: bytes; the envelope's keys come in a fixed
 * order, research/storage.md §2.1). What comes between two turns (a /goal set, a command that ended late) goes with the next. */
export const CODEX_TURN_STARTS_AWK = `BEGIN { print 0 }
{ o += length($0) + 1
  if (index($0, "\\"type\\":\\"event_msg\\",\\"payload\\":{\\"type\\":\\"task_complete\\"") || index($0, "\\"type\\":\\"event_msg\\",\\"payload\\":{\\"type\\":\\"turn_aborted\\"")) printf "%.0f\\n", o }`;
