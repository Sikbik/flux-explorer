/**
 * fluxd-rattle's explorer API (docs/API.md in its repository). The contract mirrors it field for field, so
 * this source checks the shape of each answer and passes it through.
 *
 * Transactions, addresses and statistics need the daemon's optional index. While it builds the index, or runs
 * without one, those endpoints answer 503 "index_building" or 501 "index_disabled": here "unavailable" (try
 * again) and "unsupported". The status says how it stands, and `capabilities` follows it.
 */
import {
  type AddressGraph,
  type AddressSummary,
  type AddressTx,
  type BalanceHistory,
  type BalancePoint,
  type Block,
  type BlockSummary,
  type BlockTx,
  type Capabilities,
  type ChainSource,
  type Counterparties,
  type CounterpartiesOf,
  type Counterparty,
  type CounterpartyQuery,
  type DayStats,
  type Distribution,
  type FluxNodeOp,
  type GraphEdge,
  type GraphNode,
  type GraphQuery,
  type Hash,
  type Height,
  type HistoryQuery,
  type LiveEvent,
  type MonthSum,
  type NodeEntry,
  type NodeHistory,
  type NodeRef,
  type Page,
  type PageQuery,
  type PairHistory,
  type PairTx,
  type Payout,
  type ProducerStat,
  type Registry,
  type RichEntry,
  type SearchHit,
  type SeenAt,
  type ShieldedPart,
  SourceError,
  type Status,
  type Supply,
  TIERS,
  type Transaction,
  TX_KINDS,
  type TxInput,
  type TxOutput,
  type Utxo,
} from "@/data/contract";
import * as is from "../net/check";
import { type BlockEvent, type FeedBlock, LiveFeed, type PushSink } from "../net/feed";
import { HttpClient, parseJson } from "../net/http";
import { Memo } from "../net/memo";
import { pause } from "../net/time";
import { capabilitiesOf, LABELS } from "./profiles";
import { nodesIn, summaryOf } from "./summary";

export const RATTLE_BASE = "/api/v1";

// Shapes

const tier = is.oneOf(...TIERS);
const tierOrNull = is.nullable(tier);
const textOrNull = is.nullable(is.text);
const countOrNull = is.nullable(is.count);
/**
 * A node that never said where it is has no IP: null in the daemon, "" in older builds. Only the list of
 * nodes keeps it as "", as the contract has it there.
 */
const ipOrNull = is.nullable(is.blankAsNull(is.text));
const kind = is.oneOf(...TX_KINDS);

const nodeRef = is.shape<NodeRef>({
  collateral: is.text,
  tier: tierOrNull,
  ip: ipOrNull,
  address: textOrNull,
});

const payout = is.shape<Payout>({
  role: is.oneOf("cumulus", "nimbus", "stratus", "dev", "fund", "miner"),
  address: textOrNull,
  value: is.amount,
  node: is.optional(nodeRef),
});

const supply = is.shape<Supply>({
  transparent: is.nullable(is.amount),
  sprout: is.amount,
  sapling: is.amount,
});

const tierCounts = is.shape<Status["nodes"]>({ cumulus: is.count, nimbus: is.count, stratus: is.count });

const kindCounts = is.shape<BlockSummary["kinds"]>({
  coinbase: is.count,
  transfer: is.count,
  confirm: is.count,
  start: is.count,
  shielded: is.count,
  app: is.count,
});

const statusShape = is.shape<Status>({
  network: is.oneOf("main", "test"),
  height: is.count,
  hash: is.hash,
  time: is.count,
  headers: is.count,
  synced: is.flag,
  supply,
  nodes: tierCounts,
  nextPayees: is.shape<Status["nextPayees"]>({
    cumulus: is.optional(nodeRef),
    nimbus: is.optional(nodeRef),
    stratus: is.optional(nodeRef),
  }),
  version: is.text,
  index: is.optional(is.shape<NonNullable<Status["index"]>>({ height: is.count, ready: is.flag })),
});

