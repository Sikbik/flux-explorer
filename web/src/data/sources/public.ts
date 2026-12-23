/**
 * Flux mainnet through today's public APIs, with nothing of our own behind it:
 *
 * - the current explorer's Insight API (transactions, addresses, statistics, new blocks);
 * - the FluxOS gateway (blocks, the FluxNode list);
 * - the Flux stats service (node counts of the last month).
 *
 * Blocks are fetched raw and decoded here (rawblock.ts), from whichever of the two APIs has a free
 * slot. The FluxNode list is loaded once and then follows the chain (registry.ts). Neither API indexes
 * blocks by node, so production and payout history per node are not available from this source.
 */
import { DEV_FUND_ADDRESS, mintedBetween, tierFromCollateral } from "@/chain/protocol";
import { ZAT_PER_FLUX } from "@/chain/units";
import { parsePonHeader, verifySignature } from "@/chain/verify";
import {
  type AddressGraph,
  type AddressSummary,
  type AddressTx,
  type BalanceHistory,
  type Block,
  type BlockSummary,
  type ChainSource,
  type Counterparties,
  type DayStats,
  type Distribution,
  type Hash,
  type Height,
  type HistoryQuery,
  type LiveEvent,
  type NodeEntry,
  type NodeHistory,
  type NodeRef,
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
  type Supply,
  type Tier,
  type TierCounts,
  type Transaction,
  type Utxo,
} from "@/data/contract";
import { type FeedBlock, LiveFeed } from "../net/feed";
import { HttpClient, type HttpRequest, parseJson } from "../net/http";
import { acquireAny } from "../net/limiter";
import { Memo } from "../net/memo";
import { pause } from "../net/time";
import { findNodes, pageSize, readQuery, requireAddress } from "./input";
import { capabilitiesOf, LABELS } from "./profiles";
import { toZat } from "./public/amounts";
import { looksLikeReward, mapBlock } from "./public/blocks";
import { DevFund, type Sums } from "./public/devfund";
import {
  type AddressChange,
  type ChainInfo,
  changesIn,
  mapNode,
  type NodeCount,
  type NodeRow,
  unwrap,
} from "./public/fluxos";
import {
  countedIn,
  daemonVersion,
  flowsOf,
  type InsightAddress,
  type InsightBlockRow,
  type InsightDays,
  type InsightInterval,
  type InsightRichRow,
  type InsightTx,
  type InsightUtxo,
  mapAddressTx,
  mapDays,
  mapDistribution,
  mapRichList,
  mapTx,
  mapUtxos,
} from "./public/insight";
import { paymentsBelow } from "./public/payments";
import { type DecodedBlock, decodeBlock } from "./public/rawblock";
import { NodeRegistry } from "./public/registry";
import { connectBlocks } from "./public/socket";
import { nodesIn, summaryOf } from "./summary";

/** The explorer and its mirrors: same software, same chain. */
const EXPLORERS = ["explorer.runonflux.io", "explorer2.runonflux.io", "explorer.flux.zelcore.io"] as const;
const GATEWAY = "https://api.runonflux.io/daemon";
const STATS = "https://stats.runonflux.io";
/** Every place that this source asks. The server's policy has to name each of them. */
export const PUBLIC_PLACES: readonly string[] = [
  ...EXPLORERS.flatMap((host) => [`https://${host}`, `wss://${host}`]),
  new URL(GATEWAY).origin,
  STATS,
];

const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const FOREVER = 365 * 24 * 60 * MINUTE;

/** The node list is replaced after this long, in case following the blocks missed something. */
const REGISTRY_TTL = 10 * MINUTE;
/** Blocks to follow one by one; for a longer gap the list is loaded again. */
const REGISTRY_CATCH_UP = 40;
/** How long blocks wait for the node list before they are shown without node details. */
const REGISTRY_GRACE = 4 * SECOND;

/**
 * Coins in transparent outputs, counted by a full node at this block (fluxd-rattle, and gettxoutsetinfo of
 * fluxd). From there on the total follows from the emission: two such counts 237,088 blocks apart differ by
 * exactly the subsidies. Counting again takes fluxd several seconds, so the explorer does not ask for it.
 */
const SUPPLY_COUNT = {
  height: 3_234_011,
  transparent: 43_364_842_268_141_937n,
  sprout: 1_929_117_735_041n,
  sapling: 7_718_875_921_324n,
};
/** The Sprout pool before its last withdrawal so far, in block 2,811,948. */
const SPROUT_BEFORE = { date: "2026-07-28", value: 1_929_118_089_041n };

/** The rich list has a thousand entries; it ended at 26,745 FLUX in December 2026. */
const RANKED_FROM = 20_000n * ZAT_PER_FLUX;
/** About 40,000 unspent outputs. */
const MAX_UTXO_ANSWER = 12_000_000;
/** About 15,000 changes of a balance. */
const MAX_CHANGES_ANSWER = 3_000_000;
/** The history that a page about an address shows first. The summary is made to fit it. */
const HISTORY_PAGE = 25;
/** The most lines of a history to ask the explorer for at once, and how often to do so for one page. */
const MOST_LINES = 50;
const MOST_LOOKS = 4;
/** Block hashes to remember; a forgotten one is asked for again. */
const HASHES_KEPT = 5_000;
/** Lengths of the daily series the explorer offers; it never sends more than two years, also when asked for all. */
const STATS_RANGES = [30, 60, 180, 365, 730];
/** The stats service keeps node counts this long. */
const NODE_HISTORY_DAYS = 31;

