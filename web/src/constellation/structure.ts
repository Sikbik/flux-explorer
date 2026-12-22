/**
 * What the map is made of: a star for everyone within reach, a bubble for the small counterparties of an opened
 * star, and the flows that run between them. Then it weighs them: how much moved along each flow within a time
 * window and above a minimum.
 *
 * The two steps are separate on purpose. The structure only changes when more is known or a fold is opened, so
 * stars keep their places while filters and the replay change the weights.
 */
import { entry } from "./entry";
import { byTime, type Circle, type Ledger, type Lump, PROTOCOL, SHIELDED, type Tie, type Transfer } from "./ledger";
import { comeTo, goneFrom, type Reach, type Side } from "./reach";

export type StarKind = "address" | "protocol" | "shielded" | "fold";

export interface Star {
  id: string;
  kind: StarKind;
  /** steps from the centre */
  hop: number;
  /** -1 where money comes from, 1 where it goes to, 0 for the centre */
  side: Side;
  /** the star one hop closer to the centre that it belongs to; null for the centre */
  home: string | null;
  /** the centre, or opened by hand */
  hub: boolean;
  /** its counterparties are shown */
  followed: boolean;
  /** it deals with so many others that the walk stopped here */
  busy: boolean;
  /** with how many others it deals; null while that is not known */
  circle: Circle | null;
  /** what it holds, where the source has said so along the way */
  balance: bigint | null;
  /** folded addresses, largest first */
  members: string[];
  /** counterparties it has that are neither stars nor folded here */
  more: number;
}

/**
 * What a flow means. "trail": the tie that put a star on the map, in the direction the map follows. "back": the
 * same two, the other way. "cross": a tie between stars that belong to others.
 */
export type FlowRole = "trail" | "back" | "cross";

/** Money moving one way between two stars; `from` and `to` index into `stars`. */
export interface Flow {
  from: number;
  to: number;
  role: FlowRole;
  /** towards the centre, not away from it */
  inward: boolean;
}

/** A relationship on the map: two addresses, either direction. */
export interface Strand {
  tie: Tie;
  /** the flows it is part of, from its `a` to its `b` and back; -1 for none */
  paid: number;
  back: number;
}

export interface Structure {
  focus: string;
  stars: Star[];
  indexOf: ReadonlyMap<string, number>;
  /** the fold an address is in */
  foldOf: ReadonlyMap<string, string>;
  flows: Flow[];
  strands: Strand[];
  /** the single transactions on the map, oldest first */
  transfers: readonly Transfer[];
  /** per transfer, the flow and the strand it is part of */
  flowOf: Int32Array;
  strandOf: Int32Array;
  /** and the sums whose transactions nobody read, with the strand of each */
  lumps: readonly Lump[];
  lumpOf: Int32Array;
  /** the flows of star i are touching[starts[i]] up to touching[starts[i + 1]] */
  starts: Int32Array;
  touching: Int32Array;
}

export const foldId = (hub: string, side: "in" | "out") => `fold:${side}:${hub}`;

export const kindOf = (id: string): StarKind =>
  id === PROTOCOL ? "protocol" : id === SHIELDED ? "shielded" : id.startsWith("fold:") ? "fold" : "address";

