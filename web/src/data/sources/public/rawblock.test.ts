import { describe, expect, it } from "vitest";
import { DEV_FUND_ADDRESS, subsidyAt } from "@/chain/protocol";
import { verifyBlock } from "@/chain/verify";
import type { NodeEntry } from "@/data/contract";
import { answers, blocks, nodes, transactions } from "../fixtures";
import { blockFees, blockSubsidy, looksLikeReward, mapBlock, payoutsOf, txKind } from "./blocks";
import { mapNode } from "./fluxos";
import { mapTx } from "./insight";
import { decodeBlock } from "./rawblock";

const everyBlock = { ...blocks, ...nodes.blocks };

describe("decodeBlock", () => {
  // The transaction IDs are recomputed and must give the Merkle root of the header, or it throws.
  it.each(Object.entries(everyBlock))("reads block %s", (height, hex) => {
    const block = decodeBlock(hex);
    expect(block.height).toBe(Number(height));
    expect(block.size).toBe(hex.length / 2);
    expect(block.pon).toBe(block.height >= 2_020_000);
    expect(block.producer === null).toBe(!block.pon);
    // Mined blocks had to meet a target.
    if (!block.pon) expect(block.hash).toMatch(/^00/);
    expect(block.txs[0]!.coinbase).toBe(true);
    expect(block.txs.slice(1).some((tx) => tx.coinbase)).toBe(false);
  });

  it("agrees with the explorer about blocks and transactions", () => {
    for (const recorded of [transactions.app, transactions.unshield, transactions.unsprout]) {
      const block = decodeBlock(blocks[recorded.blockheight]!);
      expect(block.hash).toBe(recorded.blockhash);
      const tx = block.txs.find(({ txid }) => txid === recorded.txid)!;
      const expected = mapTx(recorded);
      expect(tx.version).toBe(expected.version);
      expect(tx.spends).toEqual(expected.inputs.map((input) => `${input.txid}:${input.vout}`));
      expect(tx.outputs.map((o) => ({ ...o, value: o.value.toString() }))).toEqual(
        expected.outputs.map(({ value, type, address, data }) => ({ value, type, address, ...(data && { data }) })),
      );
      const { shielded } = expected;
      expect([tx.saplingBalance, tx.sproutIn, tx.sproutOut]).toEqual(
        [shielded?.saplingBalance ?? 0, shielded?.sproutIn ?? 0, shielded?.sproutOut ?? 0].map(BigInt),
      );
      expect([tx.saplingSpends, tx.saplingOutputs, tx.joinSplits]).toEqual([
        shielded?.saplingSpends ?? 0,
        shielded?.saplingOutputs ?? 0,
        shielded?.joinSplits ?? 0,
      ]);
    }
  });

  it("reads both formats of a FluxNode start", () => {
    for (const height of [1_054_058, 2_996_879]) {
      const start = decodeBlock(blocks[height]!).txs.find((tx) => tx.node?.type === "start")!.node!;
      expect(start).toMatchObject({ ip: null, tier: null, updateType: null, benchmarkTime: null });
      expect(start.collateral).toMatch(/^[0-9a-f]{64}:\d+$/);
      expect(start.pubkey).toMatch(/^0[234][0-9a-f]+$/);
      expect(start.address).toMatch(/^t[13]/);
    }
  });

  it("notices a block that was changed on the way", () => {
    const hex = blocks[3_234_010]!;
    // A digit of the app payment's message
    const at = hex.indexOf("6a40") + 10;
    const digit = hex[at] === "0" ? "1" : "0";
    expect(() => decodeBlock(hex.slice(0, at) + digit + hex.slice(at + 1))).toThrow();
    expect(() => decodeBlock(hex.slice(0, -20))).toThrow();
    expect(() => decodeBlock(`${hex}00`)).toThrow();
    expect(() => decodeBlock("")).toThrow();
    expect(() => decodeBlock("not hex")).toThrow();
  });
});

