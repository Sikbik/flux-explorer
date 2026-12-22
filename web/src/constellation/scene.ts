/**
 * What is on screen right now. Every star and flow eases towards what the latest snapshot (or the
 * replay) says it should be, so nothing pops: stars bloom out of the star they came from, filters
 * fade, and sizes grow. The result is written into the tables the renderer reads.
 */
import { FLOW_FLOATS, SPARK_FLOATS, STAR_FLOATS } from "./gl/renderer";
import { hash01, type Point } from "./layout";
import { type Fleet, fleetSize, flowWidth, footprint, MOONS_PER_ORBIT, orbitRadii, recency, starRadius } from "./look";
import { mix, type Palette, type Rgb } from "./palette";
import { largest, type Selection, type Snapshot } from "./session";
import type { Star, StarKind } from "./structure";

const SHAPE: Record<StarKind, number> = { address: 0, fold: 1, protocol: 2, shielded: 3 };
/** Map units per second money travels along a flow. */
const STREAM_SPEED = 34;

const outExpo = (t: number) => (t >= 1 ? 1 : 1 - 2 ** (-9 * t));
/** Arrives with a hint of overshoot. */
const outBack = (t: number) => 1 + 2.1 * (t - 1) ** 3 + 1.1 * (t - 1) ** 2;

export interface StarActor {
  id: string;
  kind: StarKind;
  /** index in the current structure; -1 while fading out */
  index: number;
  /** row in the star table, which is also the drawing order */
  row: number;
  star: Star;
  x: number;
  y: number;
  from: Point;
  to: Point;
  /** seconds since its flight began; negative while it waits its turn */
  flown: number;
  flight: number;
  radius: number;
  presence: number;
  light: number;
  tint: Rgb;
  filled: number;
  rays: number;
  emphasis: number;
  dim: number;
  flash: number;
  goal: { radius: number; presence: number; light: number; tint: Rgb; filled: number; rays: number };
  fleet: Fleet | undefined;
  /** its history is being read */
  charging: boolean;
  /** 0..1, how much of it passes the filter: tiny and faint when nothing does */
  quiet: boolean;
}

export interface FlowActor {
  key: string;
  index: number;
  row: number;
  from: StarActor;
  to: StarActor;
  width: number;
  alpha: number;
  tint: Rgb;
  reveal: number;
  emphasis: number;
  phase: number;
  bend: number;
  seed: number;
  goal: { width: number; alpha: number; tint: Rgb; reveal: number };
}

/** What the pointer or the keyboard is on. */
export type Target = Selection;

export const same = (a: Target | null, b: Target | null) =>
  a === b ||
  (a !== null &&
    b !== null &&
    (a.type === "star" ? b.type === "star" && a.id === b.id : b.type === "link" && a.a === b.a && a.b === b.b));

export class Scene {
  readonly stars = new Map<string, StarActor>();
  readonly flows = new Map<string, FlowActor>();
  /** in table order */
  starRows: StarActor[] = [];
  flowRows: FlowActor[] = [];
  starTable = new Float32Array(STAR_FLOATS * 64);
  flowTable = new Float32Array(FLOW_FLOATS * 64);
  still = false;
  /** nothing is changing, so there is no need to draw again */
  settled = false;
  hover: Target | null = null;
  /** while the replay runs it decides sizes and presence, not the filter */
  replaying = false;
  snapshot: Snapshot | null = null;
  onRows: ((moons: Float32Array, moonCount: number, streams: Float32Array, streamCount: number) => void) | null = null;

  private readonly palette: Palette;
  private most = 1;
  private mostFlow = 1;

  constructor(palette: Palette) {
    this.palette = palette;
  }

  get focus(): StarActor | undefined {
    return this.snapshot ? this.stars.get(this.snapshot.focus) : undefined;
  }

  /** The star whose point of view the colours take: the selected one, or the centre. */
  static reference(snapshot: Snapshot): string {
    const { selection, focus } = snapshot;
    if (!selection) return focus;
    return selection.type === "star" ? selection.id : selection.a;
  }

