/**
 * What is on screen right now. Every star and flow eases towards what the latest snapshot (or the replay) says
 * it should be, so nothing pops: stars bloom out of the star they came from, filters fade, and sizes grow. The
 * result is written into the tables the renderer reads.
 *
 * A thousand stars and two thousand flows pass through here on every frame in which something changes, so the
 * loops work on plain numbers and make nothing new. Once everything rests, a frame does no work here at all: the
 * streams of money go on by themselves in the shaders.
 */
import { addressLabel } from "@/lib/labels";
import type { Box } from "./camera";
import { FLOW_FLOATS, ORBIT_FLOATS, SPARK_FLOATS, STAR_FLOATS } from "./gl/renderer";
import { hash01, onOrbit, type Point } from "./layout";
import {
  type Fleet,
  fleetSize,
  flowWidth,
  footprint,
  MOONS_PER_ORBIT,
  orbitRadii,
  recency,
  sizeAt,
  starRadius,
} from "./look";
import { mix, type Palette, type Rgb } from "./palette";
import { largest, largestFlow, type Selection, type Snapshot } from "./session";
import { type FlowRole, flowsBetween, type Star, type StarKind, trailOf } from "./structure";

const SHAPE: Record<StarKind, number> = { address: 0, fold: 1, protocol: 2, shielded: 3 };
/** Map units per second money travels along a flow. */
const STREAM_SPEED = 34;
/** How quickly stars take their places: the higher, the sooner. New ones take their time. */
const HASTE = 6.4;
const BLOOM = 4.6;
/** Seconds between the stars of one hop and those of the next, when both are new. */
const WAVE = 0.32;
/** A flow further out is fainter. */
const FADE = [1, 1, 0.86, 0.72, 0.6];
const fadeAt = (hop: number) => FADE[Math.min(hop, FADE.length - 1)]!;
/** Up to this many cross ties of a star are drawn as they are. In a larger crowd each one is fainter. */
const FEW = 8;

type MoonOrbit = ReturnType<typeof orbitRadii>[number];
const NO_MOONS: readonly MoonOrbit[] = [];

interface StarLook {
  radius: number;
  presence: number;
  light: number;
  filled: number;
  rays: number;
  emphasis: number;
  dim: number;
  red: number;
  green: number;
  blue: number;
}

export interface StarActor extends StarLook {
  id: string;
  kind: StarKind;
  /** index in the current structure; -1 while fading out */
  index: number;
  /** row in the star table, which is also the drawing order */
  row: number;
  star: Star;
  /** scale of its hop */
  size: number;
  x: number;
  y: number;
  /** map units per second */
  vx: number;
  vy: number;
  haste: number;
  /** seconds until it sets off, and the star it comes out of */
  wait: number;
  origin: StarActor | null;
  /** where it belongs */
  to: Point;
  flash: number;
  goal: StarLook;
  fleet: Fleet | undefined;
  /** its history is being read */
  charging: boolean;
  /** nothing of it passes the filter: tiny and faint */
  quiet: boolean;
  /** an address with a known role */
  landmark: boolean;
  /** the plane its moons circle in, and the radius of each of their orbits */
  squash: number;
  tilt: number;
  moons: readonly MoonOrbit[];
}

interface FlowLook {
  width: number;
  alpha: number;
  reveal: number;
  emphasis: number;
  bend: number;
  /** 1, less while something else is highlighted */
  hush: number;
  red: number;
  green: number;
  blue: number;
}

export interface FlowActor extends FlowLook {
  key: string;
  index: number;
  row: number;
  from: StarActor;
  to: StarActor;
  role: FlowRole;
  /** of its end further out */
  hop: number;
  /** how far its stream has come, and by how much per second it goes on */
  phase: number;
  rate: number;
  seed: number;
  goal: FlowLook;
}

interface OrbitLook {
  radius: number;
  light: number;
  /** the angles it covers */
  from: number;
  to: number;
}

/** One half of an orbit: that of the payers (-1) or of the payees (1). */
export interface OrbitActor extends OrbitLook {
  hop: number;
  half: -1 | 1;
  /** how much of it has been drawn, from its middle to both ends */
  sweep: number;
  goal: OrbitLook;
  /** the other half is there too, so the two make a full circle */
  whole: boolean;
}

/** What the pointer or the keyboard is on. */
export type Target = Selection;

export const same = (a: Target | null, b: Target | null) =>
  a === b ||
  (a !== null &&
    b !== null &&
    (a.type === "star" ? b.type === "star" && a.id === b.id : b.type === "link" && a.a === b.a && a.b === b.b));

