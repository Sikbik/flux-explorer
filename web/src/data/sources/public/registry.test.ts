import { describe, expect, it } from "vitest";
import { DEV_FUND_ADDRESS } from "@/chain/protocol";
import { type NodeEntry, type Payout, SourceError, TIERS, type Tier } from "@/data/contract";
import { answers, nodes } from "../fixtures";
import { mapBlock } from "./blocks";
import { mapNode, unwrap } from "./fluxos";
import { type DecodedBlock, type DecodedNodeOp, type DecodedTx, decodeBlock } from "./rawblock";
import { comparePayment, NodeRegistry } from "./registry";

const entriesOf = (rows: (typeof nodes)["before"]["rows"]) => rows.map((row) => mapNode(row)!);

describe("the gateway's answers", () => {
  const answer = (value: unknown) => ({ body: JSON.stringify(value) });

  it("are taken out of their envelope", () => {
    expect(unwrap(answer(answers.count), "host")).toEqual(answers.count.data);
  });

  it("become errors when the envelope says so, whatever the HTTP status", () => {
    expect(() => unwrap(answer(answers.missingTx), "host")).toThrow(
      expect.objectContaining({ kind: "notFound", message: "No information available about transaction" }),
    );
    expect(() => unwrap(answer(answers.missingHeight), "host")).toThrow(expect.objectContaining({ kind: "notFound" }));
    const busy = { status: "error", data: { code: -28, message: "Loading block index..." } };
    expect(() => unwrap(answer(busy), "host")).toThrow(expect.objectContaining({ kind: "unavailable" }));
    expect(() => unwrap({ body: "<html>" }, "host")).toThrow(SourceError);
  });

  it("name nodes by their collateral", () => {
    const row = nodes.before.rows[0]!;
    expect(mapNode(row)).toEqual({
      collateral: `${row.txhash}:${row.outidx}`,
      tier: row.tier.toLowerCase(),
      ip: row.ip,
      address: row.payment_address,
      pubkey: row.pubkey,
      amount: `${Number(row.amount)}00000000`,
      added: row.added_height,
      confirmed: row.confirmed_height,
      lastConfirmed: row.last_confirmed_height,
      lastPaid: row.last_paid_height,
      rank: row.rank,
    });
    expect(mapNode({ ...row, tier: "" })).toBeNull();
  });
});

describe("the registry", () => {
  it("orders each queue the way the daemon ranks it", () => {
    const entries = entriesOf(nodes.after.rows);
    for (const tier of TIERS) {
      const queue = entries.filter((node) => node.tier === tier);
      const byRank = [...queue].sort((a, b) => a.rank - b.rank);
      expect([...queue].sort(comparePayment).map((n) => n.collateral)).toEqual(byRank.map((n) => n.collateral));
    }
  });

  it("follows recorded blocks to the list recorded after them", () => {
    const registry = new NodeRegistry(entriesOf(nodes.before.rows));
    expect(registry.height).toBe(nodes.before.height);
    for (const hex of Object.values(nodes.blocks)) {
      const raw = decodeBlock(hex);
      const { payouts } = mapBlock(raw);
      const next = registry.nextPayees;
      expect(registry.apply(raw, payouts)).toBe(true);
      // Paid: exactly the nodes that were next.
      const paid = registry.annotate({ height: raw.height, producer: null, payouts }).payouts;
      for (const tier of TIERS) expect(paid.find((p) => p.role === tier)!.node).toEqual(next[tier]);
    }
    const { height, nodes: list } = registry.list();
    expect(height).toBe(nodes.after.height);
    const unranked = (all: NodeEntry[]) =>
      all.map(({ rank: _, ...node }) => node).sort((a, b) => (a.collateral < b.collateral ? -1 : 1));
    expect(unranked(list)).toEqual(unranked(entriesOf(nodes.after.rows)));
  });
});

// Small made-up networks for what does not happen in every block

const node = (name: string, tier: Tier, lastPaid: number, extra: Partial<NodeEntry> = {}): NodeEntry => ({
  collateral: `${name.padEnd(64, "0")}:0`,
  tier,
  ip: `192.0.2.${lastPaid % 250}`,
  address: `t1${name}`,
  pubkey: "02",
  amount: "100000000000",
  added: 1,
  confirmed: 2,
  lastConfirmed: 900,
  lastPaid,
  rank: 0,
  ...extra,
});

