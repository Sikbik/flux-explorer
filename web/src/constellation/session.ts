/**
 * One map being explored: which addresses are open, what is filtered and selected, and where every
 * star is. It knows nothing about React or drawing. Each change publishes a new immutable snapshot.
 */
import { type ChainSource, SourceError } from "@/data/contract";
import { addressLabel } from "@/lib/labels";
import { readHistory } from "./history";
import { type Axis, arrange, type Body, type Point } from "./layout";
import { type Coverage, Ledger, PROTOCOL, SHIELDED } from "./ledger";
import { type Fleet, footprint, LETTERS, starRadius } from "./look";
import { buildStructure, type Filter, type Star, type Structure, type Weights, weigh } from "./structure";
import { type Span, spanOf } from "./timeline";

export interface Expansion {
  state: "loading" | "ready" | "error";
  /** transactions read so far */
  read: number;
  error: unknown;
  coverage: Coverage | null;
}

export type Selection = { type: "star"; id: string } | { type: "link"; a: string; b: string };

export interface Snapshot {
  focus: string;
  axis: Axis;
  structure: Structure;
  weights: Weights;
  /** weights with no filter, which sizes are measured against */
  whole: Weights;
  places: ReadonlyMap<string, Point>;
  /** Greek letters for the addresses that dealt most with the centre */
  letters: ReadonlyMap<string, string>;
  /** the time everything on the map covers */
  span: Span | null;
  filter: Filter;
  rewards: boolean;
  selection: Selection | null;
  expansions: ReadonlyMap<string, Expansion>;
  fleets: ReadonlyMap<string, Fleet>;
}

export interface SessionOptions {
  source: ChainSource;
  focus: string;
  axis: Axis;
  /** counterparties shown around the centre, and around every other opened star */
  room?: { centre: number; others: number };
  fleets?: ReadonlyMap<string, Fleet>;
  /** transactions to read per address */
  depth?: { enough: number; atMost: number };
  /** makes the map this much wider than usual, for low, wide places */
  widen?: number;
}

export const ROOMY = { centre: 28, others: 16 };
export const COMPACT = { centre: 14, others: 9 };
/** A slow source gets to show what it has after this long. */
const PATIENCE_MS = 1400;
/** How many addresses come out of a fold at a time. */
export const UNFOLD_STEP = 16;

const NO_FILTER: Filter = { window: null, min: 0n };
/** Where the special stars like to be: rewards come from above, the shielded pool lies below. */
const BEARINGS: Record<string, number> = { [PROTOCOL]: -Math.PI / 2, [SHIELDED]: Math.PI / 2 };

export class Session {
  readonly source: ChainSource;
  private readonly options: SessionOptions;
  private focus: string;
  private ledger = new Ledger();
  /** opened addresses, in order */
  private hubs: string[] = [];
  private keep = new Set<string>();
  private places = new Map<string, Point>();
  private rewards = false;
  private filter: Filter = NO_FILTER;
  private selection: Selection | null = null;
  private fleets: ReadonlyMap<string, Fleet>;
  private expansions = new Map<string, Expansion>();
  private readonly reading = new Map<string, AbortController>();
  private readonly listeners = new Set<() => void>();
  private snapshot: Snapshot;

