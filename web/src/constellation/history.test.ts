import { describe, expect, it } from "vitest";
import {
  type AddressTx,
  type ChainSource,
  type HistoryQuery,
  type Page,
  SourceError,
  type TxKind,
} from "@/data/contract";
import { readHistory } from "./history";

const txs = (n: number, kind: TxKind): AddressTx[] =>
  Array.from({ length: n }, (_, i) => ({
    txid: `${kind}${i}`,
    height: i,
    time: i,
    kind,
    delta: "1",
    counterparties: [],
  }));

/** A source that only knows address histories, `size` transactions to a page. */
function sourceOf(all: AddressTx[], size: number, filters = true) {
  const asked: HistoryQuery[] = [];
  const addressTxs = async (_: string, query: HistoryQuery): Promise<Page<AddressTx>> => {
    asked.push(query);
    if (query.rewards && !filters) throw new SourceError("unsupported", "no filter here");
    const reward = (tx: AddressTx) => tx.kind === "coinbase";
    const kept = query.rewards ? all.filter((tx) => reward(tx) === (query.rewards === "only")) : all;
    const start = Number(query.cursor ?? 0);
    const end = start + Math.min(size, query.limit ?? size);
    return { items: kept.slice(start, end), next: end < kept.length ? String(end) : null };
  };
  return { source: { addressTxs } as unknown as ChainSource, asked };
}

async function read(
  all: AddressTx[],
  size: number,
  options: { enough?: number; atMost?: number; cursor?: string } = {},
) {
  const { source, asked } = sourceOf(all, size);
  let count = 0;
  await readHistory(source, "A", {
    cursor: null,
    signal: new AbortController().signal,
    onPage: (page) => {
      count += page.items.length;
    },
    ...options,
  });
  return { count, pages: asked.length };
}

describe("readHistory", () => {
  it("stops when there is enough", async () => {
    expect(await read(txs(1000, "transfer"), 100, { enough: 200 })).toEqual({ count: 200, pages: 2 });
  });

  it("leaves block rewards out, and reads the latest of them beside", async () => {
    const { source, asked } = sourceOf([...txs(400, "coinbase"), ...txs(30, "transfer")], 100);
    const pages: AddressTx[] = [];
    const rewards: [number, boolean][] = [];
    await readHistory(source, "A", {
      cursor: null,
      signal: new AbortController().signal,
      onPage: (page) => pages.push(...page.items),
      onRewards: (items, all) => rewards.push([items.length, all]),
    });
    expect(pages.map((tx) => tx.kind)).toEqual(Array(30).fill("transfer"));
    expect(rewards).toEqual([[100, false]]);
    expect(asked.map((q) => q.rewards)).toEqual(["only", "none"]);
  });

  it("reads rewards only with the first stretch, not when going further back", async () => {
    const { source, asked } = sourceOf(txs(300, "transfer"), 100);
    await readHistory(source, "A", {
      cursor: "100",
      signal: new AbortController().signal,
      onPage: () => {},
      onRewards: () => {
        throw new Error("not expected");
      },
    });
    expect(asked.map((q) => q.rewards)).toEqual(["none", "none"]);
  });

  it("reads everything where rewards cannot be left out, up to a limit", async () => {
    const { source } = sourceOf(txs(1000, "coinbase"), 100, false);
    let count = 0;
    await readHistory(source, "A", {
      cursor: null,
      signal: new AbortController().signal,
      enough: 200,
      atMost: 500,
      onPage: (page) => {
        count += page.items.length;
      },
    });
    expect(count).toBe(500);
  });

  it("follows empty filtered pages, but not for ever", async () => {
    let asked = 0;
    const source = {
      addressTxs: async () => ({ items: [], next: String(++asked) }),
    } as unknown as ChainSource;
    await readHistory(source, "A", { cursor: null, signal: new AbortController().signal, onPage: () => {} });
    expect(asked).toBe(21);
  });

  it("stops at the end of the history", async () => {
    expect(await read(txs(130, "transfer"), 100)).toEqual({ count: 130, pages: 2 });
  });

  it("copes with sources that serve smaller pages than asked", async () => {
    expect(await read(txs(45, "transfer"), 10, { enough: 30 })).toEqual({ count: 30, pages: 3 });
  });

  it("goes on from a cursor", async () => {
    expect(await read(txs(130, "transfer"), 100, { cursor: "100" })).toEqual({ count: 30, pages: 1 });
  });

  it("gives up on a source that repeats its cursor", async () => {
    const source = {
      addressTxs: async () => ({ items: txs(1, "transfer"), next: "same" }),
    } as unknown as ChainSource;
    let pages = 0;
    await readHistory(source, "A", { cursor: null, signal: new AbortController().signal, onPage: () => pages++ });
    expect(pages).toBe(2);
  });

  it("stops when it is no longer wanted", async () => {
    const { source } = sourceOf(txs(1000, "transfer"), 100);
    const abort = new AbortController();
    const reading = readHistory(source, "A", { cursor: null, signal: abort.signal, onPage: () => abort.abort() });
    await expect(reading).rejects.toThrow();
  });
});
