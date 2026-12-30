import { sedEdit } from '../shared/sed-edit';
import { t, type MessageKey } from '../shared/i18n';
import { diffLines } from 'diff';
import type { ChatMessage, MessageAttachment, PeerMessage, ReplyNotice, ReplyPosition, ReplyProcess, ToolBlock } from '../shared/types';
import { artifactPath } from './artifact-paths';
import { liveShellDuration } from '../shared/activity';
import { sameValue } from './stable-messages';

export type LineChanges = { added: number; removed: number };
type Category = 'thought' | 'command' | 'read' | 'write' | 'agent' | 'listAgents' | 'sent' | 'received' | 'other';
export type ToolActivity = {
  kind: 'tool'; key: string; tool: ToolBlock; category: Category; verb: string;
  file?: string; subject?: string; changes?: LineChanges;
};
export type Activity = ToolActivity | { kind: 'peer'; key: string; peer: PeerMessage; category: 'received' };
/** `cwd`: the directory Claude Code was in when it wrote the text. */
export type ReplyPart = { kind: 'text'; key: string; text: string; cwd?: string; thought?: true } |
  { kind: 'image'; key: string; attachment: MessageAttachment } |
  { kind: 'notice'; key: string; notice: ReplyNotice } |
  { kind: 'question'; key: string; tool: ToolBlock } |
  /** Codex CLI's /review (its CodexReview call): a card of its own, its findings the reply's text after it. */
  { kind: 'review'; key: string; tool: ToolBlock } |
  { kind: 'activities'; key: string; offset: number | null; rows: Activity[] } |
  /** Antigravity CLI: the work before an answer (ChatMessage.processes), folded under one row. */
  { kind: 'process'; key: string; index: number; process: ReplyProcess; parts: ReplyPart[] };
type Edge = { kind: 'edge'; key: string; index: number; end: boolean };

/** An AskUserQuestion the user is done with (answered, cancelled, or chose to discuss it first):
 * shown in the reply as a card of its own, not folded among the tool rows. */
export function answeredQuestion(tool: ToolBlock) {
  if (tool.name !== 'AskUserQuestion' || tool.result === undefined) return false;
  const state = toolDisplayState(tool);
  return state === 'completed' || state === 'cancelled' || state === 'discussion';
}

// The verb is a message key, translated when the row is built.
const tools: Record<string, [Category, MessageKey]> = {
  Bash: ['command', 'chat.verbRun'], PowerShell: ['command', 'chat.verbRun'],
  Read: ['read', 'chat.verbRead'], NotebookRead: ['read', 'chat.verbRead'], Write: ['write', 'chat.verbWrite'],
  Edit: ['write', 'chat.verbEdit'], MultiEdit: ['write', 'chat.verbEdit'], NotebookEdit: ['write', 'chat.verbEdit'],
  Agent: ['agent', 'chat.verbAgent'], Task: ['agent', 'chat.verbAgent'], ListAgents: ['listAgents', 'chat.verbListAgents'],
  SendMessage: ['sent', 'chat.verbSend'], SubagentHandback: ['sent', 'chat.verbHandback'],
  mcp__ccd_session_mgmt__send_message: ['sent', 'chat.verbSessionMessage'],
  // Antigravity CLI's schedule tool (agy/transcript.ts): a timer or cron that prompts the agent.
  Schedule: ['other', 'chat.verbSchedule'],
  // Codex CLI's clock.sleep (codex/transcript.ts): the reply waits, how long its subject says.
  Sleep: ['other', 'chat.verbWait'],
};

// A requested replacement, a Write body, or stdout that resembles a diff is not
// evidence of changes applied to a file. Only count native successful results.
function appliedChanges(tool: ToolBlock): LineChanges | undefined {
  if (tool.isError || tool.result === undefined) return;
  let added = 0, removed = 0;
  if (tool.editPatch?.length) {
    for (const hunk of tool.editPatch) for (const line of hunk.lines) {
      if (line.startsWith('+')) added++;
      if (line.startsWith('-')) removed++;
    }
  } else if (tool.cellEdit) {
    const changes = diffLines(tool.cellEdit.before, tool.cellEdit.after, { timeout: 25 });
    if (!changes) return;
    for (const change of changes) {
      if (change.added) added += change.count;
      if (change.removed) removed += change.count;
    }
  } else return;
  return { added, removed };
}

