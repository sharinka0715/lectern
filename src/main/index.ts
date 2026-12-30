import { sanitizeReadingPosition } from '../shared/reading-position';
import { ConversationSettingsStore } from './conversation-settings-store';
import { app, BrowserWindow, clipboard, ClipboardItem, dialog, ipcMain, Menu, nativeImage, nativeTheme, powerMonitor, protocol, screen, session, shell, Tray, type MessageBoxOptions } from 'electron';
import { editMenuItems } from './edit-menu';
import { artifactMediaType } from '../backend/artifact-media';
import path from 'node:path';
import os from 'node:os';
import { mkdir, open, readFile, writeFile, rename, rm } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { Backend, validateWorkspace, WorkspaceChangedError } from '../backend';
import { HistoryIndexDiskStore } from '../backend/history-index-disk-store';
import { installSilentWindows, silentWindowsRequested } from './silent-windows';
import { watchGpuCompositing } from './gpu-compositing';
import { glassOverride } from '../shared/glass';
import { installApplicationMenu } from './application-menu';
import { closeAction, type ShutdownState } from './close-to-tray';
import { PetLibrary } from './pet-library';
import { PetWindow } from './pet-window';
import { initializeLocale, localeState, setLocalePreference } from './locale';
import { onLocaleChange, t } from '../shared/i18n';
import { Controller } from './controller';
import { SessionViews } from './session-views';
import { WorkspaceStore } from './store';
import { ArtifactAccess } from './artifact-access';
import { DownloadManager } from './download-manager';
import { isUnsafeAutoOpenFilename, type DownloadOptions } from '../shared/downloads';
import { allowHtmlPreviewRequest, HTML_PREVIEW_SCHEME, HtmlPreviewRegistry, previewFrameNavigation } from './html-preview';
import { allowMediaPreviewRequest, MEDIA_PREVIEW_SCHEME, MediaPreviewRegistry } from './media-preview';
import { assertVsCodeSshPortCompatible, buildVsCodeArgs, detectVsCode, launchVsCode } from './vscode';
import { SessionSettingsCache } from './session-settings-cache';
import { SessionSettingsDiskStore } from './session-settings-disk-store';
import { attachmentBytes, attachmentPreview, AttachmentThumbnails } from './message-attachment';
import { setupDemo } from './demo';
import { readSshConfigHosts } from './ssh-config-hosts';
import { createUpdates } from './updates';
import { routeExternalLinks } from './external-links';
import { isAppUrl, rendererPermission } from './renderer-permissions';
import { knownUnreachable, QuitFlow, summarizeRunning, quitPromptEnabled, withDeadline, type FolderCheck, type QuitReason } from './quit-guard';
import { QuitSettings } from './quit-settings';
import { AccountsStore } from './accounts-store';
import { AccountsService } from './accounts-service';
import { ClaudeQuotaService, ClaudeQuotaStore } from './claude-quota-service';
import { isAccountCli, type AccountCli, type AccountConversation } from '../shared/accounts';
import { endpointKey } from '../shared/quit';
import { SshSettings } from './ssh-settings';
import { CliPathsStore } from './cli-paths-store';
import { UsageService } from './usage-service';
import { quitActivityText, quitAnswers, quitGroups, quitIdle, quitTitle, quitWords, type QuitAnswer, type QuitPrompt } from '../shared/quit';
import { SnapshotWireSender } from '../shared/snapshot-wire';
import type { DetachedTabPayload, MenuAction, RendererDiagnostic, SessionSnapshot, SshLoginTarget, TabDragMovePayload, TabDragStartPayload, ViewSlot, WindowBootstrap, WindowTabSummary, Workspace, WorkspaceEndpoint } from '../shared/types';
import { computeDetachedBounds, findTabBarDropTarget, scopedViewSlot, WindowCoordinator, type ManagedWindowRecord, type WindowRect } from './window-manager';
import { TabDragCoordinator } from './tab-drag';
import { sessionSettingsTarget } from '../shared/session-setting-ticket';
import { maxAttachmentBytes } from '../shared/attachments';
import { sshOnly, sshOnlyMessage } from '../shared/supported-targets';
import { launchPreferences } from '../shared/prompt-cache';
import { maxThemeFileBytes, themeFilename } from '../shared/theme/theme-file';
import { loadWindowColors, saveWindowColors, validateWindowColors } from './window-colors';
import { configureDiagnostics, diagnostic, errorDetails, getDiagnosticsInfo, setDiagnosticContent, flushDiagnostics, closeDiagnostics } from '../diagnostics';

app.setName('Lectern');
// Allow completion chimes to play even when all Lectern windows are minimized, occluded, or hidden in the background.
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
if (process.platform === 'win32') app.setAppUserModelId('dev.lectern.desktop');
protocol.registerSchemesAsPrivileged([
  { scheme: 'lectern-pet', privileges: { standard: true, secure: true, supportFetchAPI: true } },
  { scheme: HTML_PREVIEW_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true } },
  { scheme: MEDIA_PREVIEW_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true } },
]);

const appIcon = app.isPackaged
  ? path.join(process.resourcesPath, process.platform === 'win32' ? 'lectern.ico' : 'lectern.png')
  : path.join(app.getAppPath(), process.platform === 'win32' ? 'build/lectern.ico' : 'build/icons/512x512.png');

function trayIcon() {
  if (process.platform === 'win32') return appIcon;
  const resources = app.isPackaged ? process.resourcesPath : path.join(app.getAppPath(), 'build');
  if (process.platform !== 'darwin') return path.join(resources, 'icons/32x32.png');
  const image = nativeImage.createFromPath(path.join(resources, 'tray/trayTemplate.png'));
  image.setTemplateImage(true);
  return image;
}

// Finder-launched apps do not inherit interactive shell PATH.
if (process.platform !== 'win32') {
  const additions = ['/opt/homebrew/bin', '/usr/local/bin', path.join(app.getPath('home'), '.local/bin')];
  process.env.PATH = [...new Set([...(process.env.PATH ?? '').split(path.delimiter), ...additions])].join(path.delimiter);
}
const demo = process.argv.includes('--demo');
if (process.env.LECTERN_USER_DATA) app.setPath('userData', process.env.LECTERN_USER_DATA);
// Before `ready`: Chromium takes the language from a command-line switch.
initializeLocale();
const ownsProfile = app.requestSingleInstanceLock();
let controller: Controller;
let controllers: SessionViews;
let artifactAccess: ArtifactAccess;
const windowCoordinator = new WindowCoordinator();
const managedWindows = new Map<string, BrowserWindow>();
let tabDrag: TabDragCoordinator | undefined;
let window: BrowserWindow | undefined;
let hideAfterFullScreen = false;
let tray: Tray | undefined;
let petWindow: PetWindow | undefined;
let cleanup: (() => Promise<void>) | undefined;
let stopUpdates: (() => Promise<void>) | undefined;
// Quitting: the dialog flow (quit-guard.ts), then cleanup. "done" lets the final app.quit() through.
let quitFlow: QuitFlow | undefined;
let quitSettings: QuitSettings | undefined;
let sshSettings: SshSettings | undefined;
let cliPathsStore: CliPathsStore | undefined;
let usage: UsageService | undefined;
let accountsStore: AccountsStore | undefined;
let accounts: AccountsService | undefined;
let claudeQuotaStore: ClaudeQuotaStore | undefined;
let claudeQuota: ClaudeQuotaService | undefined;
let shutdownState: ShutdownState = 'running';
// Logging out or shutting down: never ask, never hold a window open.
let systemEnding = false;
let installerOpenedAt = 0;
let quitAcked = 0, quitShownId = 0;
const quitTimers = new Map<number, ReturnType<typeof setTimeout>>();
const quitCheckMs = 3000;
// Playwright drives the app: quitting asks only when the test sets LECTERN_QUIT_PROMPT=1.
const automatedRun = app.commandLine.hasSwitch('remote-debugging-port') || process.env.LECTERN_SILENT_WINDOWS === '1';
const themeTest = automatedRun ? { exportPath: undefined as string | undefined, importPath: undefined as string | undefined } : undefined;
if (themeTest) Object.assign(globalThis, { __lecternThemeTest: themeTest });
const windowColorsFile = path.join(app.getPath('userData'), 'window-colors.json');
let windowColors = loadWindowColors(windowColorsFile);
const devUrl = !app.isPackaged ? process.env.LECTERN_DEV_URL : undefined;
let rendererReports = 0;
let rendererReportWindow = 0;
let settingsWrite: Promise<void> = Promise.resolve();

async function initializeDiagnostics() {
  let captureContent = true; // The user explicitly requested original screen/JSONL capture.
  try {
    const settings = JSON.parse(await readFile(path.join(app.getPath('userData'), 'diagnostics-settings.json'), 'utf8'));
    if (typeof settings.captureContent === 'boolean') captureContent = settings.captureContent;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.error('Could not load diagnostic preferences');
  }
  if (process.env.LECTERN_DIAGNOSTIC_CONTENT === '0') captureContent = false;
  if (process.env.LECTERN_DIAGNOSTIC_CONTENT === '1') captureContent = true;
  // LECTERN_LOG_MAX_FILES: how many rotated files to keep (the compatibility matrix keeps a whole run's).
  const maxFiles = Number(process.env.LECTERN_LOG_MAX_FILES);
  configureDiagnostics({ directory: process.env.LECTERN_LOG_DIR || path.join(app.getPath('userData'), 'diagnostics'), captureContent,
    ...(Number.isSafeInteger(maxFiles) && maxFiles > 0 && { maxFiles }) });
  diagnostic.event('app.start', {
    version: app.getVersion(), platform: process.platform, arch: process.arch,
    electron: process.versions.electron, node: process.versions.node,
    packaged: app.isPackaged, demo, pid: process.pid, captureContent,
  }, 'info');
}

async function updateDiagnosticContent(enabled: boolean) {
  if (typeof enabled !== 'boolean') throw new Error('Invalid diagnostic capture option');
  const info = setDiagnosticContent(enabled);
  const content = JSON.stringify({ captureContent: enabled }, null, 2);
  settingsWrite = settingsWrite.catch(() => {}).then(async () => {
    const directory = app.getPath('userData');
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const file = path.join(directory, 'diagnostics-settings.json');
    await writeFile(file + '.tmp', content, { mode: 0o600 });
    await rename(file + '.tmp', file);
  });
  await settingsWrite;
  return info;
}

function reportRenderer(value: RendererDiagnostic) {
  if (!value || typeof value !== 'object' || !['error', 'unhandledrejection', 'render', 'action'].includes(value.kind)) throw new Error('Invalid renderer diagnostic');
  const now = Date.now();
  if (now - rendererReportWindow > 1000) { rendererReportWindow = now; rendererReports = 0; }
  if (++rendererReports > 50) {
    if (rendererReports === 51) diagnostic.event('renderer.rate_limited', {}, 'warn');
    return;
  }
  const data: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value.data ?? {}).slice(0, 32)) {
    if (['string', 'number', 'boolean'].includes(typeof item)) data[key.slice(0, 80)] = typeof item === 'string' ? item.slice(0, 2048) : item;
  }
  diagnostic.scope({ workspaceId: String(value.workspaceId ?? '').slice(0, 120), sessionId: String(value.sessionId ?? '').slice(0, 120) }, () => {
    diagnostic.event(`renderer.${value.kind}`, {
      message: String(value.message ?? '').slice(0, 4096), stack: typeof value.stack === 'string' ? value.stack.slice(0, 16384) : undefined, data,
    }, value.kind === 'error' || value.kind === 'unhandledrejection' ? 'error' : 'debug');
  });
}

