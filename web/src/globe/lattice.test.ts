import { describe, expect, it } from "vitest";
import { cellCount, forEachCell, latticePoint, nearestCell, toVector, type Vec3 } from "./lattice";

const cells = (f: number) => {
  const out: { p: Vec3; level: number }[] = [];
  forEachCell(f, (_index, face, i, j, level) => out.push({ p: latticePoint(face, i, j, f, [0, 0, 0]), level }));
  return out;
};
const key = (p: Vec3) => p.map((x) => Math.round(x * 1e6)).join();
const distance = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

describe("lattice", () => {
  it("visits every cell exactly once", () => {
    for (const f of [4, 12]) {
      const all = cells(f);
      expect(all).toHaveLength(cellCount(f));
      expect(new Set(all.map((c) => key(c.p))).size).toBe(cellCount(f));
      for (const { p } of all) expect(Math.hypot(...p)).toBeCloseTo(1, 9);
    }
  });

  it("nests the coarser lattices", () => {
    const f = 16;
    const all = cells(f);
    expect(all.filter((c) => c.level === 0)).toHaveLength(cellCount(f / 4));
    expect(all.filter((c) => c.level <= 1)).toHaveLength(cellCount(f / 2));
    const fine = new Set(all.map((c) => key(c.p)));
    for (const { p } of cells(f / 2)) expect(fine.has(key(p))).toBe(true);
  });

  it("finds the nearest cell to any direction", () => {
    const f = 24;
    const all = cells(f);
    for (let n = 0; n < 400; n++) {
      const p = toVector(Math.asin(((n * 0.618034) % 1) * 2 - 1) * (180 / Math.PI), n * 137.508);
      const found = nearestCell(p, f);
      const best = Math.min(...all.map((c) => distance(c.p, p)));
      expect(distance(found.position, p)).toBeCloseTo(best, 9);
      expect(Math.hypot(...found.tangent)).toBeCloseTo(1, 9);
      const lean = found.tangent.reduce((sum, x, k) => sum + x * found.position[k]!, 0);
      expect(lean).toBeCloseTo(0, 9);
    }
  });

  it("gives one key per cell, whichever face finds it", () => {
    const f = 24;
    const keys = new Set<number>();
    for (const { p } of cells(f)) {
      const found = nearestCell(p, f);
      expect(distance(found.position, p)).toBeLessThan(1e-9);
      keys.add(found.key);
    }
    expect(keys.size).toBe(cellCount(f));
  });
});