  /** Takes over a new snapshot. Returns the stars that were not on the map before. */
  apply(snapshot: Snapshot): StarActor[] {
    const before = this.snapshot;
    this.snapshot = snapshot;
    this.settled = false;
    this.most = largest(snapshot.whole);
    this.mostFlow = snapshot.whole.flows.reduce((most, flow) => Math.max(most, flow.flux), 0);
    const arrivals: StarActor[] = [];
    if (before?.structure !== snapshot.structure) this.rebuild(before, snapshot, arrivals);
    for (const actor of this.stars.values()) {
      actor.charging = snapshot.expansions.get(actor.id)?.state === "loading";
      // The node registry often arrives after the map, and gives some stars their moons.
      actor.fleet = snapshot.fleets.get(actor.id);
      if (actor.index >= 0) this.settle(actor, snapshot.places.get(actor.id));
    }
    if (!this.replaying) this.aim();
    if (before?.structure !== snapshot.structure || before.fleets !== snapshot.fleets) this.layRows();
    return arrivals;
  }

  setHover(target: Target | null): boolean {
    if (same(this.hover, target)) return false;
    this.hover = target;
    this.settled = false;
    return true;
  }

  /** Sends a star to its place, when that is somewhere new. */
  private settle(actor: StarActor, place: Point | undefined): void {
    if (!place || Math.hypot(actor.to.x - place.x, actor.to.y - place.y) <= 0.5) return;
    actor.from = { x: actor.x, y: actor.y };
    actor.to = place;
    actor.flown = 0;
    actor.flight = 0.95;
  }

  private rebuild(before: Snapshot | null, snapshot: Snapshot, arrivals: StarActor[]): void {
    const { structure, places } = snapshot;
    // New stars come out of the star they belong to, or out of the fold they were in, one after another.
    let order = 0;
    structure.stars.forEach((star, index) => {
      const place = places.get(star.id) ?? { x: 0, y: 0 };
      let actor = this.stars.get(star.id);
      if (!actor || actor.index < 0) {
        const fold = before?.structure.foldOf.get(star.id);
        const origin = this.stars.get(fold ?? star.home ?? "") ?? this.stars.get(star.home ?? "");
        const from = origin ? { x: origin.x, y: origin.y } : place;
        actor = {
          id: star.id,
          kind: star.kind,
          index,
          row: 0,
          star,
          x: from.x,
          y: from.y,
          from,
          to: place,
          flown: origin ? -Math.min(0.9, order++ * 0.022) : 0,
          flight: 1.05 + hash01(star.id, 5) * 0.25,
          radius: 0.5,
          presence: 0,
          light: 0.2,
          tint: this.palette.blue300,
          filled: 0,
          rays: 0,
          emphasis: 0,
          dim: 0,
          flash: origin ? 0 : 1,
          goal: { radius: 5, presence: 1, light: 1, tint: this.palette.blue300, filled: 0, rays: 0 },
          fleet: undefined,
          charging: false,
          quiet: false,
        };
        this.stars.set(star.id, actor);
        arrivals.push(actor);
      }
      actor.index = index;
      actor.star = star;
    });
    // Stars that are gone fold back into where their addresses went.
    for (const actor of this.stars.values()) {
      if (structure.indexOf.has(actor.id)) continue;
      if (actor.index >= 0) {
        const into = this.stars.get(structure.foldOf.get(actor.id) ?? "") ?? this.stars.get(actor.star.home ?? "");
        if (into) {
          actor.from = { x: actor.x, y: actor.y };
          actor.to = { x: into.to.x, y: into.to.y };
          actor.flown = 0;
          actor.flight = 0.6;
        }
      }
      actor.index = -1;
      actor.goal.presence = 0;
    }

    const live = new Set<string>();
    structure.flows.forEach((flow, index) => {
      const from = this.stars.get(structure.stars[flow.from]!.id)!;
      const to = this.stars.get(structure.stars[flow.to]!.id)!;
      const key = `${from.id}>${to.id}`;
      live.add(key);
      let actor = this.flows.get(key);
      if (!actor) {
        const seed = hash01(key);
        actor = {
          key,
          index,
          row: 0,
          from,
          to,
          width: 0.4,
          alpha: 0,
          tint: this.palette.blue500,
          reveal: this.still ? 1 : 0.02,
          emphasis: 0,
          phase: seed * 10,
          bend: 0.09 + 0.07 * hash01(key, 9),
          seed,
          goal: { width: 1, alpha: 1, tint: this.palette.blue500, reveal: 1 },
        };
        this.flows.set(key, actor);
      }
      actor.index = index;
      actor.from = from;
      actor.to = to;
    });
    for (const actor of this.flows.values()) {
      if (live.has(actor.key)) continue;
      actor.index = -1;
      actor.goal.alpha = 0;
    }
  }

