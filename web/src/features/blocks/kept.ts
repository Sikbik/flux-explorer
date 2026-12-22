/**
 * The blocks a reader has been shown. The live list holds only the newest few dozen, so without keeping
 * them, one block would drop out of the middle of the table for every new one.
 */
import type { BlockSummary, Height } from "@/data/contract";

export interface Kept {
  blocks: ReadonlyMap<Height, BlockSummary>;
  /** older pages continue below this height */
  anchor: Height | null;
}

export const NOTHING_KEPT: Kept = { blocks: new Map(), anchor: null };

/** After a long sleep, more missed blocks than this are not fetched: the table starts again. */
export const MAX_BRIDGE = 200;

/** Adds blocks. A block that replaced one already shown (a reorg) drops everything kept before it. */
export function keepBlocks(kept: Kept, items: readonly BlockSummary[]): Kept {
  if (items.length === 0) return kept;
  const replaced = items.some((b) => {
    const had = kept.blocks.get(b.height);
    return had !== undefined && had.hash !== b.hash;
  });
  const blocks = new Map(replaced ? [] : kept.blocks);
  for (const b of items) blocks.set(b.height, b);

  const low = Math.min(...items.map((b) => b.height));
  let below = -1;
  for (const height of blocks.keys()) if (height < low && height > below) below = height;
  const tooFar = below >= 0 && low - below - 1 > MAX_BRIDGE;
  if (tooFar) for (const height of blocks.keys()) if (height < low) blocks.delete(height);

  return { blocks, anchor: replaced || tooFar || kept.anchor === null ? low : kept.anchor };
}

/** The highest run of heights not yet held, between kept blocks. */
export function missingBlocks(kept: Kept): { below: Height; count: number } | null {
  const heights = [...kept.blocks.keys()].sort((a, b) => b - a);
  for (let i = 1; i < heights.length; i++) {
    const count = heights[i - 1]! - heights[i]! - 1;
    if (count > 0) return { below: heights[i - 1]!, count };
  }
  return null;
}
