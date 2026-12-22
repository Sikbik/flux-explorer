/** How the FluxNodes are spread: the arithmetic behind the decentralization figures. */

/**
 * The Nakamoto coefficient: the fewest members that together hold more than half of the total.
 * Higher is more decentralized. Zero when there is nothing to measure.
 */
export function nakamoto(weights: Iterable<number>): number {
  const sorted = [...weights].filter((w) => w > 0).sort((a, b) => b - a);
  const total = sorted.reduce((a, w) => a + w, 0);
  let running = 0;
  for (let i = 0; i < sorted.length; i++) {
    running += sorted[i]!;
    if (running * 2 > total) return i + 1;
  }
  return sorted.length;
}

export interface Group<T> {
  key: string;
  items: T[];
}

/** Items grouped by key, largest group first. Items without a key are left out. */
export function groupBy<T>(items: readonly T[], key: (item: T) => string | null | undefined): Group<T>[] {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const k = key(item);
    if (!k) continue;
    const group = groups.get(k);
    if (group) group.push(item);
    else groups.set(k, [item]);
  }
  return [...groups.entries()]
    .map(([k, list]) => ({ key: k, items: list }))
    .sort((a, b) => b.items.length - a.items.length || a.key.localeCompare(b.key));
}

/** Share of the total held by the largest `n` members. */
export function topShare(weights: Iterable<number>, n: number): number {
  const sorted = [...weights].sort((a, b) => b - a);
  const total = sorted.reduce((a, w) => a + w, 0);
  return total > 0 ? sorted.slice(0, n).reduce((a, w) => a + w, 0) / total : 0;
}
