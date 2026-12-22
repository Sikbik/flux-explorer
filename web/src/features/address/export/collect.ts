/**
 * Reads an address's history for an export, newest first, stopping once it is past the range. Only the
 * transactions in which the address spent are looked up one by one, for their fees.
 */
import type { AddressTx, ChainSource, Transaction } from "@/data/contract";
import { classify, type Entry, netChange, sorted } from "./entries";

export interface Range {
  /** unix seconds; `to` is not part of it */
  from: number;
  to: number;
}

export interface Progress {
  stage: "history" | "fees";
  done: number;
  total: number | null;
}

export interface Collected {
  entries: Entry[];
  /** for a whole history, whether the entries add up to the balance */
  adds: { balance: bigint; matches: boolean } | null;
}

export const ALL_TIME: Range = { from: 0, to: Number.MAX_SAFE_INTEGER };

const DAY = 86_400;
const PAGE = 100;
/** Transactions looked up at once. */
const AT_ONCE = 4;

async function readLines(
  source: ChainSource,
  address: string,
  range: Range,
  total: number,
  onProgress: (p: Progress) => void,
  signal: AbortSignal,
): Promise<AddressTx[]> {
  const found: AddressTx[] = [];
  let cursor: string | null = null;
  let done = 0;
  do {
    signal.throwIfAborted();
    const page = await source.addressTxs(address, { cursor, limit: PAGE }, signal);
    done += page.items.length;
    for (const tx of page.items) if (tx.time >= range.from && tx.time < range.to) found.push(tx);
    onProgress({ stage: "history", done, total });
    // Block times can be a little out of order, so it takes a day before the range to be sure of the end.
    if (page.items.some((tx) => tx.time < range.from - DAY)) break;
    cursor = page.next;
  } while (cursor !== null);
  return found;
}

async function readSpends(
  source: ChainSource,
  lines: readonly AddressTx[],
  onProgress: (p: Progress) => void,
  signal: AbortSignal,
): Promise<Map<string, Transaction>> {
  const spends = lines.filter((tx) => BigInt(tx.delta) < 0n);
  const found = new Map<string, Transaction>();
  let next = 0;
  let failed = false;
  const look = async () => {
    while (next < spends.length && !failed) {
      signal.throwIfAborted();
      const { txid } = spends[next++]!;
      try {
        found.set(txid, await source.tx(txid, signal));
      } catch (error) {
        failed = true;
        throw error;
      }
      onProgress({ stage: "fees", done: found.size, total: spends.length });
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, look));
  return found;
}

export async function collect(
  source: ChainSource,
  address: string,
  range: Range,
  onProgress: (p: Progress) => void,
  signal: AbortSignal,
): Promise<Collected> {
  // Asked first: what arrives while the history is read is then left out of the sum that is checked.
  const summary = await source.address(address, signal);
  const lines = await readLines(source, address, range, summary.txCount, onProgress, signal);
  const details = await readSpends(source, lines, onProgress, signal);
  const entries = sorted(lines.flatMap((tx) => classify(tx, details.get(tx.txid) ?? null, address) ?? []));

  if (range.from > 0 || range.to < ALL_TIME.to) return { entries, adds: null };
  const upTo = summary.lastSeen?.height ?? 0;
  const balance = BigInt(summary.balance);
  return { entries, adds: { balance, matches: netChange(entries.filter((e) => (e.height ?? 0) <= upTo)) === balance } };
}