/** Between these, nobody can see the difference. */
const CLOSE = 0.004;
const HALF_CIRCLE = { from: -Math.PI / 2, to: Math.PI / 2 };
/** Pixels an orbit leaves free around its name, to each side. */
const NAME_GAP = 27;
/** Degrees between the ticks of an orbit, by hop. */
const TICKS = [5, 5, 3, 2.5, 2];

export class Scene {
  readonly stars = new Map<string, StarActor>();
  readonly flows = new Map<string, FlowActor>();
  /** in table order */
  starRows: StarActor[] = [];
  flowRows: FlowActor[] = [];
  /** stars that have something around them: moons, a mark, a history being read */
  ringed: StarActor[] = [];
  orbits: OrbitActor[] = [];
  /** the middle of the orbits, and how much longer than wide they are */
  middle: Point = { x: 0, y: 0 };
  stretch: Point = { x: 1, y: 1 };
  starTable = new Float32Array(STAR_FLOATS * 64);
  flowTable = new Float32Array(FLOW_FLOATS * 64);
  orbitTable = new Float32Array(ORBIT_FLOATS * 16);
  orbitCount = 0;
  /** counts every change of the tables, so they are only sent on when there is one */
  version = 0;
  still = false;
  /** nothing is changing, so there is nothing to work out */
  settled = false;
  hover: Target | null = null;
  /** while the replay runs it decides sizes and presence, not the filter */
  replaying = false;
  snapshot: Snapshot | null = null;
  onRows: ((moons: Float32Array, moonCount: number, streams: Float32Array, streamCount: number) => void) | null = null;

  private readonly palette: Palette;
  /** flows that have nothing to do with the star in question */
  private readonly neutral: Rgb;
  private most = 1;
  private mostFlow = 1;
  /** how many cross ties each star has, by index */
  private crowds = new Uint16Array();
  /** seconds, and when the tables were last written: streams go on from there */
  private clock = 0;
  private written = 0;

  constructor(palette: Palette) {
    this.palette = palette;
    this.neutral = mix(palette.text3, palette.blue600, 0.3);
  }

  get focus(): StarActor | undefined {
    return this.snapshot ? this.stars.get(this.snapshot.focus) : undefined;
  }

  /** Seconds the streams have run since their places were written down. */
  get since(): number {
    return this.still ? 0 : this.clock - this.written;
  }

  /** The star whose point of view the colours take: the selected one, or the centre. */
  static reference(snapshot: Snapshot): string {
    const { selection, focus } = snapshot;
    if (!selection) return focus;
    return selection.type === "star" ? selection.id : selection.a;
  }

  /** Something has a new goal. */
  stir(): void {
    this.settled = false;
  }

  /** Takes over a new snapshot. Returns the stars that were not on the map before. */
  apply(snapshot: Snapshot): StarActor[] {
    const before = this.snapshot;
    this.snapshot = snapshot;
    this.stir();
    const arrivals: StarActor[] = [];
    const rebuilt = before?.structure !== snapshot.structure;
    if (rebuilt) {
      this.most = largest(snapshot.structure, snapshot.whole);
      this.mostFlow = largestFlow(snapshot.structure, snapshot.whole);
      this.crowds = new Uint16Array(snapshot.structure.stars.length);
      for (const { from, to, role } of snapshot.structure.flows) {
        if (role !== "cross") continue;
        this.crowds[from]!++;
        this.crowds[to]!++;
      }
      this.rebuild(before, snapshot, arrivals);
    }
    for (const actor of this.stars.values()) {
      actor.charging = snapshot.expansions.get(actor.id)?.state === "loading";
      // The node registry often arrives after the map, and gives some stars their moons.
      const fleet = snapshot.fleets.get(actor.id);
      if (fleet !== actor.fleet || rebuilt) actor.moons = fleet ? orbitRadii(fleet, 0, actor.size) : NO_MOONS;
      actor.fleet = fleet;
      if (actor.index >= 0) this.settle(actor, snapshot.layout.places.get(actor.id));
    }
    if (rebuilt || before?.layout !== snapshot.layout) {
      this.bend(snapshot);
      this.rule(snapshot, before === null, before !== null && before.layout.axis !== snapshot.layout.axis);
    }
    if (!this.replaying) this.aim();
    this.highlight();
    if (rebuilt || before?.fleets !== snapshot.fleets) this.layRows();
    else this.findRinged();
    return arrivals;
  }

  setHover(target: Target | null): boolean {
    if (same(this.hover, target)) return false;
    this.hover = target;
    this.highlight();
    return true;
  }

  /** Sends a star to its place, when that is somewhere new. On its way there it can be sent elsewhere. */
  private settle(actor: StarActor, place: Point | undefined): void {
    if (!place || (Math.abs(actor.to.x - place.x) < 0.5 && Math.abs(actor.to.y - place.y) < 0.5)) return;
    actor.to = place;
    if (actor.wait <= 0) actor.haste = HASTE;
  }

