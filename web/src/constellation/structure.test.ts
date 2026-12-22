import { describe, expect, it } from "vitest";
import type { AddressTx, TxKind } from "@/data/contract";
import { Ledger, PROTOCOL } from "./ledger";
import { buildStructure, foldId, payments, type StructureOptions, transfersOf, weigh } from "./structure";

const FLUX = 100_000_000;
let serial = 0;
const tx = (flux: number, counterparties: string[], time = 1000, kind: TxKind = "transfer"): AddressTx => ({
  txid: `t${++serial}`,
  height: time,
  time,
  kind,
  delta: String(Math.round(flux * FLUX)),
  counterparties,
});

function ledgerOf(histories: Record<string, AddressTx[]>): Ledger {
  const ledger = new Ledger();
  for (const [address, items] of Object.entries(histories)) ledger.add(address, { items, next: null });
  return ledger;
}

const build = (ledger: Ledger, options: Partial<StructureOptions> & { hubs: string[] }) =>
  buildStructure(ledger.transfers(), {
    focus: options.hubs[0]!,
    rewards: false,
    limit: () => 24,
    keep: new Set(),
    isLandmark: () => false,
    ...options,
  });

const flowNames = (s: ReturnType<typeof build>) => s.flows.map((f) => `${s.stars[f.from]!.id}>${s.stars[f.to]!.id}`);
const all = { window: null, min: 0n };

describe("buildStructure", () => {
  it("makes a star per address and a flow per direction", () => {
    const s = build(ledgerOf({ A: [tx(5, ["B"]), tx(-2, ["B"]), tx(-9, ["C"])] }), { hubs: ["A"] });
    expect(s.stars.map((star) => star.id)).toEqual(["A", "C", "B"]);
    expect(flowNames(s).sort()).toEqual(["A>B", "A>C", "B>A"]);
    const b = s.stars[s.indexOf.get("B")!]!;
    expect(b.home).toBe("A");
    expect(b.balance).toBeCloseTo(3 / 7);
    expect(s.stars[s.indexOf.get("C")!]!.balance).toBe(-1);
  });

  it("folds the smallest counterparties into one bubble per direction", () => {
    const history = [
      ...Array.from({ length: 10 }, (_, i) => tx(-(100 - i), [`out${i}`])),
      ...Array.from({ length: 6 }, (_, i) => tx(10 - i, [`in${i}`])),
    ];
    const s = build(ledgerOf({ A: history }), { hubs: ["A"], limit: () => 6 });
    const folds = s.stars.filter((star) => star.kind === "fold");
    expect(folds.map((f) => [f.id, f.members.length])).toEqual([
      [foldId("A", "in"), 6],
      [foldId("A", "out"), 4],
    ]);
    expect(s.foldOf.get("out9")).toBe(foldId("A", "out"));
    expect(s.indexOf.has("out9")).toBe(false);
    // Everything is still accounted for, whether it is folded or not.
    const w = weigh(s, all);
    expect(w.totals.relationships).toBe(16);
    expect(w.stars[s.indexOf.get(foldId("A", "in"))!]!.members).toBe(6);
  });

  it("does not fold one or two addresses, on either side", () => {
    const history = [
      ...Array.from({ length: 12 }, (_, i) => tx(-(100 - i), [`out${i}`])),
      tx(2, ["in0"]),
      tx(1, ["in1"]),
    ];
    const s = build(ledgerOf({ A: history }), { hubs: ["A"], limit: () => 8 });
    expect(s.stars.filter((star) => star.kind === "fold").map((star) => star.id)).toEqual([foldId("A", "out")]);
    expect(s.indexOf.has("in1")).toBe(true);
    expect(s.stars).toHaveLength(12);
  });

  it("never folds stars that are kept, landmarks, or addresses that link two hubs", () => {
    const small = Array.from({ length: 12 }, (_, i) => tx(-(20 - i), [`p${i}`]));
    const ledger = ledgerOf({ A: [tx(-500, ["B"]), ...small], B: [tx(3, ["p11"])] });
    const s = build(ledger, {
      hubs: ["A", "B"],
      limit: () => 3,
      keep: new Set(["p9"]),
      isLandmark: (a) => a === "p10",
    });
    for (const id of ["p9", "p10", "p11"]) expect(s.indexOf.has(id)).toBe(true);
    expect(s.indexOf.has("p8")).toBe(false);
    expect(s.stars[s.indexOf.get("p11")!]).toMatchObject({ home: "A", bridges: ["B"] });
  });

  it("leaves block rewards out until they are asked for", () => {
    const ledger = ledgerOf({ A: [tx(9, [], 1, "coinbase"), tx(-4, ["B"], 2)] });
    const without = build(ledger, { hubs: ["A"] });
    expect(without.stars.map((star) => star.id)).toEqual(["A", "B"]);
    expect([...without.flowOf]).toEqual([-1, 0]);
    expect(weigh(without, all).stars[0]).toMatchObject({ received: 0n, sent: 400_000_000n });
    const withRewards = build(ledger, { hubs: ["A"], rewards: true });
    expect(withRewards.stars.map((star) => star.kind)).toEqual(["address", "protocol", "address"]);
    expect(flowNames(withRewards)).toContain(`${PROTOCOL}>A`);
  });

  it("attaches an opened star to the hub it deals with most", () => {
    const ledger = ledgerOf({ A: [tx(-50, ["B"]), tx(-5, ["C"])], B: [tx(-40, ["C"])], C: [tx(-1, ["D"])] });
    const s = build(ledger, { hubs: ["A", "B", "C"] });
    expect(s.stars[s.indexOf.get("C")!]).toMatchObject({ hub: true, home: "B" });
    expect(s.stars[s.indexOf.get("D")!]).toMatchObject({ hub: false, home: "C" });
  });
});

