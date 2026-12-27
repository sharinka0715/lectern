import { randomUUID } from 'node:crypto';
import { screen, type BrowserWindow } from 'electron';
import type {
  SavedReadingPosition,
  SessionSnapshot,
  TabDragEndResult,
  TabDragHoverEvent,
  TabDragMovePayload,
  TabDragPreviewInfo,
  TabDragStartPayload,
  WindowBootstrap,
  WindowTabSummary,
} from '../shared/types';
import { computeDraggedWindowBounds, findTabBarDropTarget, type WindowRect } from './window-manager';

interface ActiveTabDrag {
  sourceWindowId: string;
  singleTab: boolean;
  tab: WindowTabSummary;
  preview: TabDragPreviewInfo;
  sidePanel?: unknown;
  readingPosition?: SavedReadingPosition;
  tabWidth: number;
  anchor: { x: number; y: number };
  movingWindowId: string;
  originBounds: WindowRect;
  movingSize: { width: number; height: number };
  readyToShow: boolean;
  hoveredWindowId?: string;
  hoveredClientX?: number;
}

export interface TabDragHost {
  platform: NodeJS.Platform;
  silentWindows: boolean;
  getWindow(windowId: string): BrowserWindow | undefined;
  listWindows(): [string, BrowserWindow][];
  focusedWindowId(): string | undefined;
  createDetachedWindow(options: { windowId: string; bootstrap: WindowBootstrap; bounds: WindowRect; startHidden: boolean }): BrowserWindow;
  bringForward(win: BrowserWindow): void;
  holdTransfer(workspaceId: string, sessionId: string, ttlMs?: number): void;
  peekSnapshot(workspaceId: string, sessionId: string): SessionSnapshot | undefined;
  sanitizeTab(raw: unknown): WindowTabSummary | undefined;
  sanitizeReading(raw: unknown): SavedReadingPosition | undefined;
}

const finitePoint = (x?: number, y?: number) =>
  typeof x === 'number' && typeof y === 'number' && Number.isFinite(x) && Number.isFinite(y) && (x !== 0 || y !== 0)
    ? { x: Math.round(x), y: Math.round(y) }
    : undefined;

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

/**
 * Main-process coordinator for Chrome-native tab dragging:
 * - Tearing a tab out of a multi-tab window immediately spawns the real detached BrowserWindow under the cursor.
 * - Dragging a single-tab window moves that real window directly.
 * - Hovering any Lectern window's top Chrome tab bar opens a live reserved insertion slot (with magnetic hysteresis).
 */
export class TabDragCoordinator {
  private active?: ActiveTabDrag;

  constructor(private readonly host: TabDragHost) {}

  private sendHover(windowId: string | undefined, event: TabDragHoverEvent) {
    if (!windowId) return;
    const win = this.host.getWindow(windowId);
    if (win && !win.isDestroyed() && !win.webContents.isDestroyed()) {
      win.webContents.send('lectern:tab-drag-hover', event);
    }
  }

  private clearHover(drag: ActiveTabDrag) {
    if (!drag.hoveredWindowId) return;
    this.sendHover(drag.hoveredWindowId, { active: false });
    drag.hoveredWindowId = undefined;
    drag.hoveredClientX = undefined;
  }

