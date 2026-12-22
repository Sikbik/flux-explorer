/** Activity over time: the histogram under the map, its dates, and the pacing of the replay. */
import { scaleUtc } from "d3-scale";
import { formatClock, formatDate, formatShortDate } from "@/lib/time";
import type { Transfer } from "./ledger";

export interface Span {
  from: number;
  to: number;
}

export interface Bin extends Span {
  /** FLUX the reference star received and sent */
  received: number;
  sent: number;
  /** FLUX moved between other stars */
  other: number;
  /** transfers, of any star */
  count: number;
  /** ties that begin here, of which only the sum is known */
  formed: number;
}

/**
 * Sorts transfers into equal slices of time. `side` says what a transfer means to the star the
 * histogram is about: 1 it received, -1 it sent, 0 it was not involved, null leave it out. `beginnings` are the
 * first dates of ties whose transactions nobody read.
 */
export function histogram(
  transfers: readonly Transfer[],
  span: Span,
  bins: number,
  side: (index: number) => 1 | 0 | -1 | null,
  beginnings: readonly number[] = [],
): Bin[] {
  const width = (span.to - span.from) / bins;
  const out: Bin[] = Array.from({ length: bins }, (_, i) => ({
    from: span.from + i * width,
    to: span.from + (i + 1) * width,
    received: 0,
    sent: 0,
    other: 0,
    count: 0,
    formed: 0,
  }));
  const at = (time: number) => out[Math.min(bins - 1, Math.floor((time - span.from) / width))]!;
  transfers.forEach((t, i) => {
    const which = side(i);
    if (which === null || t.time < span.from || t.time > span.to) return;
    const bin = at(t.time);
    if (which === 1) bin.received += t.flux;
    else if (which === -1) bin.sent += t.flux;
    else bin.other += t.flux;
    bin.count++;
  });
  for (const time of beginnings) if (time >= span.from && time <= span.to) at(time).formed++;
  return out;
}

export interface Mark {
  time: number;
  /** pixels from the start */
  x: number;
  /** null where there is no room for one */
  label: string | null;
  /** middle of the label, which stays within the axis */
  middle: number;
}

const DAY = 86_400;
/** Width of a character of the axis, which is set in a monospaced font. */
const CHARACTER = 6;
const APART = 12;

/** Round moments along a stretch of time. The first label is complete, the others only say what changed. */
export function timeMarks(span: Span, width: number): Mark[] {
  const scale = scaleUtc([span.from * 1000, span.to * 1000], [0, width]);
  const ticks = scale.ticks(Math.max(2, Math.floor(width / 88)));
  const step = ticks.length > 1 ? (Number(ticks[1]) - Number(ticks[0])) / 1000 : 0;
  let before: number | null = null;
  let free = Number.NEGATIVE_INFINITY;
  return ticks.map((tick) => {
    const time = Number(tick) / 1000;
    const x = scale(tick);
    const label = markLabel(time, step, before);
    const half = (label.length * CHARACTER) / 2;
    const middle = Math.max(half - APART, Math.min(width + APART - half, x));
    if (middle - half < free) return { time, x, label: null, middle };
    before = time;
    free = middle + half + APART;
    return { time, x, label, middle };
  });
}

function markLabel(time: number, step: number, before: number | null): string {
  const year = new Date(time * 1000).getUTCFullYear();
  const sameYear = before !== null && new Date(before * 1000).getUTCFullYear() === year;
  if (step > DAY * 360) return String(year);
  if (step > DAY * 27) {
    const month = formatShortDate(time).replace(/^\d+ /, "");
    return sameYear ? month : `${month} ${year}`;
  }
  if (step >= DAY) return sameYear ? formatShortDate(time) : formatDate(time);
  const clock = formatClock(time).slice(0, step < 60 ? 8 : 5);
  if (before === null) return `${formatDate(time)}, ${clock}`;
  return Math.floor(before / DAY) === Math.floor(time / DAY) ? clock : `${formatShortDate(time)}, ${clock}`;
}

/** How much of the replay's pace follows the clock; the rest gives every transaction its moment. */
const CLOCK_SHARE = 0.34;

/** Something that happens in the replay. What shares a beat happens together. */
export interface Happening {
  time: number;
  /** the transaction, or whatever else it belongs to */
  beat: string;
}

/**
 * Turns replay progress (0..1) into moments and back. Activity comes in bursts, so playing at a
 * constant clock would be mostly silence: the replay hurries through quiet stretches and slows down
 * for busy ones. Transfers of one transaction always play together.
 */
export class Pace {
  readonly span: Span;
  /** progress at which each happening plays, in the order given */
  readonly cues: Float64Array;
  /** how many there are one after the other, which sets the length of the replay */
  readonly beats: number;
  private readonly knots: { at: number; time: number }[];

  constructor(happenings: readonly Happening[], span: Span) {
    this.span = span;
    this.cues = new Float64Array(happenings.length);
    const length = span.to - span.from;
    let beats = 0;
    happenings.forEach((t, i) => {
      if (i === 0 || t.beat !== happenings[i - 1]!.beat) beats++;
    });
    this.beats = beats;
    this.knots = [{ at: 0, time: span.from }];
    let beat = -1;
    happenings.forEach((t, i) => {
      const fresh = i === 0 || t.beat !== happenings[i - 1]!.beat;
      if (fresh) beat++;
      const at =
        (CLOCK_SHARE * (t.time - span.from)) / length + ((1 - CLOCK_SHARE) * (beat + 0.5)) / Math.max(1, beats);
      this.cues[i] = at;
      if (fresh) this.knots.push({ at, time: t.time });
    });
    this.knots.push({ at: 1, time: span.to });
  }

  /** Seconds the replay takes at normal speed. */
  get seconds(): number {
    return Math.min(46, Math.max(9, 5 + this.beats * 0.16));
  }

  timeAt(progress: number): number {
    return this.between("at", "time", progress);
  }

  progressAt(time: number): number {
    return this.between("time", "at", time);
  }

  /** How many of the happenings have played by then. */
  playedBy(progress: number): number {
    let lo = 0;
    let hi = this.cues.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.cues[mid]! <= progress) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  private between(of: "at" | "time", to: "at" | "time", value: number): number {
    const knots = this.knots;
    let lo = 0;
    let hi = knots.length - 1;
    if (value <= knots[lo]![of]) return knots[lo]![to];
    if (value >= knots[hi]![of]) return knots[hi]![to];
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (knots[mid]![of] <= value) lo = mid;
      else hi = mid;
    }
    const a = knots[lo]!;
    const b = knots[hi]!;
    const gap = b[of] - a[of];
    return gap <= 0 ? b[to] : a[to] + ((value - a[of]) / gap) * (b[to] - a[to]);
  }
}
