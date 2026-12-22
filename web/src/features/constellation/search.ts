import { MOST_HOPS, type Way } from "@/constellation/way";

/** What a link to a map says about how far it goes and which way: ?hops=3&trace=sources */
export interface MapSearch {
  hops?: number;
  trace?: Way;
}

/** A hand-typed link can hold anything; whatever makes no sense is left out. */
export function parseMapSearch(search: Record<string, unknown>): MapSearch {
  const hops = Number(search.hops);
  const way = search.trace;
  return {
    hops: Number.isInteger(hops) && hops >= 1 && hops <= MOST_HOPS ? hops : undefined,
    trace: way === "sources" || way === "destinations" || way === "both" ? way : undefined,
  };
}
