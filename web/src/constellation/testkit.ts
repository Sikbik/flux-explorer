/** Made-up histories and data sources, for the tests in this folder. */
import {
  type AddressGraph,
  type AddressTx,
  type ChainSource,
  type Counterparties,
  type CounterpartyQuery,
  type GraphEdge,
  type GraphNode,
  type GraphQuery,
  type HistoryQuery,
  type Page,
  type PageQuery,
  type PairHistory,
  type SeenAt,
  SourceError,
  type TxKind,
} from "@/data/contract";
import { entry } from "./entry";

export const zats = (flux: number): bigint => BigInt(Math.round(flux * 100_000_000));

let serial = 0;

/** One entry of a history: positive when the address received. Heights and times are the same number here. */
export const tx = (
  flux: number,
  counterparties: string[],
  time = 1000,
  { kind = "transfer", txid = `t${++serial}` }: { kind?: TxKind; txid?: string } = {},
): AddressTx => ({ txid, height: time, time, kind, delta: String(zats(flux)), counterparties });

/** Who paid whom, how much, and when. */
export type Payment = readonly [from: string, to: string, flux: number, time?: number];

export interface FakeSource extends ChainSource {
  /** every question so far */
  asked: string[];
  /** most questions that were ever under way at once */
  busiest: number;
}

/** What an address got from another one, and what it gave to it. */
interface Dealing {
  got: { value: bigint; txCount: number };
  gave: { value: bigint; txCount: number };
  /** what it gave, by month */
  months: Map<string, { value: bigint; txCount: number }>;
  first: number;
  last: number;
}

/**
 * The graph fluxd-rattle makes: every address brings along those with the largest sums, step by step, except one
 * with too many counterparties, or without room for its own. Between any two of them it has all that ever went.
 */
export function graphAround(payments: readonly Payment[], middle: string, query: GraphQuery): AddressGraph {
  const { hops = 2, fanout = 10, direction = "both", busy = 500 } = query;
  const along = [fanout].flat();
  const books = new Map<string, Map<string, Dealing>>();
  const none = () => ({ value: 0n, txCount: 0 });
  const note = (one: string, other: string, side: "got" | "gave", flux: number, time: number) => {
    const dealing = entry(
      entry(books, one, () => new Map<string, Dealing>()),
      other,
      () => ({ got: none(), gave: none(), months: new Map(), first: time, last: time }),
    );
    const month = new Date(time * 1000).toISOString().slice(0, 7);
    for (const sum of [dealing[side], ...(side === "gave" ? [entry(dealing.months, month, none)] : [])]) {
      sum.value += zats(flux);
      sum.txCount++;
    }
    dealing.first = Math.min(dealing.first, time);
    dealing.last = Math.max(dealing.last, time);
  };
  for (const [from, to, flux, time = 1000] of payments) {
    note(from, to, "gave", flux, time);
    note(to, from, "got", flux, time);
  }
  const nodes = new Map<string, GraphNode>();
  const place = (address: string, hop: number) =>
    entry(nodes, address, () => {
      const dealings = [...(books.get(address)?.values() ?? [])];
      const balance = dealings.reduce((sum, { got, gave }) => sum + got.value - gave.value, 0n);
      return {
        address,
        hop,
        balance: String(balance > 0n ? balance : 0n),
        txCount: dealings.reduce((sum, { got, gave }) => sum + got.txCount + gave.txCount, 0),
        counterparties: dealings.length,
        expanded: false,
      };
    });
  const weight = ({ got, gave }: Dealing) =>
    direction === "in" ? got.value : direction === "out" ? gave.value : got.value + gave.value;
  place(middle, 0);
  let complete = true;
  // Those that are brought along are gone through as well.
  for (const node of nodes.values()) {
    if (node.hop >= hops) break;
    if (node.hop > 0 && node.counterparties > busy) continue;
    const brought = [...(books.get(node.address) ?? [])]
      .filter(([, dealing]) => weight(dealing) > 0n)
      .sort(([, x], [, y]) => (weight(y) > weight(x) ? 1 : -1))
      .slice(0, along[Math.min(node.hop, along.length - 1)]);
    if (nodes.size + brought.filter(([other]) => !nodes.has(other)).length > 1_000) {
      complete = false;
      continue;
    }
    for (const [other] of brought) place(other, node.hop + 1);
    node.expanded = true;
  }
  const edges: GraphEdge[] = [];
  for (const from of nodes.keys()) {
    for (const [to, { gave, months, first, last }] of books.get(from) ?? []) {
      if (gave.txCount === 0 || !nodes.has(to)) continue;
      const [firstSeen, lastSeen] = [first, last].map((time) => ({ height: time, time })) as [SeenAt, SeenAt];
      const edge: GraphEdge = { from, to, value: String(gave.value), txCount: gave.txCount, firstSeen, lastSeen };
      if (query.months) {
        const list = [...months].sort(([x], [y]) => (x < y ? -1 : 1));
        edge.months = list.map(([month, { value, txCount }]) => ({ month, value: String(value), txCount }));
      }
      edges.push(edge);
    }
  }
  return { nodes: [...nodes.values()], edges, complete };
}

