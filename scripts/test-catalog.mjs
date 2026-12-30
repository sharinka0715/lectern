/** Offline e2e scripts (scripts/<name>.mjs). None reaches a real model or SSH host. */
export const e2eScripts = [
  'e2e', 'conversation-settings-e2e', 'launch-options-e2e', 'workbench-ui-e2e', 'history-pagination-e2e', 'history-resume-bar-e2e', 'history-e2e',
  'history-images-e2e', 'handoff-history-ui-e2e', 'ssh-harness-e2e', 'ssh-ui-e2e', 'ssh-status-ui-e2e', 'ssh-login-ui-e2e', 'ssh-persistence-ui-e2e', 'host-check-e2e',
  'ssh-config-import-e2e', 'sidebar-notifications-e2e', 'sidebar-paging-e2e', 'sidebar-layout-e2e', 'sidebar-split-e2e', 'chat-tabs-e2e', 'chat-tabs-reading-e2e', 'sidebar-folds-e2e', 'merged-sidebar-e2e',
  'titlebar-ui-e2e', 'multi-window-chrome-e2e', 'manual-ui-e2e', 'artifacts-ui-e2e', 'html-preview-e2e', 'chat-image-thumbnail-e2e', 'flowchart-ui-e2e', 'settings-e2e',
  'question-ui-e2e', 'permission-early-e2e', 'trust-ui-e2e', 'session-rename-ui-e2e', 'saved-history-ui-e2e', 'conversation-load-e2e', 'release-notes-ui-e2e',
  'update-ui-e2e', 'i18n-ui-e2e', 'composer-completion-ui', 'file-index-e2e', 'conversation-progress-ui', 'goal-status-ui-e2e', 'context-menu-e2e',
  'scroll-anchor-e2e', 'conversation-search-e2e', 'turn-rail-e2e', 'bang-command-e2e', 'content-fade-e2e', 'attachment-ui-e2e', 'composer-chips-e2e', 'composer-focus-e2e',
  'attachment-thumbnail-e2e', 'subagent-column-e2e', 'task-column-e2e', 'activity-float-e2e', 'side-panel-e2e', 'vscode-open-e2e', 'quit-dialog-e2e', 'time-zone-e2e', 'usage-e2e',
  // These start the installed Claude Code against a loopback fake model (no real request).
  'foreground-shell-e2e', 'permission-ui-e2e', 'native-dialog-ui-e2e', 'question-early-e2e', 'background-work-e2e', 'cache-ttl-e2e',
  // The same two with Settings → Session's recording hooks on.
  'question-early-hooks-e2e', 'permission-hooks-e2e',
  'native-branch-ui', 'native-mode-matrix', 'theme-ui-e2e',
  'pet-ui-e2e',
  'tray-ui-e2e',
  'sidebar-pins-e2e',
  // The installed Antigravity CLI against a loopback fake model gateway (no real request).
  'agy-ui-e2e',
  'agy-models-e2e',
  'agy-commands-e2e',
  'agy-rewind-e2e',
  'agy-unread-e2e',
  'agy-schedule-e2e',
  'agy-gateway-effort-e2e',
  'agy-composer-e2e',
  'agy-transcript-e2e',
  'agent-tabs-e2e',
  // The installed Codex CLI against a loopback fake service (no real request).
  'codex-ui-e2e',
  'codex-dialogs-e2e',
  'codex-commands-e2e',
  'codex-activity-e2e',
  'codex-composer-e2e',
  'codex-display-e2e',
  'codex-reads-e2e',
  'codex-settings-e2e',
  'codex-persistent-e2e',
  // Codex account switching against the same fake service (forged sign-ins).
  'accounts-e2e',
];
export const usesTsx = new Set(['native-branch-ui', 'native-mode-matrix', 'ssh-harness-e2e']);
export const needsClaude = new Set(['native-branch-ui', 'native-mode-matrix', 'ssh-harness-e2e', 'foreground-shell-e2e', 'permission-ui-e2e', 'native-dialog-ui-e2e', 'question-early-e2e', 'background-work-e2e', 'cache-ttl-e2e',
  'question-early-hooks-e2e', 'permission-hooks-e2e']);

export function e2eCommand(name) {
  // Disconnect with replies pending on turns 1 and 3, then send again
  // after each recovery. Standalone runs default to an uninterrupted link.
  const args = name === 'ssh-harness-e2e' ? ['--reconnect-every', '2', '--jitter', '--profile'] : [];
  return [process.execPath, ...(usesTsx.has(name) ? ['--import', 'tsx'] : []), `scripts/${name}.mjs`, ...args];
}
