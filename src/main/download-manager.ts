import { randomUUID } from 'node:crypto';
import { access, mkdir } from 'node:fs/promises';
import path from 'node:path';
import {
  isUnsafeAutoOpenFilename, safeDownloadFilename, type DownloadItem, type DownloadMode,
} from '../shared/downloads';
import { t } from '../shared/i18n';

const MAX_HISTORY = 12;
const PROGRESS_THROTTLE_MS = 80;

export interface DownloadHost {
  /** Lectern's default download directory (e.g. ~/Downloads/Lectern). */
  defaultDir(): string;
  /** Prompt the user for a destination path (`mode === 'saveAs'`). */
  saveAs(name: string): Promise<string | undefined>;
  /** Open a downloaded file with the OS default app. */
  openFile(filePath: string): Promise<void>;
  /** Reveal a downloaded file in Finder / File Manager. */
  revealFile(filePath: string): Promise<void> | void;
  /** Open the default download directory in Finder / File Manager. */
  openFolder(dirPath: string): Promise<void>;
  /** Broadcast the current downloads snapshot to all renderer windows. */
  broadcast(items: DownloadItem[]): void;
  now?: () => number;
}

interface ManagedDownload {
  item: DownloadItem;
  controller: AbortController;
  lastEmitAt: number;
  lastSpeedAt: number;
  lastSpeedBytes: number;
}

/** Pick a non-colliding file path inside `dir`: `report.pptx`, `report (1).pptx`, `report (2).pptx`, ... */
export async function uniqueDownloadPath(dir: string, rawName: string): Promise<string> {
  await mkdir(dir, { recursive: true });
  const clean = safeDownloadFilename(rawName);
  const ext = path.extname(clean);
  const stem = ext ? clean.slice(0, -ext.length) : clean;
  for (let i = 0; i < 1000; i++) {
    const candidate = path.join(dir, i === 0 ? clean : `${stem} (${i})${ext}`);
    try {
      await access(candidate);
    } catch {
      return candidate;
    }
  }
  return path.join(dir, `${stem}-${randomUUID().slice(0, 8)}${ext}`);
}

export interface DownloadTransfer {
  name: string;
  totalBytes?: number;
  write(destination: string, hooks: { signal: AbortSignal; onProgress: (receivedBytes: number) => void }): Promise<void>;
}

/**
 * Coordinates all file & attachment downloads with real streaming progress, cancellation,
 * automatic non-destructive saving to Lectern's default download folder, and safe auto-open.
 */
export class DownloadManager {
  private readonly entries = new Map<string, ManagedDownload>();
  private readonly now: () => number;

  constructor(private readonly host: DownloadHost) {
    this.now = host.now ?? (() => Date.now());
  }

  list(): DownloadItem[] {
    return [...this.entries.values()]
      .map(e => ({ ...e.item }))
      .sort((a, b) => b.startedAt - a.startedAt);
  }

  private emit() {
    this.prune();
    this.host.broadcast(this.list());
  }

  private prune() {
    const finished = [...this.entries.values()]
      .filter(e => e.item.status !== 'preparing' && e.item.status !== 'downloading')
      .sort((a, b) => (b.item.finishedAt ?? b.item.startedAt) - (a.item.finishedAt ?? a.item.startedAt));
    for (const old of finished.slice(MAX_HISTORY)) {
      this.entries.delete(old.item.id);
    }
  }

