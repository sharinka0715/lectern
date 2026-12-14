// When a reply's turn ended and how long it took, under the reply. The clock uses the
// conversation's time zone (the setting, and with "each machine's own" the conversation's
// machine: conversation-zone.tsx), like the quota times; which zone and its offset are on
// hover, with the full date.
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { t } from "../shared/i18n";
import { CLI_DISPLAY, useAgent, useAgentWords } from "./agents";
import type { TurnTiming as Timing } from "../shared/types";
import { fullResetTime, LOCAL_ZONE, zonedPastTime, type ShownZone } from "./quota-time";

interface Clock { zone: ShownZone; now: number }
const ClockContext = createContext<Clock>({ zone: LOCAL_ZONE, now: Date.now() });

/** The zone's calendar day: "昨天" and dates move on at midnight, with one timer for all replies. */
function dayKey(zone: string, at = Date.now()) {
  try { return new Intl.DateTimeFormat("en-US", { timeZone: zone || undefined, dateStyle: "short" }).format(at); }
  catch { return new Date(at).toDateString(); }
}

/** `zone`: compared by value, so a caller may build it on every render; a new one shows in the same render. */
export function TurnClockProvider({ zone, children }: { zone: ShownZone; children: ReactNode }) {
  const key = JSON.stringify(zone);
  const [day, setDay] = useState(() => ({ key, now: Date.now() }));
  useEffect(() => {
    setDay(current => current.key === key ? current : { key, now: Date.now() });
    const timer = window.setInterval(() => setDay(current =>
      dayKey(zone.zone) === dayKey(zone.zone, current.now) ? current : { key, now: Date.now() }), 60_000);
    return () => window.clearInterval(timer);
  }, [key]);
  // A stable value while neither changes: every reply's label reads it.
  const clock = useMemo<Clock>(() => ({ zone, now: day.now }), [key, day.now]);
  return <ClockContext.Provider value={clock}>{children}</ClockContext.Provider>;
}

/** The clock's zone and day, for other times shown with the replies (the turn rail's card). */
export function useTurnClock() { return useContext(ClockContext); }

/** "12秒", "3分12秒", "1时5分" (seconds rounded, at least 1). */
export function turnDurationText(ms: number) {
  const seconds = Math.max(1, Math.round(ms / 1000));
  if (seconds < 60) return t("chat.turnSeconds", { s: seconds });
  if (seconds < 3600) return t("chat.turnMinutes", { m: Math.floor(seconds / 60), s: seconds % 60 });
  return t("chat.turnHours", { h: Math.floor(seconds / 3600), m: Math.floor(seconds % 3600 / 60) });
}

/** When it ended or was interrupted, then the time taken (one word for both: hover tells which measure). */
export function TurnTimingLabel({ timing }: { timing: Timing }) {
  const words = useAgentWords(), waits = CLI_DISPLAY[useAgent()].timeWithWaits;
  const { zone, now } = useContext(ClockContext);
  const at = Date.parse(timing.at) / 1000;
  const duration = timing.stopped ? timing.wallMs : timing.workMs ?? timing.wallMs;
  const title = [
    t(timing.stopped ? "chat.turnStoppedAt" : "chat.turnEndedAt", { time: fullResetTime(at, zone) }),
    timing.stopped ? timing.wallMs !== undefined && t("chat.turnStoppedNote", { time: turnDurationText(timing.wallMs) })
      : timing.workMs !== undefined && t(waits ? "chat.turnWorkNoteWithWaits" : "chat.turnWorkNote", words),
    !timing.stopped && timing.workMs !== undefined && timing.wallMs !== undefined && Math.abs(timing.wallMs - timing.workMs) >= 1000
      && t("chat.turnWallNote", { time: turnDurationText(timing.wallMs) }),
  ].filter(Boolean).join("\n");
  return <span className="turn-timing" title={title}>
    <time dateTime={timing.at}>{zonedPastTime(at, now / 1000, zone)}</time>
    {duration !== undefined && <> · {t("chat.turnWorked", { time: turnDurationText(duration) })}</>}
  </span>;
}
