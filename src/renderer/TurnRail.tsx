// The turns of the conversation as dots down its left side: one per prompt, the older ones not loaded yet
// included (from the target's turn index, backend/turn-index.ts). Hovering shows the opening of the prompt
// and of its reply, its time and place; clicking goes there, reading older history first when needed.
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject, type WheelEvent as ReactWheelEvent } from "react";
import { t } from "../shared/i18n";
import { turnOpening } from "../shared/turn-opening";
import type { ChatMessage, TurnIndexEntry } from "../shared/types";
import { zonedPastTime } from "./quota-time";
import { useTurnClock } from "./TurnTiming";
import "./turn-rail.css";

/** A turn on the rail: `messageId` once loaded (its prompt's message), else only the index entry's `uuid`. */
export interface RailTurn { key: string; uuid?: string; messageId?: string; prompt: string; reply?: string; timestamp?: string }

/** The older turns from the index, then the loaded ones; a loaded turn replaces its index entry. */
export function railTurns(messages: readonly ChatMessage[], older: readonly TurnIndexEntry[]): RailTurn[] {
  const loaded: RailTurn[] = [], shown = new Set<string>();
  for (let i = 0; i < messages.length; i++) {
    const message = messages[i];
    if (message.role !== "user") continue;
    if (message.recordUuid) shown.add(message.recordUuid);
    let reply: string | undefined;
    for (let j = i + 1; j < messages.length && messages[j].role !== "user" && reply === undefined; j++)
      if (messages[j].role === "assistant" && messages[j].text.trim()) reply = turnOpening(messages[j].text);
    loaded.push({ key: message.id, uuid: message.recordUuid, messageId: message.id, prompt: turnOpening(message.text), reply, timestamp: message.timestamp });
  }
  const earlier = older.filter(entry => !shown.has(entry.uuid))
    .map(entry => ({ key: "index:" + entry.uuid, uuid: entry.uuid, prompt: entry.prompt, reply: entry.reply, timestamp: entry.timestamp }));
  return [...earlier, ...loaded];
}

/** Dots this far apart (px) while they fit in 70% of the height; closer than DOT_GAP they turn into ticks. */
const SPACING = 20, DOT_GAP = 10, FILL = 0.7, PAD = 8;
/** Where each turn sits on a rail `space` px tall. */
export function railLayout(count: number, space: number) {
  const height = count > 1 ? Math.max(0, Math.min(space * FILL, (count - 1) * SPACING)) : 0;
  const step = count > 1 ? height / (count - 1) : 0;
  return { height, step, ticks: count > 1 && step < DOT_GAP };
}

/** Where the reader is: the last loaded turn whose prompt has reached the top of the view (a turn the rail
 * goes to lands just below it), or the latest one at the very bottom. */
function readingAt(viewport: HTMLElement, turns: readonly RailTurn[]): number | undefined {
  if (viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight <= 4) {
    for (let i = turns.length - 1; i >= 0; i--) if (turns[i].messageId) return i;
  }
  const line = viewport.getBoundingClientRect().top + 64;
  let found: number | undefined;
  for (let i = 0; i < turns.length; i++) {
    const id = turns[i].messageId;
    if (!id) continue;
    const element = viewport.querySelector(`.message[data-message-id="${CSS.escape(id)}"]`);
    if (!element) continue;
    if (element.getBoundingClientRect().top > line) return found ?? i;
    found = i;
  }
  return found;
}

interface Props {
  messages: readonly ChatMessage[];
  older: readonly TurnIndexEntry[];
  viewport: RefObject<HTMLDivElement | null>;
  /** The turn being read up to (its key), and one that could not be. */
  loading?: string;
  failed?: { key: string; message: string };
  onJump(turn: RailTurn): void;
}

