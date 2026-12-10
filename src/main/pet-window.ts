import { BrowserWindow, ipcMain, Menu, screen, type MenuItemConstructorOptions } from 'electron';
import { petWindowBehavior } from './pet-window-options';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { diagnostic } from '../diagnostics';
import { dateTimeText, getLocale, t } from '../shared/i18n';
import {
  defaultPetPreferences, emptyPetSummary, petKindLabels, petPreferencesOf, petSizes,
  type PetInfo, type PetLayout, type PetScreenPoint, type PetSize, type PetSummary, type PetTarget, type PetWindowState,
} from '../shared/pet';
import type { MenuAction } from '../shared/types';
import type { PetLibrary } from './pet-library';
import { clampPet, defaultPetPosition, layoutPet, nearestPetDisplay, resizePet, restorePetPosition, type Rect } from './pet-window-geometry';

const compact: PetSize = { width: 0, height: 0 };
const fallbackKey = defaultPetPreferences.petKey;
const boundedDimension = (value: number, limit: number) => Number.isFinite(value) ? Math.ceil(Math.max(0, Math.min(value, limit))) : 0;
const validPoint = (point: PetScreenPoint) => Number.isFinite(point?.screenX) && Number.isFinite(point?.screenY);

export class PetWindow {
  private win?: BrowserWindow;
  private ready = false;
  private shown = false;
  private prefs = defaultPetPreferences;
  private selected?: PetInfo;
  private summary = emptyPetSummary;
  private mainFocused = false;
  private dndUntil?: number;
  private dndTimer?: ReturnType<typeof setTimeout>;
  private refreshTimer?: ReturnType<typeof setInterval>;
  private sprite?: Rect;
  private panel = compact;
  private drag?: { sprite: Rect; point: PetScreenPoint };
  private preferencesRevision = 0;
  private positionWrite = Promise.resolve();
  private readonly positionFile: string;

  constructor(private readonly options: {
    library: PetLibrary;
    userData: string;
    devUrl?: string;
    mainWindow(): BrowserWindow | undefined;
    bringForward(win: BrowserWindow): void;
    menuAction(action: MenuAction): void;
  }) {
    this.positionFile = path.join(options.userData, 'pet-window.json');
    const methods = {
      ready: () => { this.ready = true; this.publish(); },
      layout: (size: PetSize) => this.layout(size),
      dragStart: (point: PetScreenPoint) => {
        if (this.sprite && validPoint(point)) this.drag = { sprite: this.sprite, point };
      },
      dragMove: (point: PetScreenPoint) => this.move(point),
      dragEnd: () => this.endDrag(),
      open: (target: PetTarget) => this.open(target),
      showMain: () => { this.showMain(); },
      contextMenu: () => this.contextMenu(),
    };
    for (const [name, handler] of Object.entries(methods)) {
      ipcMain.handle(`lectern-pet:${name}`, (event, arg) => {
        const contents = this.win?.webContents;
        if (!contents || event.sender !== contents || event.senderFrame !== contents.mainFrame) throw new Error('Untrusted IPC sender');
        return handler(arg);
      });
    }
    screen.on('display-removed', this.reposition).on('display-metrics-changed', this.reposition);
  }

  get enabled() { return this.prefs.enabled; }

  async setPreferences(value: unknown) {
    const previous = this.prefs;
    const prefs = this.prefs = petPreferencesOf(value);
    const revision = ++this.preferencesRevision;
    if (!prefs.enabled) {
      this.destroyWindow();
      return;
    }
    if (this.sprite && previous.size !== prefs.size) {
      this.sprite = resizePet(this.sprite, petSizes[prefs.size], screen.getAllDisplays());
      this.applyLayout();
      this.savePosition();
    }
    if (previous.overFullscreen !== prefs.overFullscreen) this.applyWorkspaces();
    if (!this.win || this.selected?.key !== prefs.petKey) {
      await this.options.library.list();
      if (revision !== this.preferencesRevision) return;
      this.refreshPet();
      if (!this.win && this.selected) await this.create(revision);
      if (this.win) this.startRefresh();
    }
    this.publish();
  }