  /** Sets every goal from the snapshot's filter and selection. */
  aim(): void {
    const { snapshot, palette } = this;
    if (!snapshot) return;
    const { weights, focus, span } = snapshot;
    this.settled = false;
    const reference = Scene.reference(snapshot);
    for (const actor of this.stars.values()) {
      if (actor.index < 0) continue;
      const weight = weights.stars[actor.index]!;
      const centre = actor.id === focus;
      actor.quiet = weight.count === 0 && !centre;
      this.aimStar(actor, weight.flux, recency(weight.last, span), centre);
    }
    for (const actor of this.flows.values()) {
      if (actor.index < 0) continue;
      const weight = weights.flows[actor.index]!;
      const fresh = recency(weight.last, span);
      const { goal } = actor;
      goal.width = flowWidth(weight.flux, this.mostFlow);
      goal.reveal = 1;
      const mine = actor.from.id === reference || actor.to.id === reference;
      goal.tint = mine ? (actor.to.id === reference ? palette.received : palette.sent) : NEUTRAL(palette);
      goal.alpha = weight.count === 0 ? 0 : mine ? 0.6 + 0.4 * fresh : 0.3 + 0.3 * fresh;
    }
  }

  /** The look of one star that has moved `flux`, with activity `fresh` (1 now, 0 at the start). */
  aimStar(actor: StarActor, flux: number, fresh: number, centre: boolean): void {
    const { palette } = this;
    const { goal, star, kind } = actor;
    goal.presence = 1;
    goal.radius = actor.quiet ? 2.1 : starRadius(star, flux, this.most);
    goal.light = actor.quiet ? 0.16 : centre ? 1 : 0.36 + 0.64 * fresh;
    goal.filled = centre ? 1 : star.hub ? 0.9 : 0;
    goal.rays = centre ? 1 : star.hub && !actor.quiet ? 0.42 : 0;
    goal.tint =
      kind === "shielded"
        ? palette.text3
        : kind === "protocol"
          ? palette.blue200
          : kind === "fold"
            ? palette.blue400
            : centre
              ? palette.blue200
              : star.hub
                ? palette.blue300
                : mix(palette.blue600, palette.blue400, 0.25 + fresh * 0.75);
  }

  /** Puts stars and flows in drawing order and rebuilds what points at their rows. */
  layRows(): void {
    const rank = (a: StarActor) =>
      a.index < 0 ? 0 : a.id === this.snapshot?.focus ? 4 : a.star.hub ? 3 : a.kind === "address" ? 1 : 2;
    this.starRows = [...this.stars.values()].sort((a, b) => rank(a) - rank(b) || a.radius - b.radius);
    this.starRows.forEach((actor, row) => {
      actor.row = row;
    });
    this.flowRows = [...this.flows.values()];
    this.flowRows.forEach((actor, row) => {
      actor.row = row;
    });
    if (this.starTable.length < this.starRows.length * STAR_FLOATS) {
      this.starTable = new Float32Array(Math.ceil(this.starRows.length * 1.5) * STAR_FLOATS);
    }
    if (this.flowTable.length < this.flowRows.length * FLOW_FLOATS) {
      this.flowTable = new Float32Array(Math.ceil(this.flowRows.length * 1.5) * FLOW_FLOATS);
    }
    const [moons, moonCount] = this.moons();
    const [streams, streamCount] = this.streams();
    this.onRows?.(moons, moonCount, streams, streamCount);
  }

  private moons(): [Float32Array, number] {
    const out: number[] = [];
    let count = 0;
    for (const actor of this.starRows) {
      const { fleet } = actor;
      if (!fleet || fleetSize(fleet) === 0) continue;
      const { squash, tilt } = orbitPlane(actor.id);
      orbitRadii(fleet, 0).forEach(({ tier, radius }, ring) => {
        const n = Math.min(MOONS_PER_ORBIT, fleet[tier]);
        const tint = this.palette[tier];
        const start = hash01(actor.id, 20 + ring) * Math.PI * 2;
        const speed = (ring % 2 ? -1 : 1) * (0.34 - ring * 0.07);
        for (let i = 0; i < n; i++) {
          out.push(actor.row, radius, start + (i / n) * Math.PI * 2, speed, ...tint, 2.15, squash, tilt);
          count++;
        }
      });
    }
    return [new Float32Array(out), count];
  }

