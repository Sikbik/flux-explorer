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

const dateTime = new Intl.DateTimeFormat("en-GB", {
  timeZone: "UTC",
  day: "numeric",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
});
const date = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", day: "numeric", month: "short", year: "numeric" });
const shortDate = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", day: "numeric", month: "short" });
const clock = new Intl.DateTimeFormat("en-GB", {
  timeZone: "UTC",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
});

export const formatDateTime = (unix: number) => `${dateTime.format(unix * 1000)} UTC`;
export const formatDate = (unix: number) => date.format(unix * 1000);
export const formatShortDate = (unix: number) => shortDate.format(unix * 1000);
export const formatClock = (unix: number) => clock.format(unix * 1000);

/** Unix seconds at 00:00 UTC of a "YYYY-MM-DD" day. */
export const dayToUnix = (day: string) => Date.parse(`${day}T00:00:00Z`) / 1000;

export const unixToDay = (unix: number) => new Date(unix * 1000).toISOString().slice(0, 10);
