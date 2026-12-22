import { describe, expect, it } from "vitest";
import { isShieldedAddress, transparentKind } from "./address";
import fixture from "./fixtures/block-3233900.json";
import {
  DEV_FUND_ADDRESS,
  devRewardAt,
  isAppPaymentAddress,
  mintedBetween,
  nextReduction,
  queuePlace,
  subsidyAt,
  tierRewardAt,
  tiersPaid,
} from "./protocol";
import { addZat, fluxToZat, formatFlux } from "./units";
import { blockHash, merkleRoot, parsePonHeader, verifyBlock } from "./verify";

const header = parsePonHeader(fixture.header)!;
const APP = "t3NryfAQLGeFs9jEoeqsxmBN2QLRaRKFLUX";
const block = {
  hash: fixture.hash,
  header: fixture.header,
  merkleRoot: fixture.merkleRoot,
  txids: fixture.txids,
  producerCollateral: fixture.producerCollateral,
  producerPubKey: fixture.producerPubKey,
};

describe("verification of a mainnet proof-of-node block", () => {
  it("parses the header", () => {
    expect(header.version).toBe(100);
    expect(header.previousHash).toBe(fixture.previousHash);
    expect(`${header.collateralTxid}:${header.collateralIndex}`).toBe(fixture.producerCollateral);
  });

  it("recomputes the block ID and the Merkle root", () => {
    expect(blockHash(header)).toBe(fixture.hash);
    expect(merkleRoot(fixture.txids)).toBe(fixture.merkleRoot);
  });

  it("passes all three checks, also with a shortened collateral", () => {
    expect(verifyBlock(block).map((c) => c.passed)).toEqual([true, true, true]);
    const short = `${fixture.producerCollateral.slice(0, 10)}:0`;
    expect(verifyBlock({ ...block, producerCollateral: short })[2]?.passed).toBe(true);
  });

  it("fails when anything is altered", () => {
    expect(verifyBlock({ ...block, txids: fixture.txids.slice(1) })[1]?.passed).toBe(false);
    expect(verifyBlock({ ...block, hash: fixture.previousHash })[0]?.passed).toBe(false);
    const forged = `${fixture.header.slice(0, -4)}0000`;
    expect(verifyBlock({ ...block, header: forged })[2]?.passed).toBe(false);
    const otherKey = `02${"11".repeat(32)}`;
    expect(verifyBlock({ ...block, producerPubKey: otherKey })[2]?.passed).toBe(false);
    expect(verifyBlock({ ...block, producerCollateral: "ab".repeat(32) })[2]?.passed).toBe(false);
  });

  it("does not fail a signature against a key that may have changed", () => {
    const otherKey = `02${"11".repeat(32)}`;
    expect(verifyBlock({ ...block, producerPubKey: otherKey, keyMayHaveChanged: true })[2]?.passed).toBeNull();
    expect(verifyBlock({ ...block, keyMayHaveChanged: true })[2]?.passed).toBe(true);
    const elsewhere = "ab".repeat(32);
    expect(verifyBlock({ ...block, producerCollateral: elsewhere, keyMayHaveChanged: true })[2]?.passed).toBe(false);
  });

  it("rejects a list padded with repeats that would hash to the same root", () => {
    const odd = fixture.txids.length % 2 ? fixture.txids : fixture.txids.slice(0, -1);
    expect(merkleRoot(odd)).not.toBeNull();
    expect(merkleRoot([...odd, odd.at(-1)!])).toBeNull();
    const padded = verifyBlock({ ...block, txids: [...odd, odd.at(-1)!] });
    expect(padded[1]?.passed).toBe(false);
  });

  it("reports unknown rather than failed without a header", () => {
    const checks = verifyBlock({ ...block, header: null, producerPubKey: null });
    expect(checks.map((c) => c.passed)).toEqual([null, true, null]);
  });
});

describe("payment queue", () => {
  it("moves every node up one place a block, and sends the paid one to the back", () => {
    expect(queuePlace(2, 100, 0)).toBe(3);
    expect(queuePlace(2, 100, 2)).toBe(1);
    expect(queuePlace(2, 100, 3)).toBe(100);
    expect(queuePlace(2, 100, 203)).toBe(100);
    expect(queuePlace(0, 0, 5)).toBe(1);
  });
});

describe("emission", () => {
  it("cuts the subsidy by 10% every 1,051,200 blocks of proof-of-node", () => {
    expect(subsidyAt(2_019_999)).toBeNull();
    expect(subsidyAt(2_020_000)).toBe(fluxToZat("14"));
    expect(subsidyAt(3_071_199)).toBe(fluxToZat("14"));
    expect(subsidyAt(3_071_200)).toBe(fluxToZat("12.6"));
  });

  it("splits the subsidy the way the chain pays it", () => {
    const h = 3_233_978;
    expect(tierRewardAt(h, "cumulus")).toBe(fluxToZat("0.9"));
    expect(tierRewardAt(h, "nimbus")).toBe(fluxToZat("3.15"));
    expect(tierRewardAt(h, "stratus")).toBe(fluxToZat("8.1"));
    expect(devRewardAt(h)).toBe(fluxToZat("0.45"));
  });

  it("names the tiers that an amount of reward was for", () => {
    const h = 3_233_978;
    expect(tiersPaid(h, 810000000n)).toEqual(["stratus"]);
    expect(tiersPaid(h, 90000000n + 810000000n)).toEqual(["cumulus", "stratus"]);
    expect(tiersPaid(h, 45000000n)).toBeNull();
    // In the years of mining the amounts were other ones.
    expect(tiersPaid(1_000_000, 810000000n)).toBeNull();
  });

  it("sums subsidies across a cut and knows the next one", () => {
    expect(mintedBetween(3_071_198, 3_071_200)).toBe(addZat(fluxToZat("14"), fluxToZat("12.6")));
    expect(nextReduction(3_233_978)?.height).toBe(4_122_400);
  });

  it("knows which app payment addresses were in force", () => {
    expect(isAppPaymentAddress(APP, 1_669_999)).toBe(false);
    expect(isAppPaymentAddress(APP, 1_670_000)).toBe(true);
    expect(isAppPaymentAddress(DEV_FUND_ADDRESS, 3_000_000)).toBe(false);
  });
});

describe("addresses", () => {
  it("accepts valid addresses and rejects a bad checksum", () => {
    expect(transparentKind(DEV_FUND_ADDRESS)).toBe("p2sh");
    expect(transparentKind(APP)).toBe("p2sh");
    expect(transparentKind("t1NTP7K6jsEHJGK2DS1xfxFB3DwUiUAnRsX")).toBe("p2pkh");
    expect(transparentKind("t1NTP7K6jsEHJGK2DS1xfxFB3DwUiUAnRsY")).toBeNull();
    expect(transparentKind("1BoatSLRHtKNngkdXEeobR76b53LETtpyT")).toBeNull();
    expect(isShieldedAddress("t1NTP7K6jsEHJGK2DS1xfxFB3DwUiUAnRsX")).toBe(false);
  });
});

describe("amounts", () => {
  it("formats without losing small or large values", () => {
    expect(formatFlux(fluxToZat("8.1"))).toBe("8.1");
    expect(formatFlux(1n)).toBe("0.00000001");
    expect(formatFlux(fluxToZat("430655620.5"))).toBe("430,655,620.5");
    expect(formatFlux(fluxToZat("430655620.5"), { compact: true })).toBe("430.66M");
    expect(formatFlux(-fluxToZat("3.15"))).toBe("−3.15");
    expect(formatFlux(fluxToZat("9"), { sign: true })).toBe("+9");
  });
});