  private rebuild(before: Snapshot | null, snapshot: Snapshot, arrivals: StarActor[]): void {
    const { structure, layout } = snapshot;
    // New stars come out of the star they belong to, or out of the fold they were in: hop by hop, as the money
    // went, and within a hop one after another.
    let first: number | null = null;
    const queue: number[] = [];
    structure.stars.forEach((star, index) => {
      const place = layout.places.get(star.id) ?? { x: 0, y: 0 };
      let actor = this.stars.get(star.id);
      if (!actor || actor.index < 0) {
        const fold = before?.structure.foldOf.get(star.id);
        const origin = this.stars.get(fold ?? star.home ?? "") ?? this.stars.get(star.home ?? "");
        let wait = 0;
        if (origin) {
          first ??= star.hop;
          const before = queue[star.hop] ?? 0;
          queue[star.hop] = before + 1;
          wait = Math.max(0, star.hop - first) * WAVE + Math.min(WAVE, before * 0.012);
        }
        actor = this.newStar(star, index, place, origin, wait);
        this.stars.set(star.id, actor);
        arrivals.push(actor);
      }
      actor.index = index;
      actor.star = star;
      actor.size = sizeAt(star.hop);
    });
    // Stars that are gone fold back into where their addresses went.
    for (const actor of this.stars.values()) {
      if (structure.indexOf.has(actor.id)) continue;
      if (actor.index >= 0) {
        const into = this.stars.get(structure.foldOf.get(actor.id) ?? "") ?? this.stars.get(actor.star.home ?? "");
        if (into) actor.to = into.to;
        actor.wait = 0;
        actor.haste = HASTE;
      }
      actor.index = -1;
      actor.goal.presence = 0;
    }

    const live = new Set<string>();
    structure.flows.forEach(({ from, to, role }, index) => {
      const a = this.stars.get(structure.stars[from]!.id)!;
      const b = this.stars.get(structure.stars[to]!.id)!;
      const key = `${a.id}>${b.id}`;
      live.add(key);
      let actor = this.flows.get(key);
      if (!actor) {
        actor = this.newFlow(key, a, b);
        this.flows.set(key, actor);
      }
      actor.index = index;
      actor.from = a;
      actor.to = b;
      actor.role = role;
      actor.hop = Math.max(a.star.hop, b.star.hop);
    });
    for (const actor of this.flows.values()) {
      if (live.has(actor.key)) continue;
      actor.index = -1;
      actor.goal.alpha = 0;
    }
  }

  private newStar(star: Star, index: number, place: Point, origin: StarActor | undefined, wait: number): StarActor {
    const [red, green, blue] = this.palette.blue300;
    const look = { filled: 0, rays: 0, emphasis: 0, dim: 0, red, green, blue };
    return {
      ...look,
      id: star.id,
      kind: star.kind,
      index,
      row: 0,
      star,
      size: 1,
      x: origin?.x ?? place.x,
      y: origin?.y ?? place.y,
      vx: 0,
      vy: 0,
      haste: BLOOM * (0.88 + 0.24 * hash01(star.id, 5)),
      wait,
      origin: origin ?? null,
      to: place,
      radius: 0.5,
      presence: 0,
      light: 0.2,
      flash: origin ? 0 : 1,
      goal: { ...look, radius: 5, presence: 1, light: 1 },
      fleet: undefined,
      charging: false,
      quiet: false,
      landmark: addressLabel(star.id) !== null,
      // Every fleet circles in its own plane.
      squash: 0.4 + 0.28 * hash01(star.id, 11),
      tilt: (hash01(star.id, 12) - 0.5) * 1.5,
      moons: NO_MOONS,
    };
  }

  private newFlow(key: string, from: StarActor, to: StarActor): FlowActor {
    const [red, green, blue] = this.palette.blue500;
    const seed = hash01(key);
    const look = { emphasis: 0, bend: 0, hush: 1, red, green, blue };
    return {
      ...look,
      key,
      index: 0,
      row: 0,
      from,
      to,
      role: "trail",
      hop: 1,
      width: 0.4,
      alpha: 0,
      reveal: this.still ? 1 : 0.02,
      phase: seed * 10,
      rate: 0,
      seed,
      goal: { ...look, width: 1, alpha: 1, reveal: 1 },
    };
  }