export function TurnRail({ messages, older, viewport, loading, failed, onJump }: Props) {
  const turns = useMemo(() => railTurns(messages, older), [messages, older]);
  const wrap = useRef<HTMLDivElement>(null), track = useRef<HTMLDivElement>(null), card = useRef<HTMLDivElement>(null);
  const [space, setSpace] = useState(0), [reading, setCurrent] = useState<number>(), [pointed, setHovered] = useState<number>();
  // Both are indices into `turns`, which can shrink before the effects catch up (a rewind cuts turns off).
  const current = reading !== undefined && reading < turns.length ? reading : undefined;
  const hovered = pointed !== undefined && pointed < turns.length ? pointed : undefined;
  const clock = useTurnClock();
  useLayoutEffect(() => {
    const element = wrap.current;
    if (!element) return;
    const measure = () => setSpace(element.clientHeight);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    const element = viewport.current;
    if (!element) return;
    let frame = 0;
    const update = () => { frame = 0; setCurrent(readingAt(element, turns)); };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(update); };
    update();
    element.addEventListener("scroll", schedule, { passive: true });
    return () => { element.removeEventListener("scroll", schedule); cancelAnimationFrame(frame); };
  }, [viewport, turns]);
  const { height, step, ticks } = railLayout(turns.length, space), top = (space - height) / 2;
  // The card beside the hovered dot, kept inside the rail's height.
  useLayoutEffect(() => {
    const element = card.current;
    if (!element || hovered === undefined) return;
    const h = element.offsetHeight;
    element.style.top = `${Math.max(PAD, Math.min(space - h - PAD, top + hovered * step - h / 2))}px`;
  });
  if (turns.length < 2) return null;
  const pick = (clientY: number) => {
    const box = track.current?.getBoundingClientRect();
    if (!box) return undefined;
    return Math.max(0, Math.min(turns.length - 1, Math.round(step ? (clientY - box.top - PAD) / step : 0)));
  };
  const jump = (index?: number) => { if (index !== undefined && turns[index]) onJump(turns[index]); };
  // The wheel over the rail scrolls the conversation under it, as anywhere beside the messages (the
  // conversation's own wheel handling sees it first: reading older pages at the top).
  const wheel = (event: ReactWheelEvent) => {
    const element = viewport.current;
    if (!element) return;
    element.dispatchEvent(new WheelEvent("wheel", { deltaX: event.deltaX, deltaY: event.deltaY, deltaMode: event.deltaMode, bubbles: true }));
    element.scrollTop += event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? element.clientHeight : 1);
  };
  const turn = hovered !== undefined ? turns[hovered] : undefined;
  const at = turn?.timestamp ? Date.parse(turn.timestamp) : NaN;
  const note = turn && (failed?.key === turn.key ? t("composer.turnLoadFailed", { message: failed.message })
    : loading === turn.key ? t("composer.turnLoading") : turn.messageId ? undefined : t("composer.turnNotLoaded"));
  const label = (index: number) => t("composer.turnLabel", { index: index + 1, total: turns.length, prompt: turns[index].prompt || t("composer.turnNoText") });
  return (
    <div className="turn-rail" ref={wrap} data-turns={turns.length}>
      <div ref={track} className={`turn-rail-track${ticks ? " ticks" : ""}`} style={{ top: top - PAD, height: height + 2 * PAD }}
        role="slider" tabIndex={0} aria-label={t("composer.turnRail")} aria-orientation="vertical"
        aria-valuemin={1} aria-valuemax={turns.length} aria-valuenow={(hovered ?? current ?? turns.length - 1) + 1}
        aria-valuetext={label(hovered ?? current ?? turns.length - 1)}
        onPointerMove={event => setHovered(pick(event.clientY))} onPointerLeave={() => setHovered(undefined)}
        onClick={event => jump(pick(event.clientY))} onBlur={() => setHovered(undefined)} onWheel={wheel}
        onKeyDown={event => {
          const from = hovered ?? current ?? turns.length - 1;
          const to = event.key === "ArrowUp" ? from - 1 : event.key === "ArrowDown" ? from + 1 : event.key === "Home" ? 0 : event.key === "End" ? turns.length - 1 : undefined;
          if (to !== undefined) { event.preventDefault(); setHovered(Math.max(0, Math.min(turns.length - 1, to))); }
          else if (event.key === "Enter" || event.key === " ") { event.preventDefault(); jump(from); }
          else if (event.key === "Escape" && hovered !== undefined) { event.stopPropagation(); setHovered(undefined); }
        }}>
        {turns.map((item, index) => <span key={item.key} aria-hidden="true" style={{ top: PAD + index * step }}
          className={["turn-dot", index === current && "current", index === hovered && "hovered", !item.messageId && "unloaded",
            loading === item.key && "loading"].filter(Boolean).join(" ")} />)}
      </div>
      {turn && <div ref={card} className="turn-card" role="tooltip">
        <div className="turn-card-prompt">{turn.prompt || t("composer.turnNoText")}</div>
        {turn.reply && <div className="turn-card-reply">{turn.reply}</div>}
        {note && <div className="turn-card-note">{note}</div>}
        <div className="turn-card-foot">
          <span>{t("composer.turnPosition", { index: hovered! + 1, total: turns.length })}</span>
          {Number.isFinite(at) && <time dateTime={turn.timestamp}>{zonedPastTime(at / 1000, clock.now / 1000, clock.zone)}</time>}
        </div>
      </div>}
    </div>
  );
}
