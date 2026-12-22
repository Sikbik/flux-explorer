/** Zatoshi arithmetic and number formatting. Exact where it matters (BigInt), approximate only for charts. */

export const ZAT_PER_FLUX = 100_000_000n;

export function zat(value: string | number | bigint): bigint {
  if (typeof value === "bigint") return value;
  if (typeof value === "number") return BigInt(Math.round(value));
  return BigInt(value);
}

export function addZat(...values: (string | bigint)[]): bigint {
  let total = 0n;
  for (const value of values) total += zat(value);
  return total;
}

/** FLUX as a float, for chart geometry only. */
export function fluxNumber(value: string | bigint): number {
  const v = zat(value);
  return Number(v / ZAT_PER_FLUX) + Number(v % ZAT_PER_FLUX) / 1e8;
}

/** Parses a decimal FLUX amount such as "8.1" or 8.1 into zatoshis without float error. */
export function fluxToZat(flux: string | number): bigint {
  const text = typeof flux === "number" ? flux.toFixed(8) : flux.trim();
  const match = /^(-?)(\d+)(?:\.(\d*))?$/.exec(text);
  if (!match) throw new Error(`not a decimal amount: ${text}`);
  const [, sign, whole = "0", fraction = ""] = match;
  const value = BigInt(whole) * ZAT_PER_FLUX + BigInt(fraction.slice(0, 8).padEnd(8, "0"));
  return sign === "-" ? -value : value;
}

const integer = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
const compact = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 2 });
const compact1 = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });

export interface FluxFormat {
  /** show a plus sign on positive values */
  sign?: boolean;
  /** 1.23M instead of 1,234,567 (from 10,000 up) */
  compact?: boolean;
  /** most decimals to keep (default 8 below 1, otherwise 2) */
  decimals?: number;
}

/** "1,234.5", "0.00000001", "430.66M". Never rounds a non-zero amount to "0". */
export function formatFlux(value: string | bigint, options: FluxFormat = {}): string {
  const v = zat(value);
  const negative = v < 0n;
  const abs = negative ? -v : v;
  const prefix = negative ? "−" : options.sign && v > 0n ? "+" : "";

  if (options.compact && abs >= 10_000n * ZAT_PER_FLUX) {
    return prefix + compact.format(fluxNumber(abs));
  }

  const whole = abs / ZAT_PER_FLUX;
  const fraction = (abs % ZAT_PER_FLUX).toString().padStart(8, "0");
  let decimals = options.decimals ?? (whole === 0n ? 8 : 2);
  // A tiny non-zero amount must stay visible.
  if (abs > 0n && whole === 0n && !/[1-9]/.test(fraction.slice(0, decimals))) decimals = 8;
  const kept = fraction.slice(0, decimals).replace(/0+$/, "");
  return prefix + integer.format(whole) + (kept ? `.${kept}` : "");
}

export function formatCount(value: number | bigint): string {
  return integer.format(value);
}

export function formatCompact(value: number): string {
  return compact1.format(value);
}

export function formatPercent(fraction: number, decimals = 1): string {
  if (!Number.isFinite(fraction)) return "–";
  const percent = fraction * 100;
  if (percent > 0 && percent < 10 ** -decimals) return `<${(10 ** -decimals).toFixed(decimals)}%`;
  return `${percent.toFixed(decimals)}%`;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${integer.format(bytes)} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(bytes < 10_240 ? 1 : 0)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
}