const currentWindowColors = () => windowColors[nativeTheme.shouldUseDarkColors ? 'dark' : 'light'];

function captionColors() {
  const { caption, symbol } = currentWindowColors();
  return { color: caption, symbolColor: symbol };
}

function allManagedWindows(): BrowserWindow[] {
  return [...managedWindows.values()].filter(win => !win.isDestroyed());
}

function activeOrPrimaryWindow(): BrowserWindow | undefined {
  const focusedId = windowCoordinator.focusedWindowId;
  const focused = focusedId ? managedWindows.get(focusedId) : undefined;
  if (focused && !focused.isDestroyed()) return focused;
  if (window && !window.isDestroyed()) return window;
  return allManagedWindows()[0];
}

const snapshotWire = new SnapshotWireSender<Electron.WebContents>();

function broadcast(channel: string, ...args: unknown[]) {
  for (const win of allManagedWindows()) {
    if (!win.webContents.isDestroyed()) win.webContents.send(channel, ...args);
  }
}

// Keep global sidebar observations small. Only subscribed windows need transcript/terminal data.
function forViewWindows(views: ReadonlySet<ViewSlot>, send: (wc: Electron.WebContents) => void) {
  for (const [id, win] of managedWindows) {
    if (!views.has(scopedViewSlot(id, 'primary')) && !views.has(scopedViewSlot(id, 'secondary'))) continue;
    if (!win.isDestroyed() && !win.webContents.isDestroyed()) send(win.webContents);
  }
}

function broadcastSnapshot(snapshot: SessionSnapshot, views: ReadonlySet<ViewSlot>) {
  forViewWindows(views, wc => {
    // Before preload finishes loading the main frame, send full snapshot without caching a reuse sequence.
    if (wc.isLoadingMainFrame()) wc.send('lectern:snapshot', snapshot);
    else wc.send('lectern:snapshot', snapshotWire.encode(wc, snapshot));
  });
}

function broadcastExcept(excludeWindowId: string, channel: string, ...args: unknown[]) {
  for (const [windowId, win] of managedWindows) {
    if (windowId !== excludeWindowId && !win.isDestroyed() && !win.webContents.isDestroyed()) {
      win.webContents.send(channel, ...args);
    }
  }
}

function broadcastRoster() {
  broadcast('lectern:windows-changed', windowCoordinator.roster());
}

function applyWindowColors() {
  for (const win of allManagedWindows()) {
    win.setBackgroundColor(currentWindowColors().background);
    if (process.platform !== 'darwin') win.setTitleBarOverlay(captionColors());
  }
}

async function readThemeFile(filename: string): Promise<string> {
  const file = await open(filename, 'r');
  try {
    const stat = await file.stat();
    if (!stat.isFile()) throw new Error(t('theme.errorNotJson'));
    if (stat.size > maxThemeFileBytes) throw new Error(t('theme.errorTooLarge'));
    // Keep the limit even if the file grows after stat.
    const bytes = Buffer.alloc(maxThemeFileBytes + 1);
    let size = 0;
    while (size < bytes.length) {
      const { bytesRead } = await file.read(bytes, size, bytes.length - size, size);
      if (!bytesRead) break;
      size += bytesRead;
    }
    if (size > maxThemeFileBytes) throw new Error(t('theme.errorTooLarge'));
    try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, size)); }
    catch { throw new Error(t('theme.errorNotJson')); }
  } finally {
    await file.close();
  }
}

const silentWindows = silentWindowsRequested();
if (silentWindows) installSilentWindows();

function windowShown(win?: BrowserWindow): win is BrowserWindow {
  return !!win && !win.isDestroyed() && win.isVisible() && !win.isMinimized();
}
function windowReadable(win?: BrowserWindow) {
  return windowShown(win) && win.isFocused();
}

function createWindow(options?: { windowId?: string; bootstrap?: WindowBootstrap; bounds?: WindowRect; startHidden?: boolean }) {
  const primary = options?.bootstrap?.primary ?? (managedWindows.size === 0 && !managedWindows.has('main'));
  const windowId = options?.windowId ?? (primary ? 'main' : `win-${randomUUID().slice(0, 8)}`);
  const bootstrap: WindowBootstrap = options?.bootstrap ?? { windowId, primary };
  const bounds = options?.bounds;
  const startHidden = options?.startHidden === true;
  const win = new BrowserWindow({
    // Automated runs show the window themselves, invisibly and without focus. They also
    // keep the size they ask for: macOS otherwise fits a window into the screen (1024×768
    // on the CI runner), and the e2e lay out against this size and resize it themselves.
    ...((silentWindows || startHidden) && { show: false }),
    ...(silentWindows && { enableLargerThanScreen: true }),
    ...(bounds ? { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height } : { width: 1280, height: 880 }),
    minWidth: 850, minHeight: 600,
    title: 'Lectern', icon: appIcon, backgroundColor: currentWindowColors().background,
    titleBarStyle: 'hidden',
    ...(process.platform === 'darwin'
      ? { titleBarOverlay: { height: 40 }, trafficLightPosition: { x: 14, y: 13 } }
      : { titleBarOverlay: { height: 40, ...captionColors() }, autoHideMenuBar: true }),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true, nodeIntegration: false, sandbox: true,
      // Keep Chromium's background throttling. The main process owns SSH reads,
      // and completion audio is triggered by IPC even while the page is hidden.
      webSecurity: true, spellcheck: false,
    },
  });
  managedWindows.set(windowId, win);
  windowCoordinator.register(windowId, win.webContents.id, bootstrap);
  if (primary || !window || window.isDestroyed()) window = win;
  // A window on another display may be visible without being focused.
  const publishWindow = (shown: boolean, readable: boolean) => {
    controllers?.setWindowHidden(windowId, !shown);
    if (!win.webContents.isDestroyed()) win.webContents.send('lectern:window-readable', readable, shown);
    if (readable) {
      if (win === activeOrPrimaryWindow()) petWindow?.setMainFocused(true);
    } else if (!allManagedWindows().some(item => windowReadable(item))) petWindow?.setMainFocused(false);
  };
  const publishReadable = () => publishWindow(windowShown(win), windowReadable(win));
  const hide = () => publishWindow(false, false);
  if (startHidden) controllers?.setWindowHidden(windowId, true);
  win.on('blur', () => publishWindow(windowShown(win), silentWindows && windowReadable(win)));
  win.on('hide', hide).on('minimize', hide);
  win.on('focus', () => { windowCoordinator.setFocused(windowId); publishReadable(); broadcastRoster(); });
  win.on('show', publishReadable).on('restore', publishReadable);
  routeExternalLinks(win.webContents, url => {
    shell.openExternal(url).catch(error => diagnostic.event('link.open_failed', { error: errorDetails(error) }, 'warn'));
  });
  win.webContents.on('will-frame-navigate', details => {
    if (details.isMainFrame) return;
    const action = previewFrameNavigation(details.frame?.url, details.url);
    if (action === 'allow') return;
    details.preventDefault();
    if (action === 'external') {
      shell.openExternal(details.url).catch(error => diagnostic.event('link.open_failed', { error: errorDetails(error) }, 'warn'));
    }
  });
  win.webContents.on('will-attach-webview', event => event.preventDefault());
  // Text fields and selected text get the standard edit menu. Rows, messages and
  // files show the app's own menu; the renderer prevents this event for them.
  win.webContents.on('context-menu', (_event, params) => {
    const items = editMenuItems(params);
    if (items.length) Menu.buildFromTemplate(items).popup({ window: win });
  });
  win.webContents.on('did-start-navigation', (_event, _url, _isInPlace, isMainFrame) => {
    if (isMainFrame) snapshotWire.reset(win.webContents);
  });
  win.webContents.on('render-process-gone', (_event, details) => {
    snapshotWire.reset(win.webContents);
    diagnostic.event('renderer.process_gone', { ...details, windowId }, 'error');
    const pending = quitFlow?.current;
    if (pending && pending.phase !== 'closing' && managedWindows.size <= 1) void nativeQuitPrompt(pending);
  });
  win.webContents.on('did-fail-load', (_event, code, description) => diagnostic.event('renderer.load_failed', { code, description, windowId }, 'error'));
  win.webContents.on('did-finish-load', () => { diagnostic.event('renderer.loaded', { windowId }, 'info'); broadcastRoster(); });
  win.on('unresponsive', () => diagnostic.event('renderer.unresponsive', { windowId }, 'warn'));
  win.on('responsive', () => diagnostic.event('renderer.responsive', { windowId }, 'info'));
  if (silentWindows && !startHidden) { win.show(); win.focus(); }
  const hideToTray = () => {
    win.hide();
    // On macOS a silent opacity-0 accessory window can hide without emitting Electron's 'hide' event.
    if (!windowShown(win)) hide();
    diagnostic.event('window.hidden_to_tray', { windowId }, 'info');
  };
  win.on('leave-full-screen', () => {
    if (!hideAfterFullScreen) return;
    hideAfterFullScreen = false;
    if (shutdownState === 'running' && !systemEnding && managedWindows.size <= 1) hideToTray();
  });
  win.on('close', event => {
    if (managedWindows.size > 1 && shutdownState === 'running' && !systemEnding) return;
    const action = closeAction({ shutdownState, systemEnding, hasQuitFlow: !!quitFlow, installerRecent: installerRecent() });
    if (action === 'allow') return;
    event.preventDefault();
    if (action === 'installer') { quitFlow?.request('installer'); return; }
    if (hideAfterFullScreen) return;
    if (win.isFullScreen()) {
      hideAfterFullScreen = true;
      win.setFullScreen(false);
    } else hideToTray();
  });
  win.on('query-session-end', () => { systemEnding = true; });
  win.on('session-end', () => { systemEnding = true; quitFlow?.request('system'); });
  win.on('closed', () => {
    managedWindows.delete(windowId);
    windowCoordinator.unregister(windowId);
    tabDrag?.windowClosed(windowId);
    controllers?.releaseWindow(windowId);
    if (window === win) window = allManagedWindows()[0];
    diagnostic.event('window.closed', { windowId, remaining: managedWindows.size }, 'info');
    broadcastRoster();
    if (managedWindows.size === 0) {
      hideAfterFullScreen = false;
      artifactAccess.reset();
      controller.backend.completions.reset();
      controllers.close();
      const pending = quitFlow?.current;
      if (pending && pending.phase !== 'closing') quitFlow!.answer(pending.id, 'cancel');
      if (petWindow?.enabled && shutdownState === 'running') void petWindow.setPreferences(undefined);
    }
  });
  if (devUrl) void win.loadURL(devUrl);
  else void win.loadFile(path.join(__dirname, '../renderer/index.html'));
  broadcastRoster();
  return win;
}

/** The update installer was opened from Lectern a moment ago: it will close the app itself. */
function installerRecent() { return Date.now() - installerOpenedAt < 10 * 60_000; }

function bringForward(win: BrowserWindow) {
  hideAfterFullScreen = false;
  if (win.isMinimized()) win.restore();
  win.show(); win.focus();
  if (process.platform === 'darwin' && !silentWindows) app.focus({ steal: true });
}

/** The quit dialog is drawn by the renderer, which lists every conversation. Without a window
 * (macOS) one opens for it. A renderer that does not confirm showing it in time (hung,
 * crashed, still loading) is replaced by the native dialog with the same choices. */