  /**
   * Gives every flow its curve. Around the centre they all swirl the same way. Further out a flow leaves the
   * inner star straight outwards and then turns to its end, so a family spreads like a fan. Cross ties lean
   * towards the middle, out of the way of the families.
   */
  private bend({ layout }: Snapshot): void {
    const { middle } = layout;
    for (const flow of this.flows.values()) {
      if (flow.index < 0) continue;
      const a = flow.from.to;
      const b = flow.to.to;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const span = Math.hypot(dx, dy) || 1;
      const swirl = 0.07 + 0.05 * flow.seed;
      if (flow.hop <= 1 && flow.role !== "cross") {
        flow.goal.bend = swirl;
        continue;
      }
      let px: number;
      let py: number;
      if (flow.role === "cross") {
        px = middle.x + ((a.x + b.x) / 2 - middle.x) * 0.74;
        py = middle.y + ((a.y + b.y) / 2 - middle.y) * 0.74;
      } else {
        const inner = flow.from.star.hop < flow.to.star.hop ? a : b;
        const out = Math.hypot(inner.x - middle.x, inner.y - middle.y) || 1;
        px = inner.x + ((inner.x - middle.x) / out) * span * 0.5;
        py = inner.y + ((inner.y - middle.y) / out) * span * 0.5;
      }
      // The renderer takes the distance of the control point from the straight line, in lengths of it.
      const off = ((px - (a.x + b.x) / 2) * dy - (py - (a.y + b.y) / 2) * dx) / span / span;
      flow.goal.bend = Math.max(-0.34, Math.min(0.34, off)) + (flow.role === "back" ? 0.12 : 0);
    }
  }

  /** Draws the orbits the layout has, and takes back those it no longer has. */
  private rule({ layout }: Snapshot, first: boolean, turned: boolean): void {
    if (first) {
      this.middle = { ...layout.middle };
      this.stretch = { ...layout.stretch };
    }
    // An orbit that turns by a quarter is drawn anew.
    if (turned) this.orbits.length = 0;
    for (const orbit of this.orbits) orbit.goal.light = 0;
    for (const { hop, radius, arcs } of layout.orbits) {
      const whole = arcs[0] !== null && arcs[1] !== null;
      for (const half of [-1, 1] as const) {
        const arc = arcs[half < 0 ? 0 : 1];
        if (!arc) continue;
        const { from, to } = whole ? HALF_CIRCLE : arc;
        const goal = { radius, light: layout.orbits.length > 1 ? 1 : 0.7, from, to };
        const orbit = this.orbits.find((one) => one.hop === hop && one.half === half);
        if (orbit) Object.assign(orbit, { goal, whole });
        else this.orbits.push({ hop, half, ...goal, light: 0, sweep: 0, goal, whole });
      }
    }
  }

  /** Sets every goal from the snapshot's filter and selection. */
  aim(): void {
    const { snapshot, palette } = this;
    if (!snapshot) return;
    const { weights, span, structure } = snapshot;
    this.stir();
    const reference = Scene.reference(snapshot);
    // What went from the centre towards a chosen star was on its way to it, however many steps before.
    const trail = new Set<number>();
    trailOf(structure, reference).forEach((id, i, steps) => {
      if (i > 0) for (const at of flowsBetween(structure, steps[i - 1]!, id)) trail.add(at);
    });
    for (const actor of this.stars.values()) {
      if (actor.index < 0) continue;
      const weight = weights.stars[actor.index]!;
      actor.quiet = weight.count === 0 && !weight.open && actor.star.hop > 0;
      this.aimStar(actor, weight.flux, recency(weight.last, span));
    }
    for (const actor of this.flows.values()) {
      if (actor.index < 0) continue;
      const weight = weights.flows[actor.index]!;
      const { goal, role, hop } = actor;
      const fresh = recency(weight.last, span);
      const outward = actor.from.star.hop < actor.to.star.hop;
      const mine = actor.from.id === reference || actor.to.id === reference || trail.has(actor.index);
      const towards =
        actor.to.id === reference || (actor.from.id !== reference && (trail.has(actor.index) ? outward : !outward));
      const share = Math.min(1, weight.flux / Math.max(this.mostFlow, 1e-9)) ** 0.42;
      goal.width = flowWidth(weight.flux, this.mostFlow) * sizeAt(hop) * (role === "cross" ? 0.7 : 1);
      goal.reveal = 1;
      const tint = !mine && role !== "trail" ? this.neutral : towards ? palette.received : palette.sent;
      [goal.red, goal.green, goal.blue] = tint;
      goal.alpha = mine
        ? 0.6 + 0.4 * fresh
        : role === "trail"
          ? (0.46 + 0.3 * fresh) * fadeAt(hop)
          : role === "back"
            ? 0.14
            : (0.06 + 0.24 * share) *
              Math.min(1, FEW / Math.max(this.crowds[actor.from.index]!, this.crowds[actor.to.index]!));
      if (weight.count === 0) goal.alpha *= weight.open ? 0.45 : 0;
    }
  }

