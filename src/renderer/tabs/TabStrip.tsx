import { Fragment, useEffect, useLayoutEffect, useRef, useState, type DragEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { X } from "lucide-react";
import { t } from "../../shared/i18n";
import { clampInlineTranslate, computeHoverSlotIndex, verticalTearOffDistance } from "./tab-drag-math";

/** One tab as the strip draws it (UI v3 T01): the conversation tabs of a pane and the side panel's tabs alike. */
export interface StripTab {
  key: string;
  title: string;
  tooltip?: string;
  /** VS Code's preview tab: its title in italics (tabs/preview-rule.ts). */
  preview?: boolean;
  /** After the title, quieter: whose it is (a conversation's name) or, for files of the same name, the folder above. */
  owner?: string;
  /** New content not seen yet: a dot where the close button sits. */
  unread?: boolean;
  /** A new chat not started yet: its title quieter. */
  muted?: boolean;
  /** The paired secondary pane's active tab when split view is active in the Chrome top strip. */
  secondary?: boolean;
  /** Which split pane owns this tab ('primary' | 'secondary') in the Chrome top strip. */
  pane?: string;
  /** Before the title: what it is (a CLI's mark, a kind's icon). */
  lead?: ReactNode;
  /** After the title, inside the button: its state (a status dot). */
  status?: ReactNode;
  /** After the title, outside the button: a conversation's CLI mark. */
  trail?: ReactNode;
}

/** Pointer-driven Chrome top tab drag (inline physical reorder, instant real-window detach, and reserved merge slot). */
export interface ChromeTabDrag {
  onActivate?(key: string): void;
  reorder(key: string, toIndex: number): void;
  startDetached(key: string, info: {
    singleTab: boolean; tabWidth: number; grabOffsetX: number; grabOffsetY: number; screenX: number; screenY: number;
  }): Promise<void> | void;
  moveDetached(info: { screenX: number; screenY: number }): void;
  endDetached(key: string, info: { cancel: boolean; singleTab: boolean; screenX: number; screenY: number }): Promise<void> | void;
  hoverSlot?: { clientX: number; tabWidth?: number; title?: string; lead?: ReactNode };
}

export interface TabStripProps {
  tabs: StripTab[];
  shown?: string;
  /** The strip's accessible name. */
  label: string;
  /** The strip of the focused pane or group (the selected tint is stronger there). */
  focused?: boolean;
  className?: string;
  /** chat: capsules with sliding tint; doc: side panel tabs; chrome: top window Chrome tabs (flush active tab). */
  variant?: "chat" | "doc" | "chrome";
  onShow(key: string): void;
  /** A double click on a tab's title: a preview tab stays. */
  onKeep(key: string): void;
  /** ×, or the middle button. */
  onClose(key: string): void;
  onMenu?(event: React.MouseEvent, key: string, index: number): void;
  /** HTML5 drag support (side-panel doc tabs + sidebar conversations dropped onto the Chrome tab strip). */
  drag?: {
    type: string;
    begin(data: DataTransfer, key: string): void;
    end(event: DragEvent<HTMLElement>, key: string): void;
    read(data: DataTransfer): string | undefined;
    drop(key: string, index: number): void;
    preview?(): { title?: string; lead?: ReactNode; tabWidth?: number } | undefined;
  };
  /** Native pointer-based Chrome tab dragging (replaces HTML5 drag on Chrome tabs themselves). */
  chromeDrag?: ChromeTabDrag;
}

const DRAG_DEADZONE_PX = 5;
const TEAR_OFF_VERTICAL_PX = 32;

interface PointerDragState {
  key: string;
  pointerId: number;
  element: HTMLDivElement;
  captureHost?: HTMLElement;
  startClientX: number;
  startClientY: number;
  lastClientX: number;
  grabOffsetX: number;
  grabOffsetY: number;
  tabWidth: number;
  stripRect: DOMRect;
  active: boolean;
  detached: boolean;
  singleTab: boolean;
  raf?: number;
  pendingMove?: { screenX: number; screenY: number };
  cleanupListeners?: () => void;
}

/** Where an item dragged over the strip would go: before the tab under the pointer's left half.
 * Uses offsetLeft/offsetWidth (resting layout geometry) so in-flight FLIP transforms never distort slot math. */
function dropIndex(strip: HTMLElement, x: number, currentSlot?: number) {
  const originLeft = strip.getBoundingClientRect().left - strip.scrollLeft;
  const placeholder = strip.querySelector<HTMLElement>(".chat-tab-placeholder");
  const placeholderSpan = placeholder ? placeholder.offsetWidth + 4 : 0;
  const tabBoxes = [...strip.querySelectorAll<HTMLElement>(".chat-tab:not([data-torn-off='true'])")]
    .map(tab => ({ left: originLeft + tab.offsetLeft, width: tab.offsetWidth }));
  return computeHoverSlotIndex(x, tabBoxes, currentSlot, placeholderSpan);
}

/** A row of tabs, like a browser's or an editor's: click to show, ×, the middle button or the menu to close, a double
 * click on the title to keep a preview tab, drag to reorder or tear off into its own window. */
export function TabStrip({ tabs, shown, label, focused, className, variant = "chat", onShow, onKeep, onClose, onMenu, drag, chromeDrag }: TabStripProps) {
  const strip = useRef<HTMLDivElement>(null);
  const [dropAt, setDropAt] = useState<number>();
  const [draggingKey, setDraggingKey] = useState<string>();
  const [tornOffKey, setTornOffKey] = useState<string>();
  const pointerDrag = useRef<PointerDragState | null>(null);
  const suppressClickKey = useRef<string | undefined>(undefined);
  const prevLefts = useRef(new Map<string, number>());
  const latestTabs = useRef(tabs);
  latestTabs.current = tabs;
  const latestChromeDrag = useRef(chromeDrag);
  latestChromeDrag.current = chromeDrag;

  const shownAt = shown === undefined ? -1 : tabs.findIndex(tab => tab.key === shown);
  const slides = variant === "chat";
  const usePointerChrome = variant === "chrome" && !!chromeDrag;

  // External reserved insertion slot (cross-window / re-dock Chrome drag OR sidebar HTML5 hover over titlebar).
  const [externalSlot, setExternalSlot] = useState<number>();
  const externalHover = chromeDrag?.hoverSlot;
  useLayoutEffect(() => {
    const box = strip.current;
    if (!box || !externalHover) { setExternalSlot(undefined); return; }
    setExternalSlot(prev => dropIndex(box, externalHover.clientX, prev));
  }, [externalHover?.clientX, externalHover?.title, tabs.length, tornOffKey]);

  const activePlaceholderAt = variant === "chrome" ? (externalHover ? externalSlot : dropAt) : undefined;
  const placeholderInfo = externalHover ?? (dropAt !== undefined ? drag?.preview?.() : undefined);

  // FLIP spring animation for sibling tabs whenever order, reserved slot, or torn-off state shifts layout.
  const tabKeys = tabs.map(tab => tab.key).join("\t");
  useLayoutEffect(() => {
    const box = strip.current;
    if (!box || variant !== "chrome") return;
    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    const nextLefts = new Map<string, number>();
    const activeDrag = pointerDrag.current;
    const nodes = [...box.querySelectorAll<HTMLElement>(".chat-tab")];
    for (const el of nodes) {
      const key = el.dataset.tabKey;
      if (!key) continue;
      if (activeDrag?.active && !activeDrag.detached && activeDrag.key === key) {
        // Keep the actively dragged tab glued to the pointer after a reorder swap with 0px jump.
        const stripRect = box.getBoundingClientRect();
        const naturalLeft = stripRect.left - box.scrollLeft + el.offsetLeft;
        const tx = clampInlineTranslate(activeDrag.lastClientX, activeDrag.grabOffsetX, naturalLeft, activeDrag.tabWidth, stripRect.left, stripRect.right);
        el.style.transition = "none";
        el.style.transform = `translate3d(${tx}px, 0, 0)`;
        nextLefts.set(key, naturalLeft);
        continue;
      }
      const rect = el.getBoundingClientRect();
      nextLefts.set(key, rect.left);
      const prev = prevLefts.current.get(key);
      if (!reduced && prev !== undefined && el.dataset.tornOff !== "true") {
        const dx = prev - rect.left;
        if (Math.abs(dx) >= 1 && Math.abs(dx) < 640) {
          el.style.transition = "none";
          el.style.transform = `translate3d(${dx}px, 0, 0)`;
          void el.offsetWidth;
          el.style.transition = "transform var(--spring-snappy-dur) var(--spring-snappy)";
          el.style.transform = "translate3d(0, 0, 0)";
          const cleanup = () => {
            if (pointerDrag.current?.key === key && pointerDrag.current.active) return;
            el.style.transition = "";
            el.style.transform = "";
          };
          el.addEventListener("transitionend", cleanup, { once: true });
        }
      }
    }
    prevLefts.current = nextLefts;
  }, [variant, tabKeys, activePlaceholderAt, tornOffKey]);

  // Keep the shown tab in sight when the strip scrolls.
  useEffect(() => {
    const box = strip.current, tab = box?.querySelectorAll<HTMLElement>(".chat-tab")[shownAt];
    if (!box || !tab || draggingKey) return;
    if (tab.offsetLeft < box.scrollLeft) box.scrollLeft = tab.offsetLeft;
    else if (tab.offsetLeft + tab.offsetWidth > box.scrollLeft + box.clientWidth) box.scrollLeft = tab.offsetLeft + tab.offsetWidth - box.clientWidth;
  }, [shownAt, tabs.length, draggingKey]);

  // Sliding selection tint for non-chrome pill tab strips.
  const indicator = useRef<HTMLSpanElement>(null);
  const placed = useRef<{ key?: string; geometry: string; slideUntil: number }>({ geometry: "", slideUntil: 0 });
  const shownKey = shownAt >= 0 ? tabs[shownAt].key : undefined;
  useLayoutEffect(() => {
    const box = strip.current, mark = indicator.current;
    if (!box || !mark) return;
    const place = () => {
      const tab = shownAt < 0 ? undefined : box.querySelectorAll<HTMLElement>(".chat-tab")[shownAt];
      const geometry = tab?.offsetWidth ? [tab.offsetLeft, tab.offsetTop, tab.offsetWidth, tab.offsetHeight].join(" ") : "";
      const last = placed.current, now = performance.now();
      if (geometry === last.geometry && shownKey === last.key) return;
      const moved = shownKey !== last.key;
      const slide = !!geometry && !!last.geometry && (moved || now < last.slideUntil);
      placed.current = { key: shownKey, geometry, slideUntil: moved ? now + 450 : last.slideUntil };
      mark.toggleAttribute("data-slide", slide);
      mark.hidden = !geometry;
      if (!geometry) return;
      const [x, y, width, height] = geometry.split(" ");
      for (const [name, value] of [["--indicator-x", x], ["--indicator-y", y], ["--indicator-w", width], ["--indicator-h", height]])
        mark.style.setProperty(name, value + "px");
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(box);
    for (const tab of box.querySelectorAll(".chat-tab")) observer.observe(tab);
    return () => observer.disconnect();
  }, [shownAt, shownKey, tabKeys]);

  // Cleanup any in-flight pointer drag if unmounted.
  useEffect(() => () => {
    const active = pointerDrag.current;
    if (!active) return;
    if (active.raf !== undefined) cancelAnimationFrame(active.raf);
    active.cleanupListeners?.();
    pointerDrag.current = null;
  }, []);

  const finishPointerDrag = (cancel: boolean, screenX = 0, screenY = 0) => {
    const active = pointerDrag.current;
    if (!active) return;
    pointerDrag.current = null;
    if (active.raf !== undefined) cancelAnimationFrame(active.raf);
    active.cleanupListeners?.();
    if (active.captureHost?.hasPointerCapture?.(active.pointerId)) {
      try { active.captureHost.releasePointerCapture(active.pointerId); } catch { /* ignore */ }
    }
    active.element.style.transition = "";
    active.element.style.transform = "";
    setDraggingKey(undefined);
    if (active.active) {
      setTimeout(() => { if (suppressClickKey.current === active.key) suppressClickKey.current = undefined; }, 60);
    }
    if (active.detached) {
      void Promise.resolve(latestChromeDrag.current?.endDetached(active.key, {
        cancel,
        singleTab: active.singleTab,
        screenX,
        screenY,
      })).finally(() => setTornOffKey(current => current === active.key ? undefined : current));
    } else {
      setTornOffKey(undefined);
    }
  };

  const handlePointerMove = (event: PointerEvent) => {
    const active = pointerDrag.current;
    if (!active || active.pointerId !== event.pointerId) return;
    active.lastClientX = event.clientX;
    const dx = event.clientX - active.startClientX;
    const dy = event.clientY - active.startClientY;
    if (!active.active) {
      if (Math.hypot(dx, dy) < DRAG_DEADZONE_PX) return;
      active.active = true;
      suppressClickKey.current = active.key;
      const captureHost = strip.current ?? active.element;
      try {
        captureHost.setPointerCapture(active.pointerId);
        active.captureHost = captureHost;
      } catch { /* synthetic tests may skip pointerId */ }
      latestChromeDrag.current?.onActivate?.(active.key);
      if (active.singleTab) {
        active.detached = true;
        setDraggingKey(active.key);
        void latestChromeDrag.current?.startDetached(active.key, {
          singleTab: true,
          tabWidth: active.tabWidth,
          grabOffsetX: active.grabOffsetX,
          grabOffsetY: active.grabOffsetY,
          screenX: event.screenX,
          screenY: event.screenY,
        });
        return;
      }
      setDraggingKey(active.key);
    }
    if (active.detached) {
      active.pendingMove = { screenX: event.screenX, screenY: event.screenY };
      if (active.raf === undefined) {
        active.raf = requestAnimationFrame(() => {
          active.raf = undefined;
          const pt = active.pendingMove;
          active.pendingMove = undefined;
          if (pt && pointerDrag.current === active) latestChromeDrag.current?.moveDetached(pt);
        });
      }
      return;
    }
    const box = strip.current;
    if (!box) return;
    const stripRect = box.getBoundingClientRect();
    const vertOut = verticalTearOffDistance(event.clientY, stripRect.top, stripRect.bottom);
    if (vertOut > TEAR_OFF_VERTICAL_PX) {
      active.detached = true;
      active.element.style.transition = "";
      active.element.style.transform = "";
      setTornOffKey(active.key);
      void latestChromeDrag.current?.startDetached(active.key, {
        singleTab: false,
        tabWidth: active.tabWidth,
        grabOffsetX: active.grabOffsetX,
        grabOffsetY: active.grabOffsetY,
        screenX: event.screenX,
        screenY: event.screenY,
      });
      return;
    }
    const naturalLeft = stripRect.left - box.scrollLeft + active.element.offsetLeft;
    const tx = clampInlineTranslate(event.clientX, active.grabOffsetX, naturalLeft, active.tabWidth, stripRect.left, stripRect.right);
    active.element.style.transition = "none";
    active.element.style.transform = `translate3d(${tx}px, 0, 0)`;

    // Compute exact target slot across all visible tabs using resting layout geometry (immune to FLIP transforms & fast swipes).
    const currentTabs = latestTabs.current;
    const curIndex = currentTabs.findIndex(item => item.key === active.key);
    if (curIndex < 0) return;
    const visibleNodes = [...box.querySelectorAll<HTMLElement>(".chat-tab:not([data-torn-off='true'])")];
    const draggedCenter = event.clientX - active.grabOffsetX + active.tabWidth / 2;
    const originLeft = stripRect.left - box.scrollLeft;
    const selfMid = originLeft + active.element.offsetLeft + active.tabWidth / 2;
    let targetIndex = curIndex;
    if (draggedCenter < selfMid) {
      for (let i = 0; i < curIndex; i++) {
        const node = visibleNodes[i];
        if (node && draggedCenter < originLeft + node.offsetLeft + node.offsetWidth / 2) { targetIndex = i; break; }
      }
    } else {
      for (let i = visibleNodes.length - 1; i > curIndex; i--) {
        const node = visibleNodes[i];
        if (node && draggedCenter > originLeft + node.offsetLeft + node.offsetWidth / 2) { targetIndex = i; break; }
      }
    }
    if (targetIndex !== curIndex) {
      latestChromeDrag.current?.reorder(active.key, targetIndex);
    }
  };

  const onTabPointerDown = (event: ReactPointerEvent<HTMLDivElement>, key: string) => {
    if (!usePointerChrome || event.button !== 0 || !event.isPrimary) return;
    if ((event.target as HTMLElement).closest(".chat-tab-close")) return;
    const box = strip.current;
    if (!box) return;
    if (pointerDrag.current) finishPointerDrag(true);
    const el = event.currentTarget;
    const tabRect = el.getBoundingClientRect();
    const stripRect = box.getBoundingClientRect();
    const onMove = (moveEvent: PointerEvent) => handlePointerMove(moveEvent);
    const onUp = (upEvent: PointerEvent) => {
      if (pointerDrag.current?.pointerId === upEvent.pointerId) finishPointerDrag(false, upEvent.screenX, upEvent.screenY);
    };
    const onCancel = (cancelEvent: PointerEvent) => {
      if (pointerDrag.current?.pointerId === cancelEvent.pointerId) finishPointerDrag(true);
    };
    const onEscape = (keyEvent: KeyboardEvent) => {
      if (keyEvent.key !== "Escape") return;
      keyEvent.preventDefault();
      finishPointerDrag(true);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
    window.addEventListener("keydown", onEscape);
    pointerDrag.current = {
      key,
      pointerId: event.pointerId,
      element: el,
      startClientX: event.clientX,
      startClientY: event.clientY,
      lastClientX: event.clientX,
      grabOffsetX: event.clientX - tabRect.left,
      grabOffsetY: event.clientY - tabRect.top,
      tabWidth: tabRect.width,
      stripRect,
      active: false,
      detached: false,
      singleTab: latestTabs.current.length <= 1,
      cleanupListeners: () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onCancel);
        window.removeEventListener("keydown", onEscape);
      },
    };
  };

  const moveFocus = (event: React.KeyboardEvent, at: number) => {
    const to = event.key === "ArrowRight" ? at + 1 : event.key === "ArrowLeft" ? at - 1
      : event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1 : -1;
    if (to < 0 || to >= tabs.length || !["ArrowRight", "ArrowLeft", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    strip.current?.querySelectorAll<HTMLElement>(".chat-tab-main")[to]?.focus();
  };
  const dragOver = (event: DragEvent<HTMLDivElement>) => {
    if (!drag || !event.dataTransfer.types.includes(drag.type)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    const target = event.currentTarget, clientX = event.clientX;
    setDropAt(prev => dropIndex(target, clientX, variant === "chrome" ? prev : undefined));
  };
  const drop = (event: DragEvent<HTMLDivElement>) => {
    if (!drag || !event.dataTransfer.types.includes(drag.type)) return;
    event.preventDefault();
    event.stopPropagation();
    const at = dropIndex(event.currentTarget, event.clientX, variant === "chrome" ? dropAt : undefined);
    setDropAt(undefined);
    const key = drag.read(event.dataTransfer);
    if (key !== undefined) drag.drop(key, at);
  };

  const renderPlaceholder = (slotKey: string) => {
    const width = Math.max(112, Math.min(210, Math.round(placeholderInfo?.tabWidth ?? 168)));
    return (
      <div key={slotKey} className="chat-tab-placeholder" style={{ width: `${width}px` }} aria-hidden="true">
        {placeholderInfo?.lead}
        {placeholderInfo?.title && <span className="chat-tab-placeholder-title">{placeholderInfo.title}</span>}
      </div>
    );
  };

  let visibleIdx = 0;
  return (
    <div ref={strip} className={["chat-tabs", variant === "doc" && "side-tabs", variant === "chrome" && "window-tabs", className].filter(Boolean).join(" ")} role="tablist"
      aria-label={label} data-focused={focused || undefined}
      onDragEnter={dragOver} onDragOver={dragOver} onDrop={drop}
      onDragLeave={event => { if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) setDropAt(undefined); }}
      onWheel={event => { if (event.deltaY && !event.deltaX) event.currentTarget.scrollLeft += event.deltaY; }}>
      {slides && <span ref={indicator} className="chat-tabs-indicator" aria-hidden="true" />}
      {tabs.map((tab, at) => {
        const selected = at === shownAt;
        const isTornOff = tornOffKey === tab.key;
        const isDragging = draggingKey === tab.key && !isTornOff;
        const slotBefore = !isTornOff && activePlaceholderAt !== undefined && activePlaceholderAt === visibleIdx;
        if (!isTornOff) visibleIdx++;
        return (
          <Fragment key={tab.key}>
            {slotBefore && renderPlaceholder(`placeholder-${at}`)}
            <div className="chat-tab" data-tab-key={tab.key} data-pane={tab.pane || undefined} data-shown={selected || undefined}
              data-split-secondary={tab.secondary || undefined} data-preview={tab.preview || undefined} data-unread={tab.unread || undefined}
              data-drop={variant !== "chrome" && dropAt === at || undefined}
              data-dragging={isDragging || undefined}
              data-torn-off={isTornOff || undefined}
              draggable={!usePointerChrome && !!drag}
              onPointerDown={usePointerChrome ? event => onTabPointerDown(event, tab.key) : undefined}
              onDragStart={!usePointerChrome && drag ? event => drag.begin(event.dataTransfer, tab.key) : undefined}
              onDragEnd={!usePointerChrome && drag ? event => { drag.end(event, tab.key); setDropAt(undefined); } : undefined}
              onMouseDown={event => { if (event.button === 1) event.preventDefault(); }}
              onAuxClick={event => { if (event.button === 1) { event.preventDefault(); onClose(tab.key); } }}
              onContextMenu={onMenu && (event => onMenu(event, tab.key, at))}>
              <button type="button" className="chat-tab-main" role="tab" aria-selected={selected} tabIndex={selected || shownAt < 0 && !at ? 0 : -1}
                title={tab.tooltip ?? tab.title}
                onClick={() => { if (suppressClickKey.current === tab.key) { suppressClickKey.current = undefined; return; } onShow(tab.key); }}
                onDoubleClick={() => onKeep(tab.key)}
                onKeyDown={event => moveFocus(event, at)}>
                {tab.lead}
                <span className={`chat-tab-title${tab.muted ? " draft" : ""}`}>{tab.title}</span>
                {tab.owner && <span className="side-tab-owner">{tab.owner}</span>}
                {tab.status}
              </button>
              {tab.trail}
              <button type="button" className="chat-tab-close" aria-label={t('workbench.closeTab')} title={t('workbench.closeTab')} tabIndex={-1}
                onClick={() => onClose(tab.key)}><X size={13} /></button>
            </div>
          </Fragment>
        );
      })}
      {activePlaceholderAt !== undefined && activePlaceholderAt >= visibleIdx && renderPlaceholder("placeholder-end")}
      {variant !== "chrome" && dropAt !== undefined && dropAt >= tabs.length && <span className="chat-tab-end-drop" aria-hidden="true" />}
    </div>
  );
}
