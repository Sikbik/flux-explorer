/** The balance of an address over its history, walked back from what it holds now. */
import { fluxNumber, zat } from "@/chain/units";
import type { AddressSummary, AddressTx, BalancePoint } from "@/data/contract";

/** The chart draws at most about this many points; more would not be seen. */
export const MOST_POINTS = 800;

export interface Trail {
  /** oldest first, strictly increasing in time */
  points: { t: number; v: number[] }[];
  /** the balance after each transaction that was walked over */
  after: Map<string, bigint>;
}

/**
 * Walks back from the current balance over the transactions read, which are newest first and without gaps.
 * The balance counts what is in a block, up to the newest the summary knows of: pending transactions, and
 * blocks that arrived after the summary was read, stay out of the walk.
 */
export function trail(summary: AddressSummary, txs: readonly AddressTx[], now: number): Trail {
  const newest = summary.lastSeen?.height ?? Number.POSITIVE_INFINITY;
  const walked = txs.filter((tx) => tx.height !== null && tx.height <= newest);
  let balance = zat(summary.balance);
  const points: Trail["points"] = [];
  const after = new Map<string, bigint>();
  for (const tx of walked) {
    after.set(tx.txid, balance);
    points.push({ t: tx.time, v: [fluxNumber(balance)] });
    balance -= zat(tx.delta);
  }
  const oldest = walked.at(-1);
  if (oldest) points.push({ t: oldest.time - 1, v: [fluxNumber(balance)] });
  points.reverse();
  // One point a second keeps the chart's x axis strictly increasing.
  const merged: Trail["points"] = [];
  for (const p of points) {
    if (merged.length > 0 && p.t <= merged.at(-1)!.t) merged[merged.length - 1] = { t: merged.at(-1)!.t, v: p.v };
    else merged.push(p);
  }
  if (merged.length > 0 && merged.at(-1)!.t < now) merged.push({ t: now, v: [fluxNumber(summary.balance)] });
  return { points: thin(merged, MOST_POINTS), after };
}

/**
 * The chart's points from a balance history that the source keeps. Each balance holds until the next, and the
 * last one until now; where the history starts with the address's first change, it starts from nothing.
 */
export function recorded(items: readonly BalancePoint[], firstSeen: number | null, now: number): Trail["points"] {
  const points: Trail["points"] = [];
  const first = items[0];
  if (first && firstSeen !== null && first.time <= firstSeen) points.push({ t: first.time - 1, v: [0] });
  for (const item of items) {
    const v = [fluxNumber(item.balance)];
    const last = points.at(-1);
    // Blocks can share a second, and one point a second keeps the x axis strictly increasing.
    if (last && item.time <= last.t) last.v = v;
    else points.push({ t: item.time, v });
  }
  const last = points.at(-1);
  if (last && last.t < now) points.push({ t: now, v: last.v });
  return points;
}

/**
 * Keeps the chart light: the points fall into equal stretches of time, and of each stretch only where the
 * balance ended up stays, with its highest and lowest on the way, so that no spike is lost.
 */
export function thin(points: Trail["points"], most: number): Trail["points"] {
  if (points.length <= most) return points;
  const first = points[0]!.t;
  const width = (points.at(-1)!.t - first) / Math.floor(most / 3) || 1;
  const kept: Trail["points"] = [points[0]!];
  let start = 1;
  while (start < points.length) {
    const bucket = Math.floor((points[start]!.t - first) / width);
    let end = start;
    let high = start;
    let low = start;
    while (end + 1 < points.length && Math.floor((points[end + 1]!.t - first) / width) === bucket) {
      end++;
      if (points[end]!.v[0]! > points[high]!.v[0]!) high = end;
      if (points[end]!.v[0]! < points[low]!.v[0]!) low = end;
    }
    for (const i of [...new Set([high, low, end])].sort((a, b) => a - b)) kept.push(points[i]!);
    start = end + 1;
  }
  return kept;
}
