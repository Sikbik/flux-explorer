import { describe, expect, it } from "vitest";
import { classify } from "./search";

const txid = "a".repeat(64);

describe("classify", () => {
  it("reads heights with separators", () => {
    expect(classify("#3,233,979")).toEqual({ type: "height", height: 3_233_979 });
    expect(classify(" 0 ")).toEqual({ type: "height", height: 0 });
  });

  it("reads hashes, outpoints in both forms, and addresses", () => {
    expect(classify(txid.toUpperCase())).toEqual({ type: "hash", hash: txid });
    expect(classify(`${txid}:2`)).toEqual({ type: "outpoint", txid, vout: 2 });
    expect(classify(`COutPoint(${txid}, 0)`)).toEqual({ type: "outpoint", txid, vout: 0 });
    expect(classify("t3hPu1YDeGUCp8m7BQCnnNUmRMJBa5RadyA").type).toBe("address");
  });

  it("accepts IPs only when they are valid", () => {
    expect(classify("82.67.186.98:16187").type).toBe("ip");
    expect(classify("300.1.1.1").type).toBe("text");
  });

  it("falls back to text", () => {
    expect(classify("germany")).toEqual({ type: "text", text: "germany" });
    expect(classify("")).toEqual({ type: "empty" });
  });
});
