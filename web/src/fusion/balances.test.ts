import { readFileSync } from "node:fs";
import { blake2b } from "@noble/hashes/blake2.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BALANCE_HOSTS, pactZats, READERS, tokenAccount, tronHex } from "./balances";
import { CHAINS } from "./chains";

/** Answers every request with `body`, and notes what was asked. */
function answer(body: unknown, status = 200) {
  const asked: { url: string; body: unknown }[] = [];
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    asked.push({ url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    return new Response(JSON.stringify(body), { status });
  });
  return asked;
}

afterEach(() => vi.unstubAllGlobals());

describe("balances on other chains", () => {
  it("derives a Solana wallet's token account as the chain does", () => {
    // A wallet that nobody has the key to, and one that has paid claims there.
    const mint = CHAINS.sol!.token;
    expect(tokenAccount("1nc1nerator11111111111111111111111111111111", mint)).toBe(
      "4Gm6gPiDsiAcg2rNA2DKQ4zEBPk79kXbHD4og495MMi5",
    );
    expect(tokenAccount("9dfk2Rq1MnuvjQvTsBkWvncpvQsuR8vrioFzkFG7HKvW", mint)).toBe(
      "3v8h1SQ5N4yUDYnErA44ThNa3tGSV21xfv8Wv2pvPikB",
    );
    expect(() => tokenAccount("0x123", mint)).toThrow();
  });

  it("turns a Tron address into the bytes a contract call takes", () => {
    expect(tronHex(CHAINS.trx!.token)).toBe("e502b4b79e6a1d66dcc59b1f18bfe398be4b2992");
    expect(() => tronHex("TWr6yzukRwZ53HDe3bzcC8RCTbiKa4Zzb7")).toThrow();
  });

  it("asks the token contract what an address holds", async () => {
    const asked = answer({
      jsonrpc: "2.0",
      id: 1,
      result: "0x00000000000000000000000000000000000000000000000000000002dfdc1c34",
    });
    await expect(READERS.eth!("0x00000000000000000000000000000000DeaDBeef")).resolves.toBe(12_345_678_900n);
    expect(asked[0]?.body).toMatchObject({
      method: "eth_call",
      params: [
        {
          to: "0x720cd16b011b987da3518fbf38c3071d4f0d1495",
          data: `0x70a08231${"0".repeat(24)}00000000000000000000000000000000deadbeef`,
        },
        "latest",
      ],
    });
    await expect(READERS.bsc!("not-an-address")).rejects.toThrow();
    expect(asked).toHaveLength(1);
  });

  it("counts an account that never took the asset as holding none", async () => {
    answer({ message: "account asset info not found" }, 404);
    await expect(READERS.algo!("AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAY5HFKQ")).resolves.toBe(0n);
    answer({ jsonrpc: "2.0", id: 1, result: { value: null } });
    await expect(READERS.sol!("1nc1nerator11111111111111111111111111111111")).resolves.toBe(0n);
    answer({ result: { status: "failure", error: { message: "with-read: row not found: k:ab" } } });
    await expect(READERS.kda!("k:ab")).resolves.toBe(0n);
  });

  it("asks Kadena with a command hashed as its nodes check it, and never lets a name leave its string", async () => {
    const asked = answer({ result: { status: "success", data: { decimal: "12345.678901234567" } } });
    await expect(READERS.kda!("k:0123456789abcdef")).resolves.toBe(1_234_567_890_123n);
    const { cmd, hash } = asked[0]!.body as { cmd: string; hash: string };
    expect(JSON.parse(cmd).payload.exec.code).toBe('(runonflux.flux.get-balance "k:0123456789abcdef")');
    const expected = Buffer.from(blake2b(new TextEncoder().encode(cmd), { dkLen: 32 })).toString("base64url");
    expect(hash).toBe(expected);
    // The same hash as Python's hashlib gives.
    expect(Buffer.from(blake2b(new TextEncoder().encode("flux"), { dkLen: 32 })).toString("base64url")).toBe(
      "DKzr5ALJcmbqU5T5KvW6--GENJnYhlBexDI4LLqxKIM",
    );
    await expect(READERS.kda!('x") (coin.transfer "a')).rejects.toThrow();
    expect(asked).toHaveLength(1);
  });

  it("reads Pact's decimals", () => {
    expect(pactZats(0)).toBe(0n);
    expect(pactZats(1.5)).toBe(150_000_000n);
    expect(pactZats({ int: 3 })).toBe(300_000_000n);
    expect(() => pactZats("1")).toThrow();
  });

  it("goes only where the server's policy lets the browser go", () => {
    const server = readFileSync(new URL("../../../server/crates/response/src/lib.rt", import.meta.url), "utf8");
    const allowed = /connect-src ([^;"]*)[;"]/.exec(server.replaceAll(/\\\n\s*/g, ""))?.[1]?.split(" ") ?? [];
    for (const host of BALANCE_HOSTS) expect(allowed).toContain(host);
  });
});
