import { randomUUID } from 'node:crypto';
import type { Transport } from '../backend/transport';
import { quoteShell as q } from '../backend/transport';
import type { ReadResult } from '../backend';
import type { HistoryCursor, HistoryPage } from '../backend/transcript-pages';
import type { TurnAction, TurnActionResult } from '../shared/turn-controls';
import type { NativePermissionScreen, PermissionAction } from '../shared/native-permission';
import type { SessionInfo, TerminalFrame, Workspace, WorkspaceDiscovery, PaneInfo, ResumedSession } from '../shared/types';
import { t } from '../shared/i18n';
import type { HostTool } from '../shared/host-tools';
import { type EffortLevel, type LaunchChoices, type ModelCatalog, type ModelChoice } from '../shared/model-catalog';
import { diagnostic } from '../diagnostics';
import { agyLastTurn, parseAgyBtw, parseAgyMenu, parseAgyRewindMenu, type AgyBtw, parseAgyScreen, rewindCommandRow, rewindRowIs, sameDialog, type AgyMenu, type AgyScreen, type AgyTurnOnScreen } from './screen';
import { AGY_INDEX_AWK, completeLines, decodeWindow, transcriptWindowScript, type AgyCursor } from './read';
import { AgyTopology, translateLines } from './transcript';
import { agyLaunchMarker, agyNativeActivity, agyStatusLineLaunch, agyStatusObservation, decodeAgyStatus, readAgyStatusSample, type AgyStatus } from './status-line';
import { AGY_SESSION_PREFIX, PANE_CONVERSATION, PANE_CWD, PANE_SESSION, agyAlive, agyConversationsScript, agyPaneProbe, agyTranscriptPath,
  parseAgyConversations, parseAgyPanes, type AgyConversation, type AgyPane } from './discovery';

interface AgyLocation { cwd: string; aliases: string[]; tmuxVersion: string; os: string }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Text compared with what agy shows: no whitespace (the box wraps and indents rows). */
const squash = (text: string) => text.replace(/\s+/gu, '');
const expandPath = (value: string) => value === '~' ? '"$HOME"' : value.startsWith('~/') ? `"$HOME"/${q(value.slice(2))}` : q(value);

