/**
 * The walk: finds out who dealt with whom around an address, outwards hop by hop, the strongest ties first. It
 * does not go on from an address with very many counterparties, and not beyond a number of stars.
 *
 * `walk` is the only place that knows how this is done. A data source that can follow the money by itself is
 * asked for a few graphs at once, one each way through all hops, so nearly everything is there after a single
 * round trip. Whoever is missing in them is asked alone, hop by hop, like everybody where there are no graphs.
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

/**
 * With more counterparties than this the money of many people mixes in an address, and the walk stops there. A data
 * source that makes graphs is told the same number, so both stop at the same addresses.
 */
export const CROWD = 500;

/**
 * Exchanges, pools and payout services deal with everyone. A trail through one of them says nothing about whose
 * money it was. Where only the newest transactions were looked at, half the crowd is telling enough.
 */
export const isBusy = (counterparties: number, newest?: number): boolean =>
  counterparties > CROWD || (newest !== undefined && counterparties >= Math.max(20, Math.min(CROWD, newest) / 2));

/** One of the two ways money can be followed. */
export type Direction = Exclude<Way, "both">;

/** A graph made by the data source, and which way it followed the money; null when it is about ties alone. */
export interface Charted {
  way: Way | null;
  graph: AddressGraph;
}

export type Step =
  /** the source has followed the money by itself, through all hops */
  | { type: "graphs"; graphs: Charted[] }
  /** the next hop begins, or goes on, with this many addresses to ask alone */
  | { type: "hop"; hop: number; of: number }
  /** sums, as an address knows them */
  | { type: "sums"; testimony: Testimony }
  /** single transactions, from sources that do not add up counterparties */
  | { type: "history"; address: string; pages: Page<AddressTx>[] }
  | { type: "failed"; address: string; error: unknown };

/** An address the money is followed from: the centre, or one that was opened by hand. */
export interface Start {
  address: string;
  ways: readonly Direction[];
  /** everyone it dealt with is on the map, whichever way the money went */
  whole: boolean;
  /** how many others the map shows around it, around each of those, and so on for every hop from here */
  fanout: readonly number[];
  /** the map has to know in which months the money moved */
  monthly: boolean;
}

/** Who to ask next: all on one hop, and nobody at the end. */
export interface Wanted {
  hop: number;
  addresses: readonly string[];
}

