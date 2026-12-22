/**
 * The simulated network. `World` runs it forward one block at a time and stores the little that cannot be
 * derived later (who was paid, who produced, what moved), in typed arrays: a year is about a million
 * blocks and takes a fraction of a second. chain.ts builds blocks and transactions from it, ledger.ts
 * address pages.
 *
 * It follows the real rules where the explorer shows them: one node of each tier is paid in every block and
 * goes to the back of its queue, rewards follow the emission schedule, fees go to the dev fund, nodes
 * confirm regularly, coinbase outputs mature after 100 blocks. Money is never made up: everything traces
 * back to the first block, which hands out the opening balances.
 */
import {
  devRewardAt,
  mintedBetween,
  PON_HEIGHT,
  REDUCTION_INTERVAL,
  subsidyAt,
  TIER_INFO,
  tierRewardAt,
} from "@/chain/protocol";
import { type Height, TIERS, type TierCounts } from "@/data/contract";
import { hash, odds, Random } from "./random";

export const SLOT_SECONDS = 30;
export const DAY_SECONDS = 86_400;
/** Every node confirms again after this many blocks. */
export const CONFIRM_EVERY = 510;
/** Blocks before a coinbase output can be spent. */
export const MATURITY = 100;

/** What a stored transaction does. Coinbases and confirmations are derived, not stored. */
export const Move = {
  transfer: 0,
  app: 1,
  /** an exchange pays out the collateral of a new node */
  fund: 2,
  /** the collateral of a node is spent, which ends the node */
  release: 3,
  start: 4,
  /** transparent coins into the Sapling pool */
  shield: 5,
  /** out of the Sapling pool */
  unshield: 6,
  /** out of the old Sprout pool */
  unsprout: 7,
} as const;

/** Outputs by number: the payment and the change of a stored transaction, or an output of the first block. */
export const coinOf = (tx: number, change: boolean) => tx * 2 + (change ? 1 : 0);
export const openingCoin = (opening: number, output: number) => -1 - (opening * 64 + output);

/** Accounts by number: the special ones first, then operators, then everyone else. */
export const Account = { genesis: 0, devFund: 1, apps: 2, exchange: 3, whale: 11, operator: 41 } as const;
const EXCHANGES = Account.whale - Account.exchange;
const WHALES = Account.operator - Account.whale;
/** "Nobody": the shielded side of a transaction. */
export const NOBODY = 0xffff;
const MAX_ACCOUNTS = 0xfff0;
const MAX_NODES = 0xfff0;

export const ZAT = 1e8;

export interface WorldConfig {
  seed: number;
  /** first second of the first simulated day, UTC */
  start: number;
  /** nodes per tier at the start */
  nodes: TierCounts;
  operators: number;
  /** other addresses with a balance at the start */
  holders: number;
}

type Numbers = Uint8Array | Uint16Array | Uint32Array | Int32Array | Float64Array;

/** A typed array that grows. */
class Column<A extends Numbers> {
  constructor(
    public at: A,
    private readonly make: (size: number) => A,
  ) {}

  ensure(size: number): void {
    if (size <= this.at.length) return;
    const larger = this.make(Math.ceil(size * 1.5));
    larger.set(this.at as never);
    this.at = larger;
  }
}

const u8 = (size: number) => new Column(new Uint8Array(size), (n) => new Uint8Array(n));
const u16 = (size: number) => new Column(new Uint16Array(size), (n) => new Uint16Array(n));
const u32 = (size: number) => new Column(new Uint32Array(size), (n) => new Uint32Array(n));
const i32 = (size: number) => new Column(new Int32Array(size), (n) => new Int32Array(n));
const f64 = (size: number) => new Column(new Float64Array(size), (n) => new Float64Array(n));

/** First in, first out, in a ring. */
class Queue {
  private ring = new Uint16Array(1 << 14);
  private head = 0;
  size = 0;

  push(value: number): void {
    if (this.size === this.ring.length) {
      const larger = new Uint16Array(this.ring.length * 2);
      for (let i = 0; i < this.size; i++) larger[i] = this.at(i);
      this.ring = larger;
      this.head = 0;
    }
    this.ring[(this.head + this.size++) & (this.ring.length - 1)] = value;
  }

  shift(): number {
    const value = this.ring[this.head]!;
    this.head = (this.head + 1) & (this.ring.length - 1);
    this.size--;
    return value;
  }

  at(index: number): number {
    return this.ring[(this.head + index) & (this.ring.length - 1)]!;
  }
}

/** Totals of one UTC day. Amounts in zatoshis; all stay far below 2^53. */
export interface DayTotals {
  /** first block of the day */
  first: Height;
  blocks: number;
  transfer: number;
  app: number;
  shielded: number;
  start: number;
  confirm: number;
  transferred: number;
  fees: number;
  minted: number;
  active: number;
  fresh: number;
  /** at the end of the day */
  mintedSoFar: number;
  sapling: number;
  sprout: number;
  nodes: TierCounts;
}

/** The transactions of the first block, which hand out the opening balances. */
export type Opening =
  | { type: "accounts"; outputs: { account: number; value: number }[] }
  | { type: "nodes"; nodes: number[] }
  | { type: "sapling" | "sprout" };

/** The unspent outputs of an exchange or a large holder, oldest first. */
class Wallet {
  /** see `coinOf` */
  private refs: number[] = [];
  private values: number[] = [];
  private spent = 0;

  get size(): number {
    return this.refs.length - this.spent;
  }

