import { describe, expect, it } from "vitest";
import type { AddressTx, GraphEdge } from "@/data/contract";
import { Ledger, PROTOCOL } from "./ledger";
import { explore, type ReachOptions, type Way } from "./reach";
import {
  buildStructure,
  dealingsOf,
  dealingWith,
  foldId,
  legsOf,
  payments,
  type Structure,
  trailOf,
  transfersOf,
  weigh,
} from "./structure";
import { tx, zats } from "./testkit";

function ledgerOf(histories: Record<string, AddressTx[]>): Ledger {
  const ledger = new Ledger();
  for (const [address, items] of Object.entries(histories)) ledger.add(address, { items, next: null });
  return ledger;
}

interface Options extends Partial<ReachOptions> {
  room?: number;
  hops?: number;
  way?: Way;
}
const build = (ledger: Ledger, { room = 24, hops = 1, way = "both", ...rest }: Options = {}): Structure =>
  buildStructure(
    ledger,
    explore(ledger, {
      focus: "A",
      plan: { hops, way, fanout: [room, 8, 8, 8], opened: room, asks: 50, stars: 500 },
      opened: new Set(),
      closed: new Set(),
      skip: new Set(),
      keep: new Set(),
      isLandmark: () => false,
      rewards: false,
      ...rest,
    }),
  );

const ids = (s: Structure) => s.stars.map((star) => star.id);
const flowsOf = (s: Structure) =>
  Object.fromEntries(s.flows.map((f) => [`${s.stars[f.from]!.id}>${s.stars[f.to]!.id}`, f.role]));
const all = { window: null, min: 0n };

/** A sum, as the walk reports it: `value` FLUX in `count` transactions between two moments. */
const sum = (from: string, to: string, value: number, count: number, first: number, last: number): GraphEdge => ({
  from,
  to,
  value: String(zats(value)),
  txCount: count,
  firstSeen: { height: first, time: first },
  lastSeen: { height: last, time: last },
});
const told = (tellers: Record<string, GraphEdge[]>, ledger = new Ledger()): Ledger => {
  for (const [address, edges] of Object.entries(tellers)) {
    ledger.learn({ address, counterparties: edges.length, edges, next: null });
  }
  return ledger;
};

