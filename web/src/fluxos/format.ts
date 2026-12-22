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
