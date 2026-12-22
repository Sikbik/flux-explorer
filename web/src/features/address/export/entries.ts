/**
 * One address's history as tax software needs it: what came in, what went out and what the network fee
 * was, each with its value at the time where the price history has one.
 */
import type { AddressTx, Transaction } from "@/data/contract";
import type { Prices } from "@/prices/client";

export type EntryType = "reward" | "received" | "sent" | "app" | "fee";

export interface Entry {
  type: EntryType;
  /** unix seconds */
  time: number;
  /** zatoshis, without the fee; zero for a fee on its own */
  amount: bigint;
  /** zatoshis of network fee that this address paid */
  fee: bigint;
  /** the other side, as far as the chain says */
  counterparties: readonly string[];
  shielded: boolean;
  /** null for a day's rewards in one entry */
  txid: string | null;
  height: number | null;
  /** how many rewards an entry of a day's rewards holds, else 1 */
  count: number;
  /** US dollars for one FLUX at the time */
  price: number | null;
  /** US dollars for the amount and the fee together */
  value: number | null;
}

/** The fee this address paid: the transaction's, if every input was its own. */
export function feePaidBy(detail: Transaction | null, address: string): bigint {
  if (!detail?.fee || detail.inputs.length === 0) return 0n;
  return detail.inputs.every((input) => input.address === address) ? BigInt(detail.fee) : 0n;
}

/**
 * What one line of the history was for this address, or null if it moved nothing. The transaction itself is
 * needed only for a line where the address spent, to tell the fee apart.
 */
export function classify(tx: AddressTx, detail: Transaction | null, address: string): Entry | null {
  const delta = BigInt(tx.delta);
  if (delta === 0n || tx.height === null) return null;
  const common = {
    time: tx.time,
    counterparties: tx.counterparties,
    shielded: tx.kind === "shielded",
    txid: tx.txid,
    height: tx.height,
    count: 1,
    price: null,
    value: null,
  };
  if (delta > 0n) return { ...common, type: tx.kind === "coinbase" ? "reward" : "received", amount: delta, fee: 0n };
  const fee = feePaidBy(detail, address);
  const amount = -delta - fee;
  // What an address sends to itself comes back as change, and only the fee is gone.
  if (amount <= 0n) return { ...common, type: "fee", amount: 0n, fee: -delta };
  return { ...common, type: tx.kind === "app" ? "app" : "sent", amount, fee };
}

const usd = (price: number, zat: bigint): number => (price * Number(zat)) / 1e8;

export function priced(entries: readonly Entry[], prices: Prices | null): Entry[] {
  return entries.map((entry) => {
    const price = prices?.at(entry.time) ?? null;
    return { ...entry, price, value: price === null ? null : usd(price, entry.amount + entry.fee) };
  });
}

/**
 * Each day's rewards (UTC) as one entry, at the time of the first. Its value adds what each reward was worth
 * at its own time, and is unknown if one of them is.
 */
export function combineRewards(entries: readonly Entry[]): Entry[] {
  const days = new Map<string, Entry[]>();
  const others: Entry[] = [];
  for (const entry of entries) {
    if (entry.type !== "reward") others.push(entry);
    else {
      const day = new Date(entry.time * 1000).toISOString().slice(0, 10);
      const rewards = days.get(day);
      if (rewards) rewards.push(entry);
      else days.set(day, [entry]);
    }
  }
  const combined = [...days.values()].map((rewards): Entry => {
    if (rewards.length === 1) return rewards[0]!;
    const amount = rewards.reduce((sum, r) => sum + r.amount, 0n);
    const value = rewards.every((r) => r.value !== null) ? rewards.reduce((sum, r) => sum + r.value!, 0) : null;
    return {
      type: "reward",
      time: Math.min(...rewards.map((r) => r.time)),
      amount,
      fee: 0n,
      counterparties: [],
      shielded: false,
      txid: null,
      height: null,
      count: rewards.length,
      price: value === null ? null : value / (Number(amount) / 1e8),
      value,
    };
  });
  return sorted([...others, ...combined]);
}

/** Oldest first, as tax software reads them. */
export const sorted = (entries: readonly Entry[]): Entry[] =>
  [...entries].sort((a, b) => a.time - b.time || (a.height ?? 0) - (b.height ?? 0));

/** What the entries add up to: what came in less what went out, fees included. */
export const netChange = (entries: readonly Entry[]): bigint =>
  entries.reduce(
    (sum, e) => (e.type === "reward" || e.type === "received" ? sum + e.amount : sum - e.amount - e.fee),
    0n,
  );
