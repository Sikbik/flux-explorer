/**
 * What is known about who paid whom. It comes in two forms: as pieces of a graph, which are sums over many
 * transactions at once, and as histories of addresses, which are single transactions. The ledger merges both
 * into ties, each of them everything that two addresses exchanged, and counts every amount once:
 *
 * - When a transaction names several parties, the amount is split evenly between them and marked as an estimate.
 *   When both sides of a transfer have been read, the side that names a single party wins, so estimates turn
 *   into exact amounts as the map grows.
 * - When a tie was told more than once, the sum over most of its transactions wins. Sums are never added to
 *   each other.
 * - A transaction that was read is part of the sum that covers it. What is left of the sum is a lump: money that
 *   moved between two dates, without anyone having looked when. Where sums are known by month there is one for each.
 *
 * Block rewards come from nobody and can outnumber everything else by thousands, so they are usually read
 * apart from the history: the latest of them, beside the pages of everything else.
 */
import { fluxNumber, zat } from "@/chain/units";
import type { AddressTx, GraphEdge, Page, SeenAt, TxKind } from "@/data/contract";
import { entry } from "./entry";
import type { Way } from "./reach";
import type { Charted, Testimony } from "./walk";

/** Where block rewards come from: new coins, paid by the protocol rather than by an address. */
export const PROTOCOL = "protocol";
/** The shielded pool, for money whose other side is private. */
export const SHIELDED = "shielded";

/** The data source names at most this many addresses on the other side of a transaction. */
export const MAX_PARTIES = 4;

export interface Transfer {
  txid: string;
  from: string;
  to: string;
  height: number;
  time: number;
  kind: TxKind;
  value: bigint;
  /** FLUX as a float, for geometry only */
  flux: number;
  /** an even share of a larger amount, not a known one */
  estimated: boolean;
}

/**
 * Payments between two addresses of which only the sum is known, because nobody read the transactions: all there
 * were, or those of a month.
 */
export interface Lump {
  /** what the tie's `a` paid to its `b`, and got back */
  paid: bigint;
  back: bigint;
  /** transactions */
  count: number;
  /** it moved between these two moments */
  first: number;
  last: number;
}

/** Everything two addresses exchanged, as far as it is known. */
export interface Tie {
  /** the two, in alphabetical order */
  a: string;
  b: string;
  /** the transactions that were read, oldest first */
  transfers: readonly Transfer[];
  /** and the rest, oldest first */
  lumps: readonly Lump[];
  /** FLUX that went from a to b and back, as floats, for ranking and geometry */
  paid: number;
  back: number;
  /** transactions */
  count: number;
  first: number;
  last: number;
}

export interface Tally {
  count: number;
  value: bigint;
}

/** How much of an address's history has been read. */
export interface Coverage {
  /** transactions of the history read so far */
  read: number;
  /** those among them that are not block rewards */
  others: number;
  /** the history is read without block rewards, which were read apart */
  apart: boolean;
  /** every block reward the address ever had has been read */
  allRewards: boolean;
  /** how many there are, when the source says */
  total: number | null;
  /** the whole history has been read */
  complete: boolean;
  /** where to go on reading */
  cursor: string | null;
  /** Time of the oldest transaction read. Everything since then is known, except rewards that were read apart. */
  oldest: number | null;
  rewards: Tally;
  /** money with no visible other side, such as an address paying itself */
  unattributed: Tally;
}

/** The company an address keeps. */
export interface Circle {
  /** with how many others it dealt */
  total: number;
  /** how many of them are known by name */
  named: number;
  /** when not all its transactions were looked at: how many of the newest were */
  newest?: number;
}

/** One address's own record of one transaction. */
interface View {
  address: string;
  /** in a block: pending ones can still vanish, so they are not drawn */
  tx: AddressTx & { height: number };
  /** positive when the address received, negative when it spent */
  delta: bigint;
  parties: string[];
}

function partiesOf(address: string, tx: AddressTx): string[] {
  if (tx.kind === "coinbase") return [PROTOCOL];
  const others = [...new Set(tx.counterparties)].filter((party) => party !== address);
  if (others.length > 0) return others;
  return tx.kind === "shielded" ? [SHIELDED] : [];
}

/** Splits an amount into equal shares that add up to exactly the amount. */
export function splitEvenly(value: bigint, ways: number): bigint[] {
  if (ways <= 0) return [];
  const share = value / BigInt(ways);
  const extra = Number(value % BigInt(ways));
  return Array.from({ length: ways }, (_, i) => (i < extra ? share + 1n : share));
}

