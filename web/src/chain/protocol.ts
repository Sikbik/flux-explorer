/**
 * Flux consensus facts the interface uses, from the C++ reference daemon
 * (chainparams.cpp, main.cpp `GetBlockSubsidy` and `GetFluxnodeSubsidy`, fluxnode.h)
 * and, for app payments, from FluxOS (explorerService.js, config/networks/mainnet.js).
 */
import type { Tier, TierCounts } from "@/data/contract";
import { ZAT_PER_FLUX } from "./units";

/** First proof-of-node block. There is no mining after it. */
/** From this height the coinbase pays one FluxNode of each tier, next to the miner. */
export const NODE_PAYMENTS_HEIGHT = 560_000;
export const PON_HEIGHT = 2_020_000;
/** Target spacing of proof-of-node slots, seconds. */
export const BLOCK_SECONDS = 30;
export const PON_SUBSIDY = 14n * ZAT_PER_FLUX;
export const REDUCTION_INTERVAL = 1_051_200;
export const MAX_REDUCTIONS = 20;
/** A node must confirm again within this many blocks or it expires. */
export const CONFIRM_EXPIRY_BLOCKS = 640;
/** A start transaction that is not confirmed within this many blocks lapses. */
export const START_EXPIRY_BLOCKS = 240;

export const DEV_FUND_ADDRESS = "t3hPu1YDeGUCp8m7BQCnnNUmRMJBa5RadyA";

/** One-time mints written into consensus during the mining era (chainparams.cpp). */
export const FUNDING_ADDRESSES: readonly { address: string; name: string }[] = [
  { address: "t3ThbWogDoAjGuS6DEnmN1GWJBRbVjSUK4T", name: "Protocol swap pool" },
  { address: "t3PMbbA5YBMrjSD3dD16SSdXKuKovwmj6tS", name: "Protocol exchange fund" },
  { address: "t3XjYMBvwxnXVv9jqg4CgokZ3f7kAoXPQL8", name: "Protocol foundation fund" },
];

/** Addresses FluxOS app registrations and updates pay, with the first height each is in force. */
export const APP_PAYMENT_ADDRESSES: readonly { address: string; from: Height }[] = [
  { address: "t1LUs6quf7TB2zVZmexqPQdnqmrFMGZGjV6", from: 694_000 },
  { address: "t3aGJvdtd8NR6GrnqnRuVEzH6MbrXuJFLUX", from: 1_300_000 },
  { address: "t3NryfAQLGeFs9jEoeqsxmBN2QLRaRKFLUX", from: 1_670_000 },
];
type Height = number;

export function isAppPaymentAddress(address: string, height: number): boolean {
  return APP_PAYMENT_ADDRESSES.some((a) => a.address === address && height >= a.from);
}

export interface TierInfo {
  id: Tier;
  name: string;
  /** collateral locked per node, zatoshis */
  collateral: bigint;
  /** share of the subsidy, in fourteenths */
  share: number;
}

export const TIER_INFO: Record<Tier, TierInfo> = {
  cumulus: { id: "cumulus", name: "Cumulus", collateral: 1_000n * ZAT_PER_FLUX, share: 1 },
  nimbus: { id: "nimbus", name: "Nimbus", collateral: 12_500n * ZAT_PER_FLUX, share: 3.5 },
  stratus: { id: "stratus", name: "Stratus", collateral: 40_000n * ZAT_PER_FLUX, share: 9 },
};

export function tierFromCollateral(amount: bigint): Tier | null {
  for (const info of Object.values(TIER_INFO)) if (info.collateral === amount) return info.id;
  return null;
}

/** Number of 10% cuts in force at a proof-of-node height. */
export function reductionsAt(height: number): number {
  if (height < PON_HEIGHT) return 0;
  return Math.min(Math.floor((height - PON_HEIGHT) / REDUCTION_INTERVAL), MAX_REDUCTIONS);
}

function subsidyAfter(reductions: number): bigint {
  let subsidy = PON_SUBSIDY;
  for (let i = 0; i < reductions; i++) subsidy = (subsidy * 9n) / 10n;
  return subsidy;
}

