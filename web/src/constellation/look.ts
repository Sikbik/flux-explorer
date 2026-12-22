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

/** Radius of a star, in map units (CSS pixels at zoom 1). Compressed, so small amounts stay visible. */
export function starRadius(star: Pick<Star, "kind" | "hub" | "home">, flux: number, most: number): number {
  if (star.kind === "protocol") return 17;
  if (star.kind === "shielded") return 14;
  if (star.kind === "fold") return 14;
  const size = 4.6 + 13 * Math.min(1, flux / Math.max(most, 1e-9)) ** 0.36;
  if (star.home === null) return Math.max(18, size);
  return star.hub ? Math.max(11.5, size) : size;
}

/** Width of a flow, in the same units. */
export const flowWidth = (flux: number, most: number) => 0.55 + 4.4 * Math.min(1, flux / Math.max(most, 1e-9)) ** 0.42;

/** Moons orbit in one ring per tier, the largest collateral closest in. */
export const ORBITS = ["stratus", "nimbus", "cumulus"] as const;
/** Moons drawn per orbit; a fleet with more says so in words. */
export const MOONS_PER_ORBIT = 24;

/** Radius of each occupied orbit, in map units. */
export function orbitRadii(fleet: Fleet, radius: number): { tier: (typeof ORBITS)[number]; radius: number }[] {
  return ORBITS.filter((tier) => fleet[tier] > 0).map((tier, i) => ({ tier, radius: radius + 8.5 + i * 6.5 }));
}

/** Room a star needs on the map, its moons included. */
export function footprint(radius: number, fleet: Fleet | undefined): number {
  const orbits = fleet ? orbitRadii(fleet, radius) : [];
  return orbits.length > 0 ? orbits.at(-1)!.radius + 3 : radius;
}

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

/** What a star is called: its role when it has one, otherwise its shortened address. */
export function starName(id: string, members = 0): string {
  if (id === PROTOCOL) return "Block rewards";
  if (id === SHIELDED) return "Shielded pool";
  if (id.startsWith("fold:")) return `+${members} smaller`;
  return addressLabel(id) ?? shortAddress(id);
}
