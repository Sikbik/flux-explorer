/**
 * What a word typed into the search may mean beyond a block, a transaction or an address: a page, a tier, a
 * country or host of FluxNodes, an address known by name, or one that nodes are paid to.
 */
import { APP_PAYMENT_ADDRESSES, DEV_FUND_ADDRESS, FUNDING_ADDRESSES, TIER_INFO } from "@/chain/protocol";
import type { NodeEntry, Tier } from "@/data/contract";
import type { NodeLocation } from "@/data/geo";
import { addressLabel } from "./labels";

export const PAGES = [
  { to: "/blocks", label: "Blocks", words: ["blocks"] },
  { to: "/nodes", label: "FluxNodes", words: ["fluxnodes", "nodes", "queue"] },
  { to: "/cloud", label: "Flux Cloud", words: ["cloud", "capacity", "hardware"] },
  { to: "/apps", label: "Apps", words: ["apps", "applications"] },
  { to: "/constellation", label: "Constellation", words: ["constellation", "map"] },
  { to: "/rich-list", label: "Rich list", words: ["rich list", "richlist", "holders", "whales"] },
  { to: "/observatory", label: "Observatory", words: ["observatory", "charts", "statistics", "stats"] },
  { to: "/supply", label: "Supply", words: ["supply", "emission", "rewards", "earnings"] },
  { to: "/supply", label: "Price of FLUX", words: ["price", "market", "usd", "dollar"], hash: "price" },
] as const;

export type Page = (typeof PAGES)[number];

/** The latest of the app payment addresses, which FluxOS uses now. */
const APP_ADDRESS = APP_PAYMENT_ADDRESSES.at(-1)!.address;

/** Addresses worth offering by name. */
export const KNOWN = [DEV_FUND_ADDRESS, APP_ADDRESS, ...FUNDING_ADDRESSES.map((a) => a.address)];

export type Suggestion =
  | { type: "page"; page: Page }
  | { type: "known"; address: string; label: string }
  | { type: "tier"; tier: Tier; count: number }
  | { type: "country"; country: string; count: number }
  | { type: "host"; org: string; count: number }
  | { type: "payee"; address: string; count: number };

/** Whether what was typed begins a text, or any word in it. */
const begins = (text: string, needle: string): boolean =>
  ` ${text.toLowerCase().replace(/[,.]/g, " ")}`.includes(` ${needle}`);

/** How many of the nodes share each value, the most first. */
function counts(nodes: readonly NodeEntry[], value: (node: NodeEntry) => string | null | undefined) {
  const found = new Map<string, number>();
  for (const node of nodes) {
    const key = value(node);
    if (key) found.set(key, (found.get(key) ?? 0) + 1);
  }
  return [...found].sort((a, b) => b[1] - a[1]);
}

export function suggest(
  typed: string,
  nodes: readonly NodeEntry[],
  locate: (node: NodeEntry) => NodeLocation | undefined,
): Suggestion[] {
  const needle = typed.trim().toLowerCase();
  if (needle.length < 2) return [];
  const found: Suggestion[] = PAGES.filter((page) => page.words.some((word) => word.startsWith(needle))).map(
    (page) => ({ type: "page", page }),
  );
  if (needle.length < 3) return found;

  for (const address of KNOWN) {
    const label = addressLabel(address) ?? address;
    if (begins(label, needle) || address.toLowerCase().startsWith(needle))
      found.push({ type: "known", address, label });
  }
  for (const info of Object.values(TIER_INFO)) {
    if (info.name.toLowerCase().startsWith(needle)) {
      found.push({ type: "tier", tier: info.id, count: nodes.filter((n) => n.tier === info.id).length });
    }
  }
  const countries = counts(nodes, (n) => locate(n)?.country).filter(([country]) => begins(country, needle));
  found.push(...countries.slice(0, 3).map(([country, count]) => ({ type: "country" as const, country, count })));
  const hosts = counts(nodes, (n) => locate(n)?.org).filter(([org]) => begins(org, needle));
  found.push(...hosts.slice(0, 3).map(([org, count]) => ({ type: "host" as const, org, count })));
  // An address is told by its start: t1 or t3 and a few more characters.
  if (/^t[13].{2,}/.test(needle)) {
    const payees = counts(nodes, (n) => n.address).filter(
      ([address]) => address.toLowerCase().startsWith(needle) && !KNOWN.includes(address),
    );
    found.push(...payees.slice(0, 4).map(([address, count]) => ({ type: "payee" as const, address, count })));
  }
  return found;
}
