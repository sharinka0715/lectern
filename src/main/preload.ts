import { contextBridge, ipcRenderer, webUtils } from 'electron';
import { retainSnapshotKeys, SnapshotWireReceiver, type SnapshotWireEvent } from '../shared/snapshot-wire';
import type { ChatView, DesktopAPI, LocaleState, MenuAction, SessionSnapshot, SidebarStatusUpdate, SshLoginPrompt, TerminalFrameEvent } from '../shared/types';
import type { UpdateState } from '../shared/update-check';
import type { QuitPrompt } from '../shared/quit';
import type { PetTarget } from '../shared/pet';
// macOS can reopen a closed window from its menu before React mounts.
const menuListeners = new Set<(action: MenuAction) => void>();
let pendingMenuAction: MenuAction | undefined;
ipcRenderer.on('lectern:menu-action', (_event, action: MenuAction) => {
  if (!menuListeners.size) pendingMenuAction = action;
  else menuListeners.forEach(listener => listener(action));
});
const snapshotWire = new SnapshotWireReceiver();
const snapshotListeners = new Set<(snapshot: SessionSnapshot) => void>();
const snapshotWireListeners = new Map<(packet: SnapshotWireEvent) => void, Map<string, number>>();
ipcRenderer.on('lectern:snapshot', (_event, raw: SnapshotWireEvent | SessionSnapshot) => {
  const hydrated = snapshotWire.decode(raw);
  if (raw && '_keepSnapshots' in raw) {
    for (const [listener, seen] of snapshotWireListeners) {
      retainSnapshotKeys(seen, raw._keepSnapshots);
      listener(raw);
    }
    return;
  }
  if (!hydrated) return;
  for (const listener of snapshotListeners) listener(hydrated);
  for (const [listener, seen] of snapshotWireListeners) listener(snapshotWire.forwardFor(seen, raw, hydrated));
});
const api: DesktopAPI = {
  onWindowReadable: callback => {
    // Subscribe first: a late initial response must not undo a newer blur/hide.
    let initial = true;
    const listener = (_: Electron.IpcRendererEvent, readable: boolean, shown: boolean) => {
      initial = false;
      callback(readable, shown);
    };
    ipcRenderer.on('lectern:window-readable', listener);
    void ipcRenderer.invoke('lectern:windowReadable').then(value => {
      if (initial) callback(value.readable === true, value.shown === true);
    }).catch(() => {});
    return () => { initial = false; ipcRenderer.removeListener('lectern:window-readable', listener); };
  },
  onMenuAction: callback => {
    menuListeners.add(callback);
    if (pendingMenuAction) {
      const action = pendingMenuAction;
      pendingMenuAction = undefined;
      callback(action);
    }
    return () => { menuListeners.delete(callback); };
  },
  info: () => ipcRenderer.invoke('lectern:info'),
  onGpuCompositing: callback => {
    const listener = (_: Electron.IpcRendererEvent, enabled: boolean) => callback(enabled === true);
    ipcRenderer.on('lectern:gpu-compositing', listener);
    return () => { ipcRenderer.removeListener('lectern:gpu-compositing', listener); };
  },
  onOpenSession: callback => {
    const listener = (_: Electron.IpcRendererEvent, target: PetTarget) => callback(target);
    ipcRenderer.on('lectern:open-session', listener);
    return () => { ipcRenderer.removeListener('lectern:open-session', listener); };
  },
  onPetFallback: callback => {
    const listener = (_: Electron.IpcRendererEvent, missingKey: string) => callback(missingKey);
    ipcRenderer.on('lectern:pet-fallback', listener);
    return () => { ipcRenderer.removeListener('lectern:pet-fallback', listener); };
  },
  listPets: () => ipcRenderer.invoke('lectern:listPets'),
  importPet: () => ipcRenderer.invoke('lectern:importPet'),
  exportPet: key => ipcRenderer.invoke('lectern:exportPet', key),
  removePet: key => ipcRenderer.invoke('lectern:removePet', key),
  setPetPreferences: prefs => ipcRenderer.invoke('lectern:setPetPreferences', prefs),
  setPetSummary: summary => ipcRenderer.invoke('lectern:setPetSummary', summary),
  resetPetPosition: () => ipcRenderer.invoke('lectern:resetPetPosition'),
  localeState: () => ipcRenderer.invoke('lectern:localeState'),
  setLocalePreference: preference => ipcRenderer.invoke('lectern:setLocalePreference', preference),
  onLocaleChange: callback => {
    const listener = (_: Electron.IpcRendererEvent, state: LocaleState) => callback(state);
    ipcRenderer.on('lectern:locale', listener);
    return () => { ipcRenderer.removeListener('lectern:locale', listener); };
  },
  setWindowTheme: theme => ipcRenderer.invoke('lectern:setWindowTheme', theme),
  setWindowColors: colors => ipcRenderer.invoke('lectern:setWindowColors', colors),
  exportThemeFile: (suggestedName, content) => ipcRenderer.invoke('lectern:exportThemeFile', suggestedName, content),
  importThemeFile: () => ipcRenderer.invoke('lectern:importThemeFile'),
  diagnosticsInfo: () => ipcRenderer.invoke('lectern:diagnosticsInfo'),
  setDiagnosticContent: enabled => ipcRenderer.invoke('lectern:setDiagnosticContent', enabled),
  openDiagnosticsDirectory: () => ipcRenderer.invoke('lectern:openDiagnosticsDirectory'),
  markDiagnosticIncident: note => ipcRenderer.invoke('lectern:markDiagnosticIncident', note),
  reportRendererDiagnostic: report => ipcRenderer.invoke('lectern:reportRendererDiagnostic', report),
  listWorkspaces: () => ipcRenderer.invoke('lectern:listWorkspaces'),
  discoverHistoryProjects: target => ipcRenderer.invoke('lectern:discoverHistoryProjects', target),
  saveWorkspace: workspace => ipcRenderer.invoke('lectern:saveWorkspace', workspace),
  removeWorkspace: id => ipcRenderer.invoke('lectern:removeWorkspace', id),
  enableHistoryScan: id => ipcRenderer.invoke('lectern:enableHistoryScan', id),
  listWorkspaceDirectories: (target, path, offset) => ipcRenderer.invoke('lectern:listWorkspaceDirectories', target, path, offset),
  createWorkspaceDirectory: (target, parentPath, name) => ipcRenderer.invoke('lectern:createWorkspaceDirectory', target, parentPath, name),
  listSshConfigHosts: () => ipcRenderer.invoke('lectern:listSshConfigHosts'),
  setLaunchPreferences: preferences => ipcRenderer.invoke('lectern:setLaunchPreferences', preferences),
  setUltracode: (workspaceId, sessionId, on) => ipcRenderer.invoke('lectern:setUltracode', workspaceId, sessionId, on),
  revealWorkspace: workspaceId => ipcRenderer.invoke('lectern:revealWorkspace', workspaceId),
  sshLogin: (loginId, target) => ipcRenderer.invoke('lectern:sshLogin', loginId, target),
  answerSshLogin: (loginId, promptId, answer) => ipcRenderer.invoke('lectern:answerSshLogin', loginId, promptId, answer),
  checkSshConnection: target => ipcRenderer.invoke('lectern:checkSshConnection', target),
  connectSsh: target => ipcRenderer.invoke('lectern:connectSsh', target),
  sshMasterState: target => ipcRenderer.invoke('lectern:sshMasterState', target),
  disconnectSsh: (target, confirmed) => ipcRenderer.invoke('lectern:disconnectSsh', target, confirmed === true),
  checkHost: (target, force) => ipcRenderer.invoke('lectern:checkHost', target, force === true),
  cliPaths: () => ipcRenderer.invoke('lectern:cliPaths'),
  setCliPaths: (target, paths) => ipcRenderer.invoke('lectern:setCliPaths', target, paths),
  usageReport: () => ipcRenderer.invoke('lectern:usageReport'),
  refreshUsage: (endpoints, force) => ipcRenderer.invoke('lectern:refreshUsage', endpoints, force === true),
  onUsageChanged: callback => {
    const listener = (_: Electron.IpcRendererEvent, report: Parameters<typeof callback>[0]) => callback(report);
    ipcRenderer.on('lectern:usage', listener);
    return () => { ipcRenderer.removeListener('lectern:usage', listener); };
  },
  accountsState: () => ipcRenderer.invoke('lectern:accountsState'),
  onAccountsChanged: callback => {
    const listener = (_: Electron.IpcRendererEvent, state: Parameters<typeof callback>[0]) => callback(state);
    ipcRenderer.on('lectern:accounts', listener);
    return () => { ipcRenderer.removeListener('lectern:accounts', listener); };
  },
  onAccountsProgress: callback => {
    const listener = (_: Electron.IpcRendererEvent, update: Parameters<typeof callback>[0]) => callback(update);
    ipcRenderer.on('lectern:accounts-progress', listener);
    return () => { ipcRenderer.removeListener('lectern:accounts-progress', listener); };
  },
  refreshAccounts: (endpoints, clis) => ipcRenderer.invoke('lectern:refreshAccounts', endpoints, clis),
  claudeQuotaState: () => ipcRenderer.invoke('lectern:claudeQuotaState'),
  onClaudeQuotaChanged: callback => {
    const listener = (_: Electron.IpcRendererEvent, state: Parameters<typeof callback>[0]) => callback(state);
    ipcRenderer.on('lectern:claude-quota', listener);
    return () => { ipcRenderer.removeListener('lectern:claude-quota', listener); };
  },
  refreshClaudeQuota: endpoints => ipcRenderer.invoke('lectern:refreshClaudeQuota', endpoints),
  accountConversations: (target, cli) => ipcRenderer.invoke('lectern:accountConversations', target, cli),
  closeAccountConversation: conversation => ipcRenderer.invoke('lectern:closeAccountConversation', conversation),
  scanAccountProcesses: (target, cli) => ipcRenderer.invoke('lectern:scanAccountProcesses', target, cli),
  switchAccount: (op, target, cli, key) => ipcRenderer.invoke('lectern:switchAccount', op, target, cli, key),
  beginAccountLogin: (op, target, cli) => ipcRenderer.invoke('lectern:beginAccountLogin', op, target, cli),
  checkAccountLogin: (target, cli) => ipcRenderer.invoke('lectern:checkAccountLogin', target, cli),
  cancelAccountLogin: (op, target, cli, keep) => ipcRenderer.invoke('lectern:cancelAccountLogin', op, target, cli, keep),
  recoverAccountSwitch: (op, target, cli) => ipcRenderer.invoke('lectern:recoverAccountSwitch', op, target, cli),
  forgetAccount: (target, cli, key) => ipcRenderer.invoke('lectern:forgetAccount', target, cli, key),
  cancelSshLogin: loginId => ipcRenderer.invoke('lectern:cancelSshLogin', loginId),
  onSshLoginPrompt: callback => {
    const listener = (_: Electron.IpcRendererEvent, prompt: SshLoginPrompt) => callback(prompt);
    ipcRenderer.on('lectern:ssh-login-prompt', listener);
    return () => { ipcRenderer.removeListener('lectern:ssh-login-prompt', listener); };
  },
  copyText: text => ipcRenderer.invoke('lectern:copyText', text),
  copyImage: png => ipcRenderer.invoke('lectern:copyImage', png),
  gitChanges: (ws, explicit) => ipcRenderer.invoke('lectern:gitChanges', ws, explicit === true),
  pathForFile: file => { try { return webUtils.getPathForFile(file); } catch { return ''; } },
  uploadAttachment: (ws, name, data) => ipcRenderer.invoke('lectern:uploadAttachment', ws, name, data),
  previewInlineImage: (id, path, document) => ipcRenderer.invoke('lectern:previewInlineImage', id, path, document),
  previewInlineImageThumbnail: (id, path, document) => ipcRenderer.invoke('lectern:previewInlineImageThumbnail', id, path, document),
  completeComposer: (id, view, request, query) => ipcRenderer.invoke('lectern:completeComposer', id, view, request, query),
  cancelComposerCompletion: (view, request) => ipcRenderer.invoke('lectern:cancelComposerCompletion', view, request),
  prefetchFileIndex: id => ipcRenderer.invoke('lectern:prefetchFileIndex', id),
  onModelCatalogUpdated: callback => {
    const listener = () => callback();
    ipcRenderer.on('lectern:model-catalog', listener);
    return () => { ipcRenderer.removeListener('lectern:model-catalog', listener); };
  },
  onFileIndexUpdated: callback => {
    const listener = (_: Electron.IpcRendererEvent, workspaceId: string) => callback(workspaceId);
    ipcRenderer.on('lectern:file-index', listener);
    return () => { ipcRenderer.removeListener('lectern:file-index', listener); };
  },
  previewMessageAttachment: (ws, sid, id) => ipcRenderer.invoke('lectern:previewMessageAttachment', ws, sid, id),
  previewMessageAttachmentThumbnail: (ws, sid, id) => ipcRenderer.invoke('lectern:previewMessageAttachmentThumbnail', ws, sid, id),
  downloadMessageAttachment: (ws, sid, id, options) => ipcRenderer.invoke('lectern:downloadMessageAttachment', ws, sid, id, options),
  resolveArtifactReferences: (id, paths, identity) => ipcRenderer.invoke('lectern:resolveArtifactReferences', id, paths, identity),
  listArtifactDirectory: (id, path, offset) => ipcRenderer.invoke('lectern:listArtifactDirectory', id, path, offset),
  previewArtifact: (id, path, whole) => ipcRenderer.invoke('lectern:previewArtifact', id, path, whole),
  downloadArtifact: (id, path, options) => ipcRenderer.invoke('lectern:downloadArtifact', id, path, options),
  openArtifactExternal: (id, path) => ipcRenderer.invoke('lectern:openArtifactExternal', id, path),
  getDownloads: () => ipcRenderer.invoke('lectern:getDownloads'),
  onDownloads: callback => {
    const listener = (_: Electron.IpcRendererEvent, items: import('../shared/downloads').DownloadItem[]) => callback(items);
    ipcRenderer.on('lectern:downloads', listener);
    return () => { ipcRenderer.removeListener('lectern:downloads', listener); };
  },
  cancelDownload: id => ipcRenderer.invoke('lectern:cancelDownload', id),
  openDownloadedFile: id => ipcRenderer.invoke('lectern:openDownloadedFile', id),
  revealDownloadedFile: id => ipcRenderer.invoke('lectern:revealDownloadedFile', id),
  openDownloadsFolder: () => ipcRenderer.invoke('lectern:openDownloadsFolder'),
  dismissDownload: id => ipcRenderer.invoke('lectern:dismissDownload', id),
  clearDownloads: () => ipcRenderer.invoke('lectern:clearDownloads'),
  revealArtifact: (id, path) => ipcRenderer.invoke('lectern:revealArtifact', id, path),
  openArtifactInVsCode: (id, path, options) => ipcRenderer.invoke('lectern:openArtifactInVsCode', id, path, options),
  onFolderReadStarted: callback => {
    const listener = (_: Electron.IpcRendererEvent, id: string, at: number) => callback(id, at);
    ipcRenderer.on('lectern:folder-read-started', listener);
    return () => { ipcRenderer.removeListener('lectern:folder-read-started', listener); };
  },
  joinFolderRead: (workspace, baselines) => ipcRenderer.invoke('lectern:joinFolderRead', workspace, baselines),
  discover: (id, baselines) => ipcRenderer.invoke('lectern:discover', id, baselines),
  createSession: (id, options) => ipcRenderer.invoke('lectern:createSession', id, options),
  modelCatalog: (id, retry, file) => ipcRenderer.invoke('lectern:modelCatalog', id, retry, file),
  getConversationSettings: (id, session) => ipcRenderer.invoke('lectern:getConversationSettings', id, session),
  inspectConversationSettings: (id, file, options) => ipcRenderer.invoke('lectern:inspectConversationSettings', id, file, options),
  validateConversationSettings: (id, file) => ipcRenderer.invoke('lectern:validateConversationSettings', id, file),
  saveConversationSettings: (id, session, file) => ipcRenderer.invoke('lectern:saveConversationSettings', id, session, file),
  recentSettingsFiles: id => ipcRenderer.invoke('lectern:recentSettingsFiles', id),
  rememberSettingsFile: (id, file, remove) => ipcRenderer.invoke('lectern:rememberSettingsFile', id, file, remove),
  defaultSettingsFiles: () => ipcRenderer.invoke('lectern:defaultSettingsFiles'),
  setDefaultSettingsFiles: (target, files) => ipcRenderer.invoke('lectern:setDefaultSettingsFiles', target, files),
  recentSettingsFilesForMachine: target => ipcRenderer.invoke('lectern:recentSettingsFilesForMachine', target),
  renameSession: (id, session, title) => ipcRenderer.invoke('lectern:renameSession', id, session, title),
  setTerminalVisible: (id, sid, visible, view) => ipcRenderer.invoke('lectern:setTerminalVisible', id, sid, visible, view),
  closeSession: (id, sid, pane, pid) => ipcRenderer.invoke('lectern:closeSession', id, sid, pane, pid),
  resumeSession: (id, session, nonce, options) => ipcRenderer.invoke('lectern:resumeSession', id, session, nonce, options),
  forkSession: (id, session, pane, pid) => ipcRenderer.invoke('lectern:forkSession', id, session, pane, pid),
  bindSession: (id, session, pane) => ipcRenderer.invoke('lectern:bindSession', id, session, pane),
  watchSession: (id: string, session: string, view?: ChatView, delivery?: 'events') =>
    ipcRenderer.invoke('lectern:watchSession', id, session, view, delivery),
  reloadSession: (id: string, session: string, view?: ChatView, delivery?: 'events') =>
    ipcRenderer.invoke('lectern:reloadSession', id, session, view, delivery),
  prefetchSession: (id, session) => ipcRenderer.invoke('lectern:prefetchSession', id, session),
  setOpenChats: chats => ipcRenderer.invoke('lectern:setOpenChats', chats),
  loadEarlierMessages: (id: string, session: string, cursor: string, sizeMiB?: number, delivery?: 'events') =>
    ipcRenderer.invoke('lectern:loadEarlierMessages', id, session, cursor, sizeMiB, delivery),
  turnIndex: (id, session) => ipcRenderer.invoke('lectern:turnIndex', id, session),
  loadThroughTurn: (id: string, session: string, uuid: string, sizeMiB?: number, delivery?: 'events') =>
    ipcRenderer.invoke('lectern:loadThroughTurn', id, session, uuid, sizeMiB, delivery),
  readHandoffHistory: (ws, tip, source, cursor, size, view) => ipcRenderer.invoke('lectern:readHandoffHistory', ws, tip, source, cursor, size, view),
  releaseHandoffHistory: (ws, tip, view) => ipcRenderer.invoke('lectern:releaseHandoffHistory', ws, tip, view),
  listSubagents: (id, session) => ipcRenderer.invoke('lectern:listSubagents', id, session),
  readSubagent: (id, session, agent, request, view) => ipcRenderer.invoke('lectern:readSubagent', id, session, agent, request, view),
  releaseSubagents: (id, session, view) => ipcRenderer.invoke('lectern:releaseSubagents', id, session, view),
  readTaskOutput: (id, session, tool, request, view) => ipcRenderer.invoke('lectern:readTaskOutput', id, session, tool, request, view),
  releaseTaskOutputs: (id, session, view) => ipcRenderer.invoke('lectern:releaseTaskOutputs', id, session, view),
  readWatchedSnapshot: (id, session, view) => ipcRenderer.invoke('lectern:readWatchedSnapshot', id, session, view),
  unwatchSession: view => ipcRenderer.invoke('lectern:unwatchSession', view),
  answerQuestion: (id, session, pane, pid, token, action) => ipcRenderer.invoke('lectern:answerQuestion', id, session, pane, pid, token, action),
  answerAsyncQuestion: (id, session, pane, pid, target, action) => ipcRenderer.invoke('lectern:answerAsyncQuestion', id, session, pane, pid, target, action),
  answerPermission: (id, session, pane, pid, token, action) => ipcRenderer.invoke('lectern:answerPermission', id, session, pane, pid, token, action),
  turnAction: (id, session, pane, pid, action) => ipcRenderer.invoke('lectern:turnAction', id, session, pane, pid, action),
  sendMessage: (id, session, text) => ipcRenderer.invoke('lectern:sendMessage', id, session, text),
  sendKey: (id, session, key) => ipcRenderer.invoke('lectern:sendKey', id, session, key),
  setTerminalControl: (id, session, enabled, token) => ipcRenderer.invoke('lectern:setTerminalControl', id, session, enabled, token),
  sendTerminalInput: (id, session, token, input) => ipcRenderer.invoke('lectern:sendTerminalInput', id, session, token, input),
  getDirectoryTrust: (id, session) => ipcRenderer.invoke('lectern:getDirectoryTrust', id, session),
  respondDirectoryTrust: (id, session, token, decision) => ipcRenderer.invoke('lectern:respondDirectoryTrust', id, session, token, decision),
  getSessionSetting: (id, session, kind) => ipcRenderer.invoke('lectern:getSessionSetting', id, session, kind),
  setSessionSetting: (id, session, token, option, mode) => ipcRenderer.invoke('lectern:setSessionSetting', id, session, token, option, mode),
  onTerminalFrame: callback => {
    const listener = (_: Electron.IpcRendererEvent, event: TerminalFrameEvent) => callback(event);
    ipcRenderer.on('lectern:terminal-frame', listener);
    return () => { ipcRenderer.removeListener('lectern:terminal-frame', listener); };
  },
  onSnapshot: callback => {
    snapshotListeners.add(callback);
    return () => { snapshotListeners.delete(callback); };
  },
  onSnapshotWire: callback => {
    snapshotWireListeners.set(callback, new Map());
    return () => { snapshotWireListeners.delete(callback); };
  },
  onSidebarStatus: callback => {
    const listener = (_: Electron.IpcRendererEvent, update: SidebarStatusUpdate) => callback(update);
    ipcRenderer.on('lectern:sidebar-status', listener);
    void ipcRenderer.invoke('lectern:replaySidebarStatus').catch(() => {});
    return () => { ipcRenderer.removeListener('lectern:sidebar-status', listener); };
  },
  updateState: () => ipcRenderer.invoke('lectern:updateState'),
  checkForUpdates: () => ipcRenderer.invoke('lectern:checkForUpdates'),
  downloadUpdate: () => ipcRenderer.invoke('lectern:downloadUpdate'),
  cancelUpdateDownload: () => ipcRenderer.invoke('lectern:cancelUpdateDownload'),
  dismissUpdate: mode => ipcRenderer.invoke('lectern:dismissUpdate', mode),
  setUpdatePreferences: preferences => ipcRenderer.invoke('lectern:setUpdatePreferences', preferences),
  openDownloadedUpdate: () => ipcRenderer.invoke('lectern:openDownloadedUpdate'),
  revealDownloadedUpdate: () => ipcRenderer.invoke('lectern:revealDownloadedUpdate'),
  openUpdatePage: () => ipcRenderer.invoke('lectern:openUpdatePage'),
  onUpdateState: callback => {
    const listener = (_: Electron.IpcRendererEvent, state: UpdateState) => callback(state);
    ipcRenderer.on('lectern:update-state', listener);
    return () => { ipcRenderer.removeListener('lectern:update-state', listener); };
  },
  quitPrompt: () => ipcRenderer.invoke('lectern:quitPrompt'),
  onQuitPrompt: callback => {
    const listener = (_: Electron.IpcRendererEvent, prompt: QuitPrompt | null) => callback(prompt);
    ipcRenderer.on('lectern:quit-prompt', listener);
    return () => { ipcRenderer.removeListener('lectern:quit-prompt', listener); };
  },
  quitPromptShown: id => ipcRenderer.invoke('lectern:quitPromptShown', id),
  answerQuit: (id, answer, remember) => ipcRenderer.invoke('lectern:answerQuit', id, answer, remember === true),
  quitPreferences: () => ipcRenderer.invoke('lectern:quitPreferences'),
  setQuitPreferences: preferences => ipcRenderer.invoke('lectern:setQuitPreferences', preferences),
  sshConnectionPreferences: () => ipcRenderer.invoke('lectern:sshConnectionPreferences'),
  setSshConnectionPreferences: preferences => ipcRenderer.invoke('lectern:setSshConnectionPreferences', preferences),
  windowBootstrap: () => ipcRenderer.invoke('lectern:windowBootstrap'),
  reportWindowTabs: tabs => ipcRenderer.invoke('lectern:reportWindowTabs', tabs),
  listWindows: () => ipcRenderer.invoke('lectern:listWindows'),
  onWindowsChanged: callback => {
    const listener = (_: Electron.IpcRendererEvent, roster: Parameters<typeof callback>[0]) => callback(roster);
    ipcRenderer.on('lectern:windows-changed', listener);
    return () => { ipcRenderer.removeListener('lectern:windows-changed', listener); };
  },
  detachTabToWindow: payload => ipcRenderer.invoke('lectern:detachTabToWindow', payload),
  tabDragStart: payload => ipcRenderer.invoke('lectern:tabDragStart', payload),
  tabDragMove: payload => ipcRenderer.invoke('lectern:tabDragMove', payload),
  tabDragEnd: payload => ipcRenderer.invoke('lectern:tabDragEnd', payload),
  onTabDragHover: callback => {
    const listener = (_: Electron.IpcRendererEvent, event: Parameters<typeof callback>[0]) => callback(event);
    ipcRenderer.on('lectern:tab-drag-hover', listener);
    return () => { ipcRenderer.removeListener('lectern:tab-drag-hover', listener); };
  },
  holdTabTransfer: (workspaceId, sessionId) => ipcRenderer.invoke('lectern:holdTabTransfer', workspaceId, sessionId),
  openNewWindow: options => ipcRenderer.invoke('lectern:openNewWindow', options),
  focusWindowTab: (windowId, workspaceId, sessionId) => ipcRenderer.invoke('lectern:focusWindowTab', windowId, workspaceId, sessionId),
  moveTabToWindow: (targetWindowId, payload) => ipcRenderer.invoke('lectern:moveTabToWindow', targetWindowId, payload),
  removeTabFromWindow: (sourceWindowId, target) => ipcRenderer.invoke('lectern:removeTabFromWindow', sourceWindowId, target),
  closeCurrentWindow: () => ipcRenderer.invoke('lectern:closeCurrentWindow'),
  onActivateTab: callback => {
    const listener = (_: Electron.IpcRendererEvent, target: Parameters<typeof callback>[0]) => callback(target);
    ipcRenderer.on('lectern:activate-tab', listener);
    return () => { ipcRenderer.removeListener('lectern:activate-tab', listener); };
  },
  onReceiveTab: callback => {
    const listener = (_: Electron.IpcRendererEvent, payload: Parameters<typeof callback>[0]) => callback(payload);
    ipcRenderer.on('lectern:receive-tab', listener);
    return () => { ipcRenderer.removeListener('lectern:receive-tab', listener); };
  },
  onRemoveTab: callback => {
    const listener = (_: Electron.IpcRendererEvent, target: Parameters<typeof callback>[0]) => callback(target);
    ipcRenderer.on('lectern:remove-tab', listener);
    return () => { ipcRenderer.removeListener('lectern:remove-tab', listener); };
  },
  onWorkspacesChanged: callback => {
    const listener = () => callback();
    ipcRenderer.on('lectern:workspaces-changed', listener);
    return () => { ipcRenderer.removeListener('lectern:workspaces-changed', listener); };
  },
};
contextBridge.exposeInMainWorld('desktop', Object.freeze(api));