const tx = (part: Partial<DecodedTx> = {}, op?: Partial<DecodedNodeOp>): DecodedTx => ({
  txid: "",
  version: 5,
  coinbase: false,
  spends: [],
  outputs: [],
  saplingBalance: 0n,
  saplingSpends: 0,
  saplingOutputs: 0,
  joinSplits: 0,
  sproutIn: 0n,
  sproutOut: 0n,
  node: op
    ? {
        type: "confirm",
        collateral: "",
        ip: null,
        tier: null,
        updateType: null,
        signTime: 0,
        benchmarkTime: null,
        pubkey: null,
        address: null,
        ...op,
      }
    : null,
  ...part,
});

const block = (height: number, txs: DecodedTx[] = [], hash = `hash${height}`) =>
  ({ height, hash, txs }) as unknown as DecodedBlock;

const reward = (role: Payout["role"], address: string): Payout => ({ role, address, value: "1" });

const names = (registry: NodeRegistry, tier: Tier) =>
  registry
    .list()
    .nodes.filter((entry) => entry.tier === tier)
    .map((entry) => entry.address);

describe("following the chain", () => {
  it("adds a node when it confirms, with what its start said", () => {
    const registry = new NodeRegistry([node("aa", "cumulus", 1_000)]);
    const collateral = `${"cc".padEnd(64, "0")}:1`;
    const start = tx({}, { type: "start", collateral, address: "t1cc", pubkey: "03" });
    const confirm = tx({}, { collateral, tier: "cumulus", ip: "192.0.2.9", updateType: "initial" });
    registry.apply(block(1_001, [start]), []);
    expect(registry.counts.cumulus).toBe(1);
    registry.apply(block(1_002, [confirm]), []);
    expect(registry.find(collateral)).toMatchObject({
      tier: "cumulus",
      address: "t1cc",
      pubkey: "03",
      ip: "192.0.2.9",
      added: 1_001,
      confirmed: 1_002,
      lastConfirmed: 1_002,
      lastPaid: 0,
    });
    expect(names(registry, "cumulus")).toEqual(["t1aa", "t1cc"]);

    // A new list from before that block: the start is still known when the block is applied again.
    const reloaded = new NodeRegistry([node("aa", "cumulus", 1_001)], registry);
    reloaded.apply(block(1_002, [confirm]), []);
    expect(names(reloaded, "cumulus")).toEqual(["t1aa", "t1cc"]);
  });

  it("removes a node whose collateral is spent or that stopped confirming", () => {
    const registry = new NodeRegistry([
      node("aa", "nimbus", 1_000),
      node("bb", "nimbus", 990),
      node("cc", "nimbus", 980, { lastConfirmed: 361 }),
    ]);
    registry.apply(block(1_001, [tx({ spends: [node("bb", "nimbus", 0).collateral] })]), []);
    expect(names(registry, "nimbus")).toEqual(["t1cc", "t1aa"]);
    // 640 blocks without a confirmation are allowed.
    registry.apply(block(1_002), []);
    expect(names(registry, "nimbus")).toEqual(["t1aa"]);
  });

  it("does not skip blocks, and takes a replacement for the last one", () => {
    const registry = new NodeRegistry([node("aa", "stratus", 1_000), node("bb", "stratus", 990)]);
    expect(registry.apply(block(1_002), [])).toBe(false);
    expect(registry.apply(block(1_001), [reward("stratus", "t1bb")])).toBe(true);
    expect(registry.covers(1_001, "hash1001")).toBe(true);
    expect(registry.covers(1_001, "other")).toBe(false);
    // The same nodes are due in a competing block.
    expect(registry.apply(block(1_001, [], "other"), [reward("stratus", "t1bb")])).toBe(true);
    expect(names(registry, "stratus")).toEqual(["t1aa", "t1bb"]);
    expect(registry.height).toBe(1_001);
  });

  it("does not grow while a page stays open for days", () => {
    const queue = ["aa", "bb", "cc"].map((name, i) => node(name, "stratus", 1_000 - i, { lastConfirmed: 1_000 }));
    const registry = new NodeRegistry(queue);
    const confirms = queue.map(({ collateral }) => tx({}, { collateral, updateType: "update" }));
    for (let height = 1_001; height <= 13_000; height++) {
      const start = tx({}, { type: "start", collateral: `start${height}:0`, address: "t1dd", pubkey: "03" });
      const txs = height % 100 === 0 ? [start, ...confirms] : [start];
      registry.apply(block(height, txs), [reward("stratus", registry.nextPayees.stratus!.address!)]);
    }
    const reloaded = new NodeRegistry(registry.list().nodes, registry);
    for (const { paid, started, followed } of [registry, reloaded].map((of) => Object(of))) {
      expect(paid.stratus.size).toBeLessThanOrEqual(10_000);
      expect(started.size).toBeLessThanOrEqual(241);
      expect(followed.size).toBeLessThanOrEqual(100);
    }
    // Three days back is still known, though the node was paid thousands of times since.
    const payee = (height: number) => ["t1aa", "t1bb", "t1cc"].filter((a) => reloaded.payee(height, "stratus", a));
    expect(payee(4_360)).toHaveLength(1);
  });
});

