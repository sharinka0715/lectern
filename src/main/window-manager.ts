import type { WindowBootstrap, WindowRosterEntry, WindowTabSummary } from '../shared/types';

export interface WindowRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface WindowHitCandidate {
  windowId: string;
  bounds: WindowRect;
  focused?: boolean;
}

/** Hit-test whether a screen cursor drop point lands on another Lectern window's top Chrome tab bar band. */
export function findTabBarDropTarget(
  point: { x: number; y: number } | undefined,
  windows: readonly WindowHitCandidate[],
  excludeWindowId?: string,
  stickyWindowId?: string,
): { windowId: string; clientX: number } | undefined {
  if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) return undefined;
  const ordered = [...windows]
    .filter(win => win.windowId !== excludeWindowId && win.bounds.width > 0 && win.bounds.height > 0)
    .sort((a, b) => Number(b.windowId === stickyWindowId) - Number(a.windowId === stickyWindowId)
      || Number(!!b.focused) - Number(!!a.focused));
  for (const win of ordered) {
    const { x, y, width } = win.bounds;
    const sticky = win.windowId === stickyWindowId;
    const padX = sticky ? 20 : 8;
    const topPad = sticky ? 34 : 18;
    const bottomPad = sticky ? 92 : 66;
    if (point.x >= x - padX && point.x <= x + width + padX && point.y >= y - topPad && point.y <= y + bottomPad) {
      return { windowId: win.windowId, clientX: Math.max(0, Math.min(width, Math.round(point.x - x))) };
    }
  }
  return undefined;
}

/** Position a dragged real window so the grabbed tab stays locked right under the cursor. */
export function computeDraggedWindowBounds(
  point: { x: number; y: number },
  anchor: { x: number; y: number },
  size: { width: number; height: number },
): WindowRect {
  return {
    x: Math.round(point.x - anchor.x),
    y: Math.round(point.y - anchor.y),
    width: Math.max(850, Math.round(size.width)),
    height: Math.max(600, Math.round(size.height)),
  };
}

export interface ManagedWindowRecord {
  windowId: string;
  webContentsId: number;
  primary: boolean;
  index: number;
  tabs: WindowTabSummary[];
  bootstrap: WindowBootstrap;
}

/**
 * Pure multi-window coordinator shared by Electron main and unit tests.
 * Tracks open Lectern windows, their human-friendly 1-based numbers ("窗口 1", "窗口 2"…),
 * open tab rosters across windows, and safe multi-monitor placement for torn-off tabs.
 */
export class WindowCoordinator {
  private readonly records = new Map<string, ManagedWindowRecord>();
  private readonly byContents = new Map<number, string>();
  private nextIndex = 1;
  private focusedId?: string;

  register(windowId: string, webContentsId: number, bootstrap: WindowBootstrap): ManagedWindowRecord {
    const used = new Set([...this.records.values()].map(item => item.index));
    let index = 1;
    while (used.has(index)) index++;
    this.nextIndex = Math.max(this.nextIndex, index + 1);
    const initialTabs = bootstrap.initialTab ? [bootstrap.initialTab] : [];
    const record: ManagedWindowRecord = {
      windowId,
      webContentsId,
      primary: bootstrap.primary,
      index,
      tabs: initialTabs,
      bootstrap,
    };
    this.records.set(windowId, record);
    this.byContents.set(webContentsId, windowId);
    this.focusedId = windowId;
    return record;
  }

  unregister(windowId: string): ManagedWindowRecord | undefined {
    const record = this.records.get(windowId);
    if (!record) return undefined;
    this.records.delete(windowId);
    this.byContents.delete(record.webContentsId);
    if (this.focusedId === windowId) {
      this.focusedId = [...this.records.keys()].at(-1);
    }
    return record;
  }

  setFocused(windowId: string) {
    if (this.records.has(windowId)) this.focusedId = windowId;
  }

