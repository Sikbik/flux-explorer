/** Works out what a search string refers to, before asking any source about it. */
import { isShieldedAddress, transparentKind } from "@/chain/address";

export type Query =
  | { type: "empty" }
  | { type: "height"; height: number }
  | { type: "hash"; hash: string }
  | { type: "address"; address: string }
  | { type: "shielded"; address: string }
  | { type: "outpoint"; txid: string; vout: number }
  | { type: "ip"; ip: string }
  | { type: "text"; text: string };

const HEX64 = /^[0-9a-f]{64}$/i;
const IPV4 = /^(\d{1,3}\.){3}\d{1,3}(:\d{1,5})?$/;

export function classify(input: string): Query {
  const text = input.trim();
  if (!text) return { type: "empty" };
  const height = text.replace(/^#/, "").replace(/[,_\s]/g, "");
  if (/^\d{1,9}$/.test(height)) return { type: "height", height: Number(height) };
  if (HEX64.test(text)) return { type: "hash", hash: text.toLowerCase() };
  const outpoint = /^(?:COutPoint\()?([0-9a-f]{64})\s*[:,-]\s*(\d{1,4})\)?$/i.exec(text);
  if (outpoint) return { type: "outpoint", txid: outpoint[1]!.toLowerCase(), vout: Number(outpoint[2]) };
  if (transparentKind(text)) return { type: "address", address: text };
  if (isShieldedAddress(text)) return { type: "shielded", address: text };
  if (
    IPV4.test(text) &&
    text
      .split(":")[0]!
      .split(".")
      .every((part) => Number(part) <= 255)
  ) {
    return { type: "ip", ip: text };
  }
  return { type: "text", text };
}
