/** Amounts as the public APIs write them (decimal FLUX, as strings or JSON numbers) to zatoshis. */
import { fluxToZat } from "@/chain/units";
import type { Zat } from "@/data/contract";

/** Above this a double has no eighth decimal any more, so toFixed(8) would invent digits. */
const EXACT_TO_EIGHT_DECIMALS = 90_000_000;

export function toZat(flux: string | number): bigint {
  // The shortest decimal that reads back as the same double is what the server wrote.
  const text = typeof flux === "number" && Math.abs(flux) >= EXACT_TO_EIGHT_DECIMALS ? String(flux) : flux;
  return fluxToZat(text);
}

export const zatString = (flux: string | number): Zat => toZat(flux).toString();