export interface Route {
  /** What the map still needs. This is looked at again after every answer, as those before may have changed it. */
  needs: () => { starts: readonly Start[]; wanted: Wanted };
  /** the graphs that were asked for and answered, so none is asked for twice */
  charted: Set<string>;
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
/** A data source answers for up to this many addresses in one question. */
const MANY = 200;
/** After so many failures in a row it is the source that is down, not a few addresses. */
const GIVE_UP = 6;
/**
 * How many others an address brings along in a graph, for each one the map shows around it. Beyond the first hop
 * some are on the map already, and others paid at a time that does not fit the trail.
 */
const SPARE = [1, 2.2, 2.2, 2];
/** A data source lets an address bring along no more than this. */
const MOST_ALONG = 100;
/** How far a graph goes that is only there for the ties between the two sides of the map. */
const ACROSS = 2;
/** Seen from the address in the middle, as the data source does. */
const DIRECTION = { sources: "in", destinations: "out" } as const;

/** One of the graphs a map is made of. */
interface Chart {
  address: string;
  way: Direction | null;
  fanout: readonly number[];
  months: boolean;
}

/** The graphs for one start: one each way, and one that tells how those on one side dealt with those on the other. */
function chartsFrom({ address, ways, whole, fanout, monthly: months }: Start): Chart[] {
  const along = fanout.map((shown, hop) => Math.min(MOST_ALONG, Math.ceil(shown * SPARE[hop]!)));
  const charts: Chart[] = ways.map((way) => ({ address, way, fanout: along, months }));
  if (whole) charts.push({ address, way: null, fanout: fanout.slice(0, ACROSS), months });
  return charts;
}

/** A graph is part of any other whose name begins with its own: those go the same way, only further. */
const nameOf = ({ address, way, fanout, months }: Chart) =>
  `${months ? "monthly " : ""}${address} ${way} ${fanout.map((others) => `${others},`).join("")}`;

/** The graphs these starts take that nobody has asked for yet. */
function chartsLeft(source: ChainSource, starts: readonly Start[], charted: ReadonlySet<string>): Chart[] {
  if (!source.capabilities?.graph) return [];
  // One that knows the months has everything else as well.
  const known = [...charted];
  const has = (chart: Chart) => known.some((name) => name.startsWith(nameOf(chart)));
  return starts.flatMap(chartsFrom).filter((chart) => !has(chart) && !has({ ...chart, months: true }));
}

/** Whether there is nothing left to ask. */
export function isWalked(source: ChainSource, { needs, charted }: Route): boolean {
  const { starts, wanted } = needs();
  return wanted.addresses.length === 0 && chartsLeft(source, starts, charted).length === 0;
}

export async function* walk(source: ChainSource, route: Route, signal: AbortSignal): AsyncGenerator<Step> {
  const atOnce = source.capabilities?.counterparties ? PARALLEL.sums : PARALLEL.histories;
  let failures = 0;
  // Leaving the loop early ends what is still under way.
  const leave = new AbortController();
  const until = AbortSignal.any([signal, leave.signal]);
  /** Whoever was cancelled wants no more answers, not even from a source that finished all the same. */
  const still = <T>(answer: T): T => {
    until.throwIfAborted();
    return answer;
  };
  const draw = async ({ address, way, fanout, months }: Chart): Promise<Charted | null> => {
    const direction = way ? DIRECTION[way] : "both";
    const query = { hops: fanout.length, fanout, direction, busy: CROWD, months } as const;
    const graph = still(await source.addressGraph(address, query, until).catch(() => null));
    return graph && { way, graph };
  };
  try {
    for (;;) {
      const { starts, wanted } = route.needs();
      const charts = chartsLeft(source, starts, route.charted);
      if (charts.length > 0) {
        // All together, or the map would first fill up with those from one side.
        const graphs = (await Promise.all(charts.map(draw))).filter((one) => one !== null);
        // One that failed is not asked for again either, but those of a walk that was cancelled are.
        for (const chart of charts) route.charted.add(nameOf(chart));
        if (graphs.length > 0) yield { type: "graphs", graphs };
        continue;
      }
      const { hop, addresses } = wanted;
      if (addresses.length === 0) return;
      yield { type: "hop", hop, of: addresses.length };
      const job = (address: string): Promise<Step> =>
        ask(source, address, until, { limit: ENOUGH }).then(still, (error) =>
          still({ type: "failed", address, error }),
        );
      const together = source.capabilities?.counterparties && source.counterpartiesOfMany;
      const answers = together ? askMany(source, addresses, until, job) : inParallel(addresses, atOnce, job);
      for await (const step of answers) {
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

/**
 * Asks many addresses for their counterparties in as few questions as the source allows. Where that fails, as with
 * a node that cannot answer for many yet, each is asked alone.
 */
async function* askMany(
  source: ChainSource,
  addresses: readonly string[],
  signal: AbortSignal,
  alone: (address: string) => Promise<Step>,
): AsyncGenerator<Step> {
  for (let start = 0; start < addresses.length; start += MANY) {
    const some = addresses.slice(start, start + MANY);
    const answers = await source.counterpartiesOfMany!(some, { limit: ENOUGH }, signal).catch(() => null);
    signal.throwIfAborted();
    if (answers === null) yield* inParallel(some, PARALLEL.sums, alone);
    else for (const answer of answers) yield { type: "sums", testimony: testimonyOf(answer.address, answer) };
  }
}

/** Asks one address in which months it dealt with whom, for as many of those it dealt most with as there can be. */
export async function askMonths(source: ChainSource, address: string, signal: AbortSignal): Promise<Step> {
  const query = { hops: 1, fanout: MOST_ALONG, direction: "both", busy: CROWD, months: true } as const;
  return { type: "graphs", graphs: [{ way: "both", graph: await source.addressGraph(address, query, signal) }] };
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
