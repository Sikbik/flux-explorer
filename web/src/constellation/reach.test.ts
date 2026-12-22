import { describe, expect, it } from "vitest";
import { Ledger } from "./ledger";
import { explore, type Plan, type ReachOptions } from "./reach";
import { graphAround, type Payment, sourceOf } from "./testkit";
import { ask, type Direction } from "./walk";

const PLAN: Plan = { hops: 4, way: "both", fanout: [10, 5, 5, 5], opened: 10, asks: 50, stars: 500 };

/** What the ledger knows once these addresses were asked. */
async function ledgerOf(payments: Payment[], asked: string[]): Promise<Ledger> {
  const source = sourceOf(payments, { adds: true });
  const ledger = new Ledger();
  for (const address of asked) {
    const step = await ask(source, address, new AbortController().signal);
    if (step.type === "sums") ledger.learn(step.testimony);
  }
  return ledger;
}

/** And what it knows from graphs that follow the money from A this many hops. */
function chartOf(payments: Payment[], hops: number, ...ways: Direction[]): Ledger {
  const ledger = new Ledger();
  for (const way of ways) {
    ledger.chart({ way, graph: graphAround(payments, "A", { hops, direction: way === "sources" ? "in" : "out" }) });
  }
  return ledger;
}

const reachOf = (ledger: Ledger, plan: Partial<Plan> = {}, options: Partial<ReachOptions> = {}) =>
  explore(ledger, {
    focus: "A",
    plan: { ...PLAN, ...plan },
    opened: new Set(),
    closed: new Set(),
    skip: new Set(),
    keep: new Set(),
    isLandmark: () => false,
    rewards: false,
    ...options,
  });
const places = ({ found }: ReturnType<typeof reachOf>) =>
  Object.fromEntries([...found.values()].map(({ id, hop, side, home }) => [id, `${home ?? "-"} ${side * hop}`]));

/** x2 paid x1 paid A paid y1 paid y2, and on the way x1 also paid s, and t also paid y1. */
const CHAIN: Payment[] = [
  ["x2", "x1", 90, 100],
  ["x1", "A", 80, 200],
  ["A", "y1", 70, 300],
  ["y1", "y2", 60, 400],
  ["x1", "s", 50, 500],
  ["t", "y1", 40, 600],
];