export function activityExcerpt(value: string) {
  const text = value.replace(/\s+/g, ' ').trim();
  return text.length > 90 ? `${text.slice(0, 52)} … ${text.slice(-32)}` : text;
}

// Claude records these two user decisions as error results. Match only the
// fixed native receipts (the question/answer list after the discussion prefix varies).
const rejected = "The user doesn't want to proceed with this tool use. The tool use was rejected (eg. if it was a file edit, the new_string was NOT written to the file). ";
const askCancelled = rejected + 'STOP what you are doing and wait for the user to tell you how to proceed.';
const askClarified = rejected + `To tell you how to proceed, the user said:
The user wants to clarify these questions.
    This means they may have additional information, context or questions for you.
    Take their response into account and then reformulate the questions if appropriate.
    Start by asking them what they would like to clarify.

    Questions asked:
- `;

// Antigravity CLI's cancelled step: a question still open when the turn ended (agy/transcript.ts).
const agyCancelled = 'Step was canceled';

export function toolDisplayState(tool: ToolBlock) {
  if (tool.isError) {
    if (tool.name === 'AskUserQuestion') {
      if (tool.result === askCancelled || tool.result === agyCancelled) return 'cancelled';
      if (tool.result?.startsWith(askClarified)) return 'discussion';
    }
    return 'error';
  }
  return tool.result !== undefined ? 'completed' : tool.unfinished ?? 'pending';
}

/** Claude Code shows at least one second ("Thought for 1s"). */
export function thoughtDuration(durationMs: number | undefined) {
  if (durationMs === undefined) return '';
  const seconds = Math.max(1, Math.round(durationMs / 1000));
  return seconds >= 60 ? t('chat.minutesSeconds', { m: Math.floor(seconds / 60), s: seconds % 60 }) : t('chat.seconds', { s: seconds });
}

export function toolActivity(tool: ToolBlock): ToolActivity {
  if (tool.thought) return { kind: 'tool', key: `tool:${tool.id}`, tool, category: 'thought', verb: t('chat.verbThink'),
    subject: thoughtDuration(tool.thought.durationMs) || undefined };
  let [category, verb] = Object.hasOwn(tools, tool.name) ? [tools[tool.name][0], t(tools[tool.name][1])] : ['other' as const, tool.name];
  let input: Record<string, unknown> = {};
  try { input = JSON.parse(tool.input) ?? {}; } catch { /* Partial/legacy input stays available verbatim. */ }
  // An in-place sed is an edit: shown with its file and reconstructed changes.
  const sed = tool.name === 'Bash' && typeof input.command === 'string' ? sedEdit(input.command) : undefined;
  if (sed) [category, verb] = ['write', t('chat.verbEdit')];
  const value = (...keys: string[]) => {
    for (const key of keys) if (typeof input[key] === 'string' && input[key]) return input[key] as string;
  };
  const path = sed ? sed.files[0] : category === 'read' || category === 'write' || ['Grep', 'Glob', 'LS', 'LSP'].includes(tool.name)
    ? value('file_path', 'filePath', 'notebook_path', 'path') : undefined;
  const subject = sed ? (sed.files.length > 1 ? t('chat.sedFiles', { count: sed.files.length }) : 'sed') : category === 'command' ? value('command', 'description') : category === 'sent' ? value('to', 'recipient', 'session_id', 'summary') :
    category === 'agent' ? value('description', 'name', 'subagent_type') : tool.name === 'Schedule' ? value('prompt')
    : tool.name === 'Sleep' && typeof input.duration_ms === 'number' && input.duration_ms > 0 ? liveShellDuration(input.duration_ms) || undefined : undefined;
  return { kind: 'tool', key: `tool:${tool.id}`, tool, category, verb, file: path && artifactPath(path), subject,
    changes: category === 'write' ? appliedChanges(tool) : undefined };
}

