/** The sentences the map uses, in one place so the tooltip, the inspector and the announcements agree. */
import { formatCount, formatFlux } from "@/chain/units";
import { fleetSize, starName } from "@/constellation/look";
import type { Snapshot } from "@/constellation/session";
import { formatDate } from "@/lib/time";

export const plural = (n: number, one: string, many = `${one}s`) => `${formatCount(n)} ${n === 1 ? one : many}`;

/** What to call a star here: the centre and special stars by role, the rest by address. */
export function nameOf(snapshot: Snapshot, id: string): string {
  const index = snapshot.structure.indexOf.get(id);
  const star = index === undefined ? undefined : snapshot.structure.stars[index];
  if (star?.kind === "fold") {
    const count = snapshot.weights.stars[index!]!.members || star.members.length;
    return `${formatCount(count)} smaller ${star.id.startsWith("fold:in") ? "senders" : "receivers"}`;
  }
  return starName(id);
}

export const formatRange = (from: number, to: number) =>
  formatDate(from) === formatDate(to) ? formatDate(from) : `${formatDate(from)} to ${formatDate(to)}`;

export const amount = (value: bigint, compact = true) => `${formatFlux(value, { compact, decimals: 2 })} FLUX`;

/** One line about a star, for the tooltip and for people who cannot see the map. */
export function describeStar(snapshot: Snapshot, id: string): string[] {
  const { structure, weights, fleets, focus } = snapshot;
  const index = structure.indexOf.get(id);
  if (index === undefined) return [];
  const weight = weights.stars[index]!;
  const star = structure.stars[index]!;
  const lines: string[] = [];
  if (weight.count === 0) lines.push("Nothing in this time window");
  else {
    if (weight.received > 0n) lines.push(`Received ${amount(weight.received)}`);
    if (weight.sent > 0n) lines.push(`Sent ${amount(weight.sent)}`);
    lines.push(`${plural(weight.count, "transfer")}, last on ${formatDate(weight.last)}`);
  }
  const nodes = fleetSize(fleets.get(id));
  if (nodes > 0) lines.push(`Runs ${plural(nodes, "FluxNode")}`);
  if (id === focus) lines.unshift("The centre of this map");
  else if (star.kind === "address" && !star.hub) lines.push("Double click to expand");
  return lines;
}

/** What the map is built from, in one sentence. */
export function coverageLine(snapshot: Snapshot): string {
  const opened = [...snapshot.expansions].filter(([, e]) => e.coverage);
  if (opened.length === 0) return "Reading transactions";
  if (opened.length === 1) {
    const { read, total, complete, apart, rewards } = opened[0]![1].coverage!;
    const aside = apart && rewards.count > 0 ? ", block rewards aside" : "";
    if (read === 0)
      return rewards.count > 0 ? "This address has only block rewards" : "This address has no transactions";
    if (complete) return `Built from all ${plural(read, "transaction")} of this address${aside}`;
    return total && !apart
      ? `Built from the latest ${formatCount(read)} of ${plural(total, "transaction")}`
      : `Built from the latest ${plural(read, "transaction")} of this address${aside}`;
  }
  const read = opened.reduce((sum, [, e]) => sum + e.coverage!.read, 0);
  return `Built from the latest ${plural(read, "transaction")} of ${opened.length} addresses`;
}
