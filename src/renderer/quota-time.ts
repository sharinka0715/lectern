// When the subscription windows refill: the 5h window as a countdown, the 7d
// window as a clock time in the chosen time zone (default: this computer's),
// with its GMT offset, since an SSH machine may run in another zone. Replies'
// end times use the same zone. The choices (Settings › Appearance): this
// computer's zone, each machine's own (a conversation on an SSH machine in that
// machine's system zone, read with its host check), or a whole-hour UTC offset.

import { t } from "../shared/i18n";
import type { HostTimeZone } from "../shared/host-tools";

const formats = new Map<string, Intl.DateTimeFormat>();

/** True for a time zone name this runtime knows ("" is this computer's zone). */
export function validTimeZone(zone: string) {
  if (!zone) return true;
  try { new Intl.DateTimeFormat("en-US", { timeZone: zone }); return true; } catch { return false; }
}

/** The zone a conversation's times are shown in. `zone` is what Intl is given: an IANA name, an offset ("+05:30"), or ""
 * for this computer's. `kind` says what it is, for the hover text: this computer's zone, a fixed UTC offset (the
 * setting's), an SSH machine's system zone (`machine` names it), this computer's because that machine's is not known
 * (`unread`), or a zone named directly (`named`: a caller that passes a plain name). */
export interface ShownZone { kind: "local" | "fixed" | "machine" | "unread" | "named"; zone: string; machine?: string }
/** A shown zone, or just what Intl is given ("" or absent: this computer's). */
export type Zone = ShownZone | string;
export const LOCAL_ZONE: ShownZone = { kind: "local", zone: "" };
const intlZone = (zone?: Zone) => typeof zone === "string" ? zone : zone?.zone ?? "";

function parts(seconds: number, shown?: Zone) {
  const zone = intlZone(shown);
  let format = formats.get(zone);
  if (!format) {
    format = new Intl.DateTimeFormat("en-US", { timeZone: zone || undefined, year: "numeric", month: "numeric", day: "numeric",
      hour: "2-digit", minute: "2-digit", hourCycle: "h23", weekday: "short", timeZoneName: "shortOffset" });
    formats.set(zone, format);
  }
  const list = format.formatToParts(seconds * 1000), get = (type: Intl.DateTimeFormatPartTypes) => list.find(part => part.type === type)?.value ?? "";
  return { year: Number(get("year")), month: Number(get("month")), day: Number(get("day")), time: `${get("hour")}:${get("minute")}`,
    // As the setting's menu writes offsets (utcLabel): "UTC+8", "UTC−5", "UTC+5:30", "UTC±0" (runtimes write "GMT", "GMT+0").
    weekday: t('telemetry.weekday', { day: get("weekday") }), offset: utcOffsetText(get("timeZoneName")) };
}
function utcOffsetText(name: string) {
  const offset = name.replace(/^(?:GMT|UTC)/u, "");
  return !offset || /^[+-]0(?::00)?$/u.test(offset) ? "UTC±0" : `UTC${offset.replace("-", "−")}`;
}

/** "UTC+8", "UTC+5:30", "UTC−5", "UTC±0" for a zone ("" or undefined: this computer's) at a moment. */
export function zoneOffset(zone?: Zone, seconds = Date.now() / 1000) {
  return parts(seconds, zone).offset;
}

/** Time left in minutes: "2时15分后", "42分后" ("in 2h 15m", "in 42m"). */
export function quotaCountdown(seconds: number) {
  const minutes = Math.max(1, Math.ceil(seconds / 60));
  return minutes >= 60 ? t('telemetry.countdownHours', { h: Math.floor(minutes / 60), m: minutes % 60 }) : t('telemetry.countdownMinutes', { m: minutes });
}

/** The refill moment in the zone: the time today, "明天 09:00", the weekday within a week, else the date; then the offset. */
export function zonedReset(resetsAt: number, now: number, zone?: Zone) {
  return `${zonedResetTime(resetsAt, now, zone)} ${parts(resetsAt, zone).offset}`;
}

