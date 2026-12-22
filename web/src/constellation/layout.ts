/**
 * Where stars go. Places mean something: money runs left to right, so whoever pays a hub sits on its
 * left and whoever it pays sits on its right, and the longer ago they last dealt with it, the further
 * out they are. On tall screens the same map runs top to bottom.
 *
 * Nothing on the map ever jumps. New stars take free places around the hub they belong to, and only a
 * newly opened hub moves, outwards along its own line, to make room for them.
 */
import { forceCollide, forceSimulation, type SimulationNodeDatum } from "d3-force";

export interface Point {
  x: number;
  y: number;
}

/** The direction money runs on screen. */
export type Axis = "x" | "y";

export interface Body {
  id: string;
  /** radius it needs, including anything in orbit around it */
  r: number;
  /** the hub it is placed around */
  home: string | null;
  hub: boolean;
  /** 1 only pays its home, -1 only gets paid by it */
  balance: number;
  volume: number;
  /** time of its latest transfer */
  last: number;
  /** other hubs it deals with, which it leans towards */
  bridges: readonly string[];
  /** folds go on the outside, special stars at a bearing of their own (radians, clockwise from right) */
  fold?: boolean;
  bearing?: number;
  /** it needs more room than when it was placed */
  grown?: boolean;
}

const TAU = Math.PI * 2;
/** Distance between neighbours on a shell, and between shells. */
const SPACING = 58;
const SHELL_GAP = 52;
const FIRST_SHELL = 66;
/** Labels are wide, so places are further apart sideways. */
const STRETCH: Record<Axis, Point> = { x: { x: 1.28, y: 1 }, y: { x: 1.16, y: 1 } };
/** Room kept clear along the line between two hubs. */
const CORRIDOR = 30;
/** How far from a new star others may still have to make room. */
const NEARBY = 90;

/** A small stable number in 0..1 from an id, so the same map always looks the same. */
export function hash01(text: string, salt = 0): number {
  let h = 2166136261 ^ salt;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  h ^= h >>> 15;
  h = Math.imul(h, 2246822507);
  h ^= h >>> 13;
  return (h >>> 0) / 4294967296;
}

interface Seat {
  angle: number;
  radius: number;
  /** 0 on the innermost shell, 1 on the outermost */
  depth: number;
}

function segmentDistance(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const length2 = dx * dx + dy * dy || 1;
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / length2));
  return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy);
}

const shellRadius = (hubRadius: number, shell: number) => hubRadius + FIRST_SHELL + shell * SHELL_GAP;
const shellSeats = (radius: number) => Math.max(5, Math.floor((TAU * radius) / SPACING));

/** How far a hub's own stars reach when it has `count` of them. */
function reach(hubRadius: number, count: number): number {
  if (count <= 5) return shellRadius(hubRadius, 0);
  let seats = 0;
  for (let shell = 0; ; shell++) {
    const radius = shellRadius(hubRadius, shell);
    seats += shellSeats(radius) * 0.86;
    if (seats >= count * 1.15 && shell > 0) return radius;
  }
}

/** Finds a place for a newly opened hub: straight out from its home, unless something is in the way. */
function findSite(hub: Body, from: Point, home: Point, homeReach: number, own: number, others: Point[]): Point {
  const out = Math.atan2(from.y - home.y, from.x - home.x);
  const base = Math.max(Math.hypot(from.x - home.x, from.y - home.y), homeReach + own + 26);
  let best = from;
  let bestCost = Number.POSITIVE_INFINITY;
  for (const swing of [0, 0.18, -0.18, 0.36, -0.36, 0.58, -0.58, 0.85, -0.85, 1.2, -1.2, 1.6, -1.6]) {
    for (const stretch of [1, 1.12, 1.28, 1.5, 1.85, 2.3]) {
      const site = {
        x: home.x + Math.cos(out + swing) * base * stretch,
        y: home.y + Math.sin(out + swing) * base * stretch,
      };
      let cost = Math.abs(swing) * 0.7 + (stretch - 1) * 1.6;
      for (const p of others) {
        const overlap = own + hub.r + 18 - Math.hypot(p.x - site.x, p.y - site.y);
        if (overlap > 0) cost += (overlap / own) ** 2 * 5;
      }
      if (cost < bestCost) {
        bestCost = cost;
        best = site;
      }
    }
  }
  return best;
}

