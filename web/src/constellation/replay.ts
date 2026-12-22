/**
 * Plays the map's history. Transactions launch in order as comets from sender to receiver; the first one
 * between two stars draws their filament, and a star lights up when it first takes part.
 *
 * Of many ties only the sum is known, with the dates of the first and the last transaction. Such a tie forms on
 * the first date, as a thin line without a comet, and takes its full width on the last, when all of it had moved.
 */

import type { Point } from "./layout";
import type { Transfer } from "./ledger";
import { flowWidth, recency, sizeAt } from "./look";
import { type Comets, type FlowActor, pointOnFlow, type Scene } from "./scene";
import { largestFlow, type Snapshot } from "./session";
import { LUMP } from "./structure";
import { type Happening, Pace, type Span } from "./timeline";

/** Seconds a comet takes at normal speed. */
const FLIGHT = 0.95;
const MOST_COMETS = 140;

/** A transaction, or the first or last day of a tie that is only known as a sum. */
interface Event extends Happening {
  transfer: Transfer | null;
  /** flow index, for a transaction */
  flow: number;
  /** strand index, for the others */
  strand: number;
  /** the sum has moved by now */
  settles: boolean;
}

interface Flying {
  flow: FlowActor;
  /** null for a tie that forms without anyone knowing how much moved */
  transfer: Transfer | null;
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
  private readonly landed: (at: FlowActor, transfer: Transfer) => void;
  private flying: Flying[] = [];
  private readonly arriving = new Set<number>();
  private played = 0;
  private transfers = 0;
  private value = 0n;

  constructor(scene: Scene, snapshot: Snapshot, onLand: (at: FlowActor, transfer: Transfer) => void) {
    this.scene = scene;
    this.snapshot = snapshot;
    this.landed = onLand;
    const { structure, weights, filter, span, whole } = snapshot;
    const sizes: number[] = [];
    structure.transfers.forEach((transfer, i) => {
      if (!weights.passes[i]) return;
      const { time, txid: beat } = transfer;
      this.events.push({ time, beat, transfer, flow: structure.flowOf[i]!, strand: -1, settles: false });
      sizes.push(transfer.flux);
    });
    structure.strands.forEach(({ tie: { lump } }, strand) => {
      // Of a sum that lies partly outside the time window nobody knows what moved inside.
      if (!lump || weights.lumps[strand] !== LUMP.in) return;
      const event = { transfer: null, flow: -1, strand };
      this.events.push({ ...event, time: lump.first, beat: `${strand}+`, settles: false });
      this.events.push({ ...event, time: lump.last, beat: `${strand}-`, settles: true });
    });
    this.events.sort((x, y) => x.time - y.time);
    const from = this.events[0]?.time ?? 0;
    const to = this.events.at(-1)?.time ?? 1;
    this.pace = new Pace(this.events, filter.window ?? span ?? { from, to: Math.max(to, from + 1) });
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

  private count({ transfer, flow, strand, settles, time }: Event): void {
    if (transfer) {
      this.move(flow, transfer.flux, time);
      this.value += transfer.value;
      this.transfers++;
      return;
    }
    const { tie, paid, back } = this.snapshot.structure.strands[strand]!;
    const lump = tie.lump!;
    if (paid >= 0 && lump.paid > 0n) this.move(paid, settles ? Number(lump.paid) / 1e8 : 0, time);
    if (back >= 0 && lump.back > 0n) this.move(back, settles ? Number(lump.back) / 1e8 : 0, time);
    if (!settles) return;
    this.value += lump.paid + lump.back;
    this.transfers += lump.count;
  }

  private move(flow: number, flux: number, time: number): void {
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
  private fly({ flow, transfer, elapsed, seconds, size }: Flying, zoom: number, comets: Comets): boolean {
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
      if (transfer) this.landed(flow, transfer);
      return false;
    }
    if (to.presence < 0.05 && to.id !== centre) this.arriving.add(to.index);
    if (transfer) {
      comets.add(flow, eased, size, Math.hypot(to.x - from.x, to.y - from.y) * zoom);
      if (transfer.flux >= this.large) {
        this.announcements.push({ at: pointOnFlow(flow, eased), transfer, progress: eased });
      }
    }
    return true;
  }

  private launch({ transfer, flow, strand, settles }: Event, still: boolean): void {
    if (transfer) {
      const size = 2 + 3.4 * Math.min(1, transfer.flux / Math.max(this.mostFlow, 1e-9)) ** 0.34;
      this.send(flow, transfer, size, still);
      return;
    }
    if (settles) return;
    const { paid, back } = this.snapshot.structure.strands[strand]!;
    for (const at of [paid, back]) if (at >= 0 && !this.formed[at]) this.send(at, null, 0, still);
  }

  private send(index: number, transfer: Transfer | null, size: number, still: boolean): void {
    const flow = this.flowActors[index];
    if (!flow) return;
    if (flow.from.presence < 0.05) flow.from.flash = 0.7;
    if (still || (transfer && this.flying.length >= MOST_COMETS)) {
      flow.reveal = 1;
      return;
    }
    this.flying.push({ flow, transfer, elapsed: 0, seconds: FLIGHT, size });
  }

  /** Hands the map back to the filter. */
  stop(): void {
    this.flying = [];
    this.scene.replaying = false;
    this.scene.aim();
  }
}
