/** Figures from the daily prices, and dollars as the explorer writes them. */
import { fluxNumber } from "@/chain/units";
import type { DailyPrices } from "./format";

const DAY = 86_400;

/** The newest price there is. */
export const latestPrice = (daily: DailyPrices): number | null =>
  daily.close.findLast((price) => price !== null) ?? null;

/** By how much the price has changed since so many days ago, as a fraction. */
export function changeSince(daily: DailyPrices, days: number): number | null {
  const now = latestPrice(daily);
  const then = daily.close.at(-1 - days);
  return now !== null && then ? now / then - 1 : null;
}

/** A price with the time of its day, from the first day on; days without one are left as gaps. */
export const dailyPoints = (daily: DailyPrices): { t: number; v: [number | null] }[] =>
  daily.close.map((price, i) => ({ t: (daily.from + i) * DAY, v: [price] }));

export function highestPrice(daily: DailyPrices): { price: number; time: number } | null {
  let best: { price: number; time: number } | null = null;
  daily.close.forEach((price, i) => {
    if (price !== null && (!best || price > best.price)) best = { price, time: (daily.from + i) * DAY };
  });
  return best;
}

/** What an amount of FLUX, in zatoshis, is worth at a price. */
export const usdOf = (zat: string | bigint, price: number): number => fluxNumber(zat) * price;

const millions = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  notation: "compact",
  maximumSignificantDigits: 3,
});
const dollars = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
const cents = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const small = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumSignificantDigits: 3 });

/** A sum of money: "$17.3M", "$69,603", "$2.73", and "under $0.01" rather than nothing. */
export function formatUsd(value: number): string {
  const size = Math.abs(value);
  if (size >= 1_000_000) return millions.format(value);
  if (size >= 1_000) return dollars.format(value);
  if (size > 0 && size < 0.005) return "under $0.01";
  return cents.format(value);
}

/** The price of one FLUX, which is worth less than a dollar and so is told in three figures: "$0.0399". */
export function formatPrice(value: number): string {
  // A whole number of cents is written with both places, "$0.10" and not "$0.1".
  const inCents = Math.abs(value * 100 - Math.round(value * 100)) < 1e-9;
  return Math.abs(value) >= 1 || inCents ? cents.format(value) : small.format(value);
}

/** "≈ $17.3M": what an amount is worth, said as the estimate it is. */
export function worth(zat: string | bigint, price: number): string {
  const value = formatUsd(usdOf(zat, price));
  // Held to its figure, so a line never ends on the sign.
  return value.startsWith("under") ? value : `≈\u00a0${value}`;
}
