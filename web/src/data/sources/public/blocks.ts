/** Turns decoded blocks into the contract's shapes, except for what depends on the FluxNode registry. */
import { DEV_FUND_ADDRESS, isAppPaymentAddress, PON_HEIGHT, subsidyAt, tierRewardAt } from "@/chain/protocol";
import { ZAT_PER_FLUX } from "@/chain/units";
import {
  type Block,
  type BlockTx,
  type KindCounts,
  type NodeRef,
  type Payout,
  TIERS,
  type Tier,
  type TxKind,
} from "@/data/contract";
import type { DecodedBlock, DecodedTx } from "./rawblock";

/** What a source needs to classify a transaction, whichever API it came from. */
export interface KindInput {
  version: number;
  coinbase: boolean;
  node: "start" | "confirm" | null;
  shielded: boolean;
  outputs: readonly { value: bigint | string; address: string | null; data?: string }[];
}

/**
 * An app registration or update pays an app address, and its last output carries the hash of what is
 * registered, as 64 characters of text. FluxOS recognises it by the same signs.
 */
function paysForApp({ version, outputs }: KindInput, height: number): boolean {
  // Text ends at the first zero byte.
  const [message = ""] = /^(?:(?!00)..)*/.exec(outputs.at(-1)?.data ?? "") ?? [];
  if (version > 4 || message.length !== 128) return false;
  return outputs.some((o) => o.address !== null && BigInt(o.value) > 0n && isAppPaymentAddress(o.address, height));
}

export function txKind(tx: KindInput, height: number): TxKind {
  if (tx.coinbase) return "coinbase";
  if (tx.node) return tx.node;
  if (paysForApp(tx, height)) return "app";
  return tx.shielded ? "shielded" : "transfer";
}

export function isShielded(tx: Pick<DecodedTx, "saplingSpends" | "saplingOutputs" | "joinSplits">): boolean {
  return tx.saplingSpends + tx.saplingOutputs + tx.joinSplits > 0;
}

const SLOW_START_BLOCKS = 5_000;
const HALVING_BLOCKS = 655_350;

/** Block subsidy at any height (GetBlockSubsidy in main.cpp). */
export function blockSubsidy(height: number): bigint {
  if (height >= PON_HEIGHT) return subsidyAt(height)!;
  if (height === 1) return 13_020_000n * ZAT_PER_FLUX;
  const full = 150n * ZAT_PER_FLUX;
  const step = full / BigInt(SLOW_START_BLOCKS);
  if (height < SLOW_START_BLOCKS / 2) return step * BigInt(height);
  if (height < SLOW_START_BLOCKS) return step * BigInt(height + 1);
  const halvings = Math.floor((height - SLOW_START_BLOCKS / 2) / HALVING_BLOCKS);
  return full >> BigInt(Math.min(halvings, 2));
}

/** What single blocks of 2021 and 2022 created for the exchange and foundation funds and the swap pools. */
function fundAt(height: number): bigint {
  if (height === 836_274) return 7_500_000n * ZAT_PER_FLUX;
  if (height === 836_994) return 2_500_000n * ZAT_PER_FLUX;
  // Ten times, once a month
  const sinceFirst = height - 837_714;
  const isPool = sinceFirst >= 0 && sinceFirst % 21_600 === 0 && sinceFirst < 10 * 21_600;
  return isPool ? 22_000_000n * ZAT_PER_FLUX : 0n;
}

/**
 * Fees go to whoever the coinbase pays, so they are what it pays beyond what the block creates. A miner
 * could take less than its due, and then the fees cannot be told (null).
 */
export function blockFees(height: number, reward: bigint, otherTxs: number): bigint | null {
  // The first two blocks paid any amount they liked, but like every block with nothing else in it, no fees.
  if (otherTxs === 0) return 0n;
  const fees = reward - blockSubsidy(height) - fundAt(height);
  return fees >= 0n ? fees : null;
}

