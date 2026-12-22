import { describe, expect, it } from "vitest";
import { type Arc, arrange, type Body, hash01, onOrbit, type Point } from "./layout";

const ORIGIN = { x: 0, y: 0 };
const centre: Body = { id: "A", r: 20, hop: 0, side: 0, home: null };
const leaf = (id: string, hop: number, side: -1 | 1, home = "A", extra: Partial<Body> = {}): Body => ({
  id,
  r: 8 / hop,
  hop,
  side,
  home,
  ...extra,
});
const many = (n: number, prefix: string, hop: number, side: -1 | 1, home = "A") =>
  Array.from({ length: n }, (_, i) => leaf(`${prefix}${i}`, hop, side, home));
const lay = (bodies: Body[], options: Partial<Parameters<typeof arrange>[1]> = {}) =>
  arrange(bodies, { axis: "x", middle: ORIGIN, before: new Map(), ...options });

const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
function closestPair(bodies: Body[], places: ReadonlyMap<string, Point>): number {
  let least = Number.POSITIVE_INFINITY;
  bodies.forEach((a, i) => {
    for (const b of bodies.slice(i + 1)) {
      least = Math.min(least, distance(places.get(a.id)!, places.get(b.id)!) - a.r - b.r);
    }
  });
  return least;
}

/** Two hops, both ways, with families of different sizes. */
const map = [
  centre,
  ...many(8, "in", 1, -1),
  ...many(10, "out", 1, 1),
  ...many(5, "in0-", 2, -1, "in0"),
  ...many(7, "out2-", 2, 1, "out2"),
  ...many(3, "out5-", 2, 1, "out5"),
];

/** The angle of a star, with the stretch of the map taken back. */
const angleOf = ({ places, stretch }: ReturnType<typeof lay>, id: string) => {
  const { x, y } = places.get(id)!;
  return Math.atan2(y, Math.abs(x) / stretch.x);
};

