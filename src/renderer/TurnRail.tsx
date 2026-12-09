// The turns of the conversation as dots down its left side: one per prompt, the older ones not loaded yet
// included (from the target's turn index, backend/turn-index.ts). Hovering shows the opening of the prompt
// and of its reply, its time and place; clicking goes there, reading older history first when needed.
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject, type WheelEvent as ReactWheelEvent } from "react";
import { t } from "../shared/i18n";
import type { ChatMessage, TurnScan } from "../shared/types";
import { PAD, nearestTurn, railLayout, railTurns, sameRail, type Rail, type RailTurn } from "./turn-rail";
import { zonedPastTime } from "./quota-time";
import { useTurnClock } from "./TurnTiming";
import "./turn-rail.css";

/** Where the reader is: the last loaded turn whose prompt has reached the top of the view (a turn the rail
 * goes to lands just below it), or the latest one at the very bottom. The prompts are in order down the
 * conversation: a binary search finds it in a few lookups on each scrolled frame. */
function readingAt(viewport: HTMLElement, turns: readonly RailTurn[]): number | undefined {
  const loaded: number[] = [];
  for (let i = 0; i < turns.length; i++) if (turns[i].messageId) loaded.push(i);
  if (!loaded.length) return undefined;
  if (viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight <= 4) return loaded[loaded.length - 1];
  const line = viewport.getBoundingClientRect().top + 64;
  const topOf = (index: number) => viewport.querySelector(`.message[data-message-id="${CSS.escape(turns[index].messageId!)}"]`)?.getBoundingClientRect().top;
  let low = 0, high = loaded.length - 1, found = -1;
  while (low <= high) {
    const middle = (low + high) >> 1, top = topOf(loaded[middle]);
    if (top === undefined) break;
    if (top <= line) { found = middle; low = middle + 1; } else high = middle - 1;
  }
  if (low > high) return loaded[Math.max(0, found)];
  // A prompt not drawn (none yet: the conversation renders after the rail's data): look at each in turn.
  found = -1;
  for (let k = 0; k < loaded.length; k++) {
    const top = topOf(loaded[k]);
    if (top === undefined) continue;
    if (top > line) return loaded[found < 0 ? k : found];
    found = k;
  }
  return found < 0 ? undefined : loaded[found];
}

interface Props {
  messages: readonly ChatMessage[];
  /** The turns before the loaded ones, back to the nearest compaction above them (backend/turn-index.ts). */
  older: TurnScan;
  viewport: RefObject<HTMLDivElement | null>;
  /** The turn being read up to (its key), and one that could not be. */
  loading?: string;
  failed?: { key: string; message: string };
  onJump(turn: RailTurn): void;
}

