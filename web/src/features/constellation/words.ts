/** The sentences the map uses, in one place so the tooltip, the inspector and the announcements agree. */
import { formatCount, formatFlux } from "@/chain/units";
import { fleetSize, starName } from "@/constellation/look";
import type { Snapshot } from "@/constellation/session";
import { type Leg, legsOf, type Star } from "@/constellation/structure";
import { formatDate } from "@/lib/time";

export const plural = (n: number, one: string, many = `${one}s`) => `${formatCount(n)} ${n === 1 ? one : many}`;

export const starOf = ({ structure }: Snapshot, id: string): Star | undefined =>
  structure.stars[structure.indexOf.get(id) ?? -1];

/** What to call a star here: the centre and special stars by role, the rest by address. */
export function nameOf(snapshot: Snapshot, id: string): string {
  const star = starOf(snapshot, id);
  if (star?.kind === "fold") {
    const count = snapshot.weights.stars[snapshot.structure.indexOf.get(id)!]!.members || star.members.length;
    return `${formatCount(count)} smaller ${star.id.startsWith("fold:in") ? "senders" : "receivers"}`;
  }
  return starName(id);
}

export const formatRange = (from: number, to: number) =>
  formatDate(from) === formatDate(to) ? formatDate(from) : `${formatDate(from)} to ${formatDate(to)}`;

export const amount = (value: bigint, compact = true) => `${formatFlux(value, { compact, decimals: 2 })} FLUX`;

/** What keeps a sum from being exact: a part whose dates nobody read, or shared transactions. */
export const mark = ({ open, estimated }: { open: boolean; estimated: boolean }) =>
  open ? "≥ " : estimated ? "≈ " : "";

/** Why the walk stops at an address. */
export function busyLine({ circle }: Star): string {
  const { total, newest } = circle ?? { total: 0 };
  return newest
    ? `Deals with ${formatCount(total)} others in its newest ${plural(newest, "transaction")} alone`
    : `Deals with ${formatCount(total)} others`;
}

/** With how many others a star deals, and how many of them the map leaves out. */
export function circleLine({ circle, more }: Star): string {
  const { total, newest } = circle ?? { total: 0 };
  const dealt = newest
    ? `Dealt with ${plural(total, "other")} in its newest ${plural(newest, "transaction")}`
    : `Dealt with ${plural(total, "other")} in all`;
  if (more <= 0 || total === 0) return dealt;
  return `${dealt}, ${more === total ? "none" : formatCount(total - more)} of them on this map`;
}

/** One line about a star, for the tooltip and for people who cannot see the map. */
export function describeStar(snapshot: Snapshot, id: string): string[] {
  const { structure, weights, fleets } = snapshot;
  const index = structure.indexOf.get(id);
  if (index === undefined) return [];
  const weight = weights.stars[index]!;
  const star = structure.stars[index]!;
  const lines: string[] = [];
  if (star.hop === 0) lines.push("The centre of this map");
  else if (star.hop > 1 && star.kind === "address") lines.push(`${star.hop} hops from the centre`);
  if (weight.count === 0) {
    lines.push(weight.open ? "May have dealt in this time window" : "Nothing in this time window");
  } else {
    if (weight.received > 0n) lines.push(`Received ${mark(weight)}${amount(weight.received)}`);
    if (weight.sent > 0n) lines.push(`Sent ${mark(weight)}${amount(weight.sent)}`);
    lines.push(`${plural(weight.count, "transfer")}, last on ${formatDate(weight.last)}`);
  }
  if (star.balance !== null) lines.push(star.balance > 0n ? `Holds ${amount(star.balance)} now` : "Holds nothing now");
  const nodes = fleetSize(fleets.get(id));
  if (nodes > 0) lines.push(`Runs ${plural(nodes, "FluxNode")}`);
  if (star.busy) lines.push(`${busyLine(star)}, so the walk stops here`);
  if (star.kind === "address" && !star.hub) lines.push("Double click to expand");
  return lines;
}

