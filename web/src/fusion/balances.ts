/**
 * What an address on another chain holds of that chain's FLUX, read from a public node of the chain. Each read
 * tells that node which address is asked about. Amounts come back in zatoshis: every chain keeps eight
 * decimals, except Kadena, which keeps twelve and is rounded down.
 */
import { ed25519 } from "@noble/curves/ed25519.js";
import { blake2b } from "@noble/hashes/blake2.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { base58Decode } from "@/chain/address";
import { CHAINS } from "./chains";

type Reader = (address: string, signal?: AbortSignal) => Promise<bigint>;

const NODES = {
  eth: "https://ethereum-rpc.publicnode.com",
  bsc: "https://bsc-rpc.publicnode.com",
  avax: "https://avalanche-c-chain-rpc.publicnode.com",
  matic: "https://polygon-bor-rpc.publicnode.com",
  base: "https://base-rpc.publicnode.com",
  trx: "https://api.trongrid.io/jsonrpc",
  sol: "https://solana-rpc.publicnode.com",
  algo: "https://mainnet-api.algonode.cloud",
  kda: "https://api.chainweb-community.org",
} as const;

/** The hosts these reads go to, which the server's content security policy has to allow. */
export const BALANCE_HOSTS = Object.values(NODES).map((url) => new URL(url).origin);

type Json = Record<string, unknown>;
const object = (v: unknown): Json => (typeof v === "object" && v !== null ? (v as Json) : {});

const toHex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");

async function post(url: string, body: unknown, signal?: AbortSignal): Promise<Json> {
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });
  if (!response.ok) throw new Error(`${new URL(url).host} answered ${response.status}`);
  return object(await response.json());
}

async function rpc(url: string, method: string, params: unknown[], signal?: AbortSignal): Promise<unknown> {
  const answer = await post(url, { jsonrpc: "2.0", id: 1, method, params }, signal);
  if (answer.result === undefined) {
    const message = object(answer.error).message;
    throw new Error(typeof message === "string" ? message : `${new URL(url).host} sent no result`);
  }
  return answer.result;
}

/** `balanceOf(holder)` of a token contract, on chains that speak Ethereum's JSON-RPC, Tron among them. */
async function contractBalance(url: string, contract: string, holder: string, signal?: AbortSignal) {
  const data = `0x70a08231${holder.padStart(64, "0")}`;
  const result = await rpc(url, "eth_call", [{ to: `0x${contract}`, data }, "latest"], signal);
  if (typeof result !== "string" || !/^0x[0-9a-f]*$/i.test(result)) throw new Error("The node sent no balance");
  return result === "0x" ? 0n : BigInt(result);
}

const evm =
  (chain: "eth" | "bsc" | "avax" | "matic" | "base"): Reader =>
  async (address, signal) => {
    if (!/^0x[0-9a-fA-F]{40}$/.test(address)) throw new Error("Not an address of this chain");
    const contract = CHAINS[chain]!.token.slice(2);
    return contractBalance(NODES[chain], contract, address.slice(2).toLowerCase(), signal);
  };

/** A Tron address is base58 of 0x41, the 20 bytes Ethereum calls use, and a checksum. */
export function tronHex(address: string): string {
  const bytes = /^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(address) ? base58Decode(address) : null;
  if (bytes?.length !== 25 || bytes[0] !== 0x41) throw new Error("Not a Tron address");
  const checksum = sha256(sha256(bytes.subarray(0, 21)));
  if (bytes.subarray(21).some((b, i) => b !== checksum[i])) throw new Error("Not a Tron address");
  return toHex(bytes.subarray(1, 21));
}

const tron: Reader = async (address, signal) =>
  contractBalance(NODES.trx, tronHex(CHAINS.trx!.token), tronHex(address), signal);

// Solana

const BASE58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

function base58Encode(bytes: Uint8Array): string {
  let n = BigInt(`0x${toHex(bytes) || "0"}`);
  let text = "";
  for (; n > 0n; n /= 58n) text = BASE58[Number(n % 58n)] + text;
  for (let i = 0; i < bytes.length && bytes[i] === 0; i++) text = `1${text}`;
  return text;
}

function publicKey(address: string): Uint8Array {
  const bytes = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(address) ? base58Decode(address) : null;
  if (bytes?.length !== 32) throw new Error("Not a Solana address");
  return bytes;
}

const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const ASSOCIATED_TOKEN_PROGRAM = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";