  add(ref: number, value: number): void {
    this.refs.push(ref);
    this.values.push(value);
  }

  /** the value of the n-th oldest */
  valueAt(n: number): number {
    return this.values[this.spent + n]!;
  }

  list(): { ref: number; value: number }[] {
    return this.refs.slice(this.spent).map((ref, n) => ({ ref, value: this.valueAt(n) }));
  }

  /** Takes the oldest one out. */
  take(): number {
    const ref = this.refs[this.spent++]!;
    if (this.spent > 1_000) {
      this.refs = this.refs.slice(this.spent);
      this.values = this.values.slice(this.spent);
      this.spent = 0;
    }
    return ref;
  }
}

const EXCHANGE_FLUX = [3_200_000, 2_400_000, 1_700_000, 1_200_000, 900_000, 700_000, 600_000, 400_000];
const EXCHANGE_ODDS = odds([30, 22, 15, 10, 8, 6, 5, 4]);
/** Holders per decade of balance, from 0.001 FLUX up: many small ones, few large ones. */
const HOLDER_ODDS = odds([2_900, 600, 1_050, 1_850, 2_300, 1_350, 740, 190, 29]);
export const OPENING_SAPLING = 7_718_875_921_324;
export const OPENING_SPROUT = 1_929_117_735_041;
/** Exchanges and large holders start with their balance in this many outputs. */
const OPENING_COINS = 40;
/** An exchange with more unspent outputs than this moves the older ones to cold storage. */
const MANY_COINS = 300;
/** Total supply is made to match the real network at this block, so the supply page looks familiar. */
const REFERENCE = { height: 3_234_011, supply: 43_374_490_261_798_302n };
/** 2025-10-25 18:00 UTC, first proof-of-node slot of the real network. */
const PON_TIME = 1_761_415_230;
const FILLED_SLOTS = 0.9977;

/** Hosts by how many nodes they run, as on the real network. */
const HOST_SIZES = [1, 2, 3, 4, 5, 6, 7, 8];
const HOST_ODDS = odds([1_751, 129, 83, 89, 82, 44, 81, 371]);
/** Largest balance a float can hold exactly, with room to spare. */
const MAX_BALANCE = 80_000_000 * ZAT;

const AMOUNTS = [1, 2, 5, 10, 25, 50, 100, 250, 500, 1_000, 2_500, 5_000, 10_000, 25_000];
const AMOUNT_ODDS = odds([3, 4, 7, 10, 13, 14, 14, 11, 9, 7, 4, 2, 1, 0.4]);
const APP_AMOUNTS = [0.5, 1, 2, 4, 8, 15, 30];
const APP_ODDS = odds([3, 5, 8, 8, 5, 3, 1]);

/** Chance of a payment per block for each hour of the day, UTC. */
const HOURLY = [17, 15, 14, 14, 15, 17, 20, 23, 25, 27, 28, 28, 29, 30, 31, 31, 30, 30, 29, 28, 26, 24, 21, 19].map(
  (percent) => percent / 100,
);

/** How often the first node in line, or the second and so on, produces the block. */
const LATE_ODDS = odds([88, 9, 2, 1]);

const Trade = { withdraw: 0, deposit: 1, pay: 2, app: 3, shielded: 4, whale: 5 } as const;
const TRADE_ODDS = odds([27, 21, 22, 20, 1.4, 0.4]);

/** Nodes that join and leave per block, on average, for each thousand nodes. */
const CHURN = 0.0012;

export class World {
  /** the first block; it opens the ledger just before the first simulated day */
  readonly first: Height;
  readonly openings: Opening[] = [];
  /** what the first block hands out */
  readonly openingSupply: bigint;
  tip: Height;

  // Blocks, by height - first
  readonly payees = [u16(0), u16(0), u16(0)] as const;
  readonly producers = u16(0);
  /** empty slots so far */
  readonly missed = u16(0);
  /** seconds between the start of the slot and the block */
  readonly delay = u8(0);
  /** index of the first stored transaction */
  readonly firstTx = u32(0);

  // Stored transactions
  txCount = 0;
  readonly txMove = u8(0);
  readonly txHeight = u32(0);
  readonly txFrom = u16(0);
  readonly txTo = u16(0);
  /** what the recipient gets, or what enters the pool */
  readonly txAmount = f64(0);
  readonly txChange = f64(0);
  readonly txFee = u32(0);
  readonly txNode = u16(0);
  /** outputs spent */
  readonly txInputs = u16(0);
  /**
   * Which outputs: most accounts spend everything they can, so it is enough to know their previous spend
   * (-1 for the first). Exchanges and large holders choose, and this is where their choice starts in `spent`.
   */
  readonly txSource = i32(0);
  readonly spent = i32(0);
  private spentCount = 0;
  /** who spends the payment and the change, where the owner is an exchange or a large holder; else -1 */
  readonly txPaymentSpentBy = i32(0);
  readonly txChangeSpentBy = i32(0);

