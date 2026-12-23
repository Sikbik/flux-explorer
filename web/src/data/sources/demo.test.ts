import { afterEach, describe, expect, it, vi } from "vitest";
import { DEV_FUND_ADDRESS, devRewardAt, subsidyAt, tierRewardAt } from "@/chain/protocol";
import { verifyBlock } from "@/chain/verify";
import {
  type AddressTx,
  type Block,
  type BlockSummary,
  type LiveEvent,
  type Page,
  type Payout,
  type RichEntry,
  SourceError,
  TIERS,
  type Transaction,
  type TxKind,
  type Utxo,
} from "@/data/contract";
import { DemoSource, readDemoOptions } from "./demo";
import { CONFIRM_EVERY } from "./demo/world";

const START = Date.UTC(2026, 2, 1) / 1000;
const DAY = 86_400;

/** A small network with twelve days of history, and a clock that only moves when told to. */
const clock = { now: (START + 12 * DAY + 5 * 3_600) * 1000 };
const SMALL = {
  seed: 5,
  start: START,
  nodes: { cumulus: 60, nimbus: 30, stratus: 34 },
  operators: 25,
  holders: 300,
  now: () => clock.now,
};
const source = new DemoSource(SMALL);
const { height: tip } = await source.status();

const sum = (values: readonly string[]): bigint => values.reduce((total, value) => total + BigInt(value), 0n);

async function everything<T>(load: (cursor: string | null) => Promise<Page<T>>): Promise<T[]> {
  const items: T[] = [];
  let cursor: string | null = null;
  do {
    const page: Page<T> = await load(cursor);
    items.push(...page.items);
    cursor = page.next;
  } while (cursor !== null);
  return items;
}

const richList = (demo = source) => everything<RichEntry>((cursor) => demo.richList({ cursor, limit: 100 }));
const history = (address: string, demo = source) =>
  everything<AddressTx>((cursor) => demo.addressTxs(address, { cursor, limit: 100 }));
const unspent = (address: string, demo = source) =>
  everything<Utxo>((cursor) => demo.addressUtxos(address, { cursor, limit: 500 }));

/** History and unspent outputs must both add up to the balance. */
async function audit({ address, balance, txCount, rank }: RichEntry, demo = source): Promise<void> {
  const [summary, entries, coins] = await Promise.all([
    demo.address(address),
    history(address, demo),
    unspent(address, demo),
  ]);
  expect(summary).toMatchObject({ balance, txCount, rank, utxoCount: coins.length });
  expect(BigInt(summary.received) - BigInt(summary.sent)).toBe(BigInt(balance));
  expect(sum(entries.map((entry) => entry.delta))).toBe(BigInt(balance));
  expect(sum(coins.map((coin) => coin.value))).toBe(BigInt(balance));
  expect(entries).toHaveLength(txCount!);
  expect(new Set(entries.map((entry) => entry.txid)).size).toBe(txCount);
  expect(entries[0]!.height).toBe(summary.lastSeen!.height);
  expect(entries.at(-1)!.height).toBe(summary.firstSeen!.height);
  const heights = entries.map((entry) => entry.height!);
  expect(heights).toEqual([...heights].sort((a, b) => b - a));
}

/** Checks every payment in the newest blocks against the outputs it spends. Returns the kinds it met. */
async function followCoins(demo: DemoSource, blocks: number): Promise<Set<TxKind>> {
  const { height: newest } = await demo.status();
  const seen = new Map<string, Transaction>();
  const load = async (txid: string) => {
    const tx = seen.get(txid) ?? (await demo.tx(txid));
    seen.set(txid, tx);
    return tx;
  };
  const kinds = new Set<TxKind>();
  for (let before = newest + 1; before > newest - blocks; before -= 100) {
    for (const { height, kinds: count } of (await demo.blocks({ before, limit: 100 })).items) {
      if (count.transfer + count.app + count.shielded === 0) continue;
      for (const { txid, kind, value, inputs, outputs } of (await demo.block(height)).txs) {
        const tx = await load(txid);
        expect([tx.kind, tx.inputs.length, tx.outputs.length]).toEqual([kind, inputs, outputs]);
        // It pays no fee: it collects those of the others.
        if (kind === "coinbase") expect(tx.fee).toBe("0");
        if (kind === "coinbase" || kind === "confirm" || kind === "start") continue;
        kinds.add(kind);
        for (const input of tx.inputs) {
          const origin = await load(input.txid!);
          const output = origin.outputs[input.vout!]!;
          expect([output.value, output.address]).toEqual([input.value, input.address]);
          expect(output.spentBy).toEqual({ txid, height });
          if (origin.kind === "coinbase") expect(height - origin.block!.height).toBeGreaterThanOrEqual(100);
        }
        expect(sum(tx.outputs.map((output) => output.value))).toBe(BigInt(value));
        const pools = tx.shielded ?? { saplingBalance: "0", sproutIn: "0", sproutOut: "0" };
        const into = sum([...tx.inputs.map((input) => input.value!), pools.saplingBalance, pools.sproutOut]);
        expect(into - BigInt(pools.sproutIn)).toBe(BigInt(value) + BigInt(tx.fee!));
        if (kind === "app") {
          expect(tx.outputs.at(-1)).toMatchObject({ type: "opreturn", value: "0", address: null });
          expect(tx.outputs.at(-1)!.data).toMatch(/^[0-9a-f]{128}$/);
        }
      }
    }
  }
  return kinds;
}