const summaryFields = {
  height: is.count,
  hash: is.hash,
  time: is.count,
  size: is.count,
  type: is.oneOf("pow", "pon"),
  txCount: is.count,
  kinds: kindCounts,
  transferred: is.amount,
  fees: is.nullable(is.amount),
  reward: is.amount,
  producer: is.nullable(nodeRef),
  payouts: is.list(payout),
};

const summaryShape = is.shape<BlockSummary>(summaryFields);

const blockShape = is.shape<Block>({
  ...summaryFields,
  version: is.number,
  previousHash: is.nullable(is.hash),
  nextHash: is.nullable(is.hash),
  merkleRoot: is.hash,
  saplingRoot: is.nullable(is.hash),
  bits: is.text,
  confirmations: is.number,
  signature: textOrNull,
  producerPubKey: textOrNull,
  header: textOrNull,
  txs: is.list(
    is.shape<BlockTx>({
      txid: is.hash,
      kind,
      value: is.amount,
      inputs: is.count,
      outputs: is.count,
      node: is.optional(nodeRef),
    }),
  ),
});

const txFields = is.shape<Transaction>({
  txid: is.hash,
  version: is.number,
  kind,
  block: is.nullable(is.shape<NonNullable<Transaction["block"]>>({ height: is.count, hash: is.hash, time: is.count })),
  confirmations: is.number,
  size: countOrNull,
  inputs: is.list(
    is.shape<TxInput>({
      coinbase: is.optional(is.text),
      txid: is.optional(is.hash),
      vout: is.optional(is.count),
      address: textOrNull,
      value: is.nullable(is.amount),
    }),
  ),
  outputs: is.list(
    is.shape<TxOutput>({
      n: is.count,
      value: is.amount,
      address: textOrNull,
      type: is.oneOf("p2pkh", "p2sh", "p2pk", "opreturn", "nonstandard"),
      data: is.optional(is.text),
      spentBy: is.optional(
        is.nullable(is.shape<NonNullable<TxOutput["spentBy"]>>({ txid: is.hash, height: is.count })),
      ),
    }),
  ),
  shielded: is.nullable(
    is.shape<ShieldedPart>({
      saplingBalance: is.amount,
      saplingSpends: is.count,
      saplingOutputs: is.count,
      joinSplits: is.count,
      sproutIn: is.amount,
      sproutOut: is.amount,
    }),
  ),
  fluxnode: is.nullable(
    is.shape<FluxNodeOp>({
      type: is.oneOf("start", "confirm"),
      collateral: is.text,
      ip: ipOrNull,
      tier: tierOrNull,
      updateType: is.nullable(is.oneOf("initial", "update")),
      signTime: countOrNull,
      benchmarkTime: countOrNull,
    }),
  ),
  fee: is.nullable(is.amount),
});

/** The daemon names no fee where none can be paid. Here that is a fee of 0, and null means that nobody knows it. */
const txShape: is.Check = (value, path) => {
  const tx = txFields(value, path) as Transaction;
  if (tx.fee === null && (tx.kind === "coinbase" || tx.fluxnode)) tx.fee = "0";
  return tx;
};

const seenAt = is.shape<SeenAt>({ height: is.count, time: is.count });

const addressShape = is.shape<AddressSummary>({
  address: is.text,
  balance: is.amount,
  received: is.amount,
  sent: is.amount,
  txCount: is.count,
  utxoCount: countOrNull,
  firstSeen: is.nullable(seenAt),
  lastSeen: is.nullable(seenAt),
  rank: countOrNull,
});

const addressTx = {
  txid: is.hash,
  height: countOrNull,
  time: is.count,
  kind,
  delta: is.amount,
  counterparties: is.list(is.text),
};
const addressTxShape = is.shape<AddressTx>(addressTx);

const pairHistoryShape = is.shape<PairHistory>({
  received: is.amount,
  sent: is.amount,
  txCount: is.count,
  firstSeen: is.nullable(seenAt),
  lastSeen: is.nullable(seenAt),
  items: is.list(is.shape<PairTx>({ ...addressTx, received: is.amount, sent: is.amount })),
  next: textOrNull,
});