/** The refill moment without its offset, where the zone is shown once beside it (the hover cards). */
export function zonedResetTime(resetsAt: number, now: number, zone?: Zone) {
  const at = parts(resetsAt, zone), today = parts(now, zone);
  const days = Math.round((Date.UTC(at.year, at.month - 1, at.day) - Date.UTC(today.year, today.month - 1, today.day)) / 86400000);
  return days <= 0 ? at.time : days === 1 ? t('telemetry.tomorrow', { time: at.time }) : days < 7 ? `${at.weekday} ${at.time}` : `${at.month}/${at.day} ${at.time}`;
}

/** How recent the figures are, in the zone: the time today, "昨天 14:32", else the date (with
 * the year when it is another one); then the offset, like the refill times beside it. */
export function zonedAsOf(asOf: number, now: number, zone?: Zone) {
  return `${zonedPastTime(asOf, now, zone)} ${parts(asOf, zone).offset}`;
}

/** A past moment in the zone without its offset: "14:32", "昨天 14:32", "11/26 14:32", "2025/11/26 14:32". */
export function zonedPastTime(seconds: number, now: number, zone?: Zone) {
  const at = parts(seconds, zone), today = parts(now, zone);
  const days = Math.round((Date.UTC(today.year, today.month - 1, today.day) - Date.UTC(at.year, at.month - 1, at.day)) / 86400000);
  return days <= 0 ? at.time : days === 1 ? t('telemetry.yesterday', { time: at.time })
    : at.year === today.year ? `${at.month}/${at.day} ${at.time}` : `${at.year}/${at.month}/${at.day} ${at.time}`;
}

/** The full date and time in the zone, for the tooltip, with which zone it is (zoneTitle). */
export function fullResetTime(resetsAt: number, zone?: Zone) {
  const at = parts(resetsAt, zone);
  return t('telemetry.fullReset', { date: `${at.year}/${at.month}/${at.day}`, weekday: at.weekday, time: at.time, zone: zoneTitle(zone, resetsAt) });
}

/** The setting's value for "each machine's own time zone". */
export const MACHINE_ZONE = "machine";
/** The whole-hour offsets the setting offers, UTC−12 to UTC+12, as IANA's Etc/GMT zones, whose sign is the reverse of
 * the offset's ("Etc/GMT-8" is UTC+8). */
export const UTC_OFFSET_ZONES: readonly string[] = Array.from({ length: 25 }, (_, index) => index - 12)
  .map(hours => hours === 0 ? "Etc/GMT" : `Etc/GMT${hours > 0 ? "-" : "+"}${Math.abs(hours)}`);
/** "UTC+8", "UTC−5" (a minus sign), "UTC±0". */
export const utcLabel = (hours: number) => hours === 0 ? "UTC±0" : `UTC${hours > 0 ? "+" : "−"}${Math.abs(hours)}`;
/** The hours east of UTC of one of UTC_OFFSET_ZONES (also "UTC" and "Etc/UTC"); undefined for any other zone. */
function fixedHours(zone: string) {
  if (zone === "UTC" || zone === "Etc/UTC") return 0;
  return UTC_OFFSET_ZONES.includes(zone) ? -Number(zone.slice("Etc/GMT".length) || 0) : undefined;
}

/** A zone given as a plain string, as shown: "" this computer's, a setting's UTC offset, else the name itself. */
export function shownZone(zone?: Zone): ShownZone {
  if (typeof zone === "object") return zone;
  if (!zone) return LOCAL_ZONE;
  return fixedHours(zone) !== undefined ? { kind: "fixed", zone } : { kind: "named", zone };
}

/** Which zone, for hover text, with its offset at `seconds`: "本机时区，GMT+8", "UTC+8", "dev-box 的系统时区
 * Asia/Kolkata，GMT+5:30", "dev-box 的系统时区，GMT+5:45" (known by its offset only), or this computer's with the note
 * that the machine's could not be read. */
export function zoneTitle(zone?: Zone, seconds = Date.now() / 1000) {
  const shown = shownZone(zone), offset = zoneOffset(shown, seconds), machine = shown.machine ?? "";
  switch (shown.kind) {
    case "fixed": return utcLabel(fixedHours(shown.zone) ?? 0);
    case "named": return t('telemetry.zoneNamed', { zone: shown.zone, offset });
    case "machine": return /^[+-]/.test(shown.zone) ? t('telemetry.zoneMachineOffset', { machine, offset })
      : t('telemetry.zoneMachine', { machine, zone: shown.zone, offset });
    case "unread": return t('telemetry.zoneUnread', { machine, offset });
    default: return t('telemetry.zoneLocal', { offset });
  }
}

