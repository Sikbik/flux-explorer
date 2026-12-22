/** Addresses with a known role: fixed by the protocol or FluxOS, or published by Flux Fusion. */
import { APP_PAYMENT_ADDRESSES, DEV_FUND_ADDRESS, FUNDING_ADDRESSES } from "@/chain/protocol";

/**
 * Flux Fusion's wallets on this chain: the one its own /swap/info names for swaps, and the one that sends the
 * payouts its claim records list as FLUX.
 */
const FUSION: ReadonlyMap<string, string> = new Map([
  ["t1abAp9oZenibGLFuZKyUjmL6FiATTaCYaj", "Fusion swaps"],
  ["t1Yum7okNzR5kW84dfgwqB23yy1BCcpHFPq", "Fusion claim payouts"],
]);

export function addressLabel(address: string): string | null {
  if (address === DEV_FUND_ADDRESS) return "Flux dev fund";
  if (APP_PAYMENT_ADDRESSES.some((a) => a.address === address)) return "FluxOS app payments";
  const funding = FUNDING_ADDRESSES.find((a) => a.address === address);
  if (funding) return funding.name;
  return FUSION.get(address) ?? null;
}
