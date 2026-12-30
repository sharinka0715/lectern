import { useLocale } from "./i18n";
import { Activity, memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type RefObject } from "react";
import { createPortal } from "react-dom";
import type { ChatView, Workspace } from "../shared/types";
import { sidePanelFor, updateSidePanel, updateSidePanelFor, useDesktopState, type SidePanel } from "./desktop-state";
import { markPanelEntrance } from "./panel-entrance";
import { feedWorkspaces } from "./side-feed";
import { SideGroupView } from "./SideGroup";
import { clampedRatio, closedSide, COLUMN_MIN, shownDirection, splitSide, steppedSide } from "./tabs/side-layout";
import { resolveSessionLayout, sessionScopeKey, type SessionLayoutResult, type SessionPanelMode } from "./tabs/session-layout";
import { tabStep } from "./chat-tabs";
import { t } from "../shared/i18n";
import "./side-panel.css";

const GROUP_MIN_HEIGHT = 120, FOLD_HEIGHT = 240, STRIP = 36, MAX_PARKED_PANELS = 16;
const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));
let panelSlotClock = 0;

interface PanelSlot {
  host: HTMLDivElement;
  shownAt: number;
  layout?: SessionLayoutResult;
}

function SidePanelHost({ host }: { host: HTMLDivElement }) {
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { box.current?.replaceChildren(host); }, [host]);
  return <div ref={box} className="side-panel-host" />;
}

