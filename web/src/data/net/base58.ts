/** Writes transparent Flux addresses: base58check of a two byte prefix and a 20 byte hash. */
import { sha256 } from "@noble/hashes/sha2.js";

const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

const PREFIX = { p2pkh: [0x1c, 0xb8], p2sh: [0x1c, 0xbd] } as const;

export function encodeAddress(kind: keyof typeof PREFIX, hash160: Uint8Array): string {
  const bytes = new Uint8Array(26);
  bytes.set(PREFIX[kind]);
  bytes.set(hash160, 2);
  bytes.set(sha256(sha256(bytes.subarray(0, 22))).subarray(0, 4), 22);

  // The first byte is never zero, so there are no leading "1" characters to add.
  const digits: number[] = [];
  for (const byte of bytes) {
    let carry = byte;
    for (let i = 0; i < digits.length; i++) {
      carry += digits[i]! << 8;
      digits[i] = carry % 58;
      carry = (carry / 58) | 0;
    }
    while (carry > 0) {
      digits.push(carry % 58);
      carry = (carry / 58) | 0;
    }
  }
  let address = "";
  for (let i = digits.length - 1; i >= 0; i--) address += ALPHABET[digits[i]!];
  return address;
}

/** The 20 byte hash inside an address, or null when it is not a base58 string of the right length. */
export function decodeAddress(address: string): Uint8Array | null {
  let value = 0n;
  for (const char of address) {
    const digit = ALPHABET.indexOf(char);
    if (digit < 0) return null;
    value = value * 58n + BigInt(digit);
  }
  const hex = value.toString(16).padStart(52, "0");
  if (hex.length !== 52) return null;
  return Uint8Array.from({ length: 20 }, (_, i) => Number.parseInt(hex.slice(4 + i * 2, 6 + i * 2), 16));
}
