/**
 * Plays the map's history. Transactions launch in order as comets from sender to receiver; the first one
 * between two stars draws their filament, and a star lights up when it first takes part.
 *
 * What went between two stars in a month is one comet, somewhere in that month. Of other ties only the whole sum is
 * known, with the dates of the first and the last transaction. Such a tie forms on the first date, as a thin line
 * without a comet, and takes its full width on the last, when all of it had moved.
 */

import { fluxNumber } from "@/chain/units";
import { hash01, type Point } from "./layout";
import { flowWidth, recency, sizeAt } from "./look";
import { type Comets, type FlowActor, pointOnFlow, type Scene } from "./scene";
import { largestFlow, type Snapshot } from "./session";
import { LUMP } from "./structure";
import { type Happening, Pace, type Span } from "./timeline";

/** Seconds a comet takes at normal speed. */
const FLIGHT = 0.95;
const MOST_COMETS = 140;

/** Money that moves, or a tie that forms without anyone knowing how much had moved by then. */
interface Event extends Happening {
  /** flow index */
  flow: number;
  value: bigint;
  flux: number;
  /** transactions; those of a sum that ran both ways count for one of its two events */
  count: number;
  /** it travels as a comet */
  flies: boolean;
}

/** A sum over no more than this many seconds travels as one comet. */
const MONTH = 31 * 86_400;

interface Flying {
  flow: FlowActor;
  event: Event;
  elapsed: number;
  seconds: number;
  size: number;
}

export interface ReplayStatus {
  /** 0..1 */
  progress: number;
  /** the moment being shown, unix seconds */
  time: number;
  /** transactions and zatoshis so far */
  transfers: number;
  value: bigint;
  playing: boolean;
  done: boolean;
}

/** A large payment on its way, with its amount beside it. */
export interface Announcement {
  at: Point;
  value: bigint;
  /** 0..1 along its flow */
  progress: number;
}

export class Replay {
  playing = true;
  speed = 1;
  progress = 0;
  readonly announcements: Announcement[] = [];
  private readonly scene: Scene;
  private readonly snapshot: Snapshot;
  private readonly events: Event[] = [];
  private readonly pace: Pace;
  private readonly starFlux: Float64Array;
  /** when it last took part; 0 while it has not */
  private readonly starLast: Float64Array;
  private readonly flowFlux: Float64Array;
  /** 1 once the flow has formed */
  private readonly formed: Uint8Array;
  private readonly flowActors: (FlowActor | undefined)[];
  private readonly mostFlow: number;
  private readonly large: number;
  private readonly landed: (at: FlowActor, flux: number) => void;
  private flying: Flying[] = [];
  private readonly arriving = new Set<number>();
  private played = 0;
  private transfers = 0;
  private value = 0n;

  constructor(scene: Scene, snapshot: Snapshot, onLand: (at: FlowActor, flux: number) => void) {
    this.scene = scene;
    this.snapshot = snapshot;
    this.landed = onLand;
    const { structure, weights, filter, span, whole } = snapshot;
    // The story is that of the centre, which is the first star. What others did among themselves is its background.
    const aside = structure.flows.map(({ from, to }) => from > 0 && to > 0);
    const sizes: number[] = [];
    structure.transfers.forEach(({ time, txid: beat, value, flux }, i) => {
      if (!weights.passes[i]) return;
      const flow = structure.flowOf[i]!;
      this.events.push({ time, beat, flow, value, flux, count: 1, flies: true, aside: aside[flow]! });
      sizes.push(flux);
    });
    structure.lumps.forEach(({ first, last, paid, back, count }, i) => {
      // Of a sum that lies partly outside the time window nobody knows what moved inside.
      if (weights.lumps[i] !== LUMP.in) return;
      const strand = structure.strands[structure.lumpOf[i]!]!;
      const flies = last - first <= MONTH;
      // Nobody knows the day, so each has its own, or a whole month would move at once.
      const time = flies ? first + (last - first) * hash01(`${i}`) : last;
      let counted = count;
      for (const [flow, value] of [[strand.paid, paid] as const, [strand.back, back] as const]) {
        if (flow < 0 || value === 0n) continue;
        const event = { flow, value, flux: fluxNumber(value), count: counted, flies, aside: aside[flow]! };
        if (!flies) this.events.push({ ...event, time: first, beat: `${i}+`, value: 0n, flux: 0, count: 0 });
        else sizes.push(event.flux);
        this.events.push({ ...event, time, beat: `${i}` });
        counted = 0;
      }
    });
    this.events.sort((x, y) => x.time - y.time);
    const from = this.events[0]?.time ?? 0;
    const to = this.events.at(-1)?.time ?? 1;
    const start = this.events.find((event) => !event.aside)?.time;
    this.pace = new Pace(this.events, filter.window ?? span ?? { from, to: Math.max(to, from + 1) }, start);
    this.starFlux = new Float64Array(structure.stars.length);
    this.starLast = new Float64Array(structure.stars.length);
    this.flowFlux = new Float64Array(structure.flows.length);
    this.formed = new Uint8Array(structure.flows.length);
    this.flowActors = new Array(structure.flows.length);
    for (const actor of scene.flows.values()) if (actor.index >= 0) this.flowActors[actor.index] = actor;
    this.mostFlow = largestFlow(structure, whole);
    // Announce roughly the thirty largest.
    sizes.sort((a, b) => b - a);
    this.large = Math.max(1, sizes[Math.min(sizes.length - 1, 30)] ?? 1);
    scene.replaying = true;
    this.seek(0);
  }

  get span(): Span {
    return this.pace.span;
  }

