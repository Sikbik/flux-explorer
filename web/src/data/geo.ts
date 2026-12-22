/**
 * Where FluxNodes are. The chain only knows their IP addresses; the Flux stats service looks each one up
 * (city level, so many nodes share a position). A source with nodes of its own, the simulator, brings its
 * own places by implementing `locations`.
 */
import { type ChainSource, SourceError } from "@/data/contract";
import { HttpClient, parseJson } from "./net/http";
import { Memo } from "./net/memo";
import { pause } from "./net/time";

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

const SERVICE = "https://stats.runonflux.io";
const PATH = "/fluxinfo?projection=ip,geolocation";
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
    latest = await cache.get("locations", TTL, (s) => fetchLocations(s), signal);
  } catch {
    signal?.throwIfAborted();
  }
  return latest ?? new Map();
}

function isLocated(source: ChainSource): source is LocatedSource {
  return typeof (source as Partial<LocatedSource>).locations === "function";
}

export async function fetchLocations(signal?: AbortSignal, fetchFn?: typeof fetch): Promise<Locations> {
  const client = new HttpClient({ bases: [SERVICE], timeout: 20_000, fetch: fetchFn });
  for (let attempt = 0; ; attempt++) {
    const { status, body } = await client.get(PATH, { signal });
    if (status === 200) return mapLocations(parseJson(body, client.name));
    if (attempt > 0) throw new SourceError("unavailable", `${client.name} answered with an error (HTTP ${status}).`);
    await pause(1_500, signal);
  }
}

export function mapLocations(answer: unknown): Locations {
  const rows = Array.isArray(answer) ? answer : (answer as { data?: unknown } | null)?.data;
  if (!Array.isArray(rows)) throw new SourceError("invalid", "Unexpected node locations: there is no list.");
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
