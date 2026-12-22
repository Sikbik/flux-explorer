import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEV_FUND_ADDRESS, PON_HEIGHT } from "@/chain/protocol";
import { type AddressTx, type Block, SourceError, type TxKind } from "@/data/contract";
import { DevFund } from "./devfund";
import type { AddressChange } from "./fluxos";
import type { InsightAddress, InsightBlockRow, InsightTx } from "./insight";
import type { DecodedBlock } from "./rawblock";

/** Late on a day, so that the chain crosses midnight UTC in the middle. */
const START = Date.UTC(2026, 11, 21, 23, 30) / 1000;
const REWARD = 45_000_000;
const PARTNER = "t1Partner";

interface Tx {
  txid: string;
  /** one number for each output to the fund, a negative one for each input from it */
  changes: number[];
  /** who the outputs that do not go to the fund go to, and whose the other inputs are */
  others: string[];
}

/** A short chain in which every block pays the fund, and the services that tell about it, with their ways. */
class Services {
  blocks = new Map<number, { hash: string; time: number; txs: Tx[] }>();
  requests: string[] = [];
  /** the gateway hears of blocks later */
  gatewayBehind = 0;
  /** called while the explorer counts, after it looked */
  counting: () => void | Promise<void> = () => {};
  explorerDown = false;

  constructor(length: number) {
    this.block(1_992_063, [{ txid: "gift", changes: [1_000_000], others: [PARTNER] }], START - 9_000_000);
    this.block(1_992_071, [{ txid: "test", changes: [-1_000_000], others: ["t3Other"] }], START - 8_000_000);
    for (let i = 0; i < length; i++) this.add();
  }

  get top(): number {
    return Math.max(...this.blocks.keys());
  }

  private block(height: number, txs: Tx[], time: number, branch = "a") {
    // The fund gets the fees of a block as well.
    const fees = height % 4 === 0 ? 36_150 : 0;
    const reward = { txid: `reward ${branch}${height}`, changes: [REWARD + fees], others: [] };
    this.blocks.set(height, { hash: `${branch}${height}`, time, txs: height >= PON_HEIGHT ? [reward, ...txs] : txs });
  }

  add(txs: Tx[] = [], branch = "a") {
    const height = Math.max(PON_HEIGHT, this.top + 1);
    this.block(height, txs, START + (height - PON_HEIGHT) * 30, branch);
  }

  private changes(from: number, to: number): AddressChange[] {
    return [...this.blocks].flatMap(([height, { txs }]) =>
      height < from || height > to
        ? []
        : txs.flatMap(({ txid, changes }, i) => {
            const blockindex = height >= PON_HEIGHT ? i : i + 1;
            return changes.map((satoshis) => ({ txid, height, blockindex, satoshis }));
          }),
    );
  }

  /** What is right at a height. */
  at(height: number) {
    const changes = this.changes(1, height);
    const sum = (values: number[]) => BigInt(values.reduce((total, value) => total + value, 0));
    return {
      balance: sum(changes.map((change) => change.satoshis)),
      received: sum(changes.map((change) => Math.max(0, change.satoshis))),
      txCount: new Set(changes.map((change) => change.txid)).size,
    };
  }

  private row = (height: number): InsightBlockRow => {
    const { hash, time } = this.blocks.get(height)!;
    return { height, hash, time };
  };

  readonly fund = new DevFund({
    explorer: async <T>(path: string) => (await this.explorer(path)) as T,
    gateway: async <T>(path: string) => {
      this.requests.push(path);
      const [, call, address, from, to] = path.split("/");
      expect([call, address]).toEqual(["getaddressdeltas", DEV_FUND_ADDRESS]);
      if (Number(to) > this.top - this.gatewayBehind) throw new SourceError("notFound", "outside chain range");
      return this.changes(Number(from), Number(to)) as T;
    },
    tip: async () => this.row(this.top),
    newest: async () => this.row(this.top),
    block: async (height) => {
      this.requests.push(`block ${height}`);
      const { time, txs } = this.blocks.get(height)!;
      const raw = txs.map(({ txid, others }) => ({ txid, outputs: others.map((address) => ({ address })) }));
      const kinds = txs.map(({ txid }): { kind: TxKind } => ({ kind: txid.startsWith("app") ? "app" : "transfer" }));
      return { raw: { time, txs: raw } as unknown as DecodedBlock, block: { txs: kinds } as unknown as Block };
    },
  });