describe("buildStructure", () => {
  it("makes a star per address and a flow per direction", () => {
    const s = build(ledgerOf({ A: [tx(5, ["B"]), tx(-2, ["B"]), tx(-9, ["C"])] }));
    expect(ids(s)).toEqual(["A", "C", "B"]);
    expect(flowsOf(s)).toEqual({ "B>A": "trail", "A>B": "trail", "A>C": "trail" });
    expect(s.stars[0]).toMatchObject({ hop: 0, side: 0, home: null, hub: true, more: 0 });
    expect(s.stars[s.indexOf.get("B")!]).toMatchObject({ hop: 1, side: -1, home: "A", hub: false });
    expect(s.stars[s.indexOf.get("C")!]).toMatchObject({ hop: 1, side: 1 });
  });

  it("folds the smallest counterparties into one bubble per direction", () => {
    const history = [
      ...Array.from({ length: 10 }, (_, i) => tx(-(100 - i), [`out${i}`])),
      ...Array.from({ length: 6 }, (_, i) => tx(10 - i, [`in${i}`])),
    ];
    const s = build(ledgerOf({ A: history }), { room: 6 });
    const folds = s.stars.filter((star) => star.kind === "fold");
    expect(folds.map((f) => [f.id, f.members])).toEqual([
      [foldId("A", "in"), ["in3", "in4", "in5"]],
      [foldId("A", "out"), ["out3", "out4", "out5", "out6", "out7", "out8", "out9"]],
    ]);
    expect(s.foldOf.get("out9")).toBe(foldId("A", "out"));
    expect(s.indexOf.has("out9")).toBe(false);
    // Everything is still accounted for, whether it is folded or not.
    const w = weigh(s, all);
    expect(w.totals.relationships).toBe(16);
    expect(w.stars[s.indexOf.get(foldId("A", "in"))!]!.members).toBe(3);
  });

  it("leaves block rewards out until they are asked for", () => {
    const ledger = ledgerOf({ A: [tx(9, [], 1, { kind: "coinbase" }), tx(-4, ["B"], 2)] });
    const without = build(ledger);
    expect(ids(without)).toEqual(["A", "B"]);
    expect(without.transfers).toHaveLength(1);
    expect(weigh(without, all).stars[0]).toMatchObject({ received: 0n, sent: zats(4) });
    const withRewards = build(ledger, { rewards: true });
    expect(withRewards.stars.map((star) => star.kind).sort()).toEqual(["address", "address", "protocol"]);
    expect(flowsOf(withRewards)).toHaveProperty(`${PROTOCOL}>A`);
  });

  it("tells the trail from what ran against it and from ties among the others", () => {
    const ledger = told({
      A: [sum("x", "A", 50, 1, 5, 5), sum("y", "A", 40, 1, 5, 5)],
      x: [sum("x", "A", 50, 1, 5, 5), sum("z", "x", 30, 1, 4, 4), sum("x", "z", 1, 1, 4, 4), sum("x", "y", 3, 1, 5, 5)],
      y: [sum("y", "A", 40, 1, 5, 5), sum("x", "y", 3, 1, 5, 5)],
    });
    const s = build(ledger, { hops: 2, way: "sources" });
    expect(flowsOf(s)).toEqual({ "x>A": "trail", "y>A": "trail", "z>x": "trail", "x>z": "back", "x>y": "cross" });
    // Both ends told the ties between them. Each is one all the same.
    expect(s.strands).toHaveLength(4);
    expect(trailOf(s, "z")).toEqual(["z", "x", "A"]);
    expect(trailOf(s, "A")).toEqual(["A"]);
    expect(trailOf(s, "nobody")).toEqual([]);
  });

  it("says how many counterparties the map leaves out, and why", () => {
    const ledger = new Ledger();
    const edges = [sum("x", "A", 1, 1, 1, 1)];
    ledger.learn({ address: "A", counterparties: 335, newest: 1000, edges, next: "more" });
    const [centre, x] = build(ledger).stars;
    // The centre is followed whatever its size, so it is no dead end.
    expect(centre).toMatchObject({ more: 334, busy: false, circle: { total: 335, newest: 1000 } });
    expect(x).toMatchObject({ circle: null, more: 0 });
  });

  it("lists the flows of each star", () => {
    const s = build(ledgerOf({ A: [tx(5, ["B"]), tx(-2, ["B"]), tx(-9, ["C"])] }));
    s.stars.forEach((_, i) => {
      const mine = s.flows.flatMap(({ from, to }, at) => (from === i || to === i ? [at] : []));
      expect([...s.touching.slice(s.starts[i], s.starts[i + 1])].sort()).toEqual(mine);
    });
  });
});

describe("weigh", () => {
  const s = build(
    ledgerOf({ A: [tx(10, ["B"], 100), tx(-4, ["B"], 200), tx(-1, ["C"], 300), tx(-7, ["D", "E"], 400)] }),
  );
  const starOf = (w: ReturnType<typeof weigh>, id: string) => w.stars[s.indexOf.get(id)!]!;

  it("adds up what each star received and sent", () => {
    const w = weigh(s, all);
    expect(w.stars[0]).toMatchObject({ received: zats(10), sent: zats(12), count: 5, first: 100, last: 400 });
    expect(w.totals).toEqual({ value: zats(22), transfers: 5, relationships: 4, open: 0 });
    expect(starOf(w, "D")).toMatchObject({ received: zats(3.5), estimated: true, open: false });
  });

  it("keeps to a time window, both ends included", () => {
    const w = weigh(s, { window: { from: 200, to: 300 }, min: 0n });
    expect(w.totals).toMatchObject({ transfers: 2, relationships: 2 });
    expect(starOf(w, "D").count).toBe(0);
  });

  it("hides relationships that moved less than the minimum in total", () => {
    const w = weigh(s, { window: null, min: zats(3.5) });
    expect([starOf(w, "C").count, starOf(w, "B").count, starOf(w, "D").count]).toEqual([0, 2, 1]);
    // The minimum applies to what is left in the window.
    expect(weigh(s, { window: { from: 200, to: 300 }, min: zats(5) }).totals.transfers).toBe(0);
  });
});

