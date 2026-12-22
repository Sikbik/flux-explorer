import { describe, expect, it } from "vitest";
import type { AddressTx, GraphEdge } from "@/data/contract";
import { byTime, Ledger, PROTOCOL, SHIELDED, splitEvenly } from "./ledger";
import { tx as entry } from "./testkit";
import { testimonyOf } from "./walk";
import type { Way } from "./way";

/** Amounts in zatoshis, so shares are easy to follow. */
const tx = (
  txid: string,
  delta: number,
  counterparties: string[],
  time = 1000,
  kind: AddressTx["kind"] = "transfer",
) => ({ ...entry(0, counterparties, time, { txid, kind }), delta: String(delta) });

function ledgerOf(histories: Record<string, AddressTx[]>): Ledger {
  const ledger = new Ledger();
  for (const [address, items] of Object.entries(histories)) ledger.add(address, { items, next: null });
  return ledger;
}

/** Every transfer in the books of these addresses, once, oldest first. */
const movesOf = (ledger: Ledger, ...addresses: string[]) => {
  const ties = new Set(addresses.flatMap((address) => [...ledger.book(address).values()]));
  return [...ties].flatMap((tie) => tie.transfers).sort((x, y) => byTime(x, y) || (x.to < y.to ? -1 : 1));
};
const brief = (histories: Record<string, AddressTx[]>) =>
  movesOf(ledgerOf(histories), ...Object.keys(histories)).map(
    (t) => `${t.from}>${t.to} ${t.value}${t.estimated ? " est" : ""}`,
  );

describe("splitEvenly", () => {
  it("adds up to the whole amount", () => {
    expect(splitEvenly(10n, 3)).toEqual([4n, 3n, 3n]);
    expect(splitEvenly(9n, 3)).toEqual([3n, 3n, 3n]);
    expect(splitEvenly(1n, 4)).toEqual([1n, 0n, 0n, 0n]);
    expect(splitEvenly(5n, 0)).toEqual([]);
  });
});

describe("transfers in a history", () => {
  it("take their direction from the sign of the change", () => {
    expect(brief({ A: [tx("t1", 500, ["B"]), tx("t2", -300, ["C"], 2000)] })).toEqual(["B>A 500", "A>C 300"]);
  });

  it("split an amount evenly between several parties and say it is an estimate", () => {
    expect(brief({ A: [tx("t1", -100, ["B", "C", "D"])] })).toEqual(["A>B 34 est", "A>C 33 est", "A>D 33 est"]);
  });

  it("ignore repeated parties, the address itself and changes of zero", () => {
    expect(brief({ A: [tx("t1", -100, ["B", "B", "A"]), tx("t2", 0, ["C"]), tx("t3", -5, ["A"])] })).toEqual([
      "A>B 100",
    ]);
  });

  it("take block rewards from the protocol", () => {
    expect(brief({ A: [tx("t1", 900, [], 1000, "coinbase")] })).toEqual([`${PROTOCOL}>A 900`]);
  });

  it("send shielded money with no visible party to the shielded pool", () => {
    const list = [
      tx("t1", -70, [], 1000, "shielded"),
      tx("t2", 30, [], 2000, "shielded"),
      tx("t3", -9, ["B"], 3000, "shielded"),
    ];
    expect(brief({ A: list })).toEqual([`A>${SHIELDED} 70`, `${SHIELDED}>A 30`, "A>B 9"]);
  });

  it("count once when both sides were read, without the sender's fee", () => {
    expect(brief({ A: [tx("t1", -101, ["B"])], B: [tx("t1", 100, ["A"])] })).toEqual(["A>B 100"]);
  });

  it("replace an estimate once the receiver's own record is read, and correct the others", () => {
    const A = [tx("t1", -100, ["B", "C", "D"])];
    expect(brief({ A, B: [tx("t1", 90, ["A"])] })).toEqual(["A>B 90", "A>C 5 est", "A>D 5 est"]);
  });

  it("treat the last open share as exact, unless the list of parties was cut short", () => {
    const B = [tx("t1", 90, ["A"])];
    expect(brief({ A: [tx("t1", -100, ["B", "C"])], B })).toEqual(["A>B 90", "A>C 10"]);
    const A = [tx("t1", -100, ["B", "C", "D", "E"])];
    expect(brief({ A, B, C: [tx("t1", 4, ["A"])], D: [tx("t1", 1, ["A"])] })).toEqual([
      "A>B 90",
      "A>C 4",
      "A>D 1",
      "A>E 5 est",
    ]);
  });

  it("prefer the record shared by fewer parties when both are split", () => {
    const list = brief({ A: [tx("t1", -90, ["B", "C", "D"])], B: [tx("t1", 50, ["A", "X"])] });
    expect(list.filter((line) => line.startsWith("A>B"))).toEqual(["A>B 25 est"]);
  });
});

