/** A map with no flows: a handful of addresses scattered as stars, for the start page. */
import { hash01, type Point } from "./layout";
import type { Fleet } from "./look";
import type { Snapshot } from "./session";
import type { Star, StarWeight, Weights } from "./structure";

export interface SkyStar {
  address: string;
  /** what sizes it, in FLUX */
  flux: number;
  value: bigint;
}

/** Spreads stars over an oval, the first in the middle, the rest spiralling outwards. */
function scatter(index: number, id: string): Point {
  const angle = index * 2.399963 + 0.6;
  const radius = index === 0 ? 0 : 74 + 62 * Math.sqrt(index);
  return {
    x: Math.cos(angle) * radius * 1.35 + (hash01(id, 1) - 0.5) * 34,
    y: Math.sin(angle) * radius + (hash01(id, 2) - 0.5) * 34,
  };
}

export function skySnapshot(entries: readonly SkyStar[], fleets: ReadonlyMap<string, Fleet>): Snapshot {
  const stars: Star[] = entries.map(({ address, flux }) => ({
    id: address,
    kind: "address",
    hub: false,
    home: "",
    bridges: [],
    members: [],
    balance: 0,
    volume: flux,
    last: 1,
  }));
  const weights: Weights = {
    flows: [],
    stars: entries.map(
      ({ flux, value }): StarWeight => ({ received: value, sent: 0n, flux, count: 1, first: 1, last: 1, members: 0 }),
    ),
    passes: new Uint8Array(),
    totals: { value: 0n, transfers: 0, relationships: 0 },
  };
  return {
    focus: "",
    axis: "x",
    structure: {
      focus: "",
      stars,
      indexOf: new Map(stars.map((star, i) => [star.id, i])),
      flows: [],
      transfers: [],
      flowOf: new Int32Array(),
      pairOf: new Int32Array(),
      pairs: 0,
      foldOf: new Map(),
    },
    weights,
    whole: weights,
    places: new Map(entries.map(({ address }, i) => [address, scatter(i, address)])),
    letters: new Map(),
    span: { from: 0, to: 1 },
    filter: { window: null, min: 0n },
    rewards: false,
    selection: null,
    expansions: new Map(),
    fleets,
  };
}
