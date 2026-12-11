import assert from 'node:assert/strict';
import test from 'node:test';
import { connectionStatus, type MachineTrouble } from '../src/renderer/connection-status';
import { sessionSidebarState } from '../src/renderer/sidebar-status';
import type { SessionInfo, SessionSnapshot } from '../src/shared/types';

const session: SessionInfo = { id: 'session', title: 'Conversation', path: '/history/session.jsonl', mapping: 'exact' };
const base: SessionSnapshot = { workspaceId: 'work', sessionId: session.id, messages: [], screen: '', status: 'idle', paneId: '%1' };
/** The breadcrumbs' tag for an open local conversation whose snapshot is `patch`, as App derives it. */
function open(patch: Partial<SessionSnapshot>) {
  const snapshot = { ...base, ...patch };
  const navigation = sessionSidebarState(session, { snapshot, selected: true });
  return connectionStatus({ navigation, status: snapshot.status, chat: true, workspace: 'local' });
}

test('replying and connected are the quiet states, with their own captions', () => {
  assert.deepEqual(open({ status: 'working' }), { state: 'working', label: 'app.statusWorking' });
  assert.deepEqual(open({}), { state: 'idle', label: 'app.statusIdle' });
  // Opening a conversation: no snapshot yet.
  assert.deepEqual(connectionStatus({ status: 'connecting', chat: true, workspace: 'ssh' }), { state: 'connecting', label: 'app.statusConnecting' });
});

test('a finished reply with background work still running', () => {
  assert.deepEqual(open({ background: 'subagent' }), { state: 'background', label: 'app.replyComplete' });
});

test('waiting for the user and errors', () => {
  assert.deepEqual(open({ status: 'waiting' }), { state: 'waiting', label: 'app.statusWaiting' });
  assert.deepEqual(open({ status: 'error', error: 'Ambiguous pane binding' }), { state: 'error', label: 'app.sessionError' });
  assert.deepEqual(open({ navigationStatus: 'error' }), { state: 'error', label: 'app.sessionError' });
  // The pane's own error without a sidebar state.
  assert.deepEqual(connectionStatus({ status: 'error', chat: true }), { state: 'error', label: 'app.statusError' });
});

test('history, an unconfirmed state and a lost connection are shown quietly', () => {
  assert.deepEqual(open({ paneId: undefined }), { state: 'history', label: 'app.history' });
  assert.deepEqual(open({ navigationStatus: 'unknown' }), { state: 'unknown', label: 'app.statusUnconfirmed' });
  // An offline snapshot is an unconfirmed state for the conversation, as in the sidebar.
  assert.deepEqual(open({ status: 'offline' }), { state: 'unknown', label: 'app.statusUnconfirmed' });
  assert.deepEqual(connectionStatus({ status: 'offline', chat: true }), { state: 'offline', label: 'app.statusOffline' });
});

test("the machine's own trouble comes before the conversation's state", () => {
  const labels: Record<MachineTrouble, string> = { login: 'sidebar.stateLogin', unreachable: 'sidebar.stateOffline',
    unsupported: 'sidebar.stateUnsupported', disconnected: 'prefs.sshDisconnected' };
  for (const [machine, label] of Object.entries(labels) as [MachineTrouble, string][]) {
    const navigation = sessionSidebarState(session, { snapshot: { ...base, status: 'working' }, selected: true });
    assert.deepEqual(connectionStatus({ machine, navigation, status: 'working', chat: true, workspace: 'ssh' }), { state: machine, label });
    assert.deepEqual(connectionStatus({ machine, status: 'offline', chat: false, workspace: 'ssh' }), { state: machine, label });
  }
});

test("without a conversation the tag names the folder's connection", () => {
  assert.deepEqual(connectionStatus({ status: 'offline', chat: false, workspace: 'local' }), { state: 'local', label: 'app.localConnection' });
  assert.deepEqual(connectionStatus({ status: 'offline', chat: false, workspace: 'ssh' }), { state: 'ssh', label: 'app.sshConnection' });
  assert.deepEqual(connectionStatus({ status: 'offline', chat: false }), { state: 'offline', label: 'app.statusOffline' });
});