// eslint-disable-next-line no-control-regex
const SGR = /\x1b\[[0-9;:]*m/g;
/** The terminal view: the pane's visible rows, with colours, as the poll captured them. */
function frame(pane: AgyPane, capture: string): TerminalFrame {
  const rows = capture.replace(/\n$/, '').split('\n');
  return { paneId: pane.id, ansi: rows.slice(-pane.height).join('\n'), cols: pane.width, rows: pane.height, cursorX: pane.cursorX, cursorY: pane.cursorY, cursorVisible: pane.cursorVisible };
}
/** `display`: the pane's visible rows as plain text, for the read-only terminal view only (the Claude Code
 * screen readers get empty screens for agy sessions). */
export interface AgyRead { screen: AgyScreen; lastTurn?: AgyTurnOnScreen; status?: AgyStatus; conversationId?: string; display?: string }

/** Antigravity CLI folders (Workspace.agent === 'agy'): the Claude Code backend hands them here. */
export class AgyBackend {
  private readonly locations = new Map<string, AgyLocation>();
  /** A new chat's own id (the pane's) → the conversation agy named once the first message went out. */
  private readonly aliases = new Map<string, string>();
  /** Panes Lectern is rewinding (until when): a new conversation id there is the rewind's, not a /clear. */
  private readonly rewinding = new Map<string, number>();
  /** Ids of new chats this app started (they name no conversation by themselves). */
  private readonly provisional = new Set<string>();
  private readonly reads = new Map<string, { inode: string; offset: number; pending: Buffer; conversation: string; topology: AgyTopology }>();
  constructor(private readonly transport: Transport, private readonly tmux: (...args: string[]) => string,
    private readonly socket?: string, private readonly command = 'agy',
    /** Refuses with what to install when the machine lacks tmux or agy (Backend.requireTools). */
    private readonly requireTools: (workspace: Workspace, needs: readonly HostTool[]) => Promise<void> = async () => {}) {}

  private key(workspace: Workspace, sessionId: string) { return `${workspace.id}:${sessionId}`; }

  private async locate(workspace: Workspace): Promise<AgyLocation> {
    const signature = `${workspace.kind}|${workspace.host ?? ''}|${workspace.port ?? ''}|${workspace.cwd}`;
    const cached = this.locations.get(signature);
    if (cached) return cached;
    const script = `cd ${expandPath(workspace.cwd)} || exit 1\nprintf '%s\\0%s\\0%s\\0%s\\0' "$(pwd -P)" "$PWD" "$(tmux -V 2>/dev/null)" "$(uname -s)"`;
    const { stdout } = await this.transport.run(workspace, script, { tag: 'agy.locate' });
    const [cwd, logical, tmuxVersion, os] = stdout.toString('utf8').split('\0');
    if (!cwd?.startsWith('/')) throw new Error('Could not resolve the folder on the target');
    const location = { cwd, aliases: [...new Set([cwd, logical].filter(Boolean))], tmuxVersion: tmuxVersion ?? '', os: os ?? '' };
    this.locations.set(signature, location);
    return location;
  }
  invalidateWorkspace(workspaceId: string) {
    for (const key of [...this.reads.keys()]) if (key.startsWith(`${workspaceId}:`)) this.reads.delete(key);
    this.locations.clear();
  }
  resetRead(workspaceId: string, sessionId: string) { this.reads.delete(`${workspaceId}:${sessionId}`); }

  /** The conversation a session id names: itself, or the one a new chat became. */
  conversationOf(sessionId: string, pane?: AgyPane): string | undefined {
    return pane?.conversationId ?? this.aliases.get(sessionId) ?? (this.provisional.has(sessionId) ? undefined : sessionId);
  }
  private async panes(workspace: Workspace): Promise<AgyPane[]> {
    const { stdout } = await this.transport.run(workspace, agyPaneProbe(this.tmux), { tag: 'agy.panes' });
    return parseAgyPanes(stdout.toString('utf8'));
  }
  private belongs(pane: AgyPane, location: AgyLocation) { return location.aliases.includes(pane.boundCwd ?? pane.cwd); }
  async discover(workspace: Workspace): Promise<WorkspaceDiscovery> {
    const location = await this.locate(workspace);
    const separator = `__LECTERN_AGY_${randomUUID()}__`;
    const { stdout } = await this.transport.run(workspace, `${agyPaneProbe(this.tmux)}\nprintf '%s' ${q(separator)}\n${agyConversationsScript()}`,
      { tag: 'agy.discover', maxBytes: 16 * 1024 * 1024 });
    const text = stdout.toString('utf8'), at = text.indexOf(separator);
    if (at < 0) throw new Error('Incomplete agy discovery');
    const panes = parseAgyPanes(text.slice(0, at)).filter(pane => this.belongs(pane, location));
    const index = parseAgyConversations(text.slice(at + separator.length));
    const rows = new Map((index ?? []).map(row => [row.id, row]));
    const states = await this.paneStates(workspace, panes.filter(agyAlive));
    const sessions: SessionInfo[] = [], listed = new Set<string>();
    for (const pane of panes) {
      const sessionId = pane.sessionId ?? pane.conversationId;
      if (!sessionId || listed.has(sessionId)) continue;
      const conversation = this.conversationOf(sessionId, pane);
      if (conversation && conversation !== sessionId) this.aliases.set(sessionId, conversation);
      const row = conversation ? rows.get(conversation) : undefined;
      listed.add(sessionId);
      if (conversation) listed.add(conversation);
      sessions.push({ id: sessionId, title: row?.title || t('backend.newConversation'), titleSource: row?.title ? 'ai' : undefined,
        ...(conversation && { path: `agy:${conversation}` }), ...(row?.updatedAt && { updatedAt: row.updatedAt }),
        paneId: pane.id, mapping: 'exact', status: agyAlive(pane) ? states.get(pane.id) ?? 'unknown' : 'history' });
    }
    // Saved conversations of this folder; one a new chat became stays under the chat's id.
    const owner = new Map([...this.aliases].map(([session, conversation]) => [conversation, session]));
    // A folder whose saved conversations are not scanned (historyScan: false) lists only what runs or Lectern
    // started this run; their titles still come from the index.
    for (const row of index ?? []) {
      if (!row.folders.some(folder => location.aliases.includes(folder))) continue;
      if (workspace.historyScan === false && !owner.has(row.id)) continue;
      const id = owner.get(row.id) ?? row.id;
      if (listed.has(id) || listed.has(row.id)) continue;
      listed.add(id);
      sessions.push({ id, title: row.title || row.preview || t('backend.newConversation'), titleSource: row.title ? 'ai' : 'prompt',
        path: `agy:${row.id}`, ...(row.updatedAt && { updatedAt: row.updatedAt }), mapping: 'unbound', status: 'history' });
    }
    const paneInfos: PaneInfo[] = panes.map(pane => ({ id: pane.id, sessionName: pane.sessionName, cwd: pane.cwd, command: pane.command,
      title: '', ...(pane.sessionId && { sessionId: pane.sessionId }), managed: true, active: agyAlive(pane) }));
    diagnostic.event('agy.discovered', { workspaceId: workspace.id, panes: panes.length, sessions: sessions.length, indexed: index ? index.length : 'unavailable' });
    return { workspace, sessions, panes: paneInfos, ...(!index && { diagnostic: t('agy.indexUnavailable') }) };
  }
  /** The sidebar state of running panes: their screens (a dialog waits, the spinner row works), as in the chat. */
  private async paneStates(workspace: Workspace, panes: AgyPane[]): Promise<Map<string, SessionInfo['status']>> {
    const states = new Map<string, SessionInfo['status']>();
    if (!panes.length) return states;
    const separator = `__LECTERN_AGY_${randomUUID()}__`;
    const script = panes.map(pane => `${this.tmux('capture-pane', '-p', '-t', pane.id)} 2>/dev/null; printf '%s' ${q(separator)}`).join('\n');
    const { stdout } = await this.transport.run(workspace, script, { tag: 'agy.states' }).catch(() => ({ stdout: Buffer.alloc(0) }));
    stdout.toString('utf8').split(separator).forEach((screen, index) => {
      if (!panes[index] || !screen.trim()) return;
      const parsed = parseAgyScreen(screen);
      states.set(panes[index].id, parsed.dialog ? 'waiting' : parsed.busy ? 'working' : parsed.composer ? 'idle' : 'unknown');
    });
    return states;
  }
  async createSession(workspace: Workspace, launch?: { id: string }, choices: LaunchChoices = {}): Promise<SessionInfo> {
    const id = launch?.id && UUID.test(launch.id) ? launch.id.toLowerCase() : randomUUID();
    this.provisional.add(id);
    return this.launch(workspace, id, undefined, undefined, choices);
  }
  /** `bypass`: agy's --dangerously-skip-permissions (no consent dialog; tools then run without asking). */
  async resumeSession(workspace: Workspace, sessionId: string, bypass = false): Promise<ResumedSession> {
    const existing = (await this.discover(workspace)).sessions.find(session => session.id === sessionId);
    if (existing?.paneId && existing.status !== 'history') return existing;
    const conversation = this.conversationOf(sessionId);
    if (!conversation) throw new Error('Cannot resume a missing transcript');
    return this.launch(workspace, sessionId, conversation, existing?.title, {}, bypass);
  }
  private async launch(workspace: Workspace, sessionId: string, conversation?: string, title?: string, choices: LaunchChoices = {}, bypass = false): Promise<SessionInfo> {
    return diagnostic.operation('agy.launch', { workspaceId: workspace.id, sessionId, action: conversation ? 'resume' : 'create' }, async () => {
      await this.requireTools(workspace, ['tmux', 'agy']);
      const location = await this.locate(workspace);
      const nonce = randomUUID().replace(/-/g, '');
      const { register, settings } = agyStatusLineLaunch(nonce, location.tmuxVersion);
      const argv = [this.command, '--settings', settings, ...(conversation ? [`--conversation=${conversation}`] : []),
        ...(choices.model && choices.model !== 'default' ? ['--model', choices.model] : []), ...(choices.effort ? ['--effort', choices.effort] : []),
        ...(bypass ? ['--dangerously-skip-permissions'] : [])];
      // exec: when agy exits the pane goes with it, never back to an interactive shell.
      const shell = `${register}; exec ${argv.map(q).join(' ')}`;
      const name = `${AGY_SESSION_PREFIX}${sessionId.slice(0, 8)}-${randomUUID().slice(0, 6)}`;
      const options = [[PANE_SESSION, sessionId], [PANE_CWD, location.cwd], ...(conversation ? [[PANE_CONVERSATION, conversation]] : [])]
        .flatMap(([option, value]) => [';', 'set-option', '-p', '-t', `${name}:`, option, value]);
      const { stdout } = await this.transport.run(workspace, this.tmux('new-session', '-d', '-P', '-F', '#{pane_id}', '-x', '120', '-y', '40', '-s', name,
        '-c', location.cwd, `sh -c ${q(shell)}`, ...options), { tag: 'agy.launch' });
      const paneId = stdout.toString('utf8').trim().split('\n')[0];
      if (!/^%\d+$/.test(paneId)) throw new Error(t('agy.startFailed', { reason: 'tmux' }));
      if (conversation && conversation !== sessionId) this.aliases.set(sessionId, conversation);
      await this.waitForStartup(workspace, paneId);
      diagnostic.event('agy.launch.bound', { workspaceId: workspace.id, sessionId, paneId, conversation });
      return { id: sessionId, title: title ?? t('backend.newConversation'), ...(conversation && { path: `agy:${conversation}` }), paneId, mapping: 'exact', status: 'idle' };
    });
  }
  /** Until agy shows its input box or a startup dialog (folder trust); the pane gone is a failed start. */
  private async waitForStartup(workspace: Workspace, paneId: string) {
    for (let attempt = 0; attempt < 150; attempt++) {
      const { stdout } = await this.transport.run(workspace, `${this.tmux('display-message', '-p', '-t', paneId, '#{pane_dead}|#{pane_current_command}')} 2>/dev/null || echo gone
printf '\\0'
${this.tmux('capture-pane', '-p', '-t', paneId)} 2>/dev/null`, { tag: 'agy.startup' });
      const [state, screen = ''] = stdout.toString('utf8').split('\0');
      if (state.trim() === 'gone' || state.startsWith('1|')) throw new Error(t('agy.startFailed', { reason: screen.trim().split('\n').slice(-3).join(' ') || 'exited' }));
      const parsed = parseAgyScreen(screen);
      if (parsed.composer || parsed.dialog) return;
      await new Promise(resolve => setTimeout(resolve, 200));
    }
    throw new Error(t('agy.startFailed', { reason: 'timeout' }));
  }
  /** One target command: the panes, the session's status sample and screen, and the transcript from the cursor. */
  private pollScript(sessionId: string, conversation: string | undefined, cursor: AgyCursor | undefined, separator: string): string {
    const show = (option: string) => `${this.tmux('show-options', '-pqv', '-t')} "$p" ${option} 2>/dev/null`;
    return `lectern_panes=$(${agyPaneProbe(this.tmux)})
printf '%s\\0' "$lectern_panes"
p=$(printf '%s\\n' "$lectern_panes" | awk -F '[|]~lectern~[|]' -v s=${q(sessionId)} 'tolower($7) == s {print $1; exit}')
if [ -n "$p" ]; then
  marker=$(${show(agyLaunchMarker)} | head -c 128); nonce=\${marker%%,*}
  case "$nonce" in (*[!0-9a-f]*|'') ;; (*) [ "\${#nonce}" -eq 32 ] && { printf '%s,' "$marker"; ${show('"@lectern_agy_status_$nonce"')} | head -c 40000; } ;; esac
fi
printf '\\0'
if [ -n "$p" ]; then ${this.tmux('capture-pane', '-p', '-e', '-J', '-S', '-150', '-t')} "$p" 2>/dev/null; fi
printf '%s' ${q(separator)}
${conversation ? transcriptWindowScript(agyTranscriptPath(conversation), cursor) : "printf 'missing\\n'"}`;
  }
  async readSession(workspace: Workspace, sessionId: string, again = true): Promise<ReadResult> {
    return diagnostic.operation('agy.read', { workspaceId: workspace.id, sessionId }, async () => {
    const location = await this.locate(workspace);
    const key = this.key(workspace, sessionId);
    const conversation = this.conversationOf(sessionId);
    let state = this.reads.get(key);
    if (state && state.conversation !== conversation) state = undefined;
    const separator = `__LECTERN_AGY_${randomUUID()}__`;
    const { stdout } = await this.transport.run(workspace, this.pollScript(sessionId, conversation, state, separator), { tag: 'agy.poll', maxBytes: 20 * 1024 * 1024 });
    const at = stdout.indexOf(separator);
    if (at < 0) throw new Error('Incomplete agy poll response');
    const head = stdout.subarray(0, at).toString('utf8'), [paneText = '', statusFrame = '', capture = ''] = head.split('\0');
    const pane = parseAgyPanes(paneText).find(item => item.sessionId === sessionId.toLowerCase());
    const live = !!pane && agyAlive(pane);
    const status = live && statusFrame ? decodeAgyStatus(statusFrame) : undefined;
    const reported = status && status.pid === pane!.pid ? status.conversationId : '';
    const rewound = !!pane && (this.rewinding.get(pane.id) ?? 0) > Date.now();
    if (pane && live && reported && pane.conversationId && reported !== pane.conversationId && rewound) {
      // Rewinding to the first prompt starts a new conversation: the session follows it.
      await this.rebind(workspace, pane.id, sessionId, reported);
      this.aliases.set(sessionId, reported);
      this.rewinding.delete(pane.id);
      return again ? this.readSession(workspace, sessionId, false) : this.unread(sessionId);
    }
    if (pane && live && reported && pane.conversationId && reported !== pane.conversationId) {
      // /clear in this pane: agy works on a new conversation now, listed on its own; this one is history.
      await this.rebind(workspace, pane.id, reported, reported);
      this.aliases.delete(sessionId);
      return again ? this.readSession(workspace, sessionId, false) : this.unread(sessionId);
    }
    const named = pane?.conversationId ?? (reported || undefined);
    if (pane && live && reported && !pane.conversationId) await this.rebind(workspace, pane.id, sessionId, reported);
    if (named && named !== sessionId) this.aliases.set(sessionId, named);
    // A new chat named its conversation in this read: read its transcript right away.
    if (named && named !== conversation && again) return this.readSession(workspace, sessionId, false);
    const window = decodeWindow(stdout.subarray(at + separator.length));
    const reset = !state || window.missing || window.inode !== state.inode || window.start !== state.offset;
    const data = reset ? window.data : Buffer.concat([state!.pending, window.data]);
    // Every line before this chunk places the lines in it (a rewind reuses step indices): the live state,
    // or on a first read the index of the lines before the window.
    let topology = reset ? undefined : state!.topology;
    if (!topology) { topology = new AgyTopology(conversation ?? sessionId); for (const meta of window.index) topology.advance(meta); }
    const { lines, skipped, consumed } = completeLines(data, !reset || window.start === 0, reset ? window.start : window.start - state!.pending.length);
    const records = conversation ? translateLines(lines, { conversation, cwd: location.cwd, sessionId }, topology) : [];
    const end = window.start + window.data.length;
    if (conversation && !window.missing) this.reads.set(key, { inode: window.inode, offset: end, pending: data.subarray(consumed), conversation, topology });
    const olderCursor: HistoryCursor | undefined = reset && !window.missing && window.start + skipped > 0 ? { before: window.start + skipped, inode: window.inode, size: window.size } : undefined;
    const screen = parseAgyScreen(capture.replace(SGR, ''));
    const lastTurn = live ? agyLastTurn(capture) : undefined;
    const activity = agyNativeActivity(status);
    // The screen decides: a dialog waits, the spinner row works. The status line can lag (agy runs the command
    // now and then) and reports initializing or authenticating while the box already takes input.
    const nativeStatus = !live ? undefined : screen.dialog ? 'waiting' : screen.busy ? 'busy' : activity.status === 'waiting' ? 'waiting' : 'idle';
    const nativeWaitingFor = nativeStatus !== 'waiting' ? undefined : screen.dialog?.kind === 'question' ? 'input needed' : screen.dialog?.kind === 'trust' ? 'dialog open' : 'permission prompt';
    const observation = status && conversation ? agyStatusObservation({ ...status, conversationId: sessionId }) : undefined;
    return { session: { id: sessionId, title: status?.title ?? t('backend.newConversation'), ...(conversation && { path: `agy:${conversation}` }),
        ...(pane && { paneId: pane.id }), mapping: pane ? 'exact' : 'unbound', status: live ? nativeStatus === 'waiting' ? 'waiting' : nativeStatus === 'busy' ? 'working' : 'idle' : 'history' },
      screen: '', viewport: '', jsonl: Buffer.from(records.map(record => JSON.stringify(record) + '\n').join('')), reset, active: live,
      hasMore: !window.missing && end < window.size, ...(live && { panePid: pane!.pid }), ...(olderCursor && { olderCursor }),
      transcriptPosition: { inode: window.inode, offset: end }, ...(nativeStatus && { nativeStatus }), ...(nativeWaitingFor && { nativeWaitingFor }),
      ...(observation && { statusLine: observation, statusLineManaged: true }), ...(live && { terminalFrame: frame(pane!, capture) }),
      screenCapturedAt: new Date().toISOString(), agy: { screen, ...(lastTurn && { lastTurn }), ...(status && { status }), ...(conversation && { conversationId: conversation }),
        ...(live && { display: capture.replace(SGR, '').replace(/\n$/, '').split('\n').slice(-pane!.height).join('\n') }) } };
    });
  }
  /** Name the pane's session and conversation (a new chat's first message, or /clear). */
  private async rebind(workspace: Workspace, paneId: string, sessionId: string, conversation: string) {
    await this.transport.run(workspace, this.tmux('set-option', '-p', '-t', paneId, PANE_SESSION, sessionId, ';', 'set-option', '-p', '-t', paneId, PANE_CONVERSATION, conversation),
      { tag: 'agy.rebind' }).catch(error => diagnostic.event('agy.rebind.failed', { paneId, error: String(error) }, 'warn'));
    diagnostic.event('agy.rebind', { workspaceId: workspace.id, paneId, sessionId, conversation });
  }
  private unread(sessionId: string): ReadResult {
    return { session: { id: sessionId, title: t('backend.newConversation'), mapping: 'unbound', status: 'history' }, screen: '', viewport: '', jsonl: Buffer.alloc(0), reset: false, active: false, hasMore: false };
  }
  async readOlderHistory(workspace: Workspace, sessionId: string, cursor: HistoryCursor, sizeMiB = 3): Promise<HistoryPage> {
    const location = await this.locate(workspace);
    const conversation = this.conversationOf(sessionId);
    if (!conversation || cursor.before <= 0) return { jsonl: Buffer.alloc(0) };
    const bytes = Math.max(128 * 1024, Math.min(16 * 1024 * 1024, Math.round(sizeMiB * 1024 * 1024)));
    const start = Math.max(0, cursor.before - bytes);
    const inode = cursor.inode.replace(/[^0-9]/g, '');
    // The page and the index of every line before it (which places the page's lines), in one command.
    const { stdout } = await this.transport.run(workspace, `f=${agyTranscriptPath(conversation)}
[ "$(ls -di "$f" 2>/dev/null | awk '{print $1}')" = '${inode}' ] || { printf 'changed\\n'; exit 0; }
printf 'ok %s\\n' ${cursor.before - start}; tail -c +${start + 1} "$f" | head -c ${cursor.before - start}
${start > 0 ? `head -c ${start} "$f" | LC_ALL=C awk ${q(AGY_INDEX_AWK)}` : ':'}`, { tag: 'agy.older', maxBytes: 17 * 1024 * 1024 });
    const newline = stdout.indexOf(10);
    const header = stdout.subarray(0, newline).toString('ascii').split(' ');
    if (header[0] !== 'ok') throw new Error(t('backend.aliasCopyChanged'));
    const window = decodeWindow(Buffer.concat([Buffer.from(`${inode} ${cursor.size} ${start} ${header[1]}\n`), stdout.subarray(newline + 1)]));
    const topology = new AgyTopology(conversation);
    for (const meta of window.index) topology.advance(meta);
    const { lines, skipped } = completeLines(Buffer.concat([window.data, Buffer.from('\n')]), start === 0, start);
    const records = translateLines(lines, { conversation, cwd: location.cwd, sessionId }, topology);
    return { jsonl: Buffer.from(records.map(record => JSON.stringify(record) + '\n').join('')),
      ...(start + skipped > 0 && { olderCursor: { before: start + skipped, inode: cursor.inode, size: cursor.size } }) };
  }
  /** The session's running pane, checked again right before keys go to it. */
  private async livePane(workspace: Workspace, sessionId: string, expected?: { paneId: string; pid: number }): Promise<AgyPane> {
    const pane = (await this.panes(workspace)).find(item => item.sessionId === sessionId.toLowerCase());
    if (!pane || pane.dead) throw new Error(t('agy.noPane'));
    if (!agyAlive(pane)) throw new Error(t('agy.notAgy'));
    if (expected && (expected.paneId !== pane.id || expected.pid !== pane.pid)) throw new Error(t('controller.sessionOrTerminalChanged'));
    return pane;
  }
  private async capture(workspace: Workspace, paneId: string): Promise<string> {
    const { stdout } = await this.transport.run(workspace, this.tmux('capture-pane', '-p', '-t', paneId), { tag: 'agy.capture' });
    return stdout.toString('utf8');
  }
  private keys(workspace: Workspace, paneId: string, ...keys: string[]) {
    return this.transport.run(workspace, this.tmux('send-keys', '-t', paneId, ...keys), { tag: 'agy.keys' });
  }
  /** Paste the text into agy's box (bracketed: lines, blank lines and tabs stay; a long paste folds into a
   * placeholder but goes out whole), check it landed, then Enter. Busy, agy queues it. `steer`: alt+m instead
   * (agy sends it at once). A box already holding text is left alone. */
  async sendMessage(workspace: Workspace, sessionId: string, text: string, steer = false): Promise<void> {
    if (!text.trim()) throw new Error(t('controller.invalidMessage'));
    // eslint-disable-next-line no-control-regex
    if (/[\x00-\x08\x0b-\x1f\x7f]/u.test(text.replace(/\r\n/g, '\n'))) throw new Error(t('controller.invalidMessage'));
    const pane = await this.livePane(workspace, sessionId);
    const before = parseAgyScreen(await this.capture(workspace, pane.id));
    if (before.dialog) throw new Error(t('controller.nativeInputBusyWait'));
    if (!before.composer) throw new Error(t('controller.nativeInputBusyWait'));
    if (!before.composer.empty) throw new Error(t('agy.draftInBox'));
    const buffer = `lectern-agy-${randomUUID().slice(0, 8)}`;
    await this.transport.run(workspace, `${this.tmux('load-buffer', '-b', buffer, '-')} && ${this.tmux('paste-buffer', '-p', '-d', '-b', buffer, '-t', pane.id)}`,
      { tag: 'agy.paste', input: text.replace(/\r\n/g, '\n') });
    const want = squash(text);
    for (let attempt = 0; ; attempt++) {
      const box = parseAgyScreen(await this.capture(workspace, pane.id)).composer;
      if (box && (box.folded || squash(box.text) === want || (want.endsWith(squash(box.text)) && squash(box.text).length > 0 && box.text.includes('\n')))) break;
      if (attempt >= 15) throw new Error(t('agy.notLanded'));
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    await this.livePane(workspace, sessionId, { paneId: pane.id, pid: pane.pid });
    await this.keys(workspace, pane.id, steer ? 'M-m' : 'Enter');
    diagnostic.event('agy.sent', { workspaceId: workspace.id, sessionId, paneId: pane.id, steer, length: text.length });
  }
  async turnAction(workspace: Workspace, sessionId: string, paneId: string, panePid: number, action: TurnAction): Promise<TurnActionResult & { restoredDraft?: undefined; partial?: undefined }> {
    if (action.kind === 'queue' || action.kind === 'steer') { await this.sendMessage(workspace, sessionId, action.text, action.kind === 'steer'); return {}; }
    if (action.kind === 'sendRestored') { await this.sendRestored(workspace, sessionId, action.text); return {}; }
    if (action.kind !== 'stop') throw new Error(t('agy.unsupported'));
    const pane = await this.livePane(workspace, sessionId, { paneId, pid: panePid });
    const screen = parseAgyScreen(await this.capture(workspace, pane.id));
    // Esc stops a reply; with a dialog open it dismisses that instead (a refused tool also ends the turn).
    if (screen.busy || screen.dialog) await this.keys(workspace, pane.id, 'Escape');
    return {};
  }
  /** Quit agy in this pane (its tmux pane goes). The conversation stays as history once agy named it. */
  async closeSession(workspace: Workspace, sessionId: string, paneId: string, panePid: number, idleOnly = false): Promise<SessionInfo | null> {
    const pane = (await this.panes(workspace)).find(item => item.id === paneId);
    // A negative PID: closing a listed conversation when quitting, the pane's own PID not known.
    if (pane && (pane.sessionId !== sessionId.toLowerCase() || (!pane.dead && panePid >= 0 && pane.pid !== panePid))) throw new Error(t('controller.sessionOrTerminalChanged'));
    if (pane && idleOnly && agyAlive(pane) && !await this.idle(workspace, pane.id)) throw new Error(t('backend.closeBindingChanged'));
    if (pane) await this.transport.run(workspace, this.tmux('kill-pane', '-t', paneId), { tag: 'agy.close' });
    const conversation = pane?.conversationId ?? this.conversationOf(sessionId);
    if (conversation && conversation !== sessionId) this.aliases.set(sessionId, conversation);
    return conversation ? { id: sessionId, title: t('backend.newConversation'), path: `agy:${conversation}`, mapping: 'unbound', status: 'history' } : null;
  }
  /** Answer the dialog a card shows: focus the chosen row with the arrow keys, check the focus, then Enter; Esc to cancel. */
  async answerPermission(workspace: Workspace, sessionId: string, paneId: string, panePid: number, card: NativePermissionScreen, action: PermissionAction): Promise<void> {
    const pane = await this.livePane(workspace, sessionId, { paneId, pid: panePid });
    const read = async () => parseAgyScreen(await this.capture(workspace, pane.id)).dialog;
    const dialog = await read();
    if (!dialog || !sameDialog(dialog, card)) throw new Error(t('agy.dialogChanged'));
    if (action.kind === 'cancel') { await this.keys(workspace, pane.id, 'Escape'); return; }
    const target = dialog.options.findIndex((option, index) => (option.number ?? index + 1) === action.number);
    if (target < 0 || /^Write-in\b/u.test(dialog.options[target].label)) throw new Error(t('agy.dialogChanged'));
    const focused = dialog.options.findIndex(option => option.focused);
    if (target !== focused) {
      const key = target > focused ? 'Down' : 'Up';
      await this.keys(workspace, pane.id, ...Array.from({ length: Math.abs(target - focused) }, () => key));
      let moved = false;
      for (let attempt = 0; attempt < 10 && !moved; attempt++) {
        await new Promise(resolve => setTimeout(resolve, 60));
        const now = await read();
        if (!now || !sameDialog(now, card)) throw new Error(t('agy.dialogChanged'));
        moved = now.options[target].focused;
      }
      if (!moved) throw new Error(t('agy.dialogChanged'));
    }
    await this.livePane(workspace, sessionId, { paneId, pid: panePid });
    await this.keys(workspace, pane.id, 'Enter');
    diagnostic.event('agy.dialog.answered', { workspaceId: workspace.id, sessionId, question: dialog.question, choice: dialog.options[target].label });
  }
  /** Running conversations of a folder with their pane PIDs (quitting). */
  async runningSessions(workspace: Workspace): Promise<(SessionInfo & { paneId: string; panePid: number })[]> {
    const location = await this.locate(workspace);
    const panes = (await this.panes(workspace)).filter(pane => agyAlive(pane) && this.belongs(pane, location) && pane.sessionId);
    const states = await this.paneStates(workspace, panes);
    return panes.map(pane => ({ id: pane.sessionId!, title: t('backend.newConversation'), paneId: pane.id, panePid: pane.pid, mapping: 'exact' as const,
      status: states.get(pane.id) ?? 'unknown' }));
  }
  /** The pane keys may go to (terminal takeover): agy running there, the PID the caller verified. */
  async paneOf(workspace: Workspace, sessionId: string, pid?: number): Promise<{ id: string; pid: number }> {
    const pane = await this.livePane(workspace, sessionId);
    if (pid !== undefined && pane.pid !== pid) throw new Error('Terminal pane process changed; enable control again before sending input');
    return { id: pane.id, pid: pane.pid };
  }
  /** Whether the conversation is idle now (closing idle ones when quitting). */
  async idle(workspace: Workspace, paneId: string): Promise<boolean> {
    const screen = parseAgyScreen(await this.capture(workspace, paneId));
    return !!screen.composer && !screen.busy && !screen.queued.length;
  }
  /** `agy models` (one "id<TAB>name" row each, from the user's login or gateway) and the version. */
  async modelCatalog(workspace: Workspace): Promise<ModelCatalog> {
    const { stdout } = await this.transport.run(workspace, `cd "$HOME" || exit 1
${q(this.command)} --version 2>/dev/null | head -n 1
printf '\\0'
if command -v timeout >/dev/null 2>&1; then timeout 30 ${q(this.command)} models </dev/null 2>/dev/null; else ${q(this.command)} models </dev/null 2>/dev/null; fi`,
      { tag: 'agy.models', timeoutMs: 40_000, maxBytes: 256 * 1024 });
    const [version, list = ''] = stdout.toString('utf8').split('\0');
    // agy's /effort says "Effort isn't adjustable for …" for gateway models; no effort row is offered.
    const efforts: EffortLevel[] = [];
    const models: ModelChoice[] = list.split('\n').flatMap(line => {
      const match = /^(\S+)\t(.+)$/.exec(line.trim());
      return match ? [{ value: match[1], label: match[2].trim(), efforts }] : [];
    });
    if (!models.length) throw new Error(t('conversationSettings.cliFailed'));
    return { observedAt: new Date().toISOString(), ...(/^\d+\.\d+\.\d+/.test(version.trim()) && { version: version.trim() }),
      models: [{ value: 'default', label: 'Default', efforts }, ...models], defaults: {} };
  }
  /** Switch the running session's model in agy's own panel: /model, the row by its name (arrow keys,
   * focus checked), Enter; done when the status line reports that model. Only from an idle, empty box. */
  async switchModel(workspace: Workspace, sessionId: string, expectedPid: number | undefined, label: string): Promise<void> {
    const pane = await this.livePane(workspace, sessionId);
    if (expectedPid !== undefined && pane.pid !== expectedPid) throw new Error(t('controller.sessionOrTerminalChanged'));
    const before = parseAgyScreen(await this.capture(workspace, pane.id));
    if (!before.composer?.empty || before.busy || before.dialog) throw new Error(t('controller.confirmIdleEmpty'));
    await this.transport.run(workspace, this.tmux('send-keys', '-t', pane.id, '-l', '/model'), { tag: 'agy.model' });
    await new Promise(resolve => setTimeout(resolve, 300));
    await this.keys(workspace, pane.id, 'Enter');
    const menu = async () => parseAgyMenu(await this.capture(workspace, pane.id), 'Switch Model');
    let shown: AgyMenu | undefined;
    for (let attempt = 0; attempt < 30 && !shown; attempt++) { await new Promise(resolve => setTimeout(resolve, 100)); shown = await menu(); }
    if (!shown) throw new Error(t('agy.dialogChanged'));
    // A long list scrolls: typing the name into its search box leaves the row (and few others) on screen.
    const leave = async () => { await this.keys(workspace, pane.id, 'Escape'); await new Promise(resolve => setTimeout(resolve, 150)); await this.keys(workspace, pane.id, 'Escape'); };
    await this.transport.run(workspace, this.tmux('send-keys', '-t', pane.id, '-l', label), { tag: 'agy.model.search' });
    let target = -1;
    for (let attempt = 0; attempt < 20 && target < 0; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 100));
      shown = await menu() ?? shown;
      target = shown.rows.findIndex(row => row.label === label);
    }
    if (target < 0) { await leave(); throw new Error(t('controller.nativeMenuChanged')); }
    const focused = shown.rows.findIndex(row => row.focused);
    if (target !== focused) await this.keys(workspace, pane.id, ...Array.from({ length: Math.abs(target - focused) }, () => target > focused ? 'Down' : 'Up'));
    let ready = target === focused;
    for (let attempt = 0; attempt < 20 && !ready; attempt++) { await new Promise(resolve => setTimeout(resolve, 80)); ready = !!(await menu())?.rows[target]?.focused; }
    if (!ready) { await leave(); throw new Error(t('agy.dialogChanged')); }
    await this.keys(workspace, pane.id, 'Enter');
    for (let attempt = 0; attempt < 50; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 200));
      const { stdout } = await this.transport.run(workspace, readAgyStatusSample(pane.id, this.socket), { tag: 'agy.model.status' });
      const status = decodeAgyStatus(stdout.toString('ascii').replace(/\0$/, ''));
      if (status?.modelName === label || status?.modelId === label) return;
    }
    throw new Error(t('controller.processChangedConfirm'));
  }
  /** agy's rewind (chat only): /rewind, the prompt's row found by its words and the prompts after it, the arrow
   * keys up to it (focus checked), Enter. agy puts the prompt back into its box and forgets what came after. */
  async rewindTo(workspace: Workspace, sessionId: string, paneId: string, panePid: number, prompts: string[]): Promise<{ restoredDraft: string }> {
    const pane = await this.livePane(workspace, sessionId, { paneId, pid: panePid });
    const before = parseAgyScreen(await this.capture(workspace, pane.id));
    if (!before.composer?.empty || before.busy || before.dialog) throw new Error(t('controller.confirmIdleEmpty'));
    await this.transport.run(workspace, this.tmux('send-keys', '-t', pane.id, '-l', '/rewind'), { tag: 'agy.rewind' });
    await new Promise(resolve => setTimeout(resolve, 300));
    await this.keys(workspace, pane.id, 'Enter');
    const menu = async () => parseAgyRewindMenu(await this.capture(workspace, pane.id));
    let shown: AgyMenu | undefined;
    for (let attempt = 0; attempt < 30 && !shown; attempt++) { await new Promise(resolve => setTimeout(resolve, 100)); shown = await menu(); }
    if (!shown) throw new Error(t('agy.dialogChanged'));
    // From "(current)" one row up at a time (a long list scrolls): the prompt is the prompts.length-th prompt row
    // from the bottom (slash command rows, which Lectern does not list, are passed over); its words must match.
    let menuNow = shown, prompt = 0, steps = 0;
    const focusedRow = () => menuNow.rows.find(row => row.focused);
    if (!focusedRow()?.current) { await this.keys(workspace, pane.id, 'Escape'); throw new Error(t('agy.dialogChanged')); }
    // The focus moved when the visible rows or the focused one changed (rows can repeat words).
    const shape = (list: AgyMenu) => JSON.stringify(list.rows.map(row => [row.label, row.focused]));
    while (prompt < prompts.length) {
      const before = shape(menuNow);
      await this.keys(workspace, pane.id, 'Up');
      let moved: AgyMenu | undefined;
      for (let attempt = 0; attempt < 20 && !moved; attempt++) {
        await new Promise(resolve => setTimeout(resolve, 60));
        const next = await menu();
        if (next && shape(next) !== before) moved = next;
      }
      // Not moved: the top of the list, so the prompt is not in it.
      if (!moved || ++steps > 1000) { await this.keys(workspace, pane.id, 'Escape'); throw new Error(t('controller.rewindTargetUnverified')); }
      menuNow = moved;
      if (!rewindCommandRow(focusedRow()?.label ?? '')) prompt++;
    }
    if (!rewindRowIs(focusedRow()?.label ?? '', prompts[0])) { await this.keys(workspace, pane.id, 'Escape'); throw new Error(t('controller.rewindTargetUnverified')); }
    this.rewinding.set(pane.id, Date.now() + 15_000);
    await this.keys(workspace, pane.id, 'Enter');
    for (let attempt = 0; attempt < 30; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 100));
      const box = parseAgyScreen(await this.capture(workspace, pane.id)).composer;
      if (box && !box.empty) return { restoredDraft: prompts[0] };
    }
    throw new Error(t('controller.restoreDraftUnchecked'));
  }
  /** Send what Lectern's box holds in place of a prompt a rewind put back: agy's box emptied (two Esc), then sent. */
  async sendRestored(workspace: Workspace, sessionId: string, text: string): Promise<void> {
    const pane = await this.livePane(workspace, sessionId);
    const box = parseAgyScreen(await this.capture(workspace, pane.id)).composer;
    if (box && !box.empty) {
      await this.keys(workspace, pane.id, 'Escape');
      await new Promise(resolve => setTimeout(resolve, 120));
      await this.keys(workspace, pane.id, 'Escape');
      let cleared = false;
      for (let attempt = 0; attempt < 15 && !cleared; attempt++) { await new Promise(resolve => setTimeout(resolve, 100)); cleared = !!parseAgyScreen(await this.capture(workspace, pane.id)).composer?.empty; }
      if (!cleared) throw new Error(t('agy.draftInBox'));
    }
    await this.sendMessage(workspace, sessionId, text);
  }
  /** agy's /btw: the side question typed and entered, its answer read once complete (expanded with Tab), then
   * dismissed with Esc. The main turn goes on meanwhile. */
  async askBtw(workspace: Workspace, sessionId: string, paneId: string, panePid: number, question: string): Promise<string[]> {
    const pane = await this.livePane(workspace, sessionId, { paneId, pid: panePid });
    const before = parseAgyScreen(await this.capture(workspace, pane.id));
    if (!before.composer?.empty || before.dialog) throw new Error(t('controller.confirmIdleEmpty'));
    const line = question.replace(/\s+/gu, ' ').trim();
    await this.transport.run(workspace, this.tmux('send-keys', '-t', pane.id, '-l', `/btw ${line}`), { tag: 'agy.btw' });
    await new Promise(resolve => setTimeout(resolve, 300));
    await this.keys(workspace, pane.id, 'Enter');
    let last: AgyBtw | undefined, stable = 0, expanded = false;
    for (let attempt = 0; attempt < 600 && stable < 2; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 250));
      const block = parseAgyBtw(await this.capture(workspace, pane.id));
      if (!block?.complete) { stable = 0; last = block; continue; }
      if (!block.expanded && !expanded) { expanded = true; await this.keys(workspace, pane.id, 'Tab'); stable = 0; continue; }
      stable = last && JSON.stringify(last.answer) === JSON.stringify(block.answer) ? stable + 1 : 0;
      last = block;
    }
    if (!last?.complete) throw new Error(t('controller.btwNoAnswer'));
    await this.keys(workspace, pane.id, 'Escape');
    return last.answer;
  }
}
