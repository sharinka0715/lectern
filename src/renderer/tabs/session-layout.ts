import { SPECIAL_TAB_WORKSPACE } from "../desktop-state";

export type SessionPanelMode = "side" | "stack" | "switch";
export type SessionLayoutPreference = "auto" | "side" | "stack";

export interface SessionLayoutInput {
  width: number;
  height: number;
  panelOpen: boolean;
  preferredWidth?: number;
  preferredHeight?: number;
  override?: SessionLayoutPreference;
  previousMode?: SessionPanelMode;
}

export interface SessionLayoutResult {
  mode: SessionPanelMode;
  panelWidth: number;
  panelHeight: number;
  minPanelWidth: number;
  maxPanelWidth: number;
  minPanelHeight: number;
  maxPanelHeight: number;
  canSide: boolean;
  canStack: boolean;
}

export const SIDE_ENTER_WIDTH = 920;
export const SIDE_EXIT_WIDTH = 896;
export const STACK_MIN_WIDTH = 520;
export const STACK_MIN_HEIGHT = 672;
export const MIN_CHAT_SIDE_WIDTH = 520;
export const MIN_CHAT_STACK_HEIGHT = 340;
export const MIN_PANEL_WIDTH = 340;
export const DEFAULT_MIN_PANEL_WIDTH = 400;
export const DEFAULT_MAX_PANEL_WIDTH = 520;
export const MIN_PANEL_HEIGHT = 200;
export const DEFAULT_MIN_PANEL_HEIGHT = 272;
export const DEFAULT_MAX_PANEL_HEIGHT = 400;

const snap8 = (value: number) => Math.round(value / 8) * 8;
const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));

/** Stable scope key identifying a conversation's own SidePanel (undefined for special tabs / empty panes). */
export function sessionScopeKey(target: { workspaceId: string; sessionId: string } | null | undefined): string | undefined {
  if (!target || !target.workspaceId || target.workspaceId === SPECIAL_TAB_WORKSPACE) return undefined;
  return JSON.stringify([target.workspaceId, target.sessionId]);
}

/**
 * 3-tier per-pane adaptive layout (measured on the individual pane, NOT the whole window):
 * - W >= 920px (with 24px hysteresis down to 896px): side-by-side (panel 400-520px default, draggable)
 * - 520 <= W < 920px && H >= 672px (e.g. 1440px dual split): stacked top/bottom (panel 40% = 272-400px, chat below)
 * - Otherwise: single-area switch inside the pane (toggle between chat and panel)
 */
export function resolveSessionLayout({
  width,
  height,
  panelOpen,
  preferredWidth,
  preferredHeight,
  override = "auto",
  previousMode,
}: SessionLayoutInput): SessionLayoutResult {
  const safeW = Number.isFinite(width) && width > 0 ? width : 1000;
  const safeH = Number.isFinite(height) && height > 0 ? height : 800;
  const sideThreshold = previousMode === "side" ? SIDE_EXIT_WIDTH : SIDE_ENTER_WIDTH;
  const canSide = safeW >= sideThreshold;
  const canStack = safeW >= STACK_MIN_WIDTH && safeH >= STACK_MIN_HEIGHT;

  let mode: SessionPanelMode;
  if (override === "side" && safeW >= MIN_PANEL_WIDTH + 420) mode = "side";
  else if (override === "stack" && safeH >= MIN_PANEL_HEIGHT + 280) mode = "stack";
  else if (canSide) mode = "side";
  else if (canStack) mode = "stack";
  else mode = "switch";

  const minPanelWidth = Math.min(MIN_PANEL_WIDTH, Math.max(260, Math.floor(safeW * 0.35)));
  const maxPanelWidth = Math.max(minPanelWidth, safeW - 440);
  const autoSideWidth = clamp(snap8(safeW * 0.37), DEFAULT_MIN_PANEL_WIDTH, Math.min(DEFAULT_MAX_PANEL_WIDTH, Math.max(DEFAULT_MIN_PANEL_WIDTH, safeW - MIN_CHAT_SIDE_WIDTH)));
  const panelWidth = panelOpen ? clamp(preferredWidth ?? autoSideWidth, minPanelWidth, maxPanelWidth) : 0;

  const minPanelHeight = Math.min(MIN_PANEL_HEIGHT, Math.max(160, Math.floor(safeH * 0.25)));
  const maxPanelHeight = Math.max(minPanelHeight, safeH - MIN_CHAT_STACK_HEIGHT);
  const autoStackHeight = clamp(snap8(safeH * 0.40), DEFAULT_MIN_PANEL_HEIGHT, Math.min(DEFAULT_MAX_PANEL_HEIGHT, Math.max(DEFAULT_MIN_PANEL_HEIGHT, safeH - 400)));
  const panelHeight = panelOpen ? clamp(preferredHeight ?? autoStackHeight, minPanelHeight, maxPanelHeight) : 0;

  return {
    mode,
    panelWidth,
    panelHeight,
    minPanelWidth,
    maxPanelWidth,
    minPanelHeight,
    maxPanelHeight,
    canSide,
    canStack,
  };
}