/** Minutes east of UTC from "+0800", "-0330" (`date +%z`) or "+05:30"; undefined for anything else. */
export function offsetMinutes(text?: string) {
  const match = /^([+-])(\d\d):?(\d\d)$/.exec(text ?? "");
  if (!match || Number(match[3]) >= 60 || Number(match[2]) > 18) return undefined;
  const minutes = Number(match[2]) * 60 + Number(match[3]);
  return match[1] === "-" ? -minutes : minutes;
}

/** A zone at a fixed offset: "+05:30" where this runtime takes offsets as zones (Electron 45 does), else the Etc/GMT
 * zone of a whole hour; undefined when neither works (a half-hour offset without offset support). */
export function offsetZone(minutes: number, valid = validTimeZone) {
  const size = Math.abs(minutes), sign = minutes < 0 ? "-" : "+";
  const text = `${sign}${String(Math.floor(size / 60)).padStart(2, "0")}:${String(size % 60).padStart(2, "0")}`;
  if (valid(text)) return text;
  const name = size === 0 ? "Etc/GMT" : `Etc/GMT${minutes < 0 ? "+" : "-"}${size / 60}`;
  return size % 60 === 0 && size <= 14 * 60 && valid(name) ? name : undefined;
}

/** What Intl is given for an SSH machine's zone: the first of its names this runtime knows, else its offset at the
 * check; undefined when it gave neither in a usable form (or was not read). */
export function machineZone(read?: HostTimeZone, valid = validTimeZone) {
  const name = read?.names.find(name => name && valid(name));
  if (name) return name;
  const minutes = offsetMinutes(read?.offset);
  return minutes === undefined ? undefined : offsetZone(minutes, valid);
}

/** The zone a conversation's times are shown in. `preference`: the setting ("" this computer's, MACHINE_ZONE, or a UTC
 * offset). With each machine's own zone, a conversation on this computer (`ssh` absent) uses this computer's, one on an
 * SSH machine that machine's system zone (`ssh.name` its sidebar name, `ssh.zone` what its check read), or this
 * computer's, said so, while that is not known. */
export function conversationZone(preference: string, ssh?: { name: string; zone?: HostTimeZone }): ShownZone {
  if (preference !== MACHINE_ZONE) return shownZone(preference);
  if (!ssh) return LOCAL_ZONE;
  const zone = machineZone(ssh.zone);
  return zone ? { kind: "machine", zone, machine: ssh.name } : { kind: "unread", zone: "", machine: ssh.name };
}

/** The offset of a zone at a moment, in minutes east of UTC. */
const offsetAt = (zone: string, seconds: number) => {
  const match = /^UTC([+−])(\d+)(?::(\d\d))?$/u.exec(zoneOffset(zone, seconds));
  return match ? (match[1] === "−" ? -1 : 1) * (Number(match[2]) * 60 + Number(match[3] ?? 0)) : 0;
};

/** A saved setting as one of the menu's. "", MACHINE_ZONE and the UTC offsets stay. A region's zone saved by an earlier
 * version ("Asia/Shanghai") becomes the UTC offset it has at `seconds` when that is a whole hour from UTC−12 to UTC+12,
 * else this computer's zone (as does anything else). */
export function zonePreference(saved: unknown, seconds = Date.now() / 1000): string {
  if (typeof saved !== "string" || !saved || !validTimeZone(saved)) return saved === MACHINE_ZONE ? saved : "";
  if (UTC_OFFSET_ZONES.includes(saved)) return saved;
  const minutes = offsetAt(saved, seconds);
  return minutes % 60 === 0 && Math.abs(minutes) <= 12 * 60 ? UTC_OFFSET_ZONES[minutes / 60 + 12] : "";
}

/** The settings menu: this computer's zone (with its offset now), each machine's own, then UTC−12 to UTC+12. */
export function timeZoneChoices(seconds = Date.now() / 1000) {
  return [{ value: "", label: t('prefs.localZone', { offset: zoneOffset("", seconds) }) }, { value: MACHINE_ZONE, label: t('prefs.machineZone') },
    ...UTC_OFFSET_ZONES.map(zone => ({ value: zone, label: utcLabel(fixedHours(zone) ?? 0) }))];
}
