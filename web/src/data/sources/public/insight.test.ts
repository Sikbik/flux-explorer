import { describe, expect, it } from "vitest";
import { DEV_FUND_ADDRESS } from "@/chain/protocol";
import type { TierCounts } from "@/data/contract";
import { answers, transactions } from "../fixtures";
import { toZat, zatString } from "./amounts";
import {
  daemonVersion,
  type InsightTx,
  mapAddressTx,
  mapDays,
  mapDistribution,
  mapRichList,
  mapTx,
  mapUtxos,
  UNCLAIMED,
} from "./insight";

describe("amounts", () => {
  it("are exact for every way the APIs write them", () => {
    expect(toZat("0.90000000")).toBe(90_000_000n);
    expect(toZat(0.1776)).toBe(17_760_000n);
    expect(toZat(1e-8)).toBe(1n);
    expect(toZat(937_037.24566065)).toBe(93_703_724_566_065n);
    // More digits than a double can hold to eight decimals; the server sent no more than these.
    expect(toZat(160_000_029.15355733)).toBe(16_000_002_915_355_733n);
    expect(zatString("433746943.7")).toBe("43374694370000000");
  });
});

describe("mapTx", () => {
  it("maps a coinbase", () => {
    const tx = mapTx(transactions.coinbase);
    // It pays no fee: it collects those of the others.
    expect(tx).toMatchObject({ kind: "coinbase", version: 4, fee: "0", shielded: null, fluxnode: null, size: 207 });
    expect(tx.block).toEqual({ height: 3_234_003, hash: transactions.coinbase.blockhash, time: 1_797_918_844 });
    expect(tx.inputs).toEqual([{ coinbase: "03d3583100", address: null, value: null }]);
    expect(tx.outputs[0]).toEqual({
      n: 0,
      value: "45000000",
      address: DEV_FUND_ADDRESS,
      type: "p2sh",
      spentBy: null,
    });
    expect(tx.outputs.map((output) => output.value)).toEqual(["45000000", "90000000", "315000000", "810000000"]);
  });

  it("maps a FluxNode confirmation", () => {
    const tx = mapTx(transactions.confirm);
    expect(tx).toMatchObject({ kind: "confirm", inputs: [], outputs: [], fee: "0" });
    expect(tx.fluxnode).toEqual({
      type: "confirm",
      collateral: "1fadd71b25051e5dc0e72f6d7121ab40f2fefe7321976591e81644377a86e7d4:0",
      ip: transactions.confirm.ip,
      tier: "nimbus",
      updateType: "update",
      signTime: 1_797_918_815,
      benchmarkTime: 1_797_917_310,
    });
  });

  it("maps an app payment with its message", () => {
    const tx = mapTx(transactions.app);
    expect(tx.kind).toBe("app");
    expect(tx.outputs.map((output) => output.type)).toEqual(["p2sh", "p2pkh", "opreturn"]);
    // The message is the hash of the app specification, written in hex digits.
    const message = String.fromCharCode(
      ...(tx.outputs[2]!.data!.match(/../g) ?? []).map((b) => Number.parseInt(b, 16)),
    );
    expect(message).toMatch(/^[0-9a-f]{64}$/);
    const paid = tx.outputs.reduce((total, output) => total + BigInt(output.value), BigInt(tx.fee!));
    expect(paid).toBe(BigInt(tx.inputs[0]!.value!));
  });

  it("counts what leaves the shielded pools as coming in", () => {
    const sapling = mapTx(transactions.unshield);
    expect(sapling).toMatchObject({ kind: "shielded", fee: "10000", inputs: [] });
    expect(sapling.shielded).toMatchObject({ saplingBalance: "17770000", joinSplits: 0 });
    expect(sapling.outputs[0]!.spentBy).toEqual({ txid: expect.stringMatching(/^81c7ec77/), height: 1_237_018 });
    const sprout = mapTx(transactions.unsprout);
    expect(sprout).toMatchObject({ kind: "shielded", fee: "5000" });
    expect(sprout.shielded).toMatchObject({ joinSplits: 1, sproutIn: "0", sproutOut: "354000" });
  });

  it("treats an output as unspent until its spender is in a block", () => {
    const waiting = structuredClone(transactions.app) as InsightTx;
    Object.assign(waiting.vout![1]!, { spentTxId: "ab".repeat(32), spentHeight: -1 });
    expect(mapTx(waiting).outputs[1]!.spentBy).toBeNull();
  });

  it("knows a transaction that is not in a block yet", () => {
    const tx = mapTx(answers.waiting.history.items[0]!);
    expect(tx).toMatchObject({ block: null, confirmations: 0, kind: "app", fee: "0" });
  });
});