interface FakeOptions {
  /** it adds up counterparties itself */
  adds?: boolean;
  /** and it can follow the money by itself */
  graphs?: boolean;
  /** and it finds the transactions between two addresses */
  pairs?: boolean;
  /** what these addresses are asked fails, for as long as they are in here */
  down?: Set<string>;
  /** block rewards per address */
  rewards?: Record<string, number>;
  /** transactions per page, and how many of the newest ones are added up */
  page?: number;
  depth?: number;
  /** an answer waits for this */
  wait?: (address: string) => Promise<void>;
}

/** A data source that knows a few payments, and tells them from the side of whoever is asked. */
export function sourceOf(payments: readonly Payment[], options: FakeOptions = {}): FakeSource {
  const { adds = false, graphs = false, pairs = false, down = new Set(), rewards = {} } = options;
  const { page = 100, depth = 1000, wait } = options;
  const historyOf = (address: string): AddressTx[] =>
    payments
      .flatMap(([from, to, flux, time = 1000], i) => {
        if (from !== address && to !== address) return [];
        const out = from === address;
        return tx(out ? -flux : flux, [out ? to : from], time, { txid: `p${i}` });
      })
      .sort((x, y) => y.time - x.time);
  const rewardsOf = (address: string) =>
    Array.from({ length: rewards[address] ?? 0 }, (_, i) =>
      tx(9, [], 2000 + i, { kind: "coinbase", txid: `reward ${address} ${i}` }),
    );
  let running = 0;
  const answer = async <T>(question: string, address: string, make: () => T): Promise<T> => {
    source.asked.push(question);
    running++;
    source.busiest = Math.max(source.busiest, running);
    try {
      await (wait?.(address) ?? Promise.resolve());
      if (down.has(address)) throw new SourceError("unavailable", "no answer");
      if (historyOf(address).length + rewardsOf(address).length === 0) throw new SourceError("notFound", "never used");
      return make();
    } finally {
      running--;
    }
  };
  const source = {
    id: "demo",
    asked: [],
    busiest: 0,
    capabilities: { counterparties: adds, graph: graphs, pairHistory: pairs },
    addressGraph: (address: string, query: GraphQuery) =>
      answer(`graph ${address} ${query.direction} ${query.hops}${query.months ? " by month" : ""}`, address, () =>
        graphAround(payments, address, query),
      ),
    addressTxsWith: (address: string, other: string, { limit = page }: PageQuery) =>
      answer(`pair ${address} ${other}`, address, (): PairHistory => {
        const shared = historyOf(address).filter(({ counterparties }) => counterparties.includes(other));
        const items = shared.map((one) => {
          const value = BigInt(one.delta);
          return { ...one, received: String(value > 0n ? value : 0n), sent: String(value < 0n ? -value : 0n) };
        });
        const sum = (side: "received" | "sent") => String(items.reduce((all, one) => all + BigInt(one[side]), 0n));
        const seen = shared.map(({ time }) => ({ height: time, time }));
        return {
          received: sum("received"),
          sent: sum("sent"),
          txCount: shared.length,
          firstSeen: seen.at(-1) ?? null,
          lastSeen: seen[0] ?? null,
          items: items.slice(0, limit),
          next: null,
        };
      }),
    addressTxs: (address: string, { cursor, limit = page, rewards: which }: HistoryQuery) =>
      answer(`history ${address}`, address, (): Page<AddressTx> => {
        const all = which === "only" ? rewardsOf(address) : historyOf(address);
        const start = Number(cursor ?? 0);
        const end = start + Math.min(limit, page);
        return { items: all.slice(start, end), next: end < all.length ? String(end) : null };
      }),
    addressCounterparties: (address: string, { limit = 25, cursor }: CounterpartyQuery) =>
      answer(`sums ${address}${cursor ? ` from ${cursor}` : ""}`, address, (): Counterparties => {
        const history = historyOf(address);
        const newest = history.slice(0, depth);
        const names = [...new Set(newest.flatMap(({ counterparties }) => counterparties))];
        const items = names.map((name) => {
          const shared = newest.filter(({ counterparties }) => counterparties.includes(name));
          const sum = (sign: 1 | -1) =>
            shared.reduce((total, { delta }) => {
              const value = BigInt(delta) * BigInt(sign);
              return value > 0n ? total + value : total;
            }, 0n);
          const seen = shared.map(({ time }) => ({ height: time, time }));
          return {
            address: name,
            received: String(sum(1)),
            sent: String(sum(-1)),
            txCount: shared.length,
            firstSeen: seen.at(-1)!,
            lastSeen: seen[0]!,
          };
        });
        const weight = (item: (typeof items)[number]) => Number(BigInt(item.received) + BigInt(item.sent));
        items.sort((x, y) => weight(y) - weight(x));
        const complete = history.length <= depth;
        const start = Number(cursor ?? 0);
        const next = start + limit < items.length ? String(start + limit) : null;
        return { txs: newest.length, complete, total: names.length, items: items.slice(start, start + limit), next };
      }),
  } as unknown as FakeSource;
  return source;
}
