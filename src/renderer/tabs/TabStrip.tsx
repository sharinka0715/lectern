import { useEffect, useLayoutEffect, useRef, useState, type DragEvent, type ReactNode } from "react";
import { X } from "lucide-react";
import { t } from "../../shared/i18n";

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
  /** Dragging tabs: `type` is the strip's own data type (another strip's tabs do not drop here); `read` takes the
   * dropped item from the data, `drop` places it before the tab at `index` (the end: the number of tabs). */
  drag?: {
    type: string;
    begin(data: DataTransfer, key: string): void;
    end(event: DragEvent<HTMLElement>, key: string): void;
    read(data: DataTransfer): string | undefined;
    drop(key: string, index: number): void;
  };
}

/** Where an item dragged over the strip would go: before the tab under the pointer's left half. */
function dropIndex(strip: HTMLElement, x: number) {
  const tabs = [...strip.querySelectorAll<HTMLElement>(".chat-tab")];
  const at = tabs.findIndex(tab => { const box = tab.getBoundingClientRect(); return x < box.left + box.width / 2; });
  return at < 0 ? tabs.length : at;
}

/** A row of tabs, like a browser's or an editor's: click to show, ×, the middle button or the menu to close, a double
 * click on the title to keep a preview tab, drag to reorder or to move elsewhere. The arrow keys, Home and End move the
 * focus along it; the wheel scrolls it sideways; the shown tab stays in sight. */
export function TabStrip({ tabs, shown, label, focused, className, variant = "chat", onShow, onKeep, onClose, onMenu, drag }: TabStripProps) {
  const strip = useRef<HTMLDivElement>(null);
  const [dropAt, setDropAt] = useState<number>();
  const shownAt = shown === undefined ? -1 : tabs.findIndex(tab => tab.key === shown);
  const slides = variant === "chat";
  // The shown tab stays in sight when the strip scrolls.
  useEffect(() => {
    const box = strip.current, tab = box?.querySelectorAll<HTMLElement>(".chat-tab")[shownAt];
    if (!box || !tab) return;
    if (tab.offsetLeft < box.scrollLeft) box.scrollLeft = tab.offsetLeft;
    else if (tab.offsetLeft + tab.offsetWidth > box.scrollLeft + box.clientWidth) box.scrollLeft = tab.offsetLeft + tab.offsetWidth - box.clientWidth;
  }, [shownAt, tabs.length]);
  // The selected tint is one block sliding from tab to tab (chat-tabs.css). It slides when another tab is shown (and
  // follows that tab's own changes for as long as the slide lasts); otherwise, as tabs resize or get new titles, it
  // jumps with them so it never trails behind.
  const indicator = useRef<HTMLSpanElement>(null);
  const placed = useRef<{ key?: string; geometry: string; slideUntil: number }>({ geometry: "", slideUntil: 0 });
  const shownKey = shownAt >= 0 ? tabs[shownAt].key : undefined, tabKeys = tabs.map(tab => tab.key).join("\t");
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
    // A tab's size changes with its title, the strip's with the pane; either moves the shown tab.
    const observer = new ResizeObserver(place);
    observer.observe(box);
    for (const tab of box.querySelectorAll(".chat-tab")) observer.observe(tab);
    return () => observer.disconnect();
  }, [shownAt, shownKey, tabKeys]);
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
    setDropAt(dropIndex(event.currentTarget, event.clientX));
  };
  const drop = (event: DragEvent<HTMLDivElement>) => {
    if (!drag || !event.dataTransfer.types.includes(drag.type)) return;
    event.preventDefault();
    event.stopPropagation();
    const at = dropIndex(event.currentTarget, event.clientX);
    setDropAt(undefined);
    const key = drag.read(event.dataTransfer);
    if (key !== undefined) drag.drop(key, at);
  };
  return (
    <div ref={strip} className={["chat-tabs", variant === "doc" && "side-tabs", variant === "chrome" && "window-tabs", className].filter(Boolean).join(" ")} role="tablist"
      aria-label={label} data-focused={focused || undefined}
      onDragOver={dragOver} onDrop={drop}
      onDragLeave={event => { if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) setDropAt(undefined); }}
      onWheel={event => { if (event.deltaY && !event.deltaX) event.currentTarget.scrollLeft += event.deltaY; }}>
      {slides && <span ref={indicator} className="chat-tabs-indicator" aria-hidden="true" />}
      {tabs.map((tab, at) => {
        const selected = at === shownAt;
        return (
          <div key={tab.key} className="chat-tab" data-pane={tab.pane || undefined} data-shown={selected || undefined} data-split-secondary={tab.secondary || undefined}
            data-preview={tab.preview || undefined} data-unread={tab.unread || undefined} data-drop={dropAt === at || undefined} draggable={!!drag}
            onDragStart={drag && (event => drag.begin(event.dataTransfer, tab.key))}
            onDragEnd={drag && (event => { drag.end(event, tab.key); setDropAt(undefined); })}
            onMouseDown={event => { if (event.button === 1) event.preventDefault(); }}
            onAuxClick={event => { if (event.button === 1) { event.preventDefault(); onClose(tab.key); } }}
            onContextMenu={onMenu && (event => onMenu(event, tab.key, at))}>
            <button type="button" className="chat-tab-main" role="tab" aria-selected={selected} tabIndex={selected || shownAt < 0 && !at ? 0 : -1}
              title={tab.tooltip ?? tab.title} onClick={() => onShow(tab.key)} onDoubleClick={() => onKeep(tab.key)}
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
        );
      })}
      {dropAt !== undefined && dropAt >= tabs.length && <span className="chat-tab-end-drop" aria-hidden="true" />}
    </div>
  );
}