interface Loaded {
  raw: DecodedBlock;
  block: Block;
}

export interface PublicOptions {
  fetch?: typeof fetch;
  webSocket?: (url: string) => WebSocket;
}

const NOT_INDEXED = "The public APIs do not index blocks by node.";
const FUND_WITHOUT_REWARDS = "The dev fund gets a reward in every block, and the public APIs cannot leave them out.";

const isReward = (line: AddressTx) => line.kind === "coinbase";
const dayOf = (seconds: number) => new Date(seconds * SECOND).toISOString().slice(0, 10);
const isMissing = (error: unknown) => error instanceof SourceError && error.kind === "notFound";

const seenIn = (tx: Transaction | undefined): SeenAt | null =>
  tx?.block ? { height: tx.block.height, time: tx.block.time } : null;

/** Offsets shift when new transactions arrive, so a cursor carries the total it was made for. */
const readCursor = (cursor: string | null | undefined): number[] =>
  cursor ? cursor.split(".").map((part) => Number.parseInt(part, 10) || 0) : [];

/** One page of a list that is held in full. */
function pageOf<T>(all: readonly T[], { cursor, limit }: PageQuery, defaultLimit: number): Page<T> {
  const [offset = 0] = readCursor(cursor);
  const end = offset + pageSize(limit, defaultLimit, 500);
  return { items: all.slice(offset, end), next: end < all.length ? String(end) : null, total: all.length };
}

/**
 * The producer's key, if it still is the one the node is registered with. A node that was started again
 * with a new key did not sign its older blocks with it, and then the honest answer is "unknown".
 */
function producerKey(block: Block, registry: NodeRegistry): string | null {
  const key = block.producer && registry.find(block.producer.collateral)?.pubkey;
  const header = block.header ? parsePonHeader(block.header) : null;
  return key && header && verifySignature(header, key) ? key : null;
}

export class PublicSource implements ChainSource {
  readonly id = "public";
  readonly label = LABELS.public;
  readonly capabilities = capabilitiesOf("public", false);

  private readonly explorer: HttpClient;
  private readonly gateway: HttpClient;
  private readonly stats: HttpClient;
  private readonly memo = new Memo(300);
  private readonly blockCache = new Memo(400);
  /** lines of histories that were looked up one by one */
  private readonly lineCache = new Memo(500);
  /** hashes of blocks known to be on the main chain, by height */
  private readonly hashes = new Memo(HASHES_KEPT);
  private readonly fund: DevFund;
  private readonly feed: LiveFeed;
  /** the newest block seen, whichever way */
  private head: { row: InsightBlockRow; seen: number } | null = null;
  private registry: NodeRegistry | null = null;
  private registryLoaded = 0;
  private following: Promise<void> = Promise.resolve();

  constructor(options: PublicOptions = {}) {
    const fetchFn = options.fetch;
    this.explorer = new HttpClient({ bases: EXPLORERS.map((host) => `https://${host}/api`), fetch: fetchFn });
    this.gateway = new HttpClient({ bases: [GATEWAY], fetch: fetchFn });
    this.stats = new HttpClient({ bases: [STATS], fetch: fetchFn, timeout: 20 * SECOND });
    this.fund = new DevFund({
      explorer: (path, request) => this.insight(path, request),
      gateway: (path, request) => this.daemon(path, request),
      tip: (signal) => this.tip(signal),
      newest: (signal) => this.newestRow(signal),
      block: (height, signal) => this.loadAt(height, signal),
    });

    let connections = 0;
    this.feed = new LiveFeed({
      connect: (sink) => {
        // After a failure the next mirror gets its chance.
        const host = EXPLORERS[connections++ % EXPLORERS.length]!;
        return connectBlocks(host, { ...sink, block: (hash) => sink.block(hash) }, options.webSocket);
      },
      tip: (signal) => this.newestRow(signal),
      load: (id, signal) => this.liveBlock(id, signal),
    });
  }

  // Requests

  private async insight<T>(path: string, request: HttpRequest = {}): Promise<T> {
    const { status, body } = await this.explorer.get(path, request);
    if (status === 404) throw new SourceError("notFound", "The explorer does not know this.");
    if (status !== 200) throw new SourceError("invalid", `${this.explorer.name}: ${body.slice(0, 120)}`);
    return parseJson(body, this.explorer.name) as T;
  }

  private async daemon<T>(path: string, request: HttpRequest = {}): Promise<T> {
    return unwrap<T>(await this.gateway.get(path, request), this.gateway.name);
  }

  // Tip

  /** Asks for the newest block, uncached. */
  private async newestRow(signal?: AbortSignal): Promise<InsightBlockRow> {
    const { blocks } = await this.insight<{ blocks: InsightBlockRow[] }>("/blocks?limit=1", { signal });
    let row = blocks[0];
    if (!row) {
      // The list covers one UTC day, which starts empty.
      const { lastblockhash } = await this.insight<{ lastblockhash: Hash }>("/status?q=getLastBlockHash", { signal });
      row = (await this.load(lastblockhash, signal)).block;
    }
    this.sawHead(row);
    return row;
  }

  private sawHead({ height, hash, time }: InsightBlockRow): void {
    if (this.head && height < this.head.row.height && this.hashOf(height) === hash) return;
    this.head = { row: { height, hash, time }, seen: Date.now() };
    this.onChain(height, hash);
  }

  private hashOf(height: Height): Hash | undefined {
    return this.hashes.peek(String(height));
  }

  private onChain(height: Height, hash: Hash): void {
    this.hashes.put(String(height), hash, FOREVER);
  }

