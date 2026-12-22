import { describe, expect, it } from "vitest";
import { fixtureNetwork } from "./fixture";
import { layoutNodes, towerSlots } from "./sites";
import type { GlobeNode } from "./types";

const height = (p: Float32Array, n: number) => Math.hypot(p[n * 3]!, p[n * 3 + 1]!, p[n * 3 + 2]!) - 1;
const many = (count: number, lat: number, lon: number): GlobeNode[] =>
  Array.from({ length: count }, (_, n) => ({
    id: `${lat}:${n}`,
    lat,
    lon,
    tier: (["cumulus", "nimbus", "stratus"] as const)[n % 3]!,
  }));

describe("towers", () => {
  it("have one distinct slot per node and grow with their number", () => {
    let last = -1;
    for (const count of [1, 2, 7, 8, 40, 300, 950]) {
      const slots = towerSlots(count);
      expect(slots).toHaveLength(count);
      expect(new Set(slots.map((s) => `${s.layer},${s.q},${s.r}`)).size).toBe(count);
      const top = Math.max(...slots.map((s) => s.layer));
      expect(top).toBeGreaterThan(last);
      last = top;
    }
  });

  it("have no gaps: every chip stands on the ground or on another", () => {
    for (const count of [5, 33, 129, 760]) {
      const taken = new Set(towerSlots(count).map((s) => `${s.q},${s.r},${s.layer}`));
      for (const s of towerSlots(count)) if (s.layer > 0) expect(taken.has(`${s.q},${s.r},${s.layer - 1}`)).toBe(true);
    }
  });
});

describe("layout", () => {
  it("stacks nodes of one place, cumulus at the foot and stratus on top", () => {
    const layout = layoutNodes([...many(60, 60.17, 24.94), ...many(3, -33.9, 18.4)]);
    expect(layout.sites).toHaveLength(2);
    const tower = layout.sites.find((site) => site.nodes.length === 60)!;
    const mean = [0, 1, 2].map((tier) => {
      const own = tower.nodes.filter((n) => layout.tier[n] === tier);
      return own.reduce((sum, n) => sum + height(layout.position, n), 0) / own.length;
    });
    expect(mean[0]!).toBeLessThan(mean[1]!);
    expect(mean[1]!).toBeLessThan(mean[2]!);
  });

  it("does not depend on the order of the list", () => {
    const nodes = [...many(50, 10, 10), ...many(4, 48, 2)];
    const a = layoutNodes(nodes);
    const b = layoutNodes([...nodes].reverse());
    expect(a.ids).toEqual(b.ids);
    for (const { id } of nodes) {
      const i = a.index.get(id)! * 3;
      const j = b.index.get(id)! * 3;
      expect([...a.position.subarray(i, i + 3)]).toEqual([...b.position.subarray(j, j + 3)]);
    }
  });

  it("mixes the tiers in drawing order, however the list is sorted", () => {
    const nodes = many(600, 10, 10).sort((a, b) => (a.tier < b.tier ? -1 : 1));
    const { tier } = layoutNodes(nodes);
    const last = [0, 0, 0];
    for (let n = 300; n < 600; n++) last[tier[n]!]!++;
    for (const share of last) expect(share).toBeGreaterThan(70);
  });

  it("skips repeated ids and places that are not numbers", () => {
    const [node] = many(1, 5, 5);
    const layout = layoutNodes([
      node!,
      node!,
      { ...node!, id: "x", lat: Number.NaN },
      { ...node!, id: "y", lon: Infinity },
    ]);
    expect(layout.count).toBe(1);
  });

  it("lays out the whole fixture network near its coordinates", () => {
    const nodes = fixtureNetwork();
    const layout = layoutNodes(nodes);
    const given = new Map(nodes.map((node) => [node.id, node]));
    expect(nodes.length).toBeGreaterThan(6500);
    expect(layout.count).toBe(nodes.length);
    for (let n = 0; n < layout.count; n += 97) {
      const y = layout.position[n * 3 + 1]! / (1 + height(layout.position, n));
      expect(Math.abs((Math.asin(y) * 180) / Math.PI - given.get(layout.ids[n]!)!.lat)).toBeLessThan(0.6);
    }
  });
});
