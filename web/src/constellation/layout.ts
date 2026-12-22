/**
 * Where stars go. Every hop has an orbit around the centre, so how far out a star is says how many steps away it
 * is. Money runs left to right: payers are on the left half, payees on the right. On tall screens the same map
 * runs top to bottom.
 *
 * Families stay together. Whoever was found from a star sits right behind it, the strongest in the middle. It is
 * a tidy tree bent around the centre: each branch knows the room it needs on every orbit it reaches, and moves
 * as close to its neighbour as those allow, so a branch that ends early leaves its place further out to others.
 */
import type { Side } from "./reach";

export interface Point {
  x: number;
  y: number;
}

/** The direction money runs on screen. */
export type Axis = "x" | "y";

/** A star as the layout sees it. */
export interface Body {
  id: string;
  /** radius it needs, including anything in orbit around it */
  r: number;
  hop: number;
  side: Side;
  /** the star it was found from */
  home: string | null;
  /** closes the line of its siblings, whatever its size */
  last?: boolean;
  /** a place of its own between the halves: radians, clockwise from where money goes */
  bearing?: number;
}

/** Part of an orbit, as angles from the direction of money; negative ones are above it, or left on tall screens. */
export interface Arc {
  from: number;
  to: number;
}

export interface Orbit {
  hop: number;
  /** of its innermost row, in map units across the direction of money */
  radius: number;
  /** what payers and payees take up of it; null without any */
  arcs: [payers: Arc | null, payees: Arc | null];
}

/** The plane the orbits lie in. */
export interface Plane {
  /** the middle of all orbits */
  middle: Point;
  /** how much longer they are along x and y */
  stretch: Point;
  axis: Axis;
}

export interface Layout extends Plane {
  places: Map<string, Point>;
  orbits: Orbit[];
}

export interface LayoutOptions {
  axis: Axis;
  /** where the centre stays */
  middle: Point;
  /** Places so far. Siblings keep their order, so what is on the map moves over but never changes places. */
  before: ReadonlyMap<string, Point>;
  /** how much longer than wide the map may be, along the direction of money */
  shape?: number;
}

/** How much longer than wide a map is when nobody says. */
export const USUAL_SHAPE = 1.8;
/** Between neighbours on an orbit, between its rows, and from the outermost row to the next orbit; by hop. */
const SPACING = [0, 58, 34, 26, 22];
const ROW = [0, 44, 27, 22, 19];
const GAP = [0, 0, 92, 78, 68];
const by = (list: readonly number[], hop: number) => list[Math.min(hop, list.length - 1)]!;
/** The first orbit is at least this far out. */
const FIRST = 122;
/** Most of a half circle: the rest separates payers from payees, and has room for the orbits' names. */
const SPREAD = (78 / 180) * Math.PI;
/** An arc goes on for a bit beyond its last stars, and has some length even for a single one. */
const BEYOND = 0.13;
const SHORTEST = 0.32;
/** A small family spreads out a little, but stays a family. */
const LOOSE = 1.7;
/** Extra room between two families, in neighbours. */
const APART = 0.55;
/** Neighbours are on different rows, in an order that keeps them furthest apart. */
const ROWS = [[0], [0], [0, 1], [0, 2, 1], [0, 2, 1, 3], [0, 3, 1, 4, 2], [0, 3, 1, 4, 2, 5]];

/** A small stable number in 0..1 from an id, so the same map always looks the same. */
export function hash01(text: string, salt = 0): number {
  let h = 2166136261 ^ salt;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  h ^= h >>> 15;
  h = Math.imul(h, 2246822507);
  h ^= h >>> 13;
  return (h >>> 0) / 4294967296;
}

/** Where an angle of an orbit is on the map, on the half of the payers (-1) or that of the payees (1). */
export function onOrbit({ middle, stretch, axis }: Plane, half: -1 | 1, angle: number, radius: number): Point {
  const along = half * Math.cos(angle) * radius;
  const across = Math.sin(angle) * radius;
  return axis === "x"
    ? { x: middle.x + along * stretch.x, y: middle.y + across * stretch.y }
    : { x: middle.x + across * stretch.x, y: middle.y + along * stretch.y };
}

interface Branch {
  body: Body;
  branches: Branch[];
  /** angle to the line of its home */
  angle: number;
  /** its number among its siblings, counted from the strongest */
  turn: number;
  /** how far it reaches to both sides of its own line, on its own orbit and on each one further out */
  low: number[];
  high: number[];
}