function presentQuit(prompt: QuitPrompt | undefined) {
  if (!prompt) { broadcast('lectern:quit-prompt', null); return; }
  const existing = activeOrPrimaryWindow();
  const fresh = !existing, win = existing ?? createWindow();
  // Progress updates keep the phase's id: only a new phase brings the window forward.
  if (fresh || prompt.id !== quitShownId) bringForward(win);
  quitShownId = prompt.id;
  win.webContents.send('lectern:quit-prompt', prompt);
  if (prompt.phase === 'closing' || prompt.id <= quitAcked || quitTimers.has(prompt.id)) return;
  quitTimers.set(prompt.id, setTimeout(() => {
    quitTimers.delete(prompt.id);
    if (quitAcked < prompt.id && quitFlow?.current?.id === prompt.id) void nativeQuitPrompt(prompt);
  }, fresh || win.webContents.isLoading() ? 20_000 : 5000));
}

async function nativeQuitPrompt(prompt: QuitPrompt) {
  diagnostic.event('app.quit_native_prompt', { id: prompt.id, phase: prompt.phase }, 'warn');
  const confirm = prompt.phase === 'confirm', idle = prompt.phase === 'confirm-idle';
  const lines = quitGroups(prompt).flatMap(group => [
    ...group.sessions.map(session => t(idle ? (session.keep ? 'quit.nativeKeep' : 'quit.nativeClose') : 'quit.nativeLine',
      { machine: group.name, folder: session.folder, title: quitTitle(session), state: session.error ?? quitActivityText(session) })),
    ...group.unchecked.map(folder => t('quit.nativeUnchecked', { machine: group.name, error: folder.error })),
  ]);
  const idleCount = prompt.sessions.filter(quitIdle).length, closing = prompt.sessions.filter(session => !session.keep).length;
  const count = confirm ? prompt.sessions.length : idle ? closing : prompt.sessions.filter(session => session.close === 'failed').length;
  const options: MessageBoxOptions = {
    type: confirm || idle ? 'question' : 'warning', noLink: true, defaultId: 0, cancelId: 0, title: 'Lectern',
    message: t(confirm ? 'quit.title' : idle ? 'quit.idleTitle' : 'quit.failedTitle', { count }),
    detail: [t(confirm ? 'quit.message' : idle ? 'quit.idleMessage' : 'quit.failedMessage', { ...quitWords(prompt.sessions), kept: prompt.sessions.length - closing }), '', ...lines.slice(0, 40), ...(lines.length > 40 ? ['…'] : [])].join('\n'),
    buttons: confirm ? [t('misc.cancel'), t('quit.leave'), ...(idleCount ? [t('quit.closeIdle', { count: idleCount })] : []), t('quit.closeAll')]
      : idle ? [t('quit.back'), t('quit.closeIdleConfirm', { count })] : [t('quit.stay'), t('quit.quitAnyway')],
    ...(confirm && { checkboxLabel: t('quit.remember') }),
  };
  const parent = activeOrPrimaryWindow();
  const result = parent ? await dialog.showMessageBox(parent, options) : await dialog.showMessageBox(options);
  const answers: QuitAnswer[] = confirm ? ['cancel', 'leave', ...(idleCount ? ['close-idle' as const] : []), 'close'] : idle ? ['back', 'close'] : ['cancel', 'quit-anyway'];
  quitFlow?.answer(prompt.id, answers[result.response] ?? 'cancel', result.checkboxChecked);
}

/** Running conversations for the quit dialog: what Lectern knows, checked again per folder
 * within quitCheckMs. Folders whose last discovery failed are not asked again. */
async function runningConversations(only: (workspace: Workspace) => boolean = () => true) {
  const workspaces = controller.store.list().filter(only), backend = controller.backend;
  const known = new Map(workspaces.map(workspace => [workspace.id, backend.knownRunning(workspace.id)]));
  const checks = new Map<string, FolderCheck>();
  await Promise.all(workspaces.filter(workspace => !knownUnreachable(known.get(workspace.id))).map(async workspace => {
    if (backend.isSshDisconnected(workspace)) {
      checks.set(workspace.id, { error: t('backend.sshDisconnected') });
      return;
    }
    try {
      const sessions = await withDeadline(backend.runningSessions(workspace), quitCheckMs, () => t('quit.checkTimeout', { seconds: quitCheckMs / 1000 }));
      checks.set(workspace.id, { sessions });
    } catch (error) {
      checks.set(workspace.id, { error: (error instanceof Error ? error.message : String(error)).split('\n')[0].slice(0, 300) });
    }
  }));
  return summarizeRunning({ workspaces, known, checks, snapshots: controllers?.liveSnapshots() ?? [] });
}

/** Lectern's running conversations of `cli` on the machine (an account switch closes them first), as the quit dialog
 * finds them; one not confirmed just now (its machine unreachable) is left out: the switch cannot go on there anyway. */
async function accountConversations(endpoint: WorkspaceEndpoint, cli: AccountCli): Promise<AccountConversation[]> {
  const machine = endpointKey(endpoint);
  const { sessions } = await runningConversations(workspace => endpointKey(workspace) === machine && workspace.agent === cli);
  return sessions.filter(session => !session.unconfirmed).map(session => ({
    workspaceId: session.workspaceId, sessionId: session.sessionId, title: session.title || session.prompt || '', folder: session.folder,
    paneId: session.paneId, ...(session.panePid !== undefined && { panePid: session.panePid }),
    activity: session.activity, ...((session.background || session.backgroundUnknown) && { background: true }),
  }));
}
/** Close one (its pane and conversation checked first, as when quitting); the conversation to resume afterwards. */
async function closeAccountConversation(conversation: AccountConversation): Promise<{ workspaceId: string; sessionId: string }> {
  const workspace = controller.store.get(conversation.workspaceId);
  if (!isAccountCli(workspace.agent)) throw new Error('Not a Codex or Antigravity conversation');
  const history = await controller.backend.closeListed(workspace, conversation.sessionId, conversation.paneId, conversation.panePid);
  return { workspaceId: workspace.id, sessionId: history ? history.id : conversation.sessionId };
}

/** Stop updates, readers, demo fixtures and diagnostics, then quit for real. */
function shutDown() {
  if (shutdownState !== 'running') return;
  shutdownState = 'cleaning';
  tray?.destroy();
  tray = undefined;
  const petWrites = petWindow?.dispose();
  for (const timer of quitTimers.values()) clearTimeout(timer);
  void (async () => {
    diagnostic.event('app.stopping', {}, 'info');
    await stopUpdates?.(); await artifactAccess?.reset(); await controllers?.dispose(); await cleanup?.(); await settingsWrite; await quitSettings?.flush(); await sshSettings?.flush(); await cliPathsStore?.flush(); await usage?.flush(); await controller?.backend.flushConversationSettings(); await accountsStore?.flush(); await claudeQuotaStore?.flush(); await petWrites;
    diagnostic.event('app.stopped', {}, 'info');
    await closeDiagnostics();
  })().catch(error => { diagnostic.event('app.shutdown_failed', { error: errorDetails(error) }, 'error'); return flushDiagnostics(); })
    .finally(() => { shutdownState = 'done'; app.quit(); });
}