/** From here on every block pays a FluxNode of each tier. */
const NODE_PAYMENTS_HEIGHT = 560_000;
/** The upgrade of 2021 doubled their share of the mined subsidy. */
const FLUX_HEIGHT = 835_554;
/** Shares before that, in hundredths of a percent. */
const MINED_SHARES = { cumulus: 375n, nimbus: 625n, stratus: 1_500n } as const;

function tierReward(height: number, tier: Tier): bigint {
  if (height >= PON_HEIGHT) return tierRewardAt(height, tier)!;
  if (height < NODE_PAYMENTS_HEIGHT) return 0n;
  const share = MINED_SHARES[tier] * (height >= FLUX_HEIGHT ? 2n : 1n);
  return (blockSubsidy(height) * share) / 10_000n;
}

/** Who each coinbase output pays. Nodes are recognised by amount, as the order of the outputs is not a rule. */
export function payoutsOf(height: number, outputs: readonly { value: bigint; address: string | null }[]): Payout[] {
  const mined = height < PON_HEIGHT;
  const fund = fundAt(height);
  const unpaid = new Set(TIERS);
  const roleOf = (value: bigint, address: string | null, index: number): Payout["role"] => {
    if (fund > 0n && value === fund && address?.startsWith("t3")) return "fund";
    // A mined block pays its miner first.
    if (mined && index === 0) return "miner";
    if (!mined && address === DEV_FUND_ADDRESS) return "dev";
    const tier = [...unpaid].find((t) => value > 0n && value === tierReward(height, t));
    if (tier) unpaid.delete(tier);
    return tier ?? (mined ? "miner" : "dev");
  };
  return outputs.map(({ value, address }, index) => ({
    role: roleOf(value, address, index),
    address,
    value: value.toString(),
  }));
}

export function nodeRefOf(tx: DecodedTx): NodeRef | undefined {
  if (!tx.node) return undefined;
  const { collateral, tier, ip, address } = tx.node;
  return { collateral, tier, ip, address };
}

const total = (values: readonly { value: bigint }[]) => values.reduce((sum, o) => sum + o.value, 0n);

/**
 * The block as far as its own bytes tell. `confirmations`, `nextHash`, `producerPubKey` and the
 * details of the nodes involved are filled in by the source.
 */
export function mapBlock(raw: DecodedBlock): Block {
  const kinds: KindCounts = { coinbase: 0, transfer: 0, confirm: 0, start: 0, shielded: 0, app: 0 };
  let transferred = 0n;
  const txs: BlockTx[] = raw.txs.map((tx) => {
    const kind = txKind({ ...tx, node: tx.node?.type ?? null, shielded: isShielded(tx) }, raw.height);
    kinds[kind]++;
    const value = total(tx.outputs);
    if (kind !== "coinbase") transferred += value;
    const node = nodeRefOf(tx);
    return {
      txid: tx.txid,
      kind,
      value: value.toString(),
      inputs: tx.coinbase ? 1 : tx.spends.length,
      outputs: tx.outputs.length,
      ...(node && { node }),
    };
  });
  const coinbase = raw.txs[0]!;
  const reward = total(coinbase.outputs);
  return {
    height: raw.height,
    hash: raw.hash,
    time: raw.time,
    size: raw.size,
    type: raw.pon ? "pon" : "pow",
    txCount: raw.txs.length,
    kinds,
    transferred: transferred.toString(),
    fees: blockFees(raw.height, reward, raw.txs.length - 1)?.toString() ?? null,
    reward: reward.toString(),
    producer: raw.producer ? { collateral: raw.producer, tier: null, ip: null, address: null } : null,
    payouts: payoutsOf(raw.height, coinbase.outputs),
    version: raw.version,
    previousHash: raw.previousHash,
    nextHash: null,
    merkleRoot: raw.merkleRoot,
    saplingRoot: raw.saplingRoot,
    bits: raw.bits,
    confirmations: 0,
    signature: raw.signature,
    producerPubKey: null,
    header: raw.header,
    txs,
  };
}