/** Measure an individual conversation pane's available width & height and resolve the 3-tier adaptive layout. */
export function useSessionLayout(surfaceRef: RefObject<HTMLElement | null>, panel: SidePanel): SessionLayoutResult {
  const [size, setSize] = useState({ width: 1000, height: 800 });
  const prevMode = useRef<SessionPanelMode | undefined>(undefined);
  useLayoutEffect(() => {
    const node = surfaceRef.current;
    if (!node) return;
    const measure = () => {
      const width = node.clientWidth || window.innerWidth;
      const height = node.clientHeight || window.innerHeight;
      setSize(prev => prev.width === width && prev.height === height ? prev : { width, height });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [surfaceRef]);
  const resolved = useMemo(() => resolveSessionLayout({
    width: size.width,
    height: size.height,
    panelOpen: panel.open,
    preferredWidth: panel.width,
    preferredHeight: panel.height,
    override: panel.layout,
    previousMode: prevMode.current,
  }), [size.width, size.height, panel.open, panel.width, panel.height, panel.layout]);
  prevMode.current = resolved.mode;
  return resolved;
}

/**
 * Per-conversation side panel mounted inside a conversation's `.conversation-surface`:
 * - wide pane (>= 920px): docks on the right, aligned with the 36px conversation context bar;
 * - medium/split pane (520-919px wide, >= 672px tall): stacks cleanly above the chat with a draggable sash;
 * - narrow/short pane: overlays cleanly in switch mode.
 */
export const RightPanel = memo(function RightPanel({
  view = "primary",
  scope,
  layout,
  workspaces,
  platform = "",
  demo = false,
  vscode = false,
  primary = false,
}: {
  view?: ChatView;
  scope?: string;
  layout?: SessionLayoutResult;
  workspaces?: readonly Workspace[];
  platform?: string;
  demo?: boolean;
  vscode?: boolean;
  primary?: boolean;
}) {
  useLocale();
  const state = useDesktopState();
  const panel = scope ? sidePanelFor(state, scope) : state.side;
  const slots = useRef(new Map<string, PanelSlot>());
  useLayoutEffect(() => {
    if (workspaces) feedWorkspaces(workspaces, platform, demo, vscode);
  }, [workspaces, platform, demo, vscode]);
  useEffect(() => {
    if (!primary) return;
    const toggle = (event: KeyboardEvent) => {
      if (event.key === "F6" && !event.ctrlKey && !event.metaKey && !event.altKey && !document.querySelector("dialog[open]")) {
        const activePane = document.querySelector<HTMLElement>('.desk-pane[data-active="true"]');
        const stops = [activePane?.querySelector<HTMLElement>(".composer-input textarea"),
          ...[...(activePane ?? document).querySelectorAll<HTMLElement>("aside.side-panel .side-group")].map(group => group.querySelector<HTMLElement>('.chat-tab[data-shown] .chat-tab-main'))]
          .filter((stop): stop is HTMLElement => !!stop);
        if (stops.length < 2) return;
        const at = stops.findIndex(stop => stop === document.activeElement || stop.closest(".side-group")?.contains(document.activeElement));
        event.preventDefault();
        stops[(at + (event.shiftKey ? -1 : 1) + stops.length) % stops.length].focus();
        return;
      }
      if (!(event.ctrlKey || event.metaKey) || !event.altKey || event.code !== "KeyB" || event.shiftKey) return;
      event.preventDefault();
      updateSidePanel(p => p.groups.some(group => group.tabs.length) ? { ...p, open: !p.open } : p);
    };
    window.addEventListener("keydown", toggle);
    return () => window.removeEventListener("keydown", toggle);
  }, [primary]);
  const openScopes = new Set(
    state.tabs[view].map(tab => sessionScopeKey(tab)).filter((key): key is string => !!key),
  );
  const activeScope = panel.open && scope ? scope : undefined;
  if (activeScope) {
    let slot = slots.current.get(activeScope);
    if (!slot) {
      const host = document.createElement("div");
      host.className = "side-panel-slot";
      slots.current.set(activeScope, slot = { host, shownAt: 0, layout });
    }
    slot.layout = layout;
  }
  const parked = [...slots.current.entries()]
    .filter(([key]) => key !== activeScope && openScopes.has(key) && sidePanelFor(state, key).groups.some(g => g.tabs.length > 0))
    .sort(([, a], [, b]) => b.shownAt - a.shownAt)
    .slice(0, MAX_PARKED_PANELS)
    .map(([key]) => key);
  const rendered = new Set([...(activeScope ? [activeScope] : []), ...parked]);
  useLayoutEffect(() => {
    if (activeScope) {
      const slot = slots.current.get(activeScope);
      if (slot) slot.shownAt = ++panelSlotClock;
    }
    for (const key of [...slots.current.keys()]) if (!rendered.has(key)) slots.current.delete(key);
  });
  const activeSlot = activeScope ? slots.current.get(activeScope) : undefined;
  return <>
    {activeSlot && <SidePanelHost host={activeSlot.host} />}
    {[...slots.current.entries()].filter(([key]) => rendered.has(key)).map(([key, slot]) => {
      const slotPanel = key === activeScope ? panel : sidePanelFor(state, key);
      const slotLayout = key === activeScope ? layout : slot.layout;
      return createPortal(
        <Activity mode={key === activeScope ? "visible" : "hidden"}>
          <OpenPanel scope={key} panel={slotPanel} layout={slotLayout} />
        </Activity>,
        slot.host,
        key,
      );
    })}
  </>;
});

function OpenPanel({ scope, panel, layout }: { scope: string; panel: SidePanel; layout?: SessionLayoutResult }) {
  const node = useRef<HTMLElement>(null);
  const entered = useRef(false);
  const mutate = (change: (current: SidePanel) => SidePanel) => updateSidePanelFor(scope, change);
  useLayoutEffect(() => {
    if (entered.current) return;
    entered.current = true;
    const element = node.current;
    return element ? markPanelEntrance(element) : undefined;
  }, []);
  const mode: SessionPanelMode = layout?.mode ?? "side";
  const stacked = mode === "stack";
  const overlay = mode === "switch";
  const minW = layout?.minPanelWidth ?? 300;
  const maxW = layout?.maxPanelWidth ?? 640;
  const minH = layout?.minPanelHeight ?? 200;
  const maxH = layout?.maxPanelHeight ?? 520;
  const two = panel.groups.length > 1;
  const columnsWidth = clamp(panel.widthColumns ?? clamp(Math.round(maxW * 0.85), 640, 960), minW, maxW);
  const direction = !overlay && !stacked && two ? shownDirection(panel, columnsWidth) : "rows";
  const columns = direction === "columns";
  const storedWidth = columns ? columnsWidth : clamp(layout?.panelWidth ?? panel.width ?? 440, minW, maxW);
  const storedHeight = clamp(layout?.panelHeight ?? panel.height ?? 320, minH, maxH);
  const [dragWidth, setDragWidth] = useState<number>();
  const [dragHeight, setDragHeight] = useState<number>();
  const width = dragWidth ?? storedWidth;
  const height = dragHeight ?? storedHeight;
  const [panelHeight, setPanelHeight] = useState(800);
  useLayoutEffect(() => {
    const el = node.current;
    if (!el) return;
    const measure = () => setPanelHeight(prev => prev === el.clientHeight ? prev : el.clientHeight);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const folded = two && !columns && panelHeight < 2 * (FOLD_HEIGHT + STRIP + 22) + 1 ? (1 - panel.active) as 0 | 1 : undefined;
  const [dragRatio, setDragRatio] = useState<number>();
  const ratio = dragRatio ?? panel.ratio;
  const setWidth = (value: number | undefined) => mutate(p => columns ? { ...p, widthColumns: value } : { ...p, width: value });
  const setHeight = (value: number | undefined) => mutate(p => ({ ...p, height: value }));
  const edgeW = useDrag(event => event.clientX, (start, now, origin) => clamp(Math.round(origin - (now - start)), minW, maxW),
    () => node.current?.getBoundingClientRect().width ?? width, setDragWidth, value => { setDragWidth(undefined); setWidth(value); });
  const edgeH = useDrag(event => event.clientY, (start, now, origin) => clamp(Math.round(origin + (now - start)), minH, maxH),
    () => node.current?.getBoundingClientRect().height ?? height, setDragHeight, value => { setDragHeight(undefined); setHeight(value); });
  const extent = () => { const box = node.current?.getBoundingClientRect(); return box ? columns ? box.width : box.height : 1; };
  const ratioLimit = () => { const size = extent(), least = columns ? COLUMN_MIN : GROUP_MIN_HEIGHT + STRIP + 22; return clamp(least / Math.max(1, size), .2, .5); };
  const sash = useDrag(event => columns ? event.clientX : event.clientY, (start, now, origin) => {
    const limit = ratioLimit();
    return clamp(origin + (now - start) / Math.max(1, extent()), limit, 1 - limit);
  }, () => panel.ratio, setDragRatio, value => { setDragRatio(undefined); mutate(p => ({ ...p, ratio: clampedRatio(value) })); });
  const [recent, setRecent] = useState<string[]>([]);
  const shownKeys = panel.groups.map(group => group.shown ?? "").join("\n");
  useEffect(() => {
    const keys = shownKeys.split("\n").filter(Boolean);
    setRecent(previous => { const next = [...keys, ...previous.filter(key => !keys.includes(key))].slice(0, 8); return next.join() === previous.join() ? previous : next; });
  }, [shownKeys]);
  const kept = useMemo(() => new Set(recent), [recent]);
  const groupStyle = (index: number): CSSProperties | undefined => !two || folded !== undefined ? undefined
    : index === 0 ? { flex: `0 0 calc((100% - 1px) * ${ratio})` } : { flex: "1 1 0" };
  function onKeyDown(event: React.KeyboardEvent) {
    const group = panel.groups[panel.active] ?? panel.groups[0], shown = group.shown;
    const by = tabStep(event.nativeEvent, navigator.platform.startsWith("Mac"));
    const command = event.ctrlKey || event.metaKey;
    if (by) mutate(p => steppedSide(p, by));
    else if (command && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "w" && shown) {
      mutate(p => closedSide(p, shown));
      requestAnimationFrame(() => node.current?.querySelector<HTMLElement>('.side-group[data-active] .chat-tab[data-shown] .chat-tab-main')?.focus());
    }
    else if (command && event.key === "\\" && shown) mutate(p => splitSide(p, shown));
    else if (event.key === "Escape" && !document.querySelector("dialog[open]")) {
      node.current?.closest(".desk-pane")?.querySelector<HTMLElement>(".composer-input textarea")?.focus();
    } else return;
    event.preventDefault();
    event.stopPropagation();
  }
  const panelStyle: CSSProperties | undefined = stacked ? { height } : overlay ? undefined : { width };
  return <aside ref={node} className="side-panel" aria-label={t("files.sidePanel")} data-mode={mode} data-direction={direction} data-overlay={overlay || undefined}
    style={panelStyle} onKeyDown={onKeyDown}>
    {mode === "side" && <div className="side-resize" role="separator" aria-label={t("files.resizeSidePanel")} aria-orientation="vertical" tabIndex={0}
      aria-valuemin={minW} aria-valuemax={maxW} aria-valuenow={Math.round(width)} title={t("files.resizeTitle")} {...edgeW.handlers}
      onDoubleClick={() => setWidth(undefined)}
      onKeyDown={event => {
        const step = event.key === "ArrowLeft" ? 24 : event.key === "ArrowRight" ? -24 : 0;
        if (!step || event.altKey || event.ctrlKey || event.metaKey) return;
        event.preventDefault();
        event.stopPropagation();
        setWidth(clamp(Math.round(width + step), minW, maxW));
      }} />}
    {panel.groups.map((group, index) => [
      index === 1 && <div key="sash" className="side-sash" role="separator" aria-label={t("files.resizeGroups")} title={t("files.resizeGroupsTitle")}
        aria-orientation={columns ? "vertical" : "horizontal"} tabIndex={0} aria-valuenow={Math.round(ratio * 100)} aria-valuemin={20} aria-valuemax={80}
        hidden={folded !== undefined} {...sash.handlers}
        onDoubleClick={() => mutate(p => ({ ...p, ratio: .5 }))}
        onKeyDown={event => {
          const forward = columns ? "ArrowRight" : "ArrowDown", back = columns ? "ArrowLeft" : "ArrowUp";
          if (event.key !== forward && event.key !== back) return;
          event.preventDefault();
          event.stopPropagation();
          const limit = ratioLimit(), step = 24 / Math.max(1, extent()) * (event.key === forward ? 1 : -1);
          mutate(p => ({ ...p, ratio: clampedRatio(clamp(p.ratio + step, limit, 1 - limit)) }));
        }} />,
      <SideGroupView key={index === 0 ? "first" : "second"} scope={scope} panel={panel} mode={mode} index={index as 0 | 1} style={groupStyle(index)}
        folded={folded === index} columns={columns} wide={!overlay && !stacked && maxW >= 2 * COLUMN_MIN + 1} last={index === panel.groups.length - 1} kept={kept} />,
    ])}
    {stacked && <div className="side-resize side-resize-stack" role="separator" aria-label={t("files.resizeSidePanelHeight")} aria-orientation="horizontal" tabIndex={0}
      aria-valuemin={minH} aria-valuemax={maxH} aria-valuenow={Math.round(height)} title={t("files.resizeHeightTitle")} {...edgeH.handlers}
      onDoubleClick={() => setHeight(undefined)}
      onKeyDown={event => {
        const step = event.key === "ArrowDown" ? 24 : event.key === "ArrowUp" ? -24 : 0;
        if (!step || event.altKey || event.ctrlKey || event.metaKey) return;
        event.preventDefault();
        event.stopPropagation();
        setHeight(clamp(Math.round(height + step), minH, maxH));
      }} />}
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
