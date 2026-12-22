/**
 * Who owns which output, and when it was spent. The simulation only records payments; this works out the
 * rest from the rules it follows (see World.spend).
 */
import { devRewardAt, reductionsAt, tierRewardAt } from "@/chain/protocol";
import { type Height, type HistoryQuery, TIERS } from "@/data/contract";
import type { Names } from "./names";
import {
  Account,
  coinOf,
  MATURITY,
  Move,
  NOBODY,
  OPENING_SAPLING,
  OPENING_SPROUT,
  openingCoin,
  type World,
} from "./world";

export interface Coin {
  txid: string;
  vout: number;
  account: number;
  value: number;
  height: Height;
  coinbase: boolean;
}

export interface HistoryEntry {
  txid: string;
  height: Height;
  /** what the transaction did, null for a coinbase */
  move: number | null;
  delta: bigint;
  /** the other side with what it gave or got, without the fee; nobody for rewards and what is shielded */
  others: { account: number; value: bigint }[];
}

/** Somebody who shares transactions with an account. */
export interface Partner {
  account: number;
  /** what the account got from this one, and what it paid to it */
  received: bigint;
  sent: bigint;
  txs: number;
  first: Height;
  last: Height;
}

/** Where a page of a history begins: `skip` entries into a block. */
interface Place {
  height: Height;
  skip: number;
}

/** Blocks without a wanted entry that one page of a filtered history passes over; then it ends, even if empty. */
const MOST_PASSED = 100_000;

/** Where the outputs of a coinbase are: the dev fund, then one per tier. */
export const DEV_OUTPUT = 0;
export const TIER_OUTPUT = 1;

export class Ledger {
  /** by the number of cuts so far; asking the schedule for each of a million blocks would take a while */
  private readonly rewards = new Map<number, number[]>();

  constructor(
    private readonly world: World,
    private readonly names: Names,
  ) {}

  /** The share of the subsidy that goes to an output of the coinbase. */
  private reward(height: Height, output: number): number {
    const cuts = reductionsAt(height);
    let shares = this.rewards.get(cuts);
    if (!shares) {
      shares = [devRewardAt(height), ...TIERS.map((tier) => tierRewardAt(height, tier))].map(Number);
      this.rewards.set(cuts, shares);
    }
    return shares[output]!;
  }

  tierReward(height: Height, tier: number): number {
    return this.reward(height, TIER_OUTPUT + tier);
  }

  /** The dev fund gets its share and all fees. */
  devFundReward(height: Height): number {
    return this.reward(height, DEV_OUTPUT) + this.feesIn(height);
  }

  feesIn(height: Height): number {
    const [from, to] = this.storedIn(height);
    let fees = 0;
    for (let tx = from; tx < to; tx++) fees += this.world.txFee.at[tx]!;
    return fees;
  }

  payeeOf(height: Height, tier: number): number {
    return this.world.payees[tier]!.at[height - this.world.first]!;
  }

  /** The stored transactions of a block, as a range. */
  storedIn(height: Height): [number, number] {
    const i = height - this.world.first;
    if (i <= 0) return [0, 0];
    return [this.world.firstTx.at[i]!, height < this.world.tip ? this.world.firstTx.at[i + 1]! : this.world.txCount];
  }

  /** The position of the change output, which follows the payment. */
  changeOutput(tx: number): number {
    return this.world.txTo.at[tx] === NOBODY ? 0 : 1;
  }

  // Spending

  /** An output named by its number (see `coinOf`). */
  private coin(ref: number): Coin {
    const { world, names } = this;
    if (ref < 0) {
      const at = -1 - ref;
      const opening = at >> 6;
      const output = at & 63;
      const entry = world.openings[opening]!;
      const { account, value } = entry.type === "accounts" ? entry.outputs[output]! : { account: 0, value: 0 };
      return { txid: names.opening(opening), vout: output, account, value, height: world.first, coinbase: false };
    }
    const tx = ref >> 1;
    const change = (ref & 1) === 1;
    return {
      txid: names.stored(tx),
      vout: change ? this.changeOutput(tx) : 0,
      account: change ? world.txFrom.at[tx]! : world.txTo.at[tx]!,
      value: change ? world.txChange.at[tx]! : world.txAmount.at[tx]!,
      height: world.txHeight.at[tx]!,
      coinbase: false,
    };
  }

  private payout(height: Height, tier: number, account: number): Coin {
    return {
      txid: this.names.coinbase(height),
      vout: TIER_OUTPUT + tier,
      account,
      value: this.tierReward(height, tier),
      height,
      coinbase: true,
    };
  }

