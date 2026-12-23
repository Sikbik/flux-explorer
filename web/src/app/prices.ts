/**
 * FLUX's price, for showing what amounts are worth. Null where there is no price service or it gives none, and with
 * the made-up network, whose amounts are not FLUX.
 */
import { useQuery } from "@tanstack/react-query";
import { loadDaily, loadPrices, pricesUrl } from "@/prices/client";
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

/** The site of the price service in use, to name it where its prices are shown, or null if there is none. */
export function usePriceSite(): { host: string; origin: string } | null {
  const real = useSource().id !== "demo";
  const query = useQuery({
    queryKey: ["prices", "site", real],
    enabled: real,
    queryFn: async () => {
      const url = await pricesUrl();
      return url === null ? null : new URL(url);
    },
    staleTime: Number.POSITIVE_INFINITY,
  });
  return query.data ?? null;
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
