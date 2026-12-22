/**
 * Who belongs on the map, and why. From the centre it goes outwards, hop by hop, from each address to those it
 * exchanged the most with, using everything the ledger knows. Whoever it would like to go on from without knowing
 * their counterparties yet, it names, so the walk can ask them.
 *
 * It follows money, not mere acquaintance: from a payer on to its payers, from a payee on to its payees. An
 * address that was paid only after it had paid on cannot have passed that money along, so it is left out.
 */
import { type Ledger, PROTOCOL, SHIELDED, type Tie } from "./ledger";
import { isBusy, type Wanted } from "./walk";
import { MOST_HOPS, type Way } from "./way";

export { MOST_HOPS, type Way };

export interface Plan {
  /** how many steps to go from the centre */
  hops: number;
  way: Way;
  /** most addresses to show around the centre, and around one that is 1, 2 or 3 hops away */
  fanout: readonly number[];
  /** and around one that was opened by hand */
  opened: number;
  /** most addresses to go on from in each hop; every one is a question to the data source */
  asks: number;
  /** most stars to find on the way */
  stars: number;
}

/** -1 where money comes from, 1 where it goes to, 0 for the centre. */
export type Side = -1 | 0 | 1;

/** An address on the map and the trail that leads to it. */
export interface Found {
  id: string;
  hop: number;
  /** the star one hop closer to the centre it was found from */
  home: string | null;
  side: Side;
  /** the smallest step of the trail in FLUX: no more than that can have come all the way */
  strength: number;
  /** money that moves between the two still belongs to the trail */
  since: number;
  until: number;
  /** money can have run between it and the centre; false for bystanders of an opened star */
  linked: boolean;
  /** the centre, or opened by hand */
  byHand: boolean;
  /** it deals with too many others for the walk to go on from it */
  busy: boolean;
  /** its counterparties are shown */
  followed: boolean;
  /** those of its counterparties that are not on the map, largest first */
  rest: string[];
}

export interface Reach {
  way: Way;
  /** everyone on the map, by address, hop by hop */
  found: ReadonlyMap<string, Found>;
  /** who should be asked next, strongest first */
  wanted: Wanted;
  /** there was more within reach than there is room for */
  full: boolean;
}

type Has = { has(id: string): boolean };

export interface ReachOptions {
  focus: string;
  plan: Plan;
  /** opened by hand: all their counterparties count, whichever way the money ran */
  opened: ReadonlySet<string>;
  /** closed by hand: the walk does not go on from them */
  closed: ReadonlySet<string>;
  /** not to be asked: it could not be read, or it is being read already */
  skip: Has;
  /** stays on the map as long as there is a way to it */
  keep: Has;
  /** addresses with a known role, always worth showing */
  isLandmark: (address: string) => boolean;
  /** neighbours on a trail that somebody asked for: where one of them is, the others are as well */
  trails?: ReadonlyMap<string, ReadonlySet<string>>;
  /** include block rewards */
  rewards: boolean;
}

/** Folding fewer than this many hides more than it tidies. */
const SMALLEST_FOLD = 3;

const isSpecial = (id: string) => id === PROTOCOL || id === SHIELDED;

interface Candidate {
  id: string;
  tie: Tie;
  /** FLUX that came from it, and went to it */
  came: number;
  went: number;
  /** what it is ranked by */
  worth: number;
}

const isPayer = ({ came, went }: Candidate) => came >= went;

/** What went from an address to the other side of its tie, and came back. */
export const goneFrom = (tie: Tie, address: string) => (tie.a === address ? tie.paid : tie.back);
export const comeTo = (tie: Tie, address: string) => (tie.a === address ? tie.back : tie.paid);

function candidatesOf(star: Found, book: ReadonlyMap<string, Tie>, way: Way, rewards: boolean): Candidate[] {
  const list: Candidate[] = [];
  for (const [id, tie] of book) {
    if (id === star.home || (id === PROTOCOL && !rewards)) continue;
    const came = comeTo(tie, star.id);
    const went = goneFrom(tie, star.id);
    const worth = way === "sources" ? came : way === "destinations" ? went : came + went;
    if (worth <= 0) continue;
    if (way === "sources" && tie.first > star.until) continue;
    if (way === "destinations" && tie.last < star.since) continue;
    list.push({ id, tie, came, went, worth });
  }
  return list.sort((x, y) => y.worth - x.worth || (x.id < y.id ? -1 : 1));
}

/** The strongest. Where both directions count, each gets half the places, as far as it can fill them. */
function strongest(list: readonly Candidate[], room: number, way: Way): Set<Candidate> {
  if (way !== "both") return new Set(list.slice(0, room));
  const payers = list.filter(isPayer);
  const payees = list.filter((one) => !isPayer(one));
  const first = Math.min(payers.length, Math.max(Math.ceil(room / 2), room - payees.length));
  return new Set([...payers.slice(0, first), ...payees.slice(0, room - first)]);
}

