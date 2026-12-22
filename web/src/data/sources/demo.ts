/**
 * A simulated FluxNode network that runs in the page: for working offline, for showing what the explorer
 * does with a complete index, and for tests. It is not the Flux chain and does not claim to be. The source is
 * called "Simulation", the network "test", the version "simulation", and node addresses come from ranges
 * that do not exist on the internet.
 *
 * The same seed gives the same network on every device: a history of 200 to 400 days, which then
 * goes on block by block with the clock.
 *
 *   ?source=demo              the usual network
 *   ?source=demo&speed=10     new blocks every three seconds
 *   ?source=demo&seed=7       another network
 */
import {
  type AddressGraph,
  type AddressSummary,
  type AddressTx,
  type BalanceHistory,
  type Block,
  type BlockSummary,
  type Counterparties,
  type CounterpartyQuery,
  type DayStats,
  type Distribution,
  type Hash,
  type Height,
  type HistoryQuery,
  type LiveEvent,
  type NodeHistory,
  type Page,
  type PageQuery,
  type PairHistory,
  type ProducerStat,
  type Registry,
  type RichEntry,
  type SearchHit,
  type SeenAt,
  SourceError,
  type Status,
  type Transaction,
  type Utxo,
} from "@/data/contract";
import type { LocatedSource, Locations } from "../geo";
import { type FeedBlock, LiveFeed } from "../net/feed";
import { kindOf } from "./demo/chain";
import type { Coin, HistoryEntry } from "./demo/ledger";
import { hostIp, hostLocation } from "./demo/places";
import { Simulation, type SimulationOptions } from "./demo/simulation";
import { Account, DAY_SECONDS } from "./demo/world";
import { findNodes, pageSize, readQuery, requireAddress } from "./input";
import { capabilitiesOf, LABELS } from "./profiles";
import { nodesIn, summaryOf } from "./summary";

/** Every simulation starts on this day (2026-03-01), or a number of whole periods later. */
const FIRST_DAY = 1_772_323_200;
const PERIOD_DAYS = 200;

const MAX_SPEED = 60;

export function readDemoOptions(search: string): Partial<SimulationOptions> {
  const params = new URLSearchParams(search);
  const number = (name: string, min: number, max: number) => {
    const value = Number(params.get(name) ?? Number.NaN);
    return value >= min && value <= max ? value : undefined;
  };
  const speed = number("speed", 1, MAX_SPEED);
  const seed = number("seed", 0, 0xffff_ffff);
  return { ...(speed !== undefined && { speed }), ...(seed !== undefined && { seed: Math.floor(seed) }) };
}

/** Sizes follow the real network. */
function withDefaults(options: Partial<SimulationOptions>): SimulationOptions {
  const now = options.now ?? Date.now;
  const days = Math.floor((now() / 1000 - FIRST_DAY) / DAY_SECONDS);
  const periods = Math.max(0, Math.floor(days / PERIOD_DAYS) - 1);
  return {
    seed: 1,
    speed: 1,
    start: FIRST_DAY + periods * PERIOD_DAYS * DAY_SECONDS,
    nodes: { cumulus: 3_420, nimbus: 1_670, stratus: 1_750 },
    operators: 810,
    holders: 11_000,
    ...options,
    now,
  };
}

/** A balance history reads at most about this many blocks back. */
const MOST_CHANGES = 20_000;

/** The last item of each of `most` equal stretches of time, as the daemon samples a long history. */
function sample<T extends { time: number }>(items: T[], most: number): T[] {
  if (items.length <= most) return items;
  const first = items[0]!.time;
  const width = (items.at(-1)!.time - first) / most || 1;
  const part = (item: T) => Math.min(most - 1, Math.floor((item.time - first) / width));
  return items.filter((item, i) => i === items.length - 1 || part(items[i + 1]!) !== part(item));
}

export class DemoSource implements LocatedSource {
  readonly id = "demo";
  readonly label = LABELS.demo;
  readonly capabilities = capabilitiesOf("demo", true);