const seen = (height: number) => ({ height, time: height });
const edge = (from: string, to: string, value: number, txCount: number, first: number, last: number): GraphEdge => ({
  from,
  to,
  value: String(value),
  txCount,
  firstSeen: seen(first),
  lastSeen: seen(last),
});
const tell = (ledger: Ledger, address: string, ...edges: GraphEdge[]) =>
  ledger.learn({ address, counterparties: edges.length, edges, next: null });
/** A graph that follows the money one way. Whoever is in `expanded` brought others along. */
const chart = (ledger: Ledger, way: Way | null, expanded: string[], ...edges: GraphEdge[]) =>
  ledger.chart({
    way,
    graph: {
      nodes: [...new Set(edges.flatMap(({ from, to }) => [from, to]))].map((address, hop) => ({
        address,
        hop,
        balance: String(hop * 7),
        txCount: 9,
        counterparties: 300,
        expanded: expanded.includes(address),
      })),
      edges,
      complete: true,
    },
  });
const tieOf = (ledger: Ledger, a: string, b: string) => ledger.book(a).get(b)!;

describe("sums", () => {
  it("are money that moved between two dates", () => {
    const ledger = new Ledger();
    tell(ledger, "A", edge("B", "A", 500, 3, 100, 900));
    expect(tieOf(ledger, "A", "B")).toMatchObject({
      a: "A",
      b: "B",
      transfers: [],
      lumps: [{ paid: 0n, back: 500n, count: 3, first: 100, last: 900 }],
      count: 3,
      first: 100,
      last: 900,
    });
    expect(tieOf(ledger, "B", "A")).toBe(tieOf(ledger, "A", "B"));
  });

  it("of both sides are never added up: whoever counted more transactions knows more", () => {
    const ledger = new Ledger();
    tell(ledger, "A", edge("A", "B", 500, 3, 400, 900));
    tell(ledger, "B", edge("A", "B", 800, 5, 100, 900));
    expect(tieOf(ledger, "A", "B").lumps).toEqual([{ paid: 800n, back: 0n, count: 5, first: 100, last: 900 }]);
  });

  it("lose what was read as single transactions, so nothing counts twice", () => {
    const ledger = new Ledger();
    tell(ledger, "A", edge("A", "B", 1000, 4, 100, 900), edge("B", "A", 50, 1, 500, 500));
    ledger.add("A", { items: [tx("t9", -300, ["B"], 900), tx("t5", 50, ["B"], 500)], next: "more" });
    const tie = tieOf(ledger, "A", "B");
    expect(tie.lumps).toMatchObject([{ paid: 700n, back: 0n, count: 3 }]);
    expect(tie.transfers.map((t) => t.value)).toEqual([50n, 300n]);
    expect(tie.count).toBe(5);
    ledger.add("A", {
      items: [tx("t4", -200, ["B"], 400), tx("t2", -400, ["B"], 200), tx("t1", -100, ["B"], 100)],
      next: null,
    });
    expect(tieOf(ledger, "A", "B")).toMatchObject({ lumps: [], count: 5 });
    expect(tieOf(ledger, "A", "B").paid).toBeCloseTo(1000 / 1e8, 12);
  });

  it("put an even split right, because they know who paid how much of a shared transaction", () => {
    const ledger = new Ledger();
    tell(ledger, "A", edge("A", "B", 90, 1, 100, 100), edge("A", "C", 10, 1, 100, 100));
    ledger.add("A", { items: [tx("t1", -100, ["B", "C"], 100)], next: null });
    expect(tieOf(ledger, "A", "B").transfers).toMatchObject([{ value: 90n, estimated: true }]);
    expect(tieOf(ledger, "A", "C").transfers).toMatchObject([{ value: 10n, estimated: true }]);
  });

  it("leave out the fee, which is part of what a sender has on record", () => {
    const ledger = new Ledger();
    tell(ledger, "A", edge("A", "B", 900, 2, 100, 900));
    ledger.add("A", { items: [tx("t2", -503, ["B"], 900)], next: "more" });
    // One is missing, so the difference may have moved in that one.
    expect(tieOf(ledger, "A", "B")).toMatchObject({ transfers: [{ value: 503n }], lumps: [{ paid: 397n }] });
    ledger.add("A", { items: [tx("t1", -400, ["B"], 100)], next: null });
    const tie = tieOf(ledger, "A", "B");
    expect(tie.transfers.map(({ value, estimated }) => [value, estimated])).toEqual([
      [398n, false],
      [502n, false],
    ]);
    expect(tie.lumps).toEqual([]);
  });

  it("do not cover transactions from after they end", () => {
    const ledger = new Ledger();
    tell(ledger, "A", edge("A", "B", 900, 2, 100, 900));
    // Two were read, but one of them is newer than the sum, so one of the two it speaks of is still missing.
    ledger.add("A", { items: [tx("t3", -700, ["B"], 950), tx("t2", -500, ["B"], 900)], next: "more" });
    const tie = tieOf(ledger, "A", "B");
    expect(tie.transfers.map(({ value }) => value)).toEqual([500n, 700n]);
    expect(tie.lumps).toMatchObject([{ paid: 400n, count: 1 }]);
    expect(tie.count).toBe(3);
  });

  it("do not cover transactions from before they begin", () => {
    const ledger = new Ledger();
    tell(ledger, "A", edge("A", "B", 100, 2, 500, 900));
    ledger.add("B", { items: [tx("t9", 60, ["A"], 900), tx("t1", 7, ["A"], 100)], next: null });
    const tie = tieOf(ledger, "A", "B");
    expect(tie.lumps).toMatchObject([{ paid: 40n, count: 1 }]);
    expect(tie).toMatchObject({ count: 3, first: 100, last: 900 });
  });
});

