import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEV_FUND_ADDRESS, mintedBetween } from "@/chain/protocol";
import { verifyBlock } from "@/chain/verify";
import { type AddressTx, type Hash, type Height, type LiveEvent, type Page, TIERS } from "@/data/contract";
import { pause } from "../net/time";
import { answers, blocks as eras, nodes, transactions } from "./fixtures";
import { PublicSource } from "./public";
import type { InsightTx } from "./public/insight";
import { decodeBlock } from "./public/rawblock";

/** The recorded end of the chain, served the way the explorer and the gateway do. */
const raw = new Map<Height, { hash: Hash; time: number; hex: string }>();
for (const [height, hex] of Object.entries({ ...eras, ...nodes.blocks })) {
  const { hash, time } = decodeBlock(hex);
  raw.set(Number(height), { hash, time, hex });
}
const [LOW, TOP] = [nodes.before.height + 1, nodes.after.height];
const OPERATOR = answers.address.addrStr;
/** What the page about an address asks for first */
const SUMS = `/addr/${OPERATOR}?from=0&to=25`;
const HISTORY = `/addrs/${OPERATOR}/txs?from=0&to=25`;
/** The rewards among its unspent outputs, as the gateway tells them */
const CHANGES = answers.utxos.map(({ txid, height, satoshis }) => ({ txid, height, blockindex: 0, satoshis }));

class Services {
  requests: string[] = [];
  /** answers that replace the recorded ones, by path */
  overrides = new Map<string, () => Response | Promise<Response>>();
  running = { most: 0, now: new Map<string, number>() };
  top = TOP;

  readonly fetch = (async (input: string, init?: RequestInit) => {
    init?.signal?.throwIfAborted();
    const url = new URL(input);
    const { host } = url;
    this.running.now.set(host, (this.running.now.get(host) ?? 0) + 1);
    this.running.most = Math.max(this.running.most, this.running.now.get(host)!);
    const path = url.pathname.replace(/^\/(api|daemon)/, "") + url.search;
    this.requests.push(`${host}${path}`);
    await Promise.resolve();
    this.running.now.set(host, this.running.now.get(host)! - 1);
    const override = this.overrides.get(path);
    if (override) return override();
    if (host === "api.runonflux.io") return Response.json(this.gateway(path));
    if (host.startsWith("explorer")) return this.explorer(path);
    return new Response("", { status: 500 });
  }) as typeof fetch;

  private find(id: string) {
    return raw.get(Number(id)) ?? [...raw.values()].find((block) => block.hash === id);
  }

  private gateway(path: string): unknown {
    const [, call, id = ""] = path.split("/");
    const success = (data: unknown) => ({ status: "success", data });
    if (call === "viewdeterministicfluxnodelist") return success(nodes.before.rows);
    if (call === "getblockchaininfo") return answers.chain;
    if (call === "getfluxnodecount") return answers.count;
    if (call === "getaddressdeltas" && id === OPERATOR) return success(CHANGES);
    if (call === "getblock") {
      const block = this.find(id);
      return block ? success(block.hex) : answers.missingHeight;
    }
    return { status: "error", data: { code: -32_601, message: "Method not found" } };
  }

  private explorer(path: string): Response {
    const list = /^\/blocks\?limit=(\d+)$/.exec(path);
    if (list) {
      const rows = [...raw]
        .filter(([height]) => height >= LOW && height <= this.top)
        .sort(([a], [b]) => b - a)
        .slice(0, Number(list[1]))
        .map(([height, { hash, time }]) => ({ height, hash, time }));
      return Response.json({ blocks: rows });
    }
    const [, call, id = ""] = path.split("/");
    if (call === "rawblock") {
      const block = this.find(id);
      return block ? Response.json({ rawblock: block.hex }) : new Response("Not found", { status: 404 });
    }
    if (call === "block-index") {
      const block = Number(id) <= this.top ? raw.get(Number(id)) : undefined;
      return block
        ? Response.json({ blockHash: block.hash })
        : new Response("Block height out of range. Code:-8", { status: 400 });
    }
    if (call === "status?q=getInfo") return Response.json(answers.info);
    if (call === "tx") {
      const tx = Object.values(transactions).find(({ txid }) => txid === id);
      return tx ? Response.json(tx) : new Response("Not found", { status: 404 });
    }
    if (path === SUMS) return Response.json(answers.address);
    if (path === `/addr/${OPERATOR}/utxo`) return Response.json(answers.utxos);
    if (path === HISTORY) return Response.json(answers.history);
    if (path === "/statistics/richest-addresses-list") return Response.json(answers.rich);
    if (path === "/statistics/balance-intervals") return Response.json(answers.intervals);
    return new Response("Not found", { status: 404 });
  }
}