const counterparties = {
  txs: is.count,
  complete: is.flag,
  total: is.count,
  items: is.list(
    is.shape<Counterparty>({
      address: is.text,
      received: is.amount,
      sent: is.amount,
      txCount: is.count,
      firstSeen: seenAt,
      lastSeen: seenAt,
    }),
  ),
  next: is.optional(textOrNull),
};
const counterpartiesShape = is.shape<Counterparties>(counterparties);
const manyCounterpartiesShape = is.list(is.shape<CounterpartiesOf>({ address: is.text, ...counterparties }));

const graphShape = is.shape<AddressGraph>({
  nodes: is.list(
    is.shape<GraphNode>({
      address: is.text,
      hop: is.count,
      balance: is.amount,
      txCount: is.count,
      counterparties: is.count,
      expanded: is.flag,
    }),
  ),
  edges: is.list(
    is.shape<GraphEdge>({
      from: is.text,
      to: is.text,
      value: is.amount,
      txCount: is.count,
      firstSeen: seenAt,
      lastSeen: seenAt,
      months: is.optional(is.list(is.shape<MonthSum>({ month: is.text, value: is.amount, txCount: is.count }))),
    }),
  ),
  complete: is.flag,
});

const balanceShape = is.shape<BalanceHistory>({
  complete: is.flag,
  items: is.list(is.shape<BalancePoint>({ height: is.count, time: is.count, balance: is.amount })),
});

const utxoShape = is.shape<Utxo>({
  txid: is.hash,
  vout: is.count,
  value: is.amount,
  height: is.count,
  coinbase: is.flag,
});

const registryShape = is.shape<Registry>({
  height: is.count,
  nodes: is.list(
    is.shape<NodeEntry>({
      collateral: is.text,
      tier,
      ip: is.nullAsBlank(is.text),
      address: textOrNull,
      pubkey: is.text,
      amount: is.amount,
      added: is.count,
      confirmed: is.count,
      lastConfirmed: is.count,
      lastPaid: is.count,
      rank: is.count,
    }),
  ),
});

const historyShape = is.shape<NodeHistory>({
  collateral: is.text,
  tier: tierOrNull,
  ip: ipOrNull,
  address: textOrNull,
  pubkey: textOrNull,
  amount: is.nullable(is.amount),
  added: countOrNull,
  confirmed: countOrNull,
  lastConfirmed: countOrNull,
  lastPaid: countOrNull,
  rank: countOrNull,
  left: countOrNull,
  producedBlocks: is.list(is.count),
  payouts: is.list(is.shape<NodeHistory["payouts"][number]>({ height: is.count, time: is.count, value: is.amount })),
});

const richShape = is.shape<RichEntry>({
  rank: is.count,
  address: is.text,
  balance: is.amount,
  txCount: countOrNull,
});

const distributionShape = is.shape<Distribution>({
  addresses: is.count,
  buckets: is.list(
    is.shape<Distribution["buckets"][number]>({
      min: is.amount,
      max: is.nullable(is.amount),
      count: is.count,
      total: is.amount,
    }),
  ),
  top: is.list(is.shape<Distribution["top"][number]>({ n: is.count, total: is.amount })),
});

const dayShape = is.shape<DayStats>({
  date: is.text,
  blocks: is.count,
  missedSlots: countOrNull,
  txs: is.shape<DayStats["txs"]>({
    total: is.count,
    coinbase: is.optional(is.count),
    transfer: is.optional(is.count),
    confirm: is.optional(is.count),
    start: is.optional(is.count),
    shielded: is.optional(is.count),
    app: is.optional(is.count),
  }),
  transferred: is.nullable(is.amount),
  fees: is.nullable(is.amount),
  minted: is.nullable(is.amount),
  supply: is.nullable(supply),
  activeAddresses: countOrNull,
  newAddresses: countOrNull,
  nodes: is.nullable(tierCounts),
});

const producerShape = is.shape<ProducerStat>({
  collateral: is.text,
  tier: tierOrNull,
  address: textOrNull,
  ip: ipOrNull,
  blocks: is.count,
});

const hitShape = is.shape<SearchHit>({ type: is.oneOf("block", "tx", "address", "node"), id: is.text });

