/** The FluxOS gateway (api.runonflux.io): daemon calls behind a {status, data} envelope. */
import { type NodeEntry, SourceError } from "@/data/contract";
import type { HttpAnswer } from "../../net/http";
import { parseJson } from "../../net/http";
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

export interface WinnerRow {
  /** "COutPoint(<txid>, <n>)" */
  collateral: string;
  ip: string;
  tier: string;
  payment_address: string;
}

export function parseOutpoint(text: string): string | null {
  const match = /^COutPoint\(([0-9a-f]+), (\d+)\)$/.exec(text);
  return match ? `${match[1]}:${match[2]}` : null;
}