let services: Services;
let source: PublicSource;
const refuse = () => {
  throw new Error("no websocket in this test");
};

beforeEach(() => {
  services = new Services();
  source = new PublicSource({ fetch: services.fetch, webSocket: refuse });
});
afterEach(() => vi.useRealTimers());

const requested = (pattern: RegExp) => services.requests.filter((path) => pattern.test(path));

describe("blocks", () => {
  it("come with producers and payees from the node list", async () => {
    const { items, next } = await source.blocks({ limit: 2 });
    expect(items.map((block) => block.height)).toEqual([TOP, TOP - 1]);
    expect(next).toBe(String(TOP - 1));
    const listed = new Set(nodes.before.rows.map((row) => `${row.txhash}:${row.outidx}`));
    for (const { producer, payouts, kinds, txCount } of items) {
      expect(producer!.tier).not.toBeNull();
      expect(producer!.address).toMatch(/^t[13]/);
      expect(listed).toContain(producer!.collateral);
      expect(payouts.map((p) => p.role)).toEqual(["dev", "cumulus", "nimbus", "stratus"]);
      expect(Object.values(kinds).reduce((a, b) => a + b)).toBe(txCount);
    }
    // The node list, the block list and two blocks
    expect(services.requests).toHaveLength(4);
  });

  it("can be opened by height and by hash, and verified in the browser", async () => {
    const block = await source.block(TOP - 1);
    expect(block).toMatchObject({ height: TOP - 1, confirmations: 2, nextHash: raw.get(TOP)!.hash, type: "pon" });
    const checks = verifyBlock({
      hash: block.hash,
      header: block.header,
      merkleRoot: block.merkleRoot,
      txids: block.txs.map((tx) => tx.txid),
      producerCollateral: block.producer!.collateral,
      producerPubKey: block.producerPubKey,
    });
    expect(checks.map((check) => check.passed)).toEqual([true, true, true]);
    const confirms = block.txs.filter((tx) => tx.kind === "confirm");
    expect(confirms.length).toBeGreaterThan(0);
    for (const { node } of confirms) expect(node!.address).toMatch(/^t[13]/);
    expect((await source.block(block.hash)).height).toBe(TOP - 1);
    expect((await source.block(TOP)).nextHash).toBeNull();
  });

  it("of the mined era have no producer", async () => {
    await source.blocks({ limit: 1 });
    expect(await source.block(558_000)).toMatchObject({ type: "pow", producer: null, producerPubKey: null });
  });

  it("are reported missing when they do not exist", async () => {
    await expect(source.block(TOP + 1)).rejects.toMatchObject({ kind: "notFound" });
    await expect(source.block("ab".repeat(32))).rejects.toMatchObject({ kind: "notFound" });
    await expect(source.block("nonsense")).rejects.toMatchObject({ kind: "invalid" });
  });

  it("are shown without node details when the node list cannot be had", async () => {
    vi.useFakeTimers();
    const down = () => new Response("", { status: 500 });
    services.overrides.set("/viewdeterministicfluxnodelist", down);
    services.overrides.set("/status?q=getFluxNodes", down);
    const request = source.blocks({ limit: 2 });
    await vi.advanceTimersByTimeAsync(5_000);
    const { items } = await request;
    expect(items).toHaveLength(2);
    expect(items[0]!.producer).toEqual({
      collateral: expect.stringMatching(/^[0-9a-f]{64}:\d+$/),
      tier: null,
      ip: null,
      address: null,
    });
  });

  it("fall back to the other API when one fails", async () => {
    vi.useFakeTimers();
    const { hash } = raw.get(TOP)!;
    services.overrides.set(`/rawblock/${hash}`, () => new Response("", { status: 503 }));
    const request = source.block(hash);
    await vi.advanceTimersByTimeAsync(1_000);
    expect((await request).height).toBe(TOP);
    expect(requested(/api\.runonflux\.io\/getblock/)).toHaveLength(1);
  });

  it("must be the ones that were asked for", async () => {
    const { hash } = raw.get(TOP)!;
    services.overrides.set(`/rawblock/${hash}`, () => Response.json({ rawblock: raw.get(TOP - 1)!.hex }));
    await expect(source.block(hash)).rejects.toMatchObject({ kind: "invalid" });
  });
});