describe("graphs", () => {
  it("say all that went between two of those in them, however often they are told", () => {
    const ledger = new Ledger();
    const edges = [edge("B", "A", 500, 3, 100, 900), edge("A", "B", 200, 2, 100, 900), edge("C", "B", 5, 1, 1, 1)];
    for (const way of ["sources", "destinations", null] as const) chart(ledger, way, ["A"], ...edges);
    expect(tieOf(ledger, "A", "B").lumps).toEqual([{ paid: 200n, back: 500n, count: 5, first: 100, last: 900 }]);
    // What they do not mention did not happen: C never got anything from B.
    ledger.add("B", { items: [tx("t2", -8, ["C", "D"], 1)], next: null });
    expect(tieOf(ledger, "B", "C")).toMatchObject({ paid: 0, lumps: [] });
  });

  it("are not added to what an address says itself", () => {
    const ledger = new Ledger();
    chart(ledger, "sources", ["A"], edge("B", "A", 500, 3, 100, 900), edge("A", "B", 200, 2, 100, 900));
    // Here the transactions of both directions count as those of the stronger one.
    tell(ledger, "B", edge("B", "A", 500, 5, 100, 900), edge("A", "B", 200, 0, 100, 900));
    expect(tieOf(ledger, "A", "B").lumps).toEqual([{ paid: 200n, back: 500n, count: 5, first: 100, last: 900 }]);
  });

  it("make an address known in the direction they followed, but do not replace asking it", () => {
    const ledger = new Ledger();
    chart(ledger, "sources", ["A", "B"], edge("B", "A", 500, 3, 100, 900), edge("C", "B", 5, 1, 1, 1));
    expect(["sources", "destinations", "both", undefined].map((way) => ledger.knows("B", way as "both"))).toEqual([
      true,
      false,
      false,
      true,
    ]);
    chart(ledger, "destinations", ["B"], edge("B", "D", 1, 1, 1, 1));
    expect(ledger.knows("B", "both")).toBe(true);
    expect(ledger.heard("B")).toBe(false);
    // At the last step nobody brought anyone along, but it is known how many there would be, and what it holds.
    expect(ledger.knows("C")).toBe(false);
    expect(ledger.circle("C")).toMatchObject({ total: 300, named: 1 });
    expect([ledger.balance("C"), ledger.balance("nobody")]).toEqual([14n, null]);
    // One that is only there for the ties brings along too few to go by.
    chart(ledger, null, ["C"], edge("C", "B", 5, 1, 1, 1));
    expect(ledger.knows("C")).toBe(false);
  });
});