  // Nodes
  nodeCount = 0;
  readonly nodeTier = u8(0);
  readonly nodeOperator = u16(0);
  readonly nodeHost = u16(0);
  readonly nodePort = u8(0);
  readonly nodeStarted = u32(0);
  readonly nodeConfirmed = u32(0);
  /** it confirms at the heights that leave this remainder */
  readonly nodePhase = u16(0);
  /** last payment, 0 before the first */
  readonly nodePaid = u32(0);
  /** the block in which it left, 0 while it is there */
  readonly nodeLeft = u32(0);
  /** the transaction that funds the collateral: a stored one, or -1 - n for opening n */
  readonly nodeFunding = i32(0);
  readonly nodeFundingOutput = u8(0);
  /** the stored transaction that spends the collateral, or -1 */
  readonly nodeRelease = i32(0);
  hostCount = 0;
  readonly queues = [new Queue(), new Queue(), new Queue()] as const;
  readonly activeCounts: TierCounts = { cumulus: 0, nimbus: 0, stratus: 0 };
  /** nodes by the height, modulo the period, at which they confirm */
  readonly confirming: number[][] = Array.from({ length: CONFIRM_EVERY }, () => []);
  private readonly confirmCount = new Uint16Array(CONFIRM_EVERY);
  private readonly active: number[] = [];
  private readonly activeAt = i32(0);

  // Accounts
  accountCount = 0;
  readonly balance = f64(0);
  readonly received = f64(0);
  /** the part of the balance that can be spent now, and the number of outputs it is in */
  readonly mature = f64(0);
  readonly coins = u32(0);
  readonly txsOf = u32(0);
  readonly firstSeen = u32(0);
  readonly lastSeen = u32(0);
  readonly lastSpend = i32(0);
  /** the output of the first block an account starts with, as `openingCoin`; 0 for none */
  readonly openingRef = i32(0);
  readonly openingValue = f64(0);
  private readonly lastDay = u16(0);
  private readonly wallets = new Map<number, Wallet>();
  /** how many payouts an operator collects before moving them */
  private readonly patience = u8(0);
  /** which transaction spends an output of the first block; by `openingCoin` */
  readonly openingSpentBy = new Map<number, number>();

  sapling = OPENING_SAPLING;
  sprout = OPENING_SPROUT;
  /** since the first block */
  minted = 0;
  readonly days: DayTotals[] = [];

  private readonly agenda = new Map<Height, { node: number; confirm: boolean }[]>();
  /** by tier, now and before the latest cut */
  private rewards = [0, 0, 0];
  private oldRewards = [0, 0, 0];
  private devReward = 0;
  private subsidy = 0;
  private rewardsFrom = 0;
  private rewardsUntil = 0;
  private readonly random = new Random();

  constructor(readonly config: WorldConfig) {
    const { start } = config;
    this.first = PON_HEIGHT + Math.floor(((start - PON_TIME) / SLOT_SECONDS) * FILLED_SLOTS);
    this.tip = this.first;
    this.openingSupply = REFERENCE.supply - mintedSince(this.first, REFERENCE.height);
    this.populate();
    this.growBlocks(1);
    this.delay.at[0] = 4;
  }

  // Time

  /** Slot of a block, counted from the first block. */
  slotOf(height: Height): number {
    const i = height - this.first;
    return i + this.missed.at[i]!;
  }

  timeOf(height: Height): number {
    const i = height - this.first;
    return this.config.start + (i + this.missed.at[i]! - 1) * SLOT_SECONDS + this.delay.at[i]!;
  }

  /** When the block after the tip comes. Every step starts its random numbers afresh, so looking ahead is free. */
  nextTime(): number {
    const { random } = this;
    random.restart(hash(this.config.seed, this.tip + 1));
    const slot = this.slotOf(this.tip) + 1 + emptySlots(random);
    return this.config.start + (slot - 1) * SLOT_SECONDS + blockDelay(random);
  }

  /** Whether a node has a confirmation in this block. */
  confirmsAt(node: number, height: Height): boolean {
    const confirmed = this.nodeConfirmed.at[node]!;
    const left = this.nodeLeft.at[node]!;
    return (
      height > this.first &&
      height <= this.tip &&
      confirmed > 0 &&
      height >= confirmed &&
      height % CONFIRM_EVERY === this.nodePhase.at[node] &&
      (left === 0 || height < left)
    );
  }

  /** The block in which a node confirmed last, 0 if it never did. */
  lastConfirmation(node: number): Height {
    const confirmed = this.nodeConfirmed.at[node]!;
    if (confirmed === 0) return 0;
    const left = this.nodeLeft.at[node]!;
    const end = left === 0 ? this.tip : left - 1;
    return Math.max(confirmed, end - ((end - this.nodePhase.at[node]!) % CONFIRM_EVERY));
  }

  /** The unspent outputs of an exchange or a large holder, as `coinOf` and `openingCoin` number them. */
  walletOf(account: number): { ref: number; value: number }[] {
    return this.wallets.get(account)?.list() ?? [];
  }

  // Set-up

