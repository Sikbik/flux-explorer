/**
 * What the addresses on the map have told us. Every expanded address brings its own history: one
 * signed change per transaction, with up to four addresses on the other side. The ledger merges those
 * histories into a single list of transfers, each from one party to another.
 *
 * Two rules keep the amounts honest. When a transaction names several parties, the amount is split
 * evenly between them and marked as an estimate. And when both sides of a transfer have been read, the
 * side that names a single party wins, so estimates turn into exact amounts as the map grows.
 */
import { fluxNumber, zat } from "@/chain/units";
import type { AddressTx, Page, TxKind } from "@/data/contract";
import { entry } from "./entry";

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

export interface Tally {
  count: number;
  value: bigint;
}

/** How much of an address's history the map is built from. */
export interface Coverage {
  /** transactions read so far */
  read: number;
  /** how many there are, when the source says */
  total: number | null;
  /** the whole history has been read */
  complete: boolean;
  /** where to go on reading */
  cursor: string | null;
  /** time of the oldest and newest transaction read */
  oldest: number | null;
  newest: number | null;
  rewards: Tally;
  /** money with no visible other side, such as an address paying itself */
  unattributed: Tally;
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

/** Every transfer the given histories describe, oldest first, each counted once. */
export function resolveTransfers(histories: Iterable<readonly [string, Iterable<AddressTx>]>): Transfer[] {
  const byTx = new Map<string, Map<string, View>>();
  for (const [address, txs] of histories) {
    for (const tx of txs) {
      const { height } = tx;
      const delta = zat(tx.delta);
      const parties = partiesOf(address, tx);
      if (height === null || delta === 0n || parties.length === 0) continue;
      entry(byTx, tx.txid, () => new Map<string, View>()).set(address, {
        address,
        tx: { ...tx, height },
        delta,
        parties,
      });
    }
  }

  const transfers: Transfer[] = [];
  for (const views of byTx.values()) {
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
    for (const { transfer } of best.values()) transfers.push(transfer);
  }
  return transfers.sort(
    (a, b) => a.time - b.time || a.height - b.height || (a.txid < b.txid ? -1 : a.txid > b.txid ? 1 : 0),
  );
}

interface History {
  txs: Map<string, AddressTx>;
  cursor: string | null;
  complete: boolean;
  total: number | null;
}

export class Ledger {
  private readonly histories = new Map<string, History>();
  private cache: Transfer[] | null = null;

  /** Adds a page of an address's history. Pages may overlap: a transaction is kept once. */
  add(address: string, page: Page<AddressTx>): void {
    const history = entry(this.histories, address, () => ({
      txs: new Map(),
      cursor: null,
      complete: false,
      total: null,
    }));
    for (const tx of page.items) history.txs.set(tx.txid, tx);
    history.cursor = page.next;
    history.complete = page.next === null;
    history.total = page.total ?? history.total;
    this.cache = null;
  }

  has(address: string): boolean {
    return this.histories.has(address);
  }

  /** Drops an address's history, as if it had never been read. */
  forget(address: string): void {
    if (this.histories.delete(address)) this.cache = null;
  }

  transfers(): Transfer[] {
    this.cache ??= resolveTransfers([...this.histories].map(([address, h]) => [address, h.txs.values()] as const));
    return this.cache;
  }

  coverage(address: string): Coverage | null {
    const history = this.histories.get(address);
    if (!history) return null;
    const rewards: Tally = { count: 0, value: 0n };
    const unattributed: Tally = { count: 0, value: 0n };
    let oldest: number | null = null;
    let newest: number | null = null;
    for (const tx of history.txs.values()) {
      if (oldest === null || tx.time < oldest) oldest = tx.time;
      if (newest === null || tx.time > newest) newest = tx.time;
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
      total: history.complete ? read : history.total,
      complete: history.complete,
      cursor: history.cursor,
      oldest,
      newest,
      rewards,
      unattributed,
    };
  }
}
