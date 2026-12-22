/** Checks and reads what people type, the same way in every source that answers by itself. */
import { isShieldedAddress, transparentKind } from "@/chain/address";
import { type Hash, type Height, type NodeEntry, type SearchHit, SourceError } from "@/data/contract";

export function requireAddress(address: string): void {
  if (transparentKind(address)) return;
  if (isShieldedAddress(address)) {
    throw new SourceError("unsupported", "Shielded addresses are private: their balance and history are not on chain.");
  }
  throw new SourceError("invalid", "This is not a Flux address.");
}

/** What a search text refers to. */
export type SearchQuery =
  | { type: "height"; height: Height }
  | { type: "address"; address: string }
  | { type: "id"; id: Hash }
  /** the beginning of an outpoint, or an IP address with or without port */
  | { type: "node"; needle: string }
  | { type: "nothing" };

export function readQuery(query: string): SearchQuery {
  const text = query.trim();
  const height = text.replace(/^#/, "").replace(/[,_\s]/g, "");
  if (/^\d{1,9}$/.test(height)) return { type: "height", height: Number(height) };
  if (transparentKind(text)) return { type: "address", address: text };
  if (text.length < 3) return { type: "nothing" };
  const outpoint = /^(?:COutPoint\()?([0-9a-f]{64})\s*[:,-]\s*(\d{1,4})\)?$/i.exec(text);
  const needle = outpoint ? `${outpoint[1]!.toLowerCase()}:${outpoint[2]}` : text.toLowerCase();
  if (/^[0-9a-f]{64}$/.test(needle)) return { type: "id", id: needle };
  return /^[0-9a-f:.]+$/.test(needle) ? { type: "node", needle } : { type: "nothing" };
}

const MAX_HITS = 10;

/** Nodes at an IP address (all of them when there is no port), or whose IP or outpoint begins with the text. */
export function findNodes(nodes: readonly NodeEntry[], needle: string): SearchHit[] {
  const hits = (matches: (node: NodeEntry) => boolean) =>
    nodes
      .filter(matches)
      .slice(0, MAX_HITS)
      .map((node): SearchHit => ({ type: "node", id: node.collateral }));
  if (!needle.includes(".")) return hits((node) => node.collateral.startsWith(needle));
  const exact = hits(({ ip }) => ip === needle || ip.startsWith(`${needle}:`));
  return exact.length > 0 ? exact : hits(({ ip }) => ip.startsWith(needle));
}

/** The page size to use for what was asked. */
export const pageSize = (limit: number | undefined, usual: number, most: number): number =>
  Math.min(most, Math.max(1, Math.floor(limit ?? usual)));
