import { isValidViewSlot, type ResumeOptions, type SessionInfo, type SessionSnapshot, type SidebarStatusUpdate, type TerminalFrameEvent, type ViewSlot } from '../shared/types';
import { scopedViewSlot } from './window-manager';
import { snapshotCompletionMeta } from '../shared/completion-meta';
import { Controller } from './controller';
import { t } from '../shared/i18n';

interface Reader {
  key: string;
  controller: Controller;
  views: Set<ViewSlot>;
  terminals: Set<ViewSlot>;
  opening?: Promise<SessionSnapshot>;
  shownAt: number;
  sidebarStatus?: SidebarStatusUpdate;
  /** True once this reader has emitted at least one settled live status observation for its current pane. */
  hasEmittedStatus?: boolean;
  /** Last live tmux paneId observed on this reader (a change means resume/relaunch/rebind). */
  lastPaneId?: string;
  /** Read ahead because the user pointed at it; not shown yet. */
  speculative?: boolean;
  /** Only discovered by the sidebar, never opened. */
  automatic?: boolean;
}

// Conversations stay parsed after leaving a pane, until the app quits or the
// cache is full. Reopening one shows the cached history at once and only reads
// what is new; a running pane keeps being read in the background meanwhile.
const cachedLimit = 48;
// Pointing at many sidebar rows must not evict conversations that were open.
const speculativeLimit = 6;
const key = (workspace: string, session: string) => JSON.stringify([workspace, session]);

// One native reader per conversation. If two panes show the same session,
// they share its JSONL cursor, input lock and terminal-control token.
export class SessionViews {
  private readonly readers = new Map<string, Reader>();
  private readonly hidden = new Set<ViewSlot>();
  // A folder save drops its readers. Keep only the goals of attached views when the target stayed the same.
  private readonly reopeningGoals = new Map<ViewSlot, { workspace: string; key: string; goal: NonNullable<SessionSnapshot['goal']> }>();
  private clock = 0;
  /** The conversations with a tab across all open windows, merged from openByWindow. */
  private open = new Map<string, { workspace: string; session: string }>();
  private readonly openByWindow = new Map<string, Map<string, { workspace: string; session: string }>>();
  /** Short-lived pins keeping already-loaded readers alive while a tab moves between windows (zero reload). */
  private readonly transferHolds = new Map<string, ReturnType<typeof setTimeout>>();
  /** Sessions currently resuming a saved history conversation (suppress chime across all windows until settled, max 30s). */
  private readonly resumingUntil = new Map<string, number>();
  /** setOpenChats came: until then no reader is let go for having no tab. */
  private openKnown = false;
  private opening?: Promise<void>;
  /** Every reader's snapshots, shown or not (account usage, main/accounts-service.ts). */
  observer?: (snapshot: SessionSnapshot) => void;

  constructor(private readonly primary: Controller, private readonly emit: (snapshot: SessionSnapshot, views: ReadonlySet<ViewSlot>) => void,
    private readonly emitFrame: (event: TerminalFrameEvent, views: ReadonlySet<ViewSlot>) => void = () => {},
    private readonly emitSidebarStatus: (update: SidebarStatusUpdate) => void = () => {}) {}