  refreshPet() {
    if (!this.enabled) return;
    const preferred = this.options.library.get(this.prefs.petKey);
    const next = preferred ?? this.options.library.get(fallbackKey);
    if (!preferred && this.prefs.petKey !== fallbackKey) {
      const missing = this.prefs.petKey;
      this.prefs = { ...this.prefs, petKey: fallbackKey };
      diagnostic.event('pet.fallback', { source: missing.split(':')[0] }, 'info');
      this.options.mainWindow()?.webContents.send('lectern:pet-fallback', missing);
    }
    if (next?.source === 'builtin') clearInterval(this.refreshTimer);
    if (next && JSON.stringify(next) !== JSON.stringify(this.selected)) {
      this.selected = next;
      this.publish();
    }
  }

  setSummary(summary: PetSummary) {
    if (!this.enabled || !summary || !Array.isArray(summary.items) || !Array.isArray(summary.events)) return;
    this.summary = { ...summary, events: [...this.summary.events, ...summary.events] };
    this.publish();
  }

  setMainFocused(readable: boolean) {
    if (this.mainFocused === readable) return;
    this.mainFocused = readable;
    this.publish();
  }

  localeChanged() {
    this.refreshPet();
    this.publish();
  }

  setDnd(minutes: number) {
    clearTimeout(this.dndTimer);
    const duration = Number.isFinite(minutes) ? Math.min(minutes * 60_000, 2_147_483_647) : 0;
    this.dndUntil = duration > 0 ? Date.now() + duration : undefined;
    if (this.dndUntil) this.dndTimer = setTimeout(() => this.setDnd(0), duration);
    this.publish();
  }

  async resetPosition() {
    this.drag = undefined;
    this.sprite = defaultPetPosition(petSizes[this.prefs.size], screen.getPrimaryDisplay());
    this.applyLayout();
    this.savePosition();
    await this.positionWrite;
  }

  dispose() {
    this.prefs = { ...this.prefs, enabled: false };
    ++this.preferencesRevision;
    clearTimeout(this.dndTimer);
    screen.removeListener('display-removed', this.reposition).removeListener('display-metrics-changed', this.reposition);
    this.destroyWindow();
    return this.positionWrite;
  }

  private async create(revision: number) {
    const saved = this.sprite ? undefined : await readFile(this.positionFile, 'utf8').then(text => JSON.parse(text)).catch(() => undefined);
    if (revision !== this.preferencesRevision || this.win || !this.options.mainWindow()) return;
    this.sprite ??= restorePetPosition(petSizes[this.prefs.size], saved, screen.getAllDisplays(), screen.getPrimaryDisplay());
    const win = this.win = new BrowserWindow({
      ...this.sprite, show: false, frame: false, transparent: true, resizable: false, movable: false,
      minimizable: false, maximizable: false, fullscreenable: false, ...petWindowBehavior(process.platform), skipTaskbar: true,
      hasShadow: false, alwaysOnTop: true, backgroundColor: '#00000000', title: t('pet.windowTitle'),
      webPreferences: {
        preload: path.join(__dirname, 'pet-preload.cjs'), contextIsolation: true, nodeIntegration: false,
        sandbox: true, spellcheck: false,
      },
    });
    win.setAlwaysOnTop(true, 'floating');
    this.applyWorkspaces();
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', event => event.preventDefault());
    win.webContents.on('will-attach-webview', event => event.preventDefault());
    win.webContents.on('context-menu', event => event.preventDefault());
    win.on('closed', () => {
      if (this.win !== win) return;
      if (this.shown) diagnostic.event('pet.hidden', {}, 'info');
      this.win = undefined;
      this.ready = this.shown = false;
      this.panel = compact;
      this.drag = undefined;
      clearInterval(this.refreshTimer);
    });
    try {
      if (this.options.devUrl) await win.loadURL(new URL('pet.html', this.options.devUrl).href);
      else await win.loadFile(path.join(__dirname, '../renderer/pet.html'));
      if (this.win === win && !win.isDestroyed()) {
        win.showInactive();
        this.shown = true;
        diagnostic.event('pet.shown', { source: this.selected?.source }, 'info');
        this.publish();
      }
    } catch {
      if (!win.isDestroyed()) win.destroy();
    }
  }

  private destroyWindow() {
    clearInterval(this.refreshTimer);
    this.win?.destroy();
    this.selected = undefined;
    this.summary = emptyPetSummary;
  }

  private startRefresh() {
    clearInterval(this.refreshTimer);
    if (this.selected?.source === 'builtin') return;
    this.refreshTimer = setInterval(() => {
      void this.options.library.refresh(this.prefs.petKey).then(() => this.refreshPet());
    }, 5000);
  }

