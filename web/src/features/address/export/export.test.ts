import { describe, expect, it } from "vitest";
import type { AddressTx, Transaction } from "@/data/contract";
import { DemoSource } from "@/data/sources/demo";
import { ALL_TIME, collect } from "./collect";
import { classify, combineRewards, type Entry, netChange, priced } from "./entries";
import { csvField, FORMATS, flux, toCsv } from "./formats";

const ME = "t1MeMeMeMeMeMeMeMeMeMeMeMeMeMeMeMeM";
const OTHER = "t1OtherOtherOtherOtherOtherOtherOth";
const AT = Date.UTC(2026, 2, 4, 5, 6, 7) / 1000;

const line = (delta: bigint, more: Partial<AddressTx> = {}): AddressTx => ({
  txid: "ab".repeat(32),
  height: 3_000_000,
  time: AT,
  kind: "transfer",
  delta: String(delta),
  counterparties: [OTHER],
  ...more,
});

/** A transaction with these inputs' owners and fee; the rest does not matter to the export. */
const spent = (fee: bigint, owners: string[]): Transaction =>
  ({ fee: String(fee), inputs: owners.map((address) => ({ address, value: "1" })) }) as Transaction;

describe("what a line of history was", () => {
  it("takes the fee out of what an address sent, if it paid all of it", () => {
    const entry = classify(line(-150_000_000n), spent(10_000n, [ME, ME]), ME)!;
    expect(entry).toMatchObject({ type: "sent", amount: 149_990_000n, fee: 10_000n });
    const shared = classify(line(-150_000_000n), spent(10_000n, [ME, OTHER]), ME)!;
    expect(shared).toMatchObject({ amount: 150_000_000n, fee: 0n });
  });

  it("tells rewards, payments in, app payments and fees apart", () => {
    expect(classify(line(90_000_000n, { kind: "coinbase", counterparties: [] }), null, ME)!.type).toBe("reward");
    expect(classify(line(90_000_000n), null, ME)!.type).toBe("received");
    expect(classify(line(-5_000n, { kind: "app" }), spent(1_000n, [ME]), ME)!.type).toBe("app");
    expect(classify(line(-10_000n), spent(10_000n, [ME]), ME)).toMatchObject({ type: "fee", amount: 0n, fee: 10_000n });
    expect(classify(line(0n), null, ME)).toBe(null);
  });
});

const entry = (type: Entry["type"], amount: bigint, fee = 0n, time = AT): Entry => ({
  type,
  time,
  amount,
  fee,
  counterparties: type === "reward" ? [] : [OTHER],
  shielded: false,
  txid: "cd".repeat(32),
  height: 3_000_000,
  count: 1,
  price: null,
  value: null,
});

const flatPrice = { source: "Test", license: "none", at: () => 0.5 };

describe("rewards by the day", () => {
  it("adds a day's rewards, each at its own price", () => {
    let price = 1;
    const rising = { ...flatPrice, at: () => price++ };
    const rows = combineRewards(
      priced(
        [entry("reward", 100_000_000n), entry("reward", 100_000_000n, 0n, AT + 600), entry("sent", 50_000_000n)],
        rising,
      ),
    );
    expect(rows.map((r) => r.type)).toEqual(["reward", "sent"]);
    expect(rows[0]).toMatchObject({ amount: 200_000_000n, count: 2, value: 3, price: 1.5, txid: null });
  });

  it("leaves the value unknown if one reward has no price", () => {
    const rows = combineRewards([{ ...entry("reward", 1n), value: 1 }, entry("reward", 1n, 0n, AT + 1)]);
    expect(rows[0]!.value).toBe(null);
  });

  it("adds up to what came in less what went out", () => {
    expect(netChange([entry("reward", 10n), entry("received", 5n), entry("sent", 4n, 1n), entry("fee", 0n, 2n)])).toBe(
      8n,
    );
  });
});

const rows = priced(
  [entry("reward", 90_000_000n), entry("sent", 149_990_000n, 10_000n), entry("fee", 0n, 10_000n)],
  flatPrice,
);
const csv = (id: string) => toCsv(FORMATS.find((f) => f.id === id)!, rows).split("\r\n");