  private populate(): void {
    const { seed, nodes, operators, holders } = this.config;
    const random = new Random(hash(seed, 0x0be9));
    this.growAccounts(Account.operator + operators + holders);
    this.accountCount = Account.operator + operators + holders;
    this.lastSpend.at.fill(-1);
    for (let k = 0; k < operators; k++) {
      this.patience.at[Account.operator + k] = 6 + (hash(seed, k, 0x57ee) % 90);
    }

    // Nodes, operator by operator: a few run hundreds, most run one.
    const perTier = TIERS.map((tier) => nodes[tier]);
    const total = perTier.reduce((a, b) => a + b, 0);
    const size = (k: number) => 1 / ((k + 8) * Math.sqrt(Math.sqrt(k + 8)));
    let sizes = 0;
    for (let k = 0; k < operators; k++) sizes += size(k);
    const remaining = [...perTier];
    let left = total;
    for (let k = 0; k < operators && left > 0; k++) {
      const share = Math.round((total * size(k)) / sizes);
      let count = k === operators - 1 ? left : Math.min(left - (operators - 1 - k), Math.max(1, share));
      left -= count;
      while (count > 0) {
        const together = Math.min(count, HOST_SIZES[random.pick(HOST_ODDS)]!);
        const host = this.hostCount++;
        for (let port = 0; port < together; port++) {
          const tier = random.pick(odds(remaining));
          remaining[tier]!--;
          this.addNode(tier, Account.operator + k, host, port);
        }
        count -= together;
      }
    }

    // Collaterals: an operator funds its nodes together, up to 25 in one transaction.
    let batch: number[] = [];
    const flush = () => {
      if (batch.length > 0) this.openings.push({ type: "nodes", nodes: batch });
      batch = [];
    };
    for (let node = 0; node < this.nodeCount; node++) {
      const previous = batch[0];
      if (
        batch.length === 25 ||
        (previous !== undefined && this.nodeOperator.at[previous] !== this.nodeOperator.at[node])
      ) {
        flush();
      }
      this.nodeFunding.at[node] = -1 - this.openings.length;
      this.nodeFundingOutput.at[node] = batch.length;
      batch.push(node);
      const operator = this.nodeOperator.at[node]!;
      this.balance.at[operator]! += this.collateralOf(node);
      this.received.at[operator]! += this.collateralOf(node);
    }
    flush();

    this.openBalances(random);

    // Everyone's place in the queue, then the order of confirmations.
    for (const [tier, queue] of this.queues.entries()) {
      const waiting = Array.from({ length: this.nodeCount }, (_, n) => n).filter((n) => this.nodeTier.at[n] === tier);
      for (let i = waiting.length - 1; i > 0; i--) {
        const j = random.below(i + 1);
        [waiting[i], waiting[j]] = [waiting[j]!, waiting[i]!];
      }
      for (const node of waiting) queue.push(node);
    }
    for (let node = 0; node < this.nodeCount; node++) this.activate(node, this.first, random.below(CONFIRM_EVERY));
  }

  private openBalances(random: Random): void {
    const { operators } = this.config;
    const outputs: { account: number; value: number }[] = [];
    const give = (account: number, zat: number, coins = 1) => {
      const part = Math.floor(zat / coins);
      for (let i = 0; i < coins; i++) outputs.push({ account, value: i === 0 ? zat - part * (coins - 1) : part });
      this.mature.at[account] = zat;
      this.coins.at[account] = coins;
      this.balance.at[account]! += zat;
      this.received.at[account]! += zat;
    };
    for (let i = 0; i < EXCHANGES; i++) give(Account.exchange + i, EXCHANGE_FLUX[i]! * ZAT, OPENING_COINS);
    for (let i = 0; i < operators; i++) give(Account.operator + i, Math.round((5 + random.unit() * 900) * ZAT));
    for (let account = Account.operator + operators; account < this.accountCount; account++) {
      const decade = random.pick(HOLDER_ODDS);
      let least = 0.001;
      for (let i = 0; i < decade; i++) least *= 10;
      const u = random.unit();
      give(account, Math.max(1, Math.round(least * (1 + 9 * u * u) * ZAT)));
    }

    // The rest belongs to a few large holders, each with about three quarters of the one before.
    let rest = this.openingSupply - BigInt(OPENING_SAPLING) - BigInt(OPENING_SPROUT);
    for (let a = 0; a < this.accountCount; a++) rest -= BigInt(this.balance.at[a]!);
    let share = 0.24;
    for (let i = 0; i < WHALES; i++) {
      const last = i === WHALES - 1;
      const zat = last ? Number(rest) : Math.min(MAX_BALANCE, Math.round(Number(rest) * share));
      give(Account.whale + i, zat, OPENING_COINS);
      rest -= BigInt(zat);
      // Leave the last ones comparable amounts instead of one large remainder.
      share = Math.max(0.2, 1 / (WHALES - i - 1) + 0.04);
    }

    for (let i = 0; i < outputs.length; i += OPENING_COINS) {
      const batch = outputs.slice(i, i + OPENING_COINS);
      for (const [output, { account, value }] of batch.entries()) {
        const ref = openingCoin(this.openings.length, output);
        if (this.choosesCoins(account)) {
          const wallet = this.wallets.get(account) ?? new Wallet();
          wallet.add(ref, value);
          this.wallets.set(account, wallet);
        } else {
          this.openingRef.at[account] = ref;
          this.openingValue.at[account] = value;
        }
      }
      this.openings.push({ type: "accounts", outputs: batch });
    }
    this.openings.push({ type: "sapling" }, { type: "sprout" });

    this.txsOf.at[Account.genesis] = this.openings.length + 1;
    for (const opening of this.openings) {
      const owners = new Set<number>();
      if (opening.type === "accounts") for (const { account } of opening.outputs) owners.add(account);
      if (opening.type === "nodes") owners.add(this.nodeOperator.at[opening.nodes[0]!]!);
      for (const account of owners) this.txsOf.at[account]!++;
    }
    for (let a = 0; a < this.accountCount; a++) {
      if (this.txsOf.at[a]! > 0) this.firstSeen.at[a] = this.lastSeen.at[a] = this.first;
    }
  }

  /** Exchanges and large holders pick the outputs they spend; everyone else spends all they have. */
  choosesCoins(account: number): boolean {
    return account >= Account.exchange && account < Account.operator;
  }