const blockEventShape = is.shape<Omit<BlockEvent, "type">>({
  block: summaryShape,
  confirms: is.list(nodeRef),
  starts: is.list(nodeRef),
});

const reorgShape = is.shape<{ from: Height; to: Height }>({ from: is.count, to: is.count });

const pageShape = (item: is.Check) =>
  is.shape<Page<unknown>>({ items: is.list(item), next: textOrNull, total: is.optional(is.count) });

// Source

export interface RattleOptions {
  /** where the API lives, without a trailing slash */
  base?: string;
  /** whether the index is known to be complete, until the first status says so */
  indexed?: boolean;
  fetch?: typeof fetch;
  eventSource?: (url: string) => EventSource;
}

const NAME = LABELS.rattle;
/** Answers are kept as long as they are used, and only shown again after asking whether they still hold. */
const KEEP = 24 * 60 * 60_000;
/** How often to ask for a status that is not older than the newest block, and how much longer to wait each time. */
const STATUS_TRIES = 5;
const STATUS_PAUSE = 250;

interface Version {
  etag: string;
  value: unknown;
}

export const hasIndex = (status: Pick<Status, "index">): boolean => status.index?.ready === true;

/** A path with those parameters that are given. */
function withQuery(path: string, query: Record<string, string | number | null | undefined>): string {
  const given = Object.entries(query).filter(([, value]) => value !== undefined && value !== null && value !== "");
  return given.length > 0
    ? `${path}?${new URLSearchParams(given.map(([name, value]) => [name, String(value)]))}`
    : path;
}

/** What the daemon says went wrong, in the terms the interface knows. */
export function errorOf(status: number, body: string): SourceError {
  let code: string | undefined;
  let message: string | undefined;
  try {
    const { error } = JSON.parse(body) as { error?: { code?: string; message?: string } };
    code = error?.code;
    message = error?.message;
  } catch {
    // A proxy in between may answer with a page of its own.
  }
  const options = { cause: { status, code } };
  if (code === "index_building") {
    return new SourceError("unavailable", message ?? `${NAME} is still building its explorer index.`, options);
  }
  if (code === "index_disabled" || status === 501) {
    return new SourceError("unsupported", message ?? `${NAME} runs without its explorer index.`, options);
  }
  if (status === 404) return new SourceError("notFound", message ?? "Not found.", options);
  if (status >= 400 && status < 500 && status !== 429) {
    return new SourceError("invalid", message ?? `${NAME} did not accept the request (HTTP ${status}).`, options);
  }
  return new SourceError("unavailable", message ?? `${NAME} answered with an error (HTTP ${status}).`, options);
}

export class RattleSource implements ChainSource {
  readonly id = "rattle";
  readonly label = NAME;

  private readonly http: HttpClient;
  private readonly memo = new Memo(100);
  private readonly versions = new Memo(60);
  private readonly feed: LiveFeed;
  private indexed: boolean;
  /** the highest block heard of */
  private top: Height = 0;

  constructor(options: RattleOptions = {}) {
    const base = options.base ?? RATTLE_BASE;
    this.indexed = options.indexed ?? false;
    this.http = new HttpClient({ bases: [base], name: NAME, concurrency: 6, fetch: options.fetch });
    const open = options.eventSource ?? ((url) => new EventSource(url));
    this.feed = new LiveFeed({
      connect: (sink) => connectEvents(() => open(`${base}/events`), sink),
      // Never from the cache: after an interruption the question is what happened a moment ago.
      tip: async (signal) => this.heard(await this.request<Status>("/status", statusShape, "status", signal)),
      load: (id, signal) => this.liveBlock(id, signal),
      // Whatever was read or asked for before this block may be out of date.
      moved: () => this.memo.clear(),
    });
  }

  get capabilities(): Capabilities {
    return capabilitiesOf(this.id, this.indexed);
  }

