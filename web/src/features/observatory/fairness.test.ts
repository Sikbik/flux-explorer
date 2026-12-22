import { describe, expect, it } from "vitest";
import { fairnessBins, poisson } from "./fairness";

describe("block production fairness", () => {
  it("computes Poisson probabilities", () => {
    expect(poisson(0, 1)).toBeCloseTo(Math.exp(-1));
    expect(poisson(2, 3)).toBeCloseTo((Math.exp(-3) * 9) / 2);
  });

  it("accounts for every node, producing or not", () => {
    const bins = fairnessBins([1, 1, 2, 3], 10);
    const actual = bins.reduce((a, b) => a + b.actual, 0);
    const expected = bins.reduce((a, b) => a + b.expected, 0);
    expect(actual).toBe(10);
    expect(expected).toBeCloseTo(10);
    expect(bins[0]!.actual).toBe(6);
    expect(bins[1]!.actual).toBe(2);
  });

  it("gathers outliers in the last bin", () => {
    const bins = fairnessBins([1, 50], 100);
    expect(bins.at(-1)!.actual).toBe(1);
    expect(bins.reduce((a, b) => a + b.actual, 0)).toBe(100);
  });

  it("copes with an empty window", () => {
    expect(fairnessBins([], 10)).toEqual([]);
  });
});
