import type {
  NavigationSessionStatus,
  SessionInfo,
  SessionSnapshot,
  SidebarStatusObservation,
  Workspace,
} from "../shared/types";
import { agentWords, t, type MessageKey } from '../shared/i18n';

type SessionDot = 'idle' | 'working' | 'sleeping' | 'background' | 'waiting' | 'error' | 'unread';
interface ObservedState {
  kind: NavigationSessionStatus;
  label: string;
  detail: string;
  live: boolean | "unknown";
  sleeping?: boolean;
}
const labelKeys: Record<NavigationSessionStatus, MessageKey> = {
  history: 'sidebar.history',
  idle: 'sidebar.idle',
  working: 'sidebar.working',
  waiting: 'sidebar.waiting',
  error: 'sidebar.error',
  unknown: 'sidebar.unknown',
};
const label = (kind: NavigationSessionStatus) => t(labelKeys[kind]);
interface StatusOptions {
  snapshot?: SidebarStatusObservation & Pick<SessionSnapshot, 'screenCapturedAt'>;
  observation?: SidebarStatusObservation;
  selected?: boolean;
  scanError?: string;
  unread?: boolean;
  /** The conversation's CLI (Workspace.agent): the details name it. */
  agent?: string;
}
/** `loading`: the chat is being read; the sidebar spins its knot and keeps the state shown. */
export interface SidebarSessionState extends ObservedState {
  dot?: SessionDot;
  background?: boolean;
  backgroundLabel?: string;
  unread?: boolean;
  loading?: boolean;
}
function observedState(session: SessionInfo, options: StatusOptions): ObservedState {
  const snapshot = options.snapshot;
  if (snapshot && snapshot.status !== 'connecting') {
    if (snapshot.status === "offline")
      return {
        kind: "unknown",
        label: t('sidebar.offline'),
        detail: snapshot.error || t('sidebar.connectionUnconfirmed'),
        live: "unknown",
      };
    if (snapshot.status === "error" || snapshot.navigationStatus === "error")
      return {
        kind: "error",
        label: label('error'),
        detail:
          snapshot.error || snapshot.navigationStatusDetail || t('sidebar.sessionError'),
        live: snapshot.paneId ? true : "unknown",
      };
    if (snapshot.status === "working" || snapshot.status === "waiting") {
      const sleeping = snapshot.status === "working" && !!snapshot.sleeping;
      return {
        kind: snapshot.status,
        label: sleeping ? t('sidebar.sleeping') : label(snapshot.status),
        detail:
          sleeping
            ? t('sidebar.claudeSleeping', agentWords(options.agent))
            : snapshot.status === "working"
              ? t('sidebar.claudeReplying', agentWords(options.agent))
              : t('sidebar.confirmInTerminal'),
        live: snapshot.paneId ? true : "unknown",
        ...(sleeping && { sleeping: true }),
      };
    }
    if (snapshot.navigationStatus === "unknown")
      return {
        kind: "unknown",
        label: label('unknown'),
        detail: snapshot.navigationStatusDetail || t('sidebar.stateUnconfirmed'),
        live: snapshot.paneId ? true : "unknown",
      };
    if (!snapshot.paneId)
      return {
        kind: "history",
        label: session.path ? t('sidebar.history') : t('sidebar.ended'),
        detail: session.path
          ? t('sidebar.savedHistory')
          : t('sidebar.endedNoHistory'),
        live: false,
      };
    const kind = snapshot.navigationStatus ?? snapshot.status;
    return {
      kind,
      label: label(kind),
      detail:
        snapshot.navigationStatusDetail || (kind === "idle"
          ? t('sidebar.runningIdle')
          : kind === "working"
            ? t('sidebar.claudeReplying', agentWords(options.agent))
            : t('sidebar.confirmInTerminal')),
      live: true,
    };
  }
  if (options.scanError)
    return {
      kind: "unknown",
      label: t('sidebar.unknown'),
      detail: options.scanError,
      live: "unknown",
    };
  const kind = session.status ?? (session.paneId ? "unknown" : "history");
  const sleeping = kind === "working" && !!session.sleeping;
  return {
    kind,
    label: sleeping ? t('sidebar.sleeping') : label(kind),
    detail:
      session.statusDetail ||
      (kind === "history"
        ? t('sidebar.savedHistory')
        : kind === "idle"
          ? t('sidebar.runningIdle')
          : sleeping
            ? t('sidebar.claudeSleeping', agentWords(options.agent))
            : kind === "working"
              ? t('sidebar.claudeReplying', agentWords(options.agent))
              : kind === "waiting"
                ? t('sidebar.confirmInTerminal')
                : kind === "error"
                  ? t('sidebar.sessionError')
                  : t('sidebar.stateUnconfirmed')),
    live: kind === "history" ? false : session.paneId ? true : "unknown",
    ...(sleeping && { sleeping: true }),
  };
}

