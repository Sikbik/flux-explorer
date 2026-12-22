/**
 * A made-up but plausible FluxNode network for the lab: about 6,800 nodes, heavy in Europe and the
 * United States, with large data centres where many nodes share one place. Nothing here is real node
 * data; ids are random and the generator is seeded, so the lab always shows the same network.
 */
import type { GlobeBlockEvent, GlobeNode } from "./types";

type Tier = GlobeNode["tier"];

/** Data centres and cities: lat, lon, nodes, and the lean of the tier mix. */
const PLACES: readonly (readonly [number, number, number, ("big" | "small")?])[] = [
  [60.17, 24.94, 905, "big"], // Helsinki
  [50.48, 12.37, 545, "big"], // Falkenstein
  [49.45, 11.08, 402], // Nuremberg
  [55.68, 12.57, 388], // Copenhagen
  [51.51, -0.13, 214], // London
  [48.86, 2.35, 236], // Paris
  [50.99, 2.13, 172], // Gravelines
  [48.58, 7.75, 118], // Strasbourg
  [50.69, 3.18, 126], // Roubaix
  [50.11, 8.68, 188], // Frankfurt
  [52.37, 4.9, 156], // Amsterdam
  [52.23, 21.01, 142], // Warsaw
  [54.69, 25.28, 176, "big"], // Vilnius
  [51.23, 6.78, 97], // Dusseldorf
  [40.42, -3.7, 58], // Madrid
  [45.46, 9.19, 62], // Milan
  [47.38, 8.54, 48], // Zurich
  [48.21, 16.37, 54], // Vienna
  [50.08, 14.44, 63], // Prague
  [59.33, 18.07, 57], // Stockholm
  [59.91, 10.75, 32], // Oslo
  [53.35, -6.26, 36], // Dublin
  [47.5, 19.04, 41], // Budapest
  [44.43, 26.1, 47], // Bucharest
  [42.7, 23.32, 38], // Sofia
  [38.72, -9.14, 31], // Lisbon
  [50.45, 30.52, 44], // Kyiv
  [56.95, 24.11, 27], // Riga
  [55.75, 37.62, 52], // Moscow
  [47.24, 38.9, 34], // Taganrog
  [41.01, 28.98, 29], // Istanbul
  [37.98, 23.73, 18], // Athens
  [39.04, -77.49, 214], // Ashburn
  [35.78, -78.64, 133], // Raleigh
  [32.78, -96.8, 158], // Dallas
  [41.88, -87.63, 112], // Chicago
  [40.71, -74.01, 128], // New York
  [34.05, -118.24, 104], // Los Angeles
  [45.52, -122.99, 121], // Hillsboro
  [37.34, -121.89, 66], // San Jose
  [47.61, -122.33, 58], // Seattle
  [39.74, -104.99, 47], // Denver
  [33.75, -84.39, 71], // Atlanta
  [25.76, -80.19, 44], // Miami
  [38.63, -90.2, 86], // St. Louis
  [33.45, -112.07, 39], // Phoenix
  [40.76, -111.89, 28], // Salt Lake City
  [43.07, -89.4, 62], // Madison
  [42.36, -71.06, 34], // Boston
  [45.32, -73.88, 196], // Beauharnois
  [43.65, -79.38, 68], // Toronto
  [49.28, -123.12, 94], // Vancouver
  [19.43, -99.13, 12, "small"], // Mexico City
  [-23.55, -46.63, 29, "small"], // Sao Paulo
  [-34.6, -58.38, 11, "small"], // Buenos Aires
  [-33.45, -70.67, 9, "small"], // Santiago
  [4.71, -74.07, 6, "small"], // Bogota
  [1.35, 103.82, 74], // Singapore
  [35.68, 139.69, 48], // Tokyo
  [37.57, 126.98, 22], // Seoul
  [22.32, 114.17, 26], // Hong Kong
  [19.08, 72.88, 31, "small"], // Mumbai
  [12.97, 77.59, 14, "small"], // Bengaluru
  [13.76, 100.5, 12, "small"], // Bangkok
  [-6.21, 106.85, 13, "small"], // Jakarta
  [14.6, 120.98, 8, "small"], // Manila
  [-33.87, 151.21, 41], // Sydney
  [-37.81, 144.96, 17], // Melbourne
  [-36.85, 174.76, 9, "small"], // Auckland
  [25.2, 55.27, 19, "small"], // Dubai
  [32.09, 34.78, 14, "small"], // Tel Aviv
  [-26.2, 28.05, 13, "small"], // Johannesburg
  [-33.92, 18.42, 7, "small"], // Cape Town
  [6.52, 3.38, 5, "small"], // Lagos
  [30.04, 31.24, 4, "small"], // Cairo
];

