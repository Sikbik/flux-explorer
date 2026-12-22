import type { Block, BlockSummary, NodeRef } from "@/data/contract";

/** The part of a block that lists show. */
export const summaryOf = (block: BlockSummary): BlockSummary => ({
  height: block.height,
  hash: block.hash,
  time: block.time,
  size: block.size,
  type: block.type,
  txCount: block.txCount,
  kinds: block.kinds,
  transferred: block.transferred,
  fees: block.fees,
  reward: block.reward,
  producer: block.producer,
  payouts: block.payouts,
});

/** The nodes that confirm or start in a block. */
export const nodesIn = (block: Block, kind: "confirm" | "start"): NodeRef[] =>
  block.txs.flatMap((tx) => (tx.kind === kind && tx.node ? [tx.node] : []));