  private collateralCoin(node: number): Coin {
    const { world } = this;
    const [txid = "", vout] = this.names.collateral(node).split(":");
    const funding = world.nodeFunding.at[node]!;
    return {
      txid,
      vout: Number(vout),
      account: world.nodeOperator.at[node]!,
      value: world.collateralOf(node),
      height: funding >= 0 ? world.txHeight.at[funding]! : world.first,
      coinbase: false,
    };
  }

  /** The outputs a stored transaction spends. */
  inputsOf(tx: number): Coin[] {
    const { world } = this;
    const move = world.txMove.at[tx]!;
    const from = world.txFrom.at[tx]!;
    if (move === Move.release) return [this.collateralCoin(world.txNode.at[tx]!)];
    if (from === NOBODY) return [];
    const source = world.txSource.at[tx]!;
    if (world.choosesCoins(from)) {
      return Array.from(world.spent.at.subarray(source, source + world.txInputs.at[tx]!), (ref) => this.coin(ref));
    }
    return this.coinsBetween(from, source, tx, world.txHeight.at[tx]! - MATURITY);
  }

  /**
   * What an account that always spends everything gained after its transaction `previous` (-1: since the
   * start) and before `until`, including the change of `previous`. Payouts count up to block `matured`.
   */
  private coinsBetween(account: number, previous: number, until: number, matured: Height): Coin[] {
    const { world } = this;
    const coins: Coin[] = [];
    if (previous >= 0) {
      if (world.txChange.at[previous]! > 0) coins.push(this.coin(coinOf(previous, true)));
    } else if (world.openingRef.at[account] !== 0) {
      coins.push(this.coin(world.openingRef.at[account]!));
    }
    for (let tx = Math.max(previous + 1, 0); tx < until; tx++) {
      if (world.txTo.at[tx] === account && world.txMove.at[tx] !== Move.fund) coins.push(this.coin(coinOf(tx, false)));
    }
    if (this.isOperator(account)) {
      const from = previous >= 0 ? world.txHeight.at[previous]! - MATURITY + 1 : world.first + 1;
      for (let height = Math.max(from, world.first + 1); height <= matured; height++) {
        for (let tier = 0; tier < 3; tier++) {
          if (world.nodeOperator.at[this.payeeOf(height, tier)] === account)
            coins.push(this.payout(height, tier, account));
        }
      }
    }
    return coins;
  }

  isOperator(account: number): boolean {
    return account >= Account.operator && account < Account.operator + this.world.config.operators;
  }

  /** The first transaction after `after` in which an account that spends everything does so; -1 for none. */
  private nextSpend(account: number, after: number): number {
    const { world } = this;
    let next = -1;
    for (let tx = world.lastSpend.at[account]!; tx > after; tx = world.txSource.at[tx]!) next = tx;
    return next;
  }

  /** Who spends an output of a stored transaction; -1 for nobody yet. */
  spenderOf(tx: number, change: boolean): number {
    const { world } = this;
    const move = world.txMove.at[tx]!;
    if (!change && move === Move.fund) return world.nodeRelease.at[world.txNode.at[tx]!]!;
    const owner = change ? world.txFrom.at[tx]! : world.txTo.at[tx]!;
    if (world.choosesCoins(owner)) return (change ? world.txChangeSpentBy : world.txPaymentSpentBy).at[tx]!;
    return this.nextSpend(owner, tx);
  }

  openingSpender(opening: number, output: number): number {
    const { world } = this;
    const entry = world.openings[opening]!;
    if (entry.type === "nodes") return world.nodeRelease.at[entry.nodes[output]!]!;
    if (entry.type !== "accounts") return -1;
    const { account } = entry.outputs[output]!;
    if (world.choosesCoins(account)) return world.openingSpentBy.get(openingCoin(opening, output)) ?? -1;
    return this.nextSpend(account, -1);
  }

  /** A payout is spent by the first sweep after it matured. */
  payoutSpender(height: Height, account: number): number {
    const { world } = this;
    let next = -1;
    for (let tx = world.lastSpend.at[account]!; tx >= 0; tx = world.txSource.at[tx]!) {
      if (world.txHeight.at[tx]! < height + MATURITY) break;
      next = tx;
    }
    return next;
  }

  // Accounts

  /** Unspent outputs, newest first; for the dev fund see `devFundCoin`. */
  coinsOf(account: number): Coin[] {
    const { world } = this;
    const coins = world.choosesCoins(account)
      ? world.walletOf(account).map(({ ref }) => this.coin(ref))
      : this.coinsBetween(account, world.lastSpend.at[account]!, world.txCount, world.tip);
    if (this.isOperator(account)) {
      for (let node = 0; node < world.nodeCount; node++) {
        if (world.nodeOperator.at[node] === account && world.nodeLeft.at[node] === 0)
          coins.push(this.collateralCoin(node));
      }
    }
    return coins.sort((a, b) => b.height - a.height || a.vout - b.vout);
  }

