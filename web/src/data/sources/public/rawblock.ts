/**
 * Decodes a serialized Flux block. Both public APIs hand out the raw block in one small request, with
 * everything a block page needs: the header, the producer's full collateral (the RPC prints only ten
 * digits of it) and every transaction. The result is checked against itself: transaction IDs are
 * recomputed and must match the Merkle root in the header, so a decoding mistake or an altered block
 * cannot go unnoticed.
 *
 * Formats: primitives/block.h and primitives/transaction.h of the C++ reference daemon.
 */
import { ripemd160 } from "@noble/hashes/legacy.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils.js";
import { merkleRoot } from "@/chain/verify";
import type { ScriptKind, Tier } from "@/data/contract";
import { encodeAddress } from "../../net/base58";

export interface DecodedOutput {
  value: bigint;
  type: ScriptKind;
  address: string | null;
  /** OP_RETURN payload, hex */
  data?: string;
}

export interface DecodedNodeOp {
  type: "start" | "confirm";
  collateral: string;
  ip: string | null;
  tier: Tier | null;
  updateType: "initial" | "update" | null;
  signTime: number;
  benchmarkTime: number | null;
  /** start only: the node's key, and the address its collateral belongs to */
  pubkey: string | null;
  address: string | null;
}

export interface DecodedTx {
  txid: string;
  version: number;
  coinbase: boolean;
  /** "txid:vout" of every output spent */
  spends: string[];
  outputs: DecodedOutput[];
  /** positive: out of the Sapling pool */
  saplingBalance: bigint;
  saplingSpends: number;
  saplingOutputs: number;
  joinSplits: number;
  /** into and out of the Sprout pool */
  sproutIn: bigint;
  sproutOut: bigint;
  node: DecodedNodeOp | null;
}

export interface DecodedBlock {
  hash: string;
  height: number;
  version: number;
  pon: boolean;
  previousHash: string;
  merkleRoot: string;
  saplingRoot: string;
  time: number;
  bits: string;
  size: number;
  /** raw header, hex */
  header: string;
  /** collateral of the producing node, "txid:vout" */
  producer: string | null;
  signature: string | null;
  txs: DecodedTx[];
}

const PON_VERSION = 100;
const OVERWINTER = 0x03c48270;
const SAPLING = 0x892f2085;
const NODE_TX = 5;
const NODE_TX_UPGRADED = 6;
const START = 2;
const CONFIRM = 4;
const P2SH_BIT = 0x02;
const DELEGATES_BIT = 0x0100;
const TIERS_BY_NUMBER: (Tier | null)[] = [null, "cumulus", "nimbus", "stratus"];

const SAPLING_SPEND_BYTES = 384;
const SAPLING_OUTPUT_BYTES = 948;
/** JoinSplit description without its proof, and the two proof sizes */
const JOINSPLIT_BYTES = 8 + 8 + 32 + 64 + 64 + 32 + 32 + 64 + 2 * 601;
const PHGR_PROOF_BYTES = 296;
const GROTH_PROOF_BYTES = 192;

const doubleSha256 = (bytes: Uint8Array) => sha256(sha256(bytes));
const displayHash = (bytes: Uint8Array) => bytesToHex(Uint8Array.from(bytes).reverse());
const hash160 = (bytes: Uint8Array) => ripemd160(sha256(bytes));

class Reader {
  at = 0;
  private readonly view: DataView;