const checksOf = (block: Block) =>
  verifyBlock({
    hash: block.hash,
    header: block.header,
    merkleRoot: block.merkleRoot,
    txids: block.txs.map((tx) => tx.txid),
    producerCollateral: block.producer!.collateral,
    producerPubKey: block.producerPubKey,
  }).map((check) => check.passed);

const missing = expect.objectContaining({ name: "SourceError", kind: "notFound" });

describe("the simulated network", () => {
  it("does not pass for the Flux chain", async () => {
    const status = await source.status();
    expect(source.label).toBe("Simulation");
    expect(status).toMatchObject({ network: "test", version: "simulation" });
    const { nodes } = await source.nodes();
    for (const { ip } of nodes)
      expect(ip).toMatch(/^(192\.0\.2|198\.51\.100|203\.0\.113|198\.1[89]\.\d+)\.\d+(:\d+)?$/);
    const places = await source.locations();
    for (const { ip } of nodes) expect(places.get(ip.split(":")[0]!)?.org).toMatch(/^Simulated /);
  });

  it("has the size and the shape of the real network", async () => {
    const real = new DemoSource({ now: () => Date.UTC(2026, 11, 22) });
    const { nodes, height, supply } = await real.status();
    // Heights and supply are close to those of the Flux chain on that day.
    expect(height).toBeGreaterThan(3_230_000);
    expect(height).toBeLessThan(3_237_000);
    const total = BigInt(supply.transparent!) + BigInt(supply.sprout) + BigInt(supply.sapling);
    expect(Number(total / 100_000_000n)).toBeCloseTo(433_744_000, -5);
    expect(nodes.cumulus + nodes.nimbus + nodes.stratus).toBeGreaterThan(6_500);

    // A few cities hold most nodes, hundreds of places a few each.
    const places = await real.locations();
    const registry = await real.nodes();
    const sites = Map.groupBy(registry.nodes, ({ ip }) => {
      const { lat, lon } = places.get(ip.split(":")[0]!)!;
      return `${lat},${lon}`;
    });
    const sizes = [...sites.values()].map((site) => site.length).sort((a, b) => b - a);
    const share = (count: number) => sizes.slice(0, count).reduce((a, b) => a + b) / registry.nodes.length;
    expect(sizes.length).toBeGreaterThan(400);
    expect(sizes.length).toBeLessThan(550);
    expect(sizes[0]).toBeGreaterThan(1_000);
    expect(share(10)).toBeGreaterThan(0.45);
    expect(share(10)).toBeLessThan(0.65);
    expect(sizes[200]).toBeLessThan(10);
  });

  it("is the same for the same seed and another one for another seed", async () => {
    const view = async (demo: DemoSource) => ({
      status: await demo.status(),
      blocks: await demo.blocks({ limit: 5 }),
      rich: await demo.richList({ limit: 20 }),
      days: await demo.dailyStats({ from: "2026-03-01", to: "2026-03-31" }),
    });
    const [here, twin, other] = await Promise.all([
      view(source),
      view(new DemoSource(SMALL)),
      view(new DemoSource({ ...SMALL, seed: 6 })),
    ]);
    expect(twin).toEqual(here);
    expect(other.status.hash).not.toBe(here.status.hash);
    expect(other.rich.items[0]!.address).not.toBe(here.rich.items[0]!.address);
  });

  it("does not depend on when it was opened", async () => {
    const early = { now: (START + 3 * DAY) * 1000 };
    const patient = new DemoSource({ ...SMALL, now: () => early.now });
    await patient.status();
    for (const day of [4, 9, 9.5]) {
      early.now = (START + day * DAY) * 1000;
      await patient.status();
    }
    early.now = clock.now;
    expect(await patient.status()).toEqual(await source.status());
    expect(await patient.block(tip)).toEqual(await source.block(tip));
  });

  it("pays exactly what the emission schedule and the fees say", async () => {
    const paidTo = (payouts: Payout[], role: string) => BigInt(payouts.find((p) => p.role === role)!.value);
    let fees = 0n;
    for (let before = tip + 1; before > tip - 1_000; before -= 100) {
      for (const block of (await source.blocks({ before, limit: 100 })).items) {
        fees += BigInt(block.fees!);
        expect(BigInt(block.reward)).toBe(subsidyAt(block.height)! + BigInt(block.fees!));
        expect(paidTo(block.payouts, "dev")).toBe(devRewardAt(block.height)! + BigInt(block.fees!));
        for (const tier of TIERS) expect(paidTo(block.payouts, tier)).toBe(tierRewardAt(block.height, tier));
        expect(sum(block.payouts.map((p) => p.value))).toBe(BigInt(block.reward));
      }
    }
    expect(fees).toBeGreaterThan(0n);
  });

  it("pays whoever is next in line and sends them to the back", async () => {
    const time = { now: clock.now };
    const moving = new DemoSource({ ...SMALL, now: () => time.now });
    let last = await moving.status();
    for (let blocks = 0; blocks < 40; ) {
      time.now += 5_000;
      const status = await moving.status();
      if (status.height === last.height) continue;
      expect(status.height).toBe(last.height + 1);
      const { payouts } = await moving.block(status.height);
      const { nodes } = await moving.nodes();
      for (const tier of TIERS) {
        const paid = payouts.find((p) => p.role === tier)!.node!;
        expect(paid).toEqual(last.nextPayees[tier]);
        const queue = nodes.filter((node) => node.tier === tier);
        expect(queue.map((node) => node.rank)).toEqual(queue.map((_, i) => i));
        // It is last now, unless its owner spent the collateral in this very block.
        const at = queue.findIndex((node) => node.collateral === paid.collateral);
        if (at >= 0) expect([at, queue[at]!.lastPaid]).toEqual([queue.length - 1, status.height]);
      }
      last = status;
      blocks++;
    }
  });

  it("shares blocks among all nodes and remembers each node's part", async () => {
    const producers = await source.producerStats(5_000);
    expect(producers.reduce((total, p) => total + p.blocks, 0)).toBe(5_000);
    expect(producers.length).toBeGreaterThan(100);
    expect(producers.map((p) => p.blocks)).toEqual(producers.map((p) => p.blocks).sort((a, b) => b - a));

    const { collateral, blocks, tier } = producers[0]!;
    const record = await source.nodeHistory(collateral);
    expect(record.producedBlocks.filter((height) => height > tip - 5_000)).toHaveLength(blocks);
    expect((await source.block(record.producedBlocks[0]!)).producer!.collateral).toBe(collateral);
    const { height, value } = record.payouts[0]!;
    const payout = (await source.block(height)).payouts.find((p) => p.role === tier)!;
    expect([payout.node!.collateral, payout.value]).toEqual([collateral, value]);
    await expect(source.nodeHistory(`${"ab".repeat(32)}:0`)).rejects.toEqual(missing);
  });

  it("describes a node as it is, or as it was when it left", async () => {
    const { nodes } = await source.nodes();
    for (const node of [nodes[0]!, nodes.at(-1)!]) {
      expect(await source.nodeHistory(node.collateral)).toMatchObject({ ...node, left: null });
    }

    const present = new Set(nodes.map((node) => node.collateral));
    const gone = new Set<string>();
    for (let height = tip - 25_000; gone.size < 3; height++) {
      for (const { kind, node } of (await source.block(height)).txs) {
        if (kind === "confirm" && !present.has(node!.collateral)) gone.add(node!.collateral);
      }
    }
    for (const collateral of gone) {
      const node = await source.nodeHistory(collateral);
      const confirms = async (height: number) =>
        (await source.block(height)).txs.some((tx) => tx.kind === "confirm" && tx.node!.collateral === collateral);
      expect(node).toMatchObject({ collateral, rank: null });
      const { confirmed, lastConfirmed, left } = node;
      expect(await confirms(lastConfirmed!)).toBe(true);
      expect(lastConfirmed! + CONFIRM_EVERY).toBeGreaterThanOrEqual(left!);
      expect((lastConfirmed! - confirmed!) % CONFIRM_EVERY === 0 || confirmed! < tip - 34_000).toBe(true);
      expect(left).toBeLessThanOrEqual(tip);
      expect(node.lastPaid).toBe(node.payouts.at(-1)?.height ?? 0);
      expect(node.lastPaid).toBeLessThanOrEqual(left!);
      const heights = [node.producedBlocks, node.payouts.map((payout) => payout.height)];
      for (const list of heights) expect(list).toEqual([...list].sort((a, b) => a - b));
      // The collateral was spent in the block in which it left.
      const [txid = "", vout] = collateral.split(":");
      expect((await source.tx(txid)).outputs[Number(vout)]!.spentBy).toMatchObject({ height: left });
    }
  });
});