function onCurve(bytes: Uint8Array): boolean {
  try {
    ed25519.Point.fromBytes(bytes, true);
    return true;
  } catch {
    return false;
  }
}

/**
 * The account that holds an owner's tokens of one mint: Solana derives its address from the two, taking the
 * first bump that gives a hash off the curve, so that nobody holds a key for it.
 */
export function tokenAccount(owner: string, mint: string): string {
  const seeds = [publicKey(owner), publicKey(TOKEN_PROGRAM), publicKey(mint)];
  const tail = [publicKey(ASSOCIATED_TOKEN_PROGRAM), new TextEncoder().encode("ProgramDerivedAddress")];
  for (let bump = 255; bump >= 0; bump--) {
    const hash = sha256(Uint8Array.from([...seeds, [bump], ...tail].flatMap((part) => Array.from(part))));
    if (!onCurve(hash)) return base58Encode(hash);
  }
  throw new Error("No token account");
}

/** The free nodes answer for one account at a time, so only the owner's usual token account is read. */
const solana: Reader = async (address, signal) => {
  const account = tokenAccount(address, CHAINS.sol!.token);
  const result = object(await rpc(NODES.sol, "getAccountInfo", [account, { encoding: "jsonParsed" }], signal));
  if (result.value === null) return 0n;
  const amount = object(object(object(object(object(result.value).data).parsed).info).tokenAmount).amount;
  if (typeof amount !== "string" || !/^\d+$/.test(amount)) throw new Error("The node sent no balance");
  return BigInt(amount);
};

const algorand: Reader = async (address, signal) => {
  if (!/^[A-Z2-7]{58}$/.test(address)) throw new Error("Not an Algorand address");
  const url = `${NODES.algo}/v2/accounts/${address}/assets/${CHAINS.algo!.token}`;
  const response = await fetch(url, { signal });
  // An account that never took up the asset holds none of it.
  if (response.status === 404) return 0n;
  if (!response.ok) throw new Error(`${new URL(url).host} answered ${response.status}`);
  const amount = object(object(await response.json())["asset-holding"]).amount;
  if (typeof amount !== "number" || !Number.isSafeInteger(amount)) throw new Error("The node sent no balance");
  return BigInt(amount);
};

/** A Pact decimal as sent: a number, or {"decimal": "…"} where a double would not hold it. */
export function pactZats(value: unknown): bigint {
  const raw = typeof value === "number" ? value.toFixed(12) : String(object(value).decimal ?? object(value).int ?? "");
  const match = /^(\d+)(?:\.(\d*))?$/.exec(raw);
  if (!match) throw new Error("The node sent no balance");
  return BigInt(match[1]! + (match[2] ?? "").slice(0, 8).padEnd(8, "0"));
}

const base64Url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");

/** Fusion pays FLUX out on Kadena's chain 0, which is the one read. */
const kadena: Reader = async (address, signal) => {
  // The name goes into Pact code, so it may not end the string it is put in.
  if (!/^[^"\\\p{Cc}]{3,256}$/u.test(address)) throw new Error("Not a Kadena account");
  const cmd = JSON.stringify({
    networkId: "mainnet01",
    payload: { exec: { code: `(${CHAINS.kda!.token}.get-balance "${address}")`, data: {} } },
    signers: [],
    meta: {
      chainId: "0",
      sender: "",
      gasLimit: 2_500,
      gasPrice: 1e-8,
      ttl: 600,
      creationTime: Math.floor(Date.now() / 1000) - 60,
    },
    nonce: "flux-explorer",
  });
  const hash = base64Url(blake2b(new TextEncoder().encode(cmd), { dkLen: 32 }));
  const url = `${NODES.kda}/chainweb/0.0/mainnet01/chain/0/pact/api/v1/local?preflight=false&signatureVerification=false`;
  const result = object((await post(url, { cmd, hash, sigs: [] }, signal)).result);
  if (result.status === "success") return pactZats(result.data);
  // An account that never held the token has no row.
  if (/row not found|no value found/i.test(JSON.stringify(result.error ?? ""))) return 0n;
  throw new Error("The node could not read the balance");
};

export const READERS: Partial<Record<string, Reader>> = {
  eth: evm("eth"),
  bsc: evm("bsc"),
  avax: evm("avax"),
  matic: evm("matic"),
  base: evm("base"),
  trx: tron,
  sol: solana,
  algo: algorand,
  kda: kadena,
};