  private view(value: ViewSlot): ViewSlot {
    if (!isValidViewSlot(value)) throw new Error(t('main.unknownSplit'));
    return value;
  }
  private find(workspace: string, session: string) {
    const reader = this.readers.get(key(workspace, session));
    const snapshot = reader?.controller.currentSnapshot;
    return snapshot?.workspaceId === workspace && snapshot.sessionId === session ? reader : undefined;
  }
  private shown(workspace: string, session: string) {
    const reader = this.find(workspace, session);
    return reader?.views.size ? reader : undefined;
  }
  forSession(workspace: string, session: string) {
    const reader = this.shown(workspace, session);
    if (!reader) throw new Error(t('main.conversationLeftPane'));
    return reader.controller;
  }
  /** A new view of an already visible reader can join without a foreground
   * event. Return its current snapshot only while that view is still attached. */
  readWatchedSnapshot(workspace: string, session: string, view: ViewSlot) {
    const reader = this.find(workspace, session);
    if (!reader?.views.has(this.view(view))) throw new Error(t('main.conversationLeftPane'));
    return reader.controller.currentSnapshot!;
  }
  /** A pane closed its subagent column; nothing to do once the chat left the pane. */
  releaseSubagents(workspace: string, session: string, view: ViewSlot = 'primary') {
    this.find(workspace, session)?.controller.releaseSubagents(this.view(view));
  }
  /** The same for the task column's background shells and monitors. */
  releaseTaskOutputs(workspace: string, session: string, view: ViewSlot = 'primary') {
    this.find(workspace, session)?.controller.releaseTaskOutputs(this.view(view));
  }
  /** The reader that already shows or caches this conversation keeps its
   * history; one immediate read binds it to the resumed pane. */
  async resumeSession(workspace: string, session: string, nonce?: string, options: ResumeOptions = {}) {
    const k = key(workspace, session);
    const now = Date.now();
    for (const [key, until] of this.resumingUntil) if (until <= now) this.resumingUntil.delete(key);
    this.resumingUntil.set(k, now + 30_000);
    const existing = this.find(workspace, session);
    if (existing) existing.hasEmittedStatus = false;
    try {
      const resumed = await this.primary.resumeSession(workspace, session, nonce, options);
      await this.find(workspace, session)?.controller.refresh(workspace, session);
      return resumed;
    } catch (error) {
      this.resumingUntil.delete(k);
      throw error;
    }
  }
  saveConversationSettings(workspace: string, session: string, file: string | null) {
    return (this.find(workspace, session)?.controller ?? this.primary).saveConversationSettings(workspace, session, file);
  }
  renameSession(workspace: string, session: string, title: string) {
    // A sidebar action can target a session outside both visible panes.
    return (this.shown(workspace, session)?.controller ?? this.primary).renameSession(workspace, session, title);
  }
  setTerminalVisible(workspace: string, session: string, visible: boolean, view: ViewSlot = 'primary') {
    this.view(view);
    const reader = this.find(workspace, session);
    if (!reader?.views.has(view)) return;
    if (visible) reader.terminals.add(view);
    else reader.terminals.delete(view);
    reader.controller.setTerminalVisible(workspace, session, reader.terminals.size > 0);
  }
  private updateSidebarStatus(reader: Reader, snapshot: SessionSnapshot) {
    if (this.readers.get(reader.key) !== reader) return;
    const { workspaceId, sessionId, paneId, status, navigationStatus, navigationStatusDetail, sleeping, background, error } = snapshot;
    if (reader.key !== key(workspaceId, sessionId)) return;
    // When its screen was read: the sidebar weighs it against discovery's own reading of the screen (sidebar-status.ts).
    // A read with no sampled screen (e.g. launch) falls back to the time this observation was made.
    const captured = Date.parse(snapshot.screenCapturedAt ?? ''), at = Number.isFinite(captured) ? captured : Date.now();
    const meta = snapshotCompletionMeta(snapshot);
    const liveObs = !!(paneId && status !== 'connecting' && status !== 'offline');
    if (liveObs && paneId !== reader.lastPaneId) {
      reader.hasEmittedStatus = false;
      reader.lastPaneId = paneId;
    } else if (!paneId) {
      reader.lastPaneId = undefined;
      reader.hasEmittedStatus = false;
    }
    const until = this.resumingUntil.get(reader.key);
    const resuming = until !== undefined && until > Date.now();
    if (until !== undefined && !resuming) this.resumingUntil.delete(reader.key);
    const isInitial = !reader.hasEmittedStatus || resuming;
    const observation = liveObs
      ? { paneId, status, navigationStatus, navigationStatusDetail, ...(sleeping && { sleeping: true }), background,
        ...(background && snapshot.backgroundWork && { backgroundWork: snapshot.backgroundWork }),
        ...(meta.interrupted && { interrupted: true }),
        ...(meta.goalActive && { goalActive: true }),
        ...(meta.goalNeedsAttention && { goalNeedsAttention: true }),
        ...(meta.nonReplyIdle && { nonReplyIdle: true }),
        ...(meta.replyKey && { replyKey: meta.replyKey }),
        ...(isInitial && meta.knownReplyKeys.length > 0 && { knownReplyKeys: meta.knownReplyKeys }),
        ...(isInitial && { initial: true }),
        ...(meta.completedReplyOffset !== undefined && { completedReplyOffset: meta.completedReplyOffset }),
        ...(snapshot.transcriptPosition && { transcriptPosition: snapshot.transcriptPosition }),
        error, at } : undefined;
    const previous = reader.sidebarStatus?.observation;
    const before = previous?.backgroundWork, after = observation?.backgroundWork;
    if (previous?.paneId === observation?.paneId && previous?.status === observation?.status &&
        previous?.navigationStatus === observation?.navigationStatus &&
        previous?.navigationStatusDetail === observation?.navigationStatusDetail &&
        previous?.sleeping === observation?.sleeping &&
        previous?.background === observation?.background && previous?.error === observation?.error &&
        previous?.interrupted === observation?.interrupted &&
        previous?.goalActive === observation?.goalActive &&
        previous?.goalNeedsAttention === observation?.goalNeedsAttention &&
        previous?.nonReplyIdle === observation?.nonReplyIdle &&
        previous?.replyKey === observation?.replyKey &&
        previous?.completedReplyOffset === observation?.completedReplyOffset &&
        before?.agents === after?.agents && before?.shells === after?.shells &&
        before?.monitors === after?.monitors && before?.workflows === after?.workflows &&
        before?.schedules === after?.schedules && before?.unknownShells === after?.unknownShells) return;
    if (observation) {
      if (!resuming || status !== 'working') {
        reader.hasEmittedStatus = true;
        if (resuming && status !== 'working') this.resumingUntil.delete(reader.key);
      }
    }
    const update = { workspaceId, sessionId, observation };
    reader.sidebarStatus = observation ? update : undefined;
    this.emitSidebarStatus(update);
  }
  /** Renderer reloads can subscribe after a reader's last status change. */
  replaySidebarStatus() {
    for (const reader of this.readers.values()) if (reader.sidebarStatus) this.emitSidebarStatus(reader.sidebarStatus);
  }
  private create(workspace: string, session: string, background: boolean, previousGoal?: SessionSnapshot['goal']) {
    const controller = this.primary.sibling();
    const reader: Reader = { key: key(workspace, session), controller, views: new Set(), terminals: new Set(), shownAt: ++this.clock };
    controller.setKept(this.open.has(reader.key));
    controller.on('snapshot', (snapshot: SessionSnapshot) => {
      if (this.readers.get(reader.key) !== reader) return;
      this.observer?.(snapshot);
      if (reader.views.size) this.emit(snapshot, reader.views);
    });
    controller.on('sidebar-status', (snapshot: SessionSnapshot) => this.updateSidebarStatus(reader, snapshot));
    controller.on('terminal-frame', (event: TerminalFrameEvent) => { if (reader.terminals.size) this.emitFrame(event, reader.terminals); });
    controller.setBackground(background);
    this.readers.set(reader.key, reader);
    for (const [view, reopening] of this.reopeningGoals) {
      if (reopening.key !== reader.key) continue;
      previousGoal ??= reopening.goal;
      this.reopeningGoals.delete(view);
    }
    const opening = controller.watchSession(workspace, session, previousGoal);
    reader.opening = opening;
    const clear = () => { if (reader.opening === opening) reader.opening = undefined; };
    opening.then(clear, () => { clear(); if (!reader.views.size) this.forget(reader); });
    return reader;
  }
  /** Keep an already-loaded reader alive across a cross-window tab tear-off or merge so the destination inherits it without reloading. */
  holdTransfer(workspace: string, session: string, ttlMs = 15_000) {
    if (!workspace || !session) return;
    const readerKey = key(workspace, session);
    const prev = this.transferHolds.get(readerKey);
    if (prev) clearTimeout(prev);
    const timer = setTimeout(() => {
      this.transferHolds.delete(readerKey);
      const reader = this.readers.get(readerKey);
      if (reader && !reader.views.size && this.openKnown && !this.open.has(readerKey)) this.forget(reader);
    }, ttlMs);
    timer.unref?.();
    this.transferHolds.set(readerKey, timer);
  }
  private clearTransfer(readerKey: string) {
    const timer = this.transferHolds.get(readerKey);
    if (!timer) return;
    clearTimeout(timer);
    this.transferHolds.delete(readerKey);
  }
  /** Return the reader's already-loaded snapshot (if any) without triggering a fresh read. */
  peekSnapshot(workspace: string, session: string): SessionSnapshot | undefined {
    if (!workspace || !session) return undefined;
    return this.find(workspace, session)?.controller.currentSnapshot;
  }
  setWindowHidden(id: string, hidden: boolean) {
    const left = scopedViewSlot(id, 'primary'), right = scopedViewSlot(id, 'secondary');
    if (this.hidden.has(left) === hidden) return;
    for (const slot of [left, right]) {
      if (hidden) this.hidden.add(slot);
      else this.hidden.delete(slot);
    }
    for (const reader of this.readers.values()) {
      if (reader.views.has(left) || reader.views.has(right)) this.updateVisibility(reader);
    }
  }
  private updateVisibility(reader: Reader) {
    reader.controller.setWindowsHidden(reader.views.size > 0 && [...reader.views].every(view => this.hidden.has(view)));
  }
  watch(workspace: string, session: string, view: ViewSlot = 'primary') {
    this.view(view);
    const readerKey = key(workspace, session), existing = this.readers.get(readerKey);
    this.clearTransfer(readerKey);
    const reopening = this.reopeningGoals.get(view);
    this.reopeningGoals.delete(view);
    let previousGoal = reopening?.key === readerKey ? reopening.goal : undefined;
    // Opening the conversation that is already alone in this pane is an
    // explicit reload (retry, bind): start a fresh read. Resume refreshes instead.
    if (existing && existing.views.has(view) && existing.views.size === 1) {
      previousGoal = existing.controller.currentSnapshot?.goal;
      this.release(view);
      this.forget(existing);
    } else if (existing) {
      if (!existing.views.has(view)) this.release(view);
      existing.views.add(view);
      existing.speculative = existing.automatic = false;
      existing.shownAt = ++this.clock;
      this.updateVisibility(existing);
      existing.controller.setBackground(false);
      return existing.opening ?? Promise.resolve(existing.controller.currentSnapshot!);
    } else this.release(view);
    const reader = this.create(workspace, session, false, previousGoal);
    reader.views.add(view);
    this.updateVisibility(reader);
    return reader.opening!;
  }
  /**
   * Read the conversation afresh in `view` (the sidebar's 「重新加载对话」): its reader, whatever it holds (shown,
   * kept for a tab, cached or read ahead), goes with its pages and cursors, and a new one reads it from the tail, as
   * on a first open. Only what Lectern read is dropped: the pane and Claude Code's (or agy's) session are not touched.
   * Another pane that showed it shows the new reader too.
   */
  reload(workspace: string, session: string, view: ViewSlot = 'primary') {
    this.view(view);
    const existing = this.readers.get(key(workspace, session));
    const previousGoal = existing?.controller.currentSnapshot?.goal;
    const elsewhere = [...existing?.views ?? []].filter(other => other !== view);
    // A terminal open below it stays open (the panes do not tell it again).
    const terminals = [...existing?.terminals ?? []].filter(other => other === view || elsewhere.includes(other));
    this.release(view);
    if (existing) this.forget(existing);
    const reader = this.create(workspace, session, false, previousGoal);
    for (const other of [view, ...elsewhere]) reader.views.add(other);
    this.updateVisibility(reader);
    for (const other of terminals) reader.terminals.add(other);
    if (terminals.length) reader.controller.setTerminalVisible(workspace, session, true);
    this.trim();
    return reader.opening!;
  }
  /** Discovery already supplies idle pane status. Avoid opening up to six full transcripts
   * per directory simply for listing them. Once both the reader and discovery agree that an
   * automatically watched task settled, release its poller. Open tabs and transfers stay pinned. */
  prefetchRunning(workspace: string, sessions: readonly SessionInfo[]) {
    const busy = sessions.filter(s => s.paneId && (s.status !== 'idle' || s.sleeping || s.background || s.goalActive));
    const live = new Set(busy.map(s => key(workspace, s.id)));
    for (const reader of this.readers.values()) {
      const s = reader.controller.currentSnapshot;
      if (!reader.automatic || reader.opening || reader.views.size || this.open.has(reader.key)
        || this.transferHolds.has(reader.key) || s?.workspaceId !== workspace || live.has(reader.key)) continue;
      const settled = s.status === 'idle' && !s.sleeping && !s.background && !s.turnControls?.running && s.goal?.status !== 'active';
      if (settled || s.status === 'error' || s.status === 'offline') this.forget(reader);
    }
    for (const s of busy.slice(0, 6)) {
      if (this.readers.size >= cachedLimit) break;
      if (!this.readers.has(key(workspace, s.id)) && !this.open.has(key(workspace, s.id)))
        this.create(workspace, s.id, true).automatic = true;
    }
  }
  /** Start reading a conversation that no pane shows yet: a running one, or
   * one the user points at (`speculative`), so opening it shows at once. */
  prefetch(workspace: string, session: string, speculative = false) {
    if (this.readers.has(key(workspace, session))) return;
    if (speculative) {
      const pending = [...this.readers.values()].filter(r => r.speculative && !r.views.size).sort((a, b) => a.shownAt - b.shownAt);
      for (let excess = pending.length - speculativeLimit + 1; excess > 0; excess--) this.forget(pending.shift()!);
    }
    this.create(workspace, session, true).speculative = speculative;
    this.trim();
  }
  release(view: ViewSlot = 'primary') {
    this.view(view);
    this.reopeningGoals.delete(view);
    for (const reader of this.readers.values()) {
      if (!reader.views.delete(view)) continue;
      reader.controller.releaseHandoffHistory(view);
      reader.controller.releaseSubagents(view);
      reader.controller.releaseTaskOutputs(view);
      const snapshot = reader.controller.currentSnapshot;
      if (reader.terminals.delete(view) && snapshot)
        reader.controller.setTerminalVisible(snapshot.workspaceId, snapshot.sessionId, reader.terminals.size > 0);
      if (!reader.views.size) {
        // Its tab closed: what it read goes with it (unless pinned for an active cross-window tab transfer).
        if (this.openKnown && !this.open.has(reader.key) && !this.transferHolds.has(reader.key)) { this.forget(reader); continue; }
        reader.shownAt = ++this.clock;
        reader.controller.setBackground(true);
      }
      this.updateVisibility(reader);
    }
    this.trim();
  }
  /**
   * The conversations open in tabs (both panes, shown or not; `available` decides which can be read now). Each keeps
   * its reader: never evicted, reading in the background (a running pane as before, saved history now and then), its
   * loaded pages kept, so showing its tab again is immediate. Readers of tabs not read yet start one at a time after
   * the shown ones. A closed tab's reader goes once no pane shows it.
   */
  setOpenChats(chats: { workspaceId: string; sessionId: string }[], available: (workspace: string) => boolean = () => true) {
    this.setOpenChatsForWindow('main', chats, available);
  }
  setOpenChatsForWindow(windowId: string, chats: { workspaceId: string; sessionId: string }[], available: (workspace: string) => boolean = () => true) {
    const windowOpen = new Map(chats.filter(chat => chat.workspaceId && chat.sessionId)
      .map(chat => [key(chat.workspaceId, chat.sessionId), { workspace: chat.workspaceId, session: chat.sessionId }]));
    if (windowOpen.size) this.openByWindow.set(windowId, windowOpen);
    else this.openByWindow.delete(windowId);
    const merged = new Map<string, { workspace: string; session: string }>();
    for (const entries of this.openByWindow.values()) for (const [k, v] of entries) merged.set(k, v);
    const closed = [...this.open.keys()].filter(readerKey => !merged.has(readerKey));
    this.open = merged;
    this.openKnown = true;
    for (const readerKey of closed) {
      const reader = this.readers.get(readerKey);
      if (reader && !reader.views.size && !this.transferHolds.has(readerKey)) this.forget(reader);
    }
    for (const reader of this.readers.values()) {
      const kept = merged.has(reader.key);
      reader.controller.setKept(kept);
      if (kept) reader.speculative = reader.automatic = false;
    }
    if (!this.opening) this.opening = this.openKept(available).finally(() => { this.opening = undefined; });
  }
  releaseWindow(windowId: string) {
    this.openByWindow.delete(windowId);
    const slots = [scopedViewSlot(windowId, 'primary'), scopedViewSlot(windowId, 'secondary')];
    const merged = new Map<string, { workspace: string; session: string }>();
    for (const entries of this.openByWindow.values()) for (const [k, v] of entries) merged.set(k, v);
    this.open = merged;
    for (const slot of slots) {
      this.release(slot);
      this.hidden.delete(slot);
    }
    for (const reader of [...this.readers.values()]) {
      if (!reader.views.size && this.openKnown && !this.open.has(reader.key) && !this.transferHolds.has(reader.key)) this.forget(reader);
    }
    this.trim();
  }
  /** Readers for the tabs that have none, one at a time, after the readers the panes wait for. */
  private async openKept(available: (workspace: string) => boolean) {
    // Each once per call: one that cannot be read (offline, gone) waits for the next change of the tabs.
    const tried = new Set<string>();
    for (;;) {
      await Promise.all([...this.readers.values()].filter(reader => reader.views.size && reader.opening).map(reader => reader.opening!.catch(() => {})));
      const next = [...this.open.entries()].find(([readerKey, chat]) => !this.readers.has(readerKey) && !tried.has(readerKey) && available(chat.workspace));
      if (!next) return;
      tried.add(next[0]);
      const reader = this.create(next[1].workspace, next[1].session, true);
      this.trim();
      await reader.opening?.catch(() => {});
    }
  }
  private forget(reader: Reader) {
    if (this.readers.get(reader.key) !== reader) return;
    this.readers.delete(reader.key);
    if (reader.sidebarStatus) {
      const { workspaceId, sessionId } = reader.sidebarStatus;
      this.emitSidebarStatus({ workspaceId, sessionId });
    }
    void reader.controller.detach();
  }
  // Evict the least recently shown cached conversations, saved history first.
  private trim() {
    const idle = [...this.readers.values()].filter(r => !r.views.size && !this.open.has(r.key) && !this.transferHolds.has(r.key))
      .sort((a, b) => Number(!!a.controller.currentSnapshot?.paneId) - Number(!!b.controller.currentSnapshot?.paneId) || a.shownAt - b.shownAt);
    for (let excess = this.readers.size - cachedLimit; excess > 0 && idle.length; excess--) this.forget(idle.shift()!);
  }
  /** Snapshots of the conversations read now that run in a pane: what quitting would stop. */
  liveSnapshots(): SessionSnapshot[] {
    return [...this.readers.values()].map(reader => reader.controller.currentSnapshot).filter((snapshot): snapshot is SessionSnapshot => !!snapshot?.paneId);
  }
  /** A folder of these was just read: their conversations whose reads failed read again (Controller.revive). */
  revive(workspaces: Set<string>) {
    for (const { controller } of this.readers.values()) {
      if (workspaces.has(controller.currentSnapshot?.workspaceId ?? '')) controller.revive();
    }
  }
  setSshDisconnected(workspaces: Set<string>, disconnected: boolean) {
    for (const { controller } of this.readers.values()) {
      if (workspaces.has(controller.currentSnapshot?.workspaceId ?? '')) controller.setSshDisconnected(disconnected);
    }
  }
  /** Language switched: shown conversations republish their texts. */
  relocalize() {
    for (const reader of this.readers.values()) if (reader.views.size) reader.controller.relocalize();
  }
  releaseWorkspace(workspace: string, sameTarget = false) {
    if (!sameTarget) {
      for (const [view, reopening] of this.reopeningGoals) {
        if (reopening.workspace === workspace) this.reopeningGoals.delete(view);
      }
    }
    for (const reader of [...this.readers.values()]) {
      const snapshot = reader.controller.currentSnapshot;
      if (snapshot?.workspaceId !== workspace) continue;
      for (const view of [...reader.views]) {
        this.release(view);
        if (sameTarget && snapshot.goal) this.reopeningGoals.set(view, { workspace, key: reader.key, goal: snapshot.goal });
      }
      this.forget(reader);
    }
  }
  close() {
    // No tab is open until a window says so again (readers still being started for tabs stop there).
    for (const timer of this.transferHolds.values()) clearTimeout(timer);
    this.transferHolds.clear();
    this.resumingUntil.clear();
    this.reopeningGoals.clear();
    this.open = new Map();
    this.openByWindow.clear();
    const views = new Set<ViewSlot>(['primary', 'secondary']);
    for (const reader of this.readers.values()) for (const view of reader.views) views.add(view);
    for (const view of views) this.release(view);
    // A closed window keeps no cached conversation reading in the background.
    for (const reader of [...this.readers.values()]) this.forget(reader);
  }
  async dispose() {
    this.close();
    await this.primary.dispose();
  }
}
