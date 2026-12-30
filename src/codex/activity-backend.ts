import type { JsonRecord } from '../core/jsonl';
import type { Transport } from '../backend/transport';
import { quoteShell as q } from '../backend/transport';
import type { SubagentRead } from '../backend';
import type { HistoryCursor, HistoryPage, LiveCursor } from '../backend/transcript-pages';
import type { TaskOutputRead, TaskOutputWindow } from '../backend/task-output-files';
import type { SubagentFile, SubagentListing, Workspace } from '../shared/types';
import { t } from '../shared/i18n';
import { diagnostic } from '../diagnostics';
import { completeLines, liveLines, emptyLine, type PartialLine } from '../agy/read';
import { AGY_PROCESS_AGE, agyProcessStart } from '../agy/discovery';
import { UUID, type CodexPane } from './discovery';
import { codexHeadScript, codexOlderScript, codexWindowScript, decodeCodexHead, decodeCodexOlder, decodeCodexWindow } from './read';
import { CodexTopology, rolloutIdOf, translateLines, type CodexTranslateContext } from './transcript';
import { rolloutOf, segmentContext } from './lineage';
import { codexSubagentFile, codexSubagentsScript, parseCodexStops, parseCodexSubagents, type CodexSubagentRow, type StopScan } from './subagents';
import { parsePsView, psEntry, textOutput, type PsEntry } from './terminals';
import { parseCodexScreen } from './screen';
import { stripTerminalEscapes } from '../core/screen';
import { codexBoxRefusal } from './send';
import { CodexKeyNotSent } from './dialog-keys';

/** What CodexBackend lends for the keys /ps takes: the session's pane checked, a capture, a guarded key command. */
export interface CodexPaneAccess {
  pane(workspace: Workspace, sessionId: string): Promise<CodexPane>;
  capture(workspace: Workspace, paneId: string, styles?: boolean): Promise<string>;
  keys(workspace: Workspace, pane: CodexPane, frame: string, span: { top: number; footer: number }, keys: string[], input?: string): Promise<string>;
}
/** A subagent's own conversation as read so far (readSubagent). `own`: where its own history starts in its file (the
 * parent's history copied in before it gives no records: transcript.ts historyStart). */
interface AgentRead { file: string; inode: string; offset: number; pending: PartialLine; context: CodexTranslateContext; topology: CodexTopology; own: number }

const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const unxml = (value: string) => value.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
/** /ps at most this often for one pane: each prints into Codex's own history. */
const PS_MS = 4000;
/** How much of a command's ended output, and how many, are kept a session. */
const OUTPUT_CHARS = 128 * 1024, OUTPUTS = 64;
const MAX_OLDER_PAGE = 16 * 1024 * 1024;

/**
 * Codex CLI's activity beyond the transcript (CodexBackend hands these here): the session process's start, its
 * subagents (subagents.ts) and their own conversations, and its commands' output for the task column (terminals.ts).
 */
export class CodexActivity {
  /** Each session's last subagent listing (its revision changes with what it lists). */
  private readonly listings = new Map<string, { fingerprint: string; revision: number; rows: CodexSubagentRow[] }>();
  /** Subagents a session's records say it started (their thread ids): readable before a listing names them. */
  private readonly launched = new Map<string, Set<string>>();
  /** When each session's Codex process started (ms, the target's clock), as its poll last read it. */
  private readonly starts = new Map<string, number>();
  /** Each session's commands by card (tool_use id) and by task (background terminal id), and ended ones' output. */
  private readonly commands = new Map<string, { cards: Map<string, string>; tasks: Map<string, string>; outputs: Map<string, string> }>();
  private readonly agentReads = new Map<string, AgentRead>();
  /** The last /ps listing read in each pane, and when /ps went to it. */
  private readonly ps = new Map<string, { at: number; entries?: PsEntry[] }>();
  /** Each session's read of its rollout for the subagents interrupt_agent stopped (subagents.ts stopsScript): how far, and
   * the times of each one's stops (kept across files: a rewind's file starts its own scan). */
  private readonly stopScans = new Map<string, { file: string; inode: string; size: number; stops: Map<string, Set<string>> }>();
  constructor(private readonly transport: Transport, private readonly access: CodexPaneAccess) {}