/** Per-message cache of parsed ToolActivity rows across streaming updates. */
export interface ToolActivityCache {
  locale: string;
  entries: Map<string, { tool: ToolBlock; activity: ToolActivity }>;
}

export function sameToolBlock(a: ToolBlock, b: ToolBlock): boolean {
  if (a === b) return true;
  return a.id === b.id && a.name === b.name && a.input === b.input && a.result === b.result
    && a.isError === b.isError && a.textOffset === b.textOffset && a.cwd === b.cwd
    && a.resultCwd === b.resultCwd && a.unfinished === b.unfinished
    && !!a.thought === !!b.thought && a.thought?.durationMs === b.thought?.durationMs
    && sameValue(a.editPatch, b.editPatch) && sameValue(a.cellEdit, b.cellEdit) && sameValue(a.answers, b.answers);
}

/** Interleave using both recorded cursors: a delivery may sit between calls at the very same text offset. */
export function replyParts(message: Pick<ChatMessage, 'text' | 'tools' | 'peerMessages' | 'taskNotifications' | 'attachments' | 'cwds' | 'processes'>,
  compact: boolean, showThinkingAsText = false, toolCache?: ToolActivityCache): ReplyPart[] {
  const cachedToolActivity = (tool: ToolBlock): ToolActivity => {
    if (!toolCache) return toolActivity(tool);
    const hit = toolCache.entries.get(tool.id);
    if (hit && sameToolBlock(hit.tool, tool)) return hit.activity;
    const activity = toolActivity(tool);
    toolCache.entries.set(tool.id, { tool, activity });
    return activity;
  };
  const parts: (ReplyPart | Edge)[] = [];
  const cwds = message.cwds ?? [];
  let cursor = 0, nextTool = 0, textKey = 'start';
  function textUntil(end: number) {
    // Text written in another directory (after a `cd`, usually past a tool call) is a part of its own.
    for (let key = textKey; cursor < end; key = `cwd:${cursor}`) {
      const next = Math.min(end, cwds.find(item => item.textOffset > cursor)?.textOffset ?? end);
      let cwd: string | undefined;
      for (const item of cwds) if (item.textOffset <= cursor) cwd = item.cwd;
      parts.push({ kind: 'text', key, text: message.text.slice(cursor, next), ...(cwd && { cwd }) });
      cursor = next;
    }
  }
  function add(row: Activity, offset: number | null | undefined, fallback: number) {
    // Unknown historical positions must not imply adjacency. Orphan results
    // precede the loaded text; older recordings without offsets follow it.
    textUntil(Math.min(message.text.length, offset ?? fallback));
    const last = parts.at(-1);
    if (compact && offset != null && last?.kind === 'activities' && last.offset === offset) last.rows.push(row);
    else parts.push({ kind: 'activities', key: row.key, offset: offset ?? null, rows: [row] });
    textKey = `after:${row.key}`;
  }
  function toolsUntil(end: number, fallback: number) {
    while (nextTool < end && nextTool < message.tools.length) {
      const tool = message.tools[nextTool++];
      const position = tool.textOffset === null ? 0 : fallback;
      if (showThinkingAsText && tool.thought) {
        // Keep the original tool cursor so images, notices and peer messages stay in order.
        const text = tool.result?.trim();
        if (!text) continue;
        textUntil(Math.min(message.text.length, tool.textOffset ?? position));
        const key = `tool:${tool.id}`;
        parts.push({ kind: 'text', key, text, cwd: tool.cwd, thought: true });
        textKey = `after:${key}`;
      } else if (tool.name === 'CodexReview') {
        textUntil(Math.min(message.text.length, tool.textOffset ?? position));
        const key = `tool:${tool.id}`;
        parts.push({ kind: 'review', key, tool });
        textKey = `after:${key}`;
      } else if (answeredQuestion(tool)) {
        textUntil(Math.min(message.text.length, tool.textOffset ?? position));
        const key = `tool:${tool.id}`;
        parts.push({ kind: 'question', key, tool });
        textKey = `after:${key}`;
      } else add(cachedToolActivity(tool), tool.textOffset, position);
    }
  }
  const notices = message.taskNotifications ?? [];
  let nextNotice = 0;
  function noticesUntil(end: number) {
    while (nextNotice < end && nextNotice < notices.length) {
      const notice = notices[nextNotice++];
      const offset = Math.min(notice.textOffset ?? message.text.length, message.text.length);
      toolsUntil(notice.toolsBefore ?? message.tools.length, offset);
      textUntil(offset);
      const key = `notice:${notice.id}`;
      parts.push({ kind: 'notice', key, notice });
      textKey = `after:${key}`;
    }
  }
  const peers = message.peerMessages ?? [];
  let nextPeer = 0;
  function peersUntil(end: number) {
    while (nextPeer < end && nextPeer < peers.length) {
      const peer = peers[nextPeer++];
      noticesUntil(peer.notificationsBefore ?? 0);
      toolsUntil(peer.toolsBefore, peer.textOffset);
      add({ kind: 'peer', key: `peer:${JSON.stringify([peer.sender, peer.id])}`, category: 'received', peer }, peer.textOffset, peer.textOffset);
    }
  }
  // Where each process starts and ends (Antigravity CLI), in order.
  const edges = (message.processes ?? []).flatMap((process, index) => [{ at: process.from, index, end: false }, { at: process.to, index, end: true }]);
  let nextEdge = 0;
  function edgesUntil(position?: Partial<ReplyPosition>) {
    for (; nextEdge < edges.length; nextEdge++) {
      const { at, index, end } = edges[nextEdge];
      if (position && (at.toolsBefore > (position.toolsBefore ?? Infinity) || at.textOffset > (position.textOffset ?? Infinity)
        || at.notificationsBefore > (position.notificationsBefore ?? Infinity))) return;
      const offset = Math.min(at.textOffset, message.text.length);
      noticesUntil(at.notificationsBefore);
      toolsUntil(at.toolsBefore, offset);
      textUntil(offset);
      parts.push({ kind: 'edge', key: `process:${index}:${end ? 'end' : 'start'}`, index, end });
    }
  }
  for (const attachment of message.attachments ?? []) {
    if (!attachment.image) continue;
    const offset = Math.min(attachment.textOffset ?? message.text.length, message.text.length);
    if (edges.length) edgesUntil(attachment);
    peersUntil(attachment.peersBefore ?? peers.length);
    noticesUntil(attachment.notificationsBefore ?? 0);
    toolsUntil(attachment.toolsBefore ?? message.tools.length, offset);
    textUntil(offset);
    const key = `image:${attachment.id}`;
    parts.push({ kind: 'image', key, attachment });
    textKey = `after:${key}`;
  }
  edgesUntil();
  peersUntil(peers.length);
  noticesUntil(notices.length);
  toolsUntil(message.tools.length, message.text.length);
  textUntil(message.text.length);
  return edges.length ? foldProcesses(parts, message.processes!) : parts as ReplyPart[];
}

