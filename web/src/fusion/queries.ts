/** Cached Fusion reads. Fusion allows a few thousand requests in four hours, so answers are kept a while. */
import { useQuery } from "@tanstack/react-query";
import { fetchActiveChains, fetchClaims, fetchMining, fetchSnapshots } from "./api";

const TEN_MINUTES = 10 * 60_000;
const HOUR = 6 * TEN_MINUTES;

export const useFusion = (address: string, enabled: boolean) =>
  useQuery({
    queryKey: ["fusion", "address", address],
    queryFn: async ({ signal }) => {
      const [mining, airdrops, records] = await Promise.all([
        fetchMining(address, signal),
        fetchSnapshots(address, signal),
        fetchClaims(address, signal),
      ]);
      return { mining, airdrops, records };
    },
    staleTime: TEN_MINUTES,
    retry: 1,
    enabled,
  });

export const useActiveChains = (enabled: boolean) =>
  useQuery({
    queryKey: ["fusion", "chains"],
    queryFn: ({ signal }) => fetchActiveChains(signal),
    staleTime: HOUR,
    retry: 1,
    enabled,
  });
