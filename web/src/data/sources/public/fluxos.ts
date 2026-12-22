/** The FluxOS gateway (api.runonflux.io): daemon calls behind a {status, data} envelope. */
import { type Hash, type Height, type NodeEntry, SourceError } from "@/data/contract";
import { type HttpAnswer, type HttpRequest, parseJson } from "../../net/http";
import { pause } from "../../net/time";
import { zatString } from "./amounts";
import { tierFromName } from "./insight";

/** Daemon error codes that mean "there is no such thing". */
const NOT_FOUND = new Set([-5, -8]);

/** Errors arrive with HTTP 200, so the envelope is what counts. */
export function unwrap<T>(answer: Pick<HttpAnswer, "body">, host: string): T {
  const body = parseJson(answer.body, host) as { status?: string; data?: unknown } | null;
  if (body?.status === "success") return body.data as T;
  const error = body?.data as { code?: number; message?: string } | undefined;
  if (error?.code !== undefined && NOT_FOUND.has(error.code)) {
    throw new SourceError("notFound", error.message ?? "Not found.");
  }
  throw new SourceError("unavailable", `${host} answered with an error${error?.message ? `: ${error.message}` : "."}`);
}

/** One output to an address, or one input from it (getaddressdeltas). */
export interface AddressChange {
  txid: Hash;
  height: Height;
  /** the transaction's place in its block; the first one, 0, pays the block reward */
  blockindex: number;
  satoshis: number;
}

/**
 * What changed for an address in a range of blocks. The gateway can hear of a block a moment after the explorer,
 * and refuses a range that ends above its tip.
 */
export async function changesIn(
  gateway: (path: string, request?: HttpRequest) => Promise<AddressChange[]>,
  address: string,
  [from, to]: readonly [Height, Height],
  request: HttpRequest = {},
): Promise<AddressChange[]> {
  if (from > to) return [];
  for (let attempt = 1; ; attempt++) {
    try {
      return await gateway(`/getaddressdeltas/${address}/${from}/${to}`, request);
    } catch (error) {
      if (!(error instanceof SourceError) || error.kind !== "notFound") throw error;
      if (attempt === 4) throw new SourceError("unavailable", `The gateway does not have block ${to} yet.`);
      await pause(attempt * 1_000, request.signal);
    }
  }
}

export interface NodeRow {
  txhash: string;
  outidx: string | number;
  ip: string;
  tier: string;
  payment_address: string;
  pubkey: string;
  amount: string | number;
  added_height: number;
  confirmed_height: number;
  last_confirmed_height: number;
  last_paid_height: number;
  rank: number;
}

export function mapNode(row: NodeRow): NodeEntry | null {
  const tier = tierFromName(row.tier);
  if (!tier || !row.txhash) return null;
  return {
    collateral: `${row.txhash}:${row.outidx}`,
    tier,
    ip: row.ip ?? "",
    address: row.payment_address || null,
    pubkey: row.pubkey ?? "",
    amount: zatString(row.amount),
    added: row.added_height,
    confirmed: row.confirmed_height,
    lastConfirmed: row.last_confirmed_height,
    lastPaid: row.last_paid_height,
    rank: row.rank,
  };
}

export interface ChainInfo {
  blocks: number;
  headers: number;
  valuePools: { id: string; chainValueZat: number }[];
}

export interface NodeCount {
  "cumulus-enabled": number;
  "nimbus-enabled": number;
  "stratus-enabled": number;
}