  start(sourceWindowId: string, payload: TabDragStartPayload): { windowId: string } | null {
    if (this.active) this.end(this.active.sourceWindowId, { cancel: true });
    const tab = this.host.sanitizeTab(payload?.tab);
    const sourceWin = this.host.getWindow(sourceWindowId);
    if (!tab || !sourceWin || sourceWin.isDestroyed()) return null;

    const readingPosition = this.host.sanitizeReading(payload?.readingPosition);
    const pt = finitePoint(payload?.screenX, payload?.screenY) ?? screen.getCursorScreenPoint();
    const originBounds = sourceWin.getBounds();
    const singleTab = payload?.singleTab === true;
    const tabWidth = clamp(Number(payload?.tabWidth) || 168, 96, 240);
    const agent = typeof payload?.agent === 'string' && payload.agent.length <= 32 ? payload.agent : undefined;
    const preview: TabDragPreviewInfo = {
      workspaceId: tab.workspaceId,
      sessionId: tab.sessionId,
      title: tab.title,
      ...(agent && { agent }),
      ...(tab.special && { special: tab.special }),
      ...(tab.draft && { draft: true as const }),
      tabWidth,
    };

    if (!tab.special && tab.workspaceId && tab.sessionId) {
      this.host.holdTransfer(tab.workspaceId, tab.sessionId, 60_000);
    }

    if (singleTab) {
      const anchor = {
        x: clamp(pt.x - originBounds.x, 24, Math.max(24, originBounds.width - 24)),
        y: clamp(pt.y - originBounds.y, 8, 44),
      };
      this.active = {
        sourceWindowId,
        singleTab: true,
        tab,
        preview,
        sidePanel: payload?.sidePanel,
        readingPosition,
        tabWidth,
        anchor,
        movingWindowId: sourceWindowId,
        originBounds,
        movingSize: { width: originBounds.width, height: originBounds.height },
        readyToShow: true,
      };
      this.updatePosition(this.active, pt);
      return { windowId: sourceWindowId };
    }

    const initialSnapshot = !tab.special && tab.workspaceId && tab.sessionId
      ? this.host.peekSnapshot(tab.workspaceId, tab.sessionId)
      : undefined;
    const movingSize = {
      width: Math.max(850, Math.min(originBounds.width, 1280)),
      height: Math.max(600, Math.min(originBounds.height, 880)),
    };
    const leftInset = this.host.platform === 'darwin' ? 88 : 34;
    const grabX = clamp(Number(payload?.grabOffsetX) || Math.round(tabWidth / 2), 14, Math.max(24, tabWidth - 14));
    const grabY = clamp(Number(payload?.grabOffsetY) || 18, 8, 32);
    const anchor = { x: leftInset + grabX, y: 6 + grabY };
    const bounds = computeDraggedWindowBounds(pt, anchor, movingSize);
    const windowId = `win-${randomUUID().slice(0, 8)}`;
    const bootstrap: WindowBootstrap = {
      windowId,
      primary: false,
      initialTab: tab,
      initialSidePanel: payload?.sidePanel,
      ...(initialSnapshot ? { initialSnapshot } : {}),
      ...(readingPosition ? { initialReadingPosition: readingPosition } : {}),
      initialSidebarOpen: false,
    };

    const newWin = this.host.createDetachedWindow({ windowId, bootstrap, bounds, startHidden: true });
    newWin.setIgnoreMouseEvents(true);
    const drag: ActiveTabDrag = {
      sourceWindowId,
      singleTab: false,
      tab,
      preview,
      sidePanel: payload?.sidePanel,
      readingPosition,
      tabWidth,
      anchor,
      movingWindowId: windowId,
      originBounds,
      movingSize,
      readyToShow: false,
    };
    this.active = drag;

    const reveal = () => {
      if (newWin.isDestroyed()) return;
      if (this.active === drag) {
        drag.readyToShow = true;
        if (!drag.hoveredWindowId && !this.host.silentWindows) {
          newWin.setOpacity(0.96);
          newWin.showInactive();
          newWin.moveTop();
        }
      } else {
        // User released before first paint finished: finalize cleanly in place.
        newWin.setIgnoreMouseEvents(false);
        newWin.setOpacity(1);
        if (!this.host.silentWindows) this.host.bringForward(newWin);
      }
    };
    newWin.once('ready-to-show', reveal);
    if (this.host.silentWindows) drag.readyToShow = true;
    this.updatePosition(drag, pt);
    return { windowId };
  }

  move(sourceWindowId: string, payload?: TabDragMovePayload) {
    const drag = this.active;
    if (!drag || drag.sourceWindowId !== sourceWindowId) return;
    const pt = finitePoint(payload?.screenX, payload?.screenY) ?? screen.getCursorScreenPoint();
    this.updatePosition(drag, pt);
  }

