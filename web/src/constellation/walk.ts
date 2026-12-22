/**
 * The walk: finds out who dealt with whom around an address, outwards hop by hop, the strongest ties first. It
 * does not go on from an address with very many counterparties, and not beyond a number of stars.
 *
 * `walk` is the only place that knows how this is done. A data source that can follow the money by itself is
 * asked for a graph per hop, which has most of what is wanted in one answer. Whoever is missing in it is asked
 * alone, like everybody where the source has no graphs, or fails to make one. These graphs only have the ties the
 * money was followed along, so in the end there is another one about how those that were found deal with each other.
 */
import {
  type AddressGraph,
  type AddressTx,
  type ChainSource,
  type Counterparties,
  type GraphEdge,
  type Page,
  SourceError,
} from "@/data/contract";
import { readHistory } from "./history";
import type { Way } from "./reach";

/** What an address says about itself: with whom it dealt. */
export interface Testimony {
  address: string;
  /** how many others it deals with, whether they are named here or not */
  counterparties: number;
  /** when not all its transactions were looked at: how many of the newest were */
  newest?: number;
  /** Per pair, the transactions of both directions count as those of the stronger one. */
  edges: GraphEdge[];
  /** where the list goes on with smaller ones; null at the end */
  next: string | null;
}

/** With more counterparties than this the money of many people mixes in an address, and the walk stops there. */
export const CROWD = 200;

/**
 * Exchanges, pools and payout services deal with everyone. A trail through one of them says nothing about whose
 * money it was. Where only the newest transactions were looked at, half the crowd is telling enough.
 */
export const isBusy = (counterparties: number, newest?: number): boolean =>
  counterparties > CROWD || (newest !== undefined && counterparties >= Math.max(20, Math.min(CROWD, newest) / 2));

/** One of the two ways money can be followed. */
export type Direction = Exclude<Way, "both">;

export type Step =
  /** the next hop begins, or goes on, with this many addresses to ask */
  | { type: "hop"; hop: number; of: number }
  /** the source has followed the money by itself */
  | { type: "graph"; way: Way; graph: AddressGraph }
  /** sums, as an address knows them */
  | { type: "sums"; testimony: Testimony }
  /** single transactions, from sources that do not add up counterparties */
  | { type: "history"; address: string; pages: Page<AddressTx>[] }
  | { type: "failed"; address: string; error: unknown };

/** Who to ask next, and which way the money is followed there. */
export interface Wanted {
  hop: number;
  addresses: readonly string[];
  ways: readonly Direction[];
}

export interface Route {
  /** where the walk starts */
  from: string;
  /** how many addresses the map has room for around it */
  around: number;
  /** the graphs that were asked for and answered, so none is asked for twice */
  graphs: Set<string>;
  /** All on one hop, and nobody at the end. Asked again whenever those before have answered. */
  wanted: () => Wanted;
}

/** As many counterparties as a data source names in one answer. */
export const ALL_AT_ONCE = 100;
/** And as many as it takes to go on from an address, with room for those whose dates do not fit. */
const ENOUGH = 40;
/** Where not everything is added up, the newest this many transactions are. */
const NEWEST = 1_000;
/** Where histories have to do, this much of each is read: enough to see the strongest ties. */
const GLANCE = { enough: 60, atMost: 120 };
/** Questions under way at once. A history takes several requests. */
const PARALLEL = { sums: 6, histories: 3 };
/** After so many failures in a row it is the source that is down, not a few addresses. */
const GIVE_UP = 6;
/**
 * How many others each address brings along in a graph of 2, 3 or 4 hops, as a share of how many the map shows
 * around the centre. The further it goes the fewer, or there would be no room for the last hop.
 */
const ALONG = [1.4, 0.55, 0.34];
const MOST_ALONG = 50;
/** It takes more than this many addresses for a graph to be worth it. */
const FEW = 3;
/** Seen from the address in the middle, as the data source does. */
const DIRECTION = { sources: "in", destinations: "out", both: "both" } as const;