  private readonly options: SimulationOptions;
  private opening: Promise<Simulation> | null = null;
  private ranking: { height: Height; accounts: Uint32Array; ranks: Uint32Array } | null = null;

  constructor(options: Partial<SimulationOptions> = {}) {
    this.options = withDefaults(options);
  }

  /** The simulation with all blocks that are due. */
  private async present(signal?: AbortSignal): Promise<Simulation> {
    signal?.throwIfAborted();
    this.opening ??= Simulation.open(this.options);
    const simulation = await this.opening;
    signal?.throwIfAborted();
    return simulation.sync();
  }

  // Chain

  async status(signal?: AbortSignal): Promise<Status> {
    return (await this.present(signal)).status();
  }

  async blocks(query: { before?: Height; limit: number }, signal?: AbortSignal): Promise<Page<BlockSummary>> {
    const { world, chain } = await this.present(signal);
    const newest = Math.min(world.tip, (query.before ?? Number.POSITIVE_INFINITY) - 1);
    const count = Math.max(0, Math.min(pageSize(query.limit, 25, 100), newest - world.first + 1));
    const items = Array.from({ length: count }, (_, i) => chain.summary(newest - i));
    const oldest = newest - count + 1;
    return { items, next: count > 0 && oldest > world.first ? String(oldest) : null };
  }

  async block(id: Height | Hash, signal?: AbortSignal): Promise<Block> {
    const { world, chain } = await this.present(signal);
    const text = String(id);
    const height = /^\d{1,9}$/.test(text) ? Number(text) : await chain.heightOf(text.toLowerCase(), signal);
    if (height === null || height < world.first || height > world.tip) {
      throw new SourceError("notFound", "The simulation has no such block.");
    }
    return chain.block(height);
  }

  async tx(txid: Hash, signal?: AbortSignal): Promise<Transaction> {
    const { names, chain } = await this.present(signal);
    const name = names.parseTx(txid.toLowerCase());
    if (!name) throw new SourceError("notFound", "The simulation has no such transaction.");
    return chain.tx(name);
  }

  // Addresses

  /** The number of an account, or null for an address that has not been used. */
  private accountOf({ world, names }: Simulation, address: string): number | null {
    requireAddress(address);
    const account = names.parseAddress(address);
    return account !== null && world.txsOf.at[account]! > 0 ? account : null;
  }

  async address(address: string, signal?: AbortSignal): Promise<AddressSummary> {
    const simulation = await this.present(signal);
    const { world, ledger, chain } = simulation;
    const account = this.accountOf(simulation, address);
    if (account === null) {
      const nothing = { balance: "0", received: "0", sent: "0", txCount: 0, utxoCount: 0 };
      return { address, ...nothing, firstSeen: null, lastSeen: null, rank: null };
    }
    const seen = (height: Height): SeenAt => ({ height, time: chain.timeOf(height) });
    const { balance, received } = ledger.totals(account);
    return {
      address,
      balance: balance.toString(),
      received: received.toString(),
      sent: (received - balance).toString(),
      txCount: world.txsOf.at[account]!,
      utxoCount: this.unspent(simulation, account).total,
      firstSeen: seen(world.firstSeen.at[account]!),
      lastSeen: seen(world.lastSeen.at[account]!),
      rank: this.ranked(simulation).ranks[account]! || null,
    };
  }

  async addressTxs(address: string, query: HistoryQuery, signal?: AbortSignal): Promise<Page<AddressTx>> {
    const simulation = await this.present(signal);
    const { world, ledger } = simulation;
    const account = this.accountOf(simulation, address);
    const { rewards } = query;
    if (account === null) return { items: [], next: null, ...(!rewards && { total: 0 }) };
    const [height = world.tip, skip = 0] = readCursor(query.cursor);
    const limit = pageSize(query.limit, 25, 100);
    const { entries, next } = ledger.history(account, { height, skip }, limit, rewards);
    return {
      items: entries.map((entry) => lineOf(simulation, entry)),
      next: next && `${next.height}.${next.skip}`,
      ...(!rewards && { total: world.txsOf.at[account]! }),
    };
  }