/**
 * What `from` paid `to` in one transaction, when a record settles it by naming a single party. The
 * receiver's record comes first: the sender's includes the network fee.
 */
function settled(views: ReadonlyMap<string, View>, from: string, to: string): bigint | null {
  const receiver = views.get(to);
  if (receiver && receiver.delta > 0n && receiver.parties.length === 1 && receiver.parties[0] === from) {
    return receiver.delta;
  }
  const sender = views.get(from);
  if (sender && sender.delta < 0n && sender.parties.length === 1 && sender.parties[0] === to) return -sender.delta;
  return null;
}

/** The transfers one transaction consists of, by the records of everyone who was read, each counted once. */
function resolve(views: ReadonlyMap<string, View>): Transfer[] {
  // The best amount found for each direction, and how many parties shared the record it came from.
  const best = new Map<string, { transfer: Transfer; sharing: number; fromReceiver: boolean }>();
  for (const view of views.values()) {
    const incoming = view.delta > 0n;
    const total = incoming ? view.delta : -view.delta;
    const ends = (party: string) => (incoming ? [party, view.address] : [view.address, party]) as [string, string];

    const known = new Map<string, bigint>();
    let knownTotal = 0n;
    for (const party of view.parties) {
      const value = settled(views, ...ends(party));
      if (value === null) continue;
      known.set(party, value);
      knownTotal += value;
    }
    const open = view.parties.filter((party) => !known.has(party));
    const shares = splitEvenly(total > knownTotal ? total - knownTotal : 0n, open.length);
    // The last party left gets the whole rest, which is exact unless the list was cut short.
    const estimated = open.length > 1 || view.parties.length >= MAX_PARTIES;

    for (const party of view.parties) {
      const exact = known.get(party);
      const value = exact ?? shares[open.indexOf(party)]!;
      if (value === 0n) continue;
      const [from, to] = ends(party);
      const sharing = exact === undefined ? open.length : 0;
      const key = `${from}>${to}`;
      const other = best.get(key);
      if (other && (other.sharing < sharing || (other.sharing === sharing && (other.fromReceiver || !incoming)))) {
        continue;
      }
      const { txid, height, time, kind } = view.tx;
      best.set(key, {
        sharing,
        fromReceiver: incoming,
        transfer: {
          txid,
          from,
          to,
          height,
          time,
          kind,
          value,
          flux: fluxNumber(value),
          estimated: exact === undefined && estimated,
        },
      });
    }
  }
  return [...best.values()].map(({ transfer }) => transfer);
}

export const byTime = (x: Transfer, y: Transfer) =>
  x.time - y.time || x.height - y.height || (x.txid < y.txid ? -1 : x.txid > y.txid ? 1 : 0);

/** What somebody said about a tie as a whole. */
interface Told {
  first: SeenAt;
  last: SeenAt;
  /** what went between the two, all of it at once or month by month */
  periods: Lump[];
  monthly: boolean;
  /** transactions, in all of it */
  count: number;
}

/** The first second of a month such as "2026-12", and its last. */
function boundsOf(month: string): [first: number, last: number] {
  const [year, number] = month.split("-").map(Number) as [number, number];
  return [Date.UTC(year, number - 1) / 1000, Date.UTC(year, number) / 1000 - 1];
}

interface Pair {
  a: string;
  b: string;
  /** by who said it */
  told: Map<string, Told>;
  /** by transaction */
  moves: Map<string, Transfer[]>;
}

/** Reads the sums of both directions between two addresses, of which this is the first. */
function toldBy(edges: readonly GraphEdge[], a: string): Told {
  let { firstSeen: first, lastSeen: last } = edges[0]!;
  for (const { firstSeen, lastSeen } of edges) {
    if (firstSeen.height < first.height) first = firstSeen;
    if (lastSeen.height > last.height) last = lastSeen;
  }
  const monthly = edges.every(({ months }) => months !== undefined);
  const periods = new Map<string, Lump>();
  for (const { from, value, txCount, months } of edges) {
    for (const sum of monthly ? months! : [{ month: "", value, txCount }]) {
      const period = entry(periods, sum.month, () => {
        const [start, end] = sum.month ? boundsOf(sum.month) : [first.time, last.time];
        const bounds = { first: Math.max(start, first.time), last: Math.min(end, last.time) };
        return { paid: 0n, back: 0n, count: 0, ...bounds };
      });
      period[from === a ? "paid" : "back"] += zat(sum.value);
      period.count += sum.txCount;
    }
  }
  const inOrder = [...periods.values()].sort((x, y) => x.first - y.first);
  return { first, last, monthly, periods: inOrder, count: inOrder.reduce((sum, { count }) => sum + count, 0) };
}