  /** The newest block: from the live feed while it runs, otherwise asked for every few seconds at most. */
  private tip(signal?: AbortSignal): Promise<InsightBlockRow> {
    const live = this.feed.tip;
    if (live && this.head && this.head.row.height >= live.height) return Promise.resolve(this.head.row);
    if (this.head && Date.now() - this.head.seen < 5 * SECOND) return Promise.resolve(this.head.row);
    return this.memo.get("tip", 5 * SECOND, (s) => this.newestRow(s), signal);
  }

  // Blocks

  private load(hash: Hash, signal?: AbortSignal): Promise<Loaded> {
    return this.blockCache.get(hash, FOREVER, (s) => this.fetchBlock(hash, s), signal);
  }

  /** Either API can hand out a raw block: the first with a free slot does, the other one steps in. */
  private async fetchBlock(hash: Hash, signal: AbortSignal): Promise<Loaded> {
    const explorer = (request: HttpRequest) =>
      this.insight<{ rawblock: string }>(`/rawblock/${hash}`, request).then((r) => r.rawblock);
    const gateway = (request: HttpRequest) => this.daemon<string>(`/getblock/${hash}/0`, request);

    const { index, release } = await acquireAny([this.explorer.limiter, this.gateway.limiter], signal);
    const [first, second] = index === 0 ? [explorer, gateway] : [gateway, explorer];
    let hex: string;
    try {
      hex = await first({ signal, slot: release, attempts: 1, timeout: 10 * SECOND });
    } catch (error) {
      // The explorer knows every block; the gateway may lag behind it by one or two.
      if (signal.aborted || (index === 0 && isMissing(error))) throw error;
      hex = await second({ signal });
    }
    const loaded = this.decode(hex);
    if (loaded.block.hash !== hash) throw new SourceError("invalid", "The answer is a different block.");
    return loaded;
  }

  private decode(hex: string): Loaded {
    try {
      const raw = decodeBlock(hex);
      return { raw, block: mapBlock(raw) };
    } catch (cause) {
      const reason = cause instanceof Error ? cause.message : String(cause);
      throw new SourceError("invalid", `This block could not be decoded: ${reason}.`, { cause });
    }
  }

  private async hashAt(height: Height, signal?: AbortSignal): Promise<Hash> {
    const known = this.hashOf(height);
    if (known) return known;
    const ask = (s: AbortSignal) => this.insight<{ blockHash: Hash }>(`/block-index/${height}`, { signal: s });
    try {
      return (await this.memo.get(`hash:${height}`, SECOND, ask, signal)).blockHash;
    } catch (error) {
      // "Block height out of range" is a plain HTTP 400.
      if (error instanceof SourceError && error.kind === "invalid") {
        throw new SourceError("notFound", `There is no block ${height} yet.`, { cause: error });
      }
      throw error;
    }
  }

  private async loadAt(height: Height, signal?: AbortSignal): Promise<Loaded> {
    const known = this.hashOf(height);
    if (known) return this.load(known, signal);
    // The gateway caches by height for an hour. That is fine once a block is buried, not near the tip.
    const buried = this.head !== null && height < this.head.row.height - 100;
    if (buried) {
      return this.memo.get(
        `height:${height}`,
        MINUTE,
        async (s) => {
          const loaded = this.decode(await this.daemon<string>(`/getblock/${height}/0`, { signal: s }));
          this.blockCache.put(loaded.block.hash, loaded, FOREVER);
          this.onChain(height, loaded.block.hash);
          return loaded;
        },
        signal,
      );
    }
    const loaded = await this.load(await this.hashAt(height, signal), signal);
    this.onChain(height, loaded.block.hash);
    return loaded;
  }

  /** Which blocks to show: heights in descending order, with their hashes where one request can tell. */
  private async listRows(before: Height | undefined, limit: number, signal?: AbortSignal) {
    const rows = new Map<Height, Hash>();
    let top: Height;
    if (before === undefined) {
      const { blocks } = await this.memo.get(
        `newest:${limit}`,
        4 * SECOND,
        (s) => this.insight<{ blocks: InsightBlockRow[] }>(`/blocks?limit=${limit}`, { signal: s }),
        signal,
      );
      for (const row of blocks) rows.set(row.height, row.hash);
      const newest = blocks[0] ?? (await this.tip(signal));
      this.sawHead(newest);
      rows.set(newest.height, newest.hash);
      top = newest.height;
    } else {
      top = before - 1;
      const next = this.blockCache.peek<Loaded>(this.hashOf(before) ?? "");
      const missing = Array.from({ length: limit }, (_, i) => top - i).some((h) => h > 0 && !this.hashOf(h));
      if (next && missing) {
        const { time } = next.block;
        const query = `/blocks?limit=${limit}&blockDate=${dayOf(time - 1)}&startTimestamp=${time}`;
        const page = await this.insight<{ blocks: InsightBlockRow[] }>(query, { signal }).catch((error) => {
          if (signal?.aborted) throw error;
          return { blocks: [] };
        });
        for (const row of page.blocks) rows.set(row.height, row.hash);
      }
    }
    const heights = Array.from({ length: Math.max(0, Math.min(limit, top)) }, (_, i) => top - i);
    return heights.map((height) => ({ height, hash: rows.get(height) }));
  }

