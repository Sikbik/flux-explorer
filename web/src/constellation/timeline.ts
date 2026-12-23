/** Activity over time: the histogram under the map, its dates, and the pacing of the replay. */
import { scaleTime } from "d3-scale";
import { fluxNumber } from "@/chain/units";
import { formatClock, formatDate, formatShortDate } from "@/lib/time";
import { LUMP, type Structure, type Weights } from "./structure";

export interface Span {
  from: number;
  to: number;
}

/** What a star received and sent, in FLUX, and in how many transfers. */
export interface Moved {
  received: number;
  sent: number;
  count: number;
}

/** A bar of the histogram. */
export interface Bin extends Span, Moved {
  /** the part of it that is an average over a longer time, because the single payments are not known */
  averaged: Moved;
}

/** Money that moved at some point in this time, seen from one star. */
export interface Piece extends Span, Moved {}

/**
 * What a star received and sent, or exchanged with one other star: single transactions, and the sums of which
 * nobody knows more.
 */
export function piecesOf(structure: Structure, { passes, lumps }: Weights, star: number, other?: number): Piece[] {
  const { flows, strands, transfers, flowOf, lumpOf } = structure;
  const pieces: Piece[] = [];
  const add = (from: number, to: number, count: number, ...parts: [flow: number, flux: number][]) => {
    let received = 0;
    let sent = 0;
    for (const [at, flux] of parts) {
      const { from, to } = flows[at] ?? {};
      if (to === star && (other === undefined || from === other)) received += flux;
      else if (from === star && (other === undefined || to === other)) sent += flux;
    }
    if (received + sent > 0) pieces.push({ from, to, received, sent, count });
  };
  transfers.forEach(({ time, flux }, i) => {
    if (passes[i]) add(time, time, 1, [flowOf[i]!, flux]);
  });
  structure.lumps.forEach(({ first, last, paid, back, count }, i) => {
    if (lumps[i] === LUMP.out) return;
    const strand = strands[lumpOf[i]!]!;
    add(first, last, count, [strand.paid, fluxNumber(paid)], [strand.back, fluxNumber(back)]);
  });
  return pieces;
}

const DAY = 86_400;
/** With fewer months than this on the axis, their bars would be too coarse. */
const MONTHS = 30;
/** Pixels a bar takes, with its gap: at least, and as a rule. */
const NARROW = 2.6;
const USUAL = 6.5;

/** Where bars begin and end, from the first one's beginning to the last one's end. */
export interface Slices {
  edges: readonly number[];
  /** each of them is a month, or the part of it that is on the axis */
  months: boolean;
}

/**
 * Cuts an axis this wide into bars: one a month, or for less than a few years equal ones. The sums that come by month
 * are for months in UTC, so these are as well.
 */
export function slicesOf(span: Span, width: number): Slices {
  const start = new Date(span.from * 1000);
  const monthAt = (i: number) => Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + i) / 1000;
  const months = Math.ceil((span.to - span.from) / (30.4 * DAY));
  const edges = [span.from];
  if (months < MONTHS) {
    const count = Math.max(24, Math.min(230, Math.floor(width / USUAL)));
    for (let i = 1; i < count; i++) edges.push(span.from + ((span.to - span.from) * i) / count);
    return { edges: [...edges, span.to], months: false };
  }
  const each = Math.max(1, Math.ceil((months * NARROW) / width));
  for (let i = each; monthAt(i) < span.to; i += each) edges.push(monthAt(i));
  return { edges: [...edges, span.to], months: each === 1 };
}

/** The slice a moment is in. */
export function sliceAt(edges: readonly number[], time: number): number {
  let [low, high] = [0, edges.length - 2];
  while (low < high) {
    const middle = (low + high) >> 1;
    if (time < edges[middle + 1]!) high = middle;
    else low = middle + 1;
  }
  return low;
}

