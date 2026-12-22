/**
 * Flux Fusion, the Flux team's service for FLUX on other chains: what a main chain address has claimed there,
 * and can still claim. Fusion answers in FLUX as numbers; amounts leave here as zatoshis.
 *
 * Fusion also says which address on the other chain a claim went to. That links two chains' identities, so it
 * is not kept.
 */

const FUSION = "https://fusion.runonflux.io";

/** A chain's share of an address's block rewards. */
export interface ChainMining {
  chain: string;
  claimed: bigint;
  /** what arrived after fees */
  received: bigint;
  fees: bigint;
  claimable: bigint;
}

export interface MiningSummary {
  /** block rewards paid to the address since block 825,000, which every chain grants a tenth of */
  mined: bigint;
  rewards: number;
  /** a mining pool address, which Fusion whitelists before it may claim */
  isMiner: boolean;
  perChain: bigint;
  chains: ChainMining[];
}

/** A one time airdrop to holders of FLUX when a chain was started. */
export interface SnapshotClaim {
  /** the chain it is claimed on */
  chain: string;
  amount: bigint;
  claimed: boolean;
  /** taken from it when it was claimed */
  fee: bigint;
}

type Json = Record<string, unknown>;

const object = (v: unknown): Json => (typeof v === "object" && v !== null ? (v as Json) : {});
const number = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0);
const text = (v: unknown): string => (typeof v === "string" ? v : "");
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/** Through the decimal writing, so large sums keep every zatoshi a double holds. */
const zats = (flux: unknown): bigint => BigInt(number(flux).toFixed(8).replace(".", ""));

export function parseMining(data: unknown): MiningSummary {
  const summary = object(data);
  const satoshis = number(summary.satoshis);
  return {
    mined: Number.isSafeInteger(satoshis) ? BigInt(satoshis) : zats(summary.amount),
    rewards: number(summary.numberOfTxs),
    isMiner: summary.isMiner === true,
    perChain: zats(summary.maxClaimablePerChain),
    chains: list(summary.chainStatistics)
      .map((row) => {
        const chain = object(row);
        return {
          chain: text(chain.chain),
          claimed: zats(chain.claimedAmount),
          received: zats(chain.receivedAmount),
          fees: zats(chain.feesPaid),
          claimable: zats(chain.possibleToClaim),
        };
      })
      .filter((row) => row.chain),
  };
}

export function parseSnapshots(data: unknown): SnapshotClaim[] {
  return list(data)
    .map((row) => {
      const claim = object(row);
      return {
        // Fusion calls the chain it is claimed on "snapshot", and the chain that was photographed "chain".
        chain: text(claim.snapshot),
        amount: zats(claim.claimableAmount),
        claimed: text(claim.txid) !== "" || text(claim.claimedAddress) !== "",
        fee: zats(claim.fee),
      };
    })
    .filter((claim) => claim.chain && claim.amount > 0n);
}

async function answer(response: Response): Promise<unknown> {
  if (response.status === 429) throw new Error("Flux Fusion is limiting requests; try again later.");
  if (!response.ok) throw new Error(`Flux Fusion answered ${response.status}`);
  const body = object(await response.json());
  if (body.status !== "success") throw new Error("Flux Fusion sent an unexpected answer");
  return body.data;
}

export const fetchMining = async (address: string, signal?: AbortSignal): Promise<MiningSummary> =>
  parseMining(
    await answer(await fetch(`${FUSION}/coinbase/summary?address=${encodeURIComponent(address)}`, { signal })),
  );

export async function fetchSnapshots(address: string, signal?: AbortSignal): Promise<SnapshotClaim[]> {
  const response = await fetch(`${FUSION}/snapshots/available`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ addresses: [{ chain: "main", address }] }),
    signal,
  });
  return parseSnapshots(await answer(response));
}

/** The chains Fusion moves FLUX to at the moment, "main" among them. */
export const fetchActiveChains = async (signal?: AbortSignal): Promise<string[]> =>
  list(await answer(await fetch(`${FUSION}/swap/activechains`, { signal })))
    .map(text)
    .filter(Boolean);