  async blocks(query: { before?: Height; limit: number }, signal?: AbortSignal): Promise<Page<BlockSummary>> {
    const limit = pageSize(query.limit, 25, 100);
    const rows = await this.listRows(query.before, limit, signal);
    if (rows.length === 0) return { items: [], next: null };
    const registry = this.registrySoon(signal);
    const results = await Promise.allSettled(
      rows.map(({ height, hash }) => (hash ? this.load(hash, signal) : this.loadAt(height, signal))),
    );
    signal?.throwIfAborted();

    // Show the unbroken run from the top; a page may be shorter than asked.
    const chain: Loaded[] = [];
    for (const result of results) {
      if (result.status === "rejected") break;
      const above = chain.at(-1);
      // A height can be answered with a block that has since been replaced. The hashes link the right ones.
      const linked = !above || above.block.previousHash === result.value.block.hash;
      chain.push(linked ? result.value : await this.load(above.block.previousHash!, signal));
    }
    const failed = results.find((r) => r.status === "rejected");
    if (chain.length === 0) throw failed?.reason;

    for (const { block } of chain) this.onChain(block.height, block.hash);
    const known = await registry;
    const lowest = chain.at(-1)!.block.height;
    return {
      items: chain.map(({ block }) => summaryOf(known ? known.annotate(block) : block)),
      next: lowest > 1 ? String(lowest) : null,
    };
  }

  async block(id: Height | Hash, signal?: AbortSignal): Promise<Block> {
    const byHeight = typeof id === "number" || /^\d{1,9}$/.test(id);
    if (!byHeight && !/^[0-9a-f]{64}$/i.test(id))
      throw new SourceError("invalid", "This is not a block height or hash.");
    const { block } = byHeight ? await this.loadAt(Number(id), signal) : await this.load(id.toLowerCase(), signal);
    const [registry, tip, nextHash] = await Promise.all([
      this.registrySoon(signal),
      this.tip(signal).catch(() => null),
      this.hashAt(block.height + 1, signal).catch(() => null),
    ]);
    signal?.throwIfAborted();
    const annotated = registry ? registry.annotate(block) : block;
    return {
      ...annotated,
      txs: registry ? block.txs.map((tx) => (tx.node ? { ...tx, node: registry.describe(tx.node) } : tx)) : block.txs,
      nextHash,
      confirmations: Math.max(1, (tip?.height ?? block.height) - block.height + 1),
      producerPubKey: registry ? producerKey(block, registry) : null,
    };
  }

  // Transactions

  async tx(txid: Hash, signal?: AbortSignal): Promise<Transaction> {
    if (!/^[0-9a-f]{64}$/i.test(txid)) throw new SourceError("invalid", "This is not a transaction ID.");
    const id = txid.toLowerCase();
    const raw = await this.memo.get(
      `tx:${id}`,
      // Not longer than a page waits before it asks again about a transaction without a block.
      8 * SECOND,
      (s) => this.insight<InsightTx>(`/tx/${id}`, { signal: s }),
      signal,
    );
    const tx = mapTx(raw);
    if (tx.fluxnode && tx.fluxnode.tier === null) {
      return { ...tx, fluxnode: { ...tx.fluxnode, tier: await this.tierOf(tx.fluxnode.collateral, signal) } };
    }
    return tx;
  }

  /** A start transaction does not name the tier, but its collateral amount does. */
  private async tierOf(collateral: string, signal?: AbortSignal) {
    const node = this.registry?.find(collateral);
    if (node) return node.tier;
    const [txid = "", vout = "0"] = collateral.split(":");
    const funding = await this.insight<InsightTx>(`/tx/${txid}`, { signal }).then(mapTx, () => null);
    signal?.throwIfAborted();
    const output = funding?.outputs.find((o) => o.n === Number(vout));
    return output ? tierFromCollateral(BigInt(output.value)) : null;
  }

  // Addresses

  async address(address: string, signal?: AbortSignal): Promise<AddressSummary> {
    requireAddress(address);
    const isFund = address === DEV_FUND_ADDRESS;
    const { balance, received, txCount, lastSeen } = isFund
      ? await this.fund.summary(HISTORY_PAGE, signal)
      : await this.sumsOf(address, signal);
    const [firstSeen, rank] = await Promise.all([
      isFund || !lastSeen ? null : this.firstSeen(address, signal).catch(() => null),
      this.rankOf(address, balance, signal),
    ]);
    signal?.throwIfAborted();
    return {
      address,
      balance: balance.toString(),
      received: received.toString(),
      sent: (received - balance).toString(),
      txCount,
      utxoCount: this.memo.peek<Utxo[]>(`utxos:${address}`)?.length ?? null,
      firstSeen,
      lastSeen,
      rank,
    };
  }

  /**
   * An address as of the newest line of its history, because the page counts its balances back from there.
   * The explorer gives sums and history in two answers, and a block can come in between. Both name their
   * transactions, which tells how far one is ahead of the other.
   */
  private async sumsOf(address: string, signal?: AbortSignal): Promise<Sums & { lastSeen: SeenAt | null }> {
    const path = `/addr/${address}?from=0&to=${HISTORY_PAGE}`;
    const load = (s: AbortSignal) => this.insight<InsightAddress>(path, { signal: s, timeout: 30 * SECOND });
    const [info, history] = await Promise.all([
      this.memo.get(`address:${address}`, 20 * SECOND, load, signal),
      this.addressRange(address, 0, HISTORY_PAGE, signal).then(
        ({ items }) => items.map(mapTx).filter((tx) => tx.block !== null),
        () => [],
      ),
    ]);
    signal?.throwIfAborted();
    const sums = { balance: toZat(info.balance), received: toZat(info.totalReceived), txCount: info.txApperances };
    const add = (txs: readonly Transaction[], sign: 1 | -1) => {
      for (const tx of txs) {
        const { received, spent } = flowsOf(tx, address);
        sums.balance += BigInt(sign) * (received - spent);
        sums.received += BigInt(sign) * received;
        sums.txCount += sign;
      }
    };
    const newest = history[0];
    const counted = countedIn(info);
    const ahead = newest ? counted.indexOf(newest.txid) : 0;
    if (ahead > 0) {
      add(await Promise.all(counted.slice(0, ahead).map((txid) => this.tx(txid, signal))), -1);
    } else if (ahead < 0) {
      const behind = info.txApperances === 0 ? history.length : history.findIndex((tx) => tx.txid === counted[0]);
      add(history.slice(0, Math.max(0, behind)), 1);
    }
    return { ...sums, lastSeen: seenIn(newest) };
  }

