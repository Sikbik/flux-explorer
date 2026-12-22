/** How amounts and ages turn into sizes and brightness, shared by the layout, the drawing and the legend. */
import type { NodeEntry, TierCounts } from "@/data/contract";
import { addressLabel } from "@/lib/labels";
import { entry } from "./entry";
import { PROTOCOL, SHIELDED } from "./ledger";
import type { Star } from "./structure";

/** FluxNodes paid to an address, per tier. */
export type Fleet = TierCounts;

/** Counts the FluxNodes of every address that is paid for some. */
export function fleetsOf(nodes: readonly Pick<NodeEntry, "address" | "tier">[]): Map<string, Fleet> {
  const fleets = new Map<string, Fleet>();
  for (const { address, tier } of nodes) if (address !== null) entry(fleets, address, noNodes)[tier]++;
  return fleets;
}
const noNodes = (): Fleet => ({ cumulus: 0, nimbus: 0, stratus: 0 });

export const fleetSize = (fleet: Fleet | undefined) => (fleet ? fleet.cumulus + fleet.nimbus + fleet.stratus : 0);

/** Everything gets smaller with each hop, so what is near the centre stands out and the crowd further out is calm. */
const SIZES = [1, 1, 0.8, 0.66, 0.56];
export const sizeAt = (hop: number) => SIZES[Math.min(hop, SIZES.length - 1)]!;

/** Radius of a star, in map units (CSS pixels at zoom 1). Compressed, so small amounts stay visible. */
export function starRadius(star: Pick<Star, "kind" | "hub" | "hop">, flux: number, most: number): number {
  if (star.kind === "protocol") return 17;
  if (star.kind === "shielded") return 14;
  if (star.kind === "fold") return 14 * sizeAt(star.hop);
  const size = 4.6 + 13 * Math.min(1, flux / Math.max(most, 1e-9)) ** 0.36;
  if (star.hop === 0) return Math.max(18, size);
  return (star.hub ? Math.max(11.5, size) : size) * sizeAt(star.hop);
}

/** Width of a flow, in the same units. */
export const flowWidth = (flux: number, most: number) => 0.55 + 4.4 * Math.min(1, flux / Math.max(most, 1e-9)) ** 0.42;

/** Moons orbit in one ring per tier, the largest collateral closest in. */
export const ORBITS = ["stratus", "nimbus", "cumulus"] as const;
/** Moons drawn per orbit; a fleet with more says so in words. */
export const MOONS_PER_ORBIT = 24;

/** Radius of each occupied orbit, in map units. `size` is that of the star's hop. */
export function orbitRadii(
  fleet: Fleet,
  radius: number,
  size = 1,
): { tier: (typeof ORBITS)[number]; radius: number }[] {
  return ORBITS.filter((tier) => fleet[tier] > 0).map((tier, i) => ({ tier, radius: radius + (8.5 + i * 6.5) * size }));
}

/** Room a star needs on the map, its moons included. */
export function footprint(radius: number, fleet: Fleet | undefined, size = 1): number {
  let orbits = 0;
  if (fleet) for (const tier of ORBITS) if (fleet[tier] > 0) orbits++;
  return orbits > 0 ? radius + (8.5 + (orbits - 1) * 6.5 + 3) * size : radius;
}

/** How far from a star the frame of a landmark is, and the dots around a busy one, which go around its moons. */
export const FRAME = 3.6;
export const DOTS = 4.4;

/** 1 for the newest activity on the map, falling towards 0 for the oldest. */
export function recency(last: number, span: { from: number; to: number } | null): number {
  if (!span || last <= 0) return 0;
  const age = (span.to - last) / Math.max(1, span.to - span.from);
  return Math.exp(-Math.max(0, age) * 2.6);
}

/**
 * Star atlases name the stars of a constellation with Greek letters, brightest first. Here the letters
 * go to the addresses the centre exchanged the most FLUX with.
 */
export const LETTERS = [..."αβγδεζηθικλμνξοπρστυφχψω"];

export const shortAddress = (address: string) => `${address.slice(0, 6)}…${address.slice(-4)}`;

/** What to call those of these addresses that share their role with another one: the start tells them apart. */
export function namesakes(addresses: Iterable<string>): Map<string, string> {
  const byRole = new Map<string, string[]>();
  for (const address of addresses) {
    const role = addressLabel(address);
    if (role) entry(byRole, role, () => [] as string[]).push(address);
  }
  const shared = [...byRole].filter(([, group]) => group.length > 1);
  return new Map(shared.flatMap(([role, group]) => group.map((id) => [id, `${role} (${id.slice(0, 5)}…)`])));
}

/** What a star is called: its role when it has one, otherwise its shortened address. */
export function starName(id: string, members = 0): string {
  if (id === PROTOCOL) return "Block rewards";
  if (id === SHIELDED) return "Shielded pool";
  if (id.startsWith("fold:")) return `+${members} smaller`;
  return addressLabel(id) ?? shortAddress(id);
}