/** The trail from a star on to one of its counterparties. */
function step(star: Found, { id, tie, came, went }: Candidate, way: Way): Found {
  const lean: Side = way === "sources" ? -1 : way === "destinations" ? 1 : came >= went ? -1 : 1;
  const side = star.side || lean;
  const amount = side < 0 ? came : went;
  // Around an opened star there are also those on its other side, who paid a payee or were paid by a payer.
  const linked = star.linked && amount > 0;
  return {
    id,
    hop: star.hop + 1,
    home: star.id,
    side,
    strength: Math.min(star.strength, linked ? amount : came + went),
    since: side > 0 ? Math.max(star.since, tie.first) : star.since,
    until: side < 0 ? Math.min(star.until, tie.last) : star.until,
    linked,
    byHand: false,
    busy: false,
    followed: false,
    rest: [],
  };
}

export function explore(ledger: Pick<Ledger, "knows" | "book" | "circle">, options: ReachOptions): Reach {
  const { focus, plan, opened, closed, skip, keep, isLandmark, trails, rewards } = options;
  const found = new Map<string, Found>();
  /** Passed over as too small by the star closest to the centre that deals with it. */
  const passed = new Map<string, Found>();
  const wanted: string[][] = [];
  let full = false;
  const always = (id: string) => isSpecial(id) || keep.has(id) || isLandmark(id);

  const centre: Found = {
    id: focus,
    hop: 0,
    home: null,
    side: 0,
    strength: Number.POSITIVE_INFINITY,
    since: Number.NEGATIVE_INFINITY,
    until: Number.POSITIVE_INFINITY,
    linked: true,
    byHand: true,
    busy: false,
    followed: false,
    rest: [],
  };
  found.set(focus, centre);

  for (let ring = [centre]; ring.length > 0; ) {
    const next: Found[] = [];
    let asks = 0;
    // The ring can grow while it is gone through, see below.
    for (const star of ring) {
      if (isSpecial(star.id)) continue;
      for (const id of trails?.get(star.id) ?? []) {
        const tie = ledger.book(star.id).get(id);
        if (!tie || found.has(id)) continue;
        const [came, went] = [comeTo(tie, star.id), goneFrom(tie, star.id)];
        const one = step(star, { id, tie, came, went, worth: came + went }, star.hop === 0 ? plan.way : "both");
        found.set(id, one);
        next.push(one);
      }
      star.byHand = star.hop === 0 || opened.has(star.id);
      const due = star.linked && star.hop < plan.hops && !closed.has(star.id) && asks < plan.asks;
      if (star.hop > 0 && due) asks++;
      const circle = ledger.circle(star.id);
      star.busy = circle !== null && isBusy(circle.total, circle.newest);
      const way = star.hop === 0 ? plan.way : star.byHand ? "both" : star.side < 0 ? "sources" : "destinations";
      // Whoever was opened shows what is known so far. It is asked for the rest at the same time.
      if (!ledger.knows(star.id, star.byHand ? undefined : way)) {
        if (star.hop > 0 && due && !star.busy && !skip.has(star.id)) {
          wanted[star.hop] ??= [];
          wanted[star.hop]!.push(star.id);
        }
        continue;
      }
      star.followed = star.byHand || (due && !star.busy);
      if (!star.followed) continue;

      const list = candidatesOf(star, ledger.book(star.id), way, rewards);
      const room = star.hop === 0 ? plan.fanout[0]! : star.byHand ? plan.opened : (plan.fanout[star.hop] ?? 0);
      const chosen = strongest(list, room, way);
      if (star.byHand) {
        const small = list.filter((one) => !chosen.has(one) && !found.has(one.id) && !always(one.id));
        for (const side of [small.filter(isPayer), small.filter((one) => !isPayer(one))]) {
          if (side.length < SMALLEST_FOLD) for (const one of side) chosen.add(one);
        }
      }
      for (const candidate of list) {
        const { id } = candidate;
        if (found.has(id)) continue;
        const strong = chosen.has(candidate);
        const fits = star.byHand || found.size < plan.stars;
        if (strong && !fits) full = true;
        if (!(strong && fits) && !always(id)) {
          if (!passed.has(id)) passed.set(id, step(star, candidate, way));
          star.rest.push(id);
          continue;
        }
        // Too small for a star nearer the centre, but it matters here. It still belongs where it is closest.
        const one = passed.get(id) ?? step(star, candidate, way);
        found.set(id, one);
        (one.hop <= star.hop ? ring : next).push(one);
      }
    }
    ring = next.sort((x, y) => y.strength - x.strength || (x.id < y.id ? -1 : 1));
  }

  for (const star of found.values()) star.rest = star.rest.filter((id) => !found.has(id));
  const hop = wanted.findIndex((round) => round !== undefined);
  return { way: plan.way, found, wanted: { hop: Math.max(0, hop), addresses: wanted[hop] ?? [] }, full };
}
