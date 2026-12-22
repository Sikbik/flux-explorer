/**
 * Wealth concentration from balance buckets. Addresses inside one bucket are treated as equal,
 * so the Gini coefficient computed this way is a lower bound of the true one.
 */
import { fluxNumber } from "@/chain/units";
import type { Distribution } from "@/data/contract";

export interface LorenzPoint {
  /** share of addresses, poorest first, 0 to 1 */
  addresses: number;
  /** share of all FLUX held by them, 0 to 1 */
  held: number;
}

export function lorenzCurve(distribution: Distribution): LorenzPoint[] {
  const buckets = [...distribution.buckets].sort((a, b) => (BigInt(a.min) < BigInt(b.min) ? -1 : 1));
  const count = buckets.reduce((a, b) => a + b.count, 0);
  const total = buckets.reduce((a, b) => a + fluxNumber(b.total), 0);
  if (count === 0 || total === 0) return [];
  const points: LorenzPoint[] = [{ addresses: 0, held: 0 }];
  let seen = 0;
  let held = 0;
  for (const bucket of buckets) {
    seen += bucket.count;
    held += fluxNumber(bucket.total);
    points.push({ addresses: seen / count, held: held / total });
  }
  return points;
}

/** Gini coefficient of a Lorenz curve: 0 is perfectly equal, 1 is one address holding everything. */
export function gini(points: readonly LorenzPoint[]): number {
  if (points.length < 2) return 0;
  let area = 0;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!;
    const b = points[i]!;
    area += ((b.addresses - a.addresses) * (a.held + b.held)) / 2;
  }
  return 1 - 2 * area;
}
