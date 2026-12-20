import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from "react";
import type { Workspace } from "../shared/types";
import { sidePanel, updateSidePanel, useDesktopState, type SidePanel } from "./desktop-state";
import { markPanelEntrance } from "./panel-entrance";
import { feedWorkspaces, useSideFeed } from "./side-feed";
import { SideGroupView } from "./SideGroup";
import { clampedRatio, closedSide, COLUMN_MIN, shownDirection, splitSide, steppedSide } from "./tabs/side-layout";
import { tabStep } from "./chat-tabs";
import { t } from "../shared/i18n";
import "./side-panel.css";

/** The panel's narrowest; what it leaves the conversations; below both side by side, it shows over them. */
const MIN_WIDTH = 300, CHAT_ROOM = 500;
/** A group's content keeps this much beside the other (dragging the sash); a panel too low for two groups of FOLD_HEIGHT
 * shows the group without the focus folded to its strip (the lowest window, 600, does, as the spec's picture m12). */
const GROUP_MIN_HEIGHT = 120, FOLD_HEIGHT = 240, STRIP = 36;
const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));

/** Where the panel stands: the room beside the conversations (the split workspace and the panel docked), measured. */
function useRoom(panel: React.RefObject<HTMLElement | null>) {
  const [room, setRoom] = useState({ available: 1200, height: 800 });
  useLayoutEffect(() => {
    const node = panel.current, split = node?.previousElementSibling as HTMLElement | null, parent = node?.parentElement;
    if (!node || !split || !parent) return;
    const measure = () => {
      const docked = getComputedStyle(node).position !== "absolute";
      const available = split.offsetWidth + (docked ? node.offsetWidth : 0);
      setRoom(previous => previous.available === available && previous.height === node.clientHeight ? previous : { available, height: node.clientHeight });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(parent);
    observer.observe(split);
    observer.observe(node);
    return () => observer.disconnect();
  }, [panel]);
  return room;
}

/**
 * The window's side panel (UI v3, T03): right of the conversations, one or two groups of tabs. Shown while it is open
 * and has tabs; Ctrl+Alt+B hides it or shows it again.
 */
export const RightPanel = memo(function RightPanel({ workspaces, platform = "", demo = false, vscode = false }: { workspaces: readonly Workspace[]; platform?: string; demo?: boolean; vscode?: boolean }) {
  const state = useDesktopState(), panel = sidePanel(state);
  useLayoutEffect(() => feedWorkspaces(workspaces, platform, demo, vscode), [workspaces, platform, demo, vscode]);
  useEffect(() => {
    const toggle = (event: KeyboardEvent) => {
      // F6: the focus goes round the conversation and the side panel's groups (VS Code's parts).
      if (event.key === "F6" && !event.ctrlKey && !event.metaKey && !event.altKey && !document.querySelector("dialog[open]")) {
        const stops = [document.querySelector<HTMLElement>('.desk-pane[data-active="true"] .composer-input textarea'),
          ...[...document.querySelectorAll<HTMLElement>("aside.side-panel .side-group")].map(group => group.querySelector<HTMLElement>('.chat-tab[data-shown] .chat-tab-main'))]
          .filter((stop): stop is HTMLElement => !!stop);
        if (stops.length < 2) return;
        const at = stops.findIndex(stop => stop === document.activeElement || stop.closest(".side-group")?.contains(document.activeElement));
        event.preventDefault();
        stops[(at + (event.shiftKey ? -1 : 1) + stops.length) % stops.length].focus();
        return;
      }
      if (!(event.ctrlKey || event.metaKey) || !event.altKey || event.code !== "KeyB" || event.shiftKey) return;
      event.preventDefault();
      updateSidePanel(panel => panel.groups.some(group => group.tabs.length) ? { ...panel, open: !panel.open } : panel);
    };
    window.addEventListener("keydown", toggle);
    return () => window.removeEventListener("keydown", toggle);
  }, []);
  return panel.open ? <OpenPanel panel={panel} /> : null;
});

function OpenPanel({ panel }: { panel: SidePanel }) {
  const node = useRef<HTMLElement>(null);
  const room = useRoom(node);
  // Opening, the content comes in from the right; the width is there at once (panel-entrance.css).
  useLayoutEffect(() => { const element = node.current; return element ? markPanelEntrance(element) : undefined; }, []);
  const overlay = room.available < CHAT_ROOM + MIN_WIDTH;
  const max = overlay ? Math.min(470, Math.round(room.available * .86)) : Math.max(MIN_WIDTH, room.available - CHAT_ROOM);
  const two = panel.groups.length > 1;
  const columnsWidth = clamp(panel.widthColumns ?? clamp(Math.round(room.available * .56), 640, 960), MIN_WIDTH, max);
  const direction = !overlay && two ? shownDirection(panel, columnsWidth) : "rows";
  const columns = direction === "columns";
  const stored = columns ? columnsWidth : clamp(panel.width ?? clamp(Math.round(room.available * .38), 340, 560), MIN_WIDTH, max);
  const [dragWidth, setDragWidth] = useState<number>();
  const width = overlay ? max : dragWidth ?? stored;
  // Low: the group without the focus folds to its strip.
  const folded = two && !columns && room.height < 2 * (FOLD_HEIGHT + STRIP + 22) + 1 ? (1 - panel.active) as 0 | 1 : undefined;
  const [dragRatio, setDragRatio] = useState<number>();
  const ratio = dragRatio ?? panel.ratio;
  const setWidth = (value: number | undefined) => updateSidePanel(panel => columns ? { ...panel, widthColumns: value } : { ...panel, width: value });
  const edge = useDrag(event => event.clientX, (start, now, origin) => clamp(Math.round(origin - (now - start)), MIN_WIDTH, max),
    () => node.current?.getBoundingClientRect().width ?? width, setDragWidth, value => { setDragWidth(undefined); setWidth(value); });
  const extent = () => { const box = node.current?.getBoundingClientRect(); return box ? columns ? box.width : box.height : 1; };
  const ratioLimit = () => { const size = extent(), least = columns ? COLUMN_MIN : GROUP_MIN_HEIGHT + STRIP + 22; return clamp(least / Math.max(1, size), .2, .5); };
  const sash = useDrag(event => columns ? event.clientX : event.clientY, (start, now, origin) => {
    const limit = ratioLimit();
    return clamp(origin + (now - start) / Math.max(1, extent()), limit, 1 - limit);
  }, () => panel.ratio, setDragRatio, value => { setDragRatio(undefined); updateSidePanel(panel => ({ ...panel, ratio: clampedRatio(value) })); });
  // The contents kept mounted: the most recently shown tabs, 8 at most (hidden ones are not laid out).
  const [recent, setRecent] = useState<string[]>([]);
  const shownKeys = panel.groups.map(group => group.shown ?? "").join("\n");
  useEffect(() => {
    const keys = shownKeys.split("\n").filter(Boolean);
    setRecent(previous => { const next = [...keys, ...previous.filter(key => !keys.includes(key))].slice(0, 8); return next.join() === previous.join() ? previous : next; });
  }, [shownKeys]);
  const kept = useMemo(() => new Set(recent), [recent]);
  const groupStyle = (index: number): CSSProperties | undefined => !two || folded !== undefined ? undefined
    : index === 0 ? { flex: `0 0 calc((100% - 1px) * ${ratio})` } : { flex: "1 1 0" };
  // Keys while the focus is in the panel: Ctrl+Tab through the active group, Ctrl+W closes its tab, Ctrl+\ splits it
  // off, Esc gives the focus back to the conversation (the panel stays).
  function onKeyDown(event: React.KeyboardEvent) {
    const group = panel.groups[panel.active] ?? panel.groups[0], shown = group.shown;
    const by = tabStep(event.nativeEvent, navigator.platform.startsWith("Mac"));
    const command = event.ctrlKey || event.metaKey;
    if (by) updateSidePanel(panel => steppedSide(panel, by));
    else if (command && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "w" && shown) {
      updateSidePanel(panel => closedSide(panel, shown));
      requestAnimationFrame(() => document.querySelector<HTMLElement>('aside.side-panel .side-group[data-active] .chat-tab[data-shown] .chat-tab-main')?.focus());
    }
    else if (command && event.key === "\\" && shown) updateSidePanel(panel => splitSide(panel, shown));
    else if (event.key === "Escape" && !document.querySelector("dialog[open]")) {
      document.querySelector<HTMLElement>('.desk-pane[data-active="true"] .composer-input textarea')?.focus();
    } else return;
    event.preventDefault();
    event.stopPropagation();
  }
  return <aside ref={node} className="side-panel" aria-label={t("files.sidePanel")} data-direction={direction} data-overlay={overlay || undefined}
    style={{ width }} onKeyDown={onKeyDown}>
    {!overlay && <div className="side-resize" role="separator" aria-label={t("files.resizeSidePanel")} aria-orientation="vertical" tabIndex={0}
      aria-valuemin={MIN_WIDTH} aria-valuemax={max} aria-valuenow={Math.round(width)} title={t("files.resizeTitle")} {...edge.handlers}
      onDoubleClick={() => setWidth(undefined)}
      onKeyDown={event => {
        const step = event.key === "ArrowLeft" ? 24 : event.key === "ArrowRight" ? -24 : 0;
        if (!step || event.altKey || event.ctrlKey || event.metaKey) return;
        event.preventDefault();
        event.stopPropagation();
        setWidth(clamp(Math.round(width + step), MIN_WIDTH, max));
      }} />}
    {panel.groups.map((group, index) => [
      index === 1 && <div key="sash" className="side-sash" role="separator" aria-label={t("files.resizeGroups")} title={t("files.resizeGroupsTitle")}
        aria-orientation={columns ? "vertical" : "horizontal"} tabIndex={0} aria-valuenow={Math.round(ratio * 100)} aria-valuemin={20} aria-valuemax={80}
        hidden={folded !== undefined} {...sash.handlers}
        onDoubleClick={() => updateSidePanel(panel => ({ ...panel, ratio: .5 }))}
        onKeyDown={event => {
          const forward = columns ? "ArrowRight" : "ArrowDown", back = columns ? "ArrowLeft" : "ArrowUp";
          if (event.key !== forward && event.key !== back) return;
          event.preventDefault();
          event.stopPropagation();
          const limit = ratioLimit(), step = 24 / Math.max(1, extent()) * (event.key === forward ? 1 : -1);
          updateSidePanel(panel => ({ ...panel, ratio: clampedRatio(clamp(panel.ratio + step, limit, 1 - limit)) }));
        }} />,
      <SideGroupView key={index === 0 ? "first" : "second"} panel={panel} index={index as 0 | 1} style={groupStyle(index)}
        folded={folded === index} columns={columns} wide={!overlay && max >= 2 * COLUMN_MIN + 1} last={index === panel.groups.length - 1} kept={kept} />,
    ])}
  </aside>;
}

/** A drag handle's pointer handling: `value` from where it started, `move` while dragging, `end` once it moved. */
function useDrag(axis: (event: ReactPointerEvent) => number, value: (start: number, now: number, origin: number) => number, origin: () => number,
  move: (value: number | undefined) => void, end: (value: number) => void) {
  const drag = useRef<{ id: number; start: number; origin: number; moved: boolean } | null>(null);
  const [dragging, setDragging] = useState(false);
  const stop = (event: ReactPointerEvent) => {
    if (drag.current?.id !== event.pointerId) return;
    drag.current = null;
    setDragging(false);
    move(undefined);
  };
  const handlers = useMemo(() => ({
    "data-dragging": dragging || undefined,
    onPointerDown(event: ReactPointerEvent<HTMLElement>) {
      if (!event.isPrimary || event.button !== 0 || drag.current) return;
      event.preventDefault();
      event.currentTarget.focus({ preventScroll: true });
      event.currentTarget.setPointerCapture(event.pointerId);
      drag.current = { id: event.pointerId, start: axis(event), origin: origin(), moved: false };
      setDragging(true);
    },
    onPointerMove(event: ReactPointerEvent) {
      const start = drag.current;
      if (start?.id !== event.pointerId) return;
      if (Math.abs(axis(event) - start.start) >= 2) start.moved = true;
      if (start.moved) move(value(start.start, axis(event), start.origin));
    },
    onPointerUp(event: ReactPointerEvent) {
      const start = drag.current;
      if (start?.id !== event.pointerId) return;
      const result = value(start.start, axis(event), start.origin);
      stop(event);
      if (start.moved) end(result);
    },
    onPointerCancel: stop,
    onLostPointerCapture: stop,
  }), [dragging, axis, value, origin, move, end]); // eslint-disable-line react-hooks/exhaustive-deps
  return { handlers, dragging };
}
