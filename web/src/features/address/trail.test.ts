import { describe, expect, it } from "vitest";
import type { AddressSummary, AddressTx } from "@/data/contract";
import { recorded, thin, trail } from "./trail";

const summary = (balance: number, lastHeight: number | null): AddressSummary => ({
  address: "A",
  balance: String(balance),
  received: "0",
  sent: "0",
  txCount: 0,
  utxoCount: 0,
  firstSeen: null,
  lastSeen: lastHeight === null ? null : { height: lastHeight, time: lastHeight },
  rank: null,
});

const tx = (txid: string, delta: number, height: number | null, time = height ?? 0): AddressTx => ({
  txid,
  height,
  time,
  kind: "transfer",
  delta: String(delta),
  counterparties: [],
});

const flux = (n: number) => n * 1e8;

describe("trail", () => {
  it("walks back from the current balance, newest transaction first", () => {
    const { points, after } = trail(
      summary(flux(7), 30),
      [tx("c", -flux(3), 30), tx("b", flux(5), 20), tx("a", flux(5), 10)],
      40,
    );
    expect(points).toEqual([
      { t: 9, v: [0] },
      { t: 10, v: [5] },
      { t: 20, v: [10] },
      { t: 30, v: [7] },
      { t: 40, v: [7] },
    ]);
    expect(after.get("b")).toBe(BigInt(flux(10)));
  });

  it("leaves out pending transactions and blocks the summary has not seen", () => {
    const { points, after } = trail(
      summary(flux(5), 10),
      [tx("p", flux(1), null, 50), tx("new", flux(2), 11), tx("a", flux(5), 10)],
      10,
    );
    expect(points).toEqual([
      { t: 9, v: [0] },
      { t: 10, v: [5] },
    ]);
    expect([...after.keys()]).toEqual(["a"]);
  });

  it("keeps time strictly increasing when blocks share a second or run backwards", () => {
    const { points } = trail(
      summary(flux(3), 3),
      [tx("c", flux(1), 3, 100), tx("b", flux(1), 2, 101), tx("a", flux(1), 1, 100)],
      101,
    );
    expect(points.map((p) => p.t)).toEqual([99, 100, 101]);
    expect(points.at(-1)!.v).toEqual([3]);
  });

  it("thins a long history without losing its spikes or its end", () => {
    const points = Array.from({ length: 10_000 }, (_, t) => ({ t, v: [t === 5000 ? 999 : t % 7] }));
    const thinned = thin(points, 300);
    expect(thinned.length).toBeLessThanOrEqual(302);
    expect(thinned.some((p) => p.v[0] === 999)).toBe(true);
    expect(thinned[0]).toBe(points[0]);
    expect(thinned.at(-1)).toBe(points.at(-1));
    expect(thinned.every((p, i) => i === 0 || p.t > thinned[i - 1]!.t)).toBe(true);
  });
});

describe("recorded", () => {
  const item = (height: number, balance: number, time = height) => ({ height, time, balance: String(flux(balance)) });

  it("draws each balance until the next one, and the last until now", () => {
    expect(recorded([item(10, 5), item(20, 7)], 10, 40)).toEqual([
      { t: 9, v: [0] },
      { t: 10, v: [5] },
      { t: 20, v: [7] },
      { t: 40, v: [7] },
    ]);
  });

  it("does not start from nothing when the history is sampled", () => {
    expect(recorded([item(15, 5), item(20, 7)], 10, 20)).toEqual([
      { t: 15, v: [5] },
      { t: 20, v: [7] },
    ]);
  });

  it("keeps one point for blocks that share a second", () => {
    expect(recorded([item(10, 5), item(11, 6, 10)], null, 10)).toEqual([{ t: 10, v: [6] }]);
  });
});
