import { describe, expect, it } from "vitest";
import { type AddressTx, SourceError } from "@/data/contract";
import type { AddressChange } from "./fluxos";
import { type PaymentApis, paymentsBelow } from "./payments";

/** A history from block 1 to `top` with so many payments in some blocks, and a reward `every` so many others. */
function chain(
  top: number,
  payments: ReadonlyMap<number, number>,
  { every = 1, most = Number.POSITIVE_INFINITY } = {},
) {
  const changes: AddressChange[] = [];
  for (let height = 1; height <= top; height++) {
    const count = payments.get(height) ?? 0;
    if (count === 0 && height % every === 0) {
      changes.push({ txid: `r${height}`, height, blockindex: 0, satoshis: 5 });
    }
    for (let i = 1; i <= count; i++) {
      // Three inputs and the change
      for (const satoshis of [-7, -8, -9, 2])
        changes.push({ txid: `p${height}.${i}`, height, blockindex: i, satoshis });
    }
  }
  const asked: [number, number][] = [];
  const described: string[] = [];
  const apis: PaymentApis = {
    changes: async (from, to) => {
      asked.push([from, to]);
      const found = changes.filter(({ height }) => height >= from && height <= to);
      if (found.length > most) throw new SourceError("unsupported", "Too much.");
      return found;
    },
    line: async (txid) => {
      described.push(txid);
      return { txid, height: Number.parseInt(txid.slice(1), 10) } as AddressTx;
    },
  };
  return { apis, asked, described };
}

const txids = (items: readonly AddressTx[]) => items.map((line) => line.txid);

describe("payments between rewards", () => {
  it("are found wherever they are, and nothing else is asked about", async () => {
    const payments = new Map([5, 60, 70_000, 89_999].map((height) => [height, 1]));
    const { apis, asked, described } = chain(90_000, payments, { every: 100 });
    const { items, next } = await paymentsBelow(apis, 90_001, 25);
    expect(txids(items)).toEqual(["p89999.1", "p70000.1", "p60.1", "p5.1"]);
    expect(next).toBeNull();
    expect(described).toHaveLength(4);
    // There is little in the first blocks, so the second look takes all others.
    expect(asked).toEqual([
      [70_001, 90_000],
      [1, 70_000],
    ]);
    // With a change in every block it takes fewer.
    const dense = chain(90_000, payments);
    await paymentsBelow(dense.apis, 90_001, 25);
    expect(dense.asked).toHaveLength(4);
    expect(dense.asked[1]).toEqual([66_001, 70_000]);
  });

  it("come in pages of whole blocks, newest first", async () => {
    const payments = new Map([
      [100, 2],
      [90, 1],
      [80, 7],
      [70, 1],
    ]);
    const { apis } = chain(120, payments);
    const pages: string[][] = [];
    let below: number | null = 121;
    while (below !== null) {
      const page = await paymentsBelow(apis, below, 4);
      pages.push(txids(page.items));
      below = page.next;
    }
    expect(pages).toEqual([
      ["p100.2", "p100.1", "p90.1"],
      // One block with more than a page
      ["p80.7", "p80.6", "p80.5", "p80.4", "p80.3", "p80.2", "p80.1"],
      ["p70.1"],
    ]);
  });

  it("leave out what is known", async () => {
    const { apis } = chain(50, new Map([[40, 3]]));
    const { items, next } = await paymentsBelow(apis, 41, 25, new Set(["p40.3", "p40.1"]));
    expect([txids(items), next]).toEqual([["p40.2"], null]);
  });

  it("can take several pages to find, but every page gets on", async () => {
    const { apis, asked } = chain(100_000, new Map([[10, 1]]));
    const pages: number[] = [];
    let below: number | null = 100_001;
    while (below !== null) {
      const page = await paymentsBelow(apis, below, 25);
      pages.push(page.items.length);
      expect(page.next ?? 0).toBeLessThan(below);
      below = page.next;
    }
    expect(pages.length).toBeGreaterThan(1);
    expect(pages.reduce((sum, count) => sum + count)).toBe(1);
    expect(pages.at(-1)).toBe(1);
    expect(asked.length).toBeLessThanOrEqual(4 * pages.length);
  });

  it("are looked for in fewer blocks when the answer would be too large", async () => {
    const { apis, asked } = chain(30_000, new Map([[29_000, 1]]), { most: 3_000 });
    const { items, next } = await paymentsBelow(apis, 30_001, 1);
    expect(txids(items)).toEqual(["p29000.1"]);
    expect(asked).toEqual([
      [10_001, 30_000],
      [28_001, 30_000],
    ]);
    expect(next).toBe(28_001);
    // When even a small range is too much, there is no page that could be shown.
    await expect(paymentsBelow(chain(30_000, new Map(), { most: 0 }).apis, 30_001, 1)).rejects.toMatchObject({
      kind: "unsupported",
    });
  });

  it("do not hide other problems", async () => {
    const broken = {
      ...chain(10, new Map()).apis,
      changes: () => Promise.reject(new SourceError("unavailable", "Down.")),
    };
    await expect(paymentsBelow(broken, 11, 5)).rejects.toMatchObject({ kind: "unavailable" });
  });
});
