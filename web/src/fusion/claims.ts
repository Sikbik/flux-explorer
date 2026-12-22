/** Both kinds of claim an address has, chain by chain. */
import type { ChainMining, ClaimRecord, MiningSummary, SnapshotClaim } from "./api";
import { chainOf } from "./chains";

/** Shut down for good on 21 September 2026; what was left to claim is paid out as FLUX. */
const RETIRED = new Set(["erg"]);

export interface ChainClaims {
  chain: string;
  name: string;
  /** paused: Fusion is not moving FLUX to it at the moment */
  state: "open" | "retired" | "paused";
  /** block reward share and airdrop together */
  toClaim: bigint;
  claimed: bigint;
  fees: bigint;
  mining: ChainMining | null;
  airdrop: { claimed: bigint; unclaimed: bigint } | null;
  /** where its claims were paid, the latest first: on the chain, or as FLUX */
  paidTo: { address: string; asFlux: boolean }[];
}

export interface Claims {
  chains: ChainClaims[];
  toClaim: bigint;
  claimed: bigint;
}

/** `active` is null when Fusion's list of chains could not be read: then no chain is called paused. */
export function claimsByChain(
  mining: MiningSummary | null,
  airdrops: readonly SnapshotClaim[],
  active: readonly string[] | null,
  records: readonly ClaimRecord[] = [],
): Claims {
  const order = [...(mining?.chains.map((c) => c.chain) ?? []), ...airdrops.map((a) => a.chain)];
  const chains = [...new Set(order)].map((chain): ChainClaims => {
    const share = mining?.chains.find((c) => c.chain === chain) ?? null;
    const drops = airdrops.filter((a) => a.chain === chain);
    const airdrop =
      drops.length === 0
        ? null
        : {
            claimed: drops.reduce((sum, a) => (a.claimed ? sum + a.amount : sum), 0n),
            unclaimed: drops.reduce((sum, a) => (a.claimed ? sum : sum + a.amount), 0n),
          };
    const paid = new Map([...records, ...drops].filter((c) => c.chain === chain && c.to).map((c) => [c.to, c.asFlux]));
    return {
      chain,
      name: chainOf(chain).name,
      state: RETIRED.has(chain) ? "retired" : active && !active.includes(chain) ? "paused" : "open",
      toClaim: (share?.claimable ?? 0n) + (airdrop?.unclaimed ?? 0n),
      claimed: (share?.claimed ?? 0n) + (airdrop?.claimed ?? 0n),
      fees: drops.reduce((sum, a) => (a.claimed ? sum + a.fee : sum), share?.fees ?? 0n),
      mining: share,
      airdrop,
      paidTo: [...paid].map(([address, asFlux]) => ({ address, asFlux })),
    };
  });
  return {
    chains,
    toClaim: chains.reduce((sum, c) => sum + c.toClaim, 0n),
    claimed: chains.reduce((sum, c) => sum + c.claimed, 0n),
  };
}
