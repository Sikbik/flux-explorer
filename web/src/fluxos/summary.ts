/** Totals over the FluxOS data: capacity, what apps reserve of it, and what runs where. */
import { TIERS, type Tier } from "@/data/contract";
import type { AppInfo, NodeCapacity } from "./api";

export interface Totals {
  nodes: number;
  cores: number;
  ramGb: number;
  storageGb: number;
  down: number;
  up: number;
  reservedCores: number;
  reservedRamGb: number;
  reservedStorageGb: number;
}

export function totals(nodes: readonly NodeCapacity[]): Totals {
  const t: Totals = {
    nodes: nodes.length,
    cores: 0,
    ramGb: 0,
    storageGb: 0,
    down: 0,
    up: 0,
    reservedCores: 0,
    reservedRamGb: 0,
    reservedStorageGb: 0,
  };
  for (const n of nodes) {
    t.cores += n.cores;
    t.ramGb += n.ramGb;
    t.storageGb += n.storageGb;
    t.down += n.down;
    t.up += n.up;
    t.reservedCores += n.reservedCores;
    t.reservedRamGb += n.reservedRamGb;
    t.reservedStorageGb += n.reservedStorageGb;
  }
  return t;
}

export const totalsByTier = (nodes: readonly NodeCapacity[]): { tier: Tier; totals: Totals }[] =>
  TIERS.map((tier) => ({ tier, totals: totals(nodes.filter((n) => n.tier === tier)) }));

export const SPEED_BINS = [
  { label: "under 100", tick: "<100", min: 0 },
  { label: "100 to 250", tick: "100+", min: 100 },
  { label: "250 to 500", tick: "250+", min: 250 },
  { label: "500 to 1,000", tick: "500+", min: 500 },
  { label: "1,000 and up", tick: "1,000+", min: 1000 },
] as const;

/** Nodes per download speed range, in the order of SPEED_BINS. */
export function speedHistogram(nodes: readonly NodeCapacity[]): number[] {
  const bins = SPEED_BINS.map(() => 0);
  for (const node of nodes) {
    let i = SPEED_BINS.length - 1;
    while (i > 0 && node.down < SPEED_BINS[i]!.min) i--;
    bins[i]!++;
  }
  return bins;
}

/** Images ranked by the number of running copies (instances of every app that uses them). */
export function topImages(
  apps: readonly AppInfo[],
  limit: number,
): { image: string; instances: number; apps: number }[] {
  const counts = new Map<string, { instances: number; apps: number }>();
  for (const app of apps) {
    for (const image of new Set(app.images)) {
      const entry = counts.get(image) ?? { instances: 0, apps: 0 };
      entry.instances += app.instances;
      entry.apps += 1;
      counts.set(image, entry);
    }
  }
  return [...counts.entries()]
    .map(([image, v]) => ({ image, ...v }))
    .sort((a, b) => b.instances - a.instances || a.image.localeCompare(b.image))
    .slice(0, limit);
}

/** FluxOS versions, most common first. */
export function versionCounts(nodes: readonly NodeCapacity[]): { version: string; nodes: number }[] {
  const counts = new Map<string, number>();
  for (const node of nodes) {
    const version = node.fluxos ?? "unknown";
    counts.set(version, (counts.get(version) ?? 0) + 1);
  }
  return [...counts.entries()].map(([version, count]) => ({ version, nodes: count })).sort((a, b) => b.nodes - a.nodes);
}
