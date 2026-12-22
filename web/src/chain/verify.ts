/**
 * Checks a block in the browser, so a reader does not have to take the explorer's word for it:
 * the header hashes to the block ID, the transaction list matches the Merkle root, and for a
 * proof-of-node block the producer signed the ID with the key in the registry.
 *
 * This is not consensus validation. Whether the producer was eligible for the slot, and whether
 * every transaction is valid, is checked by the node that serves the data.
 */
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, concatBytes, hexToBytes } from "@noble/hashes/utils.js";

export interface PonHeader {
  version: number;
  previousHash: string;
  merkleRoot: string;
  saplingRoot: string;
  time: number;
  bits: string;
  collateralTxid: string;
  collateralIndex: number;
  signature: string;
  /** the bytes the block ID commits to: everything before the signature */
  unsigned: Uint8Array;
}

const PON_VERSION = 100;
const PON_UNSIGNED_BYTES = 144;

const reversedHex = (bytes: Uint8Array) => bytesToHex(Uint8Array.from(bytes).reverse());
const doubleSha256 = (bytes: Uint8Array) => sha256(sha256(bytes));
const sameBytes = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((v, i) => v === b[i]);

export function parsePonHeader(hex: string): PonHeader | null {
  let bytes: Uint8Array;
  try {
    bytes = hexToBytes(hex);
  } catch {
    return null;
  }
  if (bytes.length < PON_UNSIGNED_BYTES + 1) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const version = view.getInt32(0, true);
  if (version < PON_VERSION) return null;
  const signatureLength = bytes[PON_UNSIGNED_BYTES]!;
  if (signatureLength > 0xfc || bytes.length !== PON_UNSIGNED_BYTES + 1 + signatureLength) return null;
  return {
    version,
    previousHash: reversedHex(bytes.subarray(4, 36)),
    merkleRoot: reversedHex(bytes.subarray(36, 68)),
    saplingRoot: reversedHex(bytes.subarray(68, 100)),
    time: view.getUint32(100, true),
    bits: view.getUint32(104, true).toString(16).padStart(8, "0"),
    collateralTxid: reversedHex(bytes.subarray(108, 140)),
    collateralIndex: view.getUint32(140, true),
    signature: bytesToHex(bytes.subarray(PON_UNSIGNED_BYTES + 1)),
    unsigned: bytes.subarray(0, PON_UNSIGNED_BYTES),
  };
}

export function blockHash(header: PonHeader): string {
  return reversedHex(doubleSha256(header.unsigned));
}

/**
 * Bitcoin-style Merkle root over display-order transaction IDs. Null for an empty list, and for one
 * where two entries paired at some level are equal: a list padded with repeats can otherwise hash to the
 * same root as the real one (CVE-2012-2459).
 */
export function merkleRoot(txids: readonly string[]): string | null {
  if (txids.length === 0) return null;
  let layer: Uint8Array[] = txids.map((id) => hexToBytes(id).reverse());
  while (layer.length > 1) {
    const next: Uint8Array[] = [];
    for (let i = 0; i < layer.length; i += 2) {
      const right = layer[i + 1];
      if (right && sameBytes(layer[i]!, right)) return null;
      next.push(doubleSha256(concatBytes(layer[i]!, right ?? layer[i]!)));
    }
    layer = next;
  }
  return reversedHex(layer[0]!);
}

export function verifySignature(header: PonHeader, publicKeyHex: string): boolean {
  try {
    const digest = doubleSha256(header.unsigned);
    return secp256k1.verify(hexToBytes(header.signature), digest, hexToBytes(publicKeyHex), {
      prehash: false,
      format: "der",
      lowS: false,
    });
  } catch {
    return false;
  }
}

export interface Check {
  id: "hash" | "merkle" | "signature";
  label: string;
  /** null: could not be checked */
  passed: boolean | null;
  detail: string;
}

export interface VerifyInput {
  hash: string;
  header: string | null;
  merkleRoot: string;
  txids: readonly string[];
  /** "txid:vout"; the txid may be shortened, as the C++ RPC prints it */
  producerCollateral: string | null;
  producerPubKey: string | null;
  /**
   * The key may not be the one in use at this block: the node left the registry and started again since,
   * or nothing shows that it did not. A mismatch then proves nothing.
   */
  keyMayHaveChanged?: boolean;
}

export function verifyBlock(input: VerifyInput): Check[] {
  const header = input.header ? parsePonHeader(input.header) : null;
  const root = merkleRoot(input.txids);

  const hashCheck: Check = header
    ? {
        id: "hash",
        label: "Header hashes to the block ID",
        passed: blockHash(header) === input.hash,
        detail: "Double SHA-256 of the 144 header bytes before the signature.",
      }
    : {
        id: "hash",
        label: "Header hashes to the block ID",
        passed: null,
        detail: input.header
          ? "Only proof-of-node headers can be checked here."
          : "This data source does not provide the raw header.",
      };

  const count = input.txids.length;
  const merkleCheck: Check = {
    id: "merkle",
    label: "Transactions match the Merkle root",
    passed: count === 0 ? null : root === input.merkleRoot && (!header || header.merkleRoot === root),
    detail:
      count > 0 && root === null
        ? "The list repeats a transaction, so it is not the block's."
        : `Merkle root recomputed from ${count} transaction ${count === 1 ? "ID" : "IDs"}.`,
  };

  let signed: boolean | null = null;
  let why = "Needs the raw header and the producer's public key.";
  if (header && input.producerPubKey) {
    const [txid, vout] = (input.producerCollateral ?? "").split(":");
    const matches =
      !txid || (header.collateralTxid.startsWith(txid) && (!vout || Number(vout) === header.collateralIndex));
    signed = matches && verifySignature(header, input.producerPubKey);
    why = "secp256k1 signature of the block ID by the producer's registered key.";
    if (matches && signed === false && input.keyMayHaveChanged) {
      signed = null;
      why = "The node has registered again since this block, so the key it signed with is no longer listed.";
    }
  }

  return [
    hashCheck,
    merkleCheck,
    { id: "signature", label: "Signed by the producing node", passed: signed, detail: why },
  ];
}
