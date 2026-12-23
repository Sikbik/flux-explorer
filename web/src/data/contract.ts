/**
 * The shapes the interface works with. They mirror the web API of fluxd-rattle field for field
 * (docs/API.md in its repository), so the fluxd-rattle source passes them through and the other sources map onto them.
 *
 * Amounts are decimal strings of zatoshis (1 FLUX = 1e8 zatoshis): JSON numbers lose precision
 * above 2^53, about 90 million FLUX.
 */

export type Zat = string;
export type Hash = string;
export type Height = number;

export type Tier = "cumulus" | "nimbus" | "stratus";
export const TIERS: readonly Tier[] = ["cumulus", "nimbus", "stratus"];

/** One primary kind per transaction. `app` is a FluxOS app registration or update payment. */
export type TxKind = "coinbase" | "transfer" | "confirm" | "start" | "shielded" | "app";
export const TX_KINDS: readonly TxKind[] = ["coinbase", "transfer", "app", "shielded", "start", "confirm"];

export type TierCounts = Record<Tier, number>;
export type KindCounts = Record<TxKind, number>;

export interface NodeRef {
  /** "txid:vout" */
  collateral: string;
  tier: Tier | null;
  /** "a.b.c.d[:port]" as the chain states it */
  ip: string | null;
  /** payment address */
  address: string | null;
}

/** "fund": the one-time protocol mints of the mining era (exchange, foundation, swap pools). */
export type PayoutRole = "cumulus" | "nimbus" | "stratus" | "dev" | "fund" | "miner";

export interface Payout {
  role: PayoutRole;
  /** null when the output's script has no address */
  address: string | null;
  value: Zat;
  node?: NodeRef;
}

export interface Supply {
  /** null when the source cannot say */
  transparent: Zat | null;
  sprout: Zat;
  sapling: Zat;
}

export interface Status {
  network: "main" | "test";
  height: Height;
  hash: Hash;
  /** block time, unix seconds */
  time: number;
  headers: Height;
  synced: boolean;
  supply: Supply;
  nodes: TierCounts;
  nextPayees: Partial<Record<Tier, NodeRef>>;
  version: string;
  /** the daemon's optional explorer index */
  index?: { height: Height; ready: boolean };
}

export interface BlockSummary {
  height: Height;
  hash: Hash;
  time: number;
  size: number;
  type: "pow" | "pon";
  txCount: number;
  kinds: KindCounts;
  /** transparent outputs (change included), coinbase excluded */
  transferred: Zat;
  fees: Zat | null;
  /** coinbase total */
  reward: Zat;
  producer: NodeRef | null;
  payouts: Payout[];
}

export interface BlockTx {
  txid: Hash;
  kind: TxKind;
  value: Zat;
  inputs: number;
  outputs: number;
  /** FluxNode start and confirm transactions */
  node?: NodeRef;
}

export interface Block extends BlockSummary {
  version: number;
  previousHash: Hash | null;
  nextHash: Hash | null;
  merkleRoot: Hash;
  saplingRoot: Hash | null;
  bits: string;
  confirmations: number;
  /** proof-of-node block signature, DER hex */
  signature: string | null;
  producerPubKey: string | null;
  /** raw serialized header, hex */
  header: string | null;
  txs: BlockTx[];
}

export interface TxInput {
  coinbase?: string;
  txid?: Hash;
  vout?: number;
  address: string | null;
  value: Zat | null;
}

export type ScriptKind = "p2pkh" | "p2sh" | "p2pk" | "opreturn" | "nonstandard";

export interface TxOutput {
  n: number;
  value: Zat;
  address: string | null;
  type: ScriptKind;
  /** OP_RETURN payload, hex */
  data?: string;
  /** undefined: the source does not know */
  spentBy?: { txid: Hash; height: Height } | null;
}

export interface ShieldedPart {
  /** positive: value leaving the Sapling pool into transparent outputs */
  saplingBalance: Zat;
  saplingSpends: number;
  saplingOutputs: number;
  joinSplits: number;
  sproutIn: Zat;
  sproutOut: Zat;
}

