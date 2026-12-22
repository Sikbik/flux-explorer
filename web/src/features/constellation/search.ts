import { MOST_HOPS, type Way } from "@/constellation/way";

/** What a link to a map says about it: ?hops=3&trace=sources&star=t1... */
export interface MapSearch {
  /** how far it goes, and which way */
  hops?: number;
  trace?: Way;
  /** An address to select. One that is not on the map joins it with the trail that connects it to the centre. */
  star?: string;
}

/** What looks like a transparent address. The router reads this file, so it leaves the checksum to others. */
const ADDRESS = /^t[13][1-9A-HJ-NP-Za-km-z]{33}$/;

/** A hand-typed link can hold anything; whatever makes no sense is left out. */
export function parseMapSearch(search: Record<string, unknown>): MapSearch {
  const hops = Number(search.hops);
  const { trace: way, star } = search;
  return {
    hops: Number.isInteger(hops) && hops >= 1 && hops <= MOST_HOPS ? hops : undefined,
    trace: way === "sources" || way === "destinations" || way === "both" ? way : undefined,
    star: typeof star === "string" && ADDRESS.test(star) ? star : undefined,
  };
}
