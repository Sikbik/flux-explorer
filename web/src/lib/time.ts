import { useSyncExternalStore } from "react";

/** One shared clock, so every "12 s ago" on screen ticks together and only one timer runs. */
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | undefined;
let now = Date.now();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  timer ??= setInterval(() => {
    now = Date.now();
    for (const l of listeners) l();
  }, 1000);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && timer !== undefined) {
      clearInterval(timer);
      timer = undefined;
    }
  };
}

/** Current time in whole seconds since the epoch, updating once a second. */
export function useNow(): number {
  return useSyncExternalStore(
    subscribe,
    () => Math.floor(now / 1000),
    () => Math.floor(Date.now() / 1000),
  );
}

export function formatAge(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  if (s < 2) return "just now";
  if (s < 60) return `${s} s ago`;
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86_400) return `${Math.floor(s / 3600)} h ago`;
  if (s < 86_400 * 60) return `${Math.floor(s / 86_400)} d ago`;
  if (s < 86_400 * 730) return `${Math.floor(s / (86_400 * 30.44))} mo ago`;
  return `${(s / (86_400 * 365.25)).toFixed(1)} y ago`;
}

/** "45 s", "3 min 20 s", "2 h 5 min", "3 d 4 h". */
export function formatDuration(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  if (s < 60) return `${s} s`;
  if (s < 3600) return s % 60 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${Math.floor(s / 60)} min`;
  if (s < 86_400) {
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    return m ? `${h} h ${m} min` : `${h} h`;
  }
  const d = Math.floor(s / 86_400);
  const h = Math.floor((s % 86_400) / 3600);
  return h ? `${d} d ${h} h` : `${d} d`;
}

const DAY = { day: "numeric", month: "short" } as const;
const CLOCK = { hour: "2-digit", minute: "2-digit", second: "2-digit" } as const;

/** How moments are written in a time zone, which is the visitor's own unless another one is named. */
export function timesIn(timeZone?: string) {
  const writer = (options: Intl.DateTimeFormatOptions) => {
    const format = new Intl.DateTimeFormat("en-GB", { timeZone, ...options });
    return (unix: number) => format.format(unix * 1000);
  };
  const full = writer({ ...DAY, year: "numeric", ...CLOCK });
  const zone = new Intl.DateTimeFormat("en-GB", { timeZone, timeZoneName: "shortOffset" });
  /** "UTC", "UTC−4" or "UTC+5:30", from "GMT" or "GMT+0", "GMT-4" and "GMT+5:30". Summer time moves it. */
  const offset = (unix: number) => {
    const part = zone.formatToParts(unix * 1000).find(({ type }) => type === "timeZoneName");
    return (part?.value ?? "").replace("GMT", "UTC").replace("+0", "").replace("-", "−");
  };
  return {
    /** "4 Mar 2026, 05:06:07 UTC−4" */
    formatDateTime: (unix: number) => `${full(unix)} ${offset(unix)}`,
    formatDate: writer({ ...DAY, year: "numeric" }),
    formatShortDate: writer(DAY),
    formatClock: writer(CLOCK),
  };
}

/** Moments, as the visitor's own calendar and clock have them. */
export const { formatDateTime, formatDate, formatShortDate, formatClock } = timesIn();

const utc = timesIn("UTC");

/** A day of the statistics. Those begin at midnight UTC, wherever the visitor is. */
export const formatDay = utc.formatDate;

/** A moment in full: in the visitor's time, and in the UTC that everybody shares. */
export function describeTime(unix: number): string {
  const [here, shared] = [formatDateTime(unix), utc.formatDateTime(unix)];
  return here === shared ? shared : `${here}\n${shared}`;
}

/** The visitor's day, such as "2026-03-04". */
export function localDay(unix: number): string {
  const at = new Date(unix * 1000);
  return [at.getFullYear(), at.getMonth() + 1, at.getDate()].map((part) => String(part).padStart(2, "0")).join("-");
}

/** Unix seconds at 00:00 UTC of a "YYYY-MM-DD" day. */
export const dayToUnix = (day: string) => Date.parse(`${day}T00:00:00Z`) / 1000;

/** The day of the statistics that a moment belongs to. */
export const unixToDay = (unix: number) => new Date(unix * 1000).toISOString().slice(0, 10);
