/**
 * Which nodes keep up with confirming, as far as it is known.
 *
 * The node list is read every few minutes, and the blocks heard of since carry it forward. That ends at the first
 * block that is missing, as when a tab comes back from the background: nobody here knows who confirmed in it. So nodes
 * are judged by the last block the list is good for and not by the newest one, or healthy nodes would look late until
 * the list has been read again.
 */
import { useMemo } from "react";
import { CONFIRM_EXPIRY_BLOCKS } from "@/chain/protocol";
import type { Height, NodeEntry, Registry } from "@/data/contract";
import { type BlockEvent, useLive } from "./live";

/** A node this close to expiring, in blocks, is running late. */
export const LATE_BLOCKS = 80;

export interface Upkeep {
  /** the last block up to which every confirmation is known */
  height: Height;
  /** blocks since a node last confirmed */
  since(node: NodeEntry): number;
  /** whether a node has to confirm soon or expire */
  late(node: NodeEntry): boolean;
}

const NOTHING: Registry = { height: 0, nodes: [] };

/** `recent` are the blocks heard of, the newest first. */
export function upkeepOf(registry: Registry, recent: readonly BlockEvent[]): Upkeep {
  const heard = new Map<string, Height>();
  let { height } = registry;
  for (const { block, confirms } of recent.toReversed()) {
    if (block.height <= height) continue;
    if (block.height > height + 1) break;
    height = block.height;
    for (const node of confirms) heard.set(node.collateral, height);
  }
  const since = (node: NodeEntry) => Math.max(0, height - (heard.get(node.collateral) ?? node.lastConfirmed));
  return { height, since, late: (node) => since(node) >= CONFIRM_EXPIRY_BLOCKS - LATE_BLOCKS };
}

export function useUpkeep(registry: Registry = NOTHING): Upkeep {
  const recent = useLive((state) => state.recent);
  return useMemo(() => upkeepOf(registry, recent), [registry, recent]);
}
