import { describe, expect, it } from "vitest";
import { groupBy, nakamoto, topShare } from "./stats";

describe("decentralization figures", () => {
  it("counts the fewest members holding more than half", () => {
    expect(nakamoto([1, 1, 1, 1])).toBe(3);
    expect(nakamoto([60, 20, 20])).toBe(1);
    expect(nakamoto([50, 50])).toBe(2);
    expect(nakamoto([5, 1, 1, 1, 1, 1])).toBe(2);
    expect(nakamoto([])).toBe(0);
  });

  it("groups largest first and drops unknown keys", () => {
    const groups = groupBy(["a", "b", "b", "?"], (v) => (v === "?" ? null : v));
    expect(groups.map((g) => [g.key, g.items.length])).toEqual([
      ["b", 2],
      ["a", 1],
    ]);
  });

  it("sums the share of the largest members", () => {
    expect(topShare([4, 3, 2, 1], 2)).toBeCloseTo(0.7);
    expect(topShare([], 3)).toBe(0);
  });
});