/** Block subsidy at a proof-of-node height, in zatoshis; null for the mined era. */
export function subsidyAt(height: number): bigint | null {
  return height < PON_HEIGHT ? null : subsidyAfter(reductionsAt(height));
}

export function tierRewardAt(height: number, tier: Tier): bigint | null {
  const subsidy = subsidyAt(height);
  if (subsidy === null) return null;
  const share = BigInt(Math.round(TIER_INFO[tier].share * 1e8));
  return (subsidy * share) / PON_SUBSIDY;
}

/**
 * The tiers whose rewards at a height add up to exactly an amount, for naming what an address was paid: one
 * tier's, or those of several tiers paid to it in one block. Null where no set of tiers makes the amount.
 */
export function tiersPaid(height: number, amount: bigint): Tier[] | null {
  const tiers = Object.values(TIER_INFO).map((info) => info.id);
  for (let chosen = 1; chosen < 1 << tiers.length; chosen++) {
    const set = tiers.filter((_, i) => chosen & (1 << i));
    if (set.reduce((sum, tier) => sum + (tierRewardAt(height, tier) ?? 0n), 0n) === amount) return set;
  }
  return null;
}

/** What the dev fund receives from the subsidy (fees come on top). */
export function devRewardAt(height: number): bigint | null {
  const subsidy = subsidyAt(height);
  if (subsidy === null) return null;
  return (
    subsidy - tierRewardAt(height, "cumulus")! - tierRewardAt(height, "nimbus")! - tierRewardAt(height, "stratus")!
  );
}

export interface Reduction {
  /** which cut this is, 1-based */
  index: number;
  height: number;
  before: bigint;
  after: bigint;
}

export function reductionSchedule(): Reduction[] {
  return Array.from({ length: MAX_REDUCTIONS }, (_, i) => ({
    index: i + 1,
    height: PON_HEIGHT + (i + 1) * REDUCTION_INTERVAL,
    before: subsidyAfter(i),
    after: subsidyAfter(i + 1),
  }));
}

export function nextReduction(height: number): (Reduction & { blocksAway: number; secondsAway: number }) | null {
  const next = reductionSchedule().find((r) => r.height > height);
  if (!next) return null;
  const blocksAway = next.height - height;
  return { ...next, blocksAway, secondsAway: blocksAway * BLOCK_SECONDS };
}

/** Coins created by proof-of-node subsidies in blocks (from, to]. */
export function mintedBetween(from: number, to: number): bigint {
  let total = 0n;
  let height = Math.max(from, PON_HEIGHT - 1) + 1;
  while (height <= to) {
    const reductions = reductionsAt(height);
    const periodEnd =
      reductions >= MAX_REDUCTIONS ? to : Math.min(to, PON_HEIGHT + (reductions + 1) * REDUCTION_INTERVAL - 1);
    total += subsidyAfter(reductions) * BigInt(periodEnd - height + 1);
    height = periodEnd + 1;
  }
  return total;
}

/**
 * Where a node stands now: 1 is paid by the next block. One node per tier is paid in every block and goes
 * to the back, so a place read some blocks ago has moved up by that many, give or take nodes joining and
 * leaving. `rank` counts from 0 at the block the queue was read.
 */
export function queuePlace(rank: number, size: number, blocksSince: number): number {
  if (size <= 0) return rank + 1;
  return ((((rank - Math.max(0, blocksSince)) % size) + size) % size) + 1;
}

/** Seconds until a node is paid, for a queue read at the tip. */
export function payoutEtaSeconds(rank: number): number {
  return (rank + 1) * BLOCK_SECONDS;
}

/** A node earns one tier reward per full pass of its tier's queue. */
export function dailyEarnings(height: number, tier: Tier, counts: TierCounts): bigint {
  const reward = tierRewardAt(height, tier) ?? 0n;
  const size = BigInt(Math.max(1, counts[tier]));
  const blocksPerDay = BigInt(86_400 / BLOCK_SECONDS);
  return (reward * blocksPerDay) / size;
}
