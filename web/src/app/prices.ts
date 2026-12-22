/**
 * FLUX's price, for showing what amounts are worth. Null where the price service gives none, and with the
 * made-up network, whose amounts are not FLUX.
 */
import { useQuery } from "@tanstack/react-query";
import { loadDaily, loadPrices } from "@/prices/client";
import { latestPrice } from "@/prices/daily";
import { PRICE_STEP } from "@/prices/format";
import { useSource } from "./source";

/** A price at the end of each day, and today's newest. */
export function useDailyPrices() {
  // Part of the key, so that a price read before turning to the made-up network is not shown on it.
  const real = useSource().id !== "demo";
  return useQuery({
    queryKey: ["prices", "daily", real],
    enabled: real,
    queryFn: ({ signal }) => loadDaily(signal),
    staleTime: 60_000,
    refetchInterval: 5 * 60_000,
  });
}

export function usePriceNow(): number | null {
  const daily = useDailyPrices().data;
  return daily ? latestPrice(daily) : null;
}

/** The price at a time, to five minutes. */
export function usePriceAt(time: number | undefined): number | null {
  const real = useSource().id !== "demo";
  const slot = time === undefined ? undefined : time - (time % PRICE_STEP);
  const query = useQuery({
    queryKey: ["prices", "at", slot, real],
    enabled: real && slot !== undefined,
    queryFn: async ({ signal }) => (await loadPrices([slot!], signal))?.at(slot!) ?? null,
    staleTime: 10 * 60_000,
  });
  return query.data ?? null;
}
