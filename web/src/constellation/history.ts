/** Reads an address's history from the data source, newest first, until there is enough to draw. */
import type { AddressTx, ChainSource, Page } from "@/data/contract";

/** Reading stops once this many transactions that are not block rewards were found. */
export const ENOUGH = 200;
/** It also stops here: a large FluxNode operator has little but block rewards. */
export const AT_MOST = 600;
const PAGE = 100;

export interface ReadOptions {
  cursor: string | null;
  signal: AbortSignal;
  enough?: number;
  atMost?: number;
  onPage: (page: Page<AddressTx>) => void;
}

export async function readHistory(source: ChainSource, address: string, options: ReadOptions): Promise<void> {
  const { signal, onPage, enough = ENOUGH, atMost = AT_MOST } = options;
  let cursor = options.cursor;
  let read = 0;
  let moves = 0;
  let empty = 0;
  while (read < atMost && moves < enough) {
    const page = await source.addressTxs(address, { cursor, limit: Math.min(PAGE, atMost - read) }, signal);
    signal.throwIfAborted();
    onPage(page);
    read += page.items.length;
    moves += page.items.filter((tx) => tx.kind !== "coinbase").length;
    // A page may be short or empty before the end, but a source that stands still is not worth waiting for.
    empty = page.items.length === 0 ? empty + 1 : 0;
    if (page.next === null || page.next === cursor || empty > 3) return;
    cursor = page.next;
  }
}