/** How badly a seat suits a star; lower is better. `age` is 0 for the most recent, 1 for the oldest. */
function misfit(star: Body, seat: Seat, age: number, lean: number | null): number {
  if (star.bearing !== undefined) return (1 - Math.cos(seat.angle - star.bearing)) * 2 + (1 - seat.depth);
  const left = -Math.cos(seat.angle);
  const strength = Math.abs(star.balance);
  const side = (strength * (1 - Math.sign(star.balance) * left)) / 2 + (1 - strength) * Math.abs(left) * 0.6;
  const depth = Math.abs(seat.depth - (star.fold ? 1 : age)) * (star.fold ? 1.2 : 0.42);
  const towards = lean === null ? 0 : (1 - Math.cos(seat.angle - lean)) * 0.9;
  return side + depth + towards;
}

interface Node extends SimulationNodeDatum {
  id: string;
  x: number;
  y: number;
  r: number;
  goal: Point;
  hold: number;
}

/** Nudges stars apart where they touch, while each stays as close as it can to its own place. */
function relax(nodes: Node[]): void {
  const hold = (alpha: number) => {
    for (const node of nodes) {
      node.vx = (node.vx ?? 0) + (node.goal.x - node.x) * node.hold * alpha;
      node.vy = (node.vy ?? 0) + (node.goal.y - node.y) * node.hold * alpha;
    }
  };
  const simulation = forceSimulation(nodes)
    .stop()
    .randomSource(() => 0.5)
    .alphaDecay(0.05)
    .velocityDecay(0.45)
    .force(
      "apart",
      forceCollide<Node>((node) => node.r)
        .strength(0.85)
        .iterations(2),
    )
    .force("hold", hold);
  simulation.tick(70);
}

/**
 * Places every star. `placed` holds the places stars already have; the result keeps them, give or take
 * a small nudge, and adds the new ones. The same input always gives the same map.
 */
