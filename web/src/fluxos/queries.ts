/** Cached FluxOS reads. The figures change slowly, so they are refetched every ten minutes at most. */
import { useQuery } from "@tanstack/react-query";
import { fetchApps, fetchCapacity } from "./api";

const TEN_MINUTES = 10 * 60_000;

export const useCapacity = (enabled = true) =>
  useQuery({
    queryKey: ["fluxos", "capacity"],
    queryFn: ({ signal }) => fetchCapacity(signal),
    staleTime: TEN_MINUTES,
    retry: 1,
    enabled,
  });

export const useApps = () =>
  useQuery({
    queryKey: ["fluxos", "apps"],
    queryFn: ({ signal }) => fetchApps(signal),
    staleTime: TEN_MINUTES,
    retry: 1,
  });