  private addNode(tier: number, operator: number, host: number, port: number): number {
    const node = this.nodeCount++;
    for (const column of [
      this.nodeTier,
      this.nodeOperator,
      this.nodeHost,
      this.nodePort,
      this.nodeStarted,
      this.nodeConfirmed,
      this.nodePhase,
      this.nodePaid,
      this.nodeLeft,
      this.nodeFunding,
      this.nodeFundingOutput,
      this.nodeRelease,
      this.activeAt,
    ]) {
      column.ensure(this.nodeCount);
    }
    this.nodeTier.at[node] = tier;
    this.nodeOperator.at[node] = operator;
    this.nodeHost.at[node] = host;
    this.nodePort.at[node] = port;
    this.nodeRelease.at[node] = -1;
    return node;
  }

  private activate(node: number, height: Height, phase: number): void {
    this.nodeConfirmed.at[node] = height;
    this.nodePhase.at[node] = phase;
    if (height === this.first) this.nodeStarted.at[node] = height;
    this.confirming[phase]!.push(node);
    this.confirmCount[phase]!++;
    this.activeAt.at[node] = this.active.length;
    this.active.push(node);
    this.activeCounts[TIERS[this.nodeTier.at[node]!]!]++;
  }

  collateralOf(node: number): number {
    return Number(TIER_INFO[TIERS[this.nodeTier.at[node]!]!].collateral);
  }

  // Simulation

  /** Adds one block. */
  step(): void {
    const height = ++this.tip;
    const i = height - this.first;
    if (i >= this.firstTx.at.length) this.growBlocks(i + 1);
    const { random } = this;
    random.restart(hash(this.config.seed, height));
    if (height >= this.rewardsUntil) this.setRewards(height);

    this.missed.at[i] = this.missed.at[i - 1]! + emptySlots(random);
    this.delay.at[i] = blockDelay(random);
    this.firstTx.at[i] = this.txCount;

    const slot = i + this.missed.at[i]! - 1;
    const dayNumber = Math.floor((slot * SLOT_SECONDS) / DAY_SECONDS);
    while (this.days.length <= dayNumber) this.openDay(height);
    const day = this.days[dayNumber]!;

    this.producers.at[i] = this.chooseProducer(random);
    this.payNodes(i, height, dayNumber);
    // A node that confirms in this block queues up before the ones it pays.
    const events = this.agenda.get(height);
    if (events) {
      this.agenda.delete(height);
      for (const { node, confirm } of events) {
        if (confirm) {
          this.activate(node, height, height % CONFIRM_EVERY);
          this.queues[this.nodeTier.at[node]!]!.push(node);
        } else {
          this.nodeStarted.at[node] = height;
          this.record(Move.start, NOBODY, NOBODY, 0, 0, node);
        }
      }
    }
    for (let tier = 0; tier < 3; tier++) this.queues[tier]!.push(this.payees[tier]!.at[i]!);
    if (i > MATURITY) this.maturePayouts(i - MATURITY, height, random);
    this.churn(height, random);
    this.trade(HOURLY[Math.floor(slot / 120) % 24]!, random);

    this.closeBlock(i, height, dayNumber, day);
  }

  private setRewards(height: Height): void {
    const cuts = Math.floor((height - PON_HEIGHT) / REDUCTION_INTERVAL);
    this.rewardsFrom = PON_HEIGHT + cuts * REDUCTION_INTERVAL;
    this.rewardsUntil = this.rewardsFrom + REDUCTION_INTERVAL;
    this.oldRewards = TIERS.map((tier) => Number(tierRewardAt(this.rewardsFrom - 1, tier) ?? 0n));
    this.rewards = TIERS.map((tier) => Number(tierRewardAt(height, tier)));
    this.devReward = Number(devRewardAt(height));
    this.subsidy = Number(subsidyAt(height));
  }

  /** Any confirmed node may produce, whatever its tier; some are less reliable than others. */
  private chooseProducer(random: Random): number {
    for (let attempt = 0; ; attempt++) {
      const node = this.active[random.below(this.active.length)]!;
      const reliability = 1 - (hash(this.config.seed, node, 0x5e1f) % 1_000) / 4_000;
      if (attempt === 7 || random.unit() < reliability) return node;
    }
  }

  private payNodes(i: number, height: Height, day: number): void {
    let before = NOBODY;
    let earlier = NOBODY;
    for (let tier = 0; tier < 3; tier++) {
      const queue = this.queues[tier]!;
      let node = queue.shift();
      while (this.nodeLeft.at[node] !== 0) node = queue.shift();
      this.payees[tier]!.at[i] = node;
      this.nodePaid.at[node] = height;
      const operator = this.nodeOperator.at[node]!;
      const reward = this.rewards[tier]!;
      this.balance.at[operator]! += reward;
      this.received.at[operator]! += reward;
      // One operator may be paid for two nodes in the same coinbase.
      if (operator !== before && operator !== earlier) this.touch(operator, height, day);
      earlier = before;
      before = operator;
    }
  }

  /** Payouts of a block 100 back can be spent now. Operators collect a few and then move them on. */
  private maturePayouts(i: number, height: Height, random: Random): void {
    const rewards = height - MATURITY < this.rewardsFrom ? this.oldRewards : this.rewards;
    for (let tier = 0; tier < 3; tier++) {
      const operator = this.nodeOperator.at[this.payees[tier]!.at[i]!]!;
      this.mature.at[operator]! += rewards[tier]!;
      this.coins.at[operator]!++;
    }
    for (let tier = 0; tier < 3; tier++) {
      const operator = this.nodeOperator.at[this.payees[tier]!.at[i]!]!;
      if (this.coins.at[operator]! >= this.patience.at[operator]!) {
        const keeps = random.unit() < 0.35;
        this.sendAll(operator, keeps ? this.coldWallet(operator) : this.chooseExchange(random), random);
      }
    }
    if (this.coins.at[Account.apps]! >= 150) this.sendAll(Account.apps, Account.whale + 1, random);
    const exchange = Account.exchange + (height % EXCHANGES);
    if (this.coins.at[exchange]! > MANY_COINS) this.consolidate(exchange, random);
  }