export interface FluxNodeOp {
  type: "start" | "confirm";
  collateral: string;
  ip: string | null;
  tier: Tier | null;
  updateType: "initial" | "update" | null;
  signTime: number | null;
  benchmarkTime: number | null;
}

export interface Transaction {
  txid: Hash;
  version: number;
  kind: TxKind;
  block: { height: Height; hash: Hash; time: number } | null;
  confirmations: number;
  size: number | null;
  inputs: TxInput[];
  outputs: TxOutput[];
  shielded: ShieldedPart | null;
  fluxnode: FluxNodeOp | null;
  fee: Zat | null;
}

export interface SeenAt {
  height: Height;
  time: number;
}

export interface AddressSummary {
  address: string;
  balance: Zat;
  received: Zat;
  sent: Zat;
  txCount: number;
  utxoCount: number | null;
  firstSeen: SeenAt | null;
  lastSeen: SeenAt | null;
  rank: number | null;
}

export interface AddressTx {
  txid: Hash;
  /** null while the transaction waits for a block */
  height: Height | null;
  /** block time, or while pending when it was first seen */
  time: number;
  kind: TxKind;
  /** signed: negative when the address spent */
  delta: Zat;
  /** best effort, up to 4 */
  counterparties: string[];
}

export interface Utxo {
  txid: Hash;
  vout: number;
  value: Zat;
  height: Height;
  coinbase: boolean;
}

export interface Page<T> {
  items: T[];
  /** opaque cursor; null only at the end (a page may hold fewer items than asked) */
  next: string | null;
  total?: number;
}

export interface PageQuery {
  cursor?: string | null;
  limit?: number;
}

/** A page of the history of an address. */
export interface HistoryQuery extends PageQuery {
  /**
   * "only" keeps what new blocks paid to the address, "none" everything else. Such a page can be short or even
   * empty though there is more, so follow `next` and do not count rows. A cursor belongs to its filter.
   */
  rewards?: "only" | "none";
}

export interface CounterpartyQuery {
  /** how many of the newest transactions to look at, 1 to 1,000 (default 200); rewards do not count */
  txs?: number;
  /** how many counterparties to name, 1 to 100 (default 25) */
  limit?: number;
  /** the `next` of the page before */
  cursor?: string | null;
}

/** Somebody who shares transactions with an address. */
export interface Counterparty {
  address: string;
  /** what the address got from this one; an estimate where several paid together */
  received: Zat;
  /** what the address paid to this one, without fees */
  sent: Zat;
  /** transactions that have both */
  txCount: number;
  firstSeen: SeenAt;
  lastSeen: SeenAt;
}

/**
 * With whom an address dealt: in all of its history where the source adds that up, else in its newest
 * transactions. Rewards come from nobody and are left out.
 */
export interface Counterparties {
  /** how many transactions were looked at */
  txs: number;
  /** whether the address has no others */
  complete: boolean;
  /** how many counterparties they have; `items` can name fewer */
  total: number;
  /** those with the largest sums first */
  items: Counterparty[];
  /** the cursor of the next page; null or absent when this is the last */
  next?: string | null;
}

/** The counterparties of one address among those asked for together. */
export interface CounterpartiesOf extends Counterparties {
  address: string;
}

/** A transaction in which one of two addresses gave something to the other. */
export interface PairTx extends AddressTx {
  /** what the first of the two got from the other one in it, and what it gave to it; one of them is 0 */
  received: Zat;
  sent: Zat;
}

/** What went between two addresses: the sums over all of history, and a page of the transactions, newest first. */
export interface PairHistory {
  /** what the first of the two ever got from the other one, and gave to it */
  received: Zat;
  sent: Zat;
  /** transactions, on all pages together */
  txCount: number;
  /** null when they never dealt with each other */
  firstSeen: SeenAt | null;
  lastSeen: SeenAt | null;
  items: PairTx[];
  /** the cursor of the next page; null when this is the last */
  next: string | null;
}