  constructor(options: SessionOptions) {
    this.options = options;
    this.source = options.source;
    this.focus = options.focus;
    this.fleets = options.fleets ?? new Map();
    this.snapshot = this.build();
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  readonly getSnapshot = (): Snapshot => this.snapshot;

  get centre(): string {
    return this.focus;
  }

  /** Reads an address's latest transactions and adds everyone it dealt with. */
  open(address: string): Promise<void> {
    if (this.hubs.includes(address) || this.reading.has(address)) return Promise.resolve();
    return this.read(address, null);
  }

  /** Reads the next stretch of an open address's history. */
  readOlder(address: string): Promise<void> {
    const coverage = this.ledger.coverage(address);
    if (!coverage || coverage.complete || this.reading.has(address)) return Promise.resolve();
    return this.read(address, coverage.cursor);
  }

  /** After a failure: reads on from where it stopped. */
  retry(address: string): Promise<void> {
    return this.hubs.includes(address) ? this.readOlder(address) : this.open(address);
  }

  /** Closes an address again: its history is dropped, and with it the stars only it knew. */
  close(address: string): void {
    if (address === this.focus) return;
    this.reading.get(address)?.abort();
    this.reading.delete(address);
    this.ledger.forget(address);
    this.hubs = this.hubs.filter((hub) => hub !== address);
    this.expansions.delete(address);
    this.keep.add(address);
    this.rebuild();
  }

  /** Brings the largest addresses out of a fold. */
  unfold(fold: string, count = UNFOLD_STEP): void {
    const star = this.snapshot.structure.stars[this.snapshot.structure.indexOf.get(fold) ?? -1];
    if (!star) return;
    for (const member of star.members.slice(0, count)) this.keep.add(member);
    if (this.selection?.type === "star" && this.selection.id === fold) this.selection = null;
    this.rebuild();
  }

  /** Gives an address its own star, when it is on the map but folded. */
  pull(address: string): void {
    if (!this.snapshot.structure.foldOf.has(address)) return;
    this.keep.add(address);
    this.rebuild();
  }

  has(address: string): boolean {
    const { indexOf, foldOf } = this.snapshot.structure;
    return indexOf.has(address) || foldOf.has(address);
  }

  /** Makes another star the centre. Everything stays where it is; the view moves. */
  recentre(address: string): void {
    if (address === this.focus) return;
    this.keep.add(address);
    this.keep.add(this.focus);
    this.focus = address;
    this.selection = null;
    this.rebuild();
    void this.open(address);
  }

  /** Starts over from the centre alone. */
  reset(): void {
    for (const abort of this.reading.values()) abort.abort();
    this.reading.clear();
    for (const hub of this.hubs) if (hub !== this.focus) this.ledger.forget(hub);
    this.hubs = this.hubs.filter((hub) => hub === this.focus);
    for (const address of [...this.expansions.keys()]) if (address !== this.focus) this.expansions.delete(address);
    this.keep.clear();
    this.places.clear();
    this.filter = NO_FILTER;
    this.rewards = this.onlyRewards();
    this.selection = null;
    this.rebuild();
    if (this.hubs.length === 0) void this.open(this.focus);
  }

  select(selection: Selection | null): void {
    this.selection = selection;
    this.publish({ selection });
  }

  setFilter(filter: Partial<Filter>): void {
    this.filter = { ...this.filter, ...filter };
    this.publish({ filter: this.filter, weights: weigh(this.snapshot.structure, this.filter) });
  }

  setRewards(rewards: boolean): void {
    if (rewards === this.rewards) return;
    this.rewards = rewards;
    this.rebuild();
  }

  /** Says who runs FluxNodes. Moons need room, so whoever is next to a newly found operator moves over a little. */
  setFleets(fleets: ReadonlyMap<string, Fleet>): void {
    const { structure, whole } = this.snapshot;
    const before = this.fleets;
    this.fleets = fleets;
    const grown = structure.stars.filter(({ id }) => footprint(0, fleets.get(id)) > footprint(0, before.get(id)));
    this.publish(grown.length === 0 ? { fleets } : { fleets, places: this.place(structure, whole, grown) });
  }

  dispose(): void {
    for (const abort of this.reading.values()) abort.abort();
    this.reading.clear();
    this.listeners.clear();
  }

  private async read(address: string, cursor: string | null): Promise<void> {
    const abort = new AbortController();
    this.reading.set(address, abort);
    const started = performance.now();
    let read = this.expansions.get(address)?.read ?? 0;
    let shown = false;
    const note = (state: Expansion["state"], error: unknown = null) => {
      this.expansions = new Map(this.expansions).set(address, {
        state,
        read,
        error,
        coverage: this.ledger.coverage(address),
      });
    };
    note("loading");
    this.publish({ expansions: this.expansions });
    const arrive = () => {
      if (!this.hubs.includes(address)) this.hubs.push(address);
    };
    try {
      await readHistory(this.source, address, {
        cursor,
        signal: abort.signal,
        ...this.options.depth,
        onRewards: (items, all) => this.ledger.addRewards(address, items, all),
        onPage: (page) => {
          this.ledger.add(address, page);
          read = this.ledger.coverage(address)!.read;
          note("loading");
          if (!shown && page.items.length > 0 && performance.now() - started > PATIENCE_MS) {
            shown = true;
            arrive();
            this.rebuild();
          } else this.publish({ expansions: this.expansions });
        },
      });
      arrive();
      note("ready");
      if (address === this.focus && this.onlyRewards()) this.rewards = true;
    } catch (error) {
      if (abort.signal.aborted) return;
      // An address nobody has used yet has no history: an empty map, not a failure.
      if (error instanceof SourceError && error.kind === "notFound") {
        this.ledger.add(address, { items: [], next: null });
        arrive();
        note("ready");
      } else {
        // What was read before the failure is still worth showing.
        if (this.ledger.coverage(address)) arrive();
        note("error", error);
      }
    } finally {
      if (this.reading.get(address) === abort) this.reading.delete(address);
    }
    if (!abort.signal.aborted) this.rebuild();
  }

  /** An address like the dev fund is paid by every block. Without rewards its map would be empty. */
  private onlyRewards(): boolean {
    const transfers = this.ledger.transfers();
    return transfers.length > 0 && transfers.every((t) => t.from === PROTOCOL);
  }

  private rebuild(): void {
    this.snapshot = this.build();
    for (const listener of this.listeners) listener();
  }

  private publish(change: Partial<Snapshot>): void {
    this.snapshot = { ...this.snapshot, ...change };
    for (const listener of this.listeners) listener();
  }

  private build(): Snapshot {
    const room = this.options.room ?? ROOMY;
    const transfers = this.ledger.transfers();
    const structure = buildStructure(transfers, {
      focus: this.focus,
      hubs: this.hubs,
      rewards: this.rewards,
      limit: (hub) => (hub === this.focus ? room.centre : room.others),
      keep: this.keep,
      isLandmark: (address) => addressLabel(address) !== null,
    });
    // A star that was shown stays shown, however the ranking changes as more history is read.
    for (const star of structure.stars) if (star.kind !== "fold") this.keep.add(star.id);

    const whole = weigh(structure, NO_FILTER);
    const places = this.place(structure, whole);
    const selection = this.selection && stillThere(this.selection, structure) ? this.selection : null;
    this.selection = selection;
    return {
      focus: this.focus,
      axis: this.options.axis,
      structure,
      weights: this.filter === NO_FILTER ? whole : weigh(structure, this.filter),
      whole,
      places,
      letters: letter(structure, whole),
      span: spanOf(transfers, (i) => structure.flowOf[i]! >= 0),
      filter: this.filter,
      rewards: this.rewards,
      selection,
      expansions: this.expansions,
      fleets: this.fleets,
    };
  }

  /** Gives every star a place. Those that have one keep it, but for a nudge where something new needs room. */
  private place(structure: Structure, whole: Weights, grown: readonly Star[] = []): Map<string, Point> {
    const most = largest(whole);
    const bodies: Body[] = structure.stars.map((star, i) => ({
      id: star.id,
      r: footprint(starRadius(star, whole.stars[i]!.flux, most), this.fleets.get(star.id)),
      home: star.home,
      hub: star.hub || star.home === null,
      balance: star.balance,
      volume: star.volume,
      last: star.last,
      bridges: star.bridges,
      fold: star.kind === "fold",
      bearing: BEARINGS[star.id],
      grown: grown.includes(star),
    }));
    const placed = new Map([...this.places].filter(([id]) => structure.indexOf.has(id)));
    const places = arrange(bodies, placed, this.options.axis, this.options.widen);
    for (const [id, p] of places) this.places.set(id, p);
    return places;
  }
}

/** The most FLUX any one star moved. */
export const largest = (weights: Weights) => weights.stars.reduce((most, star) => Math.max(most, star.flux), 0);

function letter(structure: Structure, whole: Weights): Map<string, string> {
  const centre = structure.indexOf.get(structure.focus);
  const exchanged = new Map<string, number>();
  structure.flows.forEach(({ from, to }, i) => {
    if (from !== centre && to !== centre) return;
    const star = structure.stars[from === centre ? to : from]!;
    if (star.kind === "address") exchanged.set(star.id, (exchanged.get(star.id) ?? 0) + whole.flows[i]!.flux);
  });
  const ranked = [...exchanged].sort(([a, x], [b, y]) => y - x || (a < b ? -1 : 1));
  return new Map(ranked.slice(0, LETTERS.length).map(([id], i) => [id, LETTERS[i]!]));
}

function stillThere(selection: Selection, { indexOf }: Structure): boolean {
  return selection.type === "star" ? indexOf.has(selection.id) : indexOf.has(selection.a) && indexOf.has(selection.b);
}