/**
 * Makes one tie of all records about a pair. A sum covers the transactions of the two without a gap, from the
 * first one it names to the last, so one that was read is part of it in between, and comes on top of it outside.
 */
function reconcile(pair: Pair): Tie {
  let transfers = [...pair.moves.values()].flat().sort(byTime);
  // Whoever counted more transactions knows more, and of two who counted the same the one who knows the months.
  let told: Told | null = null;
  for (const one of pair.told.values()) {
    if (!told || one.count > told.count || (one.count === told.count && one.monthly && !told.monthly)) told = one;
  }
  const lumps: Lump[] = [];
  if (told) {
    const { first, last, periods } = told;
    const read = periods.map((): Transfer[] => []);
    let at = 0;
    for (const t of transfers) {
      if (t.height < first.height || t.height > last.height) continue;
      while (at < periods.length - 1 && t.time > periods[at]!.last) at++;
      read[at]!.push(t);
    }
    const better = new Map<Transfer, Transfer>();
    periods.forEach((period, i) => {
      const { fitted, rest } = fitInto(period, read[i]!, pair.a);
      for (const [k, t] of fitted.entries()) if (t !== read[i]![k]) better.set(read[i]![k]!, t);
      if (rest) lumps.push(rest);
    });
    if (better.size > 0) transfers = transfers.map((t) => better.get(t) ?? t);
  }

  const tie: Tie = {
    a: pair.a,
    b: pair.b,
    transfers,
    lumps,
    paid: 0,
    back: 0,
    count: 0,
    first: Number.POSITIVE_INFINITY,
    last: 0,
  };
  const reachOut = (first: number, last: number) => {
    tie.first = Math.min(tie.first, first);
    tie.last = Math.max(tie.last, last);
  };
  for (const { paid, back, count, first, last } of lumps) {
    tie.paid += fluxNumber(paid);
    tie.back += fluxNumber(back);
    tie.count += count;
    reachOut(first, last);
  }
  let before = "";
  for (const t of transfers) {
    if (t.from === pair.a) tie.paid += t.flux;
    else tie.back += t.flux;
    if (t.txid !== before) tie.count++;
    before = t.txid;
    reachOut(t.time, t.time);
  }
  return tie;
}

/** Fits the transactions that were read into the sum they are part of. What is left of the sum is its rest. */
function fitInto(sum: Lump, read: readonly Transfer[], a: string): { fitted: Transfer[]; rest: Lump | null } {
  let fitted = [...read];
  const count = new Set(read.map((t) => t.txid)).size;
  const missing = Math.max(0, sum.count - count);
  const restOf = (all: bigint, isMine: (t: Transfer) => boolean): bigint => {
    let exact = 0n;
    let guessed = 0n;
    for (const t of fitted) {
      if (!isMine(t)) continue;
      if (t.estimated) guessed += t.value;
      else exact += t.value;
    }
    /** Makes either the exact or the guessed amounts add up to this, to the last zatoshi. */
    const scale = (estimated: boolean, now: bigint, goal: bigint) => {
      let before = 0n;
      fitted = fitted.map((t) => {
        if (t.estimated !== estimated || !isMine(t)) return t;
        const start = (before * goal) / now;
        before += t.value;
        const value = (before * goal) / now - start;
        return { ...t, value, flux: fluxNumber(value) };
      });
    };
    // What the sender has on record includes the fee. When all of a sum was read, it shows how much that was.
    if (exact > all && count === sum.count) scale(false, exact, all);
    const room = all > exact ? all - exact : 0n;
    // The sum knows who paid how much of a shared transaction. An even split does not, so it gives way.
    if (guessed > 0n && (guessed > room || missing === 0)) {
      scale(true, guessed, room);
      return 0n;
    }
    return room - guessed;
  };
  const paid = restOf(sum.paid, (t) => t.from === a);
  const back = restOf(sum.back, (t) => t.from !== a);
  return { fitted, rest: missing > 0 ? { ...sum, paid, back, count: missing } : null };
}