export async function* walk(source: ChainSource, route: Route, signal: AbortSignal): AsyncGenerator<Step> {
  const atOnce = source.capabilities?.counterparties ? PARALLEL.sums : PARALLEL.histories;
  let failures = 0;
  /** how far the graphs went that were made on this walk */
  let furthest = 0;
  // Leaving the loop early ends what is still under way.
  const leave = new AbortController();
  const until = AbortSignal.any([signal, leave.signal]);
  /** Whoever was cancelled wants no more answers, not even from a source that finished all the same. */
  const still = <T>(answer: T): T => {
    until.throwIfAborted();
    return answer;
  };
  const isNew = (way: Way, hops: number) => !route.graphs.has(`${way} ${hops}`);
  const chart = async (way: Way, hops: number): Promise<Step | null> => {
    const fanout = Math.min(MOST_ALONG, Math.ceil(route.around * ALONG[hops - 2]!));
    const query = { hops, fanout, direction: DIRECTION[way] };
    const graph = still(await source.addressGraph(route.from, query, until).catch(() => null));
    // One that failed is not asked for again either, but one that was cancelled is.
    route.graphs.add(`${way} ${hops}`);
    if (graph) furthest = Math.max(furthest, hops);
    return graph && { type: "graph", way, graph };
  };
  try {
    for (;;) {
      const { hop, addresses, ways } = route.wanted();
      if (addresses.length === 0) {
        if (furthest === 0 || !isNew("both", furthest)) return;
        const step = await chart("both", furthest);
        if (step) yield step;
        continue;
      }
      yield { type: "hop", hop, of: addresses.length };
      const fresh = ways.filter((way) => isNew(way, hop + 1));
      if (source.capabilities?.graph && fresh.length > 0 && addresses.length > FEW) {
        for await (const step of inParallel(fresh, fresh.length, (way) => chart(way, hop + 1))) if (step) yield step;
        continue;
      }
      const job = (address: string): Promise<Step> =>
        ask(source, address, until, { limit: ENOUGH }).then(still, (error) =>
          still({ type: "failed", address, error }),
        );
      for await (const step of inParallel(addresses, atOnce, job)) {
        yield step;
        failures = step.type === "failed" ? failures + 1 : 0;
        if (failures >= GIVE_UP) return;
      }
    }
  } finally {
    leave.abort();
  }
}

/**
 * Asks one address with whom it dealt: for the sums where the source has them, the largest first, else for a
 * glance at its history. The list of sums goes on at a cursor.
 */
export async function ask(
  source: ChainSource,
  address: string,
  signal: AbortSignal,
  page: { limit?: number; cursor?: string | null } = {},
): Promise<Step> {
  if (source.capabilities?.counterparties) {
    try {
      const query = { txs: NEWEST, limit: ALL_AT_ONCE, ...page };
      const answer = await source.addressCounterparties(address, query, signal);
      return { type: "sums", testimony: testimonyOf(address, answer) };
    } catch (error) {
      if (!(error instanceof SourceError)) throw error;
      const nobody = { address, counterparties: 0, edges: [], next: null };
      if (error.kind === "notFound") return { type: "sums", testimony: nobody };
      if (error.kind !== "unsupported") throw error;
    }
  }
  const pages: Page<AddressTx>[] = [];
  await readHistory(source, address, { cursor: null, signal, ...GLANCE, onPage: (page) => pages.push(page) });
  return { type: "history", address, pages };
}

/** What a page of its counterparties says about an address. */
export function testimonyOf(address: string, answer: Counterparties): Testimony {
  const { txs, complete, total, items, next = null } = answer;
  const edges: GraphEdge[] = [];
  for (const { address: other, received, sent, txCount, firstSeen, lastSeen } of items) {
    if (other === address) continue;
    const came = BigInt(received);
    const went = BigInt(sent);
    // The count is that of both directions together, so the stronger one carries it and the other none.
    if (came > 0n) {
      const count = came >= went ? txCount : 0;
      edges.push({ from: other, to: address, value: received, txCount: count, firstSeen, lastSeen });
    }
    if (went > 0n) {
      const count = came >= went ? 0 : txCount;
      edges.push({ from: address, to: other, value: sent, txCount: count, firstSeen, lastSeen });
    }
  }
  return { address, counterparties: total, newest: complete ? undefined : txs, edges, next };
}

/** Runs a few jobs at a time, and hands out each result as soon as it is there. */
async function* inParallel<T, R>(items: readonly T[], atOnce: number, job: (item: T) => Promise<R>): AsyncGenerator<R> {
  const running = new Map<number, Promise<{ id: number; result: R }>>();
  let next = 0;
  while (next < items.length || running.size > 0) {
    for (; next < items.length && running.size < atOnce; next++) {
      const id = next;
      const promise = job(items[id]!).then((result) => ({ id, result }));
      // Whoever leaves early no longer waits for the others, and their end is not news.
      promise.catch(() => {});
      running.set(id, promise);
    }
    const { id, result } = await Promise.race(running.values());
    running.delete(id);
    yield result;
  }
}