  private coldWallet(operator: number): number {
    const holders = this.config.holders;
    return Account.operator + this.config.operators + (hash(this.config.seed, operator, 0xc01d) % holders);
  }

  private chooseExchange(random: Random): number {
    return Account.exchange + random.pick(EXCHANGE_ODDS);
  }

  /** An exchange that can pay this much. */
  private payingExchange(amount: number, random: Random): number {
    const exchange = this.chooseExchange(random);
    if (this.mature.at[exchange]! > amount * 1.5) return exchange;
    let richest: number = Account.exchange;
    for (let e = Account.exchange; e < Account.whale; e++) {
      if (this.mature.at[e]! > this.mature.at[richest]!) richest = e;
    }
    return richest;
  }

  private churn(height: Height, random: Random): void {
    const chance = (CHURN * this.active.length) / 1_000;
    if (random.unit() < chance) this.startNode(height, random);
    if (random.unit() < chance) this.endNode(random);
  }

  /** Funding, then the start transaction, then the first confirmation, some blocks apart. */
  private startNode(height: Height, random: Random): void {
    if (this.nodeCount >= MAX_NODES) return;
    const { nodes, operators } = this.config;
    // Tier sizes wander around where they began.
    const slack = TIERS.map((tier) => Math.max(1, nodes[tier] * 1.04 - this.activeCounts[tier]));
    const tier = random.pick(odds(slack));
    // Mostly operators that already run nodes, in proportion to how many, so the mix stays as it is.
    const operator =
      random.unit() < 0.85
        ? this.nodeOperator.at[this.active[random.below(this.active.length)]!]!
        : Account.operator + random.below(operators);
    const collateral = Number(TIER_INFO[TIERS[tier]!].collateral);
    const exchange = this.payingExchange(collateral, random);
    const fee = this.feeFor(exchange, random);
    if (this.mature.at[exchange]! < collateral + fee) return;
    const node = this.addNode(tier, operator, this.hostCount++, 0);
    this.nodeFunding.at[node] = this.spend(Move.fund, exchange, operator, collateral, fee, node);
    this.nodeFundingOutput.at[node] = 0;
    const start = height + 3 + random.below(40);
    this.plan(start, node, false);
    this.plan(start + 2 + random.below(30), node, true);
  }

  private plan(height: Height, node: number, confirm: boolean): void {
    const events = this.agenda.get(height);
    if (events) events.push({ node, confirm });
    else this.agenda.set(height, [{ node, confirm }]);
  }

  /** The operator spends the collateral. */
  private endNode(random: Random): void {
    const node = this.active[random.below(this.active.length)]!;
    const tier = TIERS[this.nodeTier.at[node]!]!;
    if (this.activeCounts[tier] < 2 || this.activeCounts[tier] < this.config.nodes[tier] * 0.94) return;
    const operator = this.nodeOperator.at[node]!;
    const collateral = this.collateralOf(node);
    const fee = 226 * (1 + random.below(3));
    const exchange = this.chooseExchange(random);
    const tx = this.record(Move.release, operator, exchange, collateral - fee, fee, node);
    this.txInputs.at[tx] = 1;
    this.balance.at[operator]! -= collateral;
    this.receive(exchange, collateral - fee, coinOf(tx, false));
    this.nodeRelease.at[node] = tx;
    this.nodeLeft.at[node] = this.tip;

    this.activeCounts[tier]--;
    this.confirmCount[this.nodePhase.at[node]!]!--;
    const at = this.activeAt.at[node]!;
    const last = this.active.pop()!;
    if (last !== node) {
      this.active[at] = last;
      this.activeAt.at[last] = at;
    }
  }

  // Payments

  private trade(rate: number, random: Random): void {
    for (let n = 0; n < 5 && random.unit() < rate; n++) {
      switch (random.pick(TRADE_ODDS)) {
        case Trade.withdraw:
          this.withdraw(this.chooseHolder(random, 0.12), random);
          break;
        case Trade.deposit: {
          const holder = this.chooseHolder(random);
          const all = this.mature.at[holder]!;
          if (all < 5 * ZAT) this.withdraw(holder, random);
          else if (random.unit() < 0.45) this.sendAll(holder, this.chooseExchange(random), random);
          else
            this.pay(
              Move.transfer,
              holder,
              this.chooseExchange(random),
              Math.floor(all * (0.2 + 0.6 * random.unit())),
              random,
            );
          break;
        }
        case Trade.pay: {
          const holder = this.chooseHolder(random);
          const other = this.chooseHolder(random, 0.15);
          const amount = Math.min(this.amount(random), Math.floor(this.mature.at[holder]! * 0.8));
          if (amount < ZAT / 10) this.withdraw(holder, random);
          else if (other !== holder) this.pay(Move.transfer, holder, other, amount, random);
          break;
        }
        case Trade.app: {
          const holder = this.chooseHolder(random);
          const amount = Math.round(APP_AMOUNTS[random.pick(APP_ODDS)]! * (1 + random.unit()) * 100) * 1e6;
          if (this.mature.at[holder]! < amount * 1.2) this.withdraw(holder, random);
          else this.pay(Move.app, holder, Account.apps, amount, random);
          break;
        }
        case Trade.shielded:
          this.moveShielded(random);
          break;
        case Trade.whale: {
          const whale = Account.whale + EXCHANGES + random.below(WHALES - EXCHANGES);
          const amount = Math.round(this.mature.at[whale]! * 0.02 * random.unit());
          if (amount > ZAT) this.pay(Move.transfer, whale, this.chooseExchange(random), amount, random);
        }
      }
    }
  }

