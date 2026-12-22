import { describe, expect, it } from "vitest";
import { parseClaims, parseMining, parseSnapshots } from "./api";
import { chainOf } from "./chains";
import { claimsByChain } from "./claims";

const mining = parseMining({
  address: "t1address",
  satoshis: 1_117_125_000_000,
  amount: 11_171.25,
  numberOfTxs: 533,
  isMiner: false,
  maxClaimablePerChain: 1117.125,
  chainStatistics: [
    { chain: "kda", claimedAmount: 1117.125, receivedAmount: 1110.125, feesPaid: 7, possibleToClaim: 0 },
    { chain: "eth", claimedAmount: 0, receivedAmount: 0, feesPaid: 0, possibleToClaim: 1117.125 },
    { chain: "erg", claimedAmount: 1000, receivedAmount: 991, feesPaid: 9, possibleToClaim: 117.125 },
  ],
});

describe("Fusion figures", () => {
  it("keeps sums in zatoshis", () => {
    expect(mining.mined).toBe(1_117_125_000_000n);
    expect(mining.perChain).toBe(111_712_500_000n);
    expect(mining.chains[0]?.fees).toBe(700_000_000n);
    expect(parseMining({ maxClaimablePerChain: 0.00000001 }).perChain).toBe(1n);
  });

  it("reads airdrops by the chain they are claimed on", () => {
    const drops = parseSnapshots([
      { chain: "main", snapshot: "eth", claimableAmount: 907.71079906, claimedAddress: "0xabc", txid: "0x1", fee: 39 },
      { chain: "main", snapshot: "base", claimableAmount: 0.38236152 },
      { chain: "main", snapshot: "sol", claimableAmount: 0 },
    ]);
    expect(drops).toEqual([
      {
        chain: "eth",
        amount: 90_771_079_906n,
        claimed: true,
        fee: 3_900_000_000n,
        to: "0xabc",
        txid: "0x1",
        asFlux: false,
      },
      { chain: "base", amount: 38_236_152n, claimed: false, fee: 0n, to: "", txid: "", asFlux: false },
    ]);
  });

  it("adds both kinds of claim per chain", () => {
    const drops = parseSnapshots([
      { snapshot: "eth", claimableAmount: 10, txid: "0x1", fee: 2 },
      { snapshot: "base", claimableAmount: 0.5 },
    ]);
    const claims = claimsByChain(mining, drops, ["main", "eth", "base"]);
    expect(claims.chains.map((c) => [c.chain, c.state])).toEqual([
      ["kda", "paused"],
      ["eth", "open"],
      ["erg", "retired"],
      ["base", "open"],
    ]);
    const [kda, eth, , base] = claims.chains;
    expect(kda?.claimed).toBe(111_712_500_000n);
    expect(eth?.toClaim).toBe(111_712_500_000n);
    expect(eth?.claimed).toBe(1_000_000_000n);
    expect(eth?.fees).toBe(200_000_000n);
    expect(kda?.fees).toBe(700_000_000n);
    expect(base?.toClaim).toBe(50_000_000n);
    expect(base?.mining).toBeNull();
    expect(claims.toClaim).toBe(111_712_500_000n + 11_712_500_000n + 50_000_000n);
    expect(claims.claimed).toBe(111_712_500_000n + 100_000_000_000n + 1_000_000_000n);
  });

  it("says where the claims were paid, the latest first, and drops the signatures", () => {
    const records = parseClaims({
      transactions: [
        { chain: "eth", amount: 5, fee: 1, timestamp: 1_000, claimedAddress: "0xold", txid: "0xa", signature: "s" },
        { chain: "eth", amount: 7, fee: 1, timestamp: 2_000, claimedAddress: "0xnew", txid: "0xb", message: "m" },
        { chain: "eth", amount: 1, fee: 0, timestamp: 1_500, claimedAddress: "0xold", txid: "0xc" },
      ],
    });
    expect(records[0]).toEqual({
      chain: "eth",
      amount: 700_000_000n,
      fee: 100_000_000n,
      time: 2,
      to: "0xnew",
      txid: "0xb",
      asFlux: false,
    });
    const claims = claimsByChain(mining, [], null, records);
    expect(claims.chains.find((c) => c.chain === "eth")?.paidTo).toEqual([
      { address: "0xnew", asFlux: false },
      { address: "0xold", asFlux: false },
    ]);
  });

  it("knows a share that was paid as FLUX on the main chain", () => {
    const paid = { chain: "eth", amount: 5, claimedAddress: "t1aqAUkQPxUmT6Hwjw49tUdgou3F5cUdh4H" };
    const [record] = parseClaims({ transactions: [{ ...paid, txid: `flux:${"ab".repeat(32)}` }] });
    expect(record).toMatchObject({ asFlux: true, txid: "ab".repeat(32) });
  });

  it("links the explorers of each chain, where there is one", () => {
    expect(chainOf("eth").account("0xabc")).toBe(
      "https://etherscan.io/token/0x720cd16b011b987da3518fbf38c3071d4f0d1495?a=0xabc",
    );
    expect(chainOf("sol").transaction("a/b")).toBe("https://solscan.io/tx/a%2Fb");
    expect(chainOf("kda").account("k:ab")).toBeNull();
    expect(chainOf("new").name).toBe("NEW");
  });

  it("calls no chain paused when the list of chains is missing", () => {
    expect(claimsByChain(mining, [], null).chains[0]?.state).toBe("open");
  });
});
