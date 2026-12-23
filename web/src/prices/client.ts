/** Reads the price history of a price service, to price transactions at their time. */
import {
  DAILY_FILE,
  type DailyPrices,
  decodeSlots,
  monthFile,
  monthOf,
  PRICE_STEP,
  type PriceIndex,
  slotOf,
} from "./format";

/** The price service of a site that another web server serves, if it was built with one. */
const BUILT_IN: string | null = import.meta.env.VITE_PRICES_URL ?? null;

let named: Promise<string | null> | undefined;

/**
 * Where the prices are read, or null if there is no price service. The explorer's server names one in `/config.json`
 * (`EXPLORER_PRICES`), and its security policy then allows the browser to ask it.
 */
export function pricesUrl(): Promise<string | null> {
  named ??= fetch("/config.json")
    .then(async (response) => {
      // A server without the file answers with a page, or with an error.
      if (!response.ok || !response.headers.get("content-type")?.includes("json")) return BUILT_IN;
      const { prices } = (await response.json()) as { prices?: unknown };
      return typeof prices === "string" ? prices : null;
    })
    .catch(() => {
      // Ask again next time rather than settle for this after a passing failure.
      named = undefined;
      return BUILT_IN;
    });
  return named;
}

/** How far back a price may be taken from where the history has a gap. */
const REACH = 86_400;
/** Month files read at once. */
const AT_ONCE = 4;

export interface Prices {
  source: string;
  license: string;
  /** what one FLUX was worth in US dollars at a time, or null where no price is near it */
  at(time: number): number | null;
}

export function priceAt(months: ReadonlyMap<string, Float32Array>, time: number): number | null {
  for (let t = time; t > time - REACH; t -= PRICE_STEP) {
    const month = monthOf(t);
    const value = months.get(month)?.[slotOf(month, t)];
    if (value !== undefined && !Number.isNaN(value)) return value;
  }
  return null;
}

/**
 * The prices around the given times, or null if there is no service or it has none to give. Only the months asked about are
 * read, so the service learns which months an export covers, and never the address.
 */
export async function loadPrices(times: Iterable<number>, signal?: AbortSignal): Promise<Prices | null> {
  const service = await pricesUrl();
  if (service === null) return null;
  const response = await fetch(`${service}/index.json`, { signal });
  if (!response.ok || !response.headers.get("content-type")?.includes("json")) return null;
  const index = (await response.json()) as PriceIndex;
  if (index.step !== PRICE_STEP) return null;

  const wanted = new Set<string>();
  for (const time of times) wanted.add(monthOf(time)).add(monthOf(time - REACH));
  const queue = [...wanted].filter((month) => month in index.months);
  const months = new Map<string, Float32Array>();
  const read = async () => {
    for (let month = queue.pop(); month !== undefined; month = queue.pop()) {
      const file = await fetch(`${service}/${monthFile(month)}`, { signal });
      if (file.ok) months.set(month, decodeSlots(await file.arrayBuffer()));
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, read));
  return { source: index.source, license: index.license, at: (time) => priceAt(months, time) };
}

/** The daily prices, or null if there is no service or it has none to give. */
export async function loadDaily(signal?: AbortSignal): Promise<DailyPrices | null> {
  const service = await pricesUrl();
  if (service === null) return null;
  const response = await fetch(`${service}/${DAILY_FILE}`, { signal });
  if (!response.ok || !response.headers.get("content-type")?.includes("json")) return null;
  const daily = (await response.json()) as DailyPrices;
  return Number.isInteger(daily.from) && Array.isArray(daily.close) ? daily : null;
}
