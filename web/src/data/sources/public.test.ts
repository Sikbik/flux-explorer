import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEV_FUND_ADDRESS, mintedBetween } from "@/chain/protocol";
import { verifyBlock } from "@/chain/verify";
import type { Hash, Height, LiveEvent } from "@/data/contract";
import { answers, blocks as eras, nodes, transactions } from "./fixtures";
import { PublicSource } from "./public";
import { decodeBlock } from "./public/rawblock";

/** The recorded end of the chain, served the way the explorer and the gateway do. */
const raw = new Map<Height, { hash: Hash; time: number; hex: string }>();
for (const [height, hex] of Object.entries({ ...eras, ...nodes.blocks })) {
  const { hash, time } = decodeBlock(hex);
  raw.set(Number(height), { hash, time, hex });
}
const [LOW, TOP] = [nodes.before.height + 1, nodes.after.height];
const OPERATOR = answers.address.addrStr;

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
    if (call === "fluxnodecurrentwinner") return answers.winners;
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
    if (path === `/addr/${OPERATOR}?noTxList=1`) return Response.json(answers.address);
    if (path === `/addr/${OPERATOR}/utxo`) return Response.json(answers.utxos);
    if (path.startsWith(`/addrs/${OPERATOR}/txs`)) {
      return Response.json({ totalItems: answers.address.txApperances, items: [transactions.coinbase] });
    }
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
    expect(status.nodes).toEqual({ cumulus: 3_427, nimbus: 1_659, stratus: 1_753 });
    expect(status.nextPayees.nimbus).toMatchObject({ tier: "nimbus", address: "t1c8mTCMGT9mmhyG79inLLiow3Qjpy5BJkP" });
  });

  it("takes node counts and the next payees from the node list once that is there", async () => {
    await source.nodes();
    const status = await source.status();
    expect(status.nodes.cumulus + status.nodes.nimbus + status.nodes.stratus).toBe(nodes.before.rows.length);
    expect(requested(/getfluxnodecount|fluxnodecurrentwinner/)).toEqual([]);
  });
});

describe("addresses", () => {
  it("have a summary, a history and unspent outputs", async () => {
    const summary = await source.address(OPERATOR);
    expect(summary).toMatchObject({
      address: OPERATOR,
      balance: "93703724566065",
      received: "131051863737334",
      sent: "37348139171269",
      txCount: 24_547,
      rank: null,
      lastSeen: { height: 3_234_003, time: 1_797_918_844 },
    });
    const page = await source.addressTxs(OPERATOR, { limit: 1 });
    expect(page).toMatchObject({ total: 24_547, next: "1.24547" });
    expect(page.items[0]).toMatchObject({ kind: "coinbase", delta: "810000000", counterparties: [] });
    const coins = await source.addressUtxos(OPERATOR, { limit: 2 });
    expect(coins.items.map((coin) => coin.height)).toEqual([3_234_006, 3_234_003]);
    expect(coins).toMatchObject({ next: "2", total: 3 });
    expect((await source.addressUtxos(OPERATOR, { cursor: "2" })).next).toBeNull();
  });

  it("do not repeat entries when new ones arrive between two pages", async () => {
    const page = (total: number) =>
      Response.json({ totalItems: total, items: [transactions.coinbase, transactions.app] });
    services.overrides.set(`/addrs/${OPERATOR}/txs?from=2&to=4`, () => page(101));
    // One transaction arrived since the first page, so the first entry here was the last one there.
    const { items, next } = await source.addressTxs(OPERATOR, { cursor: "2.100", limit: 2 });
    expect(items.map((item) => item.kind)).toEqual(["app"]);
    expect(next).toBe("4.101");
  });

  it("are checked before anyone is asked", async () => {
    await expect(source.address("t1nonsense")).rejects.toMatchObject({ kind: "invalid" });
    await expect(source.address(`zs1${"q".repeat(75)}`)).rejects.toMatchObject({ kind: "unsupported" });
    expect(services.requests).toEqual([]);
  });
});

describe("what the public APIs cannot answer", () => {
  it("is refused, and the capabilities say so", async () => {
    expect(source.capabilities).toMatchObject({ nodeHistory: false, producerStats: false, distribution: true });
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