describe("a node that joins", () => {
  it("is known from its start on, and listed from its first confirmation", async () => {
    let start: { height: number; collateral: string } | undefined;
    for (let before = tip - 1_000; !start; before -= 100) {
      const block = (await source.blocks({ before, limit: 100 })).items.find((item) => item.kinds.start > 0);
      const tx = block && (await source.block(block.height)).txs.find(({ kind }) => kind === "start");
      if (tx) start = { height: block.height, collateral: tx.node!.collateral };
    }
    const { height, collateral } = start;
    const { confirmed } = await source.nodeHistory(collateral);
    expect(confirmed).toBeGreaterThan(height);
    /** The same network as it was when a block was the newest */
    const at = async (tipThen: number) => {
      const { time } = await source.block(tipThen);
      const then = new DemoSource({ ...SMALL, now: () => time * 1000 });
      expect((await then.status()).height).toBe(tipThen);
      return then;
    };
    await expect((await at(height - 1)).nodeHistory(collateral)).rejects.toMatchObject({ kind: "notFound" });
    const never = { confirmed: 0, lastConfirmed: 0, lastPaid: 0, rank: null, left: null };
    expect(await (await at(height)).nodeHistory(collateral)).toMatchObject({ added: height, ...never });
    const listed = await at(confirmed!);
    const { nodes } = await listed.nodes();
    const entry = nodes.find((node) => node.collateral === collateral)!;
    expect(await listed.nodeHistory(collateral)).toMatchObject({ ...entry, confirmed, lastConfirmed: confirmed });
  });
});

