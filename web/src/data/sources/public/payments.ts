/**
 * What an address did apart from getting block rewards. An operator can have hundreds of those between two
 * payments, and the explorer cannot leave them out. The gateway can list what changed in a range of blocks
 * without saying much about it, but a reward is always the first transaction of its block. So the gateway tells
 * where the payments are, and the explorer describes only those.
 */
import { type AddressTx, type Hash, type Height, SourceError } from "@/data/contract";
import type { AddressChange } from "./fluxos";

/** Blocks to look at first, about a week. */
const FIRST_SPAN = 20_000;
/** Changes to ask for at once, about a megabyte. The number of blocks follows from how many there were so far. */
const GOOD_SIZE = 4_000;
/** How often to look for one page. */
const MOST_LOOKS = 4;

export interface PaymentApis {
  /** What changed for the address from one block to another. Refused as "unsupported" if it is too much. */
  changes(from: Height, to: Height): Promise<AddressChange[]>;
  /** The line of the history for a transaction. */
  line(txid: Hash): Promise<AddressTx>;
}

/**
 * The newest payments below a height, except `known` ones. Pages end between blocks, so `next` is the height below
 * which the next one begins, or null at the end. After a few looks a page is given out even if it is short.
 */
export async function paymentsBelow(
  { changes, line }: PaymentApis,
  below: Height,
  limit: number,
  known: ReadonlySet<Hash> = new Set(),
): Promise<{ items: AddressTx[]; next: Height | null }> {
  const found: AddressChange[] = [];
  let top = below - 1;
  let span = FIRST_SPAN;
  let refusal: SourceError | undefined;
  for (let look = 0; look < MOST_LOOKS && top > 0 && found.length < limit; look++) {
    const bottom = Math.max(1, top - span + 1);
    try {
      const all = await changes(bottom, top);
      const payments = all.filter(({ blockindex, txid }) => blockindex > 0 && !known.has(txid));
      const lines = [...new Map(payments.map((change) => [change.txid, change])).values()];
      found.push(...lines.sort((a, b) => b.height - a.height || b.blockindex - a.blockindex));
      span = Math.ceil((span * GOOD_SIZE) / Math.max(1, all.length));
      top = bottom - 1;
    } catch (error) {
      if (!(error instanceof SourceError) || error.kind !== "unsupported") throw error;
      refusal = error;
      span = Math.ceil(span / 10);
    }
  }
  if (refusal && top === below - 1) throw refusal;

  let next = top > 0 ? top + 1 : null;
  let fitting = found;
  const first = found[limit];
  if (first) {
    // The block with the first line too many goes to the next page, unless it alone is more than a page.
    fitting = found.filter(({ height }) => height > first.height);
    next = first.height + 1;
    if (fitting.length === 0) {
      fitting = found.filter(({ height }) => height === first.height);
      next = first.height;
    }
  }
  return { items: await Promise.all(fitting.map(({ txid }) => line(txid))), next };
}