describe("the files", () => {
  it("writes amounts exactly", () => {
    expect(flux(1n)).toBe("0.00000001");
    expect(flux(2_100_000_000_000_001n)).toBe("21000000.00000001");
    expect(flux(300_000_000n)).toBe("3");
  });

  it("has every format's row as wide as its header", () => {
    for (const format of FORMATS) {
      for (const row of rows) expect(format.row(row)).toHaveLength(format.header.length);
    }
  });

  it("follows Koinly: fees inside what was sent, rewards tagged, values in dollars", () => {
    const [header, reward, sent, fee] = csv("koinly");
    expect(header).toBe(
      "Date,Sent Amount,Sent Currency,Received Amount,Received Currency,Fee Amount,Fee Currency," +
        "Net Worth Amount,Net Worth Currency,Tag,Description,TxHash",
    );
    expect(reward).toBe(
      `2026-03-04 05:06:07,,,0.9,FLUX,,,0.45,USD,reward,Block reward (FLUX at $0.5000),${"cd".repeat(32)}`,
    );
    expect(sent).toContain(",1.5,FLUX,,,,,0.75,USD,,");
    expect(sent).toContain(`"To ${OTHER}, with a network fee of 0.0001 FLUX (FLUX at $0.5000)"`);
    // Cents, except for what is worth less than one.
    expect(fee).toContain(",0.0001,FLUX,,,,,0.00005,USD,cost,");
  });

  it("gives a spreadsheet the price and the value of each row in columns of their own", () => {
    const [, reward] = csv("sheet");
    expect(reward).toContain(",Block reward,In,0.9,,0.500000,0.45,");
  });

  it("follows CoinTracker", () => {
    const [header, reward, sent] = csv("cointracker");
    expect(header).toBe(
      "Date,Received Quantity,Received Currency,Sent Quantity,Sent Currency,Fee Amount,Fee Currency,Tag",
    );
    expect(reward).toBe("03/04/2026 05:06:07,0.9,FLUX,,,,,staking");
    expect(sent).toBe("03/04/2026 05:06:07,,,1.5,FLUX,,,");
  });

  it("follows CoinLedger, with a fee on its own in the fee columns", () => {
    const [header, reward, sent, fee] = csv("coinledger");
    expect(header).toBe(
      "Date (UTC),Platform (Optional),Asset Sent,Amount Sent,Asset Received,Amount Received," +
        "Fee Currency (Optional),Fee Amount (Optional),Type,Description (Optional),TxHash (Optional)",
    );
    expect(reward).toContain("03/04/2026 05:06:07,Flux,,,FLUX,0.9,,,Staking,");
    expect(sent).toContain(",Flux,FLUX,1.5,,,,,Withdrawal,");
    expect(fee).toContain(",Flux,,,,,FLUX,0.0001,Fee,");
  });

  it("follows Summ, which takes the fee apart", () => {
    const [, reward, sent] = csv("summ");
    expect(reward).toContain("2026-03-04 05:06:07,staking,FLUX,0.9,,,,,,,,");
    expect(reward).toMatch(/,0\.500000,USD$/);
    expect(sent).toContain(`,send,FLUX,1.4999,,,FLUX,0.0001,,${OTHER},,`);
  });

  it("never lets a field start a formula, and quotes what needs it", () => {
    expect(csvField("=1+1")).toBe("'=1+1");
    expect(csvField("@cmd")).toBe("'@cmd");
    expect(csvField('a,"b"')).toBe('"a,""b"""');
  });
});

describe("a whole history", () => {
  const START = Date.UTC(2026, 2, 1) / 1000;
  const source = new DemoSource({
    seed: 5,
    start: START,
    nodes: { cumulus: 60, nimbus: 30, stratus: 34 },
    operators: 25,
    holders: 300,
    now: () => (START + 12 * 86_400) * 1000,
  });

  it("adds up to the balance, for the richest and for an operator", async () => {
    const rich = (await source.richList({ limit: 5 })).items;
    for (const { address } of rich) {
      const { entries, adds } = await collect(source, address, ALL_TIME, () => {}, new AbortController().signal);
      const summary = await source.address(address);
      expect(adds!.matches).toBe(true);
      expect(netChange(entries)).toBe(BigInt(summary.balance));
      expect(entries.map((e) => e.time)).toEqual([...entries.map((e) => e.time)].sort((a, b) => a - b));
    }
  });

  it("keeps a range to itself", async () => {
    const [first] = (await source.richList({ limit: 1 })).items;
    const range = { from: START + 5 * 86_400, to: START + 6 * 86_400 };
    const { entries, adds } = await collect(source, first!.address, range, () => {}, new AbortController().signal);
    expect(adds).toBe(null);
    expect(entries.every((e) => e.time >= range.from && e.time < range.to)).toBe(true);
  });
});