/** The reply is done but Claude Code still runs background work for this chat. */
function backgroundWork(session: SessionInfo, state: ObservedState, options: StatusOptions): string | undefined {
  if (state.kind !== 'idle' || state.live !== true) return;
  return options.snapshot ? options.snapshot.background : session.background;
}

export type SidebarSnapshot = SidebarStatusObservation & Pick<SessionSnapshot, 'workspaceId' | 'sessionId' | 'screenCapturedAt'>;

// Reopening a background reader replays its last full snapshot before a fresh poll. Discovery
// may already have seen this turn finish. Require a later idle screen AND a completed reply
// beyond that snapshot in the same file. A previous unread reply or a new send does not qualify.
export function finishedSinceReplay(session: SessionInfo, replay: NonNullable<StatusOptions['snapshot']>): boolean {
  const progress = session.replyProgress, position = replay.transcriptPosition;
  return replay.status === 'working' && replay.navigationStatus === 'working'
    && !!replay.paneId && replay.paneId === session.paneId && session.status === 'idle'
    && session.statusAt !== undefined && !!replay.screenCapturedAt && session.statusAt > Date.parse(replay.screenCapturedAt)
    && !!position && !!progress && !progress.reset && position.inode === progress.inode
    && progress.completedThrough !== undefined && progress.completedThrough > position.offset;
}

export function sessionSidebarState(session: SessionInfo, { observation, ...options }: StatusOptions = {}): SidebarSessionState {
  const loading = options.snapshot?.status === 'connecting' || (!options.snapshot && options.selected);
  // While the transcript loads, show the latest matched pane state and keep the loading indicator.
  if (options.snapshot?.status === 'connecting') options.snapshot = undefined;
  if (!options.scanError && options.snapshot && finishedSinceReplay(session, options.snapshot)) options.snapshot = undefined;
  // A compact observation applies only to the pane still bound in discovery, and not when discovery read the screen after
  // it and saw otherwise (an open reader polls a running conversation every 1.5 s: its "working" outlived the reply that
  // discovery already found done, which read as unread while still at work; Codex CLI's discovery says when, statusAt).
  const superseded = session.statusAt !== undefined && observation?.at !== undefined && session.statusAt > observation.at
    && !!session.status && session.status !== observation.status;
  if (!options.snapshot && !options.scanError && observation?.paneId && observation.paneId === session.paneId && observation.status !== 'connecting' && !superseded) {
    options.snapshot = observation;
  }
  const state = { ...observedState(session, options), ...(loading && { loading: true }), ...(options.unread && { unread: true }) };
  const withUnread = (detail: string) => options.unread ? t('sidebar.unreadDetail', { detail }) : detail;
  const background = backgroundWork(session, state, options);
  if (background) {
    const counts = options.snapshot?.backgroundWork;
    const tasks = counts ? counts.shells + counts.monitors + counts.workflows + (counts.schedules ?? 0) : 0;
    const categories = [
      counts?.agents ? t('sidebar.runningAgents', { count: counts.agents }) : '',
      tasks ? t('sidebar.runningTasks', { count: tasks }) : '',
      counts?.unknownShells ? t('sidebar.runningTasksUnknown') : '',
    ].filter(Boolean);
    return {
      ...state, label: t('app.replyComplete'), detail: withUnread(t('sidebar.backgroundDetail', { work: background })),
      dot: 'background', background: true, backgroundLabel: categories.join(' · ') || background,
    };
  }
  const offline = options.snapshot?.status === 'offline' || (!options.snapshot && !!options.scanError);
  // A conversation at work shows so over an earlier reply not read yet (that one is still in its detail and label).
  const dot: SessionDot | undefined = offline || state.kind === 'error' ? 'error' : state.kind === 'waiting' ? 'waiting' :
    state.sleeping ? 'sleeping' : state.kind === 'working' ? 'working' : options.unread ? 'unread' : state.live === true ? 'idle' : undefined;
  return {
    ...state, dot, detail: withUnread(state.detail),
    label: dot === 'unread' && state.kind !== 'working' ? t('sidebar.unread') : state.label,
  };
}