describe("the node list", () => {
  it("is loaded once and then follows the chain", async () => {
    services.top = TOP - 1;
    expect(await source.nodes()).toMatchObject({ height: nodes.before.height });
    await source.blocks({ limit: 1 });
    expect((await source.nodes()).height).toBe(TOP - 1);
    services.top = TOP;
    await source.blocks({ limit: 2 });
    const registry = await source.nodes();
    expect(registry.height).toBe(TOP);
    expect(requested(/viewdeterministicfluxnodelist/)).toHaveLength(1);
    const paid = registry.nodes.filter((node) => node.lastPaid === TOP);
    expect(paid.map((node) => node.tier).sort()).toEqual(["cumulus", "nimbus", "stratus"]);
  });

  it("is shared by everyone who asks at the same time", async () => {
    await Promise.all([source.nodes(), source.nodes(), source.blocks({ limit: 2 }), source.search("192.0.2.1")]);
    expect(requested(/viewdeterministicfluxnodelist/)).toHaveLength(1);
  });
});

describe("status", () => {
  it("adds up supply from the last count and the emission since", async () => {
    const status = await source.status();
    expect(status).toMatchObject({ network: "main", height: TOP, headers: TOP, version: "fluxd 9.1.0" });
    const { transparent, sprout, sapling } = status.supply;
    const all = BigInt(transparent!) + BigInt(sprout) + BigInt(sapling);
    expect(all).toBe(43_374_490_261_798_302n + mintedBetween(3_234_011, TOP));
    // What fluxd-rattle counted some blocks later
    expect(BigInt(transparent!) + mintedBetween(TOP, 3_234_137)).toBe(43_365_001_028_141_937n);
  });

  it("does not load the node list for a page that shows none, and does not guess who is paid next", async () => {
    const status = await source.status();
    expect(status.nodes).toEqual({ cumulus: 3_427, nimbus: 1_659, stratus: 1_753 });
    expect(status.nextPayees).toEqual({});
    expect(requested(/viewdeterministicfluxnodelist/)).toEqual([]);
  });

  it("knows from the first moment on who the next block pays", async () => {
    // The first in each queue according to the list recorded at the newest block. The one loaded here is older.
    const next = Object.fromEntries(
      TIERS.map((tier) => {
        const { txhash, outidx } = nodes.after.rows
          .filter((row) => row.tier.toLowerCase() === tier)
          .reduce((first, row) => (row.rank < first.rank ? row : first));
        return [tier, `${txhash}:${outidx}`];
      }),
    );
    expect(nodes.before.height).toBeLessThan(TOP);
    vi.useFakeTimers();
    services.overrides.set("/viewdeterministicfluxnodelist", async () => {
      await pause(1_500);
      return Response.json({ status: "success", data: nodes.before.rows });
    });
    const [asked] = [source.status(), source.nodes()];
    await vi.advanceTimersByTimeAsync(1_600);
    const status = await asked;
    expect(status.height).toBe(TOP);
    for (const tier of TIERS) expect(status.nextPayees[tier]).toMatchObject({ tier, collateral: next[tier] });
    const { cumulus, nimbus, stratus } = status.nodes;
    expect(cumulus + nimbus + stratus).toBe(nodes.before.rows.length);
    expect(requested(/getfluxnodecount/)).toEqual([]);
  });

  it("does not wait for a node list that takes long", async () => {
    vi.useFakeTimers();
    services.overrides.set("/viewdeterministicfluxnodelist", () => new Promise(() => {}));
    const [status] = [source.status(), source.nodes().catch(() => {})];
    await vi.advanceTimersByTimeAsync(4_500);
    expect(await status).toMatchObject({ height: TOP, nodes: { cumulus: 3_427 }, nextPayees: {} });
  });
});

describe("a transaction that waits for a block", () => {
  it("shows its block to a page that asks every ten seconds", async () => {
    vi.useFakeTimers();
    const [waiting] = answers.waiting.history.items as [InsightTx];
    const path = `/tx/${waiting.txid}`;
    services.overrides.set(path, () => Response.json(waiting));
    expect((await source.tx(waiting.txid)).block).toBeNull();
    const block = { blockhash: raw.get(TOP)!.hash, blockheight: TOP, blocktime: raw.get(TOP)!.time };
    services.overrides.set(path, () => Response.json({ ...waiting, ...block, confirmations: 1 }));
    await vi.advanceTimersByTimeAsync(10_000);
    expect((await source.tx(waiting.txid)).block).toMatchObject({ height: TOP });
  });
});

