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
import { parsePonHeader, verifySignature } from "@/chain/verify";
import {
  type AddressSummary,
  type AddressTx,
  type Block,
  type BlockSummary,
  type ChainSource,
  type DayStats,
  type Distribution,
  type Hash,
  type Height,
  type LiveEvent,
  type NodeEntry,
  type NodeHistory,
  type NodeRef,
  type Page,
  type PageQuery,
  type ProducerStat,
  type Registry,
  type RichEntry,
  type SearchHit,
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
import { mapBlock } from "./public/blocks";
import {
  type ChainInfo,
  mapNode,
  type NodeCount,
  type NodeRow,
  parseOutpoint,
  unwrap,
  type WinnerRow,
} from "./public/fluxos";
import {
  daemonVersion,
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
  mapUtxo,
  tierFromName,
} from "./public/insight";
import { type DecodedBlock, decodeBlock } from "./public/rawblock";
import { NodeRegistry } from "./public/registry";
import { connectBlocks } from "./public/socket";
import { nodesIn, summaryOf } from "./summary";

/** The explorer and its mirrors: same software, same chain. */
const EXPLORERS = ["explorer.runonflux.io", "explorer2.runonflux.io", "explorer.flux.zelcore.io"] as const;
const GATEWAY = "https://api.runonflux.io/daemon";
const STATS = "https://stats.runonflux.io";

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
const RANKED_FROM = 20_000;
/** About 40,000 unspent outputs. */
const MAX_UTXO_ANSWER = 12_000_000;
/** Lengths of the daily series the explorer offers; "all" also stops after two years. */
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

const dayOf = (seconds: number) => new Date(seconds * SECOND).toISOString().slice(0, 10);
const isMissing = (error: unknown) => error instanceof SourceError && error.kind === "notFound";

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
  /** hashes of blocks known to be on the main chain */
  private readonly hashes = new Map<Height, Hash>();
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
    if (this.head && height < this.head.row.height && this.hashes.get(height) === hash) return;
    this.head = { row: { height, hash, time }, seen: Date.now() };
    this.hashes.set(height, hash);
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
    const known = this.hashes.get(height);
    if (known) return known;
    try {
      const { blockHash } = await this.insight<{ blockHash: Hash }>(`/block-index/${height}`, { signal });
      return blockHash;
    } catch (error) {
      // "Block height out of range" is a plain HTTP 400.
      if (error instanceof SourceError && error.kind === "invalid") {
        throw new SourceError("notFound", `There is no block ${height} yet.`, { cause: error });
      }
      throw error;
    }
  }

  private async loadAt(height: Height, signal?: AbortSignal): Promise<Loaded> {
    const known = this.hashes.get(height);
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
          this.hashes.set(height, loaded.block.hash);
          return loaded;
        },
        signal,
      );
    }
    const loaded = await this.load(await this.hashAt(height, signal), signal);
    this.hashes.set(height, loaded.block.hash);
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
      const next = this.blockCache.peek<Loaded>(this.hashes.get(before) ?? "");
      const missing = Array.from({ length: limit }, (_, i) => top - i).some((h) => h > 0 && !this.hashes.has(h));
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

    for (const { block } of chain) this.hashes.set(block.height, block.hash);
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
      20 * SECOND,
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
    // The dev fund receives a payment in every block; summing over a million of them takes the explorer a while.
    const heavy = address === DEV_FUND_ADDRESS;
    const info = await this.memo.get(
      `address:${address}`,
      heavy ? 10 * MINUTE : 20 * SECOND,
      (s) =>
        this.insight<InsightAddress>(`/addr/${address}?noTxList=1`, { signal: s, timeout: 40 * SECOND, attempts: 2 }),
      signal,
    );
    const total = info.txApperances;
    const [newest, oldest, rank] = await Promise.all([
      total > 0 ? this.addressTxs(address, { limit: 1 }, signal).then((page) => page.items[0]) : undefined,
      total > 0 && !heavy ? this.addressRange(address, total - 1, total, signal).then((r) => r.items[0]) : undefined,
      this.rankOf(address, info.balance, signal),
    ]).catch((error): [undefined, undefined, null] => {
      if (signal?.aborted) throw error;
      return [undefined, undefined, null];
    });
    const seen = (tx: AddressTx | undefined) => (tx?.height ? { height: tx.height, time: tx.time } : null);
    const balance = toZat(info.balance);
    const received = toZat(info.totalReceived);
    return {
      address,
      balance: balance.toString(),
      received: received.toString(),
      sent: (received - balance).toString(),
      txCount: total,
      utxoCount: this.memo.peek<Utxo[]>(`utxos:${address}`)?.length ?? null,
      firstSeen: seen(oldest),
      lastSeen: seen(newest),
      rank,
    };
  }

  private async rankOf(address: string, balance: number, signal?: AbortSignal): Promise<number | null> {
    if (balance < RANKED_FROM && !this.memo.peek("rich")) return null;
    const list = await this.richEntries(signal).catch(() => []);
    return list.find((entry) => entry.address === address)?.rank ?? null;
  }

  /** History entries `from` to `to` (exclusive), newest first. */
  private async addressRange(address: string, from: number, to: number, signal?: AbortSignal) {
    const page = await this.memo.get(
      `range:${address}:${from}:${to}`,
      20 * SECOND,
      (s) =>
        this.insight<{ totalItems: number; items: InsightTx[] }>(`/addrs/${address}/txs?from=${from}&to=${to}`, {
          signal: s,
          timeout: 30 * SECOND,
        }),
      signal,
    );
    return { total: page.totalItems, items: page.items.map((tx) => mapAddressTx(mapTx(tx), address)) };
  }

  async addressTxs(address: string, query: PageQuery, signal?: AbortSignal): Promise<Page<AddressTx>> {
    requireAddress(address);
    const limit = pageSize(query.limit, 25, 50);
    if (address === DEV_FUND_ADDRESS) return this.devFundTxs(readCursor(query.cursor), limit, signal);
    const [offset = 0, seenTotal] = readCursor(query.cursor);
    const { total, items } = await this.addressRange(address, offset, offset + limit, signal);
    // Transactions that arrived since the last page pushed the ones already shown down by as many places.
    const shifted = seenTotal === undefined ? 0 : Math.max(0, total - seenTotal);
    const end = offset + items.length;
    return {
      items: items.slice(shifted),
      next: end < total && items.length > 0 ? `${end}.${total}` : null,
      total,
    };
  }

  /**
   * The dev fund's history. Paging through it by offset takes the explorer about ten seconds each time,
   * while the gateway answers for a range of heights at once. Block times come from the block list.
   */
  private async devFundTxs(
    [before, beforeTime]: number[],
    limit: number,
    signal?: AbortSignal,
  ): Promise<Page<AddressTx>> {
    const tip = await this.tip(signal);
    const top = before ? before - 1 : tip.height;
    const bottom = Math.max(1, top - limit + 1);
    const start = beforeTime ?? tip.time + 1;
    const list = `/blocks?limit=${limit}&blockDate=${dayOf(start - 1)}&startTimestamp=${start}`;
    const [deltas, { blocks }] = await Promise.all([
      this.daemon<{ txid: Hash; height: Height; satoshis: number; blockindex: number }[]>(
        `/getaddressdeltas/${DEV_FUND_ADDRESS}/${bottom}/${top}`,
        { signal },
      ),
      this.insight<{ blocks: InsightBlockRow[] }>(list, { signal }),
    ]);
    const times = new Map(blocks.map((row) => [row.height, row.time]));
    // The block list stops at midnight UTC. The next page continues there.
    const covered = blocks.filter((row) => row.height <= top && row.height >= bottom);
    const lowest = covered.at(-1);
    if (!lowest) return { items: [], next: null };
    const items = new Map<Hash, AddressTx>();
    for (const row of deltas) {
      const time = times.get(row.height);
      if (time === undefined || row.height < lowest.height) continue;
      const known = items.get(row.txid);
      const delta = BigInt(known?.delta ?? 0) + BigInt(row.satoshis);
      items.set(row.txid, {
        txid: row.txid,
        height: row.height,
        time,
        kind: row.blockindex === 0 ? "coinbase" : "transfer",
        delta: delta.toString(),
        counterparties: [],
      });
    }
    return {
      items: [...items.values()].sort((a, b) => b.height - a.height),
      next: lowest.height > 1 ? `${lowest.height}.${lowest.time}` : null,
    };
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
        return rows.map(mapUtxo).sort((a, b) => b.height - a.height || a.vout - b.vout);
      },
      signal,
    );
    return pageOf(all, query, 50);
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

  async nodes(signal?: AbortSignal): Promise<Registry> {
    const registry = await this.currentRegistry(signal);
    const head = this.head?.row;
    if (head && head.height > registry.height && head.height - registry.height <= REGISTRY_CATCH_UP) {
      const newest = await this.load(head.hash, signal).catch(() => null);
      signal?.throwIfAborted();
      if (newest) await this.follow(newest, new AbortController().signal);
    }
    return registry.list();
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

  /** Tier sizes and the next nodes to be paid: from the registry once it is there, else two small requests. */
  private async nodeOverview(signal?: AbortSignal): Promise<Pick<Status, "nodes" | "nextPayees">> {
    if (this.registry) return { nodes: this.registry.counts, nextPayees: this.registry.nextPayees };
    const [count, winners] = await Promise.all([
      this.memo.get("count", 30 * SECOND, (s) => this.daemon<NodeCount>("/getfluxnodecount", { signal: s }), signal),
      this.memo.get(
        "winners",
        20 * SECOND,
        (s) => this.daemon<Record<string, WinnerRow>>("/fluxnodecurrentwinner", { signal: s }),
        signal,
      ),
    ]);
    const nextPayees: Status["nextPayees"] = {};
    for (const row of Object.values(winners)) {
      const tier = tierFromName(row.tier);
      const collateral = parseOutpoint(row.collateral);
      if (tier && collateral) nextPayees[tier] = { collateral, tier, ip: row.ip || null, address: row.payment_address };
    }
    return {
      nodes: {
        cumulus: count["cumulus-enabled"],
        nimbus: count["nimbus-enabled"],
        stratus: count["stratus-enabled"],
      },
      nextPayees,
    };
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
    const today = dayOf(Date.now() / SECOND);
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
    return mapDays({ transactions, supply, outputs, nodes, pools }, range, today);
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