export function buildStructure(ledger: Pick<Ledger, "knows" | "book" | "circle" | "balance">, reach: Reach): Structure {
  const { found } = reach;
  const stars: Star[] = [];
  const indexOf = new Map<string, number>();
  const foldOf = new Map<string, string>();
  const add = (star: Star) => {
    indexOf.set(star.id, stars.length);
    stars.push(star);
  };
  let focus = "";
  for (const one of [...found.values()].sort((x, y) => x.hop - y.hop || y.strength - x.strength)) {
    if (one.hop === 0) focus = one.id;
    const { id, hop, side, home, followed, busy } = one;
    add({
      id,
      kind: kindOf(id),
      hop,
      side,
      home,
      hub: one.byHand,
      followed,
      busy: busy && !followed,
      circle: ledger.circle(id),
      balance: ledger.balance(id),
      members: [],
      more: 0,
    });
  }
  for (const { id, hop, side, rest, byHand } of found.values()) {
    if (!byHand) continue;
    const book = ledger.book(id);
    const payers = (other: string) => comeTo(book.get(other)!, id) >= goneFrom(book.get(other)!, id);
    for (const [end, members] of [
      ["in", rest.filter((other) => payers(other))],
      ["out", rest.filter((other) => !payers(other))],
    ] as const) {
      if (members.length === 0) continue;
      const fold = foldId(id, end);
      for (const member of members) foldOf.set(member, fold);
      add({
        id: fold,
        kind: "fold",
        hop: hop + 1,
        side: side || (end === "in" ? -1 : 1),
        home: id,
        hub: false,
        followed: false,
        busy: false,
        circle: null,
        balance: null,
        members,
        more: 0,
      });
    }
  }

  const flows: Flow[] = [];
  const flowKeys = new Map<number, number>();
  const strands: Strand[] = [];
  const flowOf = (from: number, to: number, alone: boolean) =>
    entry(flowKeys, from * stars.length + to, () => {
      const one = stars[from]!;
      const other = stars[to]!;
      const inward = one.hop > other.hop;
      const [outer, inner] = inward ? [one, other] : [other, one];
      // Around opened stars both directions count, elsewhere only the one that is followed, unless there is no other.
      const both = alone || (inner.hub && (inner.hop > 0 || reach.way === "both"));
      const against = !both && inward !== outer.side < 0;
      const role = outer.home !== inner.id ? "cross" : against ? "back" : "trail";
      return flows.push({ from, to, role, inward }) - 1;
    });
  const link = (tie: Tie, from: number, to: number) => {
    const [paid, back] = [tie.paid > 0, tie.back > 0];
    strands.push({ tie, paid: paid ? flowOf(from, to, !back) : -1, back: back ? flowOf(to, from, !paid) : -1 });
  };
  for (const { id, home } of found.values()) {
    const index = indexOf.get(id)!;
    if (!ledger.knows(id)) {
      // Ties of someone who was not asked would tell half the story. The one that brought it here is always there.
      const tie = home !== null && !ledger.knows(home) ? ledger.book(id).get(home) : undefined;
      if (tie) link(tie, indexOf.get(tie.a)!, indexOf.get(tie.b)!);
      continue;
    }
    let here = 0;
    for (const [other, tie] of ledger.book(id)) {
      const fold = foldOf.get(other);
      // A fold stands for the counterparties of one star, not for everyone's dealings with them.
      const at = indexOf.get(other) ?? (fold && stars[indexOf.get(fold)!]!.home === id ? indexOf.get(fold) : undefined);
      if (at === undefined) continue;
      if (kindOf(other) === "address") here++;
      // Both may name the tie. It is one all the same.
      if (found.has(other) && ledger.knows(other) && other < id) continue;
      if (tie.a === id) link(tie, index, at);
      else link(tie, at, index);
    }
    stars[index]!.more = Math.max(0, (stars[index]!.circle?.total ?? 0) - here);
  }

  const listed: { transfer: Transfer; flow: number; strand: number }[] = [];
  strands.forEach(({ tie, paid, back }, strand) => {
    for (const transfer of tie.transfers) {
      const flow = transfer.from === tie.a ? paid : back;
      if (flow >= 0) listed.push({ transfer, flow, strand });
    }
  });
  listed.sort((x, y) => byTime(x.transfer, y.transfer));

  const lumps = strands.flatMap(({ tie }, strand) => tie.lumps.map((lump) => ({ lump, strand })));

  const starts = new Int32Array(stars.length + 1);
  for (const { from, to } of flows) {
    starts[from + 1]!++;
    starts[to + 1]!++;
  }
  for (let i = 0; i < stars.length; i++) starts[i + 1]! += starts[i]!;
  const touching = new Int32Array(flows.length * 2);
  const filled = starts.slice();
  flows.forEach(({ from, to }, i) => {
    touching[filled[from]!++] = i;
    touching[filled[to]!++] = i;
  });

  return {
    focus,
    stars,
    indexOf,
    foldOf,
    flows,
    strands,
    transfers: listed.map(({ transfer }) => transfer),
    flowOf: Int32Array.from(listed, ({ flow }) => flow),
    strandOf: Int32Array.from(listed, ({ strand }) => strand),
    lumps: lumps.map(({ lump }) => lump),
    lumpOf: Int32Array.from(lumps, ({ strand }) => strand),
    starts,
    touching,
  };
}