describe("arrange", () => {
  const layout = lay(map);
  /** How far out a star is, with the stretch of the map taken back. */
  const out = (id: string) => {
    const { x, y } = layout.places.get(id)!;
    return Math.hypot(x / layout.stretch.x, y / layout.stretch.y);
  };

  it("puts the centre in the middle, payers on the left and payees on the right", () => {
    expect(layout.places.get("A")).toEqual(ORIGIN);
    for (const { id, side } of map.slice(1)) expect(Math.sign(layout.places.get(id)!.x)).toBe(side);
  });

  it("puts every hop further out than the one before", () => {
    const [first, second] = layout.orbits;
    const hop = (n: number) => map.filter((body) => body.hop === n).map(({ id }) => out(id));
    expect(Math.min(...hop(1))).toBeCloseTo(first!.radius, 5);
    expect(Math.min(...hop(2))).toBeCloseTo(second!.radius, 5);
    expect(Math.max(...hop(1))).toBeLessThan(second!.radius);
  });

  it("keeps families behind the star they belong to", () => {
    for (const { id, home, hop } of map) {
      if (hop === 2) expect(Math.abs(angleOf(layout, id) - angleOf(layout, home!))).toBeLessThan(0.5);
    }
    // Families lie in the order of those they belong to, and never mix.
    const reach = (prefix: string) => {
      const angles = map.filter(({ id }) => id.startsWith(prefix)).map(({ id }) => angleOf(layout, id));
      return [Math.min(...angles), Math.max(...angles)] as const;
    };
    const [two, five] = [reach("out2-"), reach("out5-")];
    if (angleOf(layout, "out2") < angleOf(layout, "out5")) expect(two[1]).toBeLessThan(five[0]);
    else expect(five[1]).toBeLessThan(two[0]);
  });

  it("runs top to bottom on tall screens", () => {
    const { places } = lay(map, { axis: "y" });
    for (const { id, side } of map.slice(1)) expect(Math.sign(places.get(id)!.y)).toBe(side);
  });

  it("keeps stars from touching, also hundreds of them", () => {
    expect(closestPair(map, layout.places)).toBeGreaterThan(4);
    const crowd = [centre, ...many(60, "s", 1, 1)];
    for (let i = 0; i < 60; i++) crowd.push(...many(9, `s${i}-`, 2, 1, `s${i}`));
    expect(crowd).toHaveLength(601);
    expect(closestPair(crowd, lay(crowd).places)).toBeGreaterThan(0);
  });

  it("gives the same map for the same input", () => {
    expect([...lay(map).places]).toEqual([...layout.places]);
  });

  it("keeps the order of siblings when others join them, however the ranking changes", () => {
    const order = (one: ReturnType<typeof lay>) =>
      map
        .filter(({ id }) => /^out\d$/.test(id))
        .sort((a, b) => angleOf(one, a.id) - angleOf(one, b.id))
        .map(({ id }) => id);
    const grown = [centre, ...many(3, "new", 1, 1), ...map.slice(1).reverse()];
    expect(order(lay(grown, { before: layout.places }))).toEqual(order(layout));
  });

  it("stays around the middle it is given", () => {
    const moved = lay(map, { middle: { x: 300, y: -40 } });
    expect(moved.places.get("A")).toEqual({ x: 300, y: -40 });
    const [here, there] = [layout.places.get("out3")!, moved.places.get("out3")!];
    expect(there.x - here.x).toBeCloseTo(300);
    expect(there.y - here.y).toBeCloseTo(-40);
  });

  it("draws an arc where the stars are, and none on an empty half", () => {
    const { orbits, stretch } = lay([centre, ...many(3, "out", 1, 1), ...many(2, "far", 2, 1, "out0")]);
    expect(orbits.map(({ hop }) => hop)).toEqual([1, 2]);
    for (const { arcs } of orbits) {
      expect(arcs[0]).toBeNull();
      expect(arcs[1]!.from).toBeLessThan(arcs[1]!.to);
    }
    // One half alone gets more length.
    expect(stretch.x).toBeGreaterThan(layout.stretch.x);
    const arc = layout.orbits[0]!.arcs[1] as Arc;
    for (const { id, hop, side } of map) {
      if (hop !== 1 || side !== 1) continue;
      expect(angleOf(layout, id)).toBeGreaterThan(arc.from);
      expect(angleOf(layout, id)).toBeLessThan(arc.to);
    }
  });

  it("gives a star with a bearing its own place, and a lonely centre an empty map", () => {
    const { places } = lay([centre, leaf("rewards", 1, -1, "A", { bearing: -Math.PI / 2 }), ...many(2, "o", 1, 1)]);
    expect(places.get("rewards")!.x).toBeCloseTo(0);
    expect(places.get("rewards")!.y).toBeLessThan(-60);
    expect(lay([centre])).toMatchObject({ orbits: [], places: new Map([["A", ORIGIN]]) });
  });
});

describe("onOrbit", () => {
  it("knows both halves and both directions", () => {
    const plane = { middle: { x: 10, y: 20 }, stretch: { x: 2, y: 1 }, axis: "x" } as const;
    expect(onOrbit(plane, 1, 0, 100)).toEqual({ x: 210, y: 20 });
    expect(onOrbit(plane, -1, 0, 100)).toEqual({ x: -190, y: 20 });
    expect(onOrbit({ ...plane, axis: "y" }, 1, 0, 100)).toEqual({ x: 10, y: 120 });
  });
});

describe("hash01", () => {
  it("spreads ids evenly between 0 and 1, always the same", () => {
    const values = Array.from({ length: 500 }, (_, i) => hash01(`t1${i}`));
    expect(hash01("t10")).toBe(values[0]);
    expect(Math.min(...values)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...values)).toBeLessThan(1);
    expect(values.reduce((a, b) => a + b, 0) / 500).toBeCloseTo(0.5, 1);
  });
});
