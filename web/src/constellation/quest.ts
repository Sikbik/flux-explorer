/**
 * How two addresses are connected: the best trail of payments between them. It is looked for where the
 * surroundings of the two meet, each followed a few hops back to where its money came from and on to where it went.
 */
import type { AddressGraph, ChainSource, GraphEdge } from "@/data/contract";
import { SourceError } from "@/data/contract";
import { Ledger, PROTOCOL, SHIELDED, type Tie } from "./ledger";
import { comeTo, goneFrom } from "./reach";
import { CROWD, isBusy } from "./walk";

export interface Trail {
  /** everyone on it, from the one address to the other */
  steps: string[];
  /** the payments between each of them and the next */
  graph: AddressGraph;
}

/** How many others an address brings along, step by step. From both ends that makes six steps. */
const AROUND = [36, 8, 3];
const MOST_STEPS = 2 * AROUND.length;

/**
 * Looks for a trail in what the data source says about both, and in what the map knows already. Null when there is
 * none. Throws when none was found but some of the questions had no answer.
 */
export async function findTrail(
  source: ChainSource,
  from: string,
  to: string,
  known: Ledger,
  signal: AbortSignal,
): Promise<Trail | null> {
  let failure: unknown = null;
  const attempt = <T>(answer: Promise<T>): Promise<T | null> =>
    answer.catch((error) => {
      // An address nobody has used yet is no failure. It just has nobody around it.
      if (!(error instanceof SourceError && error.kind === "notFound")) failure ??= error;
      return null;
    });
  const around = (address: string, direction: "in" | "out") =>
    attempt(source.addressGraph(address, { hops: AROUND.length, fanout: AROUND, direction, busy: CROWD }, signal));
  const [direct, ...graphs] = await Promise.all([
    // The largest dealings of the two may leave out what little they had with each other.
    source.capabilities?.pairHistory ? attempt(between(source, from, to, signal)) : null,
    around(from, "in"),
    around(from, "out"),
    around(to, "in"),
    around(to, "out"),
  ]);
  signal.throwIfAborted();
  const answers = [...graphs, direct].filter((graph) => graph !== null);
  const scout = new Ledger();
  for (const graph of answers) scout.chart({ way: null, graph });
  const steps = bestTrail([known, scout], from, to);
  if (steps) return { steps, graph: partOf(answers, steps) };
  if (failure) throw failure;
  return null;
}

/** Everything the two ever gave each other, as a graph of two. */
async function between(source: ChainSource, a: string, b: string, signal: AbortSignal): Promise<AddressGraph | null> {
  const { received, sent, txCount, firstSeen, lastSeen } = await source.addressTxsWith(a, b, { limit: 1 }, signal);
  if (txCount === 0 || !firstSeen || !lastSeen) return null;
  // The count is that of both directions together, so the stronger one carries it.
  const more = BigInt(received) > BigInt(sent);
  const edges: GraphEdge[] = [
    { from: a, to: b, value: sent, txCount: more ? 0 : txCount, firstSeen, lastSeen },
    { from: b, to: a, value: received, txCount: more ? txCount : 0, firstSeen, lastSeen },
  ];
  return { nodes: [], edges: edges.filter(({ value }) => BigInt(value) > 0n), complete: true };
}

type Books = Pick<Ledger, "book" | "circle">;

/**
 * What takes away from a trail, counted in steps: that the direction changes on the way, so no money can have gone
 * from one end to the other, and an exchange or the like in between, where the money of many people mixes.
 */
const TURN = 1.25;
const MIXED = 1.5;

/** The trail that says most about the two: a short one, and of several like that the widest. */
export function bestTrail(books: readonly Books[], from: string, to: string): string[] | null {
  let best: Way | null = null;
  let least = Number.POSITIVE_INFINITY;
  for (const crowds of [false, true]) {
    for (const way of ["destinations", "sources", "both"] as const) {
      const one = follow(books, from, to, way, crowds);
      if (!one) continue;
      const cost = one.steps.length + (way === "both" ? TURN : 0) + (crowds ? MIXED : 0);
      if (cost > least || (cost === least && one.width <= best!.width)) continue;
      best = one;
      least = cost;
    }
  }
  return best?.steps ?? null;
}

interface Way {
  steps: string[];
  /** FLUX of its narrowest step */
  width: number;
  /** when the money can have been here: from then on where it went, until then where it came from */
  when: number;
}

/** The shortest trail, and of several the widest, going on from everyone who can be reached step by step. */
function follow(
  books: readonly Books[],
  from: string,
  to: string,
  way: "sources" | "destinations" | "both",
  crowds: boolean,
): Way | null {
  const seen = new Set([from]);
  let ring = new Map<string, Way>([[from, { steps: [from], width: Number.POSITIVE_INFINITY, when: START[way] }]]);
  for (let step = 1; step <= MOST_STEPS && ring.size > 0; step++) {
    const next = new Map<string, Way>();
    for (const [id, here] of ring) {
      if (step > 1 && !crowds && isCrowd(books, id)) continue;
      for (const [other, tie] of tiesOf(books, id)) {
        if (seen.has(other) || other === PROTOCOL || other === SHIELDED) continue;
        const went = goneFrom(tie, id);
        const came = comeTo(tie, id);
        const width = Math.min(here.width, way === "both" ? went + came : way === "sources" ? came : went);
        if (width <= 0 || width <= (next.get(other)?.width ?? 0)) continue;
        // Money cannot be passed on before it is there.
        if (way === "destinations" ? tie.last < here.when : way === "sources" && tie.first > here.when) continue;
        const when = way === "sources" ? Math.min(here.when, tie.last) : Math.max(here.when, tie.first);
        next.set(other, { steps: [...here.steps, other], width, when });
      }
    }
    const end = next.get(to);
    if (end) return end;
    for (const id of next.keys()) seen.add(id);
    ring = next;
  }
  return null;
}
const START = { destinations: Number.NEGATIVE_INFINITY, sources: Number.POSITIVE_INFINITY, both: 0 };

function* tiesOf(books: readonly Books[], id: string): Generator<readonly [string, Tie]> {
  const told = new Set<string>();
  for (const one of books) {
    for (const entry of one.book(id)) {
      if (told.has(entry[0])) continue;
      told.add(entry[0]);
      yield entry;
    }
  }
}

const isCrowd = (books: readonly Books[], id: string) =>
  books.some((one) => {
    const circle = one.circle(id);
    return circle !== null && isBusy(circle.total, circle.newest);
  });

/** Only what the graphs say about those on the trail. */
function partOf(graphs: readonly AddressGraph[], steps: readonly string[]): AddressGraph {
  const nodes = new Map(graphs.flatMap((graph) => graph.nodes.map((node) => [node.address, node])));
  // Every graph with two addresses has all that went between them, so one of them says it for each pair.
  const edges = steps.slice(1).flatMap((id, i) => {
    const before = steps[i]!;
    const isBetween = ({ from, to }: GraphEdge) => (from === before && to === id) || (from === id && to === before);
    return graphs.map((graph) => graph.edges.filter(isBetween)).find((both) => both.length > 0) ?? [];
  });
  return { nodes: steps.flatMap((id) => nodes.get(id) ?? []), edges, complete: true };
}
