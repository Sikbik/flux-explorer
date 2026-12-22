/** What the FluxNode list keeps in the address bar, so a filtered view can be linked to and shared. */
import { TIERS, type Tier } from "@/data/contract";

export interface NodesSearch {
  q?: string;
  tier?: Tier;
  sort?: "stale" | "new";
}

/** A hand-typed link can hold anything; the router also reads bare numbers as numbers. */
export function parseNodesSearch(search: Record<string, unknown>): NodesSearch {
  const q = typeof search.q === "string" || typeof search.q === "number" ? String(search.q).trim() : "";
  const tier = TIERS.find((t) => t === search.tier);
  const sort = search.sort === "stale" || search.sort === "new" ? search.sort : undefined;
  return { q: q || undefined, tier, sort };
}