  async addressTxsWith(address: string, other: string, query: PageQuery, signal?: AbortSignal): Promise<PairHistory> {
    const simulation = await this.present(signal);
    const [one, two] = [this.accountOf(simulation, address), this.accountOf(simulation, other)];
    const shared = one === null || two === null || one === two ? [] : simulation.ledger.between(one, two);
    // The cursor counts what is left: new transactions appear at the top and must not shift the next page.
    const [left = shared.length] = readCursor(query.cursor);
    const from = Math.max(0, shared.length - left);
    const end = from + pageSize(query.limit, 25, 100);
    const total = (part: "received" | "sent") => shared.reduce((sum, entry) => sum + entry[part], 0n).toString();
    const seen = (entry?: HistoryEntry): SeenAt | null =>
      entry ? { height: entry.height, time: simulation.chain.timeOf(entry.height) } : null;
    return {
      received: total("received"),
      sent: total("sent"),
      txCount: shared.length,
      firstSeen: seen(shared.at(-1)),
      lastSeen: seen(shared[0]),
      items: shared.slice(from, end).map((entry) => ({
        ...lineOf(simulation, entry),
        received: entry.received.toString(),
        sent: entry.sent.toString(),
      })),
      next: end < shared.length ? String(shared.length - end) : null,
    };
  }

  async addressCounterparties(
    address: string,
    query: CounterpartyQuery,
    signal?: AbortSignal,
  ): Promise<Counterparties> {
    const simulation = await this.present(signal);
    const { ledger, chain, names } = simulation;
    const account = this.accountOf(simulation, address);
    if (account === null) return { txs: 0, complete: true, total: 0, items: [], next: null };
    const { partners, txs, complete } = ledger.partners(account, pageSize(query.txs, 200, 1_000));
    const [from = 0] = readCursor(query.cursor);
    const end = from + pageSize(query.limit, 25, 100);
    return {
      txs,
      complete,
      total: partners.length,
      next: end < partners.length ? String(end) : null,
      items: partners.slice(from, end).map((partner) => ({
        address: names.address(partner.account),
        received: partner.received.toString(),
        sent: partner.sent.toString(),
        txCount: partner.txs,
        firstSeen: { height: partner.first, time: chain.timeOf(partner.first) },
        lastSeen: { height: partner.last, time: chain.timeOf(partner.last) },
      })),
    };
  }

  async addressGraph(): Promise<AddressGraph> {
    throw new SourceError("unsupported", "The simulation only knows with whom each address dealt.");
  }

  async addressBalance(address: string, points: number, signal?: AbortSignal): Promise<BalanceHistory> {
    const simulation = await this.present(signal);
    const account = this.accountOf(simulation, address);
    if (account === null) return { complete: true, items: [] };
    const { changes, complete } = simulation.ledger.balances(account, MOST_CHANGES);
    const items = changes.reverse().map(({ height, balance }) => ({
      height,
      time: simulation.chain.timeOf(height),
      balance: balance.toString(),
    }));
    const kept = sample(items, pageSize(points, 100, 500));
    return { complete: complete && kept.length === items.length, items: kept };
  }

  async addressUtxos(address: string, query: PageQuery, signal?: AbortSignal): Promise<Page<Utxo>> {
    const simulation = await this.present(signal);
    const account = this.accountOf(simulation, address);
    if (account === null) return { items: [], next: null, total: 0 };
    const { total, coins } = this.unspent(simulation, account);
    // The cursor counts what is left: new outputs appear at the top and must not shift the next page.
    const [left = total] = readCursor(query.cursor);
    const from = Math.max(0, total - left);
    const items = coins(from, Math.min(total, from + pageSize(query.limit, 50, 500)));
    const end = from + items.length;
    return {
      items: items.map(({ txid, vout, value, height, coinbase }) => ({
        txid,
        vout,
        value: String(value),
        height,
        coinbase,
      })),
      next: end < total ? String(total - end) : null,
      total,
    };
  }