  /** Every answer has a version. When it has not changed, the one already read is used again. */
  private async request<T>(path: string, check: is.Check, what: string, signal?: AbortSignal): Promise<T> {
    const known = this.versions.peek<Version>(path);
    const { status, body, etag } = await this.http.get(path, { signal, timeout: 20_000, etag: known?.etag });
    if (status === 304 && known) return known.value as T;
    if (status !== 200) throw errorOf(status, body);
    const value = is.expectShape<T>(check, parseJson(body, NAME), `${what} from ${NAME}`);
    if (etag) this.versions.put(path, { etag, value }, KEEP);
    return value;
  }

  /** Repeated and simultaneous requests for the same thing within a second share one answer. */
  private read<T>(path: string, check: is.Check, what: string, signal?: AbortSignal): Promise<T> {
    return this.memo.get(path, 1_000, (s) => this.request<T>(path, check, what, s), signal);
  }

  private page<T>(path: string, query: HistoryQuery, item: is.Check, what: string, signal?: AbortSignal) {
    const { rewards, cursor } = query;
    const limit = query.limit && Math.min(100, query.limit);
    return this.read<Page<T>>(withQuery(path, { rewards, limit, cursor }), pageShape(item), what, signal);
  }

  /**
   * Not older than the newest block the feed delivered, since each block changes who is paid next. An answer
   * can be older when it was under way as the block came, or when one of several daemons lags behind.
   */
  async status(signal?: AbortSignal): Promise<Status> {
    for (let attempt = 0; ; attempt++) {
      if (attempt > 1) await pause(STATUS_PAUSE * (attempt - 1), signal);
      const status = this.heard(await this.read<Status>("/status", statusShape, "status", signal));
      const newest = this.feed.tip;
      // A daemon that still says so after all this has gone back, and then that is how it stands.
      if (!newest || status.height >= newest.height || attempt + 1 === STATUS_TRIES) return status;
      this.memo.drop("/status");
    }
  }

  private heard(status: Status): Status {
    this.indexed = hasIndex(status);
    this.top = Math.max(this.top, status.height);
    return status;
  }

  async blocks(query: { before?: Height; limit: number }, signal?: AbortSignal): Promise<Page<BlockSummary>> {
    const path = withQuery("/blocks", { limit: Math.min(100, query.limit), before: query.before });
    return this.read(path, pageShape(summaryShape), "block list", signal);
  }

  async block(id: Height | Hash, signal?: AbortSignal): Promise<Block> {
    const block = await this.read<Block>(`/blocks/${encodeURIComponent(id)}`, blockShape, "block", signal);
    // A copy of an older block may be some minutes old, and more blocks follow it by now.
    const confirmations = Math.max(block.confirmations, this.top - block.height + 1);
    return { ...block, confirmations };
  }

  tx(txid: Hash, signal?: AbortSignal): Promise<Transaction> {
    return this.read(`/tx/${encodeURIComponent(txid)}`, txShape, "transaction", signal);
  }

  address(address: string, signal?: AbortSignal): Promise<AddressSummary> {
    return this.read(`/address/${encodeURIComponent(address)}`, addressShape, "address", signal);
  }

  addressTxs(address: string, query: HistoryQuery, signal?: AbortSignal): Promise<Page<AddressTx>> {
    return this.page(`/address/${encodeURIComponent(address)}/txs`, query, addressTxShape, "history", signal);
  }

  addressTxsWith(address: string, other: string, query: PageQuery, signal?: AbortSignal): Promise<PairHistory> {
    const limit = query.limit && Math.min(100, query.limit);
    const { cursor } = query;
    const path = withQuery(`/address/${encodeURIComponent(address)}/txs`, { with: other, limit, cursor });
    return this.read(path, pairHistoryShape, "history", signal);
  }

  addressCounterparties(address: string, query: CounterpartyQuery, signal?: AbortSignal): Promise<Counterparties> {
    const txs = query.txs && Math.min(1_000, query.txs);
    const limit = query.limit && Math.min(100, query.limit);
    const cursor = query.cursor ?? undefined;
    const path = withQuery(`/address/${encodeURIComponent(address)}/counterparties`, { txs, limit, cursor });
    return this.read(path, counterpartiesShape, "counterparties", signal);
  }