  private streams(): [Float32Array, number] {
    const weights = this.snapshot?.whole;
    const out: number[] = [];
    let count = 0;
    for (const actor of this.flowRows) {
      const weight = actor.index >= 0 ? weights?.flows[actor.index] : undefined;
      if (!weight) continue;
      const span = Math.hypot(actor.to.to.x - actor.from.to.x, actor.to.to.y - actor.from.to.y);
      const n = Math.max(1, Math.min(9, Math.round(0.6 + Math.log2(1 + weight.count) * 0.8 + span / 170)));
      const size = 1.05 + 1.5 * (weight.flux / Math.max(this.mostFlow, 1e-9)) ** 0.4;
      for (let i = 0; i < n; i++) {
        const jitter = hash01(actor.key, 30 + i);
        out.push(actor.row, (i + jitter * 0.7) / n, size * (0.75 + 0.5 * jitter), 0.85, 0.86 + 0.28 * jitter, 2.6);
        count++;
      }
    }
    return [new Float32Array(out), count];
  }

  update(dt: number): void {
    const { still, snapshot } = this;
    const quick = still ? 1 : 1 - Math.exp(-dt * 9);
    const slow = still ? 1 : 1 - Math.exp(-dt * 5);
    const active = this.hover ?? snapshot?.selection ?? null;
    const strength = this.hover && !same(this.hover, snapshot?.selection ?? null) ? 0.62 : 1;
    const lit = active ? this.neighbours(active) : null;
    let restless = 0;
    let gone = false;
    const near = (now: number, goal: number, k: number) => {
      const next = now + (goal - now) * k;
      restless = Math.max(restless, Math.abs(goal - next));
      return next;
    };

    for (const a of this.stars.values()) {
      if (a.flown < a.flight) {
        a.flown = still ? a.flight : a.flown + dt;
        const t = Math.max(0, Math.min(1, a.flown / a.flight));
        const k = a.index < 0 ? outExpo(t) : a.flight > 1 ? outBack(t) : t * t * (3 - 2 * t);
        a.x = a.from.x + (a.to.x - a.from.x) * k;
        a.y = a.from.y + (a.to.y - a.from.y) * k;
        restless = 1;
      } else {
        a.x = a.to.x;
        a.y = a.to.y;
      }
      const waiting = a.flown < 0;
      a.presence = near(a.presence, waiting ? 0 : a.goal.presence, a.index < 0 ? quick : slow);
      a.radius = near(a.radius, a.goal.radius, slow);
      a.light = near(a.light, a.goal.light, slow);
      a.filled = near(a.filled, a.goal.filled, slow);
      a.rays = near(a.rays, a.goal.rays, slow);
      a.tint = mix(a.tint, a.goal.tint, slow);
      const on =
        active?.type === "star" ? a.id === active.id : active !== null && (a.id === active.a || a.id === active.b);
      a.emphasis = near(a.emphasis, on ? 1 : 0, quick);
      a.dim = near(a.dim, lit && !lit.has(a.id) ? strength : 0, quick);
      a.flash = still ? 0 : a.flash * Math.exp(-dt * 2.6);
      if (a.flash > 0.01) restless = 1;
      if (a.index < 0 && a.presence < 0.01) {
        this.stars.delete(a.id);
        gone = true;
      }
    }

    for (const f of this.flows.values()) {
      const on = active === null ? 0 : touches(f, active) ? 1 : 0;
      f.emphasis = near(f.emphasis, on * (active?.type === "link" ? 1 : 0.8), quick);
      f.width = near(f.width, f.goal.width, slow);
      const hush = active && !on ? 1 - 0.8 * strength : 1;
      f.alpha = near(f.alpha, f.goal.alpha * hush, quick);
      f.tint = mix(f.tint, f.goal.tint, slow);
      if (!this.replaying) f.reveal = near(f.reveal, f.goal.reveal, slow);
      const span = Math.hypot(f.to.x - f.from.x, f.to.y - f.from.y);
      if (!still) f.phase = (f.phase + (dt * STREAM_SPEED) / Math.max(40, span)) % 1000;
      if ((f.index < 0 && f.alpha < 0.01) || !this.stars.has(f.from.id) || !this.stars.has(f.to.id)) {
        this.flows.delete(f.key);
        gone = true;
      }
    }
    if (gone) this.layRows();
    this.settled = restless < 0.004;
    this.write();
  }

  /** The stars that stay bright while something is highlighted. */
  private neighbours(target: Target): Set<string> {
    if (target.type === "link") return new Set([target.a, target.b]);
    const lit = new Set([target.id]);
    for (const f of this.flows.values()) {
      if (f.goal.alpha <= 0) continue;
      if (f.from.id === target.id) lit.add(f.to.id);
      if (f.to.id === target.id) lit.add(f.from.id);
    }
    return lit;
  }