describe("graphs that know the months", () => {
  const at = (date: string) => Date.parse(`${date}T00:00:00Z`) / 1000;
  const moment = (date: string) => ({ height: at(date), time: at(date) });
  /** B paid A 100 in January and 300 in March, and got 50 back in March. */
  const edges = (): GraphEdge[] => {
    const seen = { firstSeen: moment("2026-01-10"), lastSeen: moment("2026-03-20") };
    return [
      {
        ...{ from: "B", to: "A", value: "400", txCount: 4, ...seen },
        months: [
          { month: "2026-01", value: "100", txCount: 1 },
          { month: "2026-03", value: "300", txCount: 3 },
        ],
      },
      { from: "A", to: "B", value: "50", txCount: 1, ...seen, months: [{ month: "2026-03", value: "50", txCount: 1 }] },
    ];
  };

  it("cut a sum into months, as far as the two dealt with each other in them", () => {
    const ledger = new Ledger();
    chart(ledger, "both", ["A"], ...edges());
    const tie = tieOf(ledger, "A", "B");
    expect(tie.lumps).toEqual([
      { paid: 0n, back: 100n, count: 1, first: at("2026-01-10"), last: at("2026-02-01") - 1 },
      { paid: 50n, back: 300n, count: 4, first: at("2026-03-01"), last: at("2026-03-20") },
    ]);
    expect(tie).toMatchObject({ count: 5, first: at("2026-01-10"), last: at("2026-03-20") });
    // A graph without months, or what somebody says themselves, has the same sums but knows less about them.
    chart(ledger, "sources", ["A"], ...edges().map(({ months: _, ...edge }) => edge));
    tell(ledger, "B", ...edges().map(({ months: _, ...edge }) => edge));
    expect(tieOf(ledger, "A", "B").lumps).toEqual(tie.lumps);
  });

  it("lose what was read as single transactions in the month these were in", () => {
    const ledger = new Ledger();
    chart(ledger, "both", ["A"], ...edges());
    const march = (day: number) => at(`2026-03-${day}`);
    ledger.add("A", { items: [tx("t5", 120, ["B"], march(20)), tx("t4", -50, ["B"], march(19))], next: "more" });
    expect(tieOf(ledger, "A", "B").lumps.map(({ paid, back, count }) => [paid, back, count])).toEqual([
      [0n, 100n, 1],
      [0n, 180n, 2],
    ]);
    // Even splits of March give way to what is known about March, whatever there is in January.
    ledger.add("A", { items: [tx("t3", 90, ["B"], march(18)), tx("t2", 400, ["B", "C"], march(17))], next: "more" });
    const tie = tieOf(ledger, "A", "B");
    expect(tie.transfers.map(({ value }) => value)).toEqual([90n, 90n, 50n, 120n]);
    expect(tie.lumps).toMatchObject([{ back: 100n, count: 1 }]);
    expect(tie.count).toBe(5);
  });
});

