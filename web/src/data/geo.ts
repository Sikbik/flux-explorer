/**
 * Where FluxNodes are. The chain only knows their IP addresses; the Flux stats service looks each one up
 * (city level, so many nodes share a position). A source with nodes of its own, the simulator, brings its
 * own places by implementing `locations`.
 */
import type { ChainSource } from "@/data/contract";
import { Memo } from "./net/memo";
import { fetchNodeInfo } from "./stats";

export interface NodeLocation {
  lat: number;
  lon: number;
  country: string;
  /** ISO 3166 two letter code */
  countryCode: string;
  /** state, province or county */
  region: string | null;
  /** who runs the network the address belongs to */
  org: string | null;
  /** autonomous system, "AS24940" */
  asn: string | null;
  /** a data centre rather than a home or office line */
  hosting: boolean | null;
}

/** Keys are host IPs without the port. */
export type Locations = Map<string, NodeLocation>;

export interface LocatedSource extends ChainSource {
  locations(signal?: AbortSignal): Promise<Locations>;
}

const TTL = 10 * 60_000;

interface StatsRow {
  ip?: string;
  geolocation?: {
    lat?: number;
    lon?: number;
    country?: string;
    countryCode?: string;
    region?: string;
    regionName?: string;
    org?: string;
    isp?: string;
    asn?: string;
    hosting?: boolean;
  } | null;
}

const cache = new Memo(1);
/** The last good answer, for when the service is down. */
let latest: Locations | null = null;

/** Locations by host IP. Never fails: without an answer there are simply no known places. */
export async function loadLocations(source: ChainSource, signal?: AbortSignal): Promise<Locations> {
  if (isLocated(source)) return source.locations(signal);
  try {
    const load = async (s: AbortSignal) => mapLocations(await fetchNodeInfo(["ip", "geolocation"], s));
    latest = await cache.get("locations", TTL, load, signal);
  } catch {
    signal?.throwIfAborted();
  }
  return latest ?? new Map();
}

function isLocated(source: ChainSource): source is LocatedSource {
  return typeof (source as Partial<LocatedSource>).locations === "function";
}

export function mapLocations(rows: unknown[]): Locations {
  const places: Locations = new Map();
  for (const { ip, geolocation: g } of rows as StatsRow[]) {
    const host = ip?.split(":")[0];
    if (!host || !g || places.has(host)) continue;
    const { lat, lon } = g;
    // A node the service could not reach has zeros and empty strings instead of a place.
    if (typeof lat !== "number" || typeof lon !== "number" || (lat === 0 && lon === 0)) continue;
    // "AS24940 Hetzner Online GmbH". The holder of the network is one name per provider, while `org`
    // differs between address blocks: Hetzner alone goes by five names there.
    const [, asn = null, holder = null] = /^(AS\d+)\s*(.*)$/.exec(g.asn ?? "") ?? [];
    places.set(host, {
      lat,
      lon,
      country: g.country || "Unknown",
      countryCode: g.countryCode || "",
      region: g.regionName || g.region || null,
      org: holder || g.org || g.isp || null,
      asn,
      hosting: g.hosting ?? null,
    });
  }
  return places;
}