/** The parts between each process's edges, as that process. */
function foldProcesses(flat: (ReplyPart | Edge)[], processes: ReplyProcess[]): ReplyPart[] {
  const parts: ReplyPart[] = [];
  let fold: Extract<ReplyPart, { kind: 'process' }> | undefined;
  for (const part of flat) {
    if (part.kind !== 'edge') (fold?.parts ?? parts).push(part);
    else if (!part.end) parts.push(fold = { kind: 'process', key: `process:${part.index}`, index: part.index, process: processes[part.index], parts: [] });
    else fold = undefined;
  }
  // Nothing in it (no tool or text read for it): nothing to fold.
  return parts.filter(part => part.kind !== 'process' || part.parts.length);
}

/** Rejoin text split around tools, keeping inserted thoughts as separate paragraphs. */
export function replyMarkdown(parts: ReplyPart[]): string {
  const sections: string[] = [];
  let text = '';
  for (const part of parts) {
    if (part.kind !== 'text') continue;
    if (part.thought) {
      if (text.trim()) sections.push(text);
      sections.push(part.text);
      text = '';
    } else text += part.text;
  }
  if (!sections.length) return text;
  if (text.trim()) sections.push(text);
  return sections.map((section, index) => {
    if (index > 0) section = section.replace(/^\n+/, '');
    if (index < sections.length - 1) section = section.replace(/\n+$/, '');
    return section;
  }).join('\n\n');
}