describe("weighing sums", () => {
  const ledger = told({
    A: [sum("B", "A", 60, 4, 100, 400), sum("A", "B", 10, 0, 100, 400), sum("C", "A", 5, 1, 900, 900)],
  });
  // One of the four was read as well.
  ledger.add("A", { items: [tx(20, ["B"], 400)], next: "more" });
  const s = build(ledger);
  const b = s.indexOf.get("B")!;

  it("counts a transaction that was read as part of its sum, and money both ways as one relationship", () => {
    const w = weigh(s, all);
    expect(w.stars[b]).toMatchObject({ sent: zats(60), received: zats(10), count: 4, first: 100, last: 400 });
    expect(w.totals).toEqual({ value: zats(75), transfers: 5, relationships: 2, open: 0 });
    expect(dealingWith(s, w, "A", "B")).toMatchObject({ received: zats(60), sent: zats(10), count: 4 });
  });

  it("does not guess what of a sum moved in a window it only partly lies in", () => {
    const w = weigh(s, { window: { from: 300, to: 1000 }, min: 0n });
    expect(w.stars[b]).toMatchObject({ sent: zats(20), received: 0n, count: 1, open: true });
    expect(w.totals).toEqual({ value: zats(25), transfers: 2, relationships: 2, open: 1 });
    const outside = weigh(s, { window: { from: 500, to: 1000 }, min: 0n });
    expect(outside.stars[b]).toMatchObject({ count: 0, open: false });
    expect(outside.totals).toMatchObject({ relationships: 1, open: 0 });
  });

  it("lists payments with the same totals", () => {
    const list = payments(s, weigh(s, all));
    expect(list.map((p) => `${p.from}>${p.to} ${p.flux} in ${p.count}`)).toEqual([
      "B>A 60 in 4",
      "A>B 10 in 3",
      "C>A 5 in 1",
    ]);
    const partly = payments(s, weigh(s, { window: { from: 300, to: 1000 }, min: 0n }));
    expect(partly.find((p) => p.from === "B")).toMatchObject({ value: zats(20), count: 1, open: true });
  });
});

describe("payments, transfers and dealings", () => {
  const small = Array.from({ length: 5 }, (_, i) => tx(-1, [`s${i}`], 300 + i));
  const s = build(ledgerOf({ A: [tx(10, ["B"], 100), tx(-4, ["B"], 200), ...small] }), { room: 1 });
  const w = weigh(s, all);

  it("lists who paid whom, folded addresses one by one", () => {
    const list = payments(s, w);
    expect(list).toHaveLength(7);
    expect(list[0]).toMatchObject({ from: "B", to: "A", value: zats(10), count: 1, first: 100, hop: 1 });
    expect(list[1]).toMatchObject({ from: "A", to: "B", value: zats(4) });
    expect(list.filter((p) => p.to.startsWith("s"))).toHaveLength(5);
  });

  it("finds the transfers of a star, a fold, or between two stars", () => {
    expect(transfersOf(s, w.passes, "A")).toHaveLength(7);
    expect(transfersOf(s, w.passes, "A", "B").map((t) => t.time)).toEqual([200, 100]);
    expect(transfersOf(s, w.passes, foldId("A", "out"))).toHaveLength(5);
    expect(transfersOf(s, w.passes, "nobody")).toEqual([]);
  });

  it("says with whom a star deals, largest first", () => {
    expect(dealingsOf(s, w, "A").map((d) => [d.id, d.received, d.sent, d.count])).toEqual([
      ["B", zats(10), zats(4), 2],
      [foldId("A", "out"), 0n, zats(5), 5],
    ]);
  });
});