  private write(): void {
    const { starTable: s, flowTable: t } = this;
    this.starRows.forEach((a, i) => {
      const o = i * STAR_FLOATS;
      s[o] = a.x;
      s[o + 1] = a.y;
      s[o + 2] = a.radius;
      s[o + 3] = a.presence;
      s[o + 4] = a.tint[0];
      s[o + 5] = a.tint[1];
      s[o + 6] = a.tint[2];
      s[o + 7] = a.light;
      s[o + 8] = SHAPE[a.kind];
      s[o + 9] = a.emphasis;
      s[o + 10] = a.flash;
      s[o + 11] = a.dim;
      s[o + 12] = a.filled;
      s[o + 13] = a.rays;
      s[o + 14] = a.charging ? 1 : 0;
      s[o + 15] = 0;
    });
    this.flowRows.forEach((f, i) => {
      const o = i * FLOW_FLOATS;
      t[o] = f.from.row;
      t[o + 1] = f.to.row;
      t[o + 2] = f.bend;
      t[o + 3] = f.width;
      t[o + 4] = f.tint[0];
      t[o + 5] = f.tint[1];
      t[o + 6] = f.tint[2];
      t[o + 7] = f.alpha * Math.min(f.from.presence, f.to.presence);
      t[o + 8] = f.reveal;
      t[o + 9] = f.emphasis;
      t[o + 10] = f.phase;
      t[o + 11] = f.seed;
    });
  }

  /** The box around the stars worth looking at. */
  bounds(which: (actor: StarActor) => boolean = () => true) {
    let box: { minX: number; minY: number; maxX: number; maxY: number } | null = null;
    for (const a of this.stars.values()) {
      if (a.index < 0 || !which(a)) continue;
      const r = footprint(a.goal.radius, a.fleet) + 16;
      const edge = { minX: a.to.x - r - 14, maxX: a.to.x + r + 14, minY: a.to.y - r, maxY: a.to.y + r + 12 };
      box = box
        ? {
            minX: Math.min(box.minX, edge.minX),
            minY: Math.min(box.minY, edge.minY),
            maxX: Math.max(box.maxX, edge.maxX),
            maxY: Math.max(box.maxY, edge.maxY),
          }
        : edge;
    }
    return box;
  }
}

/** Flows that have nothing to do with the star in question. */
const NEUTRAL = (palette: Palette): Rgb => mix(palette.text3, palette.blue600, 0.3);

const touches = (f: FlowActor, target: Target) =>
  target.type === "star"
    ? f.from.id === target.id || f.to.id === target.id
    : (f.from.id === target.a && f.to.id === target.b) || (f.from.id === target.b && f.to.id === target.a);

/** Every fleet circles in its own plane. */
export function orbitPlane(id: string): { squash: number; tilt: number } {
  return { squash: 0.4 + 0.28 * hash01(id, 11), tilt: (hash01(id, 12) - 0.5) * 1.5 };
}

/** A point on a flow's curve in map units, the same curve the shader draws (without the rim gaps). */
export function pointOnFlow(f: FlowActor, t: number): Point {
  const dx = f.to.x - f.from.x;
  const dy = f.to.y - f.from.y;
  const cx = (f.from.x + f.to.x) / 2 + dy * f.bend;
  const cy = (f.from.y + f.to.y) / 2 - dx * f.bend;
  const u = 1 - t;
  return {
    x: u * u * f.from.x + 2 * u * t * cx + t * t * f.to.x,
    y: u * u * f.from.y + 2 * u * t * cy + t * t * f.to.y,
  };
}

/** Transactions in flight during the replay, as a bright head with a fading tail. */
export class Comets {
  table = new Float32Array(SPARK_FLOATS * 512);
  count = 0;

  begin(): void {
    this.count = 0;
  }

  add(flow: FlowActor, progress: number, size: number, spanPixels: number): void {
    const tail = 16;
    if ((this.count + tail) * SPARK_FLOATS > this.table.length) {
      const bigger = new Float32Array(this.table.length * 2);
      bigger.set(this.table);
      this.table = bigger;
    }
    // Close enough together that the tail reads as one stroke.
    const gap = Math.min(0.02, (1.15 * size) / Math.max(40, spanPixels));
    for (let i = 0; i < tail; i++) {
      const t = progress - i * gap;
      if (t < 0) break;
      const fade = 1 - i / tail;
      const thin = size * (0.3 + 0.7 * fade);
      this.table.set(
        [flow.row, t, thin, i === 0 ? 1 : 0.5 * fade ** 1.5, 1, i === 0 ? 1.6 : 2.6],
        this.count * SPARK_FLOATS,
      );
      this.count++;
    }
  }
}
