/**
 * Decides what the map is made of: which addresses become stars, which small ones are folded together,
 * and which flows run between them. Then weighs it: how much moved along each flow within a time
 * window and above a minimum.
 *
 * The two steps are separate on purpose. The structure only changes when more history is read or a
 * fold is opened, so stars keep their places while filters and the replay change the weights.
 */
import { entry } from "./entry";
import { PROTOCOL, SHIELDED, type Transfer } from "./ledger";

export type StarKind = "address" | "protocol" | "shielded" | "fold";

export interface Star {
  id: string;
  kind: StarKind;
  /** its history has been read */
  hub: boolean;
  /** the expanded star it is placed around; null for the centre of the map */
  home: string | null;
  /** the other expanded stars it deals with */
  bridges: string[];
  /** folded addresses, largest first */
  members: string[];
  /** 1 only pays its home, -1 only gets paid by it */
  balance: number;
  /** FLUX moved to and from it, over all the history read */
  volume: number;
  /** time of its latest transfer */
  last: number;
}

/** Money moving one way between two stars; `from` and `to` index into `stars`. */
export interface Flow {
  from: number;
  to: number;
}

export interface Structure {
  focus: string;
  stars: Star[];
  indexOf: ReadonlyMap<string, number>;
  flows: Flow[];
  transfers: readonly Transfer[];
  /** per transfer, the flow it is part of; -1 when it is not on the map */
  flowOf: Int32Array;
  /** per transfer, the relationship (two addresses, either direction) it belongs to; -1 as above */
  pairOf: Int32Array;
  pairs: number;
  /** the fold an address is in */
  foldOf: ReadonlyMap<string, string>;
}

export interface StructureOptions {
  focus: string;
  /** addresses whose history has been read, in the order they were opened */
  hubs: readonly string[];
  /** include block rewards */
  rewards: boolean;
  /** how many counterparties a hub shows before the rest are folded */
  limit: (hub: string) => number;
  /** stars that never fold: they are on the map already, or were picked by hand */
  keep: ReadonlySet<string>;
  /** addresses with a known role, which never fold either */
  isLandmark: (address: string) => boolean;
}

/** Folding fewer than this many hides more than it tidies. */
const SMALLEST_FOLD = 3;

export const foldId = (hub: string, side: "in" | "out") => `fold:${side}:${hub}`;

export const kindOf = (id: string): StarKind =>
  id === PROTOCOL ? "protocol" : id === SHIELDED ? "shielded" : id.startsWith("fold:") ? "fold" : "address";

interface Dealings {
  /** FLUX the counterparty paid the hub, and got from it */
  paid: number;
  got: number;
  last: number;
}

const total = (d: Dealings) => d.paid + d.got;
const lean = (d: Dealings) => (total(d) > 0 ? (d.paid - d.got) / total(d) : 0);

