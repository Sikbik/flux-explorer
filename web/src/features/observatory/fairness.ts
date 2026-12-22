/**
 * Block production is a lottery: each slot, every confirmed node draws a hash from its collateral,
 * the previous block and the slot, and those under the target may produce, lowest first. Every node has the
 * same chance whatever its tier, so over n blocks the number each of m nodes produces follows a
 * Poisson distribution with mean n / m.
 */

/** Probability of exactly k events when lambda are expected. */
export function poisson(k: number, lambda: number): number {
  let p = Math.exp(-lambda);
  for (let i = 1; i <= k; i++) p *= lambda / i;
  return p;
}

export interface FairnessBin {
  /** blocks produced in the window */
  blocks: number;
  /** nodes that produced exactly that many */
  actual: number;
  /** nodes expected to, if the draw is fair */
  expected: number;
}

/**
 * @param producedCounts blocks per node, for nodes that produced at least one
 * @param nodes confirmed nodes in the draw
 */
export function fairnessBins(producedCounts: readonly number[], nodes: number): FairnessBin[] {
  const total = producedCounts.reduce((a, b) => a + b, 0);
  const m = Math.max(nodes, producedCounts.length);
  if (m === 0 || total === 0) return [];
  const lambda = total / m;
  const top = Math.max(...producedCounts, Math.ceil(lambda + 3 * Math.sqrt(lambda)));
  const last = Math.min(top, Math.max(8, Math.ceil(lambda + 4 * Math.sqrt(lambda))));
  const actual = new Array<number>(last + 1).fill(0);
  actual[0] = m - producedCounts.length;
  for (const count of producedCounts) actual[Math.min(count, last)]!++;
  // The last bin gathers everything at or above it, so the columns still add up to m.
  let below = 0;
  return actual.map((value, k) => {
    const expected = k < last ? m * poisson(k, lambda) : m * Math.max(0, 1 - below);
    below += poisson(k, lambda);
    return { blocks: k, actual: value, expected };
  });
}