describe("mapAddressTx", () => {
  const row = transactions.app;
  const tx = mapTx(row);
  const payer = tx.inputs[0]!.address!;
  const app = tx.outputs[0]!.address!;

  it("nets inputs and outputs of the address", () => {
    expect(mapAddressTx(row, payer)).toMatchObject({ kind: "app", counterparties: [app] });
    expect(BigInt(mapAddressTx(row, payer).delta)).toBe(-(2_000_000n + BigInt(tx.fee!)));
    expect(mapAddressTx(row, app)).toMatchObject({
      delta: "2000000",
      counterparties: [payer],
      height: 3_234_010,
      time: row.blocktime,
    });
  });

  it("gives a transaction that waits for a block no height, and the time it was seen", () => {
    const { address, history } = answers.waiting;
    const [waiting, last] = history.items.map((item) => mapAddressTx(item, address.addrStr));
    expect(waiting).toMatchObject({ height: null, time: 1_797_928_643, kind: "app", delta: "-55326000000" });
    expect(last).toMatchObject({ height: 3_234_272, time: 1_797_926_914 });
  });
});

describe("lists", () => {
  it("maps unspent outputs, newest first and only those in a block", () => {
    const { height: _, ...waiting } = answers.utxos[0]!;
    const outputs = mapUtxos([waiting, ...answers.utxos.toReversed()]);
    expect(outputs.map((output) => output.height)).toEqual([3_234_145, 3_234_118, 3_234_065]);
    expect(outputs[0]).toEqual({
      txid: "fab9d8e257f87e062d12de800f9bc9a7b0f7334d8cad0b41a5672454d4a720d9",
      vout: 2,
      value: "315000000",
      height: 3_234_145,
      coinbase: answers.utxos[0]!.coinbase === true,
    });
  });

  it("maps the rich list and the distribution", () => {
    const rich = mapRichList(answers.rich);
    expect(rich[0]).toMatchObject({ rank: 1, balance: "16000002915355733", txCount: null });
    const { addresses, buckets, top } = mapDistribution(answers.intervals, rich);
    expect(addresses).toBe(answers.intervals.reduce((total, row) => total + row.count, 0));
    expect(buckets[0]).toMatchObject({ min: "0", max: "100000", count: 222_482 });
    expect(buckets.at(-1)).toMatchObject({ min: "10000000000000000", max: null, count: 1 });
    expect(top).toEqual([{ n: 10, total: expect.stringMatching(/^\d+$/) }]);
  });

  it("maps days, with the gaps the explorer leaves", () => {
    const counts: TierCounts = { cumulus: 3_427, nimbus: 1_659, stratus: 1_753 };
    const days = mapDays(
      {
        transactions: answers.transactions,
        supply: answers.supply,
        outputs: answers.outputs,
        nodes: new Map([["2026-12-21", counts]]),
        pools: () => ({ sprout: 100n, sapling: 200n }),
      },
      { from: "2026-12-19", to: "2026-12-22" },
    );
    expect(days.map((day) => day.date)).toEqual(["2026-12-19", "2026-12-20", "2026-12-21", "2026-12-22"]);
    expect(days[2]).toEqual({
      date: "2026-12-21",
      blocks: 2_878,
      // Blocks can share a slot, so the count of blocks does not tell.
      missedSlots: null,
      txs: { total: 42_766, coinbase: 2_878 },
      transferred: "236768464448457",
      fees: null,
      minted: "3626280000000",
      supply: { transparent: (43_373_790_950_000_000n - UNCLAIMED - 300n).toString(), sprout: "100", sapling: "200" },
      activeAddresses: null,
      newAddresses: null,
      nodes: counts,
    });
    // 2,878 blocks at 12.6 FLUX
    expect(BigInt(days[2]!.minted!)).toBe(2_878n * 1_260_000_000n);
  });

  it("reads the version of the daemon", () => {
    expect(daemonVersion(answers.info.info.version)).toBe("9.1.0");
  });
});
