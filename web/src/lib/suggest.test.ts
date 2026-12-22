import { describe, expect, it } from "vitest";
import { DEV_FUND_ADDRESS } from "@/chain/protocol";
import type { NodeEntry } from "@/data/contract";
import type { NodeLocation } from "@/data/geo";
import { suggest } from "./suggest";

const node = (ip: string, tier: NodeEntry["tier"], address: string) => ({ ip, tier, address }) as NodeEntry;
const nodes = [
  node("10.0.0.1", "stratus", "t1abcPayee000000000000000000000000"),
  node("10.0.0.2", "cumulus", "t1abcPayee000000000000000000000000"),
  node("10.0.0.3", "cumulus", "t3xyzPayee000000000000000000000000"),
];
const places: Record<string, Partial<NodeLocation>> = {
  "10.0.0.1": { country: "Germany", org: "Hetzner Online GmbH" },
  "10.0.0.2": { country: "The Netherlands", org: "Hetzner Online GmbH" },
  "10.0.0.3": { country: "Germany" },
};
const locate = (n: NodeEntry) => places[n.ip] as NodeLocation | undefined;

describe("suggest", () => {
  it("offers pages by their words", () => {
    expect(suggest("ric", nodes, locate)).toContainEqual({
      type: "page",
      page: expect.objectContaining({ to: "/rich-list" }),
    });
    expect(suggest("s", nodes, locate)).toEqual([]);
  });

  it("finds tiers, countries and hosts of nodes, by the start of any word", () => {
    expect(suggest("strat", nodes, locate)).toContainEqual({ type: "tier", tier: "stratus", count: 1 });
    expect(suggest("nether", nodes, locate)).toEqual([{ type: "country", country: "The Netherlands", count: 1 }]);
    expect(suggest("germ", nodes, locate)).toEqual([{ type: "country", country: "Germany", count: 2 }]);
    expect(suggest("hetz", nodes, locate)).toEqual([{ type: "host", org: "Hetzner Online GmbH", count: 2 }]);
  });

  it("offers addresses known by name, and those nodes are paid to", () => {
    expect(suggest("dev fund", nodes, locate)).toContainEqual({
      type: "known",
      address: DEV_FUND_ADDRESS,
      label: "Flux dev fund",
    });
    expect(suggest("t1abc", nodes, locate)).toEqual([
      { type: "payee", address: "t1abcPayee000000000000000000000000", count: 2 },
    ]);
  });
});