  /** The look of one star that has moved `flux`, with activity `fresh` (1 now, 0 at the start). */
  aimStar(actor: StarActor, flux: number, fresh: number): void {
    const { palette } = this;
    const { goal, star, kind, quiet } = actor;
    const centre = star.hop === 0;
    goal.presence = 1;
    goal.radius = quiet ? 2.1 : starRadius(star, flux, this.most);
    goal.light = quiet ? 0.16 : centre ? 1 : 0.36 + 0.64 * fresh;
    goal.filled = centre ? 1 : star.hub ? 0.9 : 0;
    goal.rays = centre ? 1 : star.hub && !quiet ? 0.42 : 0;
    if (kind === "address" && !centre && !star.hub) {
      const k = 0.25 + fresh * 0.75;
      const { blue600: from, blue400: to } = palette;
      goal.red = from[0] + (to[0] - from[0]) * k;
      goal.green = from[1] + (to[1] - from[1]) * k;
      goal.blue = from[2] + (to[2] - from[2]) * k;
      return;
    }
    [goal.red, goal.green, goal.blue] =
      kind === "shielded"
        ? palette.text3
        : kind === "protocol" || centre
          ? palette.blue200
          : kind === "fold"
            ? palette.blue400
            : palette.blue300;
  }

  /**
   * Lights what the pointer or the selection is on: the star, everyone it deals with, and its trail back to the
   * centre, which shines brightest. The rest steps back.
   */
  private highlight(): void {
    const { snapshot } = this;
    if (!snapshot) return;
    this.stir();
    const { structure, selection, weights } = snapshot;
    const { stars, flows, indexOf, starts, touching } = structure;
    const target = this.hover ?? selection;
    const strength = this.hover && !same(this.hover, selection) ? 0.62 : 1;
    // 1: deals with it, 2: on its trail, 3: the one itself
    const star = new Uint8Array(stars.length);
    const flow = new Uint8Array(flows.length);
    if (target) {
      const ends = target.type === "star" ? [target.id] : [target.a, target.b];
      if (target.type === "star") {
        const at = indexOf.get(target.id) ?? -1;
        for (let i = starts[at] ?? 0; i < (starts[at + 1] ?? 0); i++) {
          const one = touching[i]!;
          if (weights.flows[one]!.count === 0 && !weights.flows[one]!.open) continue;
          flow[one] = 1;
          star[flows[one]!.from] = 1;
          star[flows[one]!.to] = 1;
        }
      } else for (const at of flowsBetween(structure, target.a, target.b)) if (at >= 0) flow[at] = 2;
      // Of a pair, the trail of the one further out usually runs through the other.
      const outer = ends.reduce((x, y) => (hopOf(y) > hopOf(x) ? y : x));
      const trail = trailOf(structure, outer);
      trail.forEach((id, i) => {
        star[indexOf.get(id)!] = 2;
        if (i === 0) return;
        for (const at of flowsBetween(structure, trail[i - 1]!, id)) if (at >= 0) flow[at] = 2;
      });
      for (const id of ends) if (indexOf.has(id)) star[indexOf.get(id)!] = 3;
    }
    for (const actor of this.stars.values()) {
      const lit = actor.index < 0 ? 0 : star[actor.index]!;
      actor.goal.emphasis = lit === 3 ? 1 : lit === 2 ? 0.4 : 0;
      actor.goal.dim = target && lit === 0 ? strength : 0;
    }
    for (const actor of this.flows.values()) {
      const lit = actor.index < 0 ? 0 : flow[actor.index]!;
      actor.goal.emphasis = lit === 2 ? 1.5 : lit === 1 ? 0.75 : 0;
      actor.goal.hush = target && lit === 0 ? 1 - (actor.role === "trail" ? 0.8 : 0.9) * strength : 1;
    }

    function hopOf(id: string): number {
      return stars[indexOf.get(id) ?? -1]?.hop ?? -1;
    }
  }

