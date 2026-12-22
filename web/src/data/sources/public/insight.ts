/** The Insight API of the current explorer (explorer.runonflux.io/api): its answers, and how they map. */
import { bytesToHex, hexToBytes } from "@noble/hashes/utils.js";
import type {
  AddressTx,
  DayStats,
  Distribution,
  FluxNodeOp,
  Hash,
  RichEntry,
  ScriptKind,
  ShieldedPart,
  Tier,
  TierCounts,
  Transaction,
  TxInput,
  TxOutput,
  Utxo,
} from "@/data/contract";
import { toZat, zatString } from "./amounts";
import { txKind } from "./blocks";
import { pushedData } from "./rawblock";

export interface InsightTx {
  txid: string;
  version: number;
  blockhash?: string;
  /** -1 while unconfirmed */
  blockheight?: number;
  confirmations?: number;
  size?: number;
  /** the block's time; while unconfirmed the time of the answer */
  time?: number;
  blocktime?: number;
  vin?: {
    coinbase?: string;
    txid?: string;
    vout?: number;
    addr?: string | null;
    value?: number;
    valueSat?: number;
  }[];
  vout?: {
    n: number;
    value: string;
    scriptPubKey: { hex?: string; type?: string; addresses?: string[] };
    spentTxId?: string | null;
    spentHeight?: number | null;
  }[];
  fees?: number;
  vjoinsplit?: { vpub_old: string; vpub_new: string }[];
  valueBalance?: number;
  spendDescs?: unknown[];
  outputDescs?: unknown[];
  /** FluxNode transactions: 2 is a start, 4 a confirmation */
  nType?: number;
  collateralOutputHash?: string;
  collateralOutputIndex?: number;
  sigTime?: number;
  ip?: string;
  updateType?: number;
  benchmarkTier?: string;
  benchmarkSigTime?: number;
}

export interface InsightBlockRow {
  height: number;
  hash: string;
  time: number;
}

export interface InsightAddress {
  addrStr: string;
  balance: number;
  totalReceived: number;
  totalSent: number;
  txApperances: number;
  /** transactions that wait for a block; none of the numbers above includes them */
  unconfirmedTxApperances: number;
  /** the newest transactions, as many as asked for; those that wait for a block come first */
  transactions: Hash[];
}

/** The transactions that the sums include, newest first. So they are as of the block of the first one. */
export const countedIn = (address: Pick<InsightAddress, "transactions" | "unconfirmedTxApperances">): Hash[] =>
  address.transactions.slice(address.unconfirmedTxApperances);

export interface InsightUtxo {
  txid: string;
  vout: number;
  satoshis: number;
  /** missing while the transaction is unconfirmed */
  height?: number;
  /** true for block rewards too young to be spent; for older ones it is missing, as for payments */
  coinbase?: boolean;
}

const SCRIPT_KINDS: Record<string, ScriptKind> = {
  pubkeyhash: "p2pkh",
  scripthash: "p2sh",
  pubkey: "p2pk",
  nulldata: "opreturn",
};

const NODE_START = 2;
const NODE_CONFIRM = 4;

export function tierFromName(name: string | undefined): Tier | null {
  const tier = name?.toLowerCase();
  return tier === "cumulus" || tier === "nimbus" || tier === "stratus" ? tier : null;
}

type InsightIn = NonNullable<InsightTx["vin"]>[number];
type InsightOut = NonNullable<InsightTx["vout"]>[number];

function inputValue(input: InsightIn): bigint | null {
  if (input.valueSat !== undefined && Number.isSafeInteger(input.valueSat)) return BigInt(input.valueSat);
  return input.value === undefined ? null : toZat(input.value);
}

function mapInput(input: InsightIn): TxInput {
  if (input.coinbase !== undefined) return { coinbase: input.coinbase, address: null, value: null };
  return {
    txid: input.txid,
    vout: input.vout,
    address: input.addr ?? null,
    value: inputValue(input)?.toString() ?? null,
  };
}

function scriptKind({ type, hex }: InsightOut["scriptPubKey"]): ScriptKind {
  if (hex?.startsWith("6a")) return "opreturn";
  return SCRIPT_KINDS[type ?? ""] ?? "nonstandard";
}

function mapOutput(output: InsightOut): TxOutput {
  const { scriptPubKey: script, spentTxId, spentHeight } = output;
  const type = scriptKind(script);
  const mapped: TxOutput = {
    n: output.n,
    value: zatString(output.value),
    address: script.addresses?.[0] ?? null,
    type,
  };
  if (type === "opreturn" && script.hex) mapped.data = bytesToHex(pushedData(hexToBytes(script.hex)));
  if (spentTxId === null) mapped.spentBy = null;
  // Spent by a transaction that is still waiting for a block: on chain it is unspent.
  else if (spentTxId) mapped.spentBy = spentHeight && spentHeight > 0 ? { txid: spentTxId, height: spentHeight } : null;
  return mapped;
}

