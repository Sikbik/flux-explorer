import { describe, expect, it } from "vitest";
import { arrange, type Body, hash01, type Point } from "./layout";

const leaf = (id: string, home: string, balance: number, extra: Partial<Body> = {}): Body => ({
  id,
  r: 9,
  home,
  hub: false,
  balance,
  volume: 100 * hash01(id),
  last: 1000 * hash01(id, 3),
  bridges: [],
  ...extra,
});
const hub = (id: string, home: string | null = null, extra: Partial<Body> = {}): Body => ({
  ...leaf(id, "", 0),
  r: 20,
  home,
  hub: true,
  ...extra,
});
const many = (n: number, prefix: string, home: string, balance: number) =>
  Array.from({ length: n }, (_, i) => leaf(`${prefix}${i}`, home, balance));

const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);

function closestPair(bodies: Body[], places: Map<string, Point>): number {
  let least = Number.POSITIVE_INFINITY;
  bodies.forEach((a, i) => {
    for (const b of bodies.slice(i + 1)) {
      least = Math.min(least, distance(places.get(a.id)!, places.get(b.id)!) - a.r - b.r);
    }
  });
  return least;
}

describe("arrange", () => {
  const first = [hub("A"), ...many(14, "in", "A", 1), ...many(14, "out", "A", -1)];

  it("puts the centre in the middle, payers on the left and payees on the right", () => {
    const places = arrange(first, new Map(), "x");
    expect(places.get("A")).toEqual({ x: 0, y: 0 });
    const mean = (prefix: string) => {
      const xs = [...places].filter(([id]) => id.startsWith(prefix)).map(([, p]) => p.x);
      return xs.reduce((a, b) => a + b, 0) / xs.length;
    };
    expect(mean("in")).toBeLessThan(-80);
    expect(mean("out")).toBeGreaterThan(80);
  });

  it("runs top to bottom on tall screens", () => {
    const places = arrange(first, new Map(), "y");
    const ys = [...places].filter(([id]) => id.startsWith("in")).map(([, p]) => p.y);
    expect(ys.reduce((a, b) => a + b, 0) / ys.length).toBeLessThan(-80);
  });

  it("keeps stars from touching", () => {
    expect(closestPair(first, arrange(first, new Map(), "x"))).toBeGreaterThan(8);
  });

  it("gives the same map for the same input", () => {
    expect([...arrange(first, new Map(), "x")]).toEqual([...arrange(first, new Map(), "x")]);
  });

  it("leaves everything in place when a star is opened, and moves only that star outwards", () => {
    const before = arrange(first, new Map(), "x");
    const opened = [
      ...first.filter((b) => b.id !== "out3"),
      hub("out3", "A", { balance: -1 }),
      ...many(16, "next", "out3", -1),
    ];
    const after = arrange(opened, before, "x");
    for (const body of first) {
      if (body.id === "out3") continue;
      expect(distance(before.get(body.id)!, after.get(body.id)!)).toBeLessThan(12);
    }
    const home = before.get("A")!;
    expect(distance(after.get("out3")!, home)).toBeGreaterThan(distance(before.get("out3")!, home));
    expect(closestPair(opened, after)).toBeGreaterThan(4);
    // Its own stars gather around it.
    for (let i = 0; i < 16; i++) {
      const p = after.get(`next${i}`)!;
      expect(distance(p, after.get("out3")!)).toBeLessThan(distance(p, home));
    }
  });

  it("stays put when an opened star brings nothing new", () => {
    const before = arrange(first, new Map(), "x");
    const opened = first.map((b) => (b.id === "in2" ? { ...b, hub: true } : b));
    const after = arrange(opened, before, "x");
    expect(distance(before.get("in2")!, after.get("in2")!)).toBeLessThan(1);
  });

  it("does not touch the map when nothing is new", () => {
    const before = arrange(first, new Map(), "x");
    const after = arrange(first.slice(0, 20), before, "x");
    for (const [id, p] of after) expect(distance(p, before.get(id)!)).toBeLessThan(1e-9);
  });

  it("copes with hundreds of stars around one hub", () => {
    const crowd = [hub("A"), ...many(400, "s", "A", -1)];
    const places = arrange(crowd, new Map(), "x");
    expect(places.size).toBe(401);
    expect(closestPair(crowd, places)).toBeGreaterThan(0);
  });
});