  /** Someone with a balance, more often one of the busy addresses; sometimes someone new. */
  private chooseHolder(random: Random, newcomer = 0): number {
    const from = Account.operator + this.config.operators;
    if (newcomer > 0 && random.unit() < newcomer && this.accountCount < MAX_ACCOUNTS) {
      this.growAccounts(this.accountCount + 1);
      this.lastSpend.at[this.accountCount] = -1;
      return this.accountCount++;
    }
    const u = random.unit();
    return from + Math.floor(u * u * (this.accountCount - from));
  }

  private amount(random: Random): number {
    const flux = AMOUNTS[random.pick(AMOUNT_ODDS)]! * (1 + 1.5 * random.unit());
    return random.unit() < 0.7 ? Math.round(flux * 100) * 1e6 : Math.round(flux * ZAT);
  }

  private withdraw(to: number, random: Random): void {
    const amount = this.amount(random);
    this.pay(Move.transfer, this.payingExchange(amount, random), to, amount, random);
  }

  private feeFor(from: number, random: Random): number {
    const bytes = 80 + 148 * (this.choosesCoins(from) ? 2 : this.coins.at[from]!);
    return random.unit() < 0.3 ? Math.max(10_000, bytes) : bytes * (1 + random.below(3));
  }

  private pay(move: number, from: number, to: number, amount: number, random: Random): void {
    const fee = move === Move.app && random.unit() < 0.5 ? 0 : this.feeFor(from, random);
    if (this.mature.at[from]! >= amount + fee && amount > 0) this.spend(move, from, to, amount, fee);
  }

  private sendAll(from: number, to: number, random: Random): void {
    const fee = this.feeFor(from, random);
    const amount = this.mature.at[from]! - fee;
    if (amount > 0) this.spend(Move.transfer, from, to, amount, fee);
  }

  /** In and out of the Sapling pool about equally, and now and then out of the old Sprout pool. */
  private moveShielded(random: Random): void {
    const choice = random.unit();
    const amount = this.amount(random);
    const fee = 10_000;
    if (choice < 0.46) {
      const holder = this.chooseHolder(random);
      const part = Math.min(amount, Math.floor(this.mature.at[holder]! * 0.7));
      if (part <= ZAT) return;
      this.spend(Move.shield, holder, NOBODY, part, fee);
      this.sapling += part;
      return;
    }
    const sprout = choice > 0.97;
    const pool = sprout ? this.sprout : this.sapling;
    const part = Math.min(amount, Math.floor(pool / 200));
    if (part <= fee) return;
    const holder = this.chooseHolder(random, 0.3);
    this.receive(
      holder,
      part,
      coinOf(this.record(sprout ? Move.unsprout : Move.unshield, NOBODY, holder, part, fee), false),
    );
    if (sprout) this.sprout -= part + fee;
    else this.sapling -= part + fee;
  }

  /** The older half of an exchange's outputs goes to its cold storage. */
  private consolidate(exchange: number, random: Random): void {
    const wallet = this.wallets.get(exchange)!;
    const fee = 80 + 74 * MANY_COINS * (1 + random.below(2));
    let amount = -fee;
    for (let n = 0; n < MANY_COINS / 2; n++) amount += wallet.valueAt(n);
    // Enough stays behind for the day's payments.
    if (this.mature.at[exchange]! - amount < 20_000 * ZAT) return;
    this.spend(Move.transfer, exchange, Account.whale + (exchange - Account.exchange), amount, fee);
  }

  /** Records a payment. What the spent outputs hold beyond it returns to the sender as change. */
  private spend(move: number, from: number, to: number, amount: number, fee: number, node = 0): number {
    const tx = this.record(move, from, to, amount, fee, node);
    const change = this.choosesCoins(from)
      ? this.chooseCoins(tx, from, amount + fee)
      : this.takeAllCoins(tx, from, amount + fee);
    this.txChange.at[tx] = change;
    this.balance.at[from]! -= amount + fee;
    this.received.at[from]! += change;
    if (move === Move.fund) {
      // Collateral stays put until the node ends.
      this.balance.at[to]! += amount;
      this.received.at[to]! += amount;
    } else if (to !== NOBODY) {
      this.receive(to, amount, coinOf(tx, false));
    }
    return tx;
  }

  private takeAllCoins(tx: number, from: number, needed: number): number {
    const change = this.mature.at[from]! - needed;
    this.txInputs.at[tx] = this.coins.at[from]!;
    this.txSource.at[tx] = this.lastSpend.at[from]!;
    this.lastSpend.at[from] = tx;
    this.mature.at[from] = change;
    this.coins.at[from] = change > 0 ? 1 : 0;
    return change;
  }