export interface GraphQuery {
  /** how many steps to go, 1 to 4 (default 2) */
  hops?: number;
  /**
   * How many others each address brings along, those with the largest sums, 1 to 100 (default 10). A list has a
   * number for each step, and its last one holds for the steps after it.
   */
  fanout?: number | readonly number[];
  /** "in" follows what came in, back to where it came from, "out" what went out (default "both") */
  direction?: "in" | "out" | "both";
  /** whoever has more counterparties than this brings nobody along, except the one asked about (default 500) */
  busy?: number;
  /** also say what went along each edge in every month, which takes longer (default false) */
  months?: boolean;
}

export interface GraphNode {
  address: string;
  /** how many steps it is away; the one that was asked about has 0 */
  hop: number;
  balance: Zat;
  txCount: number;
  /** with how many others it ever dealt, in the graph or not */
  counterparties: number;
  /** it brought others along; a busy one does not, nor do those at the last step or those there was no room for */
  expanded: boolean;
}

/** What one address gave another in a month. */
export interface MonthSum {
  /** such as "2026-12", in UTC */
  month: string;
  value: Zat;
  txCount: number;
}

/** Everything one address ever gave another. */
export interface GraphEdge {
  from: string;
  to: string;
  value: Zat;
  txCount: number;
  /** of all transactions between the two, whichever way they went */
  firstSeen: SeenAt;
  lastSeen: SeenAt;
  /** The same by month, the oldest first, when asked for. Months without any are left out. */
  months?: MonthSum[];
}

/** The addresses around one of them: with whom it dealt, with whom those dealt, and so on. */
export interface AddressGraph {
  /** the nearest first */
  nodes: GraphNode[];
  /** all that ever went between any two of them, both ways, whichever way the search went */
  edges: GraphEdge[];
  /** false when there was no room for everybody's others */
  complete: boolean;
}

/** The balance of an address after one block; it holds until the next point. */
export interface BalancePoint {
  height: Height;
  time: number;
  balance: Zat;
}

export interface BalanceHistory {
  /** whether no change is left out; a long history is sampled */
  complete: boolean;
  /** oldest first; the last is the balance now */
  items: BalancePoint[];
}

export interface NodeEntry {
  collateral: string;
  tier: Tier;
  ip: string;
  /** where the node is paid; null if its script has no address */
  address: string | null;
  pubkey: string;
  amount: Zat;
  added: Height;
  confirmed: Height;
  lastConfirmed: Height;
  lastPaid: Height;
  /** position in its tier's payment queue, 0 is next */
  rank: number;
}

export interface Registry {
  height: Height;
  nodes: NodeEntry[];
}

/**
 * One node, also long after it left. A node in the list is as it is now, any other as it was in the end, and
 * its heights are those of its last stay in the list: `lastPaid` can be 0 (never) though there are payouts from
 * before. Of a node that started and was not heard of again, only the collateral is known.
 */
export interface NodeHistory {
  collateral: string;
  tier: Tier | null;
  ip: string | null;
  address: string | null;
  pubkey: string | null;
  amount: Zat | null;
  added: Height | null;
  confirmed: Height | null;
  lastConfirmed: Height | null;
  lastPaid: Height | null;
  /** null when the node is not in the list */
  rank: number | null;
  /** when it left the list, null while it is there */
  left: Height | null;
  /** oldest first, like the payouts */
  producedBlocks: Height[];
  payouts: { height: Height; time: number; value: Zat }[];
}

export interface RichEntry {
  rank: number;
  address: string;
  balance: Zat;
  txCount: number | null;
}

export interface Distribution {
  addresses: number;
  buckets: { min: Zat; max: Zat | null; count: number; total: Zat }[];
  top: { n: number; total: Zat }[];
}

export interface DayStats {
  /** YYYY-MM-DD, UTC */
  date: string;
  blocks: number;
  /** empty 30 s slots, proof-of-node only; null when unknown */
  missedSlots: number | null;
  txs: Partial<KindCounts> & { total: number };
  transferred: Zat | null;
  fees: Zat | null;
  minted: Zat | null;
  supply: Supply | null;
  activeAddresses: number | null;
  newAddresses: number | null;
  nodes: TierCounts | null;
}