  private async explorer(path: string): Promise<unknown> {
    this.requests.push(path);
    const url = new URL(path, "https://explorer.example");
    const [, call, id] = url.pathname.split("/");
    const query = (name: string) => url.searchParams.get(name)!;
    if (call === "blocks") {
      const day = Date.parse(query("blockDate")) / 1000;
      const end = Math.min(day + 86_400, Number(query("startTimestamp")));
      const rows = [...this.blocks.keys()].map(this.row).filter(({ time }) => time >= day && time < end);
      return { blocks: rows.sort((a, b) => b.time - a.time).slice(0, Number(query("limit"))) };
    }
    if (call === "addr") {
      const { balance, received, txCount } = this.at(this.top);
      const transactions = [...new Set(this.changes(1, this.top).map(({ txid }) => txid))].reverse();
      await this.counting();
      const sums: InsightAddress = {
        addrStr: id!,
        balance: Number(balance) / 1e8,
        totalReceived: Number(received) / 1e8,
        totalSent: Number(received - balance) / 1e8,
        txApperances: txCount,
        unconfirmedTxApperances: 1,
        transactions: ["waiting for a block", ...transactions].slice(0, 10),
      };
      return sums;
    }
    if (this.explorerDown) throw new SourceError("unavailable", "down");
    const [height, { hash, time, txs }] = [...this.blocks].find(([, block]) => block.txs.some((t) => t.txid === id))!;
    const { others, changes } = txs.find((tx) => tx.txid === id)!;
    const out = (address: string, value: number, n: number) => ({
      n,
      value: (value / 1e8).toFixed(8),
      scriptPubKey: { type: "pubkeyhash", addresses: [address] },
    });
    const tx: InsightTx = {
      txid: id!,
      version: 4,
      blockhash: hash,
      blockheight: height,
      blocktime: time,
      vin: others.map((addr) => ({ txid: "before", vout: 0, addr, valueSat: 9 })),
      vout: changes.map((value, n) => out(DEV_FUND_ADDRESS, value, n)),
    };
    return tx;
  }
}

const requested = (services: Services, pattern: RegExp) => services.requests.filter((path) => pattern.test(path));

/** All pages, and that they walk back from the balance to nothing. */
async function walk(services: Services, limit: number) {
  const [{ balance, txCount }, first] = await Promise.all([
    services.fund.summary(limit),
    services.fund.history([], limit),
  ]);
  const pages = [first];
  while (pages.at(-1)!.next) {
    const cursor = pages.at(-1)!.next!.split(".").map(Number);
    pages.push(await services.fund.history(cursor, limit));
  }
  const rows = pages.flatMap((page) => page.items);
  expect(rows.reduce((left, row) => left - BigInt(row.delta), balance)).toBe(0n);
  expect(rows).toHaveLength(txCount);
  expect(new Set(rows.map((row) => row.txid)).size).toBe(txCount);
  return { pages, rows };
}

const payout = (txid: string, others = ["t3Exchange"]): Tx => ({ txid, changes: [-REWARD, -REWARD], others });
const gift = (txid: string): Tx => ({ txid, changes: [7], others: [PARTNER, PARTNER] });
const ordered = (rows: AddressTx[]) => rows.every((row, i) => i === 0 || rows[i - 1]!.height! >= row.height!);

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("the dev fund's history", () => {
  it("goes back to its first payment, over midnight and in whole blocks", async () => {
    const services = new Services(130);
    services.add([payout("out1"), gift("in1")]);
    services.add();
    const { pages, rows } = await walk(services, 25);
    expect(ordered(rows)).toBe(true);
    expect(pages.map((page) => page.items.length)).toEqual([25, 25, 25, 25, 25, 11]);
    // The explorer lists the blocks of each day apart. Here one day ends after 60 blocks.
    const times = new Map(rows.map((row) => [row.height, row.time]));
    for (const [height, { time }] of services.blocks) expect(times.get(height)).toBe(time);
    expect(rows.slice(-2).map((row) => row.txid)).toEqual(["test", "gift"]);
  });

  it("names whom the fund paid and who paid it", async () => {
    const services = new Services(40);
    services.add([payout("out1", [DEV_FUND_ADDRESS, "t3A", "t3B", "t3A", "t3C", "t3D", "t3E"]), gift("in1")]);
    services.add([payout("app1")]);
    const { items } = await services.fund.history([], 25);
    const known = (txid: string) => items.find((item) => item.txid === txid);
    expect(known("out1")).toMatchObject({
      delta: String(-2 * REWARD),
      kind: "transfer",
      counterparties: ["t3A", "t3B", "t3C", "t3D"],
    });
    expect(known("app1")).toMatchObject({ kind: "app", counterparties: ["t3Exchange"] });
    expect(known("in1")).toMatchObject({ delta: "7", kind: "transfer", counterparties: [PARTNER] });
    // Two lines of the newest block, three of the one before and the rewards of twenty more
    expect(items.filter((item) => item.kind === "coinbase")).toHaveLength(22);
    expect(requested(services, /^\/tx/)).toEqual(["/tx/in1"]);
  });

  it("fills a page with a few blocks when the fund pays a lot, and asks for few senders", async () => {
    const services = new Services(40);
    for (let i = 0; i < 6; i++) services.add(Array.from({ length: 11 }, (_, n) => payout(`out${i} ${n}`)));
    services.add(Array.from({ length: 30 }, (_, n) => gift(`in${n}`)));
    const { items, next } = await services.fund.history([], 25);
    expect(items).toHaveLength(31);
    expect(next).toMatch(new RegExp(`^${services.top}\\.`));
    expect(requested(services, /^\/tx/)).toHaveLength(10);
    expect(items.filter((item) => item.counterparties.length > 0)).toHaveLength(10);
    const second = await services.fund.history(next!.split(".").map(Number), 25);
    expect(second.items).toHaveLength(36);
    expect(new Set(second.items.map((item) => item.height)).size).toBe(3);
    await walk(services, 25);
  });

  it("keeps a line whose other side nobody tells, and does not make up a time", async () => {
    const services = new Services(40);
    services.add([gift("in1")]);
    services.explorerDown = true;
    const { items } = await services.fund.history([], 25);
    expect(items[0]).toMatchObject({ txid: "in1", delta: "7", kind: "transfer", counterparties: [] });
    // The time of the first payments comes with that answer, as the list of blocks does not go back that far.
    const last = [PON_HEIGHT + 3, START + 90];
    await expect(services.fund.history(last, 25)).rejects.toMatchObject({ kind: "unavailable" });
  });

  it("waits a moment for a gateway that does not have the newest block yet", async () => {
    const services = new Services(40);
    services.gatewayBehind = 1;
    const page = services.fund.history([], 25);
    await vi.advanceTimersByTimeAsync(500);
    services.gatewayBehind = 0;
    await vi.advanceTimersByTimeAsync(600);
    expect((await page).items[0]!.height).toBe(services.top);

    services.gatewayBehind = 1;
    await vi.advanceTimersByTimeAsync(20_000);
    const refused = expect(services.fund.history([], 25)).rejects.toMatchObject({ kind: "unavailable" });
    await vi.advanceTimersByTimeAsync(10_000);
    await refused;
  });
});