interface History {
  txs: Map<string, AddressTx>;
  /** block rewards read apart from the pages */
  rewards: Map<string, AddressTx> | null;
  /** whether those are all there are */
  allRewards: boolean;
  cursor: string | null;
  complete: boolean;
  total: number | null;
  /** worked out when asked for */
  coverage: Coverage | null;
}

/** The history's transactions and the rewards read beside them, each once. */
function* everything(history: History): Generator<AddressTx> {
  yield* history.txs.values();
  for (const tx of history.rewards?.values() ?? []) if (!history.txs.has(tx.txid)) yield tx;
}

const NOBODY: ReadonlyMap<string, Tie> = new Map();

/** Who says what a graph says, and what one says that knows the months. */
const GRAPH = "graph";
const CALENDAR = "calendar";

export class Ledger {
  private readonly histories = new Map<string, History>();
  /** who was asked with whom they dealt, and where the list of those goes on */
  private readonly asked = new Map<string, string | null>();
  /** who brought others along in a graph, and which ones: whoever paid them, whom they paid, or both */
  private readonly walked = new Map<string, Way>();
  /** with how many others somebody deals, and what they hold */
  private readonly circles = new Map<string, { total: number; newest?: number }>();
  private readonly balances = new Map<string, bigint>();
  /** every record of a transaction, by transaction and address */
  private readonly views = new Map<string, Map<string, View>>();
  private readonly resolved = new Map<string, Transfer[]>();
  private readonly pairs = new Map<string, Pair>();
  /** the ties of each address, by the other one */
  private readonly books = new Map<string, Map<string, Tie>>();
  /** pairs with news. Only their ties are made again. */
  private readonly stale = new Set<Pair>();

  /** Adds a page of an address's history. Pages may overlap: a transaction is kept once. */
  add(address: string, page: Page<AddressTx>): void {
    const history = this.history(address);
    for (const tx of page.items) history.txs.set(tx.txid, tx);
    history.cursor = page.next;
    history.complete = page.next === null;
    history.total = page.total ?? history.total;
    history.coverage = null;
    this.note(address, page.items);
  }

  /** Adds transactions that came after those that were read, and returns them. Older ones go on where they were. */
  addNewer(address: string, items: readonly AddressTx[]): AddressTx[] {
    const history = this.history(address);
    const newest = this.newest(address);
    const fresh = items.filter(({ height }) => height !== null && height > newest);
    for (const tx of fresh) history.txs.set(tx.txid, tx);
    if (history.total !== null) history.total += fresh.length;
    history.coverage = null;
    this.note(address, fresh);
    return fresh;
  }

  /** Height of the newest transaction that was read of an address, 0 without any. */
  newest(address: string): number {
    let newest = 0;
    for (const { height } of this.histories.get(address)?.txs.values() ?? []) newest = Math.max(newest, height ?? 0);
    return newest;
  }

  /** Adds the latest block rewards, read apart from the history's pages. */
  addRewards(address: string, items: readonly AddressTx[], all: boolean): void {
    const history = this.history(address);
    history.rewards ??= new Map();
    for (const tx of items) history.rewards.set(tx.txid, tx);
    history.allRewards = all;
    history.coverage = null;
    this.note(address, items);
  }

  /** Adds what an address says itself: who paid it how much, and whom it paid. */
  learn({ address, counterparties, newest, edges, next }: Testimony): void {
    this.asked.set(address, next);
    this.circles.set(address, { total: counterparties, newest });
    this.tell(address, edges);
  }

  /** Adds a graph that the data source made by following the money. */
  chart({ way, graph: { nodes, edges } }: Charted): void {
    for (const { address, counterparties, balance, expanded } of nodes) {
      this.circles.set(address, { total: counterparties });
      this.balances.set(address, zat(balance));
      if (!expanded || way === null) continue;
      const before = this.walked.get(address);
      this.walked.set(address, before === undefined || before === way ? way : "both");
    }
    // One that also knows the months is not replaced by one that does not.
    this.tell(edges[0]?.months ? CALENDAR : GRAPH, edges);
  }

  /** Notes sums by who says so. A direction that is not mentioned is one in which nothing went. */
  private tell(teller: string, edges: readonly GraphEdge[]): void {
    const news = new Map<Pair, GraphEdge[]>();
    for (const edge of edges) {
      if (edge.from !== edge.to) entry(news, this.pair(edge.from, edge.to), () => [] as GraphEdge[]).push(edge);
    }
    for (const [pair, both] of news) pair.told.set(teller, toldBy(both, pair.a));
  }