function mapShielded(tx: InsightTx): ShieldedPart | null {
  const saplingSpends = tx.spendDescs?.length ?? 0;
  const saplingOutputs = tx.outputDescs?.length ?? 0;
  const joinSplits = tx.vjoinsplit ?? [];
  if (saplingSpends + saplingOutputs + joinSplits.length === 0) return null;
  const sum = (pick: (j: { vpub_old: string; vpub_new: string }) => string) =>
    joinSplits.reduce((total, j) => total + toZat(pick(j)), 0n).toString();
  return {
    saplingBalance: zatString(tx.valueBalance ?? 0),
    saplingSpends,
    saplingOutputs,
    joinSplits: joinSplits.length,
    sproutIn: sum((j) => j.vpub_old),
    sproutOut: sum((j) => j.vpub_new),
  };
}

function mapNodeOp(tx: InsightTx): FluxNodeOp | null {
  if (tx.nType !== NODE_START && tx.nType !== NODE_CONFIRM) return null;
  const confirm = tx.nType === NODE_CONFIRM;
  return {
    type: confirm ? "confirm" : "start",
    collateral: `${tx.collateralOutputHash}:${tx.collateralOutputIndex ?? 0}`,
    ip: tx.ip || null,
    tier: tierFromName(tx.benchmarkTier),
    updateType: confirm ? (tx.updateType === 0 ? "initial" : "update") : null,
    signTime: tx.sigTime ?? null,
    benchmarkTime: confirm ? (tx.benchmarkSigTime ?? null) : null,
  };
}

/** What goes in minus what comes out, pools included; null when an input value is unknown. */
function mapFee(tx: InsightTx, shielded: ShieldedPart | null): bigint | null {
  let fee = 0n;
  for (const input of tx.vin ?? []) {
    const value = inputValue(input);
    if (value === null) return tx.fees === undefined ? null : toZat(tx.fees);
    fee += value;
  }
  for (const output of tx.vout ?? []) fee -= toZat(output.value);
  if (shielded) fee += BigInt(shielded.saplingBalance) + BigInt(shielded.sproutOut) - BigInt(shielded.sproutIn);
  return fee;
}

export function mapTx(tx: InsightTx): Transaction {
  const inputs = (tx.vin ?? []).map(mapInput);
  const outputs = (tx.vout ?? []).map(mapOutput);
  const shielded = mapShielded(tx);
  const fluxnode = mapNodeOp(tx);
  const coinbase = inputs.some((input) => input.coinbase !== undefined);
  const mined = tx.blockhash !== undefined && tx.blockheight !== undefined && tx.blockheight >= 0;
  return {
    txid: tx.txid,
    version: tx.version,
    kind: txKind(
      { version: tx.version, coinbase, node: fluxnode?.type ?? null, shielded: shielded !== null, outputs },
      mined ? tx.blockheight! : Number.MAX_SAFE_INTEGER,
    ),
    block: mined ? { height: tx.blockheight!, hash: tx.blockhash!, time: tx.blocktime ?? tx.time ?? 0 } : null,
    confirmations: mined ? (tx.confirmations ?? 0) : 0,
    size: tx.size ?? null,
    inputs,
    outputs,
    shielded,
    fluxnode,
    fee: coinbase ? "0" : (mapFee(tx, shielded)?.toString() ?? null),
  };
}

/** How many others a line of an address history names. */
export const PARTIES_SHOWN = 4;

/** What a transaction paid to `address`, and what it took from there. */
export function flowsOf(tx: Pick<Transaction, "inputs" | "outputs">, address: string) {
  let received = 0n;
  let spent = 0n;
  for (const output of tx.outputs) if (output.address === address) received += BigInt(output.value);
  for (const input of tx.inputs) if (input.address === address) spent += BigInt(input.value ?? 0);
  return { received, spent };
}

/** One line of an address history: what the transaction changed for `address`, and who else took part. */
export function mapAddressTx(row: InsightTx, address: string): AddressTx {
  const tx = mapTx(row);
  const { received, spent } = flowsOf(tx, address);
  const delta = received - spent;
  const others = new Set<string>();
  for (const side of delta < 0n ? tx.outputs : tx.inputs) {
    if (side.address && side.address !== address) others.add(side.address);
    if (others.size === PARTIES_SHOWN) break;
  }
  return {
    txid: tx.txid,
    height: tx.block?.height ?? null,
    time: tx.block?.time ?? row.time ?? Math.floor(Date.now() / 1000),
    kind: tx.kind,
    delta: delta.toString(),
    counterparties: [...others],
  };
}