async function boot() {
  await initializeDiagnostics();
  const pets = new PetLibrary({
    builtinDir: path.join(__dirname, '../pets/folio'),
    codexHome: process.env.CODEX_HOME || path.join(os.homedir(), '.codex'),
    userData: app.getPath('userData'), tempDir: app.getPath('temp'),
  });
  const htmlPreviews = new HtmlPreviewRegistry();
  const mediaPreviews = new MediaPreviewRegistry();
  protocol.handle('lectern-pet', request => pets.response(request.url));
  protocol.handle(HTML_PREVIEW_SCHEME, request => htmlPreviews.handleRequest(
    request,
    (session, absolutePath, isEntry) => artifactAccess.readHtmlPreviewResource(session, absolutePath, isEntry),
  ));
  protocol.handle(MEDIA_PREVIEW_SCHEME, request => mediaPreviews.handleRequest(
    request,
    entry => artifactAccess.verifyMediaPreview(entry),
  ));
  const pet = petWindow = new PetWindow({
    library: pets, userData: app.getPath('userData'), devUrl,
    mainWindow: () => activeOrPrimaryWindow(), bringForward,
    menuAction: action => activeOrPrimaryWindow()?.webContents.send('lectern:menu-action', action),
  });
  const petTest = automatedRun ? {
    setDnd: (minutes: number) => pet.setDnd(minutes),
    importPath: undefined as string | undefined,
    exportDir: undefined as string | undefined,
  } : undefined;
  if (petTest) Object.assign(globalThis, { __lecternPetTest: petTest });
  nativeTheme.on('updated', applyWindowColors);
  if (process.platform === 'darwin' && !app.isPackaged) app.dock?.setIcon(appIcon);
  app.setAboutPanelOptions({ applicationName: 'Lectern', applicationVersion: app.getVersion(), iconPath: appIcon });
  // Renderer cannot fetch remote images, analytics, or arbitrary cloud resources. Its one permission is listing the
  // installed fonts, for the main window's own page (renderer-permissions.ts).
  const rendererDir = path.join(__dirname, '../renderer');
  const ownPage = (contents: Electron.WebContents | null, permission: string, url = '', mainFrame: boolean) => rendererPermission(
    { permission, url, mainFrame, mainWindow: !!contents && windowCoordinator.hasWebContentsId(contents.id) }, rendererDir, devUrl);
  session.defaultSession.setPermissionRequestHandler((contents, permission, callback, details) =>
    callback(ownPage(contents, permission, details.requestingUrl, details.isMainFrame)));
  session.defaultSession.setPermissionCheckHandler((contents, permission, _origin, details) =>
    ownPage(contents, permission, details.requestingUrl, details.isMainFrame));
  session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
    const isManaged = windowCoordinator.hasWebContentsId(details.webContentsId);
    // 正文缩略图和 PDF 预览使用当前窗口的 blob URL；图片预览沿用 data URL。
    const localImage = details.resourceType === 'image' && isManaged && details.url.startsWith('blob:');
    // A PDF preview: the window's own blob URL in a frame (FileView.tsx; a data URL over 2 MiB is never navigated).
    const localPdf = details.resourceType === 'subFrame' && isManaged && details.url.startsWith('blob:');
    const inlineMedia = localImage || details.resourceType === 'image' && /^data:image\/(?:png|jpeg|gif|webp|bmp|avif|x-icon|vnd\.microsoft\.icon|svg\+xml);base64,/i.test(details.url)
      || details.resourceType === 'subFrame' && details.url.startsWith('data:application/pdf;base64,');
    const pdfViewer = details.url.startsWith('chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/')
      || details.url.startsWith('chrome://resources/');
    const appAsset = isAppUrl(details.url, rendererDir, devUrl);
    const htmlPreview = allowHtmlPreviewRequest({
      url: details.url,
      resourceType: details.resourceType,
      isMainWindow: isManaged,
      frame: details.frame,
      initiatorOrigin: details.initiatorOrigin,
    });
    const mediaPreview = allowMediaPreviewRequest({
      url: details.url,
      resourceType: details.resourceType,
      isMainWindow: isManaged,
      frame: details.frame,
      initiatorOrigin: details.initiatorOrigin,
    });
    const allowed = inlineMedia || localPdf || pdfViewer || appAsset || htmlPreview || mediaPreview || details.url.startsWith('devtools:') || details.url.startsWith('lectern-pet://');
    callback({ cancel: !allowed });
  });
  // Read before the backend's first SSH connection: it decides which master commands use.
  sshSettings = new SshSettings(path.join(app.getPath('userData'), 'ssh-settings.json'));
  const sshPreferences = await sshSettings.get();
  if (demo) {
    const fixture = await setupDemo(app.isPackaged ? process.resourcesPath : app.getAppPath(), app.isPackaged ? 'demo/mock-claude.mjs' : undefined);
    controller = new Controller(fixture.store, fixture.backend);
    cleanup = fixture.cleanup;
  } else {
    const store = new WorkspaceStore(app.getPath('userData'));
    await store.load();
    const conversationSettings = new ConversationSettingsStore(app.getPath('userData'));
    await conversationSettings.load();
    const cache = new SessionSettingsCache(new SessionSettingsDiskStore(app.getPath('userData')));
    const userData = app.getPath('userData');
    const paths = cliPathsStore = new CliPathsStore(userData);
    await paths.load();
    controller = new Controller(store, new Backend({ conversationSettings, historyIndexStore: new HistoryIndexDiskStore(userData),
      // LECTERN_SHELL_LOOKUP=0: desktop tests (scripts/fixtures/electron.mjs) never run this machine's own shell profile.
      shellLookup: process.env.LECTERN_SHELL_LOOKUP !== '0', cliPaths: machine => paths.get(machine),
      reuseSshConnections: sshPreferences.reuseConnections, sshUserData: userData, accountsKeychain: app.isPackaged ? undefined : process.env.LECTERN_TEST_KEYCHAIN || undefined, sshKeepAliveSeconds: sshPreferences.keepAliveSeconds,
      sshControlRoot: !app.isPackaged && app.commandLine.hasSwitch('remote-debugging-port') ? process.env.LECTERN_TEST_SSH_CONTROL_ROOT : undefined }), cache);
    await controller.backend.initializeSsh();
  }
  // Accounts (Codex, Antigravity): what each machine's CLI is signed in as, each account's latest quota. The demo has
  // none: its CLIs are stand-ins.
  accountsStore = new AccountsStore(app.getPath('userData'));
  if (!demo) await accountsStore.load();
  accounts = new AccountsService({ ops: controller.backend.accounts, store: accountsStore,
    conversations: accountConversations, close: closeAccountConversation,
    emit: state => broadcast('lectern:accounts', state),
    progress: update => broadcast('lectern:accounts-progress', update),
    title: (workspaceId, sessionId) => {
      const session = controller.backend.knownRunning(workspaceId).sessions.find(item => item.id === sessionId);
      return session?.titleSource ? session.title : undefined;
    } });
  claudeQuotaStore = new ClaudeQuotaStore(app.getPath('userData'));
  if (!demo) await claudeQuotaStore.load();
  claudeQuota = new ClaudeQuotaService({
    store: claudeQuotaStore,
    readProfile: endpoint => controller.backend.readClaudeProfile(endpoint),
    emit: state => broadcast('lectern:claude-quota', state),
    title: (workspaceId, sessionId) => {
      const session = controller.backend.knownRunning(workspaceId).sessions.find(item => item.id === sessionId);
      return session?.titleSource ? session.title : undefined;
    },
  });
  // Settings → Usage: each machine's recorded model requests, read anew only where transcripts grew (none in the demo).
  usage = new UsageService(path.join(app.getPath('userData'), 'usage'), {
    list: (target, cli) => controller.backend.listUsage(target, cli), read: (target, plans, cli) => controller.backend.readUsage(target, plans, cli),
  }, progress => broadcast('lectern:usage', progress));
  controller.warmModelCatalogs();
  // An open `@` list asks again when a background scan of its folder lands.
  controller.backend.completions.onFilesUpdated(workspaceId => broadcast('lectern:file-index', workspaceId));
  // A new chat's model and effort pickers ask again when a machine's list is read anew (a switch saved new defaults).
  controller.onModelCatalogUpdated(() => broadcast('lectern:model-catalog'));
  // The glass material follows GPU compositing: the renderer hears when the GPU process confirms it or goes away.
  const gpuCompositing = watchGpuCompositing(enabled => broadcast('lectern:gpu-compositing', enabled));
  const saveAsDialog = async (name: string) => {
    // A remote filename is a display suggestion, never a host path.
    const filename = name.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/[. ]+$/, '') || 'download';
    const parent = activeOrPrimaryWindow();
    const result = parent
      ? await dialog.showSaveDialog(parent, { title: t('menu.downloadTitle'), buttonLabel: t('menu.save'), defaultPath: path.join(app.getPath('downloads'), filename) })
      : await dialog.showSaveDialog({ title: t('menu.downloadTitle'), buttonLabel: t('menu.save'), defaultPath: path.join(app.getPath('downloads'), filename) });
    return result.canceled ? undefined : result.filePath;
  };
  const openLocalPath = async (fullPath: string) => {
    if (demo || process.env.LECTERN_TEST_NO_OPEN === '1') return;
    const resolved = path.resolve(fullPath);
    if (isUnsafeAutoOpenFilename(path.basename(resolved))) {
      shell.showItemInFolder(resolved);
      return;
    }
    const err = await shell.openPath(resolved);
    if (err) throw new Error(err);
  };
  const downloadManager = new DownloadManager({
    defaultDir: () => process.env.LECTERN_DOWNLOAD_DIR || path.join(app.getPath('downloads'), 'Lectern'),
    saveAs: saveAsDialog,
    openFile: openLocalPath,
    revealFile: fullPath => {
      if (demo || process.env.LECTERN_TEST_NO_OPEN === '1') return;
      shell.showItemInFolder(path.resolve(fullPath));
    },
    openFolder: async dirPath => {
      if (demo || process.env.LECTERN_TEST_NO_OPEN === '1') return;
      const err = await shell.openPath(path.resolve(dirPath));
      if (err) throw new Error(err);
    },
    broadcast: items => broadcast('lectern:downloads', items),
  });
  artifactAccess = new ArtifactAccess(id => controller.store.get(id), controller.backend.artifacts, {
    // Files outside the folder open like its own, without an extra prompt; credentials,
    // Claude configuration and system paths stay refused by the backend.
    allowOutside: async () => true,
    saveAs: saveAsDialog,
    reveal: fullPath => {
      if (demo) throw new Error(t('main.revealLocalItemOnly'));
      shell.showItemInFolder(path.resolve(fullPath));
    },
    openFile: openLocalPath,
    openInVsCode: async target => {
      if (demo) throw new Error(t('main.vsCodeDemoOnly'));
      const executable = await detectVsCode();
      if (!executable) throw new Error(t('main.vsCodeNotFound'));
      if (target.transport === 'ssh') {
        await assertVsCodeSshPortCompatible(target.host, target.port);
      }
      await launchVsCode(executable, buildVsCodeArgs(target));
    },
  }, htmlPreviews, downloadManager, mediaPreviews);
  const attachmentThumbnails = new AttachmentThumbnails();
  function openedAttachment(ws: string, sid: string, id: string) {
    // 只允许读取当前会话中已解析的附件。
    const reader = controllers.forSession(ws, sid);
    const attachment = reader.messageAttachment(ws, sid, id);
    const check = () => {
      if (reader.messageAttachment(ws, sid, id) !== attachment) throw new Error(t('main.attachmentChanged'));
    };
    return { attachment, check };
  }
  const sshLogins = new Map<string, { abort: AbortController; prompts: Map<string, (answer: string | null) => void> }>();
  const activeSshInputs = new Set<{ workspace: Workspace }>();
  const matchesSsh = (workspace: Workspace, target: SshLoginTarget) =>
    workspace.kind === 'ssh' && workspace.host === target.host && workspace.port === target.port;
  const sshFolders = (target: SshLoginTarget) => new Set(controller.store.list().filter(workspace => matchesSsh(workspace, target)).map(workspace => workspace.id));
  const sshWorkspace = (target: SshLoginTarget) => {
    if (demo) throw new Error(t('main.demoNoSsh'));
    if (!target || typeof target !== 'object') throw new Error(t('main.invalidSshMachine'));
    return validateWorkspace({ id: 'ssh-machine', name: 'SSH machine', kind: 'ssh', cwd: '/', host: target.host, port: target.port });
  };
  /** A machine the account methods act on: this computer (not on Windows) or an SSH host; never in the demo. */
  const accountEndpoint = (target: WorkspaceEndpoint): WorkspaceEndpoint => {
    if (demo) throw new Error(t('accounts.demo'));
    if (!target || typeof target !== 'object') throw new Error(t('main.invalidSshMachine'));
    if (sshOnly(process.platform) && target.kind !== 'ssh') throw new Error(sshOnlyMessage());
    const machine = validateWorkspace({ id: 'accounts', name: 'accounts', kind: target.kind, cwd: '/', host: target.host, port: target.port });
    return machine.kind === 'ssh' ? { kind: 'ssh', host: machine.host, ...(machine.port && { port: machine.port }) } : { kind: 'local' };
  };
  /** A machine whose usage is read: this computer (not on Windows) or an SSH host. */
  const usageTarget = (target: WorkspaceEndpoint): WorkspaceEndpoint => {
    if (!target || typeof target !== 'object') throw new Error(t('main.invalidSshMachine'));
    if (sshOnly(process.platform) && target.kind !== 'ssh') throw new Error(sshOnlyMessage());
    const machine = validateWorkspace({ id: 'usage', name: 'usage', kind: target.kind, cwd: '/', host: target.host, port: target.port });
    return machine.kind === 'ssh' ? { kind: 'ssh', host: machine.host, ...(machine.port && { port: machine.port }) } : { kind: 'local' };
  };
  const accountCli = (cli: unknown): AccountCli => { if (!isAccountCli(cli)) throw new Error('Invalid CLI'); return cli; };
  const accountOp = (op: unknown): string => { if (typeof op !== 'string' || !/^[\w-]{1,64}$/.test(op)) throw new Error('Invalid operation'); return op; };
  const accountRecordKey = (key: unknown): string => { if (typeof key !== 'string' || key.length > 2000) throw new Error(t('accounts.unknownAccount')); return key; };
  const updates = createUpdates({ window: () => activeOrPrimaryWindow(), publish: state => broadcast('lectern:update-state', state), automated: silentWindows, demo });
  stopUpdates = updates.stop;
  quitSettings = new QuitSettings(path.join(app.getPath('userData'), 'quit-settings.json'));
  const settings = quitSettings;
  quitFlow = new QuitFlow({
    collect: runningConversations,
    promptEnabled: () => quitPromptEnabled(process.env, automatedRun),
    preference: async () => (await settings.get()).whenRunning,
    remember: async () => { await settings.set({ whenRunning: 'leave' }); },
    present: presentQuit,
    close: async (session, idleOnly) => { await controller.backend.closeListed(controller.store.get(session.workspaceId), session.sessionId, session.paneId, session.panePid, idleOnly); },
    quit: shutDown,
    focus: () => { if (window) bringForward(window); },
    event: (name, data) => diagnostic.event(name, data ?? {}, 'info'),
  });
  // A signal (kill, Ctrl+C in a terminal, the session ending on Linux) and system shutdown
  // quit without asking; the conversations keep running. A second signal kills at once.
  for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) process.once(signal, () => quitFlow?.request('signal'));
  if (process.platform !== 'win32') powerMonitor.on('shutdown', () => { systemEnding = true; quitFlow?.request('system'); });
  // The backend starts with dynamic workflows on; the renderer sends the preference at startup.
  let launchWorkflows = true;
  const petMethods = {
    listPets: async () => {
      const result = await pets.list();
      pet.refreshPet();
      return result;
    },
    importPet: async () => {
      let file = petTest?.importPath;
      const win = activeOrPrimaryWindow();
      if (!file && win) {
        let properties: ('openFile' | 'openDirectory')[] = ['openFile', 'openDirectory'];
        const filters = [{ name: t('pet.zipFile'), extensions: ['zip'] }];
        if (process.platform !== 'darwin') {
          const { response } = await dialog.showMessageBox(win, {
            message: t('pet.import'), buttons: [t('pet.importFolder'), t('pet.importZip'), t('misc.cancel')], cancelId: 2,
          });
          if (response === 2 || win.isDestroyed()) return null;
          properties = [response === 0 ? 'openDirectory' : 'openFile'];
        }
        file = (await dialog.showOpenDialog(win, { properties, filters })).filePaths[0];
      }
      return file ? pets.import(file) : null;
    },
    exportPet: async (key: string) => {
      const win = activeOrPrimaryWindow();
      const directory = petTest?.exportDir ?? (win && (await dialog.showOpenDialog(win, {
        properties: ['openDirectory', 'createDirectory'],
      })).filePaths[0]);
      return directory ? pets.export(key, directory) : null;
    },
    removePet: (key: string) => pets.remove(key),
    setPetPreferences: (prefs: unknown) => {
      if (shutdownState !== 'running') return;
      const pending = pet.setPreferences(prefs);
      rebuildApplicationMenu();
      return pending;
    },
    setPetSummary: (summary: Parameters<PetWindow['setSummary']>[0]) => pet.setSummary(summary),
    resetPetPosition: () => pet.resetPosition(),
  };
  // Subscribed views already receive the snapshot on the ordered event channel.
  // Always await the operation so failures reach the caller in either mode.
  const snapshotReply = async (read: Promise<SessionSnapshot>, delivery: unknown) => {
    const snapshot = await read;
    return delivery === 'events' ? undefined : snapshot;
  };
  const methods: Record<string, (...args: any[]) => unknown> = {
    ...petMethods,
    info: async () => ({ platform: process.platform, version: app.getVersion(), demo, vscode: !!(await detectVsCode()), gpuCompositing: gpuCompositing(),
      glass: glassOverride(process.env, silentWindows),
      ...(process.env.LECTERN_SIDEBAR_LAYOUT === 'separate' || process.env.LECTERN_SIDEBAR_LAYOUT === 'merged') && { sidebarLayout: process.env.LECTERN_SIDEBAR_LAYOUT } }),
    localeState: () => localeState(),
    setLocalePreference: preference => setLocalePreference(preference),
    setWindowTheme: theme => {
      if (theme !== 'system' && theme !== 'light' && theme !== 'dark') throw new Error('Invalid window theme');
      nativeTheme.themeSource = theme;
    },
    setWindowColors: value => {
      const colors = validateWindowColors(value);
      saveWindowColors(windowColorsFile, colors);
      windowColors = colors;
      applyWindowColors();
    },
    exportThemeFile: async (suggestedName, content) => {
      if (typeof suggestedName !== 'string' || typeof content !== 'string') throw new Error(t('theme.errorNotJson'));
      if (Buffer.byteLength(content, 'utf8') > maxThemeFileBytes) throw new Error(t('theme.errorTooLarge'));
      let filename = themeTest?.exportPath;
      if (!filename) {
        const result = await dialog.showSaveDialog(activeOrPrimaryWindow()!, {
          defaultPath: themeFilename(suggestedName), filters: [{ name: 'JSON', extensions: ['json'] }],
        });
        if (result.canceled || !result.filePath) return null;
        filename = result.filePath;
      }
      await writeFile(filename, content, 'utf8');
      return filename;
    },
    importThemeFile: async () => {
      let filename = themeTest?.importPath;
      if (!filename) {
        const result = await dialog.showOpenDialog(activeOrPrimaryWindow()!, {
          properties: ['openFile'], filters: [{ name: 'JSON', extensions: ['json'] }],
        });
        if (result.canceled || !result.filePaths[0]) return null;
        filename = result.filePaths[0];
      }
      return readThemeFile(filename);
    },
    diagnosticsInfo: () => getDiagnosticsInfo(),
    setDiagnosticContent: enabled => updateDiagnosticContent(enabled),
    openDiagnosticsDirectory: async () => {
      await flushDiagnostics();
      const error = await shell.openPath(getDiagnosticsInfo().directory);
      if (error) throw new Error(error);
    },
    markDiagnosticIncident: async note => {
      if (typeof note !== 'string' || note.length > 2000) throw new Error(t('main.incidentNoteTooLong'));
      const incidentId = `incident-${randomUUID()}`;
      diagnostic.event('incident.mark', { incidentId, note }, 'warn');
      await flushDiagnostics();
      return incidentId;
    },
    reportRendererDiagnostic: value => reportRenderer(value),
    listWorkspaces: () => controller.store.list(),
    discoverHistoryProjects: target => {
      if (demo) throw new Error(t('main.demoNoHistoryScan'));
      if (sshOnly(process.platform) && target?.kind !== 'ssh') throw new Error(sshOnlyMessage());
      return controller.backend.discoverHistoryProjects(target);
    },
    copyText: async text => {
      if (typeof text !== 'string' || text.length > 2 * 1024 * 1024) throw new Error(t('main.copyTooLarge'));
      await clipboard.writeText(text);
    },
    prefetchFileIndex: id => {
      if (typeof id !== 'string') return;
      let workspace: Workspace;
      try { workspace = controller.store.get(id); } catch { return; }
      controller.backend.completions.prefetchFiles(workspace);
    },
    copyImage: async png => {
      if (!(png instanceof Uint8Array) || png.byteLength < 33 || png.byteLength > 128 * 1024 * 1024) throw new Error(t('main.copyImageInvalid'));
      const bytes = Buffer.from(png.buffer, png.byteOffset, png.byteLength);
      if (artifactMediaType(bytes) !== 'image/png' || bytes.toString('ascii', 12, 16) !== 'IHDR') throw new Error(t('main.clipboardNeedsPng'));
      if (bytes.readUInt32BE(16) * bytes.readUInt32BE(20) > 64 * 1024 * 1024) throw new Error(t('main.imageTooLargeToCopy'));
      await clipboard.write([new ClipboardItem({ 'image/png': new Blob([new Uint8Array(png)], { type: 'image/png' }) })]);
    },
    // A delayed panel refresh can arrive while the transport is being disposed.
    gitChanges: (id, explicit) => shutdownState === 'running'
      ? controller.backend.gitChanges(controller.store.get(id), explicit === true)
      : Promise.resolve({ kind: 'none' } as const),
    uploadAttachment: async (id, name, data) => {
      if (typeof name !== 'string' || name.length > 1024) throw new Error(t('main.invalidFileName'));
      if (!(data instanceof Uint8Array) || !data.byteLength) throw new Error(t('main.fileEmpty'));
      if (data.byteLength > maxAttachmentBytes) throw new Error(t('main.fileTooLarge'));
      return controller.backend.uploadAttachment(controller.store.get(id), name, Buffer.from(data.buffer, data.byteOffset, data.byteLength));
    },
    previewInlineImage: (id, reference, document) => artifactAccess.previewInlineImage(id, reference, typeof document === 'string' ? document : undefined),
    previewInlineImageThumbnail: (id, reference, document) =>
      artifactAccess.previewInlineImageThumbnail(id, reference, typeof document === 'string' ? document : undefined),
    resolveArtifactReferences: (id, references, identity) => artifactAccess.resolve(id, references, identity),
    listArtifactDirectory: (id, reference, offset) => artifactAccess.list(id, reference, offset),
    previewArtifact: (id, reference, whole) => artifactAccess.preview(id, reference, whole === true),
    downloadArtifact: (id, reference, options) => artifactAccess.download(
      id,
      reference,
      options && typeof options === 'object' ? { mode: (options as DownloadOptions).mode } : undefined,
    ),
    openArtifactExternal: (id, reference) => artifactAccess.openExternal(id, reference),
    getDownloads: async () => downloadManager.list(),
    cancelDownload: async id => { downloadManager.cancel(id); },
    openDownloadedFile: id => downloadManager.openFile(id),
    revealDownloadedFile: id => downloadManager.revealFile(id),
    openDownloadsFolder: () => downloadManager.openDownloadsFolder(),
    dismissDownload: async id => { downloadManager.dismiss(id); },
    clearDownloads: async () => { downloadManager.clearFinished(); },
    revealArtifact: (id, reference) => artifactAccess.reveal(id, reference),
    openArtifactInVsCode: (id, reference, options) => artifactAccess.openInVsCode(
      id,
      reference,
      options && typeof options === 'object' ? {
        kind: options.kind === 'directory' || options.kind === 'file' ? options.kind : undefined,
        line: typeof options.line === 'number' && Number.isInteger(options.line) && options.line > 0 ? options.line : undefined,
      } : undefined,
    ),
    previewMessageAttachment: async (ws, sid, id) => {
      const { attachment, check } = openedAttachment(ws, sid, id);
      const preview = await attachmentPreview(attachment, (name, bytes) => htmlPreviews.registerInline(name, bytes));
      check();
      return preview;
    },
    previewMessageAttachmentThumbnail: async (ws, sid, id) => {
      // An image attached by path is read on the machine it lives on, cached by its stamp there.
      const reader = controllers.forSession(ws, sid), file = reader.attachedImagePath(ws, sid, id);
      if (file !== undefined) {
        const preview = await artifactAccess.attachmentThumbnail(ws, file);
        if (reader.attachedImagePath(ws, sid, id) !== file) throw new Error(t('main.attachmentChanged'));
        return preview;
      }
      const { attachment, check } = openedAttachment(ws, sid, id);
      const preview = await attachmentThumbnails.preview(attachment);
      check();
      return preview;
    },
    downloadMessageAttachment: async (ws, sid, id, options) => {
      const { attachment, check } = openedAttachment(ws, sid, id);
      const mode = options && typeof options === 'object' && (options as DownloadOptions).mode === 'saveAs' ? 'saveAs' : 'open';
      return downloadManager.run(attachment.ref.name, mode, async () => {
        check();
        const bytes = attachmentBytes(attachment);
        return {
          name: attachment.ref.name,
          totalBytes: bytes.length,
          write: async (destination, { signal, onProgress }) => {
            check();
            if (signal.aborted) throw new Error(t('main.downloadCancelled'));
            const temp = path.join(path.dirname(destination), '.lectern-' + randomUUID() + '.tmp');
            try {
              await writeFile(temp, bytes, { flag: 'wx', mode: 0o600 });
              check();
              if (signal.aborted) throw new Error(t('main.downloadCancelled'));
              onProgress(bytes.length);
              await rename(temp, destination);
            } finally {
              await rm(temp, { force: true });
            }
          },
        };
      });
    },
    sshLogin: async (loginId, target) => {
      if (demo) throw new Error(t('main.demoNoSshLogin'));
      if (typeof loginId !== 'string' || !/^[\w-]{8,64}$/.test(loginId) || sshLogins.has(loginId)) throw new Error(t('main.invalidLoginRequest'));
      if (!target || typeof target !== 'object') throw new Error(t('main.invalidSshMachine'));
      const login = { abort: new AbortController(), prompts: new Map<string, (answer: string | null) => void>() };
      sshLogins.set(loginId, login);
      try {
        const result = await controller.backend.sshLogin({ host: target.host, port: target.port }, prompt => new Promise(resolve => {
          if (login.abort.signal.aborted) return resolve(null);
          const promptId = randomUUID();
          // Notices need no reply; OpenSSH continues while the dialog shows them.
          if (prompt.kind === 'info') resolve('');
          else login.prompts.set(promptId, resolve);
          broadcast('lectern:ssh-login-prompt', { loginId, promptId, ...prompt });
        }), login.abort.signal);
        controllers.setSshDisconnected(sshFolders(target), false);
        return result;
      } finally {
        sshLogins.delete(loginId);
        for (const resolve of login.prompts.values()) resolve(null);
      }
    },
    // Replies are never logged: the IPC wrapper records only the method name.
    answerSshLogin: (loginId, promptId, answer) => {
      const resolve = typeof loginId === 'string' && typeof promptId === 'string' ? sshLogins.get(loginId)?.prompts.get(promptId) : undefined;
      if (!resolve) throw new Error(t('main.loginPromptExpired'));
      if (answer !== null && (typeof answer !== 'string' || answer.length > 4096 || /[\r\n\0]/.test(answer))) throw new Error(t('main.invalidInput'));
      sshLogins.get(loginId)!.prompts.delete(promptId);
      resolve(answer);
    },
    cancelSshLogin: loginId => { if (typeof loginId === 'string') sshLogins.get(loginId)?.abort.abort(); },
    checkSshConnection: target => {
      if (demo) throw new Error(t('main.demoNoSsh'));
      if (!target || typeof target !== 'object') throw new Error(t('main.invalidSshMachine'));
      return controller.backend.checkSshConnection({ host: target.host, port: target.port });
    },
    connectSsh: async target => {
      sshWorkspace(target);
      const result = await controller.backend.checkSshConnection(target, true);
      if (result.ok) controllers.setSshDisconnected(sshFolders(target), false);
      return result;
    },
    sshMasterState: target => controller.backend.sshMasterState(sshWorkspace(target)),
    disconnectSsh: (target, confirmed) => {
      const workspace = sshWorkspace(target), folders = sshFolders(target);
      return controller.backend.disconnectSsh(workspace, () => {
        if (confirmed !== true) {
          const terminal = controllers.liveSnapshots().some(snapshot => folders.has(snapshot.workspaceId) && !!snapshot.terminalControl);
          const input = [...activeSshInputs].some(operation => matchesSsh(operation.workspace, target));
          if (terminal || input) return { terminal, input };
        }
        controllers.setSshDisconnected(folders, true);
      }).catch(error => {
        if (!controller.backend.isSshDisconnected(workspace)) controllers.setSshDisconnected(folders, false);
        throw error;
      });
    },
    checkHost: (target, force) => {
      if (!target || typeof target !== 'object') throw new Error(t('main.invalidSshMachine'));
      return controller.backend.checkHost({ kind: target.kind, host: target.host, port: target.port }, force === true);
    },
    cliPaths: () => cliPathsStore?.list() ?? [],
    setCliPaths: async (target, paths) => {
      if (demo || !cliPathsStore) throw new Error(t('cliPaths.demo'));
      if (!target || typeof target !== 'object') throw new Error(t('main.invalidSshMachine'));
      const machine = { kind: target.kind, host: target.host, port: target.port };
      const saved = await cliPathsStore.set(machine, paths);
      controller.backend.cliPathsChanged(machine);
      // A model list read before may have failed for the CLI not found, or come from another one.
      controller.refreshModelCatalogs();
      return saved;
    },
    usageReport: async () => {
      if (!demo) await usage!.load();
      return usage!.report();
    },
    refreshUsage: async (endpoints, force) => {
      if (demo) return;
      if (!Array.isArray(endpoints) || endpoints.length > 200) throw new Error(t('main.invalidSshMachine'));
      await usage!.refresh(endpoints.map(usageTarget), force === true);
    },
    accountsState: () => accounts!.state(),
    refreshAccounts: (endpoints, clis) => {
      if (demo) return accounts!.state();
      if (!Array.isArray(endpoints) || endpoints.length > 200) throw new Error(t('main.invalidSshMachine'));
      return accounts!.refresh(endpoints.map(accountEndpoint), Array.isArray(clis) ? clis.filter(isAccountCli) : undefined);
    },
    claudeQuotaState: () => claudeQuota!.state(),
    refreshClaudeQuota: endpoints => {
      if (demo) return claudeQuota!.state();
      if (!Array.isArray(endpoints) || endpoints.length > 200) throw new Error(t('main.invalidSshMachine'));
      return claudeQuota!.refresh(endpoints.map(accountEndpoint));
    },
    accountConversations: (target, cli) => accounts!.conversations(accountEndpoint(target), accountCli(cli)),
    closeAccountConversation: conversation => {
      if (!conversation || typeof conversation !== 'object' || typeof conversation.workspaceId !== 'string' || typeof conversation.sessionId !== 'string'
        || typeof conversation.paneId !== 'string') throw new Error('Invalid conversation');
      return accounts!.close(conversation);
    },
    scanAccountProcesses: (target, cli) => accounts!.scan(accountEndpoint(target), accountCli(cli)),
    switchAccount: (op, target, cli, key) => accounts!.switchTo(accountOp(op), accountEndpoint(target), accountCli(cli), accountRecordKey(key)),
    beginAccountLogin: (op, target, cli) => accounts!.beginLogin(accountOp(op), accountEndpoint(target), accountCli(cli)),
    checkAccountLogin: (target, cli) => accounts!.checkLogin(accountEndpoint(target), accountCli(cli)),
    cancelAccountLogin: (op, target, cli, keep) => accounts!.cancelLogin(accountOp(op), accountEndpoint(target), accountCli(cli), keep === true),
    recoverAccountSwitch: (op, target, cli) => accounts!.recover(accountOp(op), accountEndpoint(target), accountCli(cli)),
    forgetAccount: (target, cli, key) => accounts!.forget(accountEndpoint(target), accountCli(cli), accountRecordKey(key)),
    listSshConfigHosts: () => readSshConfigHosts(process.env.LECTERN_SSH_CONFIG_HOME || undefined),
    setLaunchPreferences: preferences => {
      const next = launchPreferences(preferences && typeof preferences === 'object' ? preferences : undefined);
      controller.backend.setLaunchPreferences(next);
      if (next.enableWorkflows === launchWorkflows) return;
      launchWorkflows = next.enableWorkflows;
      // Ultracode's availability in the model list depends on it (the cache lifetimes do not).
      controller.refreshModelCatalogs();
    },
    modelCatalog: (id, retry, file) => controller.modelCatalog(id, retry === true, file),
    getConversationSettings: (id, sid) => controller.getConversationSettings(id, sid),
    inspectConversationSettings: (id, file, options) => controller.inspectConversationSettings(id, file, options),
    validateConversationSettings: (id, file) => controller.validateConversationSettings(id, file),
    saveConversationSettings: (id, sid, file) => controllers.saveConversationSettings(id, sid, file),
    recentSettingsFiles: id => controller.recentSettingsFiles(id),
    rememberSettingsFile: (id, file, remove) => controller.rememberSettingsFile(id, file, remove === true),
    defaultSettingsFiles: () => controller.defaultSettingsFiles(),
    setDefaultSettingsFiles: (target, files) => {
      if (!target || typeof target !== 'object') throw new Error(t('main.invalidSshMachine'));
      return controller.setDefaultSettingsFiles({ kind: target.kind, host: target.host, port: target.port }, files);
    },
    recentSettingsFilesForMachine: target => {
      if (!target || typeof target !== 'object') throw new Error(t('main.invalidSshMachine'));
      return controller.recentSettingsFilesForMachine({ kind: target.kind, host: target.host, port: target.port });
    },
    revealWorkspace: async id => {
      const workspace = controller.store.get(id);
      if (workspace.kind !== 'local' || demo) throw new Error(t('main.revealLocalOnly'));
      const opened = await shell.openPath(workspace.cwd.replace(/^~(?=$|\/)/, app.getPath('home')));
      if (opened) throw new Error(opened);
    },
    listWorkspaceDirectories: (target, path, offset) => {
      if (demo) throw new Error(t('main.demoNoBrowse'));
      return controller.backend.listWorkspaceDirectories(target, path, offset);
    },
    createWorkspaceDirectory: (target, parentPath, name) => {
      if (demo) throw new Error(t('main.demoIsolatedOnly'));
      return controller.backend.createWorkspaceDirectory(target, parentPath, name);
    },
    joinFolderRead: async (expected, baselines) => {
      const workspace = controller.store.get(expected.id);
      if (controller.backend.isSshDisconnected(workspace)) return undefined;
      // An expired or failed scan leaves this window on its own retry schedule.
      const result = await controller.joinFolderRead(workspace.id, baselines, expected)?.catch(() => undefined);
      return controller.backend.isSshDisconnected(workspace) ? undefined : result;
    },
    discover: async (id, baselines) => {
      const workspace = controller.store.get(id);
      if (controller.backend.isSshDisconnected(workspace)) return undefined;
      const discovery = await controller.discover(id, baselines, () => {
        if (managedWindows.size < 2) return;
        try { broadcast('lectern:folder-read-started', id, Date.now()); }
        catch { /* A closing window must not cancel the owner's read. */ }
      }).catch(error => {
        if (error instanceof WorkspaceChangedError) return undefined;
        throw error;
      });
      if (!discovery || controller.backend.isSshDisconnected(workspace)) return undefined;
      // The machine answers: conversations on it whose reads failed (a dropped connection) read again.
      controllers.revive(workspace.kind === 'ssh' ? sshFolders({ host: workspace.host!, port: workspace.port }) : new Set([workspace.id]));
      controllers.prefetchRunning(id, discovery.sessions);
      return discovery;
    },
    replaySidebarStatus: () => controllers.replaySidebarStatus(),
    createSession: (id, options) => controller.createSession(id, options ?? {}),
    renameSession: (id, sid, title) => controllers.renameSession(id, sid, title),
    closeSession: (id, sid, pane, pid) => controllers.forSession(id, sid).closeSession(id, sid, pane, pid),
    resumeSession: (id, sid, nonce, options) => controllers.resumeSession(id, sid, nonce, { bypass: options?.bypass === true }),
    forkSession: (id, sid, pane, pid) => controllers.forSession(id, sid).forkSession(id, sid, pane, pid),
    bindSession: (id, sid, pane) => controller.bindSession(id, sid, pane),
    prefetchSession: async (id, sid) => {
      if (typeof id !== 'string' || typeof sid !== 'string') return;
      const workspace = controller.store.find(id);
      if (workspace && !controller.backend.isSshDisconnected(workspace)) controllers.prefetch(id, sid, true);
    },
    loadEarlierMessages: (id, sid, cursor, sizeMiB, delivery) =>
      snapshotReply(controllers.forSession(id, sid).loadEarlierMessages(id, sid, cursor, sizeMiB), delivery),
    turnIndex: (id, sid) => controllers.forSession(id, sid).turnIndex(id, sid),
    loadThroughTurn: (id, sid, uuid, sizeMiB, delivery) => {
      if (typeof uuid !== 'string') throw new Error('Invalid turn');
      return snapshotReply(controllers.forSession(id, sid).loadThroughTurn(id, sid, uuid, sizeMiB), delivery);
    },
    listSubagents: (id, sid) => controllers.forSession(id, sid).listSubagents(id, sid),
    answerQuestion: (id, sid, pane, pid, token, action) => controllers.forSession(id, sid).answerQuestion(id, sid, pane, pid, token, action),
    answerAsyncQuestion: (id, sid, pane, pid, target, action) => controllers.forSession(id, sid).answerAsyncQuestion(id, sid, pane, pid, target, action),
    answerPermission: (id, sid, pane, pid, token, action) => controllers.forSession(id, sid).answerPermission(id, sid, pane, pid, token, action),
    turnAction: (id, sid, pane, pid, action) => controllers.forSession(id, sid).turnAction(id, sid, pane, pid, action),
    sendMessage: (id, sid, text) => controllers.forSession(id, sid).sendMessage(id, sid, text),
    sendKey: (id, sid, key) => controllers.forSession(id, sid).sendKey(id, sid, key),
    setTerminalControl: (id, sid, enabled, token) => controllers.forSession(id, sid).setTerminalControl(id, sid, enabled, token),
    sendTerminalInput: (id, sid, token, input) => controllers.forSession(id, sid).sendTerminalInput(id, sid, token, input),
    getDirectoryTrust: (id, sid) => controllers.forSession(id, sid).getDirectoryTrust(id, sid),
    respondDirectoryTrust: (id, sid, token, decision) => controllers.forSession(id, sid).respondDirectoryTrust(id, sid, token, decision),
    getSessionSetting: (id, sid, kind) => controllers.forSession(id, sid).getSessionSetting(id, sid, kind),
    setUltracode: (id, sid, on) => controllers.forSession(id, sid).setUltracode(id, sid, on === true),
    setSessionSetting: (id, sid, token, option, mode) => controllers.forSession(id, sid).setSessionSetting(id, sid, token, option, mode === 'menu' ? 'menu' : 'inline'),
    ...updates.methods,
    // Opening the installer: it closes Lectern itself, which then quits without asking.
    openDownloadedUpdate: async () => { await updates.methods.openDownloadedUpdate(); installerOpenedAt = Date.now(); },
    quitPrompt: () => quitFlow?.current ?? null,
    quitPromptShown: id => { if (Number.isSafeInteger(id)) quitAcked = Math.max(quitAcked, id); },
    answerQuit: (id, answer, remember) => {
      if (!Number.isSafeInteger(id) || !quitAnswers.includes(answer)) throw new Error('Invalid quit answer');
      quitFlow?.answer(id, answer, remember === true);
    },
    quitPreferences: () => quitSettings!.get(),
    setQuitPreferences: preferences => quitSettings!.set(preferences),
    sshConnectionPreferences: () => sshSettings!.get(),
    setSshConnectionPreferences: async preferences => {
      const saved = await sshSettings!.set(preferences);
      await controller.backend.setSshConnectionPreferences(saved);
      return saved;
    },
  };
  const viewSlotOf = (sender: ManagedWindowRecord, view?: unknown) =>
    scopedViewSlot(sender.windowId, view === 'secondary' ? 'secondary' : 'primary');
  const sanitizeTabSummary = (raw: unknown): WindowTabSummary | undefined => {
    if (!raw || typeof raw !== 'object') return undefined;
    const item = raw as Record<string, unknown>;
    if (typeof item.workspaceId !== 'string' || typeof item.sessionId !== 'string') return undefined;
    return {
      workspaceId: item.workspaceId,
      sessionId: item.sessionId,
      title: typeof item.title === 'string' ? item.title.slice(0, 200) : '',
      ...(item.draft === true ? { draft: true as const } : {}),
      ...(item.special === 'settings' || item.special === 'usage' ? { special: item.special } : {}),
    };
  };
  tabDrag = new TabDragCoordinator({
    platform: process.platform,
    silentWindows,
    getWindow: id => managedWindows.get(id),
    listWindows: () => [...managedWindows.entries()],
    focusedWindowId: () => windowCoordinator.focusedWindowId,
    createDetachedWindow: opts => createWindow(opts),
    bringForward,
    holdTransfer: (ws, sid, ttlMs) => controllers.holdTransfer(ws, sid, ttlMs),
    peekSnapshot: (ws, sid) => controllers.peekSnapshot(ws, sid),
    sanitizeTab: sanitizeTabSummary,
    sanitizeReading: sanitizeReadingPosition,
  });
  const senderMethods: Record<string, (sender: ManagedWindowRecord, ...args: any[]) => unknown> = {
    windowReadable: sender => {
      const win = managedWindows.get(sender.windowId);
      return { readable: windowReadable(win), shown: windowShown(win) };
    },
    windowBootstrap: sender => sender.bootstrap,
    reportWindowTabs: (sender, tabs) => {
      if (Array.isArray(tabs) && windowCoordinator.updateTabs(sender.windowId, tabs)) broadcastRoster();
    },
    listWindows: () => windowCoordinator.roster(),
    holdTabTransfer: (_sender, workspaceId: string, sessionId: string) => {
      if (typeof workspaceId === 'string' && typeof sessionId === 'string') controllers.holdTransfer(workspaceId, sessionId);
    },
    tabDragStart: (sender, payload: TabDragStartPayload) => tabDrag?.start(sender.windowId, payload) ?? null,
    tabDragMove: (sender, payload?: TabDragMovePayload) => { tabDrag?.move(sender.windowId, payload); },
    tabDragEnd: (sender, payload?: { cancel?: boolean; screenX?: number; screenY?: number }) => tabDrag?.end(sender.windowId, payload) ?? { action: 'canceled' as const },
    detachTabToWindow: (sender, payload: DetachedTabPayload) => {
      const tab = sanitizeTabSummary(payload?.tab);
      if (!tab) throw new Error('Invalid tab');
      const readingPosition = sanitizeReadingPosition(payload?.readingPosition);
      const hasCoords = typeof payload?.screenX === 'number' && typeof payload?.screenY === 'number'
        && Number.isFinite(payload.screenX) && Number.isFinite(payload.screenY) && (payload.screenX !== 0 || payload.screenY !== 0);
      const pt = hasCoords ? { x: Math.round(payload.screenX!), y: Math.round(payload.screenY!) }
        : payload?.fromDrag ? screen.getCursorScreenPoint() : undefined;
      if (pt) {
        const candidates = [...managedWindows.entries()]
          .filter(([, win]) => !win.isDestroyed() && !win.isMinimized() && (silentWindows || win.isVisible()))
          .map(([id, win]) => ({ windowId: id, bounds: win.getBounds(), focused: id === windowCoordinator.focusedWindowId }));
        const hit = findTabBarDropTarget(pt, candidates, sender.windowId);
        if (hit) {
          const targetWin = managedWindows.get(hit.windowId);
          if (targetWin && !targetWin.isDestroyed()) {
            if (!tab.special && tab.workspaceId && tab.sessionId) controllers.holdTransfer(tab.workspaceId, tab.sessionId);
            targetWin.webContents.send('lectern:receive-tab', {
              tab, sidePanel: payload?.sidePanel, ...(readingPosition ? { readingPosition } : {}), clientX: hit.clientX,
            });
            if (!silentWindows) bringForward(targetWin);
            return { action: 'merged' as const, windowId: hit.windowId };
          }
        }
      }
      if (payload?.singleTab) return { action: 'noop' as const };
      if (!tab.special && tab.workspaceId && tab.sessionId) controllers.holdTransfer(tab.workspaceId, tab.sessionId);
      const initialSnapshot = !tab.special && tab.workspaceId && tab.sessionId ? controllers.peekSnapshot(tab.workspaceId, tab.sessionId) : undefined;
      const display = pt ? screen.getDisplayNearestPoint(pt) : screen.getPrimaryDisplay();
      const sourceWin = managedWindows.get(sender.windowId);
      const sourceSize = sourceWin && !sourceWin.isDestroyed() ? sourceWin.getBounds() : { width: 1120, height: 820 };
      const bounds = computeDetachedBounds(pt, display.workArea, { width: Math.min(sourceSize.width, 1280), height: Math.min(sourceSize.height, 880) }, windowCoordinator.size);
      const windowId = `win-${randomUUID().slice(0, 8)}`;
      const bootstrap: WindowBootstrap = {
        windowId, primary: false, initialTab: tab,
        initialSidePanel: payload?.sidePanel,
        ...(initialSnapshot ? { initialSnapshot } : {}),
        ...(readingPosition ? { initialReadingPosition: readingPosition } : {}),
        initialSidebarOpen: payload?.sidebarOpen === true,
      };
      const opened = createWindow({ windowId, bootstrap, bounds });
      if (!silentWindows) bringForward(opened);
      return { action: 'detached' as const, windowId };
    },
    openNewWindow: (_sender, options?: { sidebarOpen?: boolean }) => {
      const display = screen.getPrimaryDisplay();
      const bounds = computeDetachedBounds(undefined, display.workArea, { width: 1200, height: 840 }, windowCoordinator.size);
      const windowId = `win-${randomUUID().slice(0, 8)}`;
      const opened = createWindow({ windowId, bootstrap: { windowId, primary: false, initialSidebarOpen: options?.sidebarOpen ?? true }, bounds });
      if (!silentWindows) bringForward(opened);
      return { windowId };
    },
    focusWindowTab: (_sender, targetWindowId: string, workspaceId: string, sessionId: string) => {
      const win = typeof targetWindowId === 'string' ? managedWindows.get(targetWindowId) : undefined;
      if (!win || win.isDestroyed()) return false;
      bringForward(win);
      if (typeof workspaceId === 'string' && typeof sessionId === 'string') {
        win.webContents.send('lectern:activate-tab', { workspaceId, sessionId });
      }
      return true;
    },
    moveTabToWindow: (_sender, targetWindowId: string, payload: { tab: WindowTabSummary; sidePanel?: unknown; readingPosition?: unknown; insertIndex?: number; clientX?: number }) => {
      const win = typeof targetWindowId === 'string' ? managedWindows.get(targetWindowId) : undefined;
      const tab = sanitizeTabSummary(payload?.tab);
      if (!win || win.isDestroyed() || !tab) return false;
      if (!tab.special && tab.workspaceId && tab.sessionId) controllers.holdTransfer(tab.workspaceId, tab.sessionId);
      const readingPosition = sanitizeReadingPosition(payload?.readingPosition);
      win.webContents.send('lectern:receive-tab', {
        tab, sidePanel: payload?.sidePanel,
        ...(readingPosition ? { readingPosition } : {}),
        ...(typeof payload?.insertIndex === 'number' && Number.isInteger(payload.insertIndex) && payload.insertIndex >= 0 ? { insertIndex: payload.insertIndex } : {}),
        ...(typeof payload?.clientX === 'number' && Number.isFinite(payload.clientX) ? { clientX: Math.round(payload.clientX) } : {}),
      });
      bringForward(win);
      return true;
    },
    removeTabFromWindow: (_sender, sourceWindowId: string, target: { workspaceId: string; sessionId: string; special?: 'settings' | 'usage' }) => {
      const win = typeof sourceWindowId === 'string' ? managedWindows.get(sourceWindowId) : undefined;
      if (!win || win.isDestroyed() || !target || typeof target.workspaceId !== 'string' || typeof target.sessionId !== 'string') return false;
      win.webContents.send('lectern:remove-tab', {
        workspaceId: target.workspaceId, sessionId: target.sessionId,
        ...(target.special === 'settings' || target.special === 'usage' ? { special: target.special } : {}),
      });
      return true;
    },
    closeCurrentWindow: sender => {
      const win = managedWindows.get(sender.windowId);
      if (win && !win.isDestroyed()) win.close();
    },
    enableHistoryScan: async (sender, id) => {
      const saved = await controller.enableHistoryScan(id);
      broadcastExcept(sender.windowId, 'lectern:workspaces-changed');
      return saved;
    },
    saveWorkspace: async (sender, w) => {
      if (demo) throw new Error(t('main.demoIsolatedOnly'));
      validateWorkspace(w);
      if (sshOnly(process.platform) && w.kind !== 'ssh') throw new Error(sshOnlyMessage());
      artifactAccess.reset();
      attachmentThumbnails.clear();
      const previous = controller.store.find(w.id);
      controllers.releaseWorkspace(w.id, !!previous && sessionSettingsTarget(previous) === sessionSettingsTarget(w));
      const saved = await controller.saveWorkspace(w);
      broadcastExcept(sender.windowId, 'lectern:workspaces-changed');
      return saved;
    },
    removeWorkspace: async (sender, id) => {
      if (demo) throw new Error(t('main.demoFolderManaged'));
      artifactAccess.reset();
      attachmentThumbnails.clear();
      controllers.releaseWorkspace(id);
      await controller.removeWorkspace(id);
      broadcastExcept(sender.windowId, 'lectern:workspaces-changed');
    },
    completeComposer: (sender, id, view, request, query) => controller.backend.completions.query(controller.store.get(id), viewSlotOf(sender, view), request, query, demo),
    cancelComposerCompletion: (sender, view, request) => controller.backend.completions.cancel(viewSlotOf(sender, view), request),
    setTerminalVisible: (sender, id, sid, visible, view) => controllers.setTerminalVisible(id, sid, visible, viewSlotOf(sender, view)),
    watchSession: (sender, id, sid, view, delivery) =>
      snapshotReply(controllers.watch(id, sid, viewSlotOf(sender, view)), delivery),
    reloadSession: (sender, id, sid, view, delivery) =>
      snapshotReply(controllers.reload(id, sid, viewSlotOf(sender, view)), delivery),
    readWatchedSnapshot: (sender, id, sid, view) => controllers.readWatchedSnapshot(id, sid, viewSlotOf(sender, view)),
    unwatchSession: (sender, view) => controllers.release(viewSlotOf(sender, view)),
    setOpenChats: (sender, chats) => {
      if (!Array.isArray(chats)) return;
      const valid = chats.filter((chat): chat is { workspaceId: string; sessionId: string } =>
        !!chat && typeof chat === 'object' && typeof chat.workspaceId === 'string' && typeof chat.sessionId === 'string').slice(0, 400);
      // Keep this on the snapshot channel, ordered between the last packet
      // for a closed tab and any full packet sent when it is opened again.
      const contents = managedWindows.get(sender.windowId)?.webContents;
      if (contents && !contents.isDestroyed()) {
        const retention = snapshotWire.retain(contents, valid);
        if (retention) contents.send('lectern:snapshot', retention);
      }
      controllers.setOpenChatsForWindow(sender.windowId, valid, id => {
        const workspace = controller.store.find(id);
        return !!workspace && !controller.backend.isSshDisconnected(workspace);
      });
    },
    readHandoffHistory: (sender, ws, tip, source, cursor, size, view) => controllers.forSession(ws, tip).readHandoffHistory(ws, tip, source, cursor, size, viewSlotOf(sender, view)),
    releaseHandoffHistory: (sender, ws, tip, view) => controllers.forSession(ws, tip).releaseHandoffHistory(viewSlotOf(sender, view)),
    readSubagent: (sender, id, sid, agent, request, view) => controllers.forSession(id, sid).readSubagent(id, sid, agent, request, viewSlotOf(sender, view)),
    releaseSubagents: (sender, id, sid, view) => controllers.releaseSubagents(id, sid, viewSlotOf(sender, view)),
    readTaskOutput: (sender, id, sid, tool, request, view) => controllers.forSession(id, sid).readTaskOutput(id, sid, tool, request, viewSlotOf(sender, view)),
    releaseTaskOutputs: (sender, id, sid, view) => controllers.releaseTaskOutputs(id, sid, viewSlotOf(sender, view)),
  };
  const sshInputMethods = new Set(['createSession', 'closeSession', 'resumeSession', 'forkSession', 'renameSession', 'bindSession',
    'sendMessage', 'sendKey', 'answerQuestion', 'answerAsyncQuestion', 'answerPermission', 'turnAction', 'setTerminalControl', 'sendTerminalInput',
    'setSessionSetting', 'respondDirectoryTrust', 'setUltracode']);
  const sessionMethods = new Set(['closeSession', 'resumeSession', 'forkSession', 'renameSession', 'bindSession', 'watchSession', 'reloadSession', 'readWatchedSnapshot', 'loadEarlierMessages', 'turnIndex', 'loadThroughTurn', 'readHandoffHistory', 'releaseHandoffHistory', 'listSubagents', 'readSubagent', 'readTaskOutput', 'releaseTaskOutputs', 'releaseSubagents', 'answerQuestion', 'answerAsyncQuestion', 'answerPermission', 'turnAction', 'sendMessage', 'sendKey', 'setTerminalControl', 'sendTerminalInput', 'getSessionSetting', 'setSessionSetting', 'getDirectoryTrust', 'respondDirectoryTrust', 'setUltracode']);
  const registerIpc = (name: string, run: (sender: ManagedWindowRecord, args: any[]) => unknown) => {
    ipcMain.handle(`lectern:${name}`, (event, ...args) => {
      const sender = windowCoordinator.byWebContentsId(event.sender.id);
      if (!sender || event.senderFrame !== event.sender.mainFrame) throw new Error('Untrusted IPC sender');
      // Record method/context only. Argument bodies may contain prompts or credentials.
      if (name === 'reportRendererDiagnostic' || Object.hasOwn(petMethods, name)) return run(sender, args);
      return diagnostic.operation(`ipc.${name}`, {
        workspaceId: typeof args[0] === 'string' && ['discover', 'createSession', 'removeWorkspace', ...sessionMethods].includes(name) ? args[0] : undefined,
        sessionId: sessionMethods.has(name) && typeof args[1] === 'string' ? args[1] : undefined,
      }, async () => {
        const workspace = sshInputMethods.has(name) && typeof args[0] === 'string' ? controller.store.find(args[0]) : undefined;
        if (workspace?.kind !== 'ssh') return run(sender, args);
        const operation = { workspace };
        activeSshInputs.add(operation);
        try { return await controller.backend.withSshInput(workspace, async () => run(sender, args)); }
        finally { activeSshInputs.delete(operation); }
      });
    });
  };
  for (const [name, handler] of Object.entries(methods)) registerIpc(name, (_sender, args) => handler(...args));
  for (const [name, handler] of Object.entries(senderMethods)) registerIpc(name, (sender, args) => handler(sender, ...args));
  controllers = new SessionViews(controller, broadcastSnapshot,
    (frame, views) => forViewWindows(views, wc => wc.send('lectern:terminal-frame', frame)),
    update => broadcast('lectern:sidebar-status', update));
  controllers.observer = snapshot => {
    if (demo) return;
    const workspace = controller.store.find(snapshot.workspaceId);
    if (workspace) {
      accounts?.observe(snapshot, workspace);
      claudeQuota?.observe(snapshot, workspace);
    }
  };
  const onMenuAction = (action: MenuAction) => {
    if (action === 'newWindow') {
      const display = screen.getPrimaryDisplay();
      const bounds = computeDetachedBounds(undefined, display.workArea, { width: 1200, height: 840 }, windowCoordinator.size);
      const windowId = `win-${randomUUID().slice(0, 8)}`;
      const opened = createWindow({ windowId, bootstrap: { windowId, primary: false, initialSidebarOpen: true }, bounds });
      if (!silentWindows) bringForward(opened);
      return;
    }
    const target = activeOrPrimaryWindow();
    if (action === 'closeTab') {
      if (target && !target.isDestroyed() && target.isVisible() && !target.isMinimized()) {
        target.webContents.send('lectern:menu-action', action);
      }
      return;
    }
    if (!target) {
      const opened = createWindow();
      opened.webContents.once('did-finish-load', () => opened.webContents.send('lectern:menu-action', action));
    } else {
      hideAfterFullScreen = false;
      if (target.isMinimized()) target.restore();
      target.show();
      target.webContents.send('lectern:menu-action', action);
    }
  };
  const openMainWindow = () => { const target = activeOrPrimaryWindow(); if (target) bringForward(target); else createWindow(); };
  let trayMenu: Menu;
  const rebuildTrayMenu = () => {
    if (!tray) return;
    trayMenu = Menu.buildFromTemplate([
      { label: t('menu.openApp'), click: openMainWindow },
      // The hidden window's renderer toggles the pet without coming forward.
      { type: 'checkbox', label: t('pet.show'), checked: pet.enabled,
        click: () => { const target = activeOrPrimaryWindow(); if (target) target.webContents.send('lectern:menu-action', 'togglePet'); else onMenuAction('togglePet'); } },
      { type: 'separator' },
      { label: t('menu.quitApp'), click: () => app.quit() },
    ]);
    tray.setContextMenu(trayMenu);
  };
  const rebuildApplicationMenu = () => {
    installApplicationMenu(onMenuAction, pet.enabled);
    rebuildTrayMenu();
  };
  rebuildApplicationMenu();
  // A language switch applies at once: menu, renderer, and the texts the
  // backend put into open conversations' snapshots.
  onLocaleChange(locale => {
    diagnostic.event('app.locale', { locale }, 'info');
    rebuildApplicationMenu();
    pet.localeChanged();
    broadcast('lectern:locale', localeState());
    try { controllers.relocalize(); }
    catch (error) { diagnostic.event('app.locale_refresh_failed', { error: errorDetails(error) }, 'warn'); }
  });
  createWindow();
  tray = new Tray(trayIcon());
  tray.setToolTip(app.name);
  if (process.platform === 'win32') tray.on('click', openMainWindow);
  rebuildTrayMenu();
  if (automatedRun) Object.assign(globalThis, { __lecternTrayTest: {
    labels: () => trayMenu.items.map(item => item.type === 'separator' ? '-' : item.label),
    click: (index: number) => {
      const item = trayMenu.items[index];
      // Electron's MenuItem.click toggles a checkbox before calling its action.
      if (item && item.type !== 'separator') item.click();
    },
    clickIcon: openMainWindow,
  } });
}
if (!ownsProfile) app.quit();
else app.whenReady().then(boot).catch(error => {
  diagnostic.event('app.boot_failed', { error: errorDetails(error) }, 'error');
  const message = error instanceof Error ? error.message : String(error);
  // Nobody answers the modal box in an automated run: it would hold the app (and the test) until killed.
  if (silentWindows) console.error(`${t('menu.startFailed')}: ${message}`);
  else dialog.showErrorBox(t('menu.startFailed'), message);
  app.quit();
});
app.on('second-instance', () => { const target = activeOrPrimaryWindow(); if (target) bringForward(target); });
app.on('activate', () => {
  const target = activeOrPrimaryWindow();
  if (target) { if (!target.isVisible()) bringForward(target); }
  else if (controller) createWindow();
});
app.on('window-all-closed', () => app.quit());
// Every quit (app menu, ⌘Q / Ctrl+Q, Dock, tray menu) asks first
// while Lectern conversations run (quit-guard.ts); cleanup follows in shutDown().
app.on('before-quit', event => {
  if (shutdownState === 'done') return;
  event.preventDefault();
  if (shutdownState === 'cleaning') return;
  if (!quitFlow) return shutDown();
  const reason: QuitReason = systemEnding ? 'system' : installerRecent() ? 'installer' : 'user';
  quitFlow.request(reason);
});
process.on('uncaughtException', error => {
  diagnostic.event('process.uncaught_exception', { error: errorDetails(error) }, 'error');
  void flushDiagnostics().finally(() => app.exit(1));
});
process.on('unhandledRejection', reason => {
  diagnostic.event('process.unhandled_rejection', { error: errorDetails(reason) }, 'error');
  void flushDiagnostics();
});
app.on('child-process-gone', (_event, details) => diagnostic.event('app.child_process_gone', { ...details }, 'error'));
