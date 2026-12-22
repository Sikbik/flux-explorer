/** A map with no flows: a handful of addresses scattered as stars, for the start page. */

import { hash01, type Point } from "./layout";
import type { Fleet } from "./look";
import { AT_REST, type Snapshot } from "./session";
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
  const stars = entries.map(
    ({ address }): Star => ({
      id: address,
      kind: "address",
      // There is no centre here, so nobody is one.
      hop: 1,
      side: 0,
      home: "",
      hub: false,
      followed: false,
      busy: false,
      circle: null,
      balance: null,
      members: [],
      more: 0,
    }),
  );
  const weights: Weights = {
    flows: [],
    stars: entries.map(
      ({ flux, value }): StarWeight => ({
        received: value,
        sent: 0n,
        flux,
        count: 1,
        first: 1,
        last: 1,
        estimated: false,
        open: false,
        members: 0,
      }),
    ),
    passes: new Uint8Array(),
    lumps: new Uint8Array(),
    totals: { value: 0n, transfers: 0, relationships: 0, open: 0 },
  };
  return {
    focus: "",
    trace: { hops: 1, way: "both" },
    structure: {
      focus: "",
      stars,
      indexOf: new Map(stars.map((star, i) => [star.id, i])),
      foldOf: new Map(),
      flows: [],
      strands: [],
      transfers: [],
      flowOf: new Int32Array(),
      strandOf: new Int32Array(),
      lumps: [],
      lumpOf: new Int32Array(),
      starts: new Int32Array(stars.length + 1),
      touching: new Int32Array(),
    },
    weights,
    whole: weights,
    layout: {
      places: new Map(entries.map(({ address }, i) => [address, scatter(i, address)])),
      orbits: [],
      middle: { x: 0, y: 0 },
      stretch: { x: 1, y: 1 },
      axis: "x",
    },
    letters: new Map(),
    names: new Map(),
    span: { from: 0, to: 1 },
    filter: { window: null, min: 0n },
    rewards: false,
    selection: null,
    quest: null,
    news: null,
    expansions: new Map(),
    walk: AT_REST,
    fleets,
  };
}