  /** The poll's part after the pane's capture (`$p` the pane, `$lectern_panes` the listing): its process's age, then
   * the subagent listing when asked (`file`: the conversation's rollout, where a scan without the database starts). */
  pollPart(thread: string | undefined, file: string | undefined, listing: boolean, key?: string): string {
    return `printf '\\0'
${AGY_PROCESS_AGE}
printf '\\0'
${listing && thread ? codexSubagentsScript([thread], file?.replace(/^.*\//, '').replace(/\.zst$/, ''), key ? this.stopScan(key, file) : undefined) : ':'}`;
  }
  /** Where the listing reads on in the session's rollout `file` for interrupt_agent's stops. */
  private stopScan(key: string, file: string | undefined): StopScan | undefined {
    if (!file) return;
    const scan = this.stopScans.get(key);
    return scan?.file === file ? { file, inode: scan.inode, from: scan.size } : { file, from: 0 };
  }
  /** What a listing's scan of `file` found (subagents.ts parseCodexStops). */
  private noteStops(key: string, file: string | undefined, text: string) {
    const found = file ? parseCodexStops(text) : undefined;
    if (!found || !file) return;
    const stops = this.stopScans.get(key)?.stops ?? new Map<string, Set<string>>();
    for (const { agent, at } of found.stops) stops.set(agent, (stops.get(agent) ?? new Set()).add(at));
    this.stopScans.delete(key);
    this.stopScans.set(key, { file, inode: found.inode, size: found.size, stops });
    while (this.stopScans.size > 128) this.stopScans.delete(this.stopScans.keys().next().value!);
  }
  /** The subagent the session's listing names by its path (`/root/<task>`, multi-agent v2) as of `at`: the newest made by
   * then (a task name used again names a later one). For its answer's notice in a later turn (transcript.ts). */
  agentThread(key: string, path: string, at?: string): string | undefined {
    const rows = this.listings.get(key)?.rows.filter(row => row.path === path) ?? [];
    return (at ? rows.find(row => !row.createdAt || row.createdAt <= at) : undefined)?.id ?? rows[0]?.id;
  }
  /** What the poll's part said: the process's start; the subagents when they were listed. */
  observe(key: string, part: string, live: boolean, thread: string | undefined, file?: string): { nativeStartedAt?: number; subagents?: SubagentListing } {
    const [age = '', listing] = part.split('\0');
    const started = live ? agyProcessStart(age) : undefined;
    if (started !== undefined) this.starts.set(key, started); else if (!live) this.starts.delete(key);
    // Not asked for: nothing there (a listing has a line at least), the last listing stands.
    if (!listing || !thread) return { ...(started !== undefined && { nativeStartedAt: started }) };
    this.noteStops(key, file, listing);
    return { ...(started !== undefined && { nativeStartedAt: started }), subagents: this.listing(key, parseCodexSubagents(listing, [thread]), live) };
  }
  private listing(key: string, rows: CodexSubagentRow[], live: boolean): SubagentListing {
    const stops = this.stopScans.get(key)?.stops;
    const files = rows.map(row => codexSubagentFile(row, { live, processStart: this.starts.get(key), stops: [...stops?.get(row.id) ?? []] }));
    const fingerprint = JSON.stringify(files), previous = this.listings.get(key);
    const revision = previous?.fingerprint === fingerprint ? previous.revision : (previous?.revision ?? 0) + 1;
    this.listings.set(key, { fingerprint, revision, rows });
    if (this.listings.size > 256) this.listings.delete(this.listings.keys().next().value!);
    return { revision, files };
  }
  /** The records a read of the session gave: the subagents they start, the commands they show, the ends of
   * background ones (their task notifications: transcript.ts lateCommand) with their output. */
  noteRecords(key: string, records: readonly JsonRecord[]) {
    let known = this.commands.get(key);
    for (const record of records) {
      const detail = record.toolUseResult as { agentId?: unknown; backgroundTaskId?: unknown; completedBackgroundTaskId?: unknown } | undefined;
      const content = (record.message as { content?: unknown } | undefined)?.content;
      if (typeof detail?.agentId === 'string' && UUID.test(detail.agentId)) {
        const ids = this.launched.get(key) ?? new Set<string>();
        this.launched.set(key, ids.add(detail.agentId.toLowerCase()));
      }
      for (const block of Array.isArray(content) ? content as JsonRecord[] : []) {
        const input = block.input as { command?: unknown } | undefined;
        if (block.type === 'tool_use' && block.name === 'Bash' && typeof block.id === 'string' && typeof input?.command === 'string') {
          known ??= this.session(key);
          known.cards.set(block.id, input.command);
        }
        if (block.type === 'tool_result' && typeof block.tool_use_id === 'string') {
          if (typeof detail?.backgroundTaskId === 'string' && known?.cards.has(block.tool_use_id))
            known.tasks.set(detail.backgroundTaskId, known.cards.get(block.tool_use_id)!);
          if (typeof detail?.completedBackgroundTaskId === 'string') {
            known ??= this.session(key);
            const output = typeof block.content === 'string' ? block.content : '';
            known.outputs.set(detail.completedBackgroundTaskId, output.trim().slice(-OUTPUT_CHARS));
            if (known.cards.has(block.tool_use_id)) known.tasks.set(detail.completedBackgroundTaskId, known.cards.get(block.tool_use_id)!);
            while (known.outputs.size > OUTPUTS) known.outputs.delete(known.outputs.keys().next().value!);
          }
        }
      }
      if (typeof content === 'string' && content.startsWith('<task-notification>') && content.includes('<summary>Background command ')) {
        const task = /<task-id>([^<]*)<\/task-id>/.exec(content)?.[1], card = /<tool-use-id>([^<]*)<\/tool-use-id>/.exec(content)?.[1];
        if (!task) continue;
        known ??= this.session(key);
        known.outputs.set(task, unxml(/<result>([\s\S]*?)<\/result>/.exec(content)?.[1] ?? '').slice(-OUTPUT_CHARS));
        if (card && known.cards.has(card)) known.tasks.set(task, known.cards.get(card)!);
        while (known.outputs.size > OUTPUTS) known.outputs.delete(known.outputs.keys().next().value!);
      }
    }
    if (known) for (const map of [known.cards, known.tasks]) while (map.size > 512) map.delete(map.keys().next().value!);
    if (this.launched.size > 256) this.launched.delete(this.launched.keys().next().value!);
  }
  private session(key: string) {
    let known = this.commands.get(key);
    if (!known) {
      this.commands.set(key, known = { cards: new Map(), tasks: new Map(), outputs: new Map() });
      if (this.commands.size > 128) this.commands.delete(this.commands.keys().next().value!);
    }
    return known;
  }
  forget(key: string) { this.listings.delete(key); this.starts.delete(key); for (const read of [...this.agentReads.keys()]) if (read.startsWith(`${key}:agent:`)) this.agentReads.delete(read); }