  /** The dev fund has an unspent output in every block, so those are only made when a page shows them. */
  private unspent({ world, ledger }: Simulation, account: number) {
    if (account === Account.devFund) {
      const coins = (from: number, to: number): Coin[] =>
        Array.from({ length: to - from }, (_, i) => ledger.devFundCoin(world.tip - from - i));
      return { total: world.tip - world.first, coins };
    }
    const all = ledger.coinsOf(account);
    return { total: all.length, coins: (from: number, to: number) => all.slice(from, to) };
  }

  // Nodes

  async nodes(signal?: AbortSignal): Promise<Registry> {
    const simulation = await this.present(signal);
    return { height: simulation.world.tip, nodes: simulation.registry() };
  }

  async nodeHistory(collateral: string, signal?: AbortSignal): Promise<NodeHistory> {
    const simulation = await this.present(signal);
    const node = simulation.names.parseCollateral(collateral);
    if (node === null || simulation.world.nodeStarted.at[node] === 0) {
      throw new SourceError("notFound", "The simulation has no such node.");
    }
    return simulation.history(node);
  }

  async producerStats(blocks: number, signal?: AbortSignal): Promise<ProducerStat[]> {
    const { world, chain } = await this.present(signal);
    // The first block hands out the opening balances; nobody won its slot.
    const last = world.tip - world.first;
    const window = world.producers.at.subarray(Math.max(1, last + 1 - blocks), last + 1);
    const counts = new Uint32Array(world.nodeCount);
    for (const node of window) counts[node]!++;
    return Array.from(counts.keys())
      .filter((node) => counts[node]! > 0)
      .sort((a, b) => counts[b]! - counts[a]! || a - b)
      .map((node) => ({ ...chain.nodeRef(node), blocks: counts[node]! }));
  }

  async locations(signal?: AbortSignal): Promise<Locations> {
    const { world } = await this.present(signal);
    const places: Locations = new Map();
    for (let host = 0; host < world.hostCount; host++) places.set(hostIp(host), hostLocation(this.options.seed, host));
    return places;
  }

  // Statistics

  /** All accounts with a balance, richest first, as of the newest block. */
  private ranked({ world }: Simulation) {
    if (this.ranking?.height !== world.tip) {
      const balance = world.balance.at;
      const accounts = Uint32Array.from({ length: world.accountCount }, (_, account) => account)
        .filter((account) => balance[account]! > 0)
        .sort((a, b) => balance[b]! - balance[a]! || a - b);
      const ranks = new Uint32Array(world.accountCount);
      for (const [i, account] of accounts.entries()) ranks[account] = i + 1;
      this.ranking = { height: world.tip, accounts, ranks };
    }
    return this.ranking;
  }

  async richList(query: PageQuery, signal?: AbortSignal): Promise<Page<RichEntry>> {
    const simulation = await this.present(signal);
    const { world, names } = simulation;
    const { accounts } = this.ranked(simulation);
    const [from = 0] = readCursor(query.cursor);
    const page = accounts.subarray(from, from + pageSize(query.limit, 100, 500));
    const end = from + page.length;
    return {
      items: Array.from(page, (account, i) => ({
        rank: from + i + 1,
        address: names.address(account),
        balance: String(world.balance.at[account]!),
        txCount: world.txsOf.at[account]!,
      })),
      next: end < accounts.length ? String(end) : null,
      total: accounts.length,
    };
  }