  get size() {
    return this.records.size;
  }

  get focusedWindowId() {
    return this.focusedId;
  }

  byWindowId(windowId: string): ManagedWindowRecord | undefined {
    return this.records.get(windowId);
  }

  byWebContentsId(webContentsId: number): ManagedWindowRecord | undefined {
    const id = this.byContents.get(webContentsId);
    return id ? this.records.get(id) : undefined;
  }

  hasWebContentsId(webContentsId: number | undefined): boolean {
    return webContentsId !== undefined && this.byContents.has(webContentsId);
  }

  updateTabs(windowId: string, tabs: WindowTabSummary[]): boolean {
    const record = this.records.get(windowId);
    if (!record) return false;
    const sanitized = tabs
      .filter(item => !!item && typeof item === 'object' && typeof item.workspaceId === 'string' && typeof item.sessionId === 'string')
      .slice(0, 200)
      .map(item => ({
        workspaceId: item.workspaceId,
        sessionId: item.sessionId,
        title: typeof item.title === 'string' ? item.title.slice(0, 200) : '',
        ...(item.draft ? { draft: true as const } : {}),
        ...(item.special === 'settings' || item.special === 'usage' ? { special: item.special } : {}),
      }));
    record.tabs = sanitized;
    return true;
  }

  roster(): WindowRosterEntry[] {
    return [...this.records.values()]
      .sort((a, b) => a.index - b.index)
      .map(record => ({
        windowId: record.windowId,
        index: record.index,
        focused: record.windowId === this.focusedId,
        tabs: record.tabs,
      }));
  }

  /** Find another window that currently has this conversation open. */
  findOwner(workspaceId: string, sessionId: string, excludeWindowId?: string): ManagedWindowRecord | undefined {
    if (!workspaceId || !sessionId) return undefined;
    for (const record of this.records.values()) {
      if (record.windowId === excludeWindowId) continue;
      if (record.tabs.some(tab => !tab.special && tab.workspaceId === workspaceId && tab.sessionId === sessionId)) {
        return record;
      }
    }
    return undefined;
  }
}

/**
 * Compute initial bounds for a torn-off window dropped at `(screenX, screenY)` on a target display's `workArea`.
 * Keeps the window titlebar under the cursor and clamped cleanly inside the target screen.
 */
export function computeDetachedBounds(
  point: { x?: number; y?: number } | undefined,
  workArea: WindowRect,
  preferred: { width: number; height: number } = { width: 1120, height: 820 },
  cascadeIndex = 0,
): WindowRect {
  const width = Math.min(preferred.width, Math.max(850, workArea.width));
  const height = Math.min(preferred.height, Math.max(600, workArea.height));
  let x: number;
  let y: number;
  if (typeof point?.x === 'number' && Number.isFinite(point.x) && typeof point?.y === 'number' && Number.isFinite(point.y)) {
    x = Math.round(point.x - Math.min(180, width * 0.2));
    y = Math.round(point.y - 20);
  } else {
    const step = (cascadeIndex % 6) * 28;
    x = Math.round(workArea.x + Math.max(0, (workArea.width - width) / 2) + step);
    y = Math.round(workArea.y + Math.max(0, (workArea.height - height) / 2) + step);
  }
  const maxX = workArea.x + Math.max(0, workArea.width - width);
  const maxY = workArea.y + Math.max(0, workArea.height - height);
  return {
    x: Math.max(workArea.x, Math.min(maxX, x)),
    y: Math.max(workArea.y, Math.min(maxY, y)),
    width,
    height,
  };
}

/** Scope a pane view ('primary' | 'secondary') to its window for SessionViews / Controller isolation. */
export function scopedViewSlot(windowId: string, view: 'primary' | 'secondary'): `${string}:${'primary' | 'secondary'}` | 'primary' | 'secondary' {
  return windowId === 'main' ? view : `${windowId}:${view}`;
}
