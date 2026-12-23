import { describe, expect, it } from "vitest";
import type { BlockSummary, NodeEntry, NodeRef } from "@/data/contract";
import type { BlockEvent } from "./live";
import { upkeepOf } from "./upkeep";

const node = (collateral: string, lastConfirmed: number) => ({ collateral, lastConfirmed }) as NodeEntry;
const heard = (height: number, ...confirms: string[]): BlockEvent => ({
  block: { height } as BlockSummary,
  confirms: confirms.map((collateral) => ({ collateral }) as NodeRef),
  starts: [],
  receivedAt: 0,
});

/** Read at block 10,000. The last one is really late: a node expires after 640 blocks. */
const [early, middle, tardy] = [node("early", 9_990), node("middle", 9_500), node("tardy", 9_430)];
const registry = { height: 10_000, nodes: [early, middle, tardy] };

describe("upkeepOf", () => {
  it("goes by the list alone while no block has come since", () => {
    const upkeep = upkeepOf(registry, []);
    expect(registry.nodes.map(upkeep.since)).toEqual([10, 500, 570]);
    expect(registry.nodes.map(upkeep.late)).toEqual([false, false, true]);
  });

  it("follows the blocks after the list, and who confirms in them", () => {
    const upkeep = upkeepOf(registry, [heard(10_002), heard(10_001, "tardy"), heard(10_000, "middle"), heard(9_999)]);
    expect(upkeep.height).toBe(10_002);
    expect(registry.nodes.map(upkeep.since)).toEqual([12, 502, 1]);
    expect(upkeep.late(tardy)).toBe(false);
  });

  it("does not call nodes late for blocks it knows nothing about", () => {
    // Back after an hour: the feed catches up with the last blocks, and those before them are missing.
    const upkeep = upkeepOf(registry, [heard(10_121, "early"), heard(10_120), heard(10_001)]);
    expect(upkeep.height).toBe(10_001);
    expect(registry.nodes.map(upkeep.since)).toEqual([11, 501, 571]);
    expect(upkeep.late(middle)).toBe(false);
  });

  it("goes by a newer list once it is there", () => {
    const upkeep = upkeepOf({ height: 10_121, nodes: [] }, [heard(10_122, "middle"), heard(10_121), heard(10_120)]);
    expect(upkeep.height).toBe(10_122);
    expect(upkeep.since(middle)).toBe(0);
  });
});