describe("legsOf", () => {
  it("follows the money from a payer to the centre, step by step", () => {
    const ledger = told({
      A: [sum("x", "A", 50, 2, 5, 9), sum("A", "x", 3, 0, 5, 9)],
      x: [sum("z", "x", 30, 1, 4, 4)],
    });
    const s = build(ledger, { hops: 2 });
    expect(legsOf(s, weigh(s, all), "z")).toMatchObject([
      { outer: "z", inner: "x", inward: true, value: zats(30), back: 0n, count: 1, first: 4, last: 4 },
      { outer: "x", inner: "A", inward: true, value: zats(50), back: zats(3), count: 2, first: 5, last: 9 },
    ]);
    expect(legsOf(s, weigh(s, all), "A")).toEqual([]);
  });

  it("follows it from the centre to a payee, and shows a bystander's money the way it really went", () => {
    const ledger = told({
      A: [sum("A", "y", 50, 1, 5, 5)],
      y: [sum("A", "y", 50, 1, 5, 5), sum("y", "w", 20, 1, 6, 6), sum("v", "y", 90, 1, 6, 6)],
    });
    const s = build(ledger, { hops: 2, opened: new Set(["y"]) });
    const w = weigh(s, all);
    expect(legsOf(s, w, "w").map((leg) => [leg.inward, leg.value])).toEqual([
      [false, zats(20)],
      [false, zats(50)],
    ]);
    // v paid y, who was paid by A: the two never dealt with each other.
    expect(legsOf(s, w, "v").map((leg) => leg.inward)).toEqual([true, false]);
  });

  it("follows a trail that somebody asked for, though nobody on it was asked and it runs against its side", () => {
    // Most came from x, so it is among the payers. But A paid it as well, and that went on to y and z.
    const ledger = told({ A: [sum("x", "A", 90, 1, 1, 1), sum("A", "x", 7, 1, 2, 2)] });
    const edges = [sum("x", "y", 6, 1, 3, 3), sum("y", "z", 5, 1, 4, 4), sum("y", "elsewhere", 9, 1, 4, 4)];
    ledger.chart({ way: null, graph: { nodes: [], edges, complete: true } });
    const steps = ["A", "x", "y", "z"];
    const trails = new Map(steps.map((id, i) => [id, new Set(steps.filter((_, j) => Math.abs(i - j) === 1))]));
    const s = build(ledger, { trails });
    expect(ids(s)).toEqual(steps);
    expect(flowsOf(s)).toEqual({ "x>A": "trail", "A>x": "trail", "x>y": "trail", "y>z": "trail" });
    expect(legsOf(s, weigh(s, all), "z")).toMatchObject([
      { outer: "z", inner: "y", inward: false, value: zats(5) },
      { outer: "y", inner: "x", inward: false, value: zats(6) },
      { outer: "x", inner: "A", inward: false, value: zats(7), back: zats(90) },
    ]);
  });

  it("shows where most of the money went when none can have gone all the way", () => {
    // A paid x, and x paid z, but z got it before A had paid. So the larger sum counts, which x paid A.
    const ledger = told({
      A: [sum("x", "A", 90, 1, 5, 5), sum("A", "x", 7, 1, 5, 5)],
      x: [sum("x", "z", 6, 1, 2, 2)],
    });
    const s = build(ledger, { hops: 1, trails: new Map([["x", new Set(["z"])]]) });
    expect(legsOf(s, weigh(s, all), "z")).toMatchObject([
      { outer: "z", inward: false, value: zats(6) },
      { outer: "x", inward: true, value: zats(90), back: zats(7) },
    ]);
  });
});