/** Category order follows first appearance; repeated paths count once, never by basename alone. */
export function summarizeActivities(rows: Activity[]) {
  const categories = new Map<Category, Activity[]>();
  let failed = 0, pending = 0, interrupted = 0, incomplete = 0, missingChanges = false;
  let changes: LineChanges | undefined;
  for (const row of rows) {
    const list = categories.get(row.category);
    if (list) list.push(row); else categories.set(row.category, [row]);
    if (row.kind !== 'tool') continue;
    const state = toolDisplayState(row.tool);
    if (state === 'error') failed++;
    else if (state === 'pending') pending++;
    else if (state === 'interrupted') interrupted++;
    else if (state === 'incomplete') incomplete++;
    else if (row.category === 'write') {
      if (!row.changes) missingChanges = true;
      else {
        changes ??= { added: 0, removed: 0 };
        changes.added += row.changes.added;
        changes.removed += row.changes.removed;
      }
    }
  }
  const labels = Array.from(categories, ([category, items]) => {
    const n = items.length;
    switch (category) {
      case 'thought': {
        const known = items.flatMap(item => item.kind === 'tool' && item.tool.thought?.durationMs !== undefined ? [item.tool.thought.durationMs] : []);
        return known.length ? t('chat.thoughtFor', { duration: thoughtDuration(known.reduce((a, b) => a + b, 0)) }) : t('chat.verbThink');
      }
      case 'command': return t('chat.ranCommands', { count: n });
      case 'read': case 'write': {
        const paths = new Set<string>();
        for (const item of items) {
          // Without a known path or a successful result, count requests, not files affected.
          if (item.kind !== 'tool' || !item.file || item.tool.isError || item.tool.result === undefined) return t(category === 'read' ? 'chat.readTimes' : 'chat.editTimes', { count: n });
          paths.add(item.file);
        }
        return t(category === 'read' ? 'chat.readFiles' : 'chat.editFiles', { count: paths.size });
      }
      case 'agent': return t('chat.agentTimes', { count: n });
      case 'listAgents': return t('chat.listAgentTimes', { count: n });
      case 'sent': return t('chat.sentTimes', { count: n });
      case 'received': return t('chat.received', { count: n });
      case 'other': return t('chat.otherActions', { count: n });
    }
  });
  return { labels, failed, pending, interrupted, incomplete, changes, partialChanges: !!changes && missingChanges };
}

/** A process (Antigravity CLI, ReplyPart 'process') as its folded row tells it: the tools it called (thinking is no tool
 * call, nor is keeping agy's step list: update_steps, read as TodoWrite) and the questions it asked the user apart, the
 * categories and states of that activity (summarizeActivities), and how long it took, from its first step to the answer
 * (whole seconds as agy records them; absent when either is unknown). */
export function processSummary(part: Extract<ReplyPart, { kind: 'process' }>) {
  const rows: Activity[] = [];
  let tools = 0, questions = 0;
  const include = (row: Activity) => {
    if (row.kind === 'tool' && row.tool.name === 'TodoWrite') return;
    rows.push(row);
    if (row.kind !== 'tool' || row.category === 'thought') return;
    if (row.tool.name === 'AskUserQuestion') questions++;
    else tools++;
  };
  for (const inner of part.parts) {
    if (inner.kind === 'activities') for (const row of inner.rows) include(row);
    else if (inner.kind === 'question') include(toolActivity(inner.tool));
  }
  const start = Date.parse(part.process.startedAt ?? ''), end = Date.parse(part.process.answeredAt ?? '');
  return { ...summarizeActivities(rows), tools, questions,
    ...(Number.isFinite(start) && Number.isFinite(end) && end >= start && { durationMs: end - start }) };
}