  /** Whether the largest ties of an address are known: those to its payers or payees, or any at all. */
  knows(address: string, way?: Way): boolean {
    if (this.asked.has(address) || this.histories.has(address)) return true;
    const walked = this.walked.get(address);
    return walked !== undefined && (way === undefined || walked === "both" || walked === way);
  }

  /** Whether an address was asked itself. In a graph it only has its ties with the others there. */
  heard(address: string): boolean {
    return this.asked.has(address);
  }

  /** Where the list of its counterparties goes on, with those that dealt less with it; null at the end. */
  unheard(address: string): string | null {
    return this.asked.get(address) ?? null;
  }

  /** What an address holds, where that is known without asking. */
  balance(address: string): bigint | null {
    return this.balances.get(address) ?? null;
  }

  /** The ties of an address. Without having asked it, only those that others named. */
  book(address: string): ReadonlyMap<string, Tie> {
    for (const pair of this.stale) {
      const tie = reconcile(pair);
      for (const [one, other] of [
        [pair.a, pair.b],
        [pair.b, pair.a],
      ] as const) {
        const book = entry(this.books, one, () => new Map<string, Tie>());
        if (tie.count > 0) book.set(other, tie);
        else book.delete(other);
      }
    }
    this.stale.clear();
    return this.books.get(address) ?? NOBODY;
  }

  circle(address: string): Circle | null {
    const circle = this.circles.get(address);
    const coverage = this.coverage(address);
    if (!circle && !coverage) return null;
    const book = this.book(address);
    const named = book.size - (book.has(PROTOCOL) ? 1 : 0) - (book.has(SHIELDED) ? 1 : 0);
    if (circle) return { total: Math.max(named, circle.total), named, newest: circle.newest };
    return { total: named, named, newest: coverage!.complete ? undefined : coverage!.others };
  }

  coverage(address: string): Coverage | null {
    const history = this.histories.get(address);
    if (!history) return null;
    history.coverage ??= summarise(address, history);
    return history.coverage;
  }

  private history(address: string): History {
    return entry(this.histories, address, () => ({
      txs: new Map(),
      rewards: null,
      allRewards: false,
      cursor: null,
      complete: false,
      total: null,
      coverage: null,
    }));
  }

  /** The record of a pair, which is about to get news. */
  private pair(one: string, other: string): Pair {
    const [a, b] = one < other ? [one, other] : [other, one];
    const pair = entry(this.pairs, `${a}|${b}`, () => ({ a, b, told: new Map(), moves: new Map() }));
    this.stale.add(pair);
    return pair;
  }

  private note(address: string, txs: readonly AddressTx[]): void {
    for (const tx of txs) {
      const { txid, height } = tx;
      const delta = zat(tx.delta);
      const parties = partiesOf(address, tx);
      if (height === null || delta === 0n || parties.length === 0) continue;
      const views = entry(this.views, txid, () => new Map<string, View>());
      views.set(address, { address, tx: { ...tx, height }, delta, parties });
      // A new record can change what the others said about the same transaction.
      for (const t of this.resolved.get(txid) ?? []) this.pair(t.from, t.to).moves.delete(txid);
      const transfers = resolve(views);
      this.resolved.set(txid, transfers);
      for (const t of transfers) entry(this.pair(t.from, t.to).moves, txid, () => [] as Transfer[]).push(t);
    }
  }
}

function summarise(address: string, history: History): Coverage {
  const rewards: Tally = { count: 0, value: 0n };
  const unattributed: Tally = { count: 0, value: 0n };
  let oldest: number | null = null;
  let others = 0;
  for (const { time, kind } of history.txs.values()) {
    if (oldest === null || time < oldest) oldest = time;
    if (kind !== "coinbase") others++;
  }
  for (const tx of everything(history)) {
    const delta = zat(tx.delta);
    if (delta === 0n) continue;
    const tally = tx.kind === "coinbase" ? rewards : partiesOf(address, tx).length === 0 ? unattributed : null;
    if (!tally) continue;
    tally.count++;
    tally.value += delta < 0n ? -delta : delta;
  }
  const read = history.txs.size;
  return {
    read,
    others,
    apart: history.rewards !== null,
    allRewards: history.rewards ? history.allRewards : history.complete,
    total: history.complete ? read : history.total,
    complete: history.complete,
    cursor: history.cursor,
    oldest,
    rewards,
    unattributed,
  };
}