  get done(): boolean {
    return this.progress >= 1 && this.flying.length === 0;
  }

  status(): ReplayStatus {
    return {
      progress: this.progress,
      time: this.pace.timeAt(this.progress),
      transfers: this.transfers,
      value: this.value,
      playing: this.playing && !this.done,
      done: this.done,
    };
  }

  progressAt(time: number): number {
    return this.pace.progressAt(time);
  }

  /** Jumps to a moment and shows the map as it was then. */
  seek(progress: number): void {
    this.progress = Math.max(0, Math.min(1, progress));
    this.flying = [];
    this.announcements.length = 0;
    this.starFlux.fill(0);
    this.starLast.fill(0);
    this.flowFlux.fill(0);
    this.formed.fill(0);
    this.value = 0n;
    this.transfers = 0;
    this.played = this.pace.playedBy(this.progress);
    for (let i = 0; i < this.played; i++) this.count(this.events[i]!);
    this.pose();
    for (const actor of this.flowActors) if (actor) actor.reveal = this.formed[actor.index]!;
  }

  private count({ flow, flux, value, count, time }: Event): void {
    this.value += value;
    this.transfers += count;
    const { from, to } = this.snapshot.structure.flows[flow]!;
    this.starFlux[from]! += flux;
    this.starFlux[to]! += flux;
    this.starLast[from] = time;
    this.starLast[to] = time;
    this.flowFlux[flow]! += flux;
    this.formed[flow] = 1;
  }

  /** Points every star and flow at what it was at this moment. */
  private pose(): void {
    const { scene } = this;
    const now: Span = { from: this.span.from, to: Math.max(this.pace.timeAt(this.progress), this.span.from + 1) };
    for (const actor of scene.stars.values()) {
      if (actor.index < 0) continue;
      const last = this.starLast[actor.index]!;
      actor.quiet = false;
      scene.aimStar(actor, this.starFlux[actor.index]!, recency(last, now));
      if (last === 0 && actor.star.hop > 0) actor.goal.presence = 0;
    }
    for (const actor of scene.flows.values()) {
      if (actor.index < 0) continue;
      const formed = this.formed[actor.index] === 1;
      actor.goal.width = flowWidth(this.flowFlux[actor.index]!, this.mostFlow) * sizeAt(actor.hop);
      actor.goal.alpha = !formed ? 0 : actor.role === "trail" ? 0.62 : 0.16;
    }
    scene.stir();
  }

  /** Moves time on and draws the comets into `comets`. */
  update(dt: number, zoom: number, comets: Comets, still: boolean): void {
    comets.begin();
    if (this.playing && this.progress < 1) {
      this.progress = Math.min(1, this.progress + (dt * this.speed) / this.pace.seconds);
      const until = this.pace.playedBy(this.progress);
      const fresh = this.played < until;
      for (; this.played < until; this.played++) {
        const event = this.events[this.played]!;
        this.launch(event, still);
        this.count(event);
      }
      if (fresh) this.pose();
    }
    // Presence waits for the comet: a receiver lights up when the money arrives.
    this.announcements.length = 0;
    this.arriving.clear();
    const pace = this.playing ? Math.max(1, this.speed ** 0.5) : 0;
    let kept = 0;
    for (const f of this.flying) {
      f.elapsed += dt * pace;
      if (this.fly(f, zoom, comets)) this.flying[kept++] = f;
    }
    this.flying.length = kept;
    if (this.arriving.size > 0) {
      for (const actor of this.scene.starRows) if (this.arriving.has(actor.index)) actor.presence = 0;
    }
    if (this.playing || kept > 0) this.scene.stir();
  }

  /** Moves one on its way. Returns whether it still is. */
  private fly({ flow, event, elapsed, seconds, size }: Flying, zoom: number, comets: Comets): boolean {
    const { from, to } = flow;
    const centre = this.snapshot.focus;
    const t = Math.min(1, elapsed / seconds);
    const eased = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
    if (flow.reveal < 1) flow.reveal = Math.max(flow.reveal, eased);
    if (t >= 1) {
      flow.reveal = 1;
      // The centre takes most of the payments, so it answers each one more quietly.
      const answer = Math.min(1, 0.18 + size * 0.14) * (to.id === centre ? 0.4 : 1);
      to.flash = Math.max(to.flash, answer);
      if (event.flies) this.landed(flow, event.flux);
      return false;
    }
    if (to.presence < 0.05 && to.id !== centre) this.arriving.add(to.index);
    if (event.flies) {
      comets.add(flow, eased, size, Math.hypot(to.x - from.x, to.y - from.y) * zoom);
      if (event.flux >= this.large) {
        this.announcements.push({ at: pointOnFlow(flow, eased), value: event.value, progress: eased });
      }
    }
    return true;
  }

  private launch(event: Event, still: boolean): void {
    const flow = this.flowActors[event.flow];
    // Where a sum is complete without a comet, there is nothing to see but the line that is there already.
    if (!flow || (!event.flies && this.formed[event.flow])) return;
    if (flow.from.presence < 0.05) flow.from.flash = 0.7;
    if (still || (event.flies && this.flying.length >= MOST_COMETS)) {
      flow.reveal = 1;
      return;
    }
    const size = event.flies ? 2 + 3.4 * Math.min(1, event.flux / Math.max(this.mostFlow, 1e-9)) ** 0.34 : 0;
    this.flying.push({ flow, event, elapsed: 0, seconds: FLIGHT, size });
  }

  /** Hands the map back to the filter. */
  stop(): void {
    this.flying = [];
    this.scene.replaying = false;
    this.scene.aim();
  }
}