  private async firstSeen(address: string, signal?: AbortSignal): Promise<SeenAt | null> {
    const newest = await this.addressRange(address, 0, HISTORY_PAGE, signal);
    const { total } = newest;
    const { items } = total > HISTORY_PAGE ? await this.addressRange(address, total - 1, total, signal) : newest;
    const oldest = items.at(-1);
    return oldest ? seenIn(mapTx(oldest)) : null;
  }

  private async rankOf(address: string, balance: bigint, signal?: AbortSignal): Promise<number | null> {
    if (balance < RANKED_FROM && !this.memo.peek("rich")) return null;
    const list = await this.richEntries(signal).catch(() => []);
    return list.find((entry) => entry.address === address)?.rank ?? null;
  }

  /** History entries `from` to `to` (exclusive), newest first. */
  private addressRange(address: string, from: number, to: number, signal?: AbortSignal) {
    return this.memo.get(
      `range:${address}:${from}:${to}`,
      20 * SECOND,
      async (s) => {
        const path = `/addrs/${address}/txs?from=${from}&to=${to}`;
        const request = { signal: s, timeout: 30 * SECOND };
        const { totalItems, items } = await this.insight<{ totalItems: number; items: InsightTx[] }>(path, request);
        return { total: totalItems, items };
      },
      signal,
    );
  }

  /** The next lines of a history. A cursor is a place, and how many lines there were when it was made. */
  private async lines(address: string, [offset = 0, known]: readonly number[], count: number, signal?: AbortSignal) {
    const { total, items } = await this.addressRange(address, offset, offset + count, signal);
    // Transactions that arrived since then pushed the ones already shown down by as many places.
    const shifted = known === undefined ? 0 : Math.max(0, total - known);
    const rows = items.slice(shifted).map((tx) => mapAddressTx(tx, address));
    /** The cursor for what follows the first `n` of the rows, or null at the end. */
    const after = (n: number) => {
      const end = offset + Math.min(items.length, shifted + n);
      return end < total && items.length > 0 ? `${end}.${total - Math.max(0, shifted - items.length)}` : null;
    };
    return { total, rows, after };
  }

  async addressTxs(address: string, query: HistoryQuery, signal?: AbortSignal): Promise<Page<AddressTx>> {
    requireAddress(address);
    const cursor = readCursor(query.cursor);
    const limit = pageSize(query.limit, HISTORY_PAGE, MOST_LINES);
    if (query.rewards === "only") return this.rewardsOf(address, cursor, limit, signal);
    if (query.rewards === "none") return this.paymentsOf(address, cursor, limit, signal);
    if (address === DEV_FUND_ADDRESS) return this.fund.history(cursor, limit, signal);
    const { total, rows, after } = await this.lines(address, cursor, limit, signal);
    return { items: await this.withArrival(rows, signal), next: after(rows.length), total };
  }

  /** What new blocks paid. After a few looks a page is given out even if it is short. */
  private async rewardsOf(address: string, cursor: readonly number[], limit: number, signal?: AbortSignal) {
    if (address === DEV_FUND_ADDRESS) {
      const page = await this.fund.history(cursor, limit, signal);
      return { ...page, items: page.items.filter(isReward) };
    }
    const items: AddressTx[] = [];
    let next: string | null = cursor.join(".");
    for (let look = 0; next !== null && look < MOST_LOOKS && items.length < limit; look++) {
      const count = look === 0 ? limit : MOST_LINES;
      const { rows, after } = await this.lines(address, readCursor(next), count, signal);
      const wanted = [...rows.keys()].filter((i) => isReward(rows[i]!)).slice(0, limit - items.length);
      items.push(...wanted.map((i) => rows[i]!));
      next = after(items.length === limit ? wanted.at(-1)! + 1 : rows.length);
    }
    return { items, next };
  }

  /**
   * Everything but rewards. Whoever gets none has them all in the explorer's list, and for the others the gateway
   * tells where they are. It goes on from a height, so a cursor with one number is meant for it.
   */
  private async paymentsOf(address: string, cursor: readonly number[], limit: number, signal?: AbortSignal) {
    if (address === DEV_FUND_ADDRESS) throw new SourceError("unsupported", FUND_WITHOUT_REWARDS);
    const below = async (height: Height, most: number, known?: ReadonlySet<Hash>): Promise<Page<AddressTx>> => {
      const request = { signal, maxSize: MAX_CHANGES_ANSWER };
      const apis = {
        changes: (from: Height, to: Height) =>
          changesIn((...args) => this.daemon(...args), address, [from, to], request),
        line: (txid: Hash) => this.lineOf(txid, address, signal),
      };
      const { items, next } = await paymentsBelow(apis, height, most, known);
      return { items, next: next === null ? null : String(next) };
    };
    if (cursor.length === 1) return below(cursor[0]!, limit);

    const { rows, after } = await this.lines(address, cursor, limit, signal);
    const payments = rows.filter((row) => !isReward(row));
    const page = { items: await this.withArrival(payments, signal), next: after(rows.length) };
    const oldest = rows.at(-1)?.height;
    if (page.next === null || !oldest || payments.length === rows.length) return page;
    try {
      const more = await below(oldest + 1, limit - payments.length, new Set(rows.map((row) => row.txid)));
      return { ...more, items: [...page.items, ...more.items] };
    } catch {
      signal?.throwIfAborted();
      // Without the gateway the page is short, and the explorer's list goes on.
      return page;
    }
  }