describe("what an address did", () => {
  const every = (address: string, rewards?: "only" | "none", demo = source) =>
    everything<AddressTx>((cursor) => demo.addressTxs(address, { cursor, limit: 40, rewards }));

  it("can be seen without rewards, or only those", async () => {
    const operators = (await source.nodes()).nodes.slice(0, 60).map((node) => node.address!);
    const [holder] = (await richList()).slice(-1);
    for (const address of [...new Set(operators)].slice(0, 6).concat(holder!.address)) {
      const [all, rewards, others] = [await every(address), await every(address, "only"), await every(address, "none")];
      expect(rewards).toEqual(all.filter((line) => line.kind === "coinbase"));
      expect(others).toEqual(all.filter((line) => line.kind !== "coinbase"));
    }
    const unused = "t1aqAUkQPxUmT6Hwjw49tUdgou3F5cUdh4H";
    expect(await source.addressTxs(unused, { rewards: "none" })).toEqual({ items: [], next: null });
  });

  it("can take an empty page that is not the last", async () => {
    // Long enough for the dev fund to get a hundred thousand rewards in a row
    const start = START - 60 * DAY;
    const long = new DemoSource({ ...SMALL, start, nodes: { cumulus: 6, nimbus: 4, stratus: 4 }, holders: 50 });
    const pages: Page<AddressTx>[] = [];
    do pages.push(await long.addressTxs(DEV_FUND_ADDRESS, { rewards: "none", cursor: pages.at(-1)?.next }));
    while (pages.at(-1)!.next !== null);
    expect(pages).toHaveLength(3);
    expect(pages.flatMap((page) => page.items)).toEqual([]);
    expect(await long.addressCounterparties(DEV_FUND_ADDRESS, {})).toEqual({
      txs: 0,
      complete: true,
      total: 0,
      items: [],
      next: null,
    });
  });

  it("adds up to what went back and forth with each other address", async () => {
    const operator = (await source.nodes()).nodes[0]!.address!;
    // An operator sends most of its income to an exchange, and that has many customers.
    const { items: dealt } = await source.addressCounterparties(operator, {});
    const exchange = dealt.find(({ sent }) => sent !== "0")!.address;
    const holder = (await richList()).at(-20)!.address;
    for (const [address, txs] of [
      [operator, 1_000],
      [exchange, 500],
      [holder, 7],
    ] as const) {
      const lines = await every(address, "none");
      const looked = lines.slice(0, txs);
      // The same from the transactions themselves
      const sums = new Map<string, { received: bigint; sent: bigint; heights: number[] }>();
      for (const { txid, height } of looked) {
        const { inputs, outputs } = await source.tx(txid);
        const pays = inputs.some((input) => input.address === address);
        const given = outputs.filter((output) => (output.address === address) !== pays && output.address);
        const parties = pays ? given.map((output) => output.address!) : [inputs[0]?.address];
        for (const other of new Set(parties)) {
          if (!other) continue;
          const part = sum(given.filter((o) => !pays || o.address === other).map((o) => o.value));
          const known = sums.get(other) ?? { received: 0n, sent: 0n, heights: [] };
          known[pays ? "sent" : "received"] += part;
          known.heights.push(height!);
          sums.set(other, known);
        }
      }
      const answer = await source.addressCounterparties(address, { txs, limit: 100 });
      expect(answer).toMatchObject({ txs: looked.length, complete: lines.length <= txs, total: sums.size });
      expect(answer.items).toHaveLength(Math.min(100, sums.size));
      for (const { address: other, received, sent, txCount, firstSeen, lastSeen } of answer.items) {
        const known = sums.get(other)!;
        expect([received, sent, txCount]).toEqual([String(known.received), String(known.sent), known.heights.length]);
        expect([lastSeen.height, firstSeen.height]).toEqual([known.heights[0], known.heights.at(-1)]);
        expect(firstSeen.time).toBe((await source.block(firstSeen.height)).time);
      }
      const volumes = answer.items.map(({ received, sent }) => BigInt(received) + BigInt(sent));
      expect(volumes).toEqual([...volumes].sort((a, b) => Number(b - a)));
      const few = await source.addressCounterparties(address, { txs, limit: 2 });
      expect(few).toEqual({ ...answer, items: answer.items.slice(0, 2), next: sums.size > 2 ? "2" : null });
      if (few.next) {
        const rest = await source.addressCounterparties(address, { txs, limit: 100, cursor: few.next });
        // Both pages hold up to 100, so the second reaches a little further than the first.
        expect(rest.items.slice(0, answer.items.length - 2)).toEqual(answer.items.slice(2));
      }
    }
    const usual = await source.addressCounterparties(exchange, {});
    expect(usual).toMatchObject({ txs: 200, complete: false, items: { length: 25 } });
    expect(usual.total).toBeGreaterThan(25);
  });

  it("tells what went between two addresses, page by page", async () => {
    const operator = (await source.nodes()).nodes[0]!.address!;
    const { items: dealt, complete } = await source.addressCounterparties(operator, { txs: 1_000 });
    expect(complete).toBe(true);
    for (const { address: other, received, sent, txCount, firstSeen, lastSeen } of dealt.slice(0, 4)) {
      const sums = { received, sent, txCount, firstSeen, lastSeen };
      const pages = [await source.addressTxsWith(operator, other, { limit: 3 })];
      while (pages.at(-1)!.next) {
        pages.push(await source.addressTxsWith(operator, other, { limit: 3, cursor: pages.at(-1)!.next }));
      }
      for (const page of pages) expect(page).toMatchObject(sums);
      const items = pages.flatMap((page) => page.items);
      expect(items).toHaveLength(txCount);
      expect(sum(items.map((item) => item.received))).toBe(BigInt(received));
      expect(sum(items.map((item) => item.sent))).toBe(BigInt(sent));
      const all = await every(operator, "none");
      expect(items.map(({ received: _, sent: __, ...line }) => line)).toEqual(
        all.filter(({ txid }) => items.some((item) => item.txid === txid)),
      );
      // The other one sees the same from its side.
      const back = await source.addressTxsWith(other, operator, { limit: 1 });
      expect(back).toMatchObject({ received: sent, sent: received, txCount });
    }
  });

  it("has nothing between strangers", async () => {
    const operator = (await source.nodes()).nodes[0]!.address!;
    const nothing = { received: "0", sent: "0", txCount: 0, firstSeen: null, lastSeen: null, items: [], next: null };
    expect(await source.addressTxsWith(operator, "t1aqAUkQPxUmT6Hwjw49tUdgou3F5cUdh4H", {})).toEqual(nothing);
    expect(await source.addressTxsWith(operator, operator, {})).toEqual(nothing);
  });
});

