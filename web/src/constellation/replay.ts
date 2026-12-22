/**
 * Plays the map's history. Transfers launch in order as comets from sender to receiver; the first one
 * between two stars draws their filament, and a star lights up when it first takes part.
 */
import type { Point } from "./layout";
import type { Transfer } from "./ledger";
import { flowWidth, recency } from "./look";
import { type Comets, type FlowActor, pointOnFlow, type Scene } from "./scene";
import type { Snapshot } from "./session";
import { Pace, type Span } from "./timeline";

/** Seconds a comet takes at normal speed. */
const FLIGHT = 0.95;
const MOST_COMETS = 140;

interface Flying {
  flow: FlowActor;
  transfer: Transfer;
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
  transfer: Transfer;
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
  private readonly transfers: Transfer[];
  /** flow index per transfer */
  private readonly flowOf: number[];
  private readonly pace: Pace;
  private readonly starFlux: Float64Array;
  private readonly starLast: Float64Array;
  private readonly flowFlux: Float64Array;
  private readonly flowActors: (FlowActor | undefined)[];
  private readonly mostFlow: number;
  private readonly large: number;
  private readonly landed: (at: FlowActor, transfer: Transfer) => void;
  private flying: Flying[] = [];
  private played = 0;
  private value = 0n;

  constructor(scene: Scene, snapshot: Snapshot, onLand: (at: FlowActor, transfer: Transfer) => void) {
    this.scene = scene;
    this.snapshot = snapshot;
    this.landed = onLand;
    const { structure, weights, filter, span } = snapshot;
    this.transfers = [];
    this.flowOf = [];
    structure.transfers.forEach((t, i) => {
      if (!weights.passes[i]) return;
      this.transfers.push(t);
      this.flowOf.push(structure.flowOf[i]!);
    });
    const from = this.transfers[0]?.time ?? 0;
    const to = this.transfers.at(-1)?.time ?? 1;
    this.pace = new Pace(this.transfers, filter.window ?? span ?? { from, to: Math.max(to, from + 1) });
    this.starFlux = new Float64Array(structure.stars.length);
    this.starLast = new Float64Array(structure.stars.length);
    this.flowFlux = new Float64Array(structure.flows.length);
    this.flowActors = new Array(structure.flows.length);
    for (const actor of scene.flows.values()) if (actor.index >= 0) this.flowActors[actor.index] = actor;
    this.mostFlow = snapshot.whole.flows.reduce((most, flow) => Math.max(most, flow.flux), 0);
    // Announce roughly the thirty largest.
    const sizes = this.transfers.map((t) => t.flux).sort((a, b) => b - a);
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
      transfers: this.played,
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
    this.value = 0n;
    this.played = this.pace.playedBy(this.progress);
    for (let i = 0; i < this.played; i++) this.count(i);
    this.pose();
    for (const actor of this.flowActors) if (actor) actor.reveal = this.flowFlux[actor.index]! > 0 ? 1 : 0;
  }

  private count(i: number): void {
    const t = this.transfers[i]!;
    const flow = this.flowOf[i]!;
    const { from, to } = this.snapshot.structure.flows[flow]!;
    this.starFlux[from]! += t.flux;
    this.starFlux[to]! += t.flux;
    this.starLast[from] = t.time;
    this.starLast[to] = t.time;
    this.flowFlux[flow]! += t.flux;
    this.value += t.value;
  }

  /** Points every star and flow at what it was at this moment. */
  private pose(): void {
    const { scene, snapshot } = this;
    const now: Span = { from: this.span.from, to: Math.max(this.pace.timeAt(this.progress), this.span.from + 1) };
    for (const actor of scene.stars.values()) {
      if (actor.index < 0) continue;
      const centre = actor.id === snapshot.focus;
      const flux = this.starFlux[actor.index]!;
      actor.quiet = false;
      scene.aimStar(actor, flux, recency(this.starLast[actor.index]!, now), centre);
      if (flux === 0 && !centre) actor.goal.presence = 0;
    }
    for (const actor of scene.flows.values()) {
      if (actor.index < 0) continue;
      const flux = this.flowFlux[actor.index]!;
      actor.goal.width = flowWidth(flux, this.mostFlow);
      actor.goal.alpha = flux > 0 ? 0.62 : 0;
    }
    scene.settled = false;
  }

  /** Moves time on and draws the comets into `comets`. */
  update(dt: number, zoom: number, comets: Comets, still: boolean): void {
    comets.begin();
    if (this.playing && this.progress < 1) {
      this.progress = Math.min(1, this.progress + (dt * this.speed) / this.pace.seconds);
      const until = this.pace.playedBy(this.progress);
      const fresh = this.played < until;
      for (; this.played < until; this.played++) {
        this.count(this.played);
        this.launch(this.transfers[this.played]!, this.flowOf[this.played]!, still);
      }
      if (fresh) this.pose();
    }
    // Presence waits for the comet: a receiver lights up when the money arrives.
    this.announcements.length = 0;
    const arriving = new Set<number>();
    const pace = this.playing ? Math.max(1, this.speed ** 0.5) : 0;
    this.flying = this.flying.filter((f) => {
      f.elapsed += dt * pace;
      const t = Math.min(1, f.elapsed / f.seconds);
      const eased = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
      if (f.flow.reveal < 1) f.flow.reveal = Math.max(f.flow.reveal, eased);
      if (t >= 1) {
        f.flow.reveal = 1;
        // The centre takes most of the payments, so it answers each one more quietly.
        const answer = Math.min(1, 0.18 + f.size * 0.14) * (f.flow.to.id === this.snapshot.focus ? 0.4 : 1);
        f.flow.to.flash = Math.max(f.flow.to.flash, answer);
        this.landed(f.flow, f.transfer);
        return false;
      }
      if (f.flow.to.presence < 0.05 && f.flow.to.id !== this.snapshot.focus) arriving.add(f.flow.to.index);
      const span = Math.hypot(f.flow.to.x - f.flow.from.x, f.flow.to.y - f.flow.from.y) * zoom;
      comets.add(f.flow, eased, f.size, span);
      if (f.transfer.flux >= this.large) {
        this.announcements.push({ at: pointOnFlow(f.flow, eased), transfer: f.transfer, progress: eased });
      }
      return true;
    });
    for (const index of arriving) {
      const actor = this.scene.starRows.find((a) => a.index === index);
      if (actor) actor.presence = 0;
    }
    if (this.playing) this.scene.settled = false;
  }

  private launch(transfer: Transfer, index: number, still: boolean): void {
    const flow = this.flowActors[index];
    if (!flow) return;
    if (flow.from.presence < 0.05) flow.from.flash = 0.7;
    if (still || this.flying.length >= MOST_COMETS) {
      flow.reveal = 1;
      return;
    }
    const size = 2 + 3.4 * Math.min(1, transfer.flux / Math.max(this.mostFlow, 1e-9)) ** 0.34;
    this.flying.push({ flow, transfer, elapsed: 0, seconds: FLIGHT, size });
  }

  /** Hands the map back to the filter. */
  stop(): void {
    this.flying = [];
    this.scene.replaying = false;
    for (const actor of this.scene.flows.values()) actor.goal.reveal = 1;
    this.scene.aim();
  }
}