export function arrange(
  bodies: readonly Body[],
  placed: ReadonlyMap<string, Point>,
  axis: Axis,
  /** widens the map further along the way money runs */
  widen = 1,
): Map<string, Point> {
  const stretch = { x: STRETCH[axis].x * widen, y: STRETCH[axis].y };
  // Work in a frame where money runs along x and places are evenly spaced in every direction.
  const inward = (p: Point): Point =>
    axis === "x" ? { x: p.x / stretch.x, y: p.y / stretch.y } : { x: p.y / stretch.x, y: p.x / stretch.y };
  const outward = (p: Point): Point =>
    axis === "x" ? { x: p.x * stretch.x, y: p.y * stretch.y } : { x: p.y * stretch.y, y: p.x * stretch.x };

  const byId = new Map(bodies.map((body) => [body.id, body]));
  const spot = new Map<string, Point>();
  for (const body of bodies) {
    const p = placed.get(body.id);
    if (p) spot.set(body.id, inward(p));
  }
  const fresh = new Set(bodies.filter((body) => !spot.has(body.id)).map((body) => body.id));
  const hubs = bodies.filter((body) => body.hub || body.home === null);
  const leavesOf = (hub: string) => bodies.filter((body) => !body.hub && body.home === hub);

  for (const hub of hubs) {
    const leaves = leavesOf(hub.id);
    const incoming = leaves.filter((leaf) => fresh.has(leaf.id));
    const parent = hub.home ?? hub.bridges.find((id) => spot.has(id)) ?? null;
    const home = parent === null ? undefined : spot.get(parent);
    const at = spot.get(hub.id);
    if (!at && !home) spot.set(hub.id, { x: 0, y: 0 });
    else if (home && incoming.length > 0 && (!at || incoming.length === leaves.length)) {
      const homeBody = byId.get(parent!)!;
      const own = reach(hub.r, leaves.length);
      const angle = hub.balance >= 0 ? Math.PI : 0;
      const from = at ?? { x: home.x + Math.cos(angle) * 80, y: home.y + Math.sin(angle) * 80 };
      const others = [...spot].filter(([id]) => id !== hub.id && id !== parent).map(([, p]) => p);
      const homeReach = reach(homeBody.r, leavesOf(parent!).filter((leaf) => spot.has(leaf.id)).length);
      spot.set(hub.id, findSite(hub, from, home, homeReach, own, others));
    } else if (!at) spot.set(hub.id, { x: home!.x + 120, y: home!.y });

    if (incoming.length > 0) seat(hub, incoming, leaves.length);
  }

  function seat(hub: Body, incoming: Body[], count: number) {
    const centre = spot.get(hub.id)!;
    const taken = [...spot]
      .filter(([id]) => id !== hub.id)
      .map(([id, p]) => ({ x: p.x, y: p.y, r: byId.get(id)?.r ?? 10 }));
    // Lines to other hubs stay clear of stars.
    const lines = hubs
      .filter((other) => other.id !== hub.id && spot.has(other.id))
      .filter((other) => other.home === hub.id || hub.home === other.id || hub.bridges.includes(other.id))
      .map((other) => spot.get(other.id)!);

    const seats: Seat[] = [];
    const wanted = Math.ceil(incoming.length * 1.18) + 2;
    let shells = 0;
    for (; shells < 40 && (seats.length < wanted || shells < 2); shells++) {
      const radius = shellRadius(hub.r, shells);
      const n = shellSeats(radius);
      const twist = hash01(hub.id, 7) * TAU + shells * 2.399963;
      for (let i = 0; i < n; i++) {
        const angle = twist + (i / n) * TAU;
        const p = { x: centre.x + Math.cos(angle) * radius, y: centre.y + Math.sin(angle) * radius };
        if (taken.some((t) => Math.hypot(t.x - p.x, t.y - p.y) < t.r + 34)) continue;
        if (lines.some((line) => segmentDistance(p, centre, line) < CORRIDOR)) continue;
        seats.push({ angle, radius, depth: shells });
      }
    }
    for (const s of seats) s.depth /= Math.max(1, shells - 1);

    const byAge = [...incoming].sort((a, b) => b.last - a.last || (a.id < b.id ? -1 : 1));
    const age = new Map(byAge.map((leaf, i) => [leaf.id, count > 1 ? i / Math.max(1, byAge.length - 1) : 0]));
    // Special stars choose first, then folds: they stand for the crowd on their side, so they get the far
    // middle of it. The rest go by strength.
    const order = [...incoming].sort(
      (a, b) =>
        Number(a.bearing === undefined) - Number(b.bearing === undefined) ||
        Number(b.fold ?? false) - Number(a.fold ?? false) ||
        b.volume - a.volume ||
        (a.id < b.id ? -1 : 1),
    );
    for (const leaf of order) {
      const pulls = leaf.bridges.map((id) => spot.get(id)).filter((p) => p !== undefined);
      const lean =
        pulls.length === 0
          ? null
          : Math.atan2(
              pulls.reduce((sum, p) => sum + p.y, 0) / pulls.length - centre.y,
              pulls.reduce((sum, p) => sum + p.x, 0) / pulls.length - centre.x,
            );
      let best = 0;
      let bestCost = Number.POSITIVE_INFINITY;
      seats.forEach((s, i) => {
        const cost = misfit(leaf, s, age.get(leaf.id)!, lean);
        if (cost < bestCost) {
          bestCost = cost;
          best = i;
        }
      });
      const [chosen] = seats.splice(best, 1);
      if (!chosen) continue;
      // A little irregularity, so shells do not read as rings.
      const radius = chosen.radius + (hash01(leaf.id, 1) - 0.5) * 22;
      const angle = chosen.angle + ((hash01(leaf.id, 2) - 0.5) * 16) / chosen.radius;
      spot.set(leaf.id, { x: centre.x + Math.cos(angle) * radius, y: centre.y + Math.sin(angle) * radius });
    }
  }

  // Only the neighbourhood of what is new can touch, so only that part is relaxed.
  const moved = bodies
    .filter((body) => fresh.has(body.id) || body.grown || strayed(body.id))
    .map((body) => spot.get(body.id)!);
  const nodes: Node[] = [];
  for (const body of bodies) {
    const p = spot.get(body.id);
    if (!p || !moved.some((m) => Math.abs(m.x - p.x) < NEARBY && Math.abs(m.y - p.y) < NEARBY)) continue;
    const node: Node = {
      id: body.id,
      x: p.x,
      y: p.y,
      r: body.r + 13,
      goal: { ...p },
      hold: fresh.has(body.id) ? 0.12 : 0.5,
    };
    if (body.hub || body.home === null) {
      node.fx = p.x;
      node.fy = p.y;
    }
    nodes.push(node);
  }
  if (nodes.length > 1) relax(nodes);
  for (const node of nodes) spot.set(node.id, node);
  return new Map(bodies.map((body) => [body.id, outward(spot.get(body.id) ?? { x: 0, y: 0 })]));

  /** A hub that was given a new place. */
  function strayed(id: string): boolean {
    const before = placed.get(id);
    if (!before) return false;
    const was = inward(before);
    const now = spot.get(id)!;
    return Math.hypot(was.x - now.x, was.y - now.y) > 1;
  }
}