// These follow every coin, which takes a slow computer more than the usual five seconds.
describe("the simulated ledger", { timeout: 60_000 }, () => {
  it("holds as many coins as were ever created", async () => {
    const { supply } = await source.status();
    const balances = sum((await richList()).map((entry) => entry.balance));
    expect(balances).toBe(BigInt(supply.transparent!));

    const days = await source.dailyStats({ from: "2026-03-01", to: "2026-03-31" });
    const minted = sum(days.map((day) => day.minted!));
    const everywhere = (part: typeof supply) => sum([part.transparent!, part.sprout, part.sapling]);
    expect(everywhere(supply) - everywhere(days[0]!.supply!)).toBe(minted - BigInt(days[0]!.minted!));
  });

  it("gives every address a history and unspent outputs that add up to its balance", async () => {
    const rich = await richList();
    // The richest, some operators and holders, and the busiest of all.
    const some = rich.filter((entry, i) => i < 30 || i % 9 === 0 || entry.address === DEV_FUND_ADDRESS);
    for (const entry of some) await audit(entry);
  });

  it("keeps balances over time that match the history, sampled when it is long", async () => {
    const rich = await richList();
    const few = rich.find((entry) => entry.txCount! > 3 && entry.txCount! < 90)!;
    const entries = await history(few.address);
    const kept = await source.addressBalance(few.address, 500);
    expect(kept.complete).toBe(true);
    expect(kept.items.at(-1)!.balance).toBe(few.balance);
    // Each point is the balance after its block, so what happened in later blocks makes up the difference.
    for (const { height, balance } of kept.items) {
      const later = sum(entries.filter((entry) => entry.height! > height).map((entry) => entry.delta));
      expect(BigInt(balance)).toBe(BigInt(few.balance) - later);
    }
    expect(kept.items.length).toBe(new Set(entries.map((entry) => entry.height)).size);

    const busy = rich.find((entry) => entry.address === DEV_FUND_ADDRESS)!;
    const sampled = await source.addressBalance(busy.address, 100);
    expect(sampled.complete).toBe(false);
    expect(sampled.items.length).toBeLessThanOrEqual(100);
    expect(sampled.items.at(-1)!.balance).toBe(busy.balance);
    const heights = sampled.items.map((item) => item.height);
    expect(heights).toEqual([...heights].sort((a, b) => a - b));
  });

  it("still adds up when a handful of addresses do everything and nodes come and go", async () => {
    const crowded = new DemoSource({
      ...SMALL,
      nodes: { cumulus: 1_500, nimbus: 800, stratus: 800 },
      operators: 2,
      holders: 3,
      now: () => (START + 2.5 * DAY) * 1000,
    });
    const status = await crowded.status();
    const { nodes } = await crowded.nodes();
    for (const tier of TIERS) {
      const ranks = nodes.filter((node) => node.tier === tier).map((node) => node.rank);
      expect(ranks).toEqual(Array.from({ length: status.nodes[tier] }, (_, i) => i));
    }
    // A node lives as long as its collateral is unspent.
    for (const { collateral, address, amount } of nodes.filter((_, i) => i % 10 === 0)) {
      const [txid = "", vout] = collateral.split(":");
      const output = (await crowded.tx(txid)).outputs[Number(vout)];
      expect(output).toMatchObject({ address, value: amount, spentBy: null });
    }
    const rich = await richList(crowded);
    expect(sum(rich.map((entry) => entry.balance))).toBe(BigInt(status.supply.transparent!));
    for (const entry of rich) if (entry.address !== DEV_FUND_ADDRESS) await audit(entry, crowded);
    // From the first simulated day on: what is rare needs many payments to show up.
    await followCoins(crowded, 7_000);
  });

  it("spends only what was there, and says where it went", async () => {
    expect(await followCoins(source, 3_000)).toEqual(new Set(["transfer", "app", "shielded"]));
  });

  it("begins with one block that hands out the opening balances", async () => {
    const entries = await history((await richList())[0]!.address);
    const first = await source.block(entries.at(-1)!.height!);
    expect(first.previousHash).toBeNull();
    expect((await source.blocks({ before: first.height, limit: 10 })).items).toEqual([]);
    expect(first.payouts).toHaveLength(1);
    expect(first.payouts[0]).toMatchObject({ role: "fund", value: first.reward });
    expect(checksOf(first)).toEqual([true, true, true]);

    // The account that did it is left with nothing.
    const address = first.payouts[0]!.address!;
    const lines = await history(address);
    const deltas = lines.map((entry) => entry.delta);
    expect(await source.address(address)).toMatchObject({ balance: "0", utxoCount: 0, txCount: deltas.length });
    // It paid dozens at once, and a line names four of them.
    expect(Math.max(...lines.map((entry) => entry.counterparties.length))).toBe(4);
    expect(sum(deltas)).toBe(0n);
    for (const { txid } of first.txs.slice(1)) {
      const tx = await source.tx(txid);
      const pools = tx.shielded;
      const shielded = pools ? BigInt(pools.saplingBalance) - BigInt(pools.sproutIn) : 0n;
      expect(sum(tx.inputs.map((i) => i.value!)) + shielded).toBe(sum(tx.outputs.map((o) => o.value)));
    }
  });

  it("knows nothing about an address that was never used", async () => {
    // A valid address, but of nobody here.
    const address = "t1NTP7K6jsEHJGK2DS1xfxFB3DwUiUAnRsX";
    expect(await source.address(address)).toMatchObject({ balance: "0", txCount: 0, firstSeen: null, rank: null });
    expect(await source.addressTxs(address, {})).toMatchObject({ items: [], next: null });
    await expect(source.address("t1notanaddress")).rejects.toMatchObject({ kind: "invalid" });
  });
});