  /** The line of an address's history for one transaction. */
  private lineOf(txid: Hash, address: string, signal?: AbortSignal): Promise<AddressTx> {
    const load = async (s: AbortSignal) =>
      mapAddressTx(await this.insight<InsightTx>(`/tx/${txid}`, { signal: s }), address);
    return this.lineCache.get(`${address}:${txid}`, 60 * MINUTE, load, signal);
  }

  async addressTxsWith(): Promise<PairHistory> {
    throw new SourceError("unsupported", "The public APIs cannot look for the transactions between two addresses.");
  }

  async addressCounterparties(): Promise<Counterparties> {
    throw new SourceError("unsupported", "The public APIs do not add up with whom an address dealt.");
  }

  async addressGraph(): Promise<AddressGraph> {
    throw new SourceError("unsupported", "The public APIs do not know the addresses around another one.");
  }

  async addressBalance(): Promise<BalanceHistory> {
    throw new SourceError("unsupported", "The public APIs do not keep what an address held over time.");
  }

  /**
   * Sets the time of transactions that wait for a block to when they were first seen. The explorer has only
   * the current time for them, but the gateway's node knows since when they wait.
   */
  private async withArrival(rows: AddressTx[], signal?: AbortSignal): Promise<AddressTx[]> {
    if (rows.every((row) => row.height !== null)) return rows;
    type Pool = Record<Hash, { time: number }>;
    const load = (s: AbortSignal) => this.daemon<Pool>("/getrawmempool/true", { signal: s });
    const pool = await this.memo.get("mempool", 10 * SECOND, load, signal).catch((): Pool => ({}));
    signal?.throwIfAborted();
    return rows.map((row) => (row.height === null ? { ...row, time: pool[row.txid]?.time ?? row.time } : row));
  }

  async addressUtxos(address: string, query: PageQuery, signal?: AbortSignal): Promise<Page<Utxo>> {
    requireAddress(address);
    if (address === DEV_FUND_ADDRESS) {
      throw new SourceError(
        "unsupported",
        "The dev fund has too many unspent outputs to list through the public APIs.",
      );
    }
    const all = await this.memo.get(
      `utxos:${address}`,
      MINUTE,
      async (s) => {
        // The explorer sends the whole list at once.
        const rows = await this.insight<InsightUtxo[]>(`/addr/${address}/utxo`, {
          signal: s,
          timeout: 30 * SECOND,
          maxSize: MAX_UTXO_ANSWER,
        });
        return mapUtxos(rows);
      },
      signal,
    );
    const page = pageOf(all, query, 50);
    return { ...page, items: await this.markRewards(address, page.items, signal) };
  }

  /**
   * Says which outputs are block rewards. The explorer does that only while they are too young to be spent, but
   * the gateway knows the place of each transaction in its block. Without its answer the amount has to do.
   */
  private async markRewards(address: string, utxos: Utxo[], signal?: AbortSignal): Promise<Utxo[]> {
    const [newest, oldest] = [utxos[0], utxos.at(-1)];
    if (!newest || !oldest) return utxos;
    const path = `/getaddressdeltas/${address}/${oldest.height}/${newest.height}`;
    const request = { signal, maxSize: MAX_CHANGES_ANSWER, attempts: 1 };
    const changes = await this.daemon<AddressChange[]>(path, request).catch(() => null);
    signal?.throwIfAborted();
    const rewards = changes && new Set(changes.filter((change) => change.blockindex === 0).map(({ txid }) => txid));
    return utxos.map((utxo) => {
      const guess = utxo.coinbase || looksLikeReward(utxo.height, utxo.vout, BigInt(utxo.value));
      return { ...utxo, coinbase: rewards?.has(utxo.txid) ?? guess };
    });
  }

  // FluxNodes

  /**
   * The registry as of the newest block we know. It is loaded once; afterwards it follows the chain and is
   * replaced in the background every few minutes.
   */
  private async currentRegistry(signal?: AbortSignal): Promise<NodeRegistry> {
    const age = Date.now() - this.registryLoaded;
    const loading = () => this.memo.get("registry", 30 * SECOND, (s) => this.loadRegistry(s), signal);
    let registry = this.registry ?? (await loading());
    if (age > REGISTRY_TTL && registry === this.registry) {
      const behind = (this.head?.row.height ?? 0) - registry.height;
      if (behind > REGISTRY_CATCH_UP) registry = await loading();
      else loading().catch(() => {});
    }
    return registry;
  }

  private async loadRegistry(signal: AbortSignal): Promise<NodeRegistry> {
    const request = { signal, timeout: 30 * SECOND };
    let rows: NodeRow[];
    try {
      rows = await this.daemon<NodeRow[]>("/viewdeterministicfluxnodelist", request);
    } catch (error) {
      if (signal.aborted) throw error;
      rows = (await this.insight<{ fluxNodes: NodeRow[] }>("/status?q=getFluxNodes", request)).fluxNodes;
    }
    const entries = rows.map(mapNode).filter((node): node is NodeEntry => node !== null);
    if (entries.length === 0) throw new SourceError("invalid", "The FluxNode list is empty.");
    const registry = new NodeRegistry(entries, this.registry ?? undefined);
    this.registry = registry;
    this.registryLoaded = Date.now();
    return registry;
  }