  /** Oldest first, until there is enough. */
  private chooseCoins(tx: number, from: number, needed: number): number {
    const wallet = this.wallets.get(from)!;
    let sum = 0;
    let used = 0;
    while (sum < needed) sum += wallet.valueAt(used++);
    this.txInputs.at[tx] = used;
    this.txSource.at[tx] = this.spentCount;
    this.spent.ensure(this.spentCount + used);
    for (let n = 0; n < used; n++) {
      const ref = wallet.take();
      this.spent.at[this.spentCount++] = ref;
      if (ref < 0) this.openingSpentBy.set(ref, tx);
      else (ref & 1 ? this.txChangeSpentBy : this.txPaymentSpentBy).at[ref >> 1] = tx;
    }
    const change = sum - needed;
    if (change > 0) wallet.add(coinOf(tx, true), change);
    this.mature.at[from]! -= needed;
    this.coins.at[from] = wallet.size;
    return change;
  }

  private receive(account: number, amount: number, ref: number): void {
    this.balance.at[account]! += amount;
    this.received.at[account]! += amount;
    this.mature.at[account]! += amount;
    this.coins.at[account]!++;
    if (this.choosesCoins(account)) this.wallets.get(account)!.add(ref, amount);
  }

  private record(move: number, from: number, to: number, amount: number, fee: number, node = 0): number {
    const tx = this.txCount++;
    if (tx >= this.txMove.at.length) this.growTxs(this.txCount);
    this.txMove.at[tx] = move;
    this.txHeight.at[tx] = this.tip;
    this.txFrom.at[tx] = from;
    this.txTo.at[tx] = to;
    this.txAmount.at[tx] = amount;
    this.txFee.at[tx] = fee;
    this.txNode.at[tx] = node;
    this.txPaymentSpentBy.at[tx] = -1;
    this.txChangeSpentBy.at[tx] = -1;
    return tx;
  }

  // Bookkeeping

  private closeBlock(i: number, height: Height, dayNumber: number, day: DayTotals): void {
    let fees = 0;
    for (let tx = this.firstTx.at[i]!; tx < this.txCount; tx++) {
      fees += this.txFee.at[tx]!;
      const move = this.txMove.at[tx]!;
      if (move === Move.start) day.start++;
      else if (move === Move.app) day.app++;
      else if (move >= Move.shield) day.shielded++;
      else day.transfer++;
      day.transferred += this.txChange.at[tx]! + (move === Move.shield ? 0 : this.txAmount.at[tx]!);
      for (const account of [this.txFrom.at[tx]!, this.txTo.at[tx]!]) {
        if (account !== NOBODY) this.touch(account, height, dayNumber);
      }
    }
    const dev = this.devReward + fees;
    this.balance.at[Account.devFund]! += dev;
    this.received.at[Account.devFund]! += dev;
    this.touch(Account.devFund, height, dayNumber);
    this.minted += this.subsidy;

    day.blocks++;
    day.confirm += this.confirmCount[height % CONFIRM_EVERY]!;
    day.fees += fees;
    day.minted += this.subsidy;
    day.mintedSoFar = this.minted;
    day.sapling = this.sapling;
    day.sprout = this.sprout;
    day.nodes.cumulus = this.activeCounts.cumulus;
    day.nodes.nimbus = this.activeCounts.nimbus;
    day.nodes.stratus = this.activeCounts.stratus;
  }

  /** Counts one transaction for an address. */
  private touch(account: number, height: Height, day: number): void {
    this.txsOf.at[account]!++;
    this.lastSeen.at[account] = height;
    if (this.firstSeen.at[account] === 0) {
      this.firstSeen.at[account] = height;
      this.days[day]!.fresh++;
    }
    if (this.lastDay.at[account] !== day + 1) {
      this.lastDay.at[account] = day + 1;
      this.days[day]!.active++;
    }
  }

  private openDay(first: Height): void {
    this.days.push({
      first,
      blocks: 0,
      transfer: 0,
      app: 0,
      shielded: 0,
      start: 0,
      confirm: 0,
      transferred: 0,
      fees: 0,
      minted: 0,
      active: 0,
      fresh: 0,
      mintedSoFar: this.minted,
      sapling: this.sapling,
      sprout: this.sprout,
      nodes: { ...this.activeCounts },
    });
  }

  private growBlocks(size: number): void {
    for (const column of [...this.payees, this.producers, this.missed, this.delay, this.firstTx]) column.ensure(size);
  }

  private growTxs(size: number): void {
    for (const column of [
      this.txMove,
      this.txHeight,
      this.txFrom,
      this.txTo,
      this.txAmount,
      this.txChange,
      this.txFee,
      this.txNode,
      this.txInputs,
      this.txSource,
      this.txPaymentSpentBy,
      this.txChangeSpentBy,
    ]) {
      column.ensure(size);
    }
  }

  private growAccounts(size: number): void {
    for (const column of [
      this.balance,
      this.received,
      this.mature,
      this.coins,
      this.txsOf,
      this.firstSeen,
      this.lastSeen,
      this.lastSpend,
      this.openingRef,
      this.openingValue,
      this.patience,
      this.lastDay,
    ]) {
      column.ensure(size);
    }
  }
}

/** How many slots stay empty before a block: now and then one. */
const emptySlots = (random: Random): number => (random.unit() < 1 - FILLED_SLOTS ? 1 : 0);

/** The first node in line produces at once; when it fails, the next one waits four seconds more. */
const blockDelay = (random: Random): number => 4 + 4 * random.pick(LATE_ODDS);

/** Coins created between two heights, whichever comes first. */
function mintedSince(from: Height, to: Height): bigint {
  return to >= from ? mintedBetween(from, to) : -mintedBetween(to, from);
}