describe("Ledger", () => {
  it("merges overlapping pages and keeps the cursor to read on from", () => {
    const ledger = new Ledger();
    ledger.add("A", { items: [tx("t3", 3, ["B"], 3000), tx("t2", 2, ["B"], 2000)], next: "p2", total: 3 });
    expect(ledger.coverage("A")).toMatchObject({
      read: 2,
      total: 3,
      complete: false,
      cursor: "p2",
      oldest: 2000,
    });
    ledger.add("A", { items: [tx("t2", 2, ["B"], 2000), tx("t1", 1, ["B"], 1000)], next: null });
    expect(ledger.coverage("A")).toMatchObject({ read: 3, total: 3, complete: true, cursor: null, oldest: 1000 });
    expect(movesOf(ledger, "A").map((t) => t.txid)).toEqual(["t1", "t2", "t3"]);
  });

  it("only makes those ties again that have news", () => {
    const ledger = ledgerOf({ A: [tx("t1", 1, ["B"]), tx("t2", 1, ["C"])] });
    const [b, c] = [tieOf(ledger, "A", "B"), tieOf(ledger, "A", "C")];
    ledger.add("A", { items: [tx("t3", 1, ["C"], 3000)], next: null });
    expect(tieOf(ledger, "A", "B")).toBe(b);
    expect(tieOf(ledger, "A", "C")).not.toBe(c);
    expect(tieOf(ledger, "A", "C").count).toBe(2);
  });

  it("reports rewards and money without a visible other side", () => {
    const items = [
      tx("t1", 900, [], 1, "coinbase"),
      tx("t2", 810, [], 2, "coinbase"),
      tx("t3", -7, [], 3),
      tx("t4", 5, ["B"], 4),
    ];
    const ledger = ledgerOf({ A: items });
    expect(ledger.coverage("A")).toMatchObject({
      rewards: { count: 2, value: 1710n },
      unattributed: { count: 1, value: 7n },
    });
    expect(ledger.coverage("B")).toBeNull();
  });

  it("counts rewards read apart without adding them to the history", () => {
    const ledger = ledgerOf({ A: [tx("t1", -5, ["B"], 1000)] });
    ledger.addRewards("A", [tx("r1", 900, [], 500, "coinbase"), tx("r2", 900, [], 3000, "coinbase")], false);
    expect(ledger.coverage("A")).toMatchObject({
      read: 1,
      others: 1,
      apart: true,
      allRewards: false,
      complete: true,
      // How far back the rewards go says nothing about everything else.
      oldest: 1000,
      rewards: { count: 2, value: 1800n },
    });
    expect(movesOf(ledger, "A").map((t) => t.value)).toEqual([900n, 5n, 900n]);
    // Read again with the pages, a reward is still one.
    ledger.add("A", { items: [tx("r1", 900, [], 500, "coinbase")], next: null });
    expect(ledger.coverage("A")).toMatchObject({ read: 2, others: 1, rewards: { count: 2, value: 1800n } });
  });

  it("says with how many others an address deals, and how that is known", () => {
    const ledger = new Ledger();
    expect(ledger.circle("A")).toBeNull();
    const item = { address: "B", received: "5", sent: "0", txCount: 1, firstSeen: seen(1), lastSeen: seen(1) };
    ledger.learn(testimonyOf("A", { txs: 1000, complete: false, total: 335, items: [item] }));
    expect(ledger.circle("A")).toEqual({ total: 335, named: 1, newest: 1000 });
    expect(ledger.knows("A")).toBe(true);
    // B is in A's book, but was never asked itself.
    expect(ledger.knows("B")).toBe(false);
    expect(ledger.circle("B")).toBeNull();
    ledger.add("C", { items: [entry(1, ["D"]), entry(1, ["E"])], next: "more" });
    expect(ledger.circle("C")).toEqual({ total: 2, named: 2, newest: 2 });
  });
});