describe("weigh", () => {
  const ledger = ledgerOf({
    A: [tx(10, ["B"], 100), tx(-4, ["B"], 200), tx(-1, ["C"], 300), tx(-7, ["D", "E"], 400)],
  });
  const s = build(ledger, { hubs: ["A"] });

  it("adds up what each star received and sent", () => {
    const w = weigh(s, all);
    expect(w.stars[0]).toMatchObject({
      received: 1_000_000_000n,
      sent: 1_200_000_000n,
      count: 5,
      first: 100,
      last: 400,
    });
    expect(w.totals).toEqual({ value: 2_200_000_000n, transfers: 5, relationships: 4 });
    const toD = w.flows[flowNames(s).indexOf("A>D")]!;
    expect(toD).toMatchObject({ value: 350_000_000n, estimated: true });
  });

  it("keeps to a time window, both ends included", () => {
    const w = weigh(s, { window: { from: 200, to: 300 }, min: 0n });
    expect(w.totals).toMatchObject({ transfers: 2, relationships: 2 });
    expect(w.stars[s.indexOf.get("D")!]!.count).toBe(0);
  });

  it("hides relationships that moved less than the minimum in total", () => {
    const w = weigh(s, { window: null, min: 350_000_000n });
    expect(w.stars[s.indexOf.get("C")!]!.count).toBe(0);
    expect(w.stars[s.indexOf.get("B")!]!.count).toBe(2);
    expect(w.stars[s.indexOf.get("D")!]!.count).toBe(1);
    // The minimum applies to what is left in the window.
    expect(weigh(s, { window: { from: 200, to: 300 }, min: 500_000_000n }).totals.transfers).toBe(0);
  });
});

describe("payments and transfersOf", () => {
  const ledger = ledgerOf({
    A: [tx(10, ["B"], 100), tx(-4, ["B"], 200), ...Array.from({ length: 5 }, (_, i) => tx(-1, [`s${i}`], 300 + i))],
  });
  const s = build(ledger, { hubs: ["A"], limit: () => 1 });
  const w = weigh(s, all);

  it("lists who paid whom, folded addresses one by one", () => {
    const list = payments(s, w.passes);
    expect(list).toHaveLength(7);
    expect(list[0]).toMatchObject({ from: "B", to: "A", value: 1_000_000_000n, count: 1, first: 100 });
    expect(list[1]).toMatchObject({ from: "A", to: "B", value: 400_000_000n });
    expect(list.filter((p) => p.to.startsWith("s"))).toHaveLength(5);
  });

  it("finds the transfers of a star, a fold, or between two stars", () => {
    expect(transfersOf(s, w.passes, "A")).toHaveLength(7);
    expect(transfersOf(s, w.passes, "A", "B").map((t) => t.time)).toEqual([200, 100]);
    expect(transfersOf(s, w.passes, foldId("A", "out"))).toHaveLength(5);
    expect(transfersOf(s, w.passes, "nobody")).toEqual([]);
  });
});
