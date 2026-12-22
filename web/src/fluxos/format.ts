import { BLOCK_SECONDS } from "@/chain/protocol";
import { formatCount } from "@/chain/units";

/** "185 TB", "3.23 PB": capacities arrive in gigabytes. */
export function bytes(gb: number): string {
  if (gb >= 1_000_000) return `${(gb / 1_000_000).toFixed(2)} PB`;
  if (gb >= 1_000) return `${(gb / 1_000).toFixed(gb >= 100_000 ? 0 : 1)} TB`;
  return `${Math.round(gb)} GB`;
}

/** Megabits per second, shown as Mbit/s, Gbit/s or Tbit/s. */
export function bandwidth(mbps: number): string {
  if (mbps >= 1_000_000) return `${(mbps / 1_000_000).toFixed(2)} Tbit/s`;
  if (mbps >= 1_000) return `${(mbps / 1_000).toFixed(mbps >= 100_000 ? 0 : 1)} Gbit/s`;
  return `${formatCount(Math.round(mbps))} Mbit/s`;
}

/** An app's memory, which FluxOS counts in megabytes: "500 MB", "1.5 GB". */
export const memory = (mb: number): string =>
  mb >= 1000 ? `${Number((mb / 1000).toFixed(1))} GB` : `${Math.round(mb)} MB`;

export const cores = (n: number): string => `${Number(n.toFixed(1))} ${n === 1 ? "core" : "cores"}`;

/** How long until a block `blocks` ahead, in the largest unit that says something. */
export function timeLeft(blocks: number): string {
  if (blocks <= 0) return "expired";
  const hours = (blocks * BLOCK_SECONDS) / 3600;
  if (hours < 1) return "under an hour";
  if (hours < 48) return `${Math.floor(hours)} h`;
  const days = hours / 24;
  if (days < 90) return `${Math.floor(days)} days`;
  return `${Math.floor(days / 30.44)} months`;
}
