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
  first: number;
  last: number;
}

/**
 * The graph fluxd-rattle makes: every address brings along those with the largest sums, step by step, except one
 * with more than 200 counterparties. With a direction, what went the other way is left out.
 */
export function graphAround(payments: readonly Payment[], middle: string, query: GraphQuery): AddressGraph {
  const { hops = 2, fanout = 10, direction = "both" } = query;
  const books = new Map<string, Map<string, Dealing>>();
  const note = (one: string, other: string, side: "got" | "gave", flux: number, time: number) => {
    const dealing = entry(
      entry(books, one, () => new Map<string, Dealing>()),
      other,
      () => ({ got: { value: 0n, txCount: 0 }, gave: { value: 0n, txCount: 0 }, first: time, last: time }),
    );
    dealing[side].value += zats(flux);
    dealing[side].txCount++;
    dealing.first = Math.min(dealing.first, time);
    dealing.last = Math.max(dealing.last, time);
  };
  for (const [from, to, flux, time = 1000] of payments) {
    note(from, to, "gave", flux, time);
    note(to, from, "got", flux, time);
  }
  const nodes = new Map<string, GraphNode>();
  const edges = new Map<string, GraphEdge>();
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
  const draw = (from: string, to: string, { value, txCount }: Dealing["got"], { first, last }: Dealing) => {
    const [firstSeen, lastSeen] = [first, last].map((time) => ({ height: time, time })) as [SeenAt, SeenAt];
    if (txCount > 0)
      entry(edges, `${from}>${to}`, () => ({ from, to, value: String(value), txCount, firstSeen, lastSeen }));
  };
  const weight = ({ got, gave }: Dealing) =>
    direction === "in" ? got.value : direction === "out" ? gave.value : got.value + gave.value;
  place(middle, 0);
  let complete = true;
  // Those that are brought along are gone through as well.
  for (const node of nodes.values()) {
    if (node.hop >= hops) break;
    if (node.hop > 0 && node.counterparties > 200) continue;
    const brought = [...(books.get(node.address) ?? [])]
      .filter(([, dealing]) => weight(dealing) > 0n)
      .sort(([, x], [, y]) => (weight(y) > weight(x) ? 1 : -1))
      .slice(0, fanout);
    if (nodes.size + brought.filter(([other]) => !nodes.has(other)).length > 1_000) {
      complete = false;
      break;
    }
    for (const [other, dealing] of brought) {
      place(other, node.hop + 1);
      if (direction !== "out") draw(other, node.address, dealing.got, dealing);
      if (direction !== "in") draw(node.address, other, dealing.gave, dealing);
    }
    node.expanded = true;
  }
  return { nodes: [...nodes.values()], edges: [...edges.values()], complete };
}

interface FakeOptions {
  /** it adds up counterparties itself */
  adds?: boolean;
  /** and it can follow the money by itself */
  graphs?: boolean;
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
  const { adds = false, graphs = false, down = new Set(), rewards = {}, page = 100, depth = 1000, wait } = options;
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
    capabilities: { counterparties: adds, graph: graphs },
    addressGraph: (address: string, query: GraphQuery) =>
      answer(`graph ${query.direction} ${query.hops}`, address, () => graphAround(payments, address, query)),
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