  /**
   * Balance and everything ever received. The first account had the whole supply in its hands for a moment,
   * more than the columns of the simulation can count exactly.
   */
  totals(account: number): { balance: bigint; received: bigint } {
    const { world } = this;
    if (account !== Account.genesis) {
      return { balance: BigInt(world.balance.at[account]!), received: BigInt(world.received.at[account]!) };
    }
    const change = this.openingRest().slice(1);
    return { balance: 0n, received: change.reduce((sum, rest) => sum + rest, world.openingSupply) };
  }

  /** The dev fund never spends, so it has one unspent output per block. */
  devFundCoin(height: Height): Coin {
    return {
      txid: this.names.coinbase(height),
      vout: DEV_OUTPUT,
      account: Account.devFund,
      value: this.devFundReward(height),
      height,
      coinbase: true,
    };
  }

  /** Whether an account appears in a block, decided without building anything. */
  private takesPart(account: number, height: Height, rewards?: HistoryQuery["rewards"]): boolean {
    const { world } = this;
    const i = height - world.first;
    if (i === 0) return true;
    const to = height < world.tip ? world.firstTx.at[i + 1]! : world.txCount;
    for (let tx = rewards === "only" ? to : world.firstTx.at[i]!; tx < to; tx++) {
      if (world.txFrom.at[tx] === account || world.txTo.at[tx] === account) return true;
    }
    if (rewards === "none") return false;
    if (account === Account.devFund) return true;
    if (!this.isOperator(account)) return false;
    const owner = world.nodeOperator.at;
    const [a, b, c] = world.payees;
    return owner[a.at[i]!] === account || owner[b.at[i]!] === account || owner[c.at[i]!] === account;
  }

  /** The history entries of one block, newest first; the coinbase comes last as it is the first in the block. */
  private entriesIn(account: number, height: Height): HistoryEntry[] {
    const { world, names } = this;
    const entries: HistoryEntry[] = [];
    const [from, to] = this.storedIn(height);
    for (let tx = to - 1; tx >= from; tx--) {
      const sender = world.txFrom.at[tx]!;
      const recipient = world.txTo.at[tx]!;
      if (sender !== account && recipient !== account) continue;
      const amount = world.txAmount.at[tx]!;
      const sent = sender === account;
      const other = sent ? recipient : sender;
      entries.push({
        txid: names.stored(tx),
        height,
        move: world.txMove.at[tx]!,
        delta: BigInt(sent ? -(amount + world.txFee.at[tx]!) : amount),
        others: other === NOBODY ? [] : [{ account: other, value: BigInt(amount) }],
      });
    }
    let reward = account === Account.devFund ? this.devFundReward(height) : 0;
    if (this.isOperator(account)) {
      for (let tier = 0; tier < 3; tier++) {
        if (world.nodeOperator.at[this.payeeOf(height, tier)] === account) reward += this.tierReward(height, tier);
      }
    }
    if (reward > 0) {
      entries.push({ txid: names.coinbase(height), height, move: null, delta: BigInt(reward), others: [] });
    }
    return entries;
  }

  /** The first block hands the whole supply to one account, which passes it on in the same block. */
  private openingEntries(account: number): HistoryEntry[] {
    const { world, names } = this;
    const height = world.first;
    const giver = account === Account.genesis;
    const entries: HistoryEntry[] = [];
    for (let opening = world.openings.length - 1; opening >= 0; opening--) {
      const outputs = this.openingOutputs(opening).filter((output) => giver || output.account === account);
      if (outputs.length === 0) continue;
      const value = outputs.reduce((sum, output) => sum + BigInt(output.value), 0n);
      // One operator can get the collaterals of several nodes at once.
      const shares = new Map<number, bigint>();
      for (const output of outputs) {
        if (output.account === NOBODY) continue;
        shares.set(output.account, (shares.get(output.account) ?? 0n) + BigInt(output.value));
      }
      entries.push({
        txid: names.opening(opening),
        height,
        move: Move.transfer,
        delta: giver ? -value : value,
        others: giver
          ? Array.from(shares, ([other, part]) => ({ account: other, value: part }))
          : [{ account: Account.genesis, value }],
      });
    }
    if (giver) {
      entries.push({ txid: names.coinbase(height), height, move: null, delta: world.openingSupply, others: [] });
    }
    return entries;
  }

  /** Who gets what from a transaction of the first block. The shielded pools count as nobody. */
  openingOutputs(opening: number): { account: number; value: number }[] {
    const { world } = this;
    const entry = world.openings[opening]!;
    switch (entry.type) {
      case "accounts":
        return entry.outputs;
      case "nodes":
        return entry.nodes.map((node) => ({ account: world.nodeOperator.at[node]!, value: world.collateralOf(node) }));
      case "sapling":
        return [{ account: NOBODY, value: OPENING_SAPLING }];
      case "sprout":
        return [{ account: NOBODY, value: OPENING_SPROUT }];
    }
  }

