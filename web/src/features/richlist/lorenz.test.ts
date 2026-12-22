import { describe, expect, it } from "vitest";
import { fluxToZat } from "@/chain/units";
import type { Distribution } from "@/data/contract";
import { gini, lorenzCurve } from "./lorenz";

const distribution = (buckets: [min: number, count: number, total: number][]): Distribution => ({
  addresses: buckets.reduce((a, [, count]) => a + count, 0),
  buckets: buckets.map(([min, count, total]) => ({
    min: String(fluxToZat(min)),
    max: null,
    count,
    total: String(fluxToZat(total)),
  })),
  top: [],
});

describe("wealth concentration", () => {
  it("is zero when everyone holds the same", () => {
    expect(gini(lorenzCurve(distribution([[1, 10, 100]])))).toBeCloseTo(0);
  });

  it("rises as a few hold most", () => {
    const points = lorenzCurve(
      distribution([
        [1000, 1, 90],
        [0, 9, 10],
      ]),
    );
    expect(points.at(-1)).toEqual({ addresses: 1, held: 1 });
    expect(points[1]).toEqual({ addresses: 0.9, held: 0.1 });
    expect(gini(points)).toBeCloseTo(0.8);
  });

  it("copes with no data", () => {
    expect(lorenzCurve(distribution([]))).toEqual([]);
    expect(gini([])).toBe(0);
  });
});