  private updatePosition(drag: ActiveTabDrag, pt: { x: number; y: number }) {
    const movingWin = this.host.getWindow(drag.movingWindowId);
    if (!movingWin || movingWin.isDestroyed()) return;

    const focusedId = this.host.focusedWindowId();
    const candidates = this.host.listWindows()
      .filter(([id, win]) => id !== drag.movingWindowId && !win.isDestroyed() && !win.isMinimized() && (this.host.silentWindows || win.isVisible()))
      .map(([id, win]) => ({ windowId: id, bounds: win.getBounds(), focused: id === focusedId }));
    const hit = findTabBarDropTarget(pt, candidates, drag.movingWindowId, drag.hoveredWindowId);

    if (hit) {
      if (drag.hoveredWindowId && drag.hoveredWindowId !== hit.windowId) {
        this.sendHover(drag.hoveredWindowId, { active: false });
      }
      drag.hoveredWindowId = hit.windowId;
      drag.hoveredClientX = hit.clientX;
      this.sendHover(hit.windowId, {
        active: true,
        sourceWindowId: drag.sourceWindowId,
        tab: drag.preview,
        clientX: hit.clientX,
        tabWidth: drag.tabWidth,
      });
      if (!drag.singleTab) {
        if (!this.host.silentWindows && movingWin.isVisible()) movingWin.hide();
      } else {
        movingWin.setBounds(computeDraggedWindowBounds(pt, drag.anchor, drag.movingSize));
        if (!this.host.silentWindows) movingWin.setOpacity(0.28);
      }
      return;
    }

    this.clearHover(drag);
    movingWin.setBounds(computeDraggedWindowBounds(pt, drag.anchor, drag.movingSize));
    if (!drag.singleTab) {
      if (drag.readyToShow && !this.host.silentWindows) {
        movingWin.setOpacity(0.96);
        if (!movingWin.isVisible()) movingWin.showInactive();
        movingWin.moveTop();
      }
    } else if (!this.host.silentWindows) {
      movingWin.setOpacity(1);
    }
  }

  end(sourceWindowId: string, payload?: { cancel?: boolean; screenX?: number; screenY?: number }): TabDragEndResult {
    const drag = this.active;
    if (!drag || drag.sourceWindowId !== sourceWindowId) return { action: 'canceled' };
    if (!payload?.cancel) {
      const pt = finitePoint(payload?.screenX, payload?.screenY);
      if (pt) this.updatePosition(drag, pt);
    }
    const hoveredWindowId = drag.hoveredWindowId;
    const hoveredClientX = drag.hoveredClientX;
    this.clearHover(drag);
    this.active = undefined;

    const movingWin = this.host.getWindow(drag.movingWindowId);

    if (payload?.cancel) {
      if (movingWin && !movingWin.isDestroyed()) {
        if (drag.singleTab) {
          movingWin.setOpacity(1);
          movingWin.setBounds(drag.originBounds);
        } else {
          movingWin.destroy();
        }
      }
      return { action: 'canceled' };
    }

    if (hoveredWindowId) {
      const targetWin = this.host.getWindow(hoveredWindowId);
      if (hoveredWindowId === drag.sourceWindowId) {
        if (!drag.singleTab && movingWin && !movingWin.isDestroyed()) movingWin.destroy();
        if (targetWin && !targetWin.isDestroyed() && !this.host.silentWindows) this.host.bringForward(targetWin);
        return { action: 'reattached', windowId: hoveredWindowId, clientX: hoveredClientX };
      }
      if (targetWin && !targetWin.isDestroyed()) {
        if (!drag.tab.special && drag.tab.workspaceId && drag.tab.sessionId) {
          this.host.holdTransfer(drag.tab.workspaceId, drag.tab.sessionId);
        }
        targetWin.webContents.send('lectern:receive-tab', {
          tab: drag.tab,
          sidePanel: drag.sidePanel,
          ...(drag.readingPosition ? { readingPosition: drag.readingPosition } : {}),
          ...(hoveredClientX !== undefined ? { clientX: hoveredClientX } : {}),
        });
        if (!drag.singleTab && movingWin && !movingWin.isDestroyed()) movingWin.destroy();
        if (!this.host.silentWindows) this.host.bringForward(targetWin);
        return { action: 'merged', windowId: hoveredWindowId, clientX: hoveredClientX };
      }
    }

    if (drag.singleTab) {
      if (movingWin && !movingWin.isDestroyed() && !this.host.silentWindows) movingWin.setOpacity(1);
      return { action: 'moved', windowId: drag.movingWindowId };
    }

    if (movingWin && !movingWin.isDestroyed()) {
      const pt = finitePoint(payload?.screenX, payload?.screenY) ?? screen.getCursorScreenPoint();
      movingWin.setBounds(computeDraggedWindowBounds(pt, drag.anchor, drag.movingSize));
      movingWin.setIgnoreMouseEvents(false);
      movingWin.setOpacity(1);
      if (drag.readyToShow && !this.host.silentWindows) this.host.bringForward(movingWin);
    }
    return { action: 'detached', windowId: drag.movingWindowId };
  }

  windowClosed(windowId: string) {
    if (!this.active) return;
    if (this.active.sourceWindowId === windowId || this.active.movingWindowId === windowId) {
      this.clearHover(this.active);
      this.active = undefined;
    }
  }
}