describe("simulated blocks", () => {
  it("pass the explorer's own verification", async () => {
    // Around a multiple of 256, where the chain of headers starts afresh, too.
    const near = Math.floor(tip / 256) * 256;
    for (const height of [tip, near + 1, near, near - 1, tip - 9_000]) {
      const block = await source.block(height);
      expect(checksOf(block)).toEqual([true, true, true]);
      expect(await source.block(block.hash)).toEqual(block);
      const previous = await source.block(block.previousHash!);
      expect([previous.height, previous.nextHash]).toEqual([height - 1, block.hash]);
    }
    expect((await source.block(tip)).nextHash).toBeNull();
  });

  it("agree with their transactions", async () => {
    for (const height of [tip - 3, tip - 400]) {
      const block = await source.block(height);
      const txs = await Promise.all(block.txs.map((tx) => source.tx(tx.txid)));
      expect(txs.map((tx) => tx.block)).toEqual(txs.map(() => ({ height, hash: block.hash, time: block.time })));
      expect(txs.map((tx) => tx.kind)).toEqual(block.txs.map((tx) => tx.kind));
      expect(txs.reduce((total, tx) => total + tx.size!, 217)).toBe(block.size);
      const confirms = txs.filter((tx) => tx.kind === "confirm");
      expect(confirms).toHaveLength(block.kinds.confirm);
      for (const { fluxnode } of confirms) expect(fluxnode!.signTime).toBeLessThan(block.time);
    }
  });

  it("can be found by an ID that was not shown before, and unknown ones are reported", async () => {
    const other = new DemoSource(SMALL);
    const { hash } = await source.block(tip - 700);
    expect((await other.block(hash)).height).toBe(tip - 700);
    await expect(other.block("ab".repeat(32))).rejects.toEqual(missing);
    await expect(other.block(tip + 1)).rejects.toEqual(missing);
    await expect(other.tx("ab".repeat(32))).rejects.toEqual(missing);
  });

  it("add up to the daily figures", async () => {
    const [day] = await source.dailyStats({ from: "2026-03-12", to: "2026-03-12" });
    const { items } = await source.blocks({ limit: 1 });
    const blocks: BlockSummary[] = [];
    for (let before: number | null = items[0]!.height; before !== null; ) {
      const page = await source.blocks({ before, limit: 100 });
      blocks.push(...page.items.filter((b) => new Date(b.time * 1000).toISOString().startsWith("2026-03-12")));
      before = page.items.at(-1)!.time > START + 11 * DAY ? Number(page.next) : null;
    }
    const count = (kind: TxKind) => blocks.reduce((n, b) => n + b.kinds[kind], 0);
    expect(day).toMatchObject({
      blocks: blocks.length,
      missedSlots: 2_880 - blocks.length,
      transferred: sum(blocks.map((b) => b.transferred)).toString(),
      fees: sum(blocks.map((b) => b.fees!)).toString(),
      txs: {
        total: blocks.reduce((n, b) => n + b.txCount, 0),
        transfer: count("transfer"),
        confirm: count("confirm"),
        start: count("start"),
        app: count("app"),
        shielded: count("shielded"),
      },
    });
    const [today] = await source.dailyStats({ from: "2026-03-13", to: "2026-04-30" });
    expect(today).toMatchObject({ date: "2026-03-13", missedSlots: null });
  });
});