  /** What is left to hand out before each transaction of the first block. */
  readonly openingRest = lazy(() => {
    let rest = this.world.openingSupply;
    return this.world.openings.map((_, opening) => {
      const before = rest;
      for (const { value } of this.openingOutputs(opening)) rest -= BigInt(value);
      return before;
    });
  });

  /** History, newest first, from a place downwards. Returns where to go on, or null at the end. */
  history(
    account: number,
    at: Place,
    limit: number,
    rewards?: HistoryQuery["rewards"],
  ): { entries: HistoryEntry[]; next: Place | null } {
    const { world } = this;
    const isWanted = (entry: HistoryEntry) => !rewards || (entry.move === null) === (rewards === "only");
    const entries: HistoryEntry[] = [];
    const oldest = Math.max(world.first, world.firstSeen.at[account]!);
    const newest = Math.min(at.height, world.lastSeen.at[account]!);
    let skip = at.height === newest ? at.skip : 0;
    let passed = 0;
    for (let height = newest; height >= oldest; height--) {
      if (!this.takesPart(account, height, rewards)) {
        if (!rewards || !this.takesPart(account, height) || ++passed < MOST_PASSED) continue;
        return { entries, next: height > oldest ? { height: height - 1, skip: 0 } : null };
      }
      const all = height === world.first ? this.openingEntries(account) : this.entriesIn(account, height);
      const found = all.filter(isWanted);
      for (let i = skip; i < found.length; i++) {
        if (entries.length === limit) return { entries, next: { height, skip: i } };
        entries.push(found[i]!);
      }
      skip = 0;
    }
    return { entries, next: null };
  }

  /** The balance after each block that touched an account, newest first, up to about `most` blocks back. */
  balances(account: number, most: number): { changes: { height: Height; balance: bigint }[]; complete: boolean } {
    let balance = this.totals(account).balance;
    const changes: { height: Height; balance: bigint }[] = [];
    let at: Place | null = { height: this.world.tip, skip: 0 };
    while (at && changes.length < most) {
      const page = this.history(account, at, 1_000);
      for (const { height, delta } of page.entries) {
        // Newest first, the balance before a block's first entry here is the balance after that block.
        if (changes.at(-1)?.height !== height) changes.push({ height, balance });
        balance -= delta;
      }
      at = page.next;
    }
    return { changes, complete: at === null };
  }

  /** Every transaction in which one of two accounts gave to the other, newest first, as the first one sees it. */
  between(account: number, other: number): (HistoryEntry & Pick<Partner, "received" | "sent">)[] {
    const shared: (HistoryEntry & Pick<Partner, "received" | "sent">)[] = [];
    let at: Place | null = { height: this.world.tip, skip: 0 };
    while (at) {
      const page = this.history(account, at, 1_000, "none");
      for (const entry of page.entries) {
        const value = entry.others.find((one) => one.account === other)?.value;
        if (value === undefined) continue;
        shared.push({ ...entry, received: entry.delta < 0n ? 0n : value, sent: entry.delta < 0n ? value : 0n });
      }
      at = page.next;
    }
    return shared;
  }

  /** With whom an account dealt in its newest transactions, those with the largest sums first. */
  partners(account: number, txs: number): { partners: Partner[]; txs: number; complete: boolean } {
    const partners = new Map<number, Partner>();
    let looked = 0;
    let at: Place | null = { height: this.world.tip, skip: 0 };
    while (at && looked < txs) {
      const page = this.history(account, at, txs - looked, "none");
      for (const { height, delta, others } of page.entries) {
        for (const { account: other, value } of others) {
          const fresh = { account: other, received: 0n, sent: 0n, txs: 0, first: height, last: height };
          const partner: Partner = partners.get(other) ?? fresh;
          if (delta < 0n) partner.sent += value;
          else partner.received += value;
          partner.txs++;
          partner.first = height;
          partners.set(other, partner);
        }
      }
      looked += page.entries.length;
      at = page.next;
    }
    const volume = ({ received, sent }: Partner) => received + sent;
    const byVolume = (a: Partner, b: Partner) => Number(volume(b) > volume(a)) - Number(volume(b) < volume(a));
    return {
      partners: [...partners.values()].sort((a, b) => byVolume(a, b) || b.txs - a.txs),
      txs: looked,
      complete: at === null,
    };
  }
}

function lazy<T>(make: () => T): () => T {
  let value: T | undefined;
  return () => (value ??= make());
}