  async run(
    initialName: string,
    mode: DownloadMode,
    prepare: () => Promise<DownloadTransfer>,
  ): Promise<boolean> {
    const id = randomUUID();
    const startedAt = this.now();
    const controller = new AbortController();
    const entry: ManagedDownload = {
      item: {
        id,
        name: safeDownloadFilename(initialName),
        receivedBytes: 0,
        status: 'preparing',
        autoOpen: mode === 'open',
        startedAt,
      },
      controller,
      lastEmitAt: 0,
      lastSpeedAt: startedAt,
      lastSpeedBytes: 0,
    };
    this.entries.set(id, entry);
    this.emit();

    let transfer: DownloadTransfer;
    try {
      transfer = await prepare();
    } catch (error) {
      if (controller.signal.aborted) {
        entry.item.status = 'cancelled';
        entry.item.finishedAt = this.now();
        this.emit();
        return false;
      }
      entry.item.status = 'error';
      entry.item.error = error instanceof Error ? error.message : String(error);
      entry.item.finishedAt = this.now();
      this.emit();
      throw error;
    }

    if (controller.signal.aborted) {
      entry.item.status = 'cancelled';
      entry.item.finishedAt = this.now();
      this.emit();
      return false;
    }

    entry.item.name = safeDownloadFilename(transfer.name);
    if (transfer.totalBytes !== undefined) entry.item.totalBytes = transfer.totalBytes;

    let destination: string | undefined;
    try {
      destination = mode === 'saveAs'
        ? await this.host.saveAs(entry.item.name)
        : await uniqueDownloadPath(this.host.defaultDir(), entry.item.name);
    } catch (error) {
      entry.item.status = 'error';
      entry.item.error = error instanceof Error ? error.message : String(error);
      entry.item.finishedAt = this.now();
      this.emit();
      throw error;
    }

    if (!destination) {
      // User dismissed the Save As dialog: remove quietly without cluttering the tray.
      this.entries.delete(id);
      this.emit();
      return false;
    }

    if (controller.signal.aborted) {
      entry.item.status = 'cancelled';
      entry.item.finishedAt = this.now();
      this.emit();
      return false;
    }

    entry.item.destination = destination;
    entry.item.status = 'downloading';
    entry.lastSpeedAt = this.now();
    entry.lastSpeedBytes = 0;
    this.emit();

    const onProgress = (receivedBytes: number) => {
      if (entry.item.status !== 'downloading') return;
      entry.item.receivedBytes = receivedBytes;
      const now = this.now();
      const dt = now - entry.lastSpeedAt;
      if (dt >= 150) {
        const instant = ((receivedBytes - entry.lastSpeedBytes) / dt) * 1000;
        entry.item.speedBps = entry.item.speedBps === undefined
          ? instant
          : entry.item.speedBps * 0.65 + instant * 0.35;
        entry.lastSpeedAt = now;
        entry.lastSpeedBytes = receivedBytes;
      }
      if (now - entry.lastEmitAt >= PROGRESS_THROTTLE_MS || (entry.item.totalBytes !== undefined && receivedBytes >= entry.item.totalBytes)) {
        entry.lastEmitAt = now;
        this.emit();
      }
    };

    try {
      await transfer.write(destination, { signal: controller.signal, onProgress });
    } catch (error) {
      if (controller.signal.aborted) {
        entry.item.status = 'cancelled';
        entry.item.speedBps = undefined;
        entry.item.finishedAt = this.now();
        this.emit();
        return false;
      }
      entry.item.status = 'error';
      entry.item.speedBps = undefined;
      entry.item.error = error instanceof Error ? error.message : String(error);
      entry.item.finishedAt = this.now();
      this.emit();
      throw error;
    }

    entry.item.status = 'done';
    entry.item.speedBps = undefined;
    if (entry.item.totalBytes !== undefined) entry.item.receivedBytes = entry.item.totalBytes;
    entry.item.finishedAt = this.now();

    if (mode === 'open') {
      if (isUnsafeAutoOpenFilename(entry.item.name)) {
        entry.item.revealedInstead = true;
        this.emit();
        await Promise.resolve(this.host.revealFile(destination)).catch(() => {});
      } else {
        this.emit();
        await this.host.openFile(destination).catch(() => {});
      }
    } else {
      this.emit();
    }
    return true;
  }

  cancel(id: string): void {
    const entry = this.entries.get(id);
    if (!entry || (entry.item.status !== 'preparing' && entry.item.status !== 'downloading')) return;
    entry.controller.abort();
    entry.item.status = 'cancelled';
    entry.item.speedBps = undefined;
    entry.item.finishedAt = this.now();
    this.emit();
  }

  async openFile(id: string): Promise<void> {
    const entry = this.entries.get(id);
    if (!entry?.item.destination || entry.item.status !== 'done') throw new Error(t('main.downloadNotFound'));
    await this.host.openFile(entry.item.destination);
  }

  async revealFile(id: string): Promise<void> {
    const entry = this.entries.get(id);
    if (!entry?.item.destination || entry.item.status !== 'done') throw new Error(t('main.downloadNotFound'));
    await Promise.resolve(this.host.revealFile(entry.item.destination));
  }

  async openDownloadsFolder(): Promise<void> {
    const dir = this.host.defaultDir();
    await mkdir(dir, { recursive: true });
    await this.host.openFolder(dir);
  }

  dismiss(id: string): void {
    const entry = this.entries.get(id);
    if (!entry || entry.item.status === 'preparing' || entry.item.status === 'downloading') return;
    this.entries.delete(id);
    this.emit();
  }

  clearFinished(): void {
    for (const [id, entry] of this.entries) {
      if (entry.item.status !== 'preparing' && entry.item.status !== 'downloading') this.entries.delete(id);
    }
    this.emit();
  }
}
