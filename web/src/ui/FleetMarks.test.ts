import { describe, expect, it } from "vitest";
import type { NodeEntry, Tier } from "@/data/contract";
import { tallyFleets } from "./FleetMarks";

const node = (address: string | null, tier: Tier) => ({ address, tier }) as NodeEntry;

describe("tallyFleets", () => {
  it("counts each address's nodes by tier and leaves out nodes paid nowhere", () => {
    const fleets = tallyFleets([
      node("a", "cumulus"),
      node("a", "stratus"),
      node("a", "cumulus"),
      node(null, "nimbus"),
    ]);
    expect([...fleets]).toEqual([["a", { cumulus: 2, nimbus: 0, stratus: 1 }]]);
  });
});