/** Homes and small hosts, scattered around a centre: lat, lon, spread in degrees, nodes. */
const SCATTER: readonly (readonly [number, number, number, number])[] = [
  [51.2, 9.8, 3.2, 196],
  [52.2, 5.4, 1.1, 58],
  [47.0, 2.6, 2.6, 74],
  [52.6, -1.6, 1.7, 82],
  [40.2, -4.0, 2.6, 34],
  [44.2, 11.4, 2.0, 36],
  [51.0, 19.0, 2.4, 52],
  [58.5, 15.5, 2.4, 30],
  [46.8, 24.5, 2.4, 26],
  [40.6, -76.5, 3.2, 84],
  [41.4, -87.5, 3.8, 76],
  [33.6, -83.5, 3.4, 52],
  [32.0, -97.5, 3.0, 44],
  [36.6, -119.4, 2.6, 46],
  [46.6, -121.8, 2.0, 28],
  [45.4, -75.0, 2.6, 26],
  [-28.5, 151.0, 3.0, 16],
  [35.6, 137.2, 1.8, 14],
  [22.0, 78.5, 4.0, 14],
];

function generator(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function fixtureNetwork(seed = 7): GlobeNode[] {
  const random = generator(seed);
  const hex = () => Array.from({ length: 64 }, () => Math.floor(random() * 16).toString(16)).join("");
  const tier = (lean?: "big" | "small"): Tier => {
    const x = random();
    if (lean === "big") return x < 0.3 ? "cumulus" : x < 0.58 ? "nimbus" : "stratus";
    if (lean === "small") return x < 0.8 ? "cumulus" : x < 0.95 ? "nimbus" : "stratus";
    return x < 0.56 ? "cumulus" : x < 0.82 ? "nimbus" : "stratus";
  };
  const nodes: GlobeNode[] = [];
  const add = (lat: number, lon: number, t: Tier) =>
    nodes.push({ id: `${hex()}:${Math.floor(random() * 3)}`, lat, lon, tier: t });
  for (const [lat, lon, count, lean] of PLACES) for (let n = 0; n < count * 0.84; n++) add(lat, lon, tier(lean));
  const bell = () => Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());
  for (const [lat, lon, spread, count] of SCATTER) {
    for (let n = 0; n < count; n++) {
      const y = Math.round((lat + bell() * spread * 0.6) * 100) / 100;
      const x = Math.round((lon + bell() * spread) * 100) / 100;
      add(y, x, tier("small"));
    }
  }
  return nodes;
}

/** Produces blocks the way the chain does: one producer, one payee per tier, a dozen check-ins. */
export function blockMaker(nodes: readonly GlobeNode[], seed = 21): (starts?: number) => GlobeBlockEvent {
  const random = generator(seed);
  const any = (from: readonly GlobeNode[]) => from[Math.floor(random() * from.length)]!;
  const tiers = {
    cumulus: nodes.filter((n) => n.tier === "cumulus"),
    nimbus: nodes.filter((n) => n.tier === "nimbus"),
    stratus: nodes.filter((n) => n.tier === "stratus"),
  };
  let height = 2_996_930;
  return (starts = random() < 0.25 ? 1 : 0) => ({
    height: height++,
    producer: any(nodes).id,
    payees: (["cumulus", "nimbus", "stratus"] as const).map((tier) => ({ tier, id: any(tiers[tier]).id })),
    confirms: Array.from({ length: 9 + Math.floor(random() * 12) }, () => any(nodes).id),
    starts: Array.from({ length: starts }, () => any(nodes).id),
  });
}