/** What part of the map to weigh. */
export interface Filter {
  /** time window in unix seconds, both ends included; null for everything */
  window: { from: number; to: number } | null;
  /** hide relationships that moved less than this, in zatoshis */
  min: bigint;
}

export interface Weight {
  /** FLUX as a float, for sizes */
  flux: number;
  /** transactions */
  count: number;
  first: number;
  last: number;
  /** contains even shares of larger amounts */
  estimated: boolean;
  /** more may have moved in the time window: some of its money moved on dates that nobody read */
  open: boolean;
}

export interface FlowWeight extends Weight {
  value: bigint;
  /** transactions that moved money both ways, so the flow back counts them as well */
  shared: number;
}

export interface StarWeight extends Weight {
  received: bigint;
  sent: bigint;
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
  /** per lump: whether it lies in the window. Partly means that nobody knows how much of it does. */
  lumps: Uint8Array;
  totals: { value: bigint; transfers: number; relationships: number; open: number };
}

export const LUMP = { out: 0, in: 1, partly: 2 } as const;

const nothing = (): Weight => ({ flux: 0, count: 0, first: 0, last: 0, estimated: false, open: false });

const reachOut = (weight: Weight, first: number, last: number) => {
  weight.first = weight.first === 0 ? first : Math.min(weight.first, first);
  weight.last = Math.max(weight.last, last);
};

export function weigh(structure: Structure, filter: Filter): Weights {
  const { transfers, flowOf, strandOf, strands, lumpOf } = structure;
  const { window, min } = filter;
  const passes = new Uint8Array(transfers.length);
  const lumps = new Uint8Array(structure.lumps.length);
  const sums: bigint[] = new Array(strands.length).fill(0n);

  // First what each relationship moved in the window, to compare it with the minimum.
  const shown = new Uint8Array(strands.length);
  transfers.forEach((t, i) => {
    if (window && (t.time < window.from || t.time > window.to)) return;
    passes[i] = 1;
    const strand = strandOf[i]!;
    sums[strand]! += t.value;
    shown[strand] = 1;
  });
  structure.lumps.forEach((lump, i) => {
    if (window && (lump.last < window.from || lump.first > window.to)) return;
    lumps[i] = !window || (lump.first >= window.from && lump.last <= window.to) ? LUMP.in : LUMP.partly;
    const strand = lumpOf[i]!;
    sums[strand]! += lump.paid + lump.back;
    shown[strand] = 1;
  });
  if (min > 0n) for (let i = 0; i < strands.length; i++) if (sums[i]! < min) shown[i] = 0;

  const flows: FlowWeight[] = structure.flows.map(() => ({ ...nothing(), value: 0n, shared: 0 }));
  const stars: StarWeight[] = structure.stars.map(() => ({ ...nothing(), received: 0n, sent: 0n, members: 0 }));
  const totals = { value: 0n, transfers: 0, relationships: 0, open: 0 };

  transfers.forEach((t, i) => {
    if (!shown[strandOf[i]!]) passes[i] = 0;
    if (!passes[i]) return;
    const flow = flows[flowOf[i]!]!;
    flow.value += t.value;
    flow.flux += t.flux;
    flow.count++;
    flow.estimated ||= t.estimated;
    // Transfers come oldest first, so the first one seen is the first there was.
    flow.first ||= t.time;
    flow.last = t.time;
  });
  strands.forEach(({ tie }, i) => {
    if (!shown[i]) return;
    totals.relationships++;
    for (const end of [structure.indexOf.get(tie.a), structure.indexOf.get(tie.b)]) if (end === undefined) folded(i);
  });
  let open = -1;
  structure.lumps.forEach((lump, i) => {
    const strand = lumpOf[i]!;
    if (!shown[strand]) lumps[i] = LUMP.out;
    if (lumps[i] === LUMP.out) return;
    const { paid, back } = strands[strand]!;
    const whole = lumps[i] === LUMP.in;
    // Those of one strand follow each other, and a strand counts once.
    if (!whole && open !== strand) totals.open++;
    if (!whole) open = strand;
    for (const [at, value] of [
      [paid, lump.paid],
      [back, lump.back],
    ] as const) {
      if (at < 0) continue;
      const flow = flows[at]!;
      flow.open ||= !whole;
      if (!whole || value === 0n) continue;
      flow.value += value;
      flow.flux += Number(value) / 1e8;
      flow.count += lump.count;
      // A lump that ran both ways is in both flows, but its transactions are not twice as many.
      if (lump.paid > 0n && lump.back > 0n) flow.shared += lump.count;
      reachOut(flow, lump.first, lump.last);
    }
  });

  structure.flows.forEach(({ from, to }, i) => {
    const flow = flows[i]!;
    if (flow.count === 0 && !flow.open) return;
    stars[from]!.sent += flow.value;
    stars[to]!.received += flow.value;
    const count = flow.count - flow.shared / 2;
    for (const star of [stars[from]!, stars[to]!]) {
      star.flux += flow.flux;
      star.count += count;
      star.estimated ||= flow.estimated;
      star.open ||= flow.open;
      if (flow.count > 0) reachOut(star, flow.first, flow.last);
    }
    totals.value += flow.value;
    totals.transfers += count;
  });
  return { flows, stars, passes, lumps, totals };

  function folded(strand: number) {
    const { paid, back } = strands[strand]!;
    const { from, to } = structure.flows[paid >= 0 ? paid : back]!;
    stars[structure.stars[from]!.kind === "fold" ? from : to]!.members++;
  }
}

