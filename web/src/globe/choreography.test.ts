import { Color } from "three/webgpu";
import { describe, expect, it } from "vitest";
import { playBlock, type Stage, WAVE_REACH, waveArrival, waveFront } from "./choreography";
import { blockMaker, fixtureNetwork } from "./fixture";
import type { ArcMark, RingMark } from "./layers/effects";
import type { Palette } from "./palette";
import { layoutNodes } from "./sites";

const nodes = fixtureNetwork();
const layout = layoutNodes(nodes);

function stage() {
  const seen = {
    arcs: [] as ArcMark[],
    rings: [] as RingMark[],
    sparks: [] as { node: number; at: number }[],
    waves: 0,
  };
  const colors = ["cumulus", "nimbus", "stratus", "blue200", "blue400"].map((name, n) => [
    name,
    new Color(n + 1, 0, 0),
  ]);
  const fake = {
    layout,
    palette: Object.fromEntries(colors) as Palette,
    nodes: { spark: (node: number, at: number) => seen.sparks.push({ node, at }), flush() {} },
    effects: {
      arc: (mark: ArcMark) => seen.arcs.push(mark),
      ring: (mark: RingMark) => seen.rings.push(mark),
      beam() {},
      glint() {},
    },
    startWave: () => {
      seen.waves++;
    },
  } as unknown as Stage;
  return { fake, seen };
}

describe("choreography", () => {
  it("knows when its wave arrives", () => {
    for (const angle of [0.05, 0.4, 1.1]) expect(waveFront(waveArrival(angle))).toBeCloseTo(angle, 9);
    expect(waveFront(100)).toBeCloseTo(WAVE_REACH, 6);
  });

  it("sends one payout per tier, in order, after the producer flares", () => {
    const { fake, seen } = stage();
    const event = blockMaker(nodes)(0);
    const end = playBlock(fake, event, 10, false);
    expect(seen.waves).toBe(1);
    expect(seen.arcs).toHaveLength(3);
    const starts = seen.arcs.map((arc) => arc.at);
    expect(starts[0]!).toBeGreaterThan(10);
    expect([...starts].sort((a, b) => a - b)).toEqual(starts);
    expect(seen.arcs[2]!.weight).toBeGreaterThan(seen.arcs[0]!.weight);
    expect(end).toBeGreaterThan(Math.max(...seen.arcs.map((arc) => arc.at + arc.duration)));
    expect(end).toBeLessThan(18);
    for (const id of event.confirms) expect(seen.sparks.some((s) => s.node === layout.index.get(id))).toBe(true);
  });

  it("holds still when asked to", () => {
    const { fake, seen } = stage();
    playBlock(fake, blockMaker(nodes)(1), 10, true);
    expect(seen.waves).toBe(0);
    expect(
      new Set([...seen.arcs.map((a) => a.at), ...seen.rings.map((r) => r.start), ...seen.sparks.map((s) => s.at)]),
    ).toEqual(new Set([10]));
    for (const ring of seen.rings) expect(ring.radius[0]).toBe(ring.radius[1]);
  });

  it("copes with nodes it does not know", () => {
    const { fake, seen } = stage();
    const payees = [
      { tier: "stratus" as const, id: "nobody" },
      { tier: "nimbus" as const, id: nodes[5]!.id },
    ];
    expect(() =>
      playBlock(fake, { height: 1, payees, confirms: ["nobody"], starts: ["nobody"] }, 1, false),
    ).not.toThrow();
    expect(seen.arcs).toHaveLength(0);
    expect(seen.rings.length).toBeGreaterThan(0);
  });
});