/** Memoized: the conversation renders again on every key typed in the input box, the rail need not. */
export const TurnRail = memo(function TurnRail({ messages, older, viewport, loading, failed, onJump }: Props) {
  const previous = useRef<Rail>({ turns: [], compactions: [] });
  const rail = useMemo(() => {
    const next = railTurns(messages, older);
    return sameRail(previous.current, next) ? previous.current : next;
  }, [messages, older]);
  previous.current = rail;
  const { turns, compactions } = rail;
  const track = useRef<HTMLDivElement>(null), card = useRef<HTMLDivElement>(null);
  // A callback ref: the rail appears only once there are two turns, often after the first render (a first
  // page with one long turn, the older ones from the index later); measured from an effect run only on
  // mount, it stayed 0 px tall with every dot at its top.
  const [wrap, setWrap] = useState<HTMLDivElement | null>(null);
  const [space, setSpace] = useState(0), [reading, setCurrent] = useState<number>(), [pointed, setHovered] = useState<number>();
  // A compaction's line under the pointer (an index into `compactions`), instead of a turn.
  const [lineAt, setLine] = useState<number>();
  // Both are indices into `turns`, which can shrink before the effects catch up (a rewind cuts turns off).
  const current = reading !== undefined && reading < turns.length ? reading : undefined;
  const hovered = pointed !== undefined && pointed < turns.length ? pointed : undefined;
  const line = lineAt !== undefined && lineAt < compactions.length ? lineAt : undefined;
  const clock = useTurnClock();
  useLayoutEffect(() => {
    if (!wrap) return;
    const measure = () => setSpace(wrap.clientHeight);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(wrap);
    return () => observer.disconnect();
  }, [wrap]);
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
  const layout = useMemo(() => railLayout(turns.length, compactions.map(item => item.before), space), [turns.length, compactions, space]);
  const { height, ticks } = layout, top = (space - height) / 2;
  // The card beside the hovered dot, kept inside the rail's height.
  useLayoutEffect(() => {
    const element = card.current;
    const at = hovered !== undefined ? layout.turns[hovered] : line !== undefined ? layout.lines[line] : undefined;
    if (!element || at === undefined) return;
    const h = element.offsetHeight;
    element.style.top = `${Math.max(PAD, Math.min(space - h - PAD, top - PAD + at - h / 2))}px`;
  });
  // The dots change with the turns and the reader's place, not with the pointer (its mark is drawn over them).
  const dots = useMemo(() => [
    ...compactions.map((item, index) => <span key={item.key} aria-hidden="true" className="turn-compact" style={{ top: layout.lines[index] }} />),
    ...turns.map((item, index) => <span key={item.key} aria-hidden="true" style={{ top: layout.turns[index] }}
      className={["turn-dot", index === current && "current", !item.messageId && "unloaded", loading === item.key && "loading"].filter(Boolean).join(" ")} />)],
  [turns, compactions, layout, current, loading]);
  if (turns.length < 2) return null;
  /** What is under the pointer: the nearest turn, or a compaction's line nearer than it (within a few px). */
  const pick = (clientY: number): { turn?: number; line?: number } => {
    const box = track.current?.getBoundingClientRect();
    if (!box) return {};
    const y = clientY - box.top, turn = nearestTurn(layout.turns, y);
    let near: number | undefined;
    layout.lines.forEach((at, index) => { if (Math.abs(at - y) <= 4 && (near === undefined || Math.abs(at - y) < Math.abs(layout.lines[near] - y))) near = index; });
    return near !== undefined && Math.abs(layout.lines[near] - y) < Math.abs(layout.turns[turn] - y) ? { line: near } : { turn };
  };
  const point = (clientY: number) => { const { turn, line } = pick(clientY); setHovered(turn); setLine(line); };
  const jump = (index?: number) => { if (index !== undefined && turns[index]) onJump(turns[index]); };
  /** A click: the turn, or for a compaction's line the first turn after it (the last one when none follows). */
  const click = (clientY: number) => { const { turn, line } = pick(clientY); jump(line !== undefined ? Math.min(compactions[line].before, turns.length - 1) : turn); };
  // The wheel over the rail scrolls the conversation under it, as anywhere beside the messages (the
  // conversation's own wheel handling sees it first: reading older pages at the top).
  const wheel = (event: ReactWheelEvent) => {
    const element = viewport.current;
    if (!element) return;
    element.dispatchEvent(new WheelEvent("wheel", { deltaX: event.deltaX, deltaY: event.deltaY, deltaMode: event.deltaMode, bubbles: true }));
    element.scrollTop += event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? element.clientHeight : 1);
  };
  const turn = hovered !== undefined ? turns[hovered] : undefined;
  const compaction = line !== undefined ? compactions[line] : undefined, compactedAt = compaction?.at ? Date.parse(compaction.at) : NaN;
  const at = turn?.timestamp ? Date.parse(turn.timestamp) : NaN;
  const note = turn && (failed?.key === turn.key ? t("composer.turnLoadFailed", { message: failed.message })
    : loading === turn.key ? t("composer.turnLoading") : turn.messageId ? undefined : t("composer.turnNotLoaded"));
  const label = (index: number) => t("composer.turnLabel", { index: index + 1, total: turns.length, prompt: turns[index].prompt || t("composer.turnNoText") });
  return (
    <div className="turn-rail" ref={setWrap} data-turns={turns.length}>
      <div ref={track} className={`turn-rail-track${ticks ? " ticks" : ""}${ticks && layout.step < 2.5 ? " dense" : ""}`} style={{ top: top - PAD, height: height + 2 * PAD }}
        role="slider" tabIndex={0} aria-label={t("composer.turnRail")} aria-orientation="vertical"
        aria-valuemin={1} aria-valuemax={turns.length} aria-valuenow={(hovered ?? current ?? turns.length - 1) + 1}
        aria-valuetext={label(hovered ?? current ?? turns.length - 1)}
        onPointerMove={event => point(event.clientY)} onPointerLeave={() => { setHovered(undefined); setLine(undefined); }}
        onClick={event => click(event.clientY)} onBlur={() => { setHovered(undefined); setLine(undefined); }} onWheel={wheel}
        onKeyDown={event => {
          const from = hovered ?? current ?? turns.length - 1;
          const to = event.key === "ArrowUp" ? from - 1 : event.key === "ArrowDown" ? from + 1 : event.key === "Home" ? 0 : event.key === "End" ? turns.length - 1 : undefined;
          if (to !== undefined) { event.preventDefault(); setLine(undefined); setHovered(Math.max(0, Math.min(turns.length - 1, to))); }
          else if (event.key === "Enter" || event.key === " ") { event.preventDefault(); jump(from); }
          else if (event.key === "Escape" && hovered !== undefined) { event.stopPropagation(); setHovered(undefined); }
        }}>
        {dots}
        {hovered !== undefined && <span className="turn-hover" aria-hidden="true" style={{ top: layout.turns[hovered] }} />}
        {line !== undefined && <span className="turn-compact hovered" aria-hidden="true" style={{ top: layout.lines[line] }} />}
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
      {compaction && <div ref={card} className="turn-card turn-card-compact" role="tooltip">
        <div className="turn-card-prompt">{t("composer.turnCompacted")}</div>
        <div className="turn-card-reply">{t(compaction.before < turns.length ? "composer.turnCompactedNext" : "composer.turnCompactedLast")}</div>
        {compaction.before === 0 && <div className="turn-card-note">{t("composer.turnCompactedMore")}</div>}
        {Number.isFinite(compactedAt) && <div className="turn-card-foot"><span />
          <time dateTime={compaction.at}>{zonedPastTime(compactedAt / 1000, clock.now / 1000, clock.zone)}</time></div>}
      </div>}
    </div>
  );
});