describe("mapBlock", () => {
  it("yields a header the browser can verify", () => {
    const registry = new Map(
      nodes.after.rows.map((row) => mapNode(row) as NodeEntry).map((node) => [node.collateral, node]),
    );
    for (const hex of Object.values(nodes.blocks)) {
      const block = mapBlock(decodeBlock(hex));
      const checks = verifyBlock({
        hash: block.hash,
        header: block.header,
        merkleRoot: block.merkleRoot,
        txids: block.txs.map((tx) => tx.txid),
        producerCollateral: block.producer!.collateral,
        producerPubKey: registry.get(block.producer!.collateral)!.pubkey,
      });
      expect(checks.map((check) => check.passed)).toEqual([true, true, true]);
    }
  });

  it("sorts transactions by kind", () => {
    const kinds = (height: number) => mapBlock(decodeBlock(blocks[height]!)).kinds;
    expect(kinds(1)).toEqual({ coinbase: 1, transfer: 0, confirm: 0, start: 0, shielded: 0, app: 0 });
    expect(kinds(558_000)).toEqual({ coinbase: 1, transfer: 1, confirm: 0, start: 0, shielded: 0, app: 0 });
    expect(kinds(1_054_058)).toEqual({ coinbase: 1, transfer: 0, confirm: 0, start: 1, shielded: 1, app: 0 });
    expect(kinds(3_234_010)).toEqual({ coinbase: 1, transfer: 0, confirm: 8, start: 0, shielded: 0, app: 1 });
  });

  it("attributes a proof-of-node reward by amount", () => {
    const { payouts, reward, fees } = mapBlock(decodeBlock(blocks[2_020_000]!));
    expect(payouts.map(({ role, value }) => [role, value]).sort()).toEqual([
      ["cumulus", "100000000"],
      ["dev", (50_000_000n + BigInt(fees!)).toString()],
      ["nimbus", "350000000"],
      ["stratus", "900000000"],
    ]);
    expect(BigInt(reward) - BigInt(fees!)).toBe(subsidyAt(2_020_000));
  });
});

describe("subsidies and payouts", () => {
  it.each([
    // From the daemon's getblocksubsidy
    [1, "13020000"],
    [2, "0.06"],
    [100, "3"],
    [2_499, "74.97"],
    [2_500, "75.03"],
    [4_999, "150"],
    [5_000, "150"],
    [657_849, "150"],
    [657_850, "75"],
    [1_313_199, "75"],
    [1_313_200, "37.5"],
    [2_019_999, "37.5"],
    [2_020_000, "14"],
  ])("creates the right number of coins in block %i", (height, flux) => {
    expect(blockSubsidy(height)).toBe(BigInt(Math.round(Number(flux) * 1e8)));
  });

  it("reads fees as what a block pays beyond what it creates", () => {
    const flux = 10n ** 8n;
    expect(blockFees(2_500_000, 14n * flux + 250n, 1)).toBe(250n);
    // Less than its due: what was not taken is lost, and with it the answer.
    expect(blockFees(2_500_000, 14n * flux - 1n, 1)).toBeNull();
    // Without other transactions there is nothing to pay for, whatever the first blocks took.
    expect(blockFees(2, 13_020_000n * flux, 0)).toBe(0n);
    // The blocks that also created coins for a fund
    expect(blockFees(836_274, 7_500_075n * flux + 5n, 3)).toBe(5n);
    expect(blockFees(836_994, 2_500_075n * flux, 3)).toBe(0n);
    for (const height of [837_714, 859_314, 1_032_114]) expect(blockFees(height, 22_000_075n * flux, 3)).toBe(0n);
    for (const height of [837_713, 859_315, 1_053_714]) {
      expect(blockFees(height, 22_000_075n * flux, 3)).toBe(22_000_000n * flux);
    }
  });

  it("recognises the shares of a mined block in any order", () => {
    const outputs = [
      { value: 1_875_000_000n, address: "t1miner" },
      { value: 1_125_000_000n, address: "t1stratus" },
      { value: 281_250_000n, address: "t1cumulus" },
      { value: 468_750_000n, address: "t1nimbus" },
      { value: 0n, address: null },
    ];
    expect(payoutsOf(1_500_000, outputs)).toEqual([
      { role: "miner", address: "t1miner", value: "1875000000" },
      { role: "stratus", address: "t1stratus", value: "1125000000" },
      { role: "cumulus", address: "t1cumulus", value: "281250000" },
      { role: "nimbus", address: "t1nimbus", value: "468750000" },
      { role: "miner", address: null, value: "0" },
    ]);
  });

  it("recognises a node that a pool paid before itself", () => {
    // Block 564,484
    const outputs = [
      { value: 562_500_000n, address: "t1QQ8mRgxUUoS8zonHEAHVYds7BpqQERVg8" },
      { value: 937_500_000n, address: "t1eNWQJL6FCAGmRsXGfs1iwZdmqovAjqDxE" },
      { value: 2_250_000_000n, address: "t1TRUNKQMx1DVzym4d2Ay5E1dudEcHiyk9C" },
      { value: 11_250_012_375n, address: "t1cVYU7yj2doV33B1Acn586FXn2GFSuwi3f" },
    ];
    const roles = (list: typeof outputs) => payoutsOf(564_484, list).map((payout) => payout.role);
    expect(roles(outputs)).toEqual(["cumulus", "nimbus", "stratus", "miner"]);
    // If the first output is not the only one with that amount, it is a miner's.
    const [cumulus, nimbus, stratus] = outputs;
    expect(roles([cumulus!, nimbus!, cumulus!, stratus!])).toEqual(["miner", "nimbus", "cumulus", "stratus"]);
  });

  it("guesses by amount and place whether an output is a reward", () => {
    expect(looksLikeReward(564_484, 0, 562_500_000n)).toBe(true);
    expect(looksLikeReward(564_484, 2, 2_250_000_000n)).toBe(true);
    expect(looksLikeReward(564_484, 1, 2_250_000_001n)).toBe(false);
    // The miner's part, with some fees
    expect(looksLikeReward(564_484, 0, 11_250_012_375n)).toBe(true);
    expect(looksLikeReward(564_484, 0, 11_249_999_999n)).toBe(false);
    expect(looksLikeReward(564_484, 0, 11_300_000_000n)).toBe(false);
    expect(looksLikeReward(564_484, 1, 11_250_012_375n)).toBe(false);
    // The first output of a node's block is the dev fund's.
    expect(looksLikeReward(3_000_000, 3, 900_000_000n)).toBe(true);
    expect(looksLikeReward(3_000_000, 0, 900_000_000n)).toBe(false);
    expect(looksLikeReward(837_714, 4, 2_200_000_000_000_000n)).toBe(true);
    expect(looksLikeReward(837_715, 4, 2_200_000_000_000_000n)).toBe(false);
    expect(looksLikeReward(559_999, 1, 0n)).toBe(false);
  });

  it("knows when nodes were paid, and how much", () => {
    const rolesAt = (height: number, ...values: bigint[]) =>
      payoutsOf(height, [{ value: 1n, address: "t1miner" }, ...values.map((value) => ({ value, address: "t1x" }))])
        .slice(1)
        .map((payout) => payout.role);
    const before = [562_500_000n, 937_500_000n, 2_250_000_000n];
    expect(rolesAt(559_999, ...before)).toEqual(["miner", "miner", "miner"]);
    expect(rolesAt(559_999, 0n)).toEqual(["miner"]);
    expect(rolesAt(560_000, ...before)).toEqual(["cumulus", "nimbus", "stratus"]);
    // The subsidy halved, and later the shares doubled.
    expect(rolesAt(700_000, 281_250_000n, 562_500_000n)).toEqual(["cumulus", "miner"]);
    expect(rolesAt(835_553, 562_500_000n)).toEqual(["miner"]);
    expect(rolesAt(835_554, 562_500_000n)).toEqual(["cumulus"]);
  });

  it("tells special funds and the dev fund apart", () => {
    const pool = { value: 22_000_000n * 10n ** 8n, address: "t3ThbWogDoAjGuS6DEnmN1GWJBRbVjSUK4T" };
    const first = { value: 1n, address: "t1miner" };
    expect(payoutsOf(837_714, [first, pool]).map((p) => p.role)).toEqual(["miner", "fund"]);
    expect(payoutsOf(837_715, [first, pool]).map((p) => p.role)).toEqual(["miner", "miner"]);
    const stratus = 9n * 10n ** 8n;
    const outputs = [
      { value: 50_000_700n, address: DEV_FUND_ADDRESS },
      { value: stratus, address: "t1a" },
      // Not a second node of the same tier
      { value: stratus, address: "t1b" },
    ];
    expect(payoutsOf(2_500_000, outputs).map((p) => p.role)).toEqual(["dev", "stratus", "dev"]);
  });
});