describe("lists and search", () => {
  it("ranks every balance once and sorts them into powers of ten", async () => {
    const rich = await richList();
    expect(rich.map((entry) => entry.rank)).toEqual(rich.map((_, i) => i + 1));
    const { addresses, buckets, top } = await source.distribution();
    expect(addresses).toBe(rich.length);
    expect(buckets.reduce((n, bucket) => n + bucket.count, 0)).toBe(addresses);
    expect(sum(buckets.map((bucket) => bucket.total))).toBe(sum(rich.map((entry) => entry.balance)));
    for (const { min, max, count } of buckets) {
      const inside = rich.filter((r) => BigInt(r.balance) >= BigInt(min) && (!max || BigInt(r.balance) < BigInt(max)));
      expect(inside).toHaveLength(count);
    }
    expect(top[0]).toEqual({ n: 10, total: sum(rich.slice(0, 10).map((entry) => entry.balance)).toString() });
  });

  it("finds blocks, transactions, addresses and nodes", async () => {
    const block = await source.block(tip - 2);
    const { nodes } = await source.nodes();
    const node = nodes[7]!;
    const host = node.ip.split(":")[0]!;
    expect(await source.search(` #${tip.toLocaleString("en-US")} `)).toEqual([{ type: "block", id: String(tip) }]);
    expect(await source.search(String(tip + 1))).toEqual([]);
    expect(await source.search(block.hash.toUpperCase())).toEqual([{ type: "block", id: block.hash }]);
    expect(await source.search(block.txs[0]!.txid)).toEqual([{ type: "tx", id: block.txs[0]!.txid }]);
    expect(await source.search(node.address!)).toEqual([{ type: "address", id: node.address }]);
    expect(await source.search(node.collateral)).toEqual([{ type: "node", id: node.collateral }]);
    expect(await source.search(node.ip)).toContainEqual({ type: "node", id: node.collateral });
    const neighbours = nodes.filter(({ ip }) => ip === host || ip.startsWith(`${host}:`));
    expect((await source.search(host)).length).toBe(Math.min(10, neighbours.length));
    expect(await source.search("hello")).toEqual([]);
  });

  it("refuses a cursor it did not make", async () => {
    await expect(source.richList({ cursor: "x" })).rejects.toBeInstanceOf(SourceError);
  });
});