describe("addresses", () => {
  const { address: sums, history } = answers;
  const [newest, second] = history.items as [InsightTx, InsightTx, InsightTx];
  const reward = 315_000_000;
  const answer = (value: unknown) => () => Response.json(value);
  /** The recorded sums before the newest transaction */
  const earlier = {
    ...sums,
    balance: (sums.balanceSat - reward) / 1e8,
    totalReceived: (sums.totalReceivedSat - reward) / 1e8,
    txApperances: sums.txApperances - 1,
    transactions: sums.transactions.slice(1),
  };

  /** The page counts its balances back from the summary, line by line. */
  async function balances() {
    const [summary, page] = await Promise.all([source.address(OPERATOR), source.addressTxs(OPERATOR, { limit: 25 })]);
    const lines = page.items.filter((line) => line.height !== null);
    expect(summary.lastSeen).toEqual({ height: lines[0]!.height, time: lines[0]!.time });
    expect(BigInt(summary.received) - BigInt(summary.sent)).toBe(BigInt(summary.balance));
    const { balance, received, txCount } = summary;
    return { balance, received, txCount, newest: lines[0]!.txid };
  }
  const now = { balance: "93704984566065", received: "131053123737334", txCount: 24_551, newest: newest.txid };
  const before = { balance: "93704669566065", received: "131052808737334", txCount: 24_550, newest: second.txid };

  it("have a summary, a history and unspent outputs", async () => {
    const oldest = `/addrs/${OPERATOR}/txs?from=24550&to=24551`;
    services.overrides.set(oldest, answer({ totalItems: 24_551, items: [transactions.app] }));
    const summary = await source.address(OPERATOR);
    expect(summary).toEqual({
      address: OPERATOR,
      balance: "93704984566065",
      received: "131053123737334",
      sent: "37348139171269",
      txCount: 24_551,
      utxoCount: null,
      firstSeen: { height: 3_234_010, time: transactions.app.blocktime },
      lastSeen: { height: 3_234_145, time: newest.blocktime },
      rank: null,
    });
    const page = await source.addressTxs(OPERATOR, { limit: 25 });
    expect(page).toMatchObject({ total: 24_551, next: "3.24551" });
    expect(page.items[0]).toMatchObject({ kind: "coinbase", delta: String(reward), counterparties: [] });
    // The page and the summary share their requests.
    expect(requested(/\/addrs?\//)).toHaveLength(3);
    const coins = await source.addressUtxos(OPERATOR, { limit: 2 });
    expect(coins.items.map((coin) => coin.height)).toEqual([3_234_145, 3_234_118]);
    expect(coins).toMatchObject({ next: "2", total: 3 });
    expect((await source.addressUtxos(OPERATOR, { cursor: "2" })).next).toBeNull();
    expect((await source.address(OPERATOR)).utxoCount).toBe(3);
  });

  it("have a balance that fits the list next to it, whichever the explorer read first", async () => {
    expect(await balances()).toEqual(now);

    // The newest transaction is in the list, but not yet in the sums.
    source = new PublicSource({ fetch: services.fetch, webSocket: refuse });
    services.overrides.set(SUMS, answer(earlier));
    expect(await balances()).toEqual(now);

    // It is in the sums, but not yet in the list.
    source = new PublicSource({ fetch: services.fetch, webSocket: refuse });
    services.overrides.set(SUMS, answer(sums));
    services.overrides.set(HISTORY, answer({ totalItems: 24_550, items: history.items.slice(1) }));
    services.overrides.set(`/tx/${newest.txid}`, answer(newest));
    expect(await balances()).toEqual(before);
  });

  it("leave out of the balance what waits for a block, and tell since when it waits", async () => {
    const { address: recorded, history: list, pool } = answers.waiting;
    const { addrStr: payer } = recorded;
    const [waiting, last] = list.items as [InsightTx, InsightTx];
    services.overrides.set(`/addr/${payer}?from=0&to=25`, answer(recorded));
    services.overrides.set(`/addrs/${payer}/txs?from=0&to=25`, answer(list));
    services.overrides.set("/getrawmempool/true", answer(pool));
    const [summary, page] = await Promise.all([source.address(payer), source.addressTxs(payer, { limit: 25 })]);
    expect(summary).toMatchObject({
      balance: String(recorded.balanceSat),
      received: String(recorded.totalReceivedSat),
      txCount: 10_792,
      lastSeen: { height: 3_234_272, time: last.blocktime },
    });
    expect(page.items.map((line) => line.height)).toEqual([null, 3_234_272, 3_234_217]);
    // It pays for an app, and the gateway saw it a second before the explorer was asked.
    expect(page.items[0]).toMatchObject({ kind: "app", delta: "-55326000000", time: 1_797_928_642 });
    expect(waiting.time).toBe(1_797_928_643);

    // When nobody knows, it was seen just now, as the explorer says.
    source = new PublicSource({ fetch: services.fetch, webSocket: refuse });
    services.overrides.set("/getrawmempool/true", answer({ status: "success", data: {} }));
    const { items } = await source.addressTxs(payer, { limit: 25 });
    expect(items[0]).toMatchObject({ height: null, time: waiting.time });
  });

  it("have a balance that fits when a waiting transaction gets its block between the two answers", async () => {
    // Nothing of it is in the sums yet, though they name it.
    const ids = [newest.txid, ...sums.transactions.slice(1)];
    services.overrides.set(SUMS, answer({ ...earlier, unconfirmedTxApperances: 1, transactions: ids }));
    expect(await balances()).toEqual(now);
  });

  it("can be new, or have nothing in a block yet", async () => {
    const none = { ...sums, balance: 0, totalReceived: 0, txApperances: 0, transactions: [] };
    services.overrides.set(SUMS, answer(none));
    services.overrides.set(HISTORY, answer({ totalItems: 0, items: [] }));
    const empty = { balance: "0", received: "0", txCount: 0, firstSeen: null, lastSeen: null };
    expect(await source.address(OPERATOR)).toMatchObject(empty);

    // Its first transaction arrives between the two answers.
    source = new PublicSource({ fetch: services.fetch, webSocket: refuse });
    services.overrides.set(HISTORY, answer({ totalItems: 1, items: [newest] }));
    const first = { height: 3_234_145, time: newest.blocktime };
    const one = { balance: String(reward), received: String(reward), txCount: 1, firstSeen: first, lastSeen: first };
    expect(await source.address(OPERATOR)).toMatchObject(one);
  });

  it("have a summary also when the history cannot be had", async () => {
    services.overrides.set(HISTORY, () => new Response("", { status: 404 }));
    const { balance, txCount } = now;
    expect(await source.address(OPERATOR)).toMatchObject({ balance, txCount, firstSeen: null, lastSeen: null });
    // It can take long to fail, so nobody asks for it a second time.
    expect(requested(/\/addrs\//)).toHaveLength(1);
  });

  it("know which unspent outputs are block rewards", async () => {
    const payment = { ...answers.utxos[0]!, txid: "ab".repeat(32) };
    // Of the size of a reward, and in its place
    services.overrides.set(`/addr/${OPERATOR}/utxo`, answer([payment, ...answers.utxos]));
    const rewards = async () =>
      (await source.addressUtxos(OPERATOR, {})).items.filter((coin) => coin.coinbase).map((coin) => coin.txid);
    expect(await rewards()).toEqual(answers.utxos.map((coin) => coin.txid));
    expect(requested(/getaddressdeltas/)).toEqual([`api.runonflux.io/getaddressdeltas/${OPERATOR}/3234065/3234145`]);
    // Without the gateway the amount has to do.
    services.overrides.set(`/getaddressdeltas/${OPERATOR}/3234065/3234145`, () => new Response("", { status: 500 }));
    expect(await rewards()).toHaveLength(4);
  });

  it("do not repeat entries when new ones arrive between two pages", async () => {
    const page = (total: number) =>
      Response.json({ totalItems: total, items: [transactions.coinbase, transactions.app] });
    services.overrides.set(`/addrs/${OPERATOR}/txs?from=2&to=4`, () => page(101));
    // One transaction arrived since the first page, so the first entry here was the last one there.
    const { items, next } = await source.addressTxs(OPERATOR, { cursor: "2.100", limit: 2 });
    expect(items.map((item) => item.kind)).toEqual(["app"]);
    expect(next).toBe("4.101");
    // Five arrived, so the next page has to leave out three more.
    source = new PublicSource({ fetch: services.fetch, webSocket: refuse });
    services.overrides.set(`/addrs/${OPERATOR}/txs?from=2&to=4`, () => page(105));
    expect(await source.addressTxs(OPERATOR, { cursor: "2.100", limit: 2 })).toMatchObject({
      items: [],
      next: "4.102",
    });
  });

  describe("with rewards left out, or nothing but them", () => {
    const TOP_LINE = 3_000_000;

    /** An address with one line or more in each of many blocks, newest first, and rewards or payments at some places. */
    function serve(length: number, places: readonly number[], what: "rewards" | "payments", linesPerBlock = 1) {
      const heightOf = (i: number) => TOP_LINE - Math.floor(i / linesPerBlock);
      const isReward = (i: number) => places.includes(i) === (what === "rewards");
      const id = (i: number) => i.toString(16).padStart(64, "0");
      const line = (i: number) => ({
        ...(isReward(i) ? transactions.coinbase : transactions.app),
        txid: id(i),
        blockheight: heightOf(i),
      });
      const asked: string[] = [];
      let gateway = true;
      const fetchFn = (async (input: string) => {
        const list = /\/txs\?from=(\d+)&to=(\d+)$/.exec(input);
        const change = /\/getaddressdeltas\/\w+\/(\d+)\/(\d+)$/.exec(input);
        const tx = /\/tx\/(\w+)$/.exec(input);
        const [from = 0, to = 0] = (list ?? change ?? []).slice(1).map(Number);
        asked.push(list ? `${from} to ${to}` : tx ? `tx ${Number.parseInt(tx[1]!, 16)}` : "gateway");
        if (tx) return Response.json(line(Number.parseInt(tx[1]!, 16)));
        if (list) {
          const items = Array.from({ length: Math.max(0, Math.min(to, length) - from) }, (_, i) => line(from + i));
          return Response.json({ totalItems: length, items });
        }
        if (!gateway) return new Response("", { status: 502 });
        const data = Array.from({ length }, (_, i) => i)
          .filter((i) => heightOf(i) >= from && heightOf(i) <= to)
          .map((i) => ({ txid: id(i), height: heightOf(i), blockindex: isReward(i) ? 0 : 2, satoshis: 1 }));
        return Response.json({ status: "success", data });
      }) as typeof fetch;
      source = new PublicSource({ fetch: fetchFn, webSocket: refuse });
      const placesOf = (page: Page<AddressTx>) => page.items.map((item) => Number.parseInt(item.txid, 16));
      const all = async (rewards: "only" | "none", limit = 25) => {
        const found: number[] = [];
        let cursor: string | null = null;
        do {
          const page: Page<AddressTx> = await source.addressTxs(OPERATOR, { rewards, cursor, limit });
          expect(page.items.length).toBeLessThanOrEqual(limit);
          expect(page).not.toHaveProperty("total");
          found.push(...placesOf(page));
          cursor = page.next;
        } while (cursor);
        return found;
      };
      const closeGateway = () => {
        gateway = false;
      };
      return { asked, placesOf, all, closeGateway };
    }

    it("read the explorer's list for rewards until a page is full", async () => {
      const { asked, placesOf } = serve(120, [3, 30, 31, 90], "rewards");
      const first = await source.addressTxs(OPERATOR, { rewards: "only", limit: 3 });
      expect(placesOf(first)).toEqual([3, 30, 31]);
      expect(first.next).toBe("32.120");
      expect(asked).toEqual(["0 to 3", "3 to 53"]);
      const second = await source.addressTxs(OPERATOR, { rewards: "only", limit: 3, cursor: first.next });
      expect(placesOf(second)).toEqual([90]);
      expect(second.next).toBeNull();
      expect(asked.slice(2)).toEqual(["32 to 35", "35 to 85", "85 to 135"]);
    });

    it("give up looking for rewards after a while, and go on from there", async () => {
      const { asked } = serve(1_000, [], "rewards");
      const page = await source.addressTxs(OPERATOR, { rewards: "only", limit: 25 });
      expect(page).toEqual({ items: [], next: "175.1000" });
      expect(asked).toHaveLength(4);
    });

    it("ask the gateway where the payments of an operator are", async () => {
      const { asked, placesOf } = serve(5_000, [2, 30, 31, 900, 4_999], "payments");
      const first = await source.addressTxs(OPERATOR, { rewards: "none", limit: 3 });
      expect(placesOf(first)).toEqual([2, 30, 31]);
      expect(first.next).toBe(String(TOP_LINE - 900 + 1));
      expect(asked).toEqual(["0 to 3", "gateway", "tx 30", "tx 31"]);
      const second = await source.addressTxs(OPERATOR, { rewards: "none", limit: 3, cursor: first.next });
      expect(placesOf(second)).toEqual([900, 4_999]);
      expect(asked.filter((what) => what === "0 to 3")).toHaveLength(1);
      // They stay as they are, so nobody asks for them again when the page is refreshed.
      const requests = asked.length;
      await source.addressTxs(OPERATOR, { rewards: "none", limit: 3, cursor: first.next });
      expect(asked.slice(requests).filter((what) => what.startsWith("tx"))).toEqual([]);
    });

    it("do not overlook a payment in the block that the explorer's page ends in", async () => {
      const { placesOf } = serve(40, [3, 9], "payments", 4);
      const page = await source.addressTxs(OPERATOR, { rewards: "none", limit: 2 });
      expect(placesOf(page)).toEqual([3, 9]);
    });

    it("take the explorer's list of whoever gets no rewards", async () => {
      const { asked, placesOf } = serve(60, [], "rewards");
      const page = await source.addressTxs(OPERATOR, { rewards: "none", limit: 25 });
      expect(placesOf(page)).toEqual(Array.from({ length: 25 }, (_, i) => i));
      expect(page.next).toBe("25.60");
      expect(asked).toEqual(["0 to 25"]);
    });

    it("make the whole history together, with the gateway or without it", async () => {
      const payments = [0, 1, 24, 25, 26, 74, 75, 199, 230, 231];
      const { all, closeGateway } = serve(232, payments, "payments");
      const rewards = Array.from({ length: 232 }, (_, i) => i).filter((i) => !payments.includes(i));
      expect(await all("only")).toEqual(rewards);
      expect(await all("none")).toEqual(payments);
      expect(await all("none", 4)).toEqual(payments);
      closeGateway();
      expect(await all("none")).toEqual(payments);
    });

    it("can name the rewards of the dev fund, but not search for its few payments", async () => {
      const { time } = raw.get(TOP)!;
      const changes = [
        { txid: "aa", height: TOP - 1, blockindex: 0, satoshis: 45_000_000 },
        { txid: "bb", height: TOP, blockindex: 0, satoshis: 45_000_000 },
        { txid: "cc", height: TOP, blockindex: 3, satoshis: -90_000_000 },
      ];
      const range = `/getaddressdeltas/${DEV_FUND_ADDRESS}/${TOP - 1}/${TOP}`;
      services.overrides.set(range, answer({ status: "success", data: changes }));
      const day = new Date(time * 1000).toISOString().slice(0, 10);
      const rows = [TOP, TOP - 1].map((height) => ({
        height,
        hash: raw.get(height)!.hash,
        time: raw.get(height)!.time,
      }));
      services.overrides.set(`/blocks?limit=2&blockDate=${day}&startTimestamp=${time + 1}`, answer({ blocks: rows }));
      const txids = async (rewards?: "only") => {
        const { items } = await source.addressTxs(DEV_FUND_ADDRESS, { rewards, limit: 2 });
        return items.map((line) => line.txid);
      };
      expect(await txids()).toEqual(["cc", "bb"]);
      expect(await txids("only")).toEqual(["bb"]);
      await expect(source.addressTxs(DEV_FUND_ADDRESS, { rewards: "none" })).rejects.toMatchObject({
        kind: "unsupported",
      });
    });

    it("count what waits for a block as no reward", async () => {
      const { address: recorded, history: list, pool } = answers.waiting;
      const { addrStr: payer } = recorded;
      services.overrides.set(`/addrs/${payer}/txs?from=0&to=25`, answer({ ...list, totalItems: list.items.length }));
      services.overrides.set("/getrawmempool/true", answer(pool));
      const { items } = await source.addressTxs(payer, { rewards: "none", limit: 25 });
      expect(items.map((line) => line.height)).toEqual([null, 3_234_272, 3_234_217]);
      expect(items[0]!.time).toBe(1_797_928_642);
      expect((await source.addressTxs(payer, { rewards: "only", limit: 25 })).items).toEqual([]);
    });
  });

  it("are checked before anyone is asked", async () => {
    await expect(source.address("t1nonsense")).rejects.toMatchObject({ kind: "invalid" });
    await expect(source.address(`zs1${"q".repeat(75)}`)).rejects.toMatchObject({ kind: "unsupported" });
    expect(services.requests).toEqual([]);
  });
});

describe("what the public APIs cannot answer", () => {
  it("is refused, and the capabilities say so", async () => {
    const lacking = {
      nodeHistory: false,
      producerStats: false,
      counterparties: false,
      graph: false,
      pairHistory: false,
    };
    expect(source.capabilities).toMatchObject({ ...lacking, distribution: true });
    await expect(source.addressCounterparties()).rejects.toMatchObject({ kind: "unsupported" });
    await expect(source.addressGraph()).rejects.toMatchObject({ kind: "unsupported" });
    await expect(source.addressTxsWith()).rejects.toMatchObject({ kind: "unsupported" });
    await expect(source.nodeHistory()).rejects.toMatchObject({ kind: "unsupported" });
    await expect(source.producerStats()).rejects.toMatchObject({ kind: "unsupported" });
    await expect(source.addressUtxos(DEV_FUND_ADDRESS, {})).rejects.toMatchObject({ kind: "unsupported" });
    expect(services.requests).toEqual([]);
  });
});

describe("lists and search", () => {
  it("serves the rich list in pages from one answer", async () => {
    const first = await source.richList({ limit: 5 });
    const second = await source.richList({ cursor: first.next, limit: 50 });
    expect([...first.items, ...second.items].map((entry) => entry.rank)).toEqual(answers.rich.map((_, i) => i + 1));
    expect(second.next).toBeNull();
    const { addresses, top } = await source.distribution();
    expect(addresses).toBe(answers.intervals.reduce((total, row) => total + row.count, 0));
    expect(top.map(({ n }) => n)).toEqual([10]);
    expect(requested(/richest-addresses-list/)).toHaveLength(1);
  });

  it("finds blocks, transactions and nodes", async () => {
    const { hash } = raw.get(TOP)!;
    expect(await source.search(String(TOP))).toEqual([{ type: "block", id: String(TOP) }]);
    expect(await source.search(String(TOP + 1))).toEqual([]);
    expect(await source.search(hash)).toEqual([{ type: "block", id: hash }]);
    expect(await source.search(transactions.app.txid)).toEqual([{ type: "tx", id: transactions.app.txid }]);
    const row = nodes.before.rows[0]!;
    const collateral = `${row.txhash}:${row.outidx}`;
    expect(await source.search(collateral)).toEqual([{ type: "node", id: collateral }]);
    expect(await source.search(row.ip)).toContainEqual({ type: "node", id: collateral });
    expect(await source.search("nothing like it")).toEqual([]);
  });
});

describe("a page that stays open", () => {
  it("does not remember the hash of every block it saw", () => {
    const inside = Object(source);
    for (let height = 1; height <= 6_000; height++) inside.onChain(height, `hash${height}`);
    expect(inside.hashOf(900)).toBeUndefined();
    expect(inside.hashOf(1_100)).toBe("hash1100");
  });
});

describe("good manners", () => {
  it("never has more than four requests running at one host", async () => {
    await Promise.all([source.status(), source.blocks({ limit: 2 }), source.nodes(), source.address(OPERATOR)]);
    expect(services.running.most).toBeLessThanOrEqual(4);
  });

  it("stops waiting when the caller has left", async () => {
    const controller = new AbortController();
    const request = source.block(TOP, controller.signal);
    controller.abort();
    await expect(request).rejects.toBe(controller.signal.reason);
  });
});

describe("live blocks", () => {
  it("arrive with node details while the websocket is down", async () => {
    vi.useFakeTimers({ now: raw.get(TOP - 1)!.time * 1000 + 5_000 });
    services.top = TOP - 1;
    const events: LiveEvent[] = [];
    const stop = source.subscribe((event) => events.push(event));
    await vi.advanceTimersByTimeAsync(3_000);
    services.top = TOP;
    await vi.advanceTimersByTimeAsync(35_000);
    const blocks = events.filter((event) => event.type === "block");
    expect(blocks.map(({ block }) => block.height)).toEqual([TOP - 1, TOP]);
    for (const { block, confirms } of blocks) {
      expect(block.payouts.filter((payout) => payout.node)).toHaveLength(3);
      expect(confirms).toHaveLength(block.kinds.confirm);
      for (const node of confirms) expect(node.address).toMatch(/^t[13]/);
    }
    expect(events).toContainEqual({ type: "connection", state: "polling" });
    stop();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(vi.getTimerCount()).toBe(0);
  });
});