describe("app payments", () => {
  const app = { value: 1n, address: "t3NryfAQLGeFs9jEoeqsxmBN2QLRaRKFLUX" };
  const message = { value: 0n, address: null, data: "61".repeat(64) };
  const tx = { version: 4, coinbase: false, node: null, shielded: false, outputs: [app, message] };

  it("pay an app address and end with a message of 64 characters", () => {
    expect(txKind(tx, 3_000_000)).toBe("app");
    expect(txKind({ ...tx, shielded: true }, 3_000_000)).toBe("app");
    expect(txKind({ ...tx, outputs: [app, { ...message, data: `${message.data}0000` }] }, 3_000_000)).toBe("app");
  });

  it("are nothing else", () => {
    // Before the address was in use
    expect(txKind(tx, 1_669_999)).toBe("transfer");
    expect(txKind({ ...tx, outputs: [message, app] }, 3_000_000)).toBe("transfer");
    expect(txKind({ ...tx, outputs: [app] }, 3_000_000)).toBe("transfer");
    expect(txKind({ ...tx, outputs: [app, { ...message, data: "61".repeat(63) }] }, 3_000_000)).toBe("transfer");
    expect(txKind({ ...tx, outputs: [{ ...app, value: 0n }, message] }, 3_000_000)).toBe("transfer");
    expect(txKind({ ...tx, outputs: [{ ...app, address: "t1x" }, message], shielded: true }, 3_000_000)).toBe(
      "shielded",
    );
  });
});

it("the recorded chain info has both pools", () => {
  expect(answers.chain.data.valuePools.map((pool) => pool.id)).toEqual(["sprout", "sapling"]);
});
