/** Flux address checks. Transparent addresses are base58check: t1 (key hash) and t3 (script hash). */
import { sha256 } from "@noble/hashes/sha2.js";

const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const P2PKH = [0x1c, 0xb8] as const;
const P2SH = [0x1c, 0xbd] as const;

/** Bitcoin's base58, which Flux, Tron and Solana addresses use. */
export function base58Decode(text: string): Uint8Array | null {
  const bytes: number[] = [];
  for (const char of text) {
    let carry = ALPHABET.indexOf(char);
    if (carry < 0) return null;
    for (let i = 0; i < bytes.length; i++) {
      carry += bytes[i]! * 58;
      bytes[i] = carry & 0xff;
      carry >>= 8;
    }
    while (carry > 0) {
      bytes.push(carry & 0xff);
      carry >>= 8;
    }
  }
  for (const char of text) {
    if (char !== "1") break;
    bytes.push(0);
  }
  return Uint8Array.from(bytes.reverse());
}

export type TransparentKind = "p2pkh" | "p2sh";

/** The kind of a transparent address with a correct checksum, or null. */
export function transparentKind(address: string): TransparentKind | null {
  if (!/^t[13][1-9A-HJ-NP-Za-km-z]{33}$/.test(address)) return null;
  const bytes = base58Decode(address);
  if (bytes?.length !== 26) return null;
  const payload = bytes.subarray(0, 22);
  const checksum = sha256(sha256(payload));
  for (let i = 0; i < 4; i++) if (checksum[i] !== bytes[22 + i]) return null;
  if (bytes[0] === P2PKH[0] && bytes[1] === P2PKH[1]) return "p2pkh";
  if (bytes[0] === P2SH[0] && bytes[1] === P2SH[1]) return "p2sh";
  return null;
}

export function isShieldedAddress(text: string): boolean {
  return /^zs1[02-9ac-hj-np-z]{75}$/.test(text) || /^zc[1-9A-HJ-NP-Za-km-z]{93}$/.test(text);
}
