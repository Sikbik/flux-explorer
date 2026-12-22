/**
 * One map being explored: how far it goes, which addresses were opened by hand, what is filtered and selected,
 * and where every star is. It knows nothing about React or drawing. Each change publishes a new immutable
 * snapshot, made from what the ledger knows at that moment.
 */
import { type ChainSource, SourceError } from "@/data/contract";
import { addressLabel } from "@/lib/labels";
import { readHistory } from "./history";
import { type Axis, arrange, type Body, type Layout, type Point } from "./layout";
import { type Coverage, Ledger, PROTOCOL, SHIELDED } from "./ledger";
import { type Fleet, footprint, LETTERS, sizeAt, starRadius } from "./look";
import { explore, MOST_HOPS, type Plan, type Reach, type Way } from "./reach";
import { buildStructure, type Filter, kindOf, type Structure, trailOf, type Weights, weigh } from "./structure";
import type { Span } from "./timeline";
import { ALL_AT_ONCE, ask, type Step, walk } from "./walk";

/** How far the map goes from its centre, and which way it follows the money. */
export interface Trace {
  hops: number;
  way: Way;
}

/** Reading an address by hand: the centre, and whoever was opened. */
export interface Expansion {
  state: "loading" | "ready" | "error";
  error: unknown;
  /** its transactions, as far as they were read */
  coverage: Coverage | null;
}

export interface Walk {
  /** "resting": there is nobody left to ask */
  state: "resting" | "walking" | "stopped" | "failed";
  /** the hop that is being found, and how many of the addresses before it have answered */
  hop: number;
  done: number;
  of: number;
  /** addresses that did not answer */
  failed: number;
  /** there was more within reach than there is room for */
  full: boolean;
}

export type Selection = { type: "star"; id: string } | { type: "link"; a: string; b: string };

export interface Snapshot {
  focus: string;
  trace: Trace;
  structure: Structure;
  weights: Weights;
  /** weights with no filter, which sizes are measured against */
  whole: Weights;
  layout: Layout;
  /** Greek letters for the addresses that dealt most with the centre */
  letters: ReadonlyMap<string, string>;
  /** the time everything on the map covers */
  span: Span | null;
  filter: Filter;
  rewards: boolean;
  selection: Selection | null;
  expansions: ReadonlyMap<string, Expansion>;
  walk: Walk;
  fleets: ReadonlyMap<string, Fleet>;
}

/** How many stars there is room for. */
export type Room = Omit<Plan, "hops" | "way">;

export const ROOMY: Room = { fanout: [36, 8, 4, 3], opened: 16, asks: 120, stars: 900 };
export const COMPACT: Room = { fanout: [16, 6, 3, 2], opened: 9, asks: 60, stars: 260 };
/** Where every question takes a second or two, the walk asks fewer. */
const PATIENT: Pick<Room, "asks"> = { asks: 24 };

export interface SessionOptions {
  source: ChainSource;
  focus: string;
  axis: Axis;
  trace?: Trace;
  room?: Room;
  fleets?: ReadonlyMap<string, Fleet>;
  /** Transactions to read of an opened address. Without any, the map is made of sums alone where there are some. */
  history?: { enough: number; atMost: number } | null;
  /** how much longer than wide the map may be, along the direction of money */
  shape?: number;
}

/** The transactions behind the sums of the centre: as many as its counterparties are added up from. */
const DEEP = { enough: 1_000, atMost: 1_400 };
/** Just enough to see that there is something. */
const GLIMPSE = { enough: 1, atMost: 1 };
/** So many counterparties of an opened address are asked for by name, the largest ones. The others are a number. */
export const BY_NAME = 1_000;
/** Milliseconds something stays selected before it is worth a closer look. */
const LOOK = 160;
/** How many addresses come out of a fold at a time. */
export const UNFOLD_STEP = 16;
/** Milliseconds between two rebuilds while answers keep arriving, and how much longer than a rebuild that is. */
const REST = 160;
const REST_PER_WORK = 7;

const NO_FILTER: Filter = { window: null, min: 0n };
const AT_REST: Walk = { state: "resting", hop: 0, done: 0, of: 0, failed: 0, full: false };
/** Where the special stars are: rewards come from above, the shielded pool lies below. */
const BEARINGS: Record<string, number> = { [PROTOCOL]: -Math.PI / 2, [SHIELDED]: Math.PI / 2 };

