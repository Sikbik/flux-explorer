import { describe, expect, it } from "vitest";
import type { BlockSummary } from "@/data/contract";
import { keepBlocks, MAX_BRIDGE, missingBlocks, NOTHING_KEPT } from "./kept";

const block = (height: number, hash = `h${height}`) => ({ height, hash }) as BlockSummary;
const range = (from: number, to: number) => Array.from({ length: from - to + 1 }, (_, i) => block(from - i));
const heights = (kept: ReturnType<typeof keepBlocks>) => [...kept.blocks.keys()].sort((a, b) => b - a);

describe("keepBlocks", () => {
  it("keeps blocks that drop out of the live list", () => {
    let kept = keepBlocks(NOTHING_KEPT, range(100, 98));
    kept = keepBlocks(kept, range(101, 99));
    expect(heights(kept)).toEqual([101, 100, 99, 98]);
    expect(kept.anchor).toBe(98);
    expect(missingBlocks(kept)).toBeNull();
  });

  it("finds the heights missed while away, and forgets them when there are too many", () => {
    const first = keepBlocks(NOTHING_KEPT, range(100, 98));
    const later = keepBlocks(first, range(110, 108));
    expect(missingBlocks(later)).toEqual({ below: 108, count: 7 });
    const slept = keepBlocks(first, range(100 + MAX_BRIDGE + 10, 100 + MAX_BRIDGE + 8));
    expect(heights(slept)).toEqual([310, 309, 308]);
    expect(slept.anchor).toBe(308);
  });

  it("starts again when a block it showed was replaced", () => {
    const first = keepBlocks(NOTHING_KEPT, range(100, 95));
    const reorg = keepBlocks(first, [block(101), block(100, "other"), block(99)]);
    expect(heights(reorg)).toEqual([101, 100, 99]);
    expect(reorg.anchor).toBe(99);
  });
});