  /** The registry if it can be had within a moment. Blocks are worth showing without it. */
  private async registrySoon(signal?: AbortSignal): Promise<NodeRegistry | null> {
    if (this.registry) return this.currentRegistry(signal).catch(() => this.registry);
    const patience = new AbortController();
    const wait = pause(REGISTRY_GRACE, patience.signal).then(
      () => null,
      () => null,
    );
    // Without the caller's signal, so giving up here does not cancel the download.
    const registry = this.currentRegistry().catch(() => null);
    try {
      return await Promise.race([registry, wait]);
    } finally {
      patience.abort();
    }
  }

  /** Brings the registry up to `target`, one block at a time. */
  private follow(target: Loaded, signal: AbortSignal): Promise<void> {
    this.following = this.following
      .then(async () => {
        const registry = this.registry;
        if (!registry || registry.covers(target.block.height, target.block.hash)) return;
        const path = [target];
        while (path[0]!.block.height > registry.height + 1 && path.length < REGISTRY_CATCH_UP) {
          path.unshift(await this.load(path[0]!.block.previousHash!, signal));
        }
        for (const { raw, block } of path) registry.apply(raw, block.payouts);
      })
      .catch(() => {});
    return this.following;
  }

  /** A list can be some blocks old when it arrives. This brings it up to the newest block known. */
  private async caughtUp(registry: NodeRegistry, signal?: AbortSignal): Promise<NodeRegistry> {
    const head = this.head?.row;
    if (!head || head.height <= registry.height || head.height - registry.height > REGISTRY_CATCH_UP) return registry;
    const newest = await this.load(head.hash, signal).catch(() => null);
    signal?.throwIfAborted();
    if (newest) await this.follow(newest, new AbortController().signal);
    return this.registry ?? registry;
  }

  async nodes(signal?: AbortSignal): Promise<Registry> {
    return (await this.caughtUp(await this.currentRegistry(signal), signal)).list();
  }

  async nodeHistory(): Promise<NodeHistory> {
    throw new SourceError("unsupported", NOT_INDEXED);
  }

  async producerStats(): Promise<ProducerStat[]> {
    throw new SourceError("unsupported", NOT_INDEXED);
  }

  // Network

  private supplyAt(height: Height, pools: { sprout: bigint; sapling: bigint }): Supply {
    const counted = SUPPLY_COUNT.transparent + SUPPLY_COUNT.sprout + SUPPLY_COUNT.sapling;
    const minted =
      height >= SUPPLY_COUNT.height
        ? mintedBetween(SUPPLY_COUNT.height, height)
        : -mintedBetween(height, SUPPLY_COUNT.height);
    return {
      transparent: (counted + minted - pools.sprout - pools.sapling).toString(),
      sprout: pools.sprout.toString(),
      sapling: pools.sapling.toString(),
    };
  }

  private chainInfo(signal?: AbortSignal) {
    return this.memo.get(
      "chain",
      10 * MINUTE,
      async (s) => {
        const info = await this.daemon<ChainInfo>("/getblockchaininfo", { signal: s });
        const pool = (id: string) => BigInt(info.valuePools.find((p) => p.id === id)?.chainValueZat ?? 0);
        return { headers: info.headers, sprout: pool("sprout"), sapling: pool("sapling") };
      },
      signal,
    );
  }

  async status(signal?: AbortSignal): Promise<Status> {
    const [tip, chain, version, nodes] = await Promise.all([
      this.tip(signal),
      this.chainInfo(signal),
      this.memo.get(
        "version",
        60 * MINUTE,
        (s) => this.insight<{ info: { version: number } }>("/status?q=getInfo", { signal: s }),
        signal,
      ),
      this.nodeOverview(signal),
    ]);
    return {
      network: "main",
      height: tip.height,
      hash: tip.hash,
      time: tip.time,
      headers: Math.max(tip.height, chain.headers),
      synced: Date.now() / SECOND - tip.time < 20 * 60,
      supply: this.supplyAt(tip.height, chain),
      ...nodes,
      version: `fluxd ${daemonVersion(version.info.version)}`,
    };
  }

  /**
   * Tier sizes and the next nodes to be paid. Every block changes who is next, and the gateway keeps its answer
   * to that question for half a minute, so only the node list that follows the chain can tell. A page that shows
   * nodes has asked for it by now. For the others the sizes are enough, and that part stays empty.
   */
  private async nodeOverview(signal?: AbortSignal): Promise<Pick<Status, "nodes" | "nextPayees">> {
    await this.tip(signal);
    if (this.registry || this.memo.isLoading("registry")) {
      const registry = await this.registrySoon(signal);
      if (registry) {
        const { counts, nextPayees } = await this.caughtUp(registry, signal);
        return { nodes: counts, nextPayees };
      }
    }
    const count = await this.memo.get(
      "count",
      30 * SECOND,
      (s) => this.daemon<NodeCount>("/getfluxnodecount", { signal: s }),
      signal,
    );
    const nodes = {
      cumulus: count["cumulus-enabled"],
      nimbus: count["nimbus-enabled"],
      stratus: count["stratus-enabled"],
    };
    return { nodes, nextPayees: {} };
  }