export class Session {
  readonly source: ChainSource;
  private readonly options: SessionOptions;
  private readonly room: Room;
  private focus: string;
  private trace: Trace;
  private readonly ledger = new Ledger();
  /** opened and closed by hand */
  private opened = new Set<string>();
  private closed = new Set<string>();
  /** brought out of a fold by hand, and whoever has been on this map: they do not fold back */
  private picked = new Set<string>();
  private shown = new Set<string>();
  private failed = new Map<string, unknown>();
  private places = new Map<string, Point>();
  private middle: Point = { x: 0, y: 0 };
  private rewards = false;
  private filter: Filter = NO_FILTER;
  private selection: Selection | null = null;
  private fleets: ReadonlyMap<string, Fleet>;
  private expansions = new Map<string, Expansion>();
  private progress: Walk = AT_REST;
  private walker: AbortController | null = null;
  /** the graphs the source was asked for around the present centre */
  private readonly graphs = new Set<string>();
  /** asks those somebody looks at for the rest of their ties */
  private closer: AbortController | null = null;
  private readonly reading = new Map<string, AbortController>();
  private readonly listeners = new Set<() => void>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private rest = REST;
  private snapshot: Snapshot;
  /** settles when the present walk has ended, for whoever wants to wait for it */
  arrived: Promise<void> = Promise.resolve();