describe("explore", () => {
  it("follows the money: payers of payers on one side, payees of payees on the other", async () => {
    const ledger = await ledgerOf(CHAIN, ["A", "x1", "y1"]);
    expect(places(reachOf(ledger, { hops: 2 }))).toEqual({
      A: "- 0",
      x1: "A -1",
      y1: "A 1",
      x2: "x1 -2",
      y2: "y1 2",
    });
  });

  it("goes one way only when asked to", async () => {
    const ledger = await ledgerOf(CHAIN, ["A", "x1", "y1"]);
    expect(Object.keys(places(reachOf(ledger, { way: "sources" })))).toEqual(["A", "x1", "x2"]);
    expect(Object.keys(places(reachOf(ledger, { way: "destinations" })))).toEqual(["A", "y1", "y2"]);
  });

  it("names those to ask next, strongest first and one hop at a time", async () => {
    const ledger = await ledgerOf([...CHAIN, ["w", "A", 500, 200]], ["A"]);
    expect(reachOf(ledger).wanted).toEqual({ hop: 1, addresses: ["w", "x1", "y1"] });
    expect(reachOf(ledger, { way: "sources" }).wanted.addresses).toEqual(["w", "x1"]);
    expect(reachOf(ledger, { hops: 1 }).wanted.addresses).toEqual([]);
    expect(reachOf(ledger, { asks: 2 }).wanted.addresses).toEqual(["w", "x1"]);
    expect(reachOf(ledger, {}, { skip: new Set(["w"]) }).wanted.addresses).toEqual(["x1", "y1"]);
    expect(reachOf(ledger, {}, { closed: new Set(["w"]) }).wanted.addresses).toEqual(["x1", "y1"]);
  });

  it("is content with a graph that went the same way as the trail", () => {
    const [back, on] = [chartOf(CHAIN, 3, "sources"), chartOf(CHAIN, 3, "destinations")];
    // Both know everybody who dealt with A, but each only one side of them.
    expect(reachOf(back, { way: "sources" }).wanted.addresses).toEqual([]);
    expect(Object.keys(places(reachOf(back, { way: "sources" })))).toEqual(["A", "x1", "x2"]);
    expect(reachOf(on, { way: "destinations" }).wanted.addresses).toEqual([]);
    const both = reachOf(chartOf(CHAIN, 3, "sources", "destinations"), { hops: 3 });
    expect(both.wanted.addresses).toEqual([]);
    expect(places(both)).toEqual({ A: "- 0", x1: "A -1", y1: "A 1", x2: "x1 -2", y2: "y1 2" });
    // One hop short, whoever is at the end still has to say who is behind them.
    const short = reachOf(chartOf(CHAIN, 2, "sources", "destinations"), { hops: 3 });
    expect(short.wanted).toMatchObject({ hop: 2, addresses: ["x2", "y2"] });
  });

  it("shows at once what a graph knows of an opened star", () => {
    const ledger = chartOf(CHAIN, 2, "sources");
    const { found, wanted } = reachOf(ledger, { way: "sources" }, { opened: new Set(["x1"]) });
    expect(found.get("x1")).toMatchObject({ byHand: true, followed: true });
    expect(found.get("x2")).toMatchObject({ home: "x1", hop: 2 });
    // The walk leaves it alone, since it is asked by whoever opened it.
    expect(wanted.addresses).toEqual(["x2"]);
  });

  it("leaves out money that moved at the wrong time to be part of the trail", async () => {
    const payments: Payment[] = [
      ["x1", "A", 80, 200],
      ["late", "x1", 900, 201],
      ["early", "x1", 5, 199],
      ["A", "y1", 70, 300],
      ["y1", "before", 900, 299],
      ["y1", "after", 5, 301],
    ];
    const ledger = await ledgerOf(payments, ["A", "x1", "y1"]);
    expect(Object.keys(places(reachOf(ledger))).sort()).toEqual(["A", "after", "early", "x1", "y1"]);
  });

  it("shows fewer around each address the further out it is", async () => {
    const star = (hub: string, n: number, time: number): Payment[] =>
      Array.from({ length: n }, (_, i) => [hub, `${hub}${i}`, 100 - i, time]);
    const payments = [...star("A", 20, 100), ...star("A0", 20, 200), ...star("A00", 20, 300)];
    const ledger = await ledgerOf(payments, ["A", "A0", "A00"]);
    const { found } = reachOf(ledger, { way: "destinations", fanout: [6, 4, 2, 1] });
    const count = (hop: number) => [...found.values()].filter((one) => one.hop === hop).length;
    expect([1, 2, 3].map(count)).toEqual([6, 4, 2]);
    expect(found.has("A05")).toBe(false);
  });

  it("gives payers and payees half the places each, as far as they can fill them", async () => {
    const payments: Payment[] = [
      ...Array.from({ length: 20 }, (_, i): Payment => ["A", `out${i}`, 1000 - i]),
      ...Array.from({ length: 2 }, (_, i): Payment => [`in${i}`, "A", 1 + i]),
    ];
    const { found } = reachOf(await ledgerOf(payments, ["A"]), { fanout: [8] });
    const names = [...found.keys()].slice(1);
    expect(names.filter((name) => name.startsWith("in"))).toHaveLength(2);
    expect(names.filter((name) => name.startsWith("out"))).toHaveLength(6);
  });

  it("stops at the star budget and says so", async () => {
    const payments: Payment[] = [
      ["A", "B", 50, 1],
      ...Array.from({ length: 5 }, (_, i): Payment => ["B", `b${i}`, 10 - i, 2]),
    ];
    const ledger = await ledgerOf(payments, ["A", "B"]);
    expect(reachOf(ledger).full).toBe(false);
    const tight = reachOf(ledger, { stars: 4 });
    expect(tight.full).toBe(true);
    expect([...tight.found.keys()]).toEqual(["A", "B", "b0", "b1"]);
  });

  it("does not go on from an address that deals with crowds, unless it was opened by hand", async () => {
    const payments: Payment[] = [
      ["exchange", "A", 50, 1000],
      ...Array.from({ length: 510 }, (_, i): Payment => [`c${i}`, "exchange", 600 - i, 500]),
    ];
    const ledger = await ledgerOf(payments, ["A", "exchange"]);
    const closed = reachOf(ledger);
    expect(closed.found.get("exchange")).toMatchObject({ busy: true, followed: false });
    expect(closed.found.size).toBe(2);
    const opened = reachOf(ledger, {}, { opened: new Set(["exchange"]) });
    expect(opened.found.get("exchange")).toMatchObject({ busy: true, followed: true, byHand: true });
    expect(opened.found.size).toBe(12);
    expect(opened.found.get("exchange")!.rest).toHaveLength(90);
  });

  it("shows everyone an opened star deals with, whichever way the money ran, but does not follow bystanders", async () => {
    const ledger = await ledgerOf(CHAIN, ["A", "x1"]);
    const reach = reachOf(ledger, { hops: 3 }, { opened: new Set(["x1"]) });
    expect(reach.found.get("s")).toMatchObject({ home: "x1", hop: 2, linked: false });
    // x1 paid s, but nothing of that ever got to A.
    expect(reach.wanted.addresses).toEqual(["y1"]);
    expect(reachOf(await ledgerOf(CHAIN, ["A", "x1", "y1"]), {}, { opened: new Set(["x1"]) }).wanted.addresses).toEqual(
      ["x2", "y2"],
    );
  });

  it("folds what is left around the centre, but never just one or two", async () => {
    const payments = Array.from({ length: 12 }, (_, i): Payment => ["A", `p${i}`, 100 - i]);
    const ledger = await ledgerOf(payments, ["A"]);
    expect(reachOf(ledger, { fanout: [9] }).found.get("A")!.rest).toEqual(["p9", "p10", "p11"]);
    expect(reachOf(ledger, { fanout: [10] }).found.get("A")!.rest).toEqual([]);
    const kept = reachOf(ledger, { fanout: [6] }, { keep: new Set(["p10"]), isLandmark: (a) => a === "p11" });
    expect(kept.found.get("A")!.rest).toEqual(["p6", "p7", "p8", "p9"]);
  });

  it("keeps a trail that somebody asked for together, from whichever end it is seen", async () => {
    const ledger = await ledgerOf(CHAIN, ["A", "x1", "y1"]);
    const trails = new Map([
      ["A", new Set(["x1"])],
      ["x1", new Set(["A", "s"])],
      ["s", new Set(["x1"])],
    ]);
    // Neither far enough nor in the direction of the map, and s only got money from a payer.
    const { found } = reachOf(ledger, { hops: 1, way: "destinations" }, { trails });
    expect(["x1", "s"].map((id) => found.get(id))).toMatchObject([
      { hop: 1, home: "A" },
      { hop: 2, home: "x1", linked: false, followed: false },
    ]);
    const back = reachOf(ledger, { hops: 1 }, { focus: "s", trails }).found;
    expect(["x1", "A"].map((id) => back.get(id))).toMatchObject([
      { hop: 1, home: "s" },
      { hop: 2, home: "x1" },
    ]);
  });

  it("puts an address the centre passed over where it is closest, once it matters further out", async () => {
    const payments: Payment[] = [
      ["A", "B", 100, 1],
      ["A", "C", 90, 1],
      ...["small", "p1", "p2", "p3"].map((to): Payment => ["A", to, 1, 1]),
      ["B", "small", 80, 2],
    ];
    const plan = { fanout: [2, 5] };
    expect(reachOf(await ledgerOf(payments, ["A"]), plan).found.has("small")).toBe(false);
    const { found } = reachOf(await ledgerOf(payments, ["A", "B"]), plan);
    expect(found.get("small")).toMatchObject({ hop: 1, home: "A" });
    expect(found.get("A")!.rest).toEqual(["p1", "p2", "p3"]);
  });
});