export function buildStructure(transfers: readonly Transfer[], options: StructureOptions): Structure {
  const { focus, rewards, limit, keep, isLandmark } = options;
  const hubs = [focus, ...options.hubs.filter((hub) => hub !== focus)];
  const read = new Set(options.hubs);
  const isHub = new Set(hubs);
  const shown = (t: Transfer) => rewards || t.from !== PROTOCOL;

  // Who each hub deals with, and which hubs each address deals with.
  const dealings = new Map<string, Map<string, Dealings>>(hubs.map((hub) => [hub, new Map()]));
  const hubsOf = new Map<string, Set<string>>();
  const note = (hub: string, party: string, t: Transfer, paid: boolean) => {
    const book = dealings.get(hub);
    if (!book) return;
    const dealing = entry(book, party, () => ({ paid: 0, got: 0, last: 0 }));
    if (paid) dealing.paid += t.flux;
    else dealing.got += t.flux;
    dealing.last = Math.max(dealing.last, t.time);
    entry(hubsOf, party, () => new Set<string>()).add(hub);
  };
  for (const t of transfers) {
    if (!shown(t)) continue;
    note(t.to, t.from, t, true);
    note(t.from, t.to, t, false);
  }

  const stars: Star[] = [];
  const indexOf = new Map<string, number>();
  const foldOf = new Map<string, string>();
  const add = (star: Star) => {
    indexOf.set(star.id, stars.length);
    stars.push(star);
  };

  hubs.forEach((hub, order) => {
    // A hub belongs to the earlier hub it deals with most.
    let home: string | null = null;
    let most = -1;
    for (const earlier of hubs.slice(0, order)) {
      const known = dealings.get(earlier)?.get(hub);
      if (known && total(known) > most) {
        most = total(known);
        home = earlier;
      }
    }
    if (order > 0) home ??= focus;
    const book = dealings.get(hub)!;
    const entries = [...book.values()];
    const dealing = home ? dealings.get(home)?.get(hub) : undefined;
    add({
      id: hub,
      kind: kindOf(hub),
      hub: read.has(hub),
      home,
      bridges: hubs.filter((other) => other !== home && book.has(other)),
      members: [],
      balance: dealing ? lean(dealing) : 0,
      volume: entries.reduce((sum, d) => sum + total(d), 0),
      last: entries.reduce((latest, d) => Math.max(latest, d.last), 0),
    });
  });

  const leaves = new Map<string, Star>();
  /** what each leaf moved with the hub it is placed around */
  const atHome = new Map<string, number>();
  const folds: Star[] = [];
  for (const hub of hubs) {
    const parties = [...dealings.get(hub)!].sort(([a, x], [b, y]) => total(y) - total(x) || (a < b ? -1 : 1));
    // An address that deals with two hubs ties the map together, so it always gets its own star.
    const special = (party: string) =>
      isHub.has(party) ||
      keep.has(party) ||
      isLandmark(party) ||
      kindOf(party) !== "address" ||
      hubsOf.get(party)!.size > 1;
    const room = limit(hub);
    const small = parties.filter(([party], rank) => rank >= room && !special(party));
    const folded = {
      in: small.filter(([, dealing]) => lean(dealing) >= 0),
      out: small.filter(([, dealing]) => lean(dealing) < 0),
    };
    if (folded.in.length < SMALLEST_FOLD) folded.in = [];
    if (folded.out.length < SMALLEST_FOLD) folded.out = [];
    const hidden = new Set([...folded.in, ...folded.out].map(([party]) => party));

    for (const [party, dealing] of parties) {
      if (hidden.has(party) || isHub.has(party)) continue;
      const known = leaves.get(party);
      if (known) {
        // Placed around the hub it deals with most, leaning towards the others.
        if (total(dealing) > atHome.get(party)!) {
          known.bridges.push(known.home!);
          known.home = hub;
          known.balance = lean(dealing);
          atHome.set(party, total(dealing));
        } else known.bridges.push(hub);
        known.volume += total(dealing);
        known.last = Math.max(known.last, dealing.last);
        continue;
      }
      atHome.set(party, total(dealing));
      leaves.set(party, {
        id: party,
        kind: kindOf(party),
        hub: false,
        home: hub,
        bridges: [],
        members: [],
        balance: lean(dealing),
        volume: total(dealing),
        last: dealing.last,
      });
    }

    for (const side of ["in", "out"] as const) {
      const members = folded[side];
      if (members.length === 0) continue;
      const id = foldId(hub, side);
      for (const [party] of members) foldOf.set(party, id);
      folds.push({
        id,
        kind: "fold",
        hub: false,
        home: hub,
        bridges: [],
        members: members.map(([party]) => party),
        balance: side === "in" ? 1 : -1,
        volume: members.reduce((sum, [, dealing]) => sum + total(dealing), 0),
        last: members.reduce((latest, [, dealing]) => Math.max(latest, dealing.last), 0),
      });
    }
  }
  for (const star of [...leaves.values()].sort((a, b) => b.volume - a.volume || (a.id < b.id ? -1 : 1))) add(star);
  for (const star of folds) add(star);

  const starOf = (party: string) => indexOf.get(foldOf.get(party) ?? party);
  const flows: Flow[] = [];
  const flowKeys = new Map<number, number>();
  const pairKeys = new Map<string, number>();
  const flowOf = new Int32Array(transfers.length).fill(-1);
  const pairOf = new Int32Array(transfers.length).fill(-1);
  transfers.forEach((t, i) => {
    if (!shown(t)) return;
    const from = starOf(t.from);
    const to = starOf(t.to);
    if (from === undefined || to === undefined) return;
    const key = from * stars.length + to;
    const flow = entry(flowKeys, key, () => flows.push({ from, to }) - 1);
    flowOf[i] = flow;
    const name = t.from < t.to ? `${t.from}|${t.to}` : `${t.to}|${t.from}`;
    const pair = entry(pairKeys, name, () => pairKeys.size);
    pairOf[i] = pair;
  });

  return { focus, stars, indexOf, flows, transfers, flowOf, pairOf, pairs: pairKeys.size, foldOf };
}