/** The outputs that are in a block, newest first. */
export function mapUtxos(rows: readonly InsightUtxo[]): Utxo[] {
  return rows
    .flatMap(({ txid, vout, satoshis, height = 0, coinbase }): Utxo[] =>
      height > 0 ? [{ txid, vout, value: String(satoshis), height, coinbase: coinbase === true }] : [],
    )
    .sort((a, b) => b.height - a.height || a.vout - b.vout);
}

export interface InsightRichRow {
  address: string;
  balance: number;
}

export function mapRichList(rows: readonly InsightRichRow[]): RichEntry[] {
  return rows.map((row, i) => ({
    rank: i + 1,
    address: row.address,
    balance: zatString(row.balance),
    txCount: null,
  }));
}

export interface InsightInterval {
  min: number;
  max: number;
  count: number;
  sum: number;
}

export function mapDistribution(intervals: readonly InsightInterval[], rich: readonly RichEntry[]): Distribution {
  const buckets = [...intervals]
    .sort((a, b) => a.min - b.min)
    .map((row, i, all) => ({
      min: zatString(row.min),
      max: i === all.length - 1 ? null : zatString(row.max),
      count: row.count,
      total: zatString(row.sum),
    }));
  const top = [10, 100, 1000]
    .filter((n) => n <= rich.length)
    .map((n) => ({
      n,
      total: rich
        .slice(0, n)
        .reduce((sum, r) => sum + BigInt(r.balance), 0n)
        .toString(),
    }));
  return { addresses: intervals.reduce((sum, row) => sum + row.count, 0), buckets, top };
}

export interface InsightDays {
  /** the explorer's daily series, newest first */
  transactions: readonly { date: string; transaction_count: number; block_count: number }[];
  /** coins issued by the end of each day */
  supply: readonly { date: string; sum: string | number }[];
  /** transparent outputs of the day without coinbases */
  outputs: readonly { date: string; sum: string | number }[];
  /** node counts per day, where known */
  nodes: ReadonlyMap<string, TierCounts>;
  pools: (date: string) => { sprout: bigint; sapling: bigint };
}

/**
 * The explorer adds up the subsidies of all blocks. The daemon counts this much less in unspent outputs
 * and the shielded pools: coins that were never claimed, or can never be spent. The difference was the
 * same at both counts this source relies on (see SUPPLY_COUNT in public.ts).
 */
export const UNCLAIMED = 204_108_201_698n;

/** The rows for `from` to `to`, oldest first. */
export function mapDays(series: InsightDays, range: { from: string; to: string }): DayStats[] {
  const issued = new Map(series.supply.map((row) => [row.date, toZat(row.sum)]));
  const outputs = new Map(series.outputs.map((row) => [row.date, zatString(row.sum)]));
  const previousDay = new Map(series.supply.map((row, i, all) => [row.date, all[i + 1]?.date ?? ""]));
  return series.transactions
    .filter((row) => row.date >= range.from && row.date <= range.to)
    .map((row): DayStats => {
      const before = issued.get(previousDay.get(row.date) ?? "");
      const after = issued.get(row.date);
      const pools = series.pools(row.date);
      return {
        date: row.date,
        blocks: row.block_count,
        // Not the slots of a day minus its blocks: two blocks can share a slot, which hides an empty one.
        missedSlots: null,
        // Every block has exactly one coinbase; the explorer does not count the other kinds.
        txs: { total: row.transaction_count, coinbase: row.block_count },
        transferred: outputs.get(row.date) ?? null,
        // The explorer only has an average per transaction, rounded to eight decimals.
        fees: null,
        minted: before !== undefined && after !== undefined ? (after - before).toString() : null,
        supply:
          after === undefined
            ? null
            : {
                transparent: (after - UNCLAIMED - pools.sprout - pools.sapling).toString(),
                sprout: pools.sprout.toString(),
                sapling: pools.sapling.toString(),
              },
        activeAddresses: null,
        newAddresses: null,
        nodes: series.nodes.get(row.date) ?? null,
      };
    })
    .sort((a, b) => (a.date < b.date ? -1 : 1));
}

/** "9010050" is version 9.1.0, build 50. */
export function daemonVersion(value: number): string {
  return [Math.floor(value / 1_000_000), Math.floor(value / 10_000) % 100, Math.floor(value / 100) % 100].join(".");
}