  constructor(options: SessionOptions) {
    this.options = options;
    this.source = options.source;
    this.focus = options.focus;
    this.trace = options.trace ?? { hops: 1, way: "both" };
    this.fleets = options.fleets ?? new Map();
    this.room = { ...(options.room ?? ROOMY), ...(this.adds ? null : PATIENT) };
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

  /** The source adds up counterparties itself, so an address takes one short question. */
  get adds(): boolean {
    return this.source.capabilities?.counterparties ?? false;
  }

  // What the user does -------------------------------------------------------------------------

  /** Shows everyone an address dealt with, and reads its latest transactions. */
  async open(address: string): Promise<void> {
    if (this.reading.has(address)) return;
    const again = address === this.focus ? this.expansions.get(address)?.state === "ready" : this.opened.has(address);
    if (again) return;
    if (address !== this.focus) this.opened.add(address);
    this.closed.delete(address);
    this.failed.delete(address);
    if (this.ledger.knows(address)) this.rebuild();
    await this.read(address);
  }

  /** Reads the next stretch of an address's transactions, or the first. */
  async readOlder(address: string): Promise<void> {
    if (this.reading.has(address) || this.ledger.coverage(address)?.complete) return;
    await this.read(address);
  }

  /** After a failure: goes on from where it stopped. */
  async retry(address: string): Promise<void> {
    if (!this.reading.has(address)) await this.read(address);
  }

  /** Hides again whoever is only there because of this address. What it told is kept, for the next time. */
  close(address: string): void {
    if (address === this.focus) return;
    this.reading.get(address)?.abort();
    this.reading.delete(address);
    this.expansions = new Map(this.expansions);
    this.expansions.delete(address);
    this.opened.delete(address);
    this.closed.add(address);
    this.rebuild();
  }

  /** Brings the largest addresses out of a fold. */
  unfold(fold: string, count = UNFOLD_STEP): void {
    const star = this.snapshot.structure.stars[this.snapshot.structure.indexOf.get(fold) ?? -1];
    if (!star) return;
    for (const member of star.members.slice(0, count)) this.picked.add(member);
    if (this.selection?.type === "star" && this.selection.id === fold) this.selection = null;
    this.rebuild();
    this.goOn();
  }

  /** Gives an address its own star, when it is on the map but folded. */
  pull(address: string): void {
    if (!this.snapshot.structure.foldOf.has(address)) return;
    this.picked.add(address);
    this.rebuild();
    this.goOn();
  }

  has(address: string): boolean {
    const { indexOf, foldOf } = this.snapshot.structure;
    return indexOf.has(address) || foldOf.has(address);
  }

  /** Goes further, less far, or another way. Whatever is known already shows at once, the rest is asked. */
  setTrace(change: Partial<Trace>): void {
    const { way, ...rest } = { ...this.trace, ...change };
    const hops = Math.max(1, Math.min(MOST_HOPS, Math.round(rest.hops)));
    if (hops === this.trace.hops && way === this.trace.way) return;
    this.trace = { hops, way };
    this.shown.clear();
    this.halt("resting");
    this.rebuild();
    this.goOn();
  }

  /** Stops asking. What was found stays. */
  stop(): void {
    this.halt("stopped");
    this.rebuild();
  }

  /** Goes on after a stop or a failure. */
  resume(): void {
    this.failed.clear();
    this.graphs.clear();
    this.progress = AT_REST;
    this.goOn();
  }

  /** Makes another star the centre: the orbits form around it, where it is. */
  recentre(address: string): void {
    if (address === this.focus) return;
    this.halt("resting");
    this.picked.add(this.focus);
    this.middle = this.places.get(address) ?? this.middle;
    this.focus = address;
    this.opened.delete(address);
    this.closed.delete(address);
    this.graphs.clear();
    this.shown.clear();
    this.selection = null;
    this.rebuild();
    void this.open(address);
    this.goOn();
  }

  /** Starts over from the centre. Nothing has to be read again. */
  reset(): void {
    for (const [address, abort] of this.reading) if (address !== this.focus) abort.abort();
    this.halt("resting");
    this.trace = this.options.trace ?? { hops: 1, way: "both" };
    this.expansions = new Map([...this.expansions].filter(([address]) => address === this.focus));
    for (const set of [this.opened, this.closed, this.picked, this.shown, this.failed, this.places]) set.clear();
    this.filter = NO_FILTER;
    this.rewards = this.onlyRewards();
    this.selection = null;
    this.rebuild();
    if (!this.ledger.knows(this.focus)) void this.open(this.focus);
    this.goOn();
  }

  select(selection: Selection | null): void {
    this.selection = selection;
    this.publish({ selection });
    this.lookCloser();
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

  /** Says who runs FluxNodes. Moons need room, so the neighbours of a newly found operator move over a little. */
  setFleets(fleets: ReadonlyMap<string, Fleet>): void {
    const { structure, whole } = this.snapshot;
    const before = this.fleets;
    this.fleets = fleets;
    const grown = structure.stars.some(({ id }) => footprint(0, fleets.get(id)) > footprint(0, before.get(id)));
    this.publish(grown ? { fleets, layout: this.place(structure, whole) } : { fleets });
  }

  dispose(): void {
    for (const abort of this.reading.values()) abort.abort();
    this.walker?.abort();
    this.closer?.abort();
    clearTimeout(this.timer);
    this.reading.clear();
    this.listeners.clear();
  }

  // Asking the source --------------------------------------------------------------------------

  /** Asks an address with whom it dealt, unless that is known, and reads the next stretch of its history. */
  private async read(address: string): Promise<void> {
    const abort = new AbortController();
    const { signal } = abort;
    this.reading.set(address, abort);
    const note = (state: Expansion["state"], error: unknown = null) => {
      const coverage = this.ledger.coverage(address);
      this.expansions = new Map(this.expansions).set(address, { state, error, coverage });
    };
    note("loading");
    this.publish({ expansions: this.expansions });
    try {
      const { history = address === this.focus && this.adds ? DEEP : {} } = this.options;
      if (this.adds && !this.ledger.heard(address)) {
        const step = await ask(this.source, address, signal);
        signal.throwIfAborted();
        this.learn(step);
        this.rebuild();
        // The next hop does not have to wait for the transactions, nor those for the smaller counterparties.
        this.goOn();
      }
      const others = history && this.nameOthers(address, signal);
      // Without sums the transactions are all there is to go by. And whoever dealt with nobody may have rewards.
      if (history || !this.adds || this.ledger.book(address).size === 0) {
        await readHistory(this.source, address, {
          cursor: this.ledger.coverage(address)?.cursor ?? null,
          signal,
          ...(history ?? GLIMPSE),
          onRewards: (items, all) => this.ledger.addRewards(address, items, all),
          onPage: (page) => {
            this.ledger.add(address, page);
            note("loading");
            this.touch();
          },
        });
      }
      await others;
      note("ready");
    } catch (error) {
      if (signal.aborted) return;
      // An address nobody has used yet has no history: an empty map, not a failure.
      if (error instanceof SourceError && error.kind === "notFound") {
        this.ledger.add(address, { items: [], next: null });
        note("ready");
      } else note("error", error);
    } finally {
      if (this.reading.get(address) === abort) this.reading.delete(address);
    }
    if (address === this.focus && this.onlyRewards()) this.rewards = true;
    this.rebuild();
    this.goOn();
  }

  /** Goes on with the smaller counterparties of an address. The map stands without them, should that fail. */
  private async nameOthers(address: string, signal: AbortSignal): Promise<void> {
    for (let pages = 0; pages < BY_NAME / ALL_AT_ONCE; pages++) {
      const cursor = this.ledger.unheard(address);
      if (cursor === null || this.ledger.circle(address)!.named >= BY_NAME) return;
      const step = await ask(this.source, address, signal, { cursor }).catch(() => null);
      if (!step || signal.aborted) return;
      this.learn(step);
      this.touch();
    }
  }

  /**
   * A graph only has the ties the money was followed along. Whoever somebody looks at is asked for the others,
   * such as what went back, and with it everyone on its trail.
   */
  private lookCloser(): void {
    this.closer?.abort();
    this.closer = null;
    const { selection, structure } = this.snapshot;
    if (!selection || !this.source.capabilities?.graph) return;
    const seen = selection.type === "star" ? trailOf(structure, selection.id) : [selection.a, selection.b];
    const strangers = seen.filter(
      (id) => kindOf(id) === "address" && !this.ledger.heard(id) && !this.reading.has(id) && !this.failed.has(id),
    );
    if (strangers.length === 0) return;
    const abort = new AbortController();
    this.closer = abort;
    const look = async (address: string) => {
      // What the map shows holds without it, so there is nothing to say when this fails.
      const step = await ask(this.source, address, abort.signal).catch(() => null);
      if (!step || abort.signal.aborted) return;
      this.learn(step);
      this.touch();
    };
    setTimeout(() => {
      if (!abort.signal.aborted) strangers.forEach(look);
    }, LOOK);
  }

  private learn(step: Step): void {
    if (step.type === "graph") this.ledger.chart(step.way, step.graph);
    else if (step.type === "sums") this.ledger.learn(step.testimony);
    else if (step.type === "history") for (const page of step.pages) this.ledger.add(step.address, page);
    else if (step.type === "failed") this.failed.set(step.address, step.error);
  }

  /** Walks on if there is somebody to ask and nobody stopped it. */
  private goOn(): void {
    if (this.walker || this.progress.state === "stopped" || !this.ledger.knows(this.focus)) return;
    if (this.explore().wanted.addresses.length > 0) this.arrived = this.walk();
  }

  private async walk(): Promise<void> {
    const abort = new AbortController();
    this.walker = abort;
    this.progress = { ...AT_REST, state: "walking" };
    let end: Walk["state"] = "resting";
    try {
      const route = {
        from: this.focus,
        around: this.room.fanout[0]!,
        graphs: this.graphs,
        wanted: () => this.explore().wanted,
      };
      for await (const step of walk(this.source, route, abort.signal)) {
        this.learn(step);
        // Another walk may have taken over. What this one found still counts, but not how far it got.
        if (this.walker !== abort) return;
        if (step.type === "hop") {
          // Everyone on the hop before has answered, so it can show in full before the next one starts. Now and
          // then what the outer ones say brings in somebody further inside: a few more questions, not a step back.
          const hop = Math.max(this.progress.hop, step.hop + 1);
          const { done, of } = hop === this.progress.hop ? this.progress : AT_REST;
          const all = Math.max(of, done + step.of);
          this.progress = { ...this.progress, hop, done: all - step.of, of: all };
          this.rebuild();
          continue;
        }
        // How many of them a graph has answered for shows when the rest is counted.
        const done = this.progress.done + (step.type === "graph" ? 0 : 1);
        this.progress = { ...this.progress, done, failed: this.failed.size };
        this.touch();
      }
      if (this.explore().wanted.addresses.length > 0) end = "failed";
    } catch (error) {
      if (abort.signal.aborted) return;
      console.warn("the walk ended early", error);
      end = "failed";
    }
    if (this.walker !== abort) return;
    this.walker = null;
    this.progress = { ...this.progress, state: end };
    this.rebuild();
  }

  private halt(state: Walk["state"]): void {
    this.walker?.abort();
    this.walker = null;
    this.progress = state === "resting" ? AT_REST : { ...this.progress, state };
  }

  // Making the map -----------------------------------------------------------------------------

  private explore(): Reach {
    return explore(this.ledger, {
      focus: this.focus,
      plan: { ...this.room, ...this.trace },
      opened: this.opened,
      closed: this.closed,
      failed: this.failed,
      keep: { has: (id) => this.picked.has(id) || this.shown.has(id) },
      isLandmark: (address) => addressLabel(address) !== null,
      rewards: this.rewards,
    });
  }

  /** An address like the dev fund is paid by every block. Without rewards its map would be empty. */
  private onlyRewards(): boolean {
    const book = this.ledger.book(this.focus);
    return book.size === 1 && book.has(PROTOCOL);
  }

  /** Something new is known. Answers arrive faster than anybody can look, so they are shown together. */
  private touch(): void {
    this.timer ??= setTimeout(() => this.rebuild(), this.rest);
  }

  private rebuild(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    const started = performance.now();
    this.snapshot = this.build();
    this.rest = Math.max(REST, (performance.now() - started) * REST_PER_WORK);
    for (const listener of this.listeners) listener();
  }

  private publish(change: Partial<Snapshot>): void {
    this.snapshot = { ...this.snapshot, ...change };
    for (const listener of this.listeners) listener();
  }

  private build(): Snapshot {
    const reach = this.explore();
    const structure = buildStructure(this.ledger, reach);
    // A star that was shown stays shown, however the ranking changes as more becomes known.
    for (const star of structure.stars) if (star.kind !== "fold") this.shown.add(star.id);
    const whole = weigh(structure, NO_FILTER);
    this.selection = this.selection && stillThere(this.selection, structure) ? this.selection : null;
    return {
      focus: this.focus,
      trace: this.trace,
      structure,
      weights: this.filter === NO_FILTER ? whole : weigh(structure, this.filter),
      whole,
      layout: this.place(structure, whole),
      letters: letter(structure, whole),
      span: spanOf(structure),
      filter: this.filter,
      rewards: this.rewards,
      selection: this.selection,
      expansions: this.expansions,
      walk: { ...this.progress, full: reach.full },
      fleets: this.fleets,
    };
  }

  private place(structure: Structure, whole: Weights): Layout {
    const most = largest(structure, whole);
    const bodies = structure.stars.map((star, i): Body => {
      const { id, hop, side, home, kind } = star;
      const r = footprint(starRadius(star, whole.stars[i]!.flux, most), this.fleets.get(id), sizeAt(hop));
      return { id, r, hop, side, home, last: kind === "fold", bearing: BEARINGS[id] };
    });
    const { axis, shape } = this.options;
    const layout = arrange(bodies, { axis, shape, middle: this.middle, before: this.places });
    for (const [id, place] of layout.places) this.places.set(id, place);
    return layout;
  }
}

/** What sizes are measured against: the FLUX that moved to and from the centre, or without one, the most there is. */
export const largest = (structure: Structure, { stars }: Weights) =>
  (structure.stars[0]?.hop === 0 && stars[0]!.flux) || stars.reduce((most, star) => Math.max(most, star.flux), 0);

/** The largest flow at the centre, for the same reason. */
export const largestFlow = ({ flows, starts, touching }: Structure, { flows: weights }: Weights) => {
  let most = 0;
  for (let i = 0; i < (starts[1] ?? 0); i++) most = Math.max(most, weights[touching[i]!]!.flux);
  return most || flows.reduce((sum, _, i) => Math.max(sum, weights[i]!.flux), 0);
};

function letter({ stars, flows, starts, touching }: Structure, whole: Weights): Map<string, string> {
  const exchanged = new Map<string, number>();
  for (let i = 0; i < (starts[1] ?? 0); i++) {
    const at = touching[i]!;
    const { from, to } = flows[at]!;
    const star = stars[from === 0 ? to : from]!;
    if (star.kind === "address") exchanged.set(star.id, (exchanged.get(star.id) ?? 0) + whole.flows[at]!.flux);
  }
  const ranked = [...exchanged].sort(([a, x], [b, y]) => y - x || (a < b ? -1 : 1));
  return new Map(ranked.slice(0, LETTERS.length).map(([id], i) => [id, LETTERS[i]!]));
}

function spanOf({ strands }: Structure): Span | null {
  let from = Number.POSITIVE_INFINITY;
  let to = 0;
  for (const { tie } of strands) {
    from = Math.min(from, tie.first);
    to = Math.max(to, tie.last);
  }
  return strands.length === 0 ? null : { from, to: Math.max(to, from + 1) };
}

function stillThere(selection: Selection, { indexOf }: Structure): boolean {
  return selection.type === "star" ? indexOf.has(selection.id) : indexOf.has(selection.a) && indexOf.has(selection.b);
}
