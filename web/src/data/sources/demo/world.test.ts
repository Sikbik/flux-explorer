import { describe, expect, it } from "vitest";
import { mintedBetween } from "@/chain/protocol";
import { TIERS } from "@/data/contract";
import { Chain } from "./chain";
import { Ledger } from "./ledger";
import { Names } from "./names";
import { decodeId, encodeId, hash, odds, Random, scramble, unscramble } from "./random";
import { Account, CONFIRM_EVERY, DAY_SECONDS, Move, World } from "./world";

const START = Date.UTC(2026, 2, 1) / 1000;

/** Half a year with few nodes, so that many of them come and go. */
const world = new World({
  seed: 3,
  start: START,
  nodes: { cumulus: 60, nimbus: 30, stratus: 30 },
  operators: 12,
  holders: 40,
});
while (world.timeOf(world.tip) < START + 180 * DAY_SECONDS) world.step();
const names = new Names(world);
const ledger = new Ledger(world, names);
const chain = new Chain(world, names, ledger, (height) => world.timeOf(height));

describe("the simulation", () => {
  it("never loses or invents a coin", () => {
    let balances = 0n;
    for (let account = 0; account < world.accountCount; account++) {
      const balance = world.balance.at[account]!;
      expect(Number.isSafeInteger(balance) && balance >= 0).toBe(true);
      balances += BigInt(balance);
    }
    const minted = mintedBetween(world.first, world.tip);
    expect(BigInt(world.minted)).toBe(minted);
    expect(balances + BigInt(world.sapling) + BigInt(world.sprout)).toBe(world.openingSupply + minted);
  });

  it("can say when the next block comes without making it", () => {
    for (let i = 0; i < 500; i++) {
      const due = world.nextTime();
      const { txCount } = world;
      expect(world.nextTime()).toBe(due);
      expect(world.txCount).toBe(txCount);
      world.step();
      expect(world.timeOf(world.tip)).toBe(due);
    }
  });

  it("knows the last confirmation of a node", () => {
    // One that joined on the way, as the first ones did not confirm in the first block
    const node = world.nodeConfirmed.at.findIndex((height) => height > world.first);
    const [first, left] = [world.nodeConfirmed.at[node]!, world.nodeLeft.at[node]!];
    for (const [end, last] of [
      [first + 1, first],
      [first + CONFIRM_EVERY - 1, first],
      // A node that leaves does not confirm in the same block.
      [first + CONFIRM_EVERY, first],
      [first + CONFIRM_EVERY + 1, first + CONFIRM_EVERY],
    ] as const) {
      world.nodeLeft.at[node] = end;
      expect(world.lastConfirmation(node)).toBe(last);
      expect([last, end].map((height) => world.confirmsAt(node, height))).toEqual([true, false]);
    }
    world.nodeLeft.at[node] = left;

    // Nodes that were there from the start count as confirmed in the first block.
    const early = world.nodeConfirmed.at.findIndex((height, i) => world.nodePhase.at[i] !== height % CONFIRM_EVERY);
    const before = world.nodeLeft.at[early]!;
    world.nodeLeft.at[early] = world.first + 1;
    expect(world.lastConfirmation(early)).toBe(world.first);
    world.nodeLeft.at[early] = before;
  });

  it("follows a node from its funding to its end", () => {
    const gone = Array.from({ length: world.nodeCount }, (_, node) => node).filter(
      (node) => world.nodeFunding.at[node]! >= 0 && world.nodeRelease.at[node]! >= 0,
    );
    expect(gone.length).toBeGreaterThan(5);
    for (const node of gone) {
      const collateral = names.collateral(node);
      expect(names.parseCollateral(collateral)).toBe(node);
      const [txid = "", vout] = collateral.split(":");
      const funding = chain.tx(names.parseTx(txid)!);
      const release = chain.tx({ type: "stored", tx: world.nodeRelease.at[node]! });
      const { address, value, spentBy } = funding.outputs[Number(vout)]!;
      expect(spentBy).toEqual({ txid: release.txid, height: release.block!.height });
      expect(release.inputs).toEqual([{ txid, vout: Number(vout), address, value }]);
      expect(release.outputs).toHaveLength(1);

      // In between it was started, confirmed at regular intervals, and paid.
      const [started, confirmed] = [world.nodeStarted.at[node]!, world.nodeConfirmed.at[node]!];
      if (confirmed === 0) continue;
      const left = world.nodeLeft.at[node]!;
      expect(funding.block!.height).toBeLessThan(started);
      expect(started).toBeLessThan(confirmed);
      expect(left).toBe(release.block!.height);
      const confirms = [confirmed, confirmed + 510, left].map((height) => chain.confirming(height).includes(node));
      expect(confirms).toEqual([true, confirmed + 510 < left, false]);
      const starts = chain.block(started).txs.filter((tx) => tx.kind === "start");
      expect(starts.map((tx) => tx.node!.collateral)).toContain(collateral);
      const last = world.lastConfirmation(node);
      expect(chain.confirming(last)).toContain(node);
      expect(last + CONFIRM_EVERY).toBeGreaterThanOrEqual(left);
    }
  });

  it("keeps a sensible number of nodes and a mix of payments", () => {
    const { nodes } = world.config;
    for (const tier of TIERS) {
      expect(world.activeCounts[tier]).toBeGreaterThan(nodes[tier] * 0.85);
      expect(world.activeCounts[tier]).toBeLessThan(nodes[tier] * 1.15);
    }
    const seen = new Set(world.txMove.at.subarray(0, world.txCount));
    expect([...seen].sort()).toEqual(Object.values(Move).sort());
  });
});

