/** Reads an address's history from the data source, newest first, until there is enough to draw. */
import { type AddressTx, type ChainSource, type Page, SourceError } from "@/data/contract";

/** Reading stops once this many transactions that are not block rewards were found. */
export const ENOUGH = 200;
/** It also stops here: a large FluxNode operator has little but block rewards. */
export const AT_MOST = 600;
const PAGE = 100;
/** A filtered page can be empty though there is more; this many in a row and the reading stops. */
const MOST_EMPTY = 20;

export interface ReadOptions {
  cursor: string | null;
  signal: AbortSignal;
  enough?: number;
  atMost?: number;
  onPage: (page: Page<AddressTx>) => void;
  /** the latest block rewards, which are not part of the pages; `all` if there are no more */
  onRewards?: (items: AddressTx[], all: boolean) => void;
}

export async function readHistory(source: ChainSource, address: string, options: ReadOptions): Promise<void> {
  const { signal, onPage, onRewards, enough = ENOUGH, atMost = AT_MOST } = options;
  // Read once, with the first stretch. A map without them is still a map, so their failure is not one.
  const rewards =
    options.cursor === null && onRewards
      ? source.addressTxs(address, { limit: PAGE, rewards: "only" }, signal).then(
          (page) => {
            if (!signal.aborted) onRewards(page.items, page.next === null);
          },
          () => undefined,
        )
      : null;

  // Rewards would crowd out everyone else, so they are left out where the source can do that.
  let without = true;
  let cursor = options.cursor;
  let read = 0;
  let moves = 0;
  let empty = 0;
  while (read < atMost && moves < enough) {
    let page: Page<AddressTx>;
    try {
      const limit = Math.min(PAGE, atMost - read);
      page = await source.addressTxs(address, { cursor, limit, ...(without && { rewards: "none" }) }, signal);
    } catch (error) {
      if (!without || !(error instanceof SourceError && error.kind === "unsupported")) throw error;
      without = false;
      continue;
    }
    signal.throwIfAborted();
    onPage(page);
    read += page.items.length;
    moves += page.items.filter((tx) => tx.kind !== "coinbase").length;
    // A page may be short or empty before the end, but a source that stands still is not worth waiting for.
    empty = page.items.length === 0 ? empty + 1 : 0;
    if (page.next === null || page.next === cursor || empty > MOST_EMPTY) break;
    cursor = page.next;
  }
  await rewards;
}
