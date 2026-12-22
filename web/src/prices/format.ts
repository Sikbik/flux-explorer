/**
 * FLUX's price history as the price service serves it: one file per month with a 32 bit float (little endian)
 * for every five minutes, NaN where nothing is known, `daily.json` with the last price of each day, and
 * `index.json` to say what there is.
 */

/** Seconds that one value covers. */
export const PRICE_STEP = 300;

/**
 * `daily.json`: the price at the end of each day, for charts over years, which need no finer, and for today's,
 * the newest there is.
 */
export interface DailyPrices {
  /** the first day, in days since 1970 */
  from: number;
  /** a price a day from there, null where there is none */
  close: (number | null)[];
}

export const DAILY_FILE = "daily.json";

export interface PriceIndex {
  step: number;
  source: string;
  license: string;
  months: Record<string, unknown>;
}

/** "2026-12" for a unix time, in UTC. */
export const monthOf = (unix: number): string => new Date(unix * 1000).toISOString().slice(0, 7);

export const monthStart = (month: string): number => Date.parse(`${month}-01T00:00:00Z`) / 1000;

/** The slot of a month that a time falls into. */
export const slotOf = (month: string, unix: number): number => Math.floor((unix - monthStart(month)) / PRICE_STEP);

export const monthFile = (month: string): string => `${month}.bin`;

export function decodeSlots(bytes: ArrayBuffer): Float32Array {
  const view = new DataView(bytes);
  const values = new Float32Array(Math.floor(bytes.byteLength / 4));
  for (let i = 0; i < values.length; i++) values[i] = view.getFloat32(i * 4, true);
  return values;
}