  counterpartiesOfMany(
    addresses: readonly string[],
    query: Pick<CounterpartyQuery, "limit">,
    signal?: AbortSignal,
  ): Promise<CounterpartiesOf[]> {
    const limit = query.limit && Math.min(100, query.limit);
    const path = withQuery("/counterparties", { of: addresses.join(","), limit });
    return this.read(path, manyCounterpartiesShape, "counterparties", signal);
  }

  addressGraph(address: string, query: GraphQuery, signal?: AbortSignal): Promise<AddressGraph> {
    const hops = query.hops && Math.min(4, query.hops);
    const fanout = [query.fanout ?? []].flat().map((others) => Math.min(100, others));
    const { direction, busy } = query;
    const path = withQuery(`/address/${encodeURIComponent(address)}/graph`, {
      hops,
      fanout: fanout.join(","),
      direction,
      busy,
      months: query.months ? "on" : undefined,
    });
    return this.read(path, graphShape, "graph", signal);
  }

  addressBalance(address: string, points: number, signal?: AbortSignal): Promise<BalanceHistory> {
    const path = withQuery(`/address/${encodeURIComponent(address)}/balance`, {
      points: Math.min(500, Math.max(1, Math.floor(points))),
    });
    return this.read(path, balanceShape, "balance history", signal);
  }

  addressUtxos(address: string, query: PageQuery, signal?: AbortSignal): Promise<Page<Utxo>> {
    return this.page(`/address/${encodeURIComponent(address)}/utxos`, query, utxoShape, "unspent outputs", signal);
  }

  nodes(signal?: AbortSignal): Promise<Registry> {
    return this.read("/nodes", registryShape, "FluxNode list", signal);
  }

  nodeHistory(collateral: string, signal?: AbortSignal): Promise<NodeHistory> {
    return this.read(`/nodes/${encodeURIComponent(collateral)}`, historyShape, "FluxNode history", signal);
  }

  richList(query: PageQuery, signal?: AbortSignal): Promise<Page<RichEntry>> {
    return this.page("/richlist", query, richShape, "rich list", signal);
  }

  distribution(signal?: AbortSignal): Promise<Distribution> {
    return this.read("/distribution", distributionShape, "distribution", signal);
  }

  dailyStats(range: { from: string; to: string }, signal?: AbortSignal): Promise<DayStats[]> {
    return this.read(`/stats/daily?${new URLSearchParams(range)}`, is.list(dayShape), "daily statistics", signal);
  }

  producerStats(blocks: number, signal?: AbortSignal): Promise<ProducerStat[]> {
    return this.read(`/stats/producers?blocks=${blocks}`, is.list(producerShape), "producer statistics", signal);
  }

  search(query: string, signal?: AbortSignal): Promise<SearchHit[]> {
    return this.read(`/search?${new URLSearchParams({ q: query })}`, is.list(hitShape), "search results", signal);
  }

  /** A block the event stream did not deliver, rebuilt from its page. */
  private async liveBlock(id: Hash | Height, signal: AbortSignal): Promise<FeedBlock> {
    const block = await this.block(id, signal);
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

/** The event stream. After an error it is closed and the feed opens a new one, polling in the meantime. */
function connectEvents(open: () => EventSource, sink: PushSink): () => void {
  let stream: EventSource;
  try {
    stream = open();
  } catch {
    sink.close();
    return () => {};
  }
  const receive = <T>(type: string, check: is.Check, handle: (value: T) => void) => {
    stream.addEventListener(type, (message) => {
      try {
        const data = parseJson((message as MessageEvent<string>).data, NAME);
        handle(is.expectShape<T>(check, data, `${type} event from ${NAME}`));
      } catch (error) {
        // The daemon and this app disagree about the format. Polling would hide it, so say it loudly.
        console.error(error);
      }
    });
  };
  stream.onopen = () => sink.open();
  stream.onerror = () => {
    stream.close();
    sink.close();
  };
  receive<Omit<BlockEvent, "type">>("block", blockEventShape, (event) =>
    sink.block(event.block.hash, { previousHash: null, event: { type: "block", ...event } }),
  );
  receive<{ from: Height; to: Height }>("reorg", reorgShape, ({ from, to }) => sink.reorg(from, to));
  return () => stream.close();
}