  async distribution(signal?: AbortSignal): Promise<Distribution> {
    const simulation = await this.present(signal);
    const balance = simulation.world.balance.at;
    const { accounts } = this.ranked(simulation);
    const sum = (from: number, to: number) => {
      let total = 0n;
      for (let i = from; i < to; i++) total += BigInt(balance[accounts[i]!]!);
      return total.toString();
    };
    // One bucket per power of ten, from one zatoshi.
    const buckets: Distribution["buckets"] = [];
    let start = accounts.length;
    for (let min = 1; start > 0; min *= 10) {
      const max = min * 10;
      let from = start;
      while (from > 0 && balance[accounts[from - 1]!]! < max) from--;
      const count = start - from;
      if (count > 0 || buckets.length > 0) {
        buckets.push({ min: String(min), max: from === 0 ? null : String(max), count, total: sum(from, start) });
      }
      start = from;
    }
    const top = [10, 100, 1_000].filter((n) => n <= accounts.length).map((n) => ({ n, total: sum(0, n) }));
    return { addresses: accounts.length, buckets, top };
  }

  async dailyStats(range: { from: string; to: string }, signal?: AbortSignal): Promise<DayStats[]> {
    return (await this.present(signal)).days(range.from, range.to);
  }

  async search(query: string, signal?: AbortSignal): Promise<SearchHit[]> {
    const simulation = await this.present(signal);
    const { world, names, chain } = simulation;
    const asked = readQuery(query);
    switch (asked.type) {
      case "height": {
        const { height } = asked;
        return height >= world.first && height <= world.tip ? [{ type: "block", id: String(height) }] : [];
      }
      case "address":
        return [{ type: "address", id: asked.address }];
      case "id": {
        const { id } = asked;
        if (names.parseTx(id)) return [{ type: "tx", id }, ...findNodes(simulation.registry(), id)];
        return (await chain.heightOf(id, signal)) === null ? [] : [{ type: "block", id }];
      }
      case "node":
        return findNodes(simulation.registry(), asked.needle);
      case "nothing":
        return [];
    }
  }

  // Live

  private readonly feed = new LiveFeed({
    connect: (sink) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      let ended = false;
      let announced = 0;
      const tick = (simulation: Simulation) => {
        const { tip } = simulation.sync().world;
        if (tip !== announced) sink.block(simulation.chain.hashOf(tip), this.live(simulation, tip));
        announced = tip;
        timer = setTimeout(() => tick(simulation), simulation.untilNext() + 5);
      };
      this.present().then(
        (simulation) => {
          if (ended) return;
          sink.open();
          tick(simulation);
        },
        () => sink.close(),
      );
      return () => {
        ended = true;
        clearTimeout(timer);
      };
    },
    tip: async (signal) => {
      const { world, chain } = await this.present(signal);
      return { height: world.tip, hash: chain.hashOf(world.tip) };
    },
    load: async (id, signal) => {
      const simulation = await this.present(signal);
      const height = typeof id === "number" ? id : await simulation.chain.heightOf(id, signal);
      if (height === null) throw new SourceError("notFound", "The simulation has no such block.");
      return this.live(simulation, height);
    },
  });

  private live({ chain }: Simulation, height: Height): FeedBlock {
    const block = chain.block(height);
    return {
      previousHash: block.previousHash,
      event: {
        type: "block",
        block: summaryOf(block),
        confirms: nodesIn(block, "confirm"),
        starts: nodesIn(block, "start"),
      },
    };
  }

  subscribe(listener: (event: LiveEvent) => void): () => void {
    return this.feed.subscribe(listener);
  }
}

/** Cursors are whole numbers separated by dots. */
/** A line in the history of an address. */
function lineOf({ chain, names }: Simulation, { txid, height, move, delta, others }: HistoryEntry): AddressTx {
  return {
    txid,
    height,
    time: chain.timeOf(height),
    kind: move === null ? "coinbase" : kindOf(move),
    delta: delta.toString(),
    counterparties: others.slice(0, 4).map(({ account }) => names.address(account)),
  };
}

function readCursor(cursor: string | null | undefined): number[] {
  if (!cursor) return [];
  if (!/^\d{1,10}(\.\d{1,10})?$/.test(cursor)) throw new SourceError("invalid", "This page link is not valid.");
  return cursor.split(".").map(Number);
}