/** Puts siblings in line: the strongest in the middle, the others alternately to both sides of it. */
function lineUp(siblings: Branch[], angleOf: (branch: Branch) => number | undefined): Branch[] {
  const free = siblings.filter(({ body }) => !body.last);
  const known = new Map(free.map((branch) => [branch, angleOf(branch)]));
  const line = free.filter((branch) => known.get(branch) !== undefined);
  line.sort((x, y) => known.get(x)! - known.get(y)!);
  // Siblings come strongest first, so the first one that has a place already marks the middle.
  let middle = Math.max(0, line.indexOf(free.find((branch) => known.get(branch) !== undefined)!));
  for (const branch of free) {
    if (known.get(branch) !== undefined) continue;
    if (line.length - 1 - middle <= middle) line.push(branch);
    else {
      line.unshift(branch);
      middle++;
    }
  }
  line.push(...siblings.filter(({ body }) => body.last));
  line.forEach((branch, i) => {
    branch.turn = i - middle;
  });
  return line;
}

export function arrange(bodies: readonly Body[], options: LayoutOptions): Layout {
  const { axis, middle, before, shape = USUAL_SHAPE } = options;
  const branches = new Map(
    bodies.map((body): [string, Branch] => [body.id, { body, branches: [], angle: 0, turn: 0, low: [0], high: [0] }]),
  );
  const centre = bodies.find((body) => body.home === null);
  const halves: Record<-1 | 1, Branch[]> = { [-1]: [], 1: [] };
  let deepest = 0;
  for (const branch of branches.values()) {
    const { hop, side, home, bearing } = branch.body;
    if (home === null || bearing !== undefined) continue;
    deepest = Math.max(deepest, hop);
    if (hop === 1) halves[side < 0 ? -1 : 1].push(branch);
    else branches.get(home)?.branches.push(branch);
  }

  // A map with one half only has twice the width for it, and so twice the rows.
  const oneSided = halves[-1].length === 0 || halves[1].length === 0;
  const long = shape * (oneSided ? 1.9 : 1);
  const plane: Plane = { middle: { ...middle }, stretch: axis === "x" ? { x: long, y: 1 } : { x: 1, y: long }, axis };

  const sides = [-1, 1] as const;
  const angleOf = (side: -1 | 1) => (branch: Branch) => {
    const place = before.get(branch.body.id);
    if (!place) return undefined;
    const x = place.x - middle.x;
    const y = place.y - middle.y;
    const [along, across] = axis === "x" ? [x / long, y] : [y / long, x];
    // A star that comes over from the other half has no place in this one yet.
    return along * side > 0 ? Math.atan2(across, along * side) : undefined;
  };
  for (const side of sides) {
    halves[side] = lineUp(halves[side], angleOf(side));
    const order = (branch: Branch) => {
      branch.branches = lineUp(branch.branches, angleOf(side));
      branch.branches.forEach(order);
    };
    halves[side].forEach(order);
  }

  const rows: number[] = new Array(deepest + 1).fill(1);
  const extra: number[] = new Array(deepest + 1).fill(0);
  const radius: number[] = new Array(deepest + 1).fill(0);
  const crowd = [0, ...rows.slice(1)];
  for (const side of sides) {
    const counts = new Array(deepest + 1).fill(0);
    const count = (branch: Branch) => {
      counts[branch.body.hop]++;
      branch.branches.forEach(count);
    };
    halves[side].forEach(count);
    counts.forEach((n, hop) => {
      crowd[hop] = Math.max(crowd[hop]!, n);
    });
  }
  const first = Math.max(FIRST, (centre?.r ?? 0) + 80);
  const mostRows = (hop: number) => {
    const few = hop === 1 ? (crowd[1]! > 40 ? 4 : crowd[1]! > 22 ? 3 : 2) : hop === 2 ? 4 : 5;
    return Math.min(6, oneSided ? few + (hop === 1 ? 2 : 1) : few);
  };
  const space = () => {
    for (let hop = 1; hop <= deepest; hop++) {
      const inner = hop === 1 ? first : radius[hop - 1]! + (rows[hop - 1]! - 1) * by(ROW, hop - 1) + by(GAP, hop);
      radius[hop] = inner + extra[hop]!;
    }
  };
  /** Half the room of a star on its orbit, as an angle. Big ones need it on all rows. */
  const half = ({ r, hop }: Body) =>
    Math.max(by(SPACING, hop) / rows[hop]! / 2, r > by(ROW, hop) * 0.42 ? r + 5 : 0) / radius[hop]!;

  /** Moves branches together as far as they fit, and tells how much room they take on each orbit from `hop` on. */
  const pack = (line: Branch[], hop: number): { low: number[]; high: number[] } => {
    const low: number[] = [];
    const high: number[] = [];
    line.forEach((branch, i) => {
      let at = 0;
      if (i > 0) {
        at = Number.NEGATIVE_INFINITY;
        for (let k = 0; k < Math.min(high.length, branch.low.length); k++) {
          const apart = k === 0 ? 0 : (APART * by(SPACING, hop + k)) / rows[hop + k]! / radius[hop + k]!;
          at = Math.max(at, high[k]! - branch.low[k]! + apart);
        }
      }
      branch.angle = at;
      for (let k = 0; k < branch.low.length; k++) {
        low[k] = Math.min(low[k] ?? Number.POSITIVE_INFINITY, at + branch.low[k]!);
        high[k] = Math.max(high[k] ?? Number.NEGATIVE_INFINITY, at + branch.high[k]!);
      }
    });
    return { low, high };
  };
  const measure = (branch: Branch) => {
    const { body, branches: line } = branch;
    const own = half(body);
    if (line.length === 0) {
      branch.low = [-own];
      branch.high = [own];
      return;
    }
    line.forEach(measure);
    const { low, high } = pack(line, body.hop + 1);
    const shift = (line[0]!.angle + line.at(-1)!.angle) / 2;
    for (const child of line) child.angle -= shift;
    branch.low = [-own, ...low.map((v) => v - shift)];
    branch.high = [own, ...high.map((v) => v - shift)];
  };

  // Widen the orbit that is most crowded, first by more rows and then outwards, until both halves fit.
  const reach = { [-1]: { low: 0, high: 0 }, 1: { low: 0, high: 0 } };
  for (let turn = 0; turn < 60; turn++) {
    space();
    let width = 0;
    for (const side of sides) {
      halves[side].forEach(measure);
      const { low, high } = pack(halves[side], 1);
      reach[side] = { low: Math.min(0, ...low), high: Math.max(0, ...high) };
      width = Math.max(width, reach[side].high - reach[side].low);
    }
    const over = width / (2 * SPREAD);
    if (over <= 1) break;
    let tight = 1;
    let most = 0;
    for (let hop = 1; hop <= deepest; hop++) {
      const demand = (crowd[hop]! * by(SPACING, hop)) / rows[hop]! / radius[hop]!;
      if (demand > most) {
        most = demand;
        tight = hop;
      }
    }
    if (rows[tight]! < mostRows(tight)) rows[tight]!++;
    else extra[tight]! += radius[tight]! * Math.min(0.25, Math.max(0.02, over - 1));
  }

  const places = new Map<string, Point>();
  if (centre) places.set(centre.id, { ...middle });
  const nearest = (deepest === 0 ? first : radius[1]!) * 0.7;
  for (const { id, bearing } of bodies) if (bearing !== undefined) places.set(id, onOrbit(plane, 1, bearing, nearest));
  const orbits = radius.slice(1).map((radius, i): Orbit => ({ hop: i + 1, radius, arcs: [null, null] }));
  for (const side of sides) {
    const { low, high } = reach[side];
    const loose = Math.min(LOOSE, (2 * SPREAD) / Math.max(1e-6, high - low));
    const put = (branch: Branch, from: number) => {
      const { body, turn } = branch;
      const { hop } = body;
      const count = rows[hop]!;
      const angle = from + branch.angle * loose;
      const out = radius[hop]! + ROWS[count]![((turn % count) + count) % count]! * by(ROW, hop);
      places.set(body.id, onOrbit(plane, side, angle, out));
      const { arcs } = orbits[hop - 1]!;
      const half = side < 0 ? 0 : 1;
      const arc = arcs[half] ?? { from: angle, to: angle };
      arcs[half] = { from: Math.min(arc.from, angle), to: Math.max(arc.to, angle) };
      for (const child of branch.branches) put(child, angle);
    };
    for (const branch of halves[side]) put(branch, (-(low + high) / 2) * loose);
  }

  for (const arc of orbits.flatMap(({ arcs }) => arcs)) {
    if (!arc) continue;
    const beyond = Math.max(BEYOND, SHORTEST - (arc.to - arc.from) / 2);
    arc.from = Math.max(-SPREAD, arc.from - beyond);
    arc.to = Math.min(SPREAD, arc.to + beyond);
  }
  return { ...plane, places, orbits };
}