describe("live blocks", () => {
  afterEach(() => vi.useRealTimers());

  it("arrive in order at the chosen speed, stamped with the time they appear", async () => {
    vi.useFakeTimers({ now: clock.now });
    const fast = new DemoSource({ ...SMALL, now: Date.now, speed: 10 });
    const events: LiveEvent[] = [];
    const stop = fast.subscribe((event) => events.push(event));
    await vi.advanceTimersByTimeAsync(31_000);
    const blocks = events.filter((event) => event.type === "block");
    expect(events[0]).toEqual({ type: "connection", state: "connecting" });
    expect(events).toContainEqual({ type: "connection", state: "live" });
    expect(blocks.map((event) => event.block.height)).toEqual(blocks.map((_, i) => tip + i));
    expect(blocks.length).toBeGreaterThanOrEqual(10);
    expect(blocks.length).toBeLessThanOrEqual(12);
    const { block, confirms } = blocks.at(-1)!;
    expect(block.time).toBeLessThanOrEqual(Date.now() / 1000);
    expect(block.time).toBeGreaterThan(Date.now() / 1000 - 8);
    expect(confirms).toHaveLength(block.kinds.confirm);

    stop();
    const count = events.length;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(events).toHaveLength(count);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("readDemoOptions", () => {
  it("takes speed and seed from the address, within reason", () => {
    expect(readDemoOptions("?source=demo&speed=10&seed=7")).toEqual({ speed: 10, seed: 7 });
    expect(readDemoOptions("?speed=0.1&seed=-3")).toEqual({});
    expect(readDemoOptions("?speed=9999&seed=x")).toEqual({});
    expect(readDemoOptions("")).toEqual({});
  });
});