  /** The session's subagents (its thread's), newest first. */
  async listSubagents(workspace: Workspace, key: string, thread: string | undefined, file: string | undefined, live: boolean): Promise<SubagentFile[]> {
    if (!thread) return [];
    const { stdout } = await this.transport.run(workspace, codexSubagentsScript([thread], file?.replace(/^.*\//, ''), this.stopScan(key, file)), { tag: 'codex.subagents', maxBytes: 4 * 1024 * 1024 });
    this.noteStops(key, file, stdout.toString('utf8'));
    return this.listing(key, parseCodexSubagents(stdout.toString('utf8'), [thread]), live).files;
  }
  /** Subagents of several live conversations at once, for the sidebar: how many of each thread run now (their last turn
   * started, after the pane's process `pid` did: an earlier process took its subagents along). */
  async runningSubagents(workspace: Workspace, panes: { thread: string; pid: number }[]): Promise<Map<string, number>> {
    const counts = new Map<string, number>(), live = panes.filter(item => UUID.test(item.thread) && Number.isSafeInteger(item.pid) && item.pid > 0);
    if (!live.length) return counts;
    const ages = live.map(item => `printf 'P %s %s %s\\n' ${q(item.thread.toLowerCase())} "$(date +%s)" "$(ps -o etime= -p ${item.pid} 2>/dev/null | tr -d ' ')"`).join('\n');
    const { stdout } = await this.transport.run(workspace, `${ages}\n${codexSubagentsScript(live.map(item => item.thread))}`, { tag: 'codex.subagents.count', maxBytes: 4 * 1024 * 1024 });
    const text = stdout.toString('utf8'), since = new Map<string, number>();
    for (const match of text.matchAll(/^P (\S+) (\d+) (\S+)$/gm)) { const started = agyProcessStart(`${match[2]} ${match[3]}`); if (started !== undefined) since.set(match[1], started); }
    for (const row of parseCodexSubagents(text, live.map(item => item.thread))) {
      const from = since.get(row.root), at = row.last ? Date.parse(row.last.at) : NaN;
      if (row.last?.kind === 'started' && (from === undefined || at >= from - 2000)) counts.set(row.root, (counts.get(row.root) ?? 0) + 1);
    }
    return counts;
  }
  /** One of the session's subagents (its records or listing named it): its thread id. */
  private async agentOf(workspace: Workspace, key: string, thread: string | undefined, agentId: string): Promise<string> {
    const id = agentId.toLowerCase();
    const known = () => this.launched.get(key)?.has(id) || this.listings.get(key)?.rows.some(row => row.id === id);
    if (!UUID.test(id)) throw new Error(t('codexActivity.subagentUnknown'));
    if (!known()) await this.listSubagents(workspace, key, thread, undefined, true).catch(() => []);
    if (!known()) throw new Error(t('codexActivity.subagentUnknown'));
    return id;
  }
  /** Where a subagent's own history starts in its file: the first line at or past its history start ordinal. */
  private async ownStart(workspace: Workspace, file: string, start: number | undefined): Promise<number> {
    if (!start || file.endsWith('.zst')) return 0;
    const awk = `{ if (match($0, /^\\{"timestamp":"[^"]*","ordinal":[0-9]+/)) { v = substr($0, RSTART, RLENGTH); sub(/^.*:/, "", v); if (v + 0 >= ${start}) { printf "%.0f\\n", o; exit } } o += length($0) + 1 }`;
    const { stdout } = await this.transport.run(workspace, `LC_ALL=C awk ${q(awk)} ${q(file)} 2>/dev/null || true`, { tag: 'codex.subagent.start' });
    return Number(stdout.toString('ascii').trim()) || 0;
  }
  /** A subagent's own conversation, read like the session's: from a turn's start near its end, then what Codex appends. */
  async readSubagent(workspace: Workspace, key: string, thread: string | undefined, sessionId: string, agentId: string, cursor?: LiveCursor, signal?: AbortSignal): Promise<SubagentRead> {
    const id = await this.agentOf(workspace, key, thread, agentId), read = `${key}:agent:${id}`;
    let state = this.agentReads.get(read);
    if (state && (!cursor || cursor.inode !== state.inode || cursor.offset !== state.offset)) state = undefined;
    const { stdout } = await this.transport.run(workspace, codexWindowScript(id, state && { file: state.file, inode: state.inode, offset: state.offset }),
      { tag: 'codex.subagent', maxBytes: 40 * 1024 * 1024 });
    signal?.throwIfAborted();
    const window = decodeCodexWindow(stdout);
    if (window.missing) { this.agentReads.delete(read); return { jsonl: Buffer.alloc(0), reset: true, missing: true, hasMore: false, cursor: { offset: 0, inode: '' } }; }
    if (window.same && state) return { jsonl: Buffer.alloc(0), reset: false, missing: false, hasMore: false, cursor: { offset: state.offset, inode: state.inode } };
    const reset = !state || window.file !== state.file || window.inode !== state.inode || window.start !== state.offset;
    if (reset || !state) {
      const found = window.meta ? rolloutOf(window.file, window.meta) : undefined;
      const current = found ?? { rollout: rolloutIdOf(window.file) ?? id, meta: { id } };
      state = { file: window.file, inode: window.inode, offset: window.start, pending: emptyLine, topology: new CodexTopology(!window.aligned),
        context: segmentContext(current, { sessionId, subagent: true }), own: await this.ownStart(workspace, window.file, current.meta.subagentStart) };
    }
    signal?.throwIfAborted();
    const lines = liveLines(window.data, window.start, !reset || window.aligned, state.pending);
    const records = translateLines(lines.lines, state.context, state.topology);
    this.noteRecords(key, records);
    const end = window.start + window.data.length;
    this.agentReads.set(read, { ...state, offset: end, pending: lines.pending });
    while (this.agentReads.size > 64) this.agentReads.delete(this.agentReads.keys().next().value!);
    const before = window.start + lines.skipped;
    diagnostic.event('codex.subagent.read', { sessionId, agentId: id, reset, lines: lines.lines.length, records: records.length }, 'debug');
    return { jsonl: Buffer.from(records.map(record => JSON.stringify(record) + '\n').join('')), reset, missing: false, hasMore: end < window.size,
      ...(lines.oversized && { skippedHistoryRecords: lines.oversized }),
      ...(reset && before > state.own && { olderCursor: { before, inode: window.inode, size: window.size } }), cursor: { offset: end, inode: window.inode } };
  }
  /** The page of a subagent's conversation before `cursor`, from a turn's start; none before its own history. */
  async readSubagentOlder(workspace: Workspace, key: string, thread: string | undefined, sessionId: string, agentId: string, cursor: HistoryCursor, sizeMiB = 3): Promise<HistoryPage> {
    const id = await this.agentOf(workspace, key, thread, agentId);
    let state = this.agentReads.get(`${key}:agent:${id}`);
    if (!state || state.inode !== cursor.inode) {
      const head = decodeCodexHead((await this.transport.run(workspace, codexHeadScript('thread', id), { tag: 'codex.subagent.head', maxBytes: 40 * 1024 * 1024 })).stdout);
      const found = head && rolloutOf(head.file, head.line);
      if (!head || !found || head.inode !== cursor.inode) throw new Error(t('backend.transcriptChanged'));
      state = { file: head.file, inode: head.inode, offset: 0, pending: emptyLine, topology: new CodexTopology(),
        context: segmentContext(found, { sessionId, subagent: true }), own: await this.ownStart(workspace, head.file, found.meta.subagentStart) };
    }
    if (cursor.before <= state.own) return { jsonl: Buffer.alloc(0) };
    const bytes = Math.max(128 * 1024, Math.min(MAX_OLDER_PAGE, Math.round(sizeMiB * 1024 * 1024)));
    const { stdout } = await this.transport.run(workspace, codexOlderScript(state.file, state.inode, cursor.before, bytes), { tag: 'codex.subagent.older', maxBytes: 80 * 1024 * 1024 });
    const page = decodeCodexOlder(stdout, cursor.before, bytes);
    if (page.changed) throw new Error(t('backend.transcriptChanged'));
    const { lines, skipped } = completeLines(Buffer.concat([page.data, Buffer.from('\n')]), page.aligned, page.start);
    const topology = new CodexTopology(!page.aligned), records: JsonRecord[] = [], lineStarts: { at: number; offset: number }[] = [];
    let offset = 0;
    for (const line of lines) {
      const own = translateLines([line], state.context, topology);
      if (!own.length) continue;
      lineStarts.push({ at: offset, offset: line.offset });
      for (const record of own) { records.push(record); offset += Buffer.byteLength(JSON.stringify(record)) + 1; }
    }
    this.noteRecords(key, records);
    const before = page.start + skipped;
    return { jsonl: Buffer.from(records.map(record => JSON.stringify(record) + '\n').join('')), lineStarts,
      ...(before > state.own && { olderCursor: { before, inode: cursor.inode, size: cursor.size } }) };
  }

  /** A background terminal's output for the task column: an ended one's whole output; a running one's last lines, read
   * with /ps (terminals.ts) while it is looked at, at most every PS_MS, only into an idle empty box. */
  async readTaskOutput(workspace: Workspace, key: string, sessionId: string, taskId: string, window: TaskOutputWindow): Promise<TaskOutputRead> {
    const known = this.commands.get(key), ended = known?.outputs.get(taskId), command = known?.tasks.get(taskId);
    if (ended !== undefined) return textOutput(ended, window, 'ended');
    if (!command) return { found: false };
    const entries = await this.psView(workspace, sessionId).catch(error => {
      diagnostic.event('codex.ps.failed', { sessionId, error: String(error) }, 'warn');
      return undefined;
    });
    const entry = entries && psEntry(entries, command);
    return entry ? textOutput(entry.lines.map(line => line + '\n').join(''), window, 'running') : { found: false };
  }
  private async psView(workspace: Workspace, sessionId: string): Promise<PsEntry[] | undefined> {
    const pane = await this.access.pane(workspace, sessionId), last = this.ps.get(pane.id);
    if (last && Date.now() - last.at < PS_MS) return last.entries;
    this.ps.set(pane.id, { at: Date.now(), entries: last?.entries });
    if (this.ps.size > 64) this.ps.delete(this.ps.keys().next().value!);
    const frame = await this.access.capture(workspace, pane.id, true), screen = parseCodexScreen(frame);
    if (codexBoxRefusal(screen) || screen.dialog) return last?.entries;
    const box = screen.composer!;
    let after: string;
    try { after = await this.access.keys(workspace, pane, frame, { top: box.span.top, footer: box.span.bottom }, [], '/ps'); }
    catch (error) { if (error instanceof CodexKeyNotSent) return last?.entries; throw error; }
    let typed = parseCodexScreen(after).composer;
    for (let attempt = 0; attempt < 10 && typed?.text.trim() !== '/ps'; attempt++) { await delay(60); after = await this.access.capture(workspace, pane.id, true); typed = parseCodexScreen(after).composer; }
    if (!typed || typed.text.trim() !== '/ps') return last?.entries;
    try { after = await this.access.keys(workspace, pane, after, { top: typed.span.top, footer: typed.span.bottom }, ['Enter']); }
    catch (error) {
      // Not sent: take the command back out of the box (it holds only it, the cursor at its end).
      if (error instanceof CodexKeyNotSent) await this.access.keys(workspace, pane, after, { top: typed.span.top, footer: typed.span.bottom }, ['End', 'C-u']).catch(() => {});
      return last?.entries;
    }
    for (let attempt = 0; attempt < 15; attempt++) {
      const plain = stripTerminalEscapes(after), shown = parseCodexScreen(plain);
      // The conversation's rows only: Codex's usage notice right above the box would read as a further output row.
      const entries = shown.composer?.empty ? parsePsView(plain.split('\n').slice(0, shown.conversationEnd).join('\n')) : undefined;
      if (entries) { this.ps.set(pane.id, { at: Date.now(), entries }); diagnostic.event('codex.ps', { sessionId, paneId: pane.id, terminals: entries.length }); return entries; }
      await delay(100); after = await this.access.capture(workspace, pane.id, true);
    }
    return last?.entries;
  }
}