describe("who was paid", () => {
  it("is certain where the list says so, also after the list is replaced", () => {
    const first = new NodeRegistry([node("aa", "cumulus", 1_000), node("bb", "cumulus", 999)]);
    first.apply(block(1_001), [reward("cumulus", "t1bb")]);
    const second = new NodeRegistry([node("aa", "cumulus", 1_000), node("bb", "cumulus", 1_001)], first);
    expect(second.payee(1_000, "cumulus", "t1aa")?.address).toBe("t1aa");
    expect(second.payee(1_001, "cumulus", "t1bb")?.address).toBe("t1bb");
    expect(second.payee(999, "cumulus", "t1bb")?.address).toBe("t1bb");
    // Someone else's address at that height: the list and the block disagree, so say nothing.
    expect(second.payee(1_001, "cumulus", "t1aa")).toBeUndefined();
  });

  it("is settled again for the blocks that a new list does not have yet", () => {
    const listed = (paid: Record<string, number>) =>
      Object.entries(paid).map(([name, height]) => node(name, "cumulus", height));
    const first = new NodeRegistry(listed({ aa: 1_001, bb: 1_002, cc: 1_003, dd: 1_004, ee: 1_005 }));
    first.apply(block(1_006), [reward("cumulus", "t1aa")]);
    first.apply(block(1_007), [reward("cumulus", "t1bb")]);
    // The list that replaces it ends one block earlier, so block 1,007 is applied once more. One node has left.
    const second = new NodeRegistry(listed({ aa: 1_006, bb: 1_002, cc: 1_003, ee: 1_005 }), first);
    expect(second.height).toBe(1_006);
    expect(second.nextPayees.cumulus?.address).toBe("t1bb");
    second.apply(block(1_007), [reward("cumulus", "t1bb")]);
    expect(second.nextPayees.cumulus?.address).toBe("t1cc");
    expect(second.payee(1_007, "cumulus", "t1bb")?.address).toBe("t1bb");
    // Only the first one knew the node that left.
    expect(second.payee(1_004, "cumulus", "t1dd")?.address).toBe("t1dd");
  });

  it("is worked out for older blocks only when there is one candidate and the passes fit", () => {
    const queue = Array.from({ length: 200 }, (_, i) => node(`a${i}x`, "cumulus", 9_800 + i));
    const registry = new NodeRegistry([
      ...queue,
      node("bb", "nimbus", 9_999),
      node("cc", "nimbus", 9_998, { address: "t1bb" }),
    ]);
    const { address, lastPaid, collateral } = queue[50]!;
    expect(registry.payee(lastPaid - 200, "cumulus", address)?.collateral).toBe(collateral);
    expect(registry.payee(lastPaid - 603, "cumulus", address)?.collateral).toBe(collateral);
    expect(registry.payee(lastPaid - 100, "cumulus", address)).toBeUndefined();
    expect(registry.payee(lastPaid - 210, "cumulus", address)).toBeUndefined();
    expect(registry.payee(1, "cumulus", address)).toBeUndefined();
    // Two nodes share this address.
    expect(registry.payee(9_996, "nimbus", "t1bb")).toBeUndefined();
  });

  it("is added to a block without touching the block", () => {
    const registry = new NodeRegistry([node("aa", "cumulus", 1_000)]);
    const known = node("aa", "cumulus", 0).collateral;
    const original = {
      height: 1_000,
      producer: { collateral: known, tier: null, ip: null, address: null },
      payouts: [reward("dev", DEV_FUND_ADDRESS), reward("cumulus", "t1aa")],
    };
    const copy = structuredClone(original);
    const annotated = registry.annotate(original);
    expect(original).toEqual(copy);
    expect(annotated.producer).toEqual({ collateral: known, tier: "cumulus", ip: "192.0.2.0", address: "t1aa" });
    expect(annotated.payouts.map((p) => p.node?.collateral)).toEqual([undefined, known]);
    // What the block states wins; an unknown node stays as it is.
    expect(registry.describe({ collateral: known, tier: null, ip: "192.0.2.77", address: null }).ip).toBe("192.0.2.77");
    const stranger = { collateral: "x:0", tier: null, ip: null, address: null };
    expect(registry.describe(stranger)).toBe(stranger);
  });
});