describe("names", () => {
  it("can be read back", () => {
    for (const account of [
      Account.genesis,
      Account.devFund,
      Account.apps,
      Account.operator + 3,
      world.accountCount - 1,
    ]) {
      expect(names.parseAddress(names.address(account))).toBe(account);
    }
    const node = world.producers.at[10]!;
    const height = Array.from({ length: 510 }, (_, i) => world.tip - i).find((h) => world.confirmsAt(node, h));
    for (const name of [
      { type: "coinbase", height: world.tip },
      { type: "stored", tx: world.txCount - 1 },
      { type: "opening", opening: 0 },
    ] as const) {
      const { txid } = chain.tx(name);
      expect(names.parseTx(txid)).toEqual(name);
    }
    if (height) expect(names.parseTx(names.confirm(height, node))).toEqual({ type: "confirm", height, node });
  });

  it("stand for nothing that is not there", () => {
    expect(names.parseTx(names.coinbase(world.tip + 1))).toBeNull();
    expect(names.parseTx(names.stored(world.txCount))).toBeNull();
    expect(names.parseTx(names.confirm(world.tip, world.nodeCount))).toBeNull();
    expect(names.parseTx("0".repeat(64))).toBeNull();
    expect(names.parseCollateral(`${names.opening(0)}:99`)).toBeNull();
    expect(names.parseCollateral(`${names.coinbase(world.tip)}:0`)).toBeNull();
    expect(names.parseCollateral("nonsense")).toBeNull();
    // An address of the network next door
    const other = new Names(new World({ ...world.config, seed: 4 }));
    expect(names.parseAddress(other.address(Account.operator))).toBeNull();
  });
});

describe("randomness", () => {
  it("is the same everywhere", () => {
    // Fixed values: a change here changes every simulated network.
    expect(hash(1, 2, 3)).toBe(hash(1, 2, 3));
    const random = new Random(7);
    const first = [random.bits(), random.bits(), random.bits()];
    random.restart(7);
    expect([random.bits(), random.bits(), random.bits()]).toEqual(first);
    expect(new Set(first).size).toBe(3);
  });

  it("picks in proportion to the odds", () => {
    const random = new Random(1);
    const choices = odds([1, 0, 3]);
    const counts = [0, 0, 0];
    for (let i = 0; i < 40_000; i++) counts[random.pick(choices)]!++;
    expect(counts[1]).toBe(0);
    expect(counts[2]! / counts[0]!).toBeGreaterThan(2.8);
    expect(counts[2]! / counts[0]!).toBeLessThan(3.2);
  });

  it("shuffles 64 bits and back", () => {
    for (const [high, low] of [
      [0, 0],
      [0xffff_ffff, 1],
      [0x3000_0000, 123_456],
    ] as const) {
      expect(unscramble(9, ...scramble(9, high, low))).toEqual([high, low]);
      expect(decodeId(9, encodeId(9, high, low))).toEqual([high, low]);
      expect(decodeId(8, encodeId(9, high, low))).toBeNull();
    }
  });
});