/** What part of the map to weigh. */
export interface Filter {
  /** time window in unix seconds, both ends included; null for everything */
  window: { from: number; to: number } | null;
  /** hide relationships that moved less than this, in zatoshis */
  min: bigint;
}

export interface FlowWeight {
  value: bigint;
  flux: number;
  count: number;
  first: number;
  last: number;
  estimated: boolean;
}

export interface StarWeight {
  received: bigint;
  sent: bigint;
  /** FLUX moved to and from it */
  flux: number;
  count: number;
  first: number;
  last: number;
  /** folded addresses that pass the filter */
  members: number;
}

export interface Weights {
  /** by flow index */
  flows: FlowWeight[];
  /** by star index */
  stars: StarWeight[];
  /** per transfer, 1 when it passes the filter */
  passes: Uint8Array;
  totals: { value: bigint; transfers: number; relationships: number };
}

export function weigh(structure: Structure, filter: Filter): Weights {
  const { transfers, flowOf, pairOf } = structure;
  const { window, min } = filter;
  const passes = new Uint8Array(transfers.length);
  const pairTotals = new Array<bigint>(structure.pairs).fill(0n);
  transfers.forEach((t, i) => {
    if (flowOf[i]! < 0 || (window && (t.time < window.from || t.time > window.to))) return;
    passes[i] = 1;
    pairTotals[pairOf[i]!]! += t.value;
  });

  const flows: FlowWeight[] = structure.flows.map(() => ({
    value: 0n,
    flux: 0,
    count: 0,
    first: 0,
    last: 0,
    estimated: false,
  }));
  const stars: StarWeight[] = structure.stars.map(() => ({
    received: 0n,
    sent: 0n,
    flux: 0,
    count: 0,
    first: 0,
    last: 0,
    members: 0,
  }));
  const totals = { value: 0n, transfers: 0, relationships: 0 };
  const seenPairs = new Uint8Array(structure.pairs);

  transfers.forEach((t, i) => {
    if (!passes[i]) return;
    const pair = pairOf[i]!;
    if (pairTotals[pair]! < min) {
      passes[i] = 0;
      return;
    }
    const { from, to } = structure.flows[flowOf[i]!]!;
    const flow = flows[flowOf[i]!]!;
    flow.value += t.value;
    flow.estimated ||= t.estimated;
    stars[from]!.sent += t.value;
    stars[to]!.received += t.value;
    // Transfers come oldest first, so the first one seen is the first there was.
    for (const weight of [flow, stars[from]!, stars[to]!]) {
      weight.flux += t.flux;
      weight.count++;
      weight.first ||= t.time;
      weight.last = t.time;
    }
    totals.value += t.value;
    totals.transfers++;
    if (!seenPairs[pair]) {
      seenPairs[pair] = 1;
      totals.relationships++;
      for (const end of [from, to]) if (structure.stars[end]!.kind === "fold") stars[end]!.members++;
    }
  });
  return { flows, stars, passes, totals };
}

/** Everything one address paid another. */
export interface Payment {
  from: string;
  to: string;
  value: bigint;
  count: number;
  first: number;
  last: number;
  estimated: boolean;
}

/** Who paid whom, folded addresses included, largest first. */
export function payments(structure: Structure, passes: Uint8Array): Payment[] {
  const found = new Map<string, Payment>();
  structure.transfers.forEach((t, i) => {
    if (!passes[i]) return;
    const key = `${t.from}>${t.to}`;
    const p = entry(found, key, () => ({
      from: t.from,
      to: t.to,
      value: 0n,
      count: 0,
      first: t.time,
      last: t.time,
      estimated: false,
    }));
    p.value += t.value;
    p.count++;
    p.last = t.time;
    p.estimated ||= t.estimated;
  });
  return [...found.values()].sort((x, y) => (y.value > x.value ? 1 : y.value < x.value ? -1 : 0));
}

/** The transfers of one star, or between two, that pass the filter; newest first. */
export function transfersOf(structure: Structure, passes: Uint8Array, star: string, other?: string): Transfer[] {
  const a = structure.indexOf.get(star);
  const b = other === undefined ? undefined : structure.indexOf.get(other);
  if (a === undefined || (other !== undefined && b === undefined)) return [];
  const found: Transfer[] = [];
  for (let i = structure.transfers.length - 1; i >= 0; i--) {
    if (!passes[i]) continue;
    const { from, to } = structure.flows[structure.flowOf[i]!]!;
    const touches = from === a || to === a;
    if (touches && (b === undefined || from === b || to === b)) found.push(structure.transfers[i]!);
  }
  return found;
}