/** A folder's dot, from the dots its rows show: unread only where a row itself shows unread (its blue dot, or
 * the unread ring on a background dot), so a reply at work quiets its folder as it does its row. */
export function aggregateSidebarState(states: SidebarSessionState[]) {
  for (const dot of ['error', 'waiting'] as const) if (states.some(state => state.dot === dot)) return dot;
  return states.some(state => state.dot === 'unread' || (state.dot === 'background' && state.unread)) ? 'unread' : undefined;
}

// A saved row without a pane cannot have a matching live observation.
// A foreground snapshot may still supersede discovery after a resume.
export function plainHistory(workspace: Workspace, session: SessionInfo, snapshot?: SidebarSnapshot) {
  return !session.paneId && (!session.status || session.status === 'history')
    && (workspace.id !== snapshot?.workspaceId || session.id !== snapshot.sessionId);
}

/** Compute a project dot even when the folder is collapsed or the relevant
 * chat is on a later page. No sorting or localized labels for saved history. */
export function folderSidebarState(
  members: readonly Workspace[],
  entries: Record<string, { error?: string; unreadSessionIds?: ReadonlySet<string> }>,
  listed: (workspace: Workspace) => readonly SessionInfo[],
  display: (workspace: Workspace, session: SessionInfo) => SidebarSessionState,
  resumedOnly: boolean,
  snapshot?: SidebarSnapshot,
) {
  if (members.some(member => entries[member.id]?.error)) return 'error';
  const live: SidebarSessionState[] = [];
  let unread = false;
  for (const workspace of members) {
    const marks = entries[workspace.id]?.unreadSessionIds;
    for (const session of listed(workspace)) {
      if (plainHistory(workspace, session, snapshot)) {
        if (!resumedOnly && !unread && marks?.has(session.id)) unread = true;
        continue;
      }
      const state = display(workspace, session);
      if (!resumedOnly || isResumedSidebarSession(session, state)) live.push(state);
    }
  }
  return aggregateSidebarState(live) ?? (unread ? 'unread' : undefined);
}

type SortSession = Pick<SessionInfo, 'updatedAt'>;
type SortState = Pick<SidebarSessionState, 'kind' | 'background' | 'live'>;

export function isActiveSidebarSession(state: Pick<SortState, 'kind' | 'background'>) {
  return state.kind === 'working' || state.kind === 'waiting' || state.background === true;
}

/** Whether the conversation is currently resumed/live in a terminal pane (not saved history). */
export function isResumedSidebarSession(session: Pick<SessionInfo, 'id' | 'paneId'>, state?: Pick<SidebarSessionState, 'live'>) {
  return state ? state.live === true || (state.live === 'unknown' && !!session.paneId) : !!session.paneId;
}

/** Not in progress, but its Claude Code process is still open (idle in its pane). */
export function isOpenSidebarSession(state: SortState) {
  return !isActiveSidebarSession(state) && state.live === true;
}

/** 进行中优先: in progress, then open, then the rest (history, or not known to be running). */
export function prioritySidebarGroup(state: SortState): 'active' | 'open' | 'other' {
  return isActiveSidebarSession(state) ? 'active' : isOpenSidebarSession(state) ? 'open' : 'other';
}

export function compareSidebarSessions(a: SortSession, b: SortSession) {
  // A new chat that has not written its first record yet belongs with the newest chats.
  return (b.updatedAt ?? '\uffff').localeCompare(a.updatedAt ?? '\uffff');
}

type SortedConversation = { session: SortSession; state: SortState };
const priorityRank = { active: 0, open: 1, other: 2 } as const;
export function compareSidebarGroups(a: keyof typeof priorityRank, b: keyof typeof priorityRank) {
  return priorityRank[a] - priorityRank[b];
}

export function compareActiveSidebarSessions(a: SortedConversation, b: SortedConversation) {
  return compareSidebarGroups(prioritySidebarGroup(a.state), prioritySidebarGroup(b.state))
    || compareSidebarSessions(a.session, b.session);
}
