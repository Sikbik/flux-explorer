import { useQuery } from "@tanstack/react-query";
import { loadLocations, type NodeLocation } from "@/data/geo";
import { useSource } from "./source";

export type { NodeLocation };

export const hostOf = (ip: string | null | undefined): string => (ip ? (ip.split(":")[0] ?? "") : "");

/** Where FluxNodes are, keyed by host IP. Fails soft: an empty map just means no places. */
export function useLocations(enabled = true) {
  const source = useSource();
  return useQuery({
    enabled,
    queryKey: [source.id, "locations"],
    queryFn: ({ signal }) => loadLocations(source, signal),
    staleTime: 10 * 60_000,
    refetchInterval: 10 * 60_000,
    refetchOnMount: false,
  });
}

export function placeName(location: NodeLocation | undefined): string | null {
  if (!location) return null;
  const region = location.region && location.region !== location.country ? location.region : null;
  return region ? `${region}, ${location.countryCode}` : location.country;
}
