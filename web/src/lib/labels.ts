/** Addresses whose role is fixed by the protocol or by FluxOS. */
import { APP_PAYMENT_ADDRESSES, DEV_FUND_ADDRESS, FUNDING_ADDRESSES } from "@/chain/protocol";

export function addressLabel(address: string): string | null {
  if (address === DEV_FUND_ADDRESS) return "Flux dev fund";
  if (APP_PAYMENT_ADDRESSES.some((a) => a.address === address)) return "FluxOS app payments";
  const funding = FUNDING_ADDRESSES.find((a) => a.address === address);
  if (funding) return funding.name;
  return null;
}