export interface ProducerStat {
  collateral: string;
  tier: Tier | null;
  address: string | null;
  ip: string | null;
  blocks: number;
}

export interface SearchHit {
  type: "block" | "tx" | "address" | "node";
  id: string;
}

export type LiveEvent =
  | { type: "block"; block: BlockSummary; confirms: NodeRef[]; starts: NodeRef[] }
  | { type: "reorg"; from: Height; to: Height }
  | { type: "connection"; state: "connecting" | "live" | "polling" | "offline" };

export interface Capabilities {
  /** full balance distribution */
  distribution: boolean;
  richList: boolean;
  /** daily history rows */
  dailyStats: boolean;
  /** blocks produced and payouts per node */
  nodeHistory: boolean;
  producerStats: boolean;
  /** with whom an address dealt, and how much */
  counterparties: boolean;
  /** the addresses around one of them, several steps in one answer */
  graph: boolean;
  /** the transactions between two addresses */
  pairHistory: boolean;
  /** what an address held over time */
  balanceHistory: boolean;
  /** outputs know whether they are spent */
  spentInfo: boolean;
  /** raw headers for in-browser verification */
  headers: boolean;
  search: boolean;
}

export type SourceId = "rattle" | "public" | "demo";

export interface ChainSource {
  readonly id: SourceId;
  /** shown in the interface, e.g. "fluxd-rattle" or "Simulation" */
  readonly label: string;
  readonly capabilities: Capabilities;

  status(signal?: AbortSignal): Promise<Status>;
  blocks(query: { before?: Height; limit: number }, signal?: AbortSignal): Promise<Page<BlockSummary>>;
  block(id: Height | Hash, signal?: AbortSignal): Promise<Block>;
  tx(txid: Hash, signal?: AbortSignal): Promise<Transaction>;
  address(address: string, signal?: AbortSignal): Promise<AddressSummary>;
  addressTxs(address: string, query: HistoryQuery, signal?: AbortSignal): Promise<Page<AddressTx>>;
  addressTxsWith(address: string, other: string, query: PageQuery, signal?: AbortSignal): Promise<PairHistory>;
  addressCounterparties(address: string, query: CounterpartyQuery, signal?: AbortSignal): Promise<Counterparties>;
  /**
   * The first page of the counterparties of up to 200 addresses in one answer, in the order asked. Where a
   * source lacks it or it fails, they are asked for one at a time.
   */
  counterpartiesOfMany?(
    addresses: readonly string[],
    query: Pick<CounterpartyQuery, "limit">,
    signal?: AbortSignal,
  ): Promise<CounterpartiesOf[]>;
  addressGraph(address: string, query: GraphQuery, signal?: AbortSignal): Promise<AddressGraph>;
  addressBalance(address: string, points: number, signal?: AbortSignal): Promise<BalanceHistory>;
  addressUtxos(address: string, query: PageQuery, signal?: AbortSignal): Promise<Page<Utxo>>;
  nodes(signal?: AbortSignal): Promise<Registry>;
  nodeHistory(collateral: string, signal?: AbortSignal): Promise<NodeHistory>;
  richList(query: PageQuery, signal?: AbortSignal): Promise<Page<RichEntry>>;
  distribution(signal?: AbortSignal): Promise<Distribution>;
  dailyStats(range: { from: string; to: string }, signal?: AbortSignal): Promise<DayStats[]>;
  producerStats(blocks: number, signal?: AbortSignal): Promise<ProducerStat[]>;
  search(query: string, signal?: AbortSignal): Promise<SearchHit[]>;

  /** Live events until the returned function is called. */
  subscribe(listener: (event: LiveEvent) => void): () => void;
}

/** Thrown by sources. `notFound` renders an empty state, everything else an error with a retry. */
export class SourceError extends Error {
  readonly kind: "notFound" | "unsupported" | "unavailable" | "invalid";

  constructor(kind: SourceError["kind"], message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "SourceError";
    this.kind = kind;
  }
}