  constructor(readonly bytes: Uint8Array) {
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  take(length: number): Uint8Array {
    if (length < 0 || this.at + length > this.bytes.length) throw new RangeError("the block ends too early");
    this.at += length;
    return this.bytes.subarray(this.at - length, this.at);
  }

  u8(): number {
    return this.take(1)[0]!;
  }

  u32(): number {
    this.take(4);
    return this.view.getUint32(this.at - 4, true);
  }

  i64(): bigint {
    this.take(8);
    return this.view.getBigInt64(this.at - 8, true);
  }

  /** CompactSize */
  size(): number {
    const first = this.u8();
    if (first < 0xfd) return first;
    if (first === 0xfd) return this.u8() | (this.u8() << 8);
    if (first === 0xfe) return this.u32();
    throw new RangeError("a length does not fit");
  }

  blob(): Uint8Array {
    return this.take(this.size());
  }

  outpoint(): string {
    const txid = displayHash(this.take(32));
    return `${txid}:${this.u32()}`;
  }
}

function readOutput(r: Reader): DecodedOutput {
  const value = r.i64();
  const script = r.blob();
  const n = script.length;
  if (n === 25 && script[0] === 0x76 && script[1] === 0xa9 && script[2] === 20 && script[24] === 0xac) {
    return { value, type: "p2pkh", address: encodeAddress("p2pkh", script.subarray(3, 23)) };
  }
  if (n === 23 && script[0] === 0xa9 && script[1] === 20 && script[22] === 0x87) {
    return { value, type: "p2sh", address: encodeAddress("p2sh", script.subarray(2, 22)) };
  }
  if ((n === 35 || n === 67) && script[0] === n - 2 && script[n - 1] === 0xac) {
    return { value, type: "p2pk", address: encodeAddress("p2pkh", hash160(script.subarray(1, n - 1))) };
  }
  if (script[0] === 0x6a) return { value, type: "opreturn", address: null, data: bytesToHex(pushedData(script)) };
  return { value, type: "nonstandard", address: null };
}

/** The data an OP_RETURN script carries, without the push opcodes. */
export function pushedData(script: Uint8Array): Uint8Array {
  const parts: number[] = [];
  let at = 1;
  while (at < script.length) {
    const op = script[at++]!;
    let length = 0;
    if (op <= 75) length = op;
    else if (op === 76) length = script[at++] ?? 0;
    else if (op === 77) {
      length = (script[at] ?? 0) | ((script[at + 1] ?? 0) << 8);
      at += 2;
    }
    parts.push(...script.subarray(at, at + length));
    at += length;
  }
  return Uint8Array.from(parts);
}

const NO_POOLS = {
  saplingBalance: 0n,
  saplingSpends: 0,
  saplingOutputs: 0,
  joinSplits: 0,
  sproutIn: 0n,
  sproutOut: 0n,
};

/** FluxNode start and confirm transactions. Their ID does not cover the signatures. */
function readNodeTx(r: Reader, start: number, version: number): DecodedTx {
  const type = r.u8();
  const covered: Uint8Array[] = [];
  let from = start;
  const skipSignatures = (count: number) => {
    covered.push(r.bytes.subarray(from, r.at));
    for (let i = 0; i < count; i++) r.blob();
    from = r.at;
  };

  let node: DecodedNodeOp;
  if (type === START) {
    const flavour = version === NODE_TX_UPGRADED ? r.u32() : 1;
    const collateral = r.outpoint();
    const first = r.blob();
    const second = r.blob();
    const p2sh = (flavour & P2SH_BIT) !== 0;
    const signTime = r.u32();
    skipSignatures(1);
    if (flavour & DELEGATES_BIT && r.u8() !== 0) {
      const delegateVersion = r.u8();
      const update = r.u8() === 1;
      if (delegateVersion === 1 && update) for (let keys = r.size(); keys > 0; keys--) r.blob();
    }
    node = {
      type: "start",
      collateral,
      ip: null,
      tier: null,
      updateType: null,
      signTime,
      benchmarkTime: null,
      // Normal: collateral key, node key. P2SH: node key, redeem script.
      pubkey: bytesToHex(p2sh ? first : second),
      address: p2sh ? encodeAddress("p2sh", hash160(second)) : encodeAddress("p2pkh", hash160(first)),
    };
  } else if (type === CONFIRM) {
    const collateral = r.outpoint();
    const signTime = r.u32();
    const tier = TIERS_BY_NUMBER[r.u8()] ?? null;
    const benchmarkTime = r.u32();
    const updateType = r.u8() === 0 ? "initial" : "update";
    const ip = new TextDecoder().decode(r.blob());
    skipSignatures(2);
    node = {
      type: "confirm",
      collateral,
      ip: ip || null,
      tier,
      updateType,
      signTime,
      benchmarkTime,
      pubkey: null,
      address: null,
    };
  } else {
    throw new RangeError(`unknown FluxNode transaction type ${type}`);
  }
  covered.push(r.bytes.subarray(from, r.at));

  const preimage = new Uint8Array(covered.reduce((total, part) => total + part.length, 0));
  let at = 0;
  for (const part of covered) {
    preimage.set(part, at);
    at += part.length;
  }
  return {
    txid: displayHash(doubleSha256(preimage)),
    version,
    coinbase: false,
    spends: [],
    outputs: [],
    ...NO_POOLS,
    node,
  };
}

function readTx(r: Reader): DecodedTx {
  const start = r.at;
  const header = r.u32();
  const overwintered = header >>> 31 === 1;
  const version = header & 0x7fffffff;
  const group = overwintered ? r.u32() : 0;
  const sapling = overwintered && group === SAPLING && version === 4;
  if (overwintered && !sapling && !(group === OVERWINTER && version === 3)) {
    throw new RangeError(`unknown transaction format ${version}`);
  }
  if (version === NODE_TX || version === NODE_TX_UPGRADED) return readNodeTx(r, start, version);

  const tx: DecodedTx = { txid: "", version, coinbase: false, spends: [], outputs: [], ...NO_POOLS, node: null };
  for (let inputs = r.size(); inputs > 0; inputs--) {
    const outpoint = r.outpoint();
    r.blob();
    r.u32();
    if (/^0{64}:/.test(outpoint)) tx.coinbase = true;
    else tx.spends.push(outpoint);
  }
  for (let outputs = r.size(); outputs > 0; outputs--) tx.outputs.push(readOutput(r));
  r.u32();
  if (overwintered) r.u32();
  if (sapling) {
    tx.saplingBalance = r.i64();
    tx.saplingSpends = r.size();
    r.take(tx.saplingSpends * SAPLING_SPEND_BYTES);
    tx.saplingOutputs = r.size();
    r.take(tx.saplingOutputs * SAPLING_OUTPUT_BYTES);
  }
  if (version >= 2) {
    tx.joinSplits = r.size();
    for (let i = 0; i < tx.joinSplits; i++) {
      tx.sproutIn += r.i64();
      tx.sproutOut += r.i64();
      r.take(JOINSPLIT_BYTES - 16 + (sapling ? GROTH_PROOF_BYTES : PHGR_PROOF_BYTES));
    }
    if (tx.joinSplits > 0) r.take(32 + 64);
  }
  if (tx.saplingSpends + tx.saplingOutputs > 0) r.take(64);
  tx.txid = displayHash(doubleSha256(r.bytes.subarray(start, r.at)));
  return tx;
}

/** Since BIP 34 the first push of the coinbase script is the block height. */
export function coinbaseHeight(script: Uint8Array): number | null {
  const op = script[0] ?? 0;
  if (op === 0) return 0;
  if (op >= 0x51 && op <= 0x60) return op - 0x50;
  if (op > 4 || script.length < op + 1) return null;
  let height = 0;
  for (let i = op; i >= 1; i--) height = height * 256 + script[i]!;
  return height;
}

/** Throws when the bytes are not a block, or do not match their own Merkle root. */
export function decodeBlock(hex: string): DecodedBlock {
  const bytes = hexToBytes(hex);
  const r = new Reader(bytes);
  const version = r.u32();
  const previousHash = displayHash(r.take(32));
  const root = displayHash(r.take(32));
  const saplingRoot = displayHash(r.take(32));
  const time = r.u32();
  const bits = r.u32().toString(16).padStart(8, "0");
  const pon = version >= PON_VERSION;
  let producer: string | null = null;
  let signature: string | null = null;
  let hashed: number;
  if (pon) {
    producer = r.outpoint();
    hashed = r.at;
    signature = bytesToHex(r.blob());
  } else {
    r.take(32);
    r.blob();
    hashed = r.at;
  }
  const headerEnd = r.at;

  const count = r.size();
  // The coinbase is the first transaction: version (and group), one input, its outpoint, then the script.
  const script = new Reader(bytes);
  script.at = r.at;
  if (script.u32() >>> 31) script.u32();
  script.size();
  script.take(36);
  const height = coinbaseHeight(script.blob());
  if (height === null) throw new RangeError("the coinbase does not state the block height");

  const txs: DecodedTx[] = [];
  for (let i = 0; i < count; i++) txs.push(readTx(r));
  if (r.at !== bytes.length) throw new RangeError("there are bytes after the last transaction");
  if (merkleRoot(txs.map((tx) => tx.txid)) !== root) throw new RangeError("transactions do not match the Merkle root");

  return {
    hash: displayHash(doubleSha256(bytes.subarray(0, hashed))),
    height,
    version,
    pon,
    previousHash,
    merkleRoot: root,
    saplingRoot,
    time,
    bits,
    size: bytes.length,
    header: hex.slice(0, headerEnd * 2),
    producer,
    signature,
    txs,
  };
}
