import { describe, expect, it } from "vitest";
import type { AddressTx, TxKind } from "@/data/contract";
import { Ledger, PROTOCOL, resolveTransfers, SHIELDED, splitEvenly } from "./ledger";

const tx = (
  txid: string,
  delta: number,
  counterparties: string[],
  time = 1000,
  kind: TxKind = "transfer",
): AddressTx => ({
  txid,
  height: time,
  time,
  kind,
  delta: String(delta),
  counterparties,
});

const brief = (list: ReturnType<typeof resolveTransfers>) =>
  list.map((t) => `${t.from}>${t.to} ${t.value}${t.estimated ? " est" : ""}`);

describe("splitEvenly", () => {
  it("adds up to the whole amount", () => {
    expect(splitEvenly(10n, 3)).toEqual([4n, 3n, 3n]);
    expect(splitEvenly(9n, 3)).toEqual([3n, 3n, 3n]);
    expect(splitEvenly(1n, 4)).toEqual([1n, 0n, 0n, 0n]);
    expect(splitEvenly(5n, 0)).toEqual([]);
  });
});

describe("resolveTransfers", () => {
  it("reads direction from the sign of the change", () => {
    const list = resolveTransfers([["A", [tx("t1", 500, ["B"]), tx("t2", -300, ["C"], 2000)]]]);
    expect(brief(list)).toEqual(["B>A 500", "A>C 300"]);
  });

  it("splits an amount evenly between several parties and says it is an estimate", () => {
    const list = resolveTransfers([["A", [tx("t1", -100, ["B", "C", "D"])]]]);
    expect(brief(list)).toEqual(["A>B 34 est", "A>C 33 est", "A>D 33 est"]);
  });

  it("ignores repeated parties, the address itself and changes of zero", () => {
    const list = resolveTransfers([["A", [tx("t1", -100, ["B", "B", "A"]), tx("t2", 0, ["C"]), tx("t3", -5, ["A"])]]]);
    expect(brief(list)).toEqual(["A>B 100"]);
  });

  it("takes block rewards from the protocol", () => {
    const list = resolveTransfers([["A", [tx("t1", 900, [], 1000, "coinbase")]]]);
    expect(brief(list)).toEqual([`${PROTOCOL}>A 900`]);
  });

  it("sends shielded money with no visible party to the shielded pool", () => {
    const list = resolveTransfers([
      [
        "A",
        [
          tx("t1", -70, [], 1000, "shielded"),
          tx("t2", 30, [], 2000, "shielded"),
          tx("t3", -9, ["B"], 3000, "shielded"),
        ],
      ],
    ]);
    expect(brief(list)).toEqual([`A>${SHIELDED} 70`, `${SHIELDED}>A 30`, "A>B 9"]);
  });

  it("counts a transfer once when both sides were read, without the sender's fee", () => {
    const list = resolveTransfers([
      ["A", [tx("t1", -101, ["B"])]],
      ["B", [tx("t1", 100, ["A"])]],
    ]);
    expect(brief(list)).toEqual(["A>B 100"]);
  });

  it("replaces an estimate once the receiver's own record is read, and corrects the others", () => {
    const sender = ["A", [tx("t1", -100, ["B", "C", "D"])]] as const;
    expect(brief(resolveTransfers([sender]))).toEqual(["A>B 34 est", "A>C 33 est", "A>D 33 est"]);
    const list = resolveTransfers([sender, ["B", [tx("t1", 90, ["A"])]]]);
    expect(brief(list)).toEqual(["A>B 90", "A>C 5 est", "A>D 5 est"]);
  });

  it("treats the last open share as exact, unless the list of parties was cut short", () => {
    const b = ["B", [tx("t1", 90, ["A"])]] as const;
    expect(brief(resolveTransfers([["A", [tx("t1", -100, ["B", "C"])]], b]))).toEqual(["A>B 90", "A>C 10"]);
    const four = resolveTransfers([
      ["A", [tx("t1", -100, ["B", "C", "D", "E"])]],
      b,
      ["C", [tx("t1", 4, ["A"])]],
      ["D", [tx("t1", 1, ["A"])]],
    ]);
    expect(brief(four)).toEqual(["A>B 90", "A>C 4", "A>D 1", "A>E 5 est"]);
  });

  it("prefers the record shared by fewer parties when both are split", () => {
    const list = resolveTransfers([
      ["A", [tx("t1", -90, ["B", "C", "D"])]],
      ["B", [tx("t1", 50, ["A", "X"])]],
    ]);
    expect(brief(list)).toContain("A>B 25 est");
    expect(list.filter((t) => t.from === "A" && t.to === "B")).toHaveLength(1);
  });

  it("orders transfers by time", () => {
    const list = resolveTransfers([
      ["A", [tx("late", 1, ["B"], 3000), tx("early", 2, ["C"], 1000), tx("mid", 3, ["D"], 2000)]],
    ]);
    expect(list.map((t) => t.txid)).toEqual(["early", "mid", "late"]);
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
      newest: 3000,
    });
    ledger.add("A", { items: [tx("t2", 2, ["B"], 2000), tx("t1", 1, ["B"], 1000)], next: null });
    expect(ledger.coverage("A")).toMatchObject({ read: 3, total: 3, complete: true, cursor: null, oldest: 1000 });
    expect(brief(ledger.transfers())).toEqual(["B>A 1", "B>A 2", "B>A 3"]);
  });

  it("reports rewards and money without a visible other side", () => {
    const ledger = new Ledger();
    ledger.add("A", {
      items: [
        tx("t1", 900, [], 1, "coinbase"),
        tx("t2", 810, [], 2, "coinbase"),
        tx("t3", -7, [], 3),
        tx("t4", 5, ["B"], 4),
      ],
      next: null,
    });
    expect(ledger.coverage("A")).toMatchObject({
      rewards: { count: 2, value: 1710n },
      unattributed: { count: 1, value: 7n },
    });
    expect(ledger.coverage("B")).toBeNull();
  });

  it("counts rewards read apart without adding them to the history", () => {
    const ledger = new Ledger();
    ledger.add("A", { items: [tx("t1", -5, ["B"], 1000)], next: null });
    ledger.addRewards("A", [tx("r1", 900, [], 2000, "coinbase"), tx("r2", 900, [], 3000, "coinbase")], false);
    expect(ledger.coverage("A")).toMatchObject({
      read: 1,
      others: 1,
      apart: true,
      allRewards: false,
      complete: true,
      newest: 3000,
      rewards: { count: 2, value: 1800n },
    });
    expect(brief(ledger.transfers())).toEqual(["A>B 5", `${PROTOCOL}>A 900`, `${PROTOCOL}>A 900`]);
    // Read again with the pages, a reward is still one.
    ledger.add("A", { items: [tx("r1", 900, [], 2000, "coinbase")], next: null });
    expect(ledger.coverage("A")).toMatchObject({ read: 2, others: 1, rewards: { count: 2, value: 1800n } });
  });
});
