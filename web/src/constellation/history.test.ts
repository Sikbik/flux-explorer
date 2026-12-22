import { describe, expect, it } from "vitest";
import type { AddressTx, ChainSource, Page, PageQuery, TxKind } from "@/data/contract";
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
function sourceOf(all: AddressTx[], size: number) {
  const asked: PageQuery[] = [];
  const addressTxs = async (_: string, query: PageQuery): Promise<Page<AddressTx>> => {
    asked.push(query);
    const start = Number(query.cursor ?? 0);
    const end = start + Math.min(size, query.limit ?? size);
    return { items: all.slice(start, end), next: end < all.length ? String(end) : null };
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

  it("reads past block rewards, up to a limit", async () => {
    expect(await read(txs(1000, "coinbase"), 100, { enough: 200, atMost: 500 })).toEqual({ count: 500, pages: 5 });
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