/**
 * Sorts money into slices of time that begin and end at these moments. What moved at some point within a slice
 * counts there. What may have moved in several is spread evenly over them.
 */
export function histogram(pieces: readonly Piece[], edges: readonly number[]): Bin[] {
  const nothing = (): Moved => ({ received: 0, sent: 0, count: 0 });
  const bins = edges.slice(1).map((to, i): Bin => ({ from: edges[i]!, to, ...nothing(), averaged: nothing() }));
  const put = (into: Moved, { received, sent, count }: Moved, share: number) => {
    into.received += received * share;
    into.sent += sent * share;
    into.count += count * share;
  };
  for (const piece of pieces) {
    const [first, last] = [sliceAt(edges, piece.from), sliceAt(edges, piece.to)];
    if (first === last) put(bins[first]!, piece, 1);
    else
      for (const bin of bins.slice(first, last + 1)) {
        const share = (Math.min(piece.to, bin.to) - Math.max(piece.from, bin.from)) / (piece.to - piece.from);
        put(bin, piece, share);
        put(bin.averaged, piece, share);
      }
  }
  return bins;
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

/** Width of a character of the axis, which is set in a monospaced font. */
const CHARACTER = 6;
const APART = 12;

/** Round moments along a stretch of time, for the visitor. The first label is complete, the others say what changed. */
export function timeMarks(span: Span, width: number): Mark[] {
  const scale = scaleTime([span.from * 1000, span.to * 1000], [0, width]);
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
  const year = new Date(time * 1000).getFullYear();
  const sameYear = before !== null && new Date(before * 1000).getFullYear() === year;
  if (step > DAY * 360) return String(year);
  if (step > DAY * 27) {
    const month = formatShortDate(time).replace(/^\d+ /, "");
    return sameYear ? month : `${month} ${year}`;
  }
  // The day on which summer time begins is an hour short.
  if (step > DAY * 0.9) return sameYear ? formatShortDate(time) : formatDate(time);
  const clock = formatClock(time).slice(0, step < 60 ? 8 : 5);
  if (before === null) return `${formatDate(time)}, ${clock}`;
  return formatDate(before) === formatDate(time) ? clock : `${formatShortDate(time)}, ${clock}`;
}

/** How much of the replay's pace follows the clock; the rest gives every transaction its moment. */
const CLOCK_SHARE = 0.34;
/** How many times faster what is beside the point goes by. */
const HASTE = 4;

/** Something that happens in the replay. What shares a beat happens together. */
export interface Happening {
  time: number;
  /** the transaction, or whatever else it belongs to */
  beat: string;
  /** what the replay is about had no part in it */
  aside?: boolean;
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
  /** how many there are one after the other, less for those beside the point; it sets the length of the replay */
  readonly beats: number;
  private readonly knots: { at: number; time: number }[];

  /** Before `start`, when what the replay is about first took part, the clock runs faster too. */
  constructor(happenings: readonly Happening[], span: Span, start = span.from) {
    this.span = span;
    this.cues = new Float64Array(happenings.length);
    const clock = (time: number) => (Math.min(time, start) - span.from) / HASTE + Math.max(0, time - start);
    const isFresh = (i: number) => i === 0 || happenings[i]!.beat !== happenings[i - 1]!.beat;
    const weightOf = ({ aside }: Happening) => (aside ? 1 / HASTE : 1);
    const beats = happenings.reduce((sum, t, i) => sum + (isFresh(i) ? weightOf(t) : 0), 0);
    this.beats = beats;
    this.knots = [{ at: 0, time: span.from }];
    let before = 0;
    let at = 0;
    happenings.forEach((t, i) => {
      if (isFresh(i)) {
        const weight = weightOf(t);
        const beat = (before + weight / 2) / beats;
        before += weight;
        at = (CLOCK_SHARE * clock(t.time)) / clock(span.to) + (1 - CLOCK_SHARE) * beat;
        this.knots.push({ at, time: t.time });
      }
      this.cues[i] = at;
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