  private applyWorkspaces() {
    if (process.platform === 'darwin') this.win?.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: this.prefs.overFullscreen });
  }

  private publish() {
    if (!this.win || !this.ready || !this.shown || !this.selected) return;
    const state: PetWindowState = {
      pet: this.selected, prefs: this.prefs, summary: this.summary, locale: getLocale(),
      mainFocused: this.mainFocused, dnd: !!this.dndUntil, dndUntil: this.dndUntil,
    };
    this.win.webContents.send('lectern-pet:state', state);
    if (this.summary.events.length) this.summary = { ...this.summary, events: [] };
  }

  private layout(size: PetSize): PetLayout {
    // The measured surface includes room for controls outside the capsule edges.
    this.panel = { width: boundedDimension(size?.width, 330), height: boundedDimension(size?.height, 261) };
    return this.applyLayout() ?? { align: 'left', vertical: 'above' };
  }

  private applyLayout(): PetLayout | undefined {
    if (!this.sprite) return;
    const { bounds, align, vertical } = layoutPet(this.sprite, screen.getAllDisplays(), this.panel);
    const win = this.win;
    if (win) {
      const current = win.getBounds();
      if (bounds.x !== current.x || bounds.y !== current.y || bounds.width !== current.width || bounds.height !== current.height) win.setBounds(bounds);
    }
    return { align, vertical };
  }

  private reposition = () => {
    if (!this.sprite) return;
    const display = nearestPetDisplay(this.sprite, screen.getAllDisplays());
    this.sprite = clampPet(this.sprite, display);
    this.applyLayout();
    this.publish();
  };

  private move(point: PetScreenPoint) {
    if (!this.drag || !validPoint(point)) return;
    const { sprite, point: start } = this.drag;
    this.sprite = {
      ...sprite, x: Math.round(sprite.x + point.screenX - start.screenX), y: Math.round(sprite.y + point.screenY - start.screenY),
    };
    this.applyLayout();
  }

  private endDrag() {
    if (!this.drag) return;
    this.drag = undefined;
    this.reposition();
    this.savePosition();
    return this.positionWrite;
  }

  private savePosition() {
    if (!this.sprite) return;
    const { x, y } = this.sprite;
    const displayId = nearestPetDisplay(this.sprite, screen.getAllDisplays()).id;
    this.positionWrite = this.positionWrite.then(async () => {
      await mkdir(this.options.userData, { recursive: true, mode: 0o700 });
      await writeFile(this.positionFile + '.tmp', JSON.stringify({ version: 1, displayId, x, y }), { mode: 0o600 });
      await rename(this.positionFile + '.tmp', this.positionFile);
    }).catch(() => {});
  }

  private showMain() {
    const main = this.options.mainWindow();
    if (main && !main.isDestroyed()) {
      this.options.bringForward(main);
      return main;
    }
  }

  private open(target: PetTarget) {
    if (typeof target?.workspaceId !== 'string' || typeof target.sessionId !== 'string') return;
    this.showMain()?.webContents.send('lectern:open-session', { workspaceId: target.workspaceId, sessionId: target.sessionId });
  }

  private contextMenu() {
    const items: MenuItemConstructorOptions[] = [{ label: t('pet.openMain'), click: () => this.showMain() }];
    if (this.summary.items.length) {
      items.push({ type: 'separator' });
      for (const item of this.summary.items.slice(0, 8)) {
        const title = this.prefs.showTitles ? item.title : t('pet.location', { machine: item.machine, folder: item.folder });
        items.push({ label: t('pet.menuSession', { status: t(petKindLabels[item.kind]), title }), click: () => this.open(item) });
      }
    }
    items.push(
      { type: 'separator' },
      {
        label: this.dndUntil ? t('pet.endDnd', { time: dateTimeText(this.dndUntil, { hour: 'numeric', minute: '2-digit' }) }) : t('pet.dnd'),
        click: () => this.setDnd(this.dndUntil ? 0 : 60),
      },
      { label: t('pet.hide'), click: () => this.options.menuAction('hidePet') },
      { label: t('pet.settings'), click: () => { this.showMain(); this.options.menuAction('petSettings'); } },
    );
    Menu.buildFromTemplate(items).popup({ window: this.win });
  }
}