  /** Puts stars and flows in drawing order and rebuilds what points at their rows. */
  layRows(): void {
    const rank = (a: StarActor) =>
      a.index < 0 ? 0 : a.star.hop === 0 ? 4 : a.star.hub ? 3 : a.kind === "address" ? 1 : 2;
    this.starRows = [...this.stars.values()].sort((a, b) => rank(a) - rank(b) || a.radius - b.radius);
    this.starRows.forEach((actor, row) => {
      actor.row = row;
    });
    // Cross ties lie underneath, trails on top.
    const level = (f: FlowActor) => (f.role === "cross" ? 0 : f.role === "back" ? 1 : 2);
    this.flowRows = [...this.flows.values()].sort((a, b) => level(a) - level(b) || b.hop - a.hop);
    this.flowRows.forEach((actor, row) => {
      actor.row = row;
    });
    if (this.starTable.length < this.starRows.length * STAR_FLOATS) {
      this.starTable = new Float32Array(Math.ceil(this.starRows.length * 1.5) * STAR_FLOATS);
    }
    if (this.flowTable.length < this.flowRows.length * FLOW_FLOATS) {
      this.flowTable = new Float32Array(Math.ceil(this.flowRows.length * 1.5) * FLOW_FLOATS);
    }
    this.findRinged();
    const [moons, moonCount] = this.moons();
    const [streams, streamCount] = this.streams();
    this.onRows?.(moons, moonCount, streams, streamCount);
    this.stir();
  }

  private findRinged(): void {
    this.ringed = this.starRows.filter(
      (a) => a.landmark || a.charging || a.star.busy || a.star.hop === 0 || fleetSize(a.fleet) > 0,
    );
  }