  // Statistics

  private richEntries(signal?: AbortSignal): Promise<RichEntry[]> {
    return this.memo.get(
      "rich",
      30 * MINUTE,
      async (s) =>
        mapRichList(await this.insight<InsightRichRow[]>("/statistics/richest-addresses-list", { signal: s })),
      signal,
    );
  }

  async richList(query: PageQuery, signal?: AbortSignal): Promise<Page<RichEntry>> {
    return pageOf(await this.richEntries(signal), query, 100);
  }

  distribution(signal?: AbortSignal): Promise<Distribution> {
    return this.memo.get(
      "distribution",
      30 * MINUTE,
      async (s) => {
        const [intervals, rich] = await Promise.all([
          this.insight<InsightInterval[]>("/statistics/balance-intervals", { signal: s }),
          this.richEntries(s),
        ]);
        return mapDistribution(intervals, rich);
      },
      signal,
    );
  }

  async dailyStats(range: { from: string; to: string }, signal?: AbortSignal): Promise<DayStats[]> {
    const age = Math.ceil((Date.now() - Date.parse(`${range.from}T00:00:00Z`)) / (24 * 60 * MINUTE));
    // One day more than asked: what was minted on the first day is the difference to the day before.
    const days = STATS_RANGES.find((n) => n > age + 1) ?? STATS_RANGES.at(-1)!;
    const series = <T>(type: string) =>
      this.memo.get(
        `daily:${type}:${days}`,
        10 * MINUTE,
        (s) => this.insight<T[]>(`/statistics/${type}?days=${days}`, { signal: s, timeout: 30 * SECOND }),
        signal,
      );
    const recent = Date.parse(`${range.to}T00:00:00Z`) > Date.now() - NODE_HISTORY_DAYS * 24 * 60 * MINUTE;
    const [transactions, supply, outputs, nodes, chain] = await Promise.all([
      series<InsightDays["transactions"][number]>("transactions"),
      series<InsightDays["supply"][number]>("supply"),
      series<InsightDays["outputs"][number]>("outputs"),
      recent ? this.nodeCounts(signal).catch(() => new Map<string, TierCounts>()) : new Map<string, TierCounts>(),
      this.chainInfo(signal),
    ]);
    signal?.throwIfAborted();
    const pools = (date: string) => ({
      sapling: chain.sapling,
      sprout: date < SPROUT_BEFORE.date ? SPROUT_BEFORE.value : chain.sprout,
    });
    return mapDays({ transactions, supply, outputs, nodes, pools }, range);
  }

  /** Nodes per tier on each of the last thirty days. The service samples every quarter of an hour. */
  private nodeCounts(signal?: AbortSignal): Promise<Map<string, TierCounts>> {
    return this.memo.get(
      "node-counts",
      15 * MINUTE,
      async (s) => {
        const { body } = await this.stats.get("/fluxhistorystats", { signal: s });
        const answer = parseJson(body, this.stats.name) as { data?: Record<string, TierCounts> };
        const samples = Object.entries(answer.data ?? {}).map(([ms, counts]) => ({
          day: dayOf(Number(ms) / SECOND),
          counts,
        }));
        const days = new Map<string, TierCounts>();
        for (const [day, group] of Map.groupBy(samples, (sample) => sample.day)) {
          // Single samples can be far off while the service collects, so take the median.
          const median = (tier: Tier) =>
            group.map(({ counts }) => counts[tier]).sort((x, y) => x - y)[Math.floor(group.length / 2)]!;
          days.set(day, { cumulus: median("cumulus"), nimbus: median("nimbus"), stratus: median("stratus") });
        }
        return days;
      },
      signal,
    );
  }

  // Search

  async search(query: string, signal?: AbortSignal): Promise<SearchHit[]> {
    const asked = readQuery(query);
    switch (asked.type) {
      case "height": {
        const tip = await this.tip(signal);
        return asked.height <= tip.height ? [{ type: "block", id: String(asked.height) }] : [];
      }
      case "address":
        return [{ type: "address", id: asked.address }];
      case "id": {
        const found = (load: Promise<unknown>) =>
          load.then(
            () => true,
            (error) => {
              if (isMissing(error)) return false;
              throw error;
            },
          );
        const { id } = asked;
        const [block, tx] = await Promise.all([found(this.load(id, signal)), found(this.tx(id, signal))]);
        if (block) return [{ type: "block", id }];
        return tx ? [{ type: "tx", id }, ...findNodes((await this.nodes(signal)).nodes, id)] : [];
      }
      case "node":
        return findNodes((await this.nodes(signal)).nodes, asked.needle);
      case "nothing":
        return [];
    }
  }

  // Live

  private async liveBlock(id: Hash | Height, signal: AbortSignal): Promise<FeedBlock> {
    const loaded = typeof id === "number" ? await this.loadAt(id, signal) : await this.load(id, signal);
    this.sawHead(loaded.block);
    await this.registrySoon(signal);
    await this.follow(loaded, signal);
    const { registry } = this;
    const describe = (refs: NodeRef[]) => (registry ? refs.map((ref) => registry.describe(ref)) : refs);
    return {
      previousHash: loaded.block.previousHash,
      event: {
        type: "block",
        block: summaryOf(registry ? registry.annotate(loaded.block) : loaded.block),
        confirms: describe(nodesIn(loaded.block, "confirm")),
        starts: describe(nodesIn(loaded.block, "start")),
      },
    };
  }

  subscribe(listener: (event: LiveEvent) => void): () => void {
    return this.feed.subscribe(listener);
  }
}