describe("the dev fund's summary", () => {
  const both = async (services: Services) => {
    const [summary, page] = await Promise.all([services.fund.summary(25), services.fund.history([], 25)]);
    const { lastSeen, ...sums } = summary;
    // The balance is the one after the first line of the list that the page shows with it.
    const { height, time } = page.items[0]!;
    expect(lastSeen).toEqual({ height, time });
    expect(sums).toEqual(services.at(height!));
    return height;
  };

  it("fits the list while blocks come, though the explorer adds the fund up only once", async () => {
    const services = new Services(60);
    expect(await both(services)).toBe(services.top);
    for (const txs of [[], [payout("out1")], [gift("in1"), payout("out2")], []]) {
      for (let i = 0; i < 9; i++) services.add(i === 4 ? txs : []);
      await vi.advanceTimersByTimeAsync(5 * 60_000);
      expect(await both(services)).toBe(services.top);
    }
    expect(requested(services, /^\/addr/)).toHaveLength(1);
    // It is not kept forever, so the changes to add stay few.
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    await both(services);
    expect(requested(services, /^\/addr/)).toHaveLength(2);
  });

  it.each([0, 1, 2])("is right when %i blocks come while the explorer counts", async (blocks) => {
    const services = new Services(60);
    services.counting = async () => {
      await vi.advanceTimersByTimeAsync(6_000);
      for (let i = 0; i < blocks; i++) services.add([payout(`out${i}`)]);
    };
    const before = services.top;
    expect(await both(services)).toBe(before);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(await both(services)).toBe(before + blocks);
  });

  it("is of the block that the list on the page starts with, also if it is asked for a little later", async () => {
    const services = new Services(60);
    const { items } = await services.fund.history([], 25);
    services.add([payout("out1")]);
    await vi.advanceTimersByTimeAsync(2_000);
    const { lastSeen, ...sums } = await services.fund.summary(25);
    expect(lastSeen!.height).toBe(items[0]!.height);
    expect(sums).toEqual(services.at(items[0]!.height!));
  });

  it("stays right when blocks it was read with are replaced", async () => {
    const services = new Services(60);
    services.add([payout("out1")]);
    await both(services);
    // The payment lands in a later block of the new branch.
    services.blocks.delete(services.top);
    services.add([], "b");
    services.add([payout("out1")], "b");
    await vi.advanceTimersByTimeAsync(20_000);
    expect(await both(services)).toBe(services.top);
  });

  it("is not guessed when the two services disagree", async () => {
    const services = new Services(60);
    services.counting = () => {
      for (let i = 0; i < 30; i++) services.add();
    };
    await expect(services.fund.summary(25)).rejects.toMatchObject({ kind: "unavailable" });
  });
});