/** The trail between a star and the centre in one sentence; null for the centre and its neighbours. */
export function trailLine(snapshot: Snapshot, id: string): string | null {
  const legs = legsOf(snapshot.structure, snapshot.weights, id);
  if (legs.length < 2) return null;
  const steps = legs.map((leg) => {
    const [from, to] = leg.inward ? [leg.outer, leg.inner] : [leg.inner, leg.outer];
    const name = (one: string) => (one === snapshot.focus ? "the centre" : nameOf(snapshot, one));
    return `${name(from)} paid ${name(to)} ${amount(leg.value)}`;
  });
  return `Trail to the centre: ${steps.join(", ")}`;
}

/** The most that can have gone all the way between a star and the centre, if the money ran one way throughout. */
export function narrowest(legs: readonly Leg[]): bigint | null {
  if (legs.length < 2 || legs.some((leg) => leg.inward !== legs[0]!.inward)) return null;
  let least = legs[0]!.value;
  for (const { value } of legs) if (value < least) least = value;
  return least;
}

/** What the map is built from, in one sentence. `brief` for where only a few words fit. */
export function coverageLine(snapshot: Snapshot, brief = false): string {
  const { structure, expansions, focus } = snapshot;
  const centre = structure.stars[0];
  const coverage = expansions.get(focus)?.coverage;
  if (!centre?.circle) return "Asking the data source";
  const { named, total, newest: some } = centre.circle;
  const known = structure.stars.filter((star) => star.followed);
  const newest = known.reduce((most, { circle }) => Math.max(most, circle?.newest ?? 0), 0);
  if (brief && total > 0) {
    if (named < total) return `Knows ${formatCount(named)} of ${formatCount(total)} relationships`;
    if (newest === 0) return known.length > 1 ? "Built from whole histories" : "Built from the whole history";
    return `Newest ${plural(newest, "transaction")}${known.length > 1 ? " of each" : ""}`;
  }
  if (known.length > 1) {
    const read =
      newest > 0
        ? `Built from the newest transactions of ${known.length} addresses, up to ${formatCount(newest)} of each`
        : `Built from the whole history of ${known.length} addresses`;
    return named < total
      ? `${read}, with ${formatCount(named)} of the centre's ${formatCount(total)} relationships`
      : read;
  }
  const rewards = coverage?.rewards.count ?? 0;
  if (named === 0 && !some && (coverage?.others ?? 0) === 0) {
    return rewards > 0 ? "This address has only block rewards" : "This address has no transactions";
  }
  const aside = coverage?.apart && rewards > 0 ? ", block rewards aside" : "";
  if (some) return `Built from the newest ${plural(some, "transaction")} of this address${aside}`;
  return named < total
    ? `Knows ${formatCount(named)} of the ${formatCount(total)} addresses this one dealt with, the largest among them`
    : `Built from the whole history of this address${aside}`;
}

/** What the walk is doing, or how it ended. `quiet` leaves out what changes with every answer. */
export function walkLine({ walk, structure, trace }: Snapshot, quiet = false): string {
  if (walk.state === "walking") {
    return quiet || walk.hop === 0
      ? `Finding hop ${Math.max(2, walk.hop)}`
      : `Finding hop ${walk.hop}, asked ${formatCount(walk.done)} of ${formatCount(walk.of)}`;
  }
  if (walk.state === "stopped") return `Stopped while finding hop ${walk.hop}`;
  if (walk.state === "failed") return "The data source stopped answering";
  if (walk.failed > 0) return `${plural(walk.failed, "address", "addresses")} did not answer`;
  const stars = structure.stars.filter((star) => star.kind === "address" && star.hop > 0);
  if (trace.hops === 1 || stars.length === 0) return "";
  const busy = stars.filter((star) => star.busy).length;
  const found = `${plural(stars.length, "address", "addresses")} within ${plural(trace.hops, "hop")}`;
  if (walk.full) return `The strongest ${found}`;
  return busy > 0 ? `${found}, ${busy === 1 ? "one is" : `${busy} are`} too busy to follow` : found;
}
