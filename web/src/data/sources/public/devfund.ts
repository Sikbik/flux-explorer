/**
 * The dev fund's address. Every block pays it, so it has over a million transactions, and the explorer reads
 * all of them for each question about it: six seconds or more every time. The gateway tells what changed in a
 * range of blocks at once. So the history comes from there, and the explorer adds the fund up only once in a
 * while. What has changed since then is added to its sums.
 */
import { DEV_FUND_ADDRESS, PON_HEIGHT } from "@/chain/protocol";
import {
  type AddressTx,
  type Block,
  type Hash,
  type Height,
  type Page,
  type SeenAt,
  SourceError,
} from "@/data/contract";
import type { HttpRequest } from "../../net/http";
import { Memo } from "../../net/memo";
import { toZat } from "./amounts";
import { type AddressChange, changesIn } from "./fluxos";
import {
  countedIn,
  type InsightAddress,
  type InsightBlockRow,
  type InsightTx,
  mapAddressTx,
  PARTIES_SHOWN,
} from "./insight";
import type { DecodedBlock } from "./rawblock";

const SECOND = 1_000;
const HOUR = 60 * 60 * SECOND;
const DAY_SECONDS = 86_400;

/** Blocks this deep are not replaced any more, so sums up to there stay right. */
const BURIED = 20;
/** The sums are read again after this long, or there would be more and more changes to add. */
const SUMS_TTL = HOUR;
/** Payments to the fund on one page for which the explorer is asked who sent them. */
const MAX_LOOKUPS = 10;

export interface FundApis {
  explorer<T>(path: string, request?: HttpRequest): Promise<T>;
  gateway<T>(path: string, request?: HttpRequest): Promise<T>;
  /** the newest block known */
  tip(signal?: AbortSignal): Promise<InsightBlockRow>;
  /** the explorer's newest block, asked for now */
  newest(signal?: AbortSignal): Promise<InsightBlockRow>;
  block(height: Height, signal?: AbortSignal): Promise<{ raw: DecodedBlock; block: Block }>;
}

export interface Sums {
  balance: bigint;
  received: bigint;
  txCount: number;
}

function sumOf(changes: readonly AddressChange[]): Sums {
  let balance = 0n;
  let received = 0n;
  for (const { satoshis } of changes) {
    balance += BigInt(satoshis);
    if (satoshis > 0) received += BigInt(satoshis);
  }
  return { balance, received, txCount: new Set(changes.map((change) => change.txid)).size };
}

export class DevFund {
  private readonly memo = new Memo(100);

  constructor(private readonly apis: FundApis) {}

  /** The fund as of the newest line of its history. `rows` is what the page shows of it first. */
  async summary(rows: number, signal?: AbortSignal): Promise<Sums & { lastSeen: SeenAt | null }> {
    const [old, page] = await Promise.all([
      this.memo.get("sums", SUMS_TTL, (s) => this.buriedSums(s), signal),
      this.history([], rows, signal),
    ]);
    const newest = page.items[0];
    if (!newest?.height) return { ...old, lastSeen: null };
    const since = sumOf(await this.changes(old.height + 1, newest.height, signal));
    return {
      balance: old.balance + since.balance,
      received: old.received + since.received,
      txCount: old.txCount + since.txCount,
      lastSeen: { height: newest.height, time: newest.time },
    };
  }

  /**
   * The explorer's sums as of a block that will not be replaced any more. It can take the explorer longer to add
   * the fund up than the next block to come, but it names the newest transaction it counted, and so the block.
   */
  private async buriedSums(signal: AbortSignal): Promise<Sums & { height: Height }> {
    const request = { signal, timeout: 40 * SECOND, attempts: 2 };
    const sums = await this.apis.explorer<InsightAddress>(`/addr/${DEV_FUND_ADDRESS}?from=0&to=10`, request);
    const height = (await this.apis.newest(signal)).height - BURIED;
    const recent = await this.changes(height + 1, height + BURIED, signal);
    const last = recent.find((change) => change.txid === countedIn(sums)[0]);
    if (!last) throw new SourceError("unavailable", "The explorer and the gateway do not agree on the last blocks.");
    const counted = sumOf(recent.filter((change) => change.height <= last.height));
    return {
      height,
      balance: toZat(sums.balance) - counted.balance,
      received: toZat(sums.totalReceived) - counted.received,
      txCount: sums.txApperances - counted.txCount,
    };
  }