/** Everything one address paid another. */
export interface Payment extends Weight {
  from: string;
  to: string;
  value: bigint;
  /** steps from the centre to the further one of the two */
  hop: number;
}

/** Who paid whom, folded addresses included, largest first. */
export function payments(structure: Structure, weights: Weights): Payment[] {
  const { strands, transfers, strandOf, flows, stars } = structure;
  const both = strands.map(({ tie, paid, back }): (Payment | null)[] =>
    ([paid, back] as const).map((at, way) => {
      if (at < 0) return null;
      const { from, to } = flows[at]!;
      const [payer, payee] = way === 0 ? [tie.a, tie.b] : [tie.b, tie.a];
      return { ...nothing(), from: payer, to: payee, hop: Math.max(stars[from]!.hop, stars[to]!.hop), value: 0n };
    }),
  );
  structure.lumps.forEach((lump, i) => {
    if (weights.lumps[i] === LUMP.out) return;
    for (const [way, value] of [lump.paid, lump.back].entries()) {
      const p = both[structure.lumpOf[i]!]![way];
      if (!p || value === 0n) continue;
      if (weights.lumps[i] === LUMP.partly) {
        p.open = true;
        continue;
      }
      p.value += value;
      p.flux += Number(value) / 1e8;
      p.count += lump.count;
      reachOut(p, lump.first, lump.last);
    }
  });
  transfers.forEach((t, i) => {
    if (!weights.passes[i]) return;
    const strand = strandOf[i]!;
    const p = both[strand]![t.from === strands[strand]!.tie.a ? 0 : 1]!;
    p.value += t.value;
    p.flux += t.flux;
    p.count++;
    p.estimated ||= t.estimated;
    reachOut(p, t.time, t.time);
  });
  return both
    .flat()
    .filter((p) => p !== null && (p.count > 0 || p.open))
    .sort((x, y) => (y!.value > x!.value ? 1 : y!.value < x!.value ? -1 : 0)) as Payment[];
}

/** The transactions of one star, or between two, that were read and pass the filter; newest first. */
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

/** The flows between two stars: from the first to the second, and back; -1 for none. */
export function flowsBetween(structure: Structure, a: string, b: string): [there: number, back: number] {
  const one = structure.indexOf.get(a);
  const other = structure.indexOf.get(b);
  const found: [number, number] = [-1, -1];
  if (one === undefined || other === undefined) return found;
  for (let i = structure.starts[one]!; i < structure.starts[one + 1]!; i++) {
    const at = structure.touching[i]!;
    const { from, to } = structure.flows[at]!;
    if (from === one && to === other) found[0] = at;
    if (from === other && to === one) found[1] = at;
  }
  return found;
}

/** What a star has to do with one of its neighbours on the map. */
export interface Dealing extends Weight {
  /** the other star */
  id: string;
  received: bigint;
  sent: bigint;
}

