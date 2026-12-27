import type { MessageKey } from '../shared/i18n';
import type { HostKind, SessionStatus } from '../shared/types';
import type { SidebarSessionState } from './sidebar-status';

/** A remote machine's own trouble, which the breadcrumbs' status tag shows before the conversation's state. */
export type MachineTrouble = 'login' | 'unreachable' | 'unsupported' | 'disconnected';
const machineLabels: Record<MachineTrouble, MessageKey> = {
  login: 'sidebar.stateLogin', unreachable: 'sidebar.stateOffline', unsupported: 'sidebar.stateUnsupported', disconnected: 'prefs.sshDisconnected',
};
const sessionLabels: Record<SessionStatus, MessageKey> = {
  connecting: 'app.statusConnecting',
  idle: 'app.statusIdle',
  working: 'app.statusWorking',
  waiting: 'app.statusWaiting',
  offline: 'app.statusOffline',
  error: 'app.statusError',
};

/** `.connection-status[data-state]`: what the tag says, which decides whether it shows and how (workbench-layout.css).
 * Quiet while replying or connected (the tab's dot and the progress pill above the input box say it already); shown
 * quietly for a finished reply with background work, history and lost connections; loud when it needs the user. */
export type ConnectionState = SessionStatus | MachineTrouble | 'local' | 'ssh' | 'sleeping' | 'background' | 'history' | 'unknown';

export interface ConnectionStatusInput {
  machine?: MachineTrouble;
  /** The open conversation's state as the sidebar shows it (sessionSidebarState). */
  navigation?: Pick<SidebarSessionState, 'kind' | 'sleeping' | 'background'>;
  /** The pane's snapshot status (App's activeStatus). */
  status: SessionStatus;
  /** Codex CLI: turn is paused in a timed wait (clock.sleep / ∞ Sleeping). */
  sleeping?: boolean;
  /** A conversation is open (not a draft or an empty pane). */
  chat: boolean;
  /** The pane's folder, if any. */
  workspace?: HostKind;
}

/** The machine's trouble first; then the conversation's state (its finished reply with background work, history, an
 * unconfirmed state or an error as the sidebar has them, else the pane's status); without a conversation, the folder's
 * kind of connection, or offline without a folder. The label is always the state's own message. */
export function connectionStatus({ machine, navigation, status, sleeping, chat, workspace }: ConnectionStatusInput): { state: ConnectionState; label: MessageKey } {
  if (machine) return { state: machine, label: machineLabels[machine] };
  if (!chat) {
    if (!workspace) return { state: 'offline', label: 'app.statusOffline' };
    return workspace === 'ssh' ? { state: 'ssh', label: 'app.sshConnection' } : { state: 'local', label: 'app.localConnection' };
  }
  if (navigation?.kind === 'history') return { state: 'history', label: 'app.history' };
  if (navigation?.kind === 'unknown') return { state: 'unknown', label: 'app.statusUnconfirmed' };
  if (navigation?.kind === 'error') return { state: 'error', label: 'app.sessionError' };
  if (navigation?.background) return { state: 'background', label: 'app.replyComplete' };
  if (sleeping || navigation?.sleeping) return { state: 'sleeping', label: 'app.statusSleeping' };
  return { state: status, label: sessionLabels[status] };
}