  /** Newest first. The cursor is the last block shown and its time. */
  history([shown, time]: readonly number[], limit: number, signal?: AbortSignal): Promise<Page<AddressTx>> {
    if (shown && time) return this.read(shown - 1, time, limit, signal);
    // Kept for a moment, so that the summary is of the very block that the list on the page starts with.
    const newest = async (s: AbortSignal) => {
      const tip = await this.apis.tip(s);
      return this.read(tip.height, tip.time + 1, limit, s);
    };
    return this.memo.get(`newest:${limit}`, 20 * SECOND, newest, signal);
  }

  /** Whole blocks from `top` down, which is older than `end` (in seconds). */
  private async read(top: Height, end: number, limit: number, signal?: AbortSignal): Promise<Page<AddressTx>> {
    // Before proof of node there were only a few payments, so they all fit on the last page.
    const last = top - limit < PON_HEIGHT;
    const bottom = last ? 1 : top - limit + 1;
    const [changes, times] = await Promise.all([
      this.changes(bottom, top, signal),
      this.blockTimes(Math.max(bottom, PON_HEIGHT), top, end, signal),
    ]);
    const all = [...Map.groupBy(changes, (change) => change.txid).values()]
      .map((parts) => ({ ...parts[0]!, delta: sumOf(parts).balance }))
      .sort((a, b) => b.height - a.height || b.blockindex - a.blockindex);
    // The fund pays out rarely, but then in thousands of transactions, and a few blocks fill the page.
    const lowest = last ? bottom : (all[limit - 1]?.height ?? bottom);
    const rows = all.filter((row) => row.height >= lowest);

    let lookups = 0;
    const items = await Promise.all(
      rows.map(async ({ txid, height, blockindex, delta }): Promise<AddressTx> => {
        const row = { txid, height, delta: delta.toString() };
        const time = times.get(height);
        if (blockindex === 0 && time) return { ...row, time, kind: "coinbase", counterparties: [] };
        const asked = delta < 0n || ++lookups <= MAX_LOOKUPS;
        const details = asked ? await this.details(txid, height, delta, signal).catch(() => null) : null;
        signal?.throwIfAborted();
        if (details) return { ...details, ...row };
        if (!time) throw new SourceError("unavailable", `The explorer does not say when block ${height} was made.`);
        // The line counts for the balance, even if nobody says who else took part.
        return { ...row, time, kind: "transfer", counterparties: [] };
      }),
    );
    const oldest = items.at(-1);
    return { items, next: last || !oldest ? null : `${oldest.height}.${oldest.time}` };
  }

  /** What the changes leave out. The block says whom the fund paid, but of an input only which output it spends. */
  private async details(txid: Hash, height: Height, delta: bigint, signal?: AbortSignal) {
    if (delta >= 0n) {
      const ask = (s: AbortSignal) => this.apis.explorer<InsightTx>(`/tx/${txid}`, { signal: s });
      return this.memo.get(txid, HOUR, async (s) => mapAddressTx(await ask(s), DEV_FUND_ADDRESS), signal);
    }
    const { raw, block } = await this.apis.block(height, signal);
    const at = raw.txs.findIndex((tx) => tx.txid === txid);
    const paid = new Set(raw.txs[at]!.outputs.flatMap(({ address }) => address ?? []));
    paid.delete(DEV_FUND_ADDRESS);
    return { time: raw.time, kind: block.txs[at]!.kind, counterparties: [...paid].slice(0, PARTIES_SHOWN) };
  }

  private changes(from: Height, to: Height, signal?: AbortSignal): Promise<AddressChange[]> {
    return changesIn((path, request) => this.apis.gateway(path, request), DEV_FUND_ADDRESS, [from, to], { signal });
  }

  /** The changes come without times. The explorer lists blocks with theirs, but only those of one day (UTC). */
  private async blockTimes(bottom: Height, top: Height, end: number, signal?: AbortSignal) {
    const times = new Map<Height, number>();
    let before = end;
    for (let day = 1; day <= 3 && !times.has(bottom); day++) {
      const midnight = Math.floor((before - 1) / DAY_SECONDS) * DAY_SECONDS;
      const date = new Date(midnight * SECOND).toISOString().slice(0, 10);
      const path = `/blocks?limit=${top - bottom + 1}&blockDate=${date}&startTimestamp=${before}`;
      const { blocks } = await this.apis.explorer<{ blocks: InsightBlockRow[] }>(path, { signal });
      for (const { height, time } of blocks) if (height <= top) times.set(height, time);
      before = midnight;
    }
    return times;
  }
}