  private moons(): [Float32Array, number] {
    const out: number[] = [];
    let count = 0;
    for (const actor of this.starRows) {
      const { fleet, size, squash, tilt, moons } = actor;
      if (!fleet) continue;
      moons.forEach(({ tier, radius }, ring) => {
        const n = Math.min(MOONS_PER_ORBIT, fleet[tier]);
        const tint = this.palette[tier];
        const start = hash01(actor.id, 20 + ring) * Math.PI * 2;
        const speed = (ring % 2 ? -1 : 1) * (0.34 - ring * 0.07);
        for (let i = 0; i < n; i++) {
          out.push(actor.row, radius, start + (i / n) * Math.PI * 2, speed, ...tint, 2.15 * size, squash, tilt);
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
      // Only money on a trail streams. In the crowd further out one spark says enough.
      if (!weight || actor.role !== "trail") continue;
      const { from, to, seed, hop } = actor;
      const span = Math.hypot(to.to.x - from.to.x, to.to.y - from.to.y);
      const busy = Math.round(0.6 + Math.log2(1 + weight.count) * 0.8 + span / 170);
      const n = Math.max(1, Math.min(hop <= 1 ? 9 : hop === 2 ? 3 : 1, busy));
      const size = (1.05 + 1.5 * Math.min(1, weight.flux / Math.max(this.mostFlow, 1e-9)) ** 0.4) * sizeAt(hop);
      for (let i = 0; i < n; i++) {
        const jitter = (seed * 997 * (i + 1)) % 1;
        out.push(actor.row, (i + jitter * 0.7) / n, size * (0.75 + 0.5 * jitter), 0.85, 0.86 + 0.28 * jitter, 2.6);
        count++;
      }
    }
    return [new Float32Array(out), count];
  }

  update(dt: number): void {
    this.clock += dt;
    if (this.settled) return;
    const { still } = this;
    const quick = still ? 1 : 1 - Math.exp(-dt * 9);
    const slow = still ? 1 : 1 - Math.exp(-dt * 5);
    const cool = still ? 0 : Math.exp(-dt * 2.6);
    let restless = false;
    let gone = false;

    for (const a of this.starRows) {
      const { goal } = a;
      const waiting = a.wait > 0 && !still;
      if (waiting) {
        a.wait -= dt;
        // The star it comes out of may be on its way itself.
        a.x = a.origin?.x ?? a.x;
        a.y = a.origin?.y ?? a.y;
        if (a.wait <= 0) a.origin = null;
        restless = true;
      } else if (a.x !== a.to.x || a.y !== a.to.y) {
        if (still) {
          a.x = a.to.x;
          a.y = a.to.y;
        } else {
          // A spring that is just stiff enough not to swing, worked out exactly so that long frames do no harm.
          const w = a.haste;
          const fall = Math.exp(-w * dt);
          const dx = a.x - a.to.x;
          const dy = a.y - a.to.y;
          const px = (a.vx + w * dx) * dt;
          const py = (a.vy + w * dy) * dt;
          a.x = a.to.x + (dx + px) * fall;
          a.y = a.to.y + (dy + py) * fall;
          a.vx = (a.vx - w * px) * fall;
          a.vy = (a.vy - w * py) * fall;
          if (Math.abs(dx) + Math.abs(dy) < 0.04 && Math.abs(a.vx) + Math.abs(a.vy) < 0.4) {
            a.x = a.to.x;
            a.y = a.to.y;
            a.vx = 0;
            a.vy = 0;
          } else restless = true;
        }
      }
      const presence = waiting ? 0 : goal.presence;
      const seen = Math.abs(presence - a.presence);
      const changed =
        seen +
        Math.abs(goal.radius - a.radius) * 0.1 +
        Math.abs(goal.light - a.light) +
        Math.abs(goal.filled - a.filled) +
        Math.abs(goal.rays - a.rays) +
        Math.abs(goal.emphasis - a.emphasis) +
        Math.abs(goal.dim - a.dim) +
        Math.abs(goal.red - a.red) +
        Math.abs(goal.green - a.green) +
        Math.abs(goal.blue - a.blue);
      if (changed > 0) {
        // The last bit is not worth another frame.
        const end = changed < CLOSE;
        const s = end ? 1 : slow;
        const q = end ? 1 : quick;
        a.presence += (presence - a.presence) * (a.index < 0 ? q : s);
        a.radius += (goal.radius - a.radius) * s;
        a.light += (goal.light - a.light) * s;
        a.filled += (goal.filled - a.filled) * s;
        a.rays += (goal.rays - a.rays) * s;
        a.emphasis += (goal.emphasis - a.emphasis) * q;
        a.dim += (goal.dim - a.dim) * q;
        a.red += (goal.red - a.red) * s;
        a.green += (goal.green - a.green) * s;
        a.blue += (goal.blue - a.blue) * s;
        if (!end) restless = true;
      }
      if (a.flash > 0) {
        a.flash = a.flash < 0.01 ? 0 : a.flash * cool;
        restless = true;
      }
      if (a.index < 0 && a.presence < 0.01) {
        this.stars.delete(a.id);
        gone = true;
      }
    }

    for (const f of this.flowRows) {
      const { goal } = f;
      const alpha = goal.alpha * goal.hush;
      // While history plays, a flow is as far drawn as the money on it has come.
      const reveal = this.replaying ? f.reveal : goal.reveal;
      const changed =
        Math.abs(alpha - f.alpha) +
        Math.abs(goal.emphasis - f.emphasis) +
        Math.abs(goal.width - f.width) +
        Math.abs(goal.bend - f.bend) +
        Math.abs(reveal - f.reveal) +
        Math.abs(goal.red - f.red) +
        Math.abs(goal.green - f.green) +
        Math.abs(goal.blue - f.blue);
      if (changed > 0) {
        const end = changed < CLOSE;
        const s = end ? 1 : slow;
        const q = end ? 1 : quick;
        f.alpha += (alpha - f.alpha) * q;
        f.emphasis += (goal.emphasis - f.emphasis) * q;
        f.width += (goal.width - f.width) * s;
        f.bend += (goal.bend - f.bend) * s;
        f.reveal += (reveal - f.reveal) * s;
        f.red += (goal.red - f.red) * s;
        f.green += (goal.green - f.green) * s;
        f.blue += (goal.blue - f.blue) * s;
        if (!end) restless = true;
      }
      if (f.index < 0 && f.alpha < 0.01) {
        this.flows.delete(f.key);
        gone = true;
      }
    }
    if (this.ease(slow, dt)) restless = true;
    if (gone) {
      for (const f of this.flows.values()) {
        if (!this.stars.has(f.from.id) || !this.stars.has(f.to.id)) this.flows.delete(f.key);
      }
      this.layRows();
    }
    this.settled = !restless;
    this.write();
  }

  /** Moves the orbits along with their stars. Returns whether they still are on their way. */
  private ease(slow: number, dt: number): boolean {
    const { snapshot, middle, stretch, orbits, still } = this;
    if (!snapshot) return false;
    let far = 0;
    const near = (from: Point, to: Point, close: number) => {
      far = Math.max(far, (Math.abs(to.x - from.x) + Math.abs(to.y - from.y)) / close);
      from.x += (to.x - from.x) * slow;
      from.y += (to.y - from.y) * slow;
    };
    near(middle, snapshot.layout.middle, 0.1);
    near(stretch, snapshot.layout.stretch, 0.001);
    let kept = 0;
    for (const orbit of orbits) {
      const { goal } = orbit;
      const turn = Math.abs(goal.from - orbit.from) + Math.abs(goal.to - orbit.to);
      far = Math.max(far, Math.abs(goal.radius - orbit.radius) / 0.1, Math.abs(goal.light - orbit.light) / 0.004);
      far = Math.max(far, turn / 0.002);
      orbit.radius += (goal.radius - orbit.radius) * slow;
      orbit.light += (goal.light - orbit.light) * slow;
      orbit.from += (goal.from - orbit.from) * slow;
      orbit.to += (goal.to - orbit.to) * slow;
      if (orbit.sweep < 1) {
        orbit.sweep = still ? 1 : Math.min(1, orbit.sweep + dt / 0.9);
        far = 2;
      }
      if (goal.light > 0 || orbit.light > 0.01) orbits[kept++] = orbit;
    }
    orbits.length = kept;
    return far > 1;
  }

  private write(): void {
    const { starTable: s, flowTable: t, orbitTable: r, starRows, flowRows, middle, stretch } = this;
    const down = this.snapshot?.layout.axis === "y" ? 1 : 0;
    this.orbitCount = Math.min(this.orbits.length, Math.floor(r.length / ORBIT_FLOATS));
    for (let i = 0, o = 0; i < this.orbitCount; i++, o += ORBIT_FLOATS) {
      const { hop, half, radius, light, sweep, whole, from, to } = this.orbits[i]!;
      r[o] = middle.x;
      r[o + 1] = middle.y;
      r[o + 2] = radius;
      r[o + 3] = TICKS[Math.min(hop, TICKS.length - 1)]!;
      r[o + 4] = stretch.x;
      r[o + 5] = stretch.y;
      r[o + 6] = half;
      r[o + 7] = light * 0.34;
      r[o + 8] = ((to - from) / 2) * (1 - (1 - sweep) ** 3);
      r[o + 9] = whole ? NAME_GAP : 0;
      r[o + 10] = down;
      r[o + 11] = (from + to) / 2;
    }
    for (let i = 0, o = 0; i < starRows.length; i++, o += STAR_FLOATS) {
      const a = starRows[i]!;
      s[o] = a.x;
      s[o + 1] = a.y;
      s[o + 2] = a.radius;
      s[o + 3] = a.presence;
      s[o + 4] = a.red;
      s[o + 5] = a.green;
      s[o + 6] = a.blue;
      s[o + 7] = a.light;
      s[o + 8] = SHAPE[a.kind];
      s[o + 9] = a.emphasis;
      s[o + 10] = a.flash;
      s[o + 11] = a.dim;
      s[o + 12] = a.filled;
      s[o + 13] = a.rays;
      s[o + 14] = a.charging ? 1 : 0;
      s[o + 15] = 0;
    }
    const passed = this.since;
    this.written = this.clock;
    for (let i = 0, o = 0; i < flowRows.length; i++, o += FLOW_FLOATS) {
      const f = flowRows[i]!;
      const { from, to } = f;
      // Where the stream is now, and how fast it goes on from here on a flow of this length.
      f.phase = (f.phase + passed * f.rate) % 1000;
      f.rate = STREAM_SPEED / Math.max(40, Math.sqrt((to.x - from.x) ** 2 + (to.y - from.y) ** 2));
      t[o] = from.row;
      t[o + 1] = to.row;
      t[o + 2] = f.bend;
      t[o + 3] = f.width;
      t[o + 4] = f.red;
      t[o + 5] = f.green;
      t[o + 6] = f.blue;
      t[o + 7] = f.alpha * Math.min(from.presence, to.presence);
      t[o + 8] = f.reveal;
      t[o + 9] = f.emphasis;
      t[o + 10] = f.phase;
      t[o + 11] = f.rate;
    }
    this.version++;
  }

  /** The box around the stars worth looking at, with the orbits they are on if asked for. */
  bounds(which: (actor: StarActor) => boolean = () => true, orbits = false): Box | null {
    let box: Box | null = null;
    const include = (x: number, y: number, wide: number, high: number) => {
      box ??= { minX: x, minY: y, maxX: x, maxY: y };
      box.minX = Math.min(box.minX, x - wide);
      box.maxX = Math.max(box.maxX, x + wide);
      box.minY = Math.min(box.minY, y - high);
      box.maxY = Math.max(box.maxY, y + high);
    };
    for (const a of this.stars.values()) {
      if (a.index < 0 || !which(a)) continue;
      const r = footprint(a.goal.radius, a.fleet, a.size) + 20;
      include(a.to.x, a.to.y, r + 10, r);
    }
    if (orbits && box && this.snapshot) {
      for (const { half, goal } of this.orbits) {
        if (goal.light === 0) continue;
        for (const angle of [goal.from, Math.max(goal.from, Math.min(goal.to, 0)), goal.to]) {
          const { x, y } = onOrbit(this.snapshot.layout, half, angle, goal.radius);
          include(x, y, 14, 14);
        }
      }
    }
    return box;
  }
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
    const { table } = this;
    for (let i = 0; i < tail; i++) {
      const t = progress - i * gap;
      if (t < 0) break;
      const fade = 1 - i / tail;
      const o = this.count * SPARK_FLOATS;
      table[o] = flow.row;
      table[o + 1] = t;
      table[o + 2] = size * (0.3 + 0.7 * fade);
      table[o + 3] = i === 0 ? 1 : 0.5 * fade ** 1.5;
      table[o + 4] = 1;
      table[o + 5] = i === 0 ? 1.6 : 2.6;
      this.count++;
    }
  }
}