const strangers = (id: string): Dealing => ({ ...nothing(), id, received: 0n, sent: 0n });

function deal(dealing: Dealing, weight: FlowWeight, way: "received" | "sent"): void {
  dealing[way] += weight.value;
  dealing.flux += weight.flux;
  dealing.count += weight.count - weight.shared / 2;
  dealing.estimated ||= weight.estimated;
  dealing.open ||= weight.open;
  if (weight.count > 0) reachOut(dealing, weight.first, weight.last);
}

/** With whom on the map a star deals, largest first. */
export function dealingsOf(structure: Structure, weights: Weights, id: string): Dealing[] {
  const { indexOf, stars, flows, starts, touching } = structure;
  const at = indexOf.get(id);
  if (at === undefined) return [];
  const found = new Map<number, Dealing>();
  for (let i = starts[at]!; i < starts[at + 1]!; i++) {
    const { from, to } = flows[touching[i]!]!;
    const weight = weights.flows[touching[i]!]!;
    if (weight.count === 0 && !weight.open) continue;
    const other = from === at ? to : from;
    const dealing = entry(found, other, () => strangers(stars[other]!.id));
    deal(dealing, weight, from === at ? "sent" : "received");
  }
  return [...found.values()].sort((x, y) => y.flux - x.flux);
}

/** What a star sent to another and received from it. */
export function dealingWith(structure: Structure, weights: Weights, id: string, other: string): Dealing {
  const [there, back] = flowsBetween(structure, id, other);
  const dealing = strangers(other);
  if (there >= 0) deal(dealing, weights.flows[there]!, "sent");
  if (back >= 0) deal(dealing, weights.flows[back]!, "received");
  return dealing;
}

/** One step of a trail: what went from one star to the next in the direction the trail follows. */
export interface Leg extends Weight {
  /** the end further out, and the one closer to the centre */
  outer: string;
  inner: string;
  /** the money went towards the centre */
  inward: boolean;
  value: bigint;
  /** and this much went the other way */
  back: bigint;
}

/** Whether money can have come before it went on, all along these, which are in the order it went. */
export function isInOrder(steps: readonly Pick<Weight, "count" | "first" | "last">[]): boolean {
  let there = Number.NEGATIVE_INFINITY;
  for (const { count, first, last } of steps) {
    if (count === 0) continue;
    if (last < there) return false;
    there = Math.max(there, first);
  }
  return true;
}

/** The steps from a star to the centre, starting at the star. */
export function legsOf(structure: Structure, weights: Weights, id: string): Leg[] {
  const trail = trailOf(structure, id);
  const steps = trail.slice(1).map((inner, i) => ({
    outer: trail[i]!,
    inner,
    between: flowsBetween(structure, trail[i]!, inner),
  }));
  // On the side of the payers money comes in, on the other it goes out. A trail that somebody asked for can run
  // against that, or change its direction on the way. Then each step goes where more of the money went.
  const runs = (way: 0 | 1) => {
    const flows = steps.flatMap(({ between }) => weights.flows[between[way]] ?? []);
    return flows.length === steps.length && isInOrder(way === 0 ? flows : flows.toReversed());
  };
  const [usual, other] =
    structure.stars[structure.indexOf.get(id) ?? -1]?.side === -1 ? ([0, 1] as const) : ([1, 0] as const);
  const way = runs(usual) ? usual : runs(other) ? other : null;
  return steps.map(({ outer, inner, between }): Leg => {
    const went = (at: 0 | 1) => weights.flows[between[at]]?.value ?? -1n;
    const inward = (way ?? (went(usual) >= went(other) ? usual : other)) === 0;
    const [main, back] = inward ? between : [between[1], between[0]];
    const { shared: _, ...weight } = weights.flows[main] ?? { ...nothing(), value: 0n, shared: 0 };
    return { ...weight, outer, inner, inward, back: weights.flows[back]?.value ?? 0n };
  });
}

/** The stars from one to the centre, both included. */
export function trailOf({ stars, indexOf }: Structure, id: string): string[] {
  const trail: string[] = [];
  for (let at = indexOf.get(id); at !== undefined; ) {
    const { id, home } = stars[at]!;
    trail.push(id);
    at = home === null ? undefined : indexOf.get(home);
  }
  return trail;
}
