/** Where a transaction's value came from and where it went, as proportional streams. */
import { Link } from "@tanstack/react-router";
import { DEV_FUND_ADDRESS, isAppPaymentAddress, PON_HEIGHT, subsidyAt } from "@/chain/protocol";
import { fluxNumber, formatFlux, zat } from "@/chain/units";
import type { Transaction } from "@/data/contract";
import { Amount, shorten } from "@/ui/primitives";
import s from "./tx.module.css";

const ROW = 56;
const LIMIT = 12;

export interface Leg {
  key: string;
  label: string;
  address: string | null;
  value: bigint;
  color: string;
  note?: string;
  dim?: boolean;
}

/** Splits a transaction into its sources and destinations, including shielded pools and the fee. */
export function legs(tx: Transaction): { from: Leg[]; to: Leg[] } {
  const from: Leg[] = [];
  const to: Leg[] = [];
  const spenders = new Set(tx.inputs.map((i) => i.address).filter(Boolean));
  const shielded = tx.shielded;
  const height = tx.block?.height ?? 0;

  for (const [i, input] of tx.inputs.entries()) {
    if (input.coinbase !== undefined) continue;
    from.push({
      key: `in-${i}`,
      label: input.address ? shorten(input.address, 9, 6) : "Unknown address",
      address: input.address,
      value: input.value ? zat(input.value) : 0n,
      color: "var(--viz-1)",
      note: input.value === null ? "amount unknown" : undefined,
    });
  }

  const outTotal = tx.outputs.reduce((a, o) => a + zat(o.value), 0n);
  if (tx.inputs.some((i) => i.coinbase !== undefined)) {
    // Under proof of node the new coins follow from the height; the rest of the coinbase is fees.
    // Mined blocks do not say how the two split.
    const subsidy = height ? subsidyAt(height) : null;
    const fees = subsidy !== null && outTotal > subsidy ? outTotal - subsidy : 0n;
    const label = subsidy === null ? "New coins and fees" : "New coins";
    from.push({ key: "minted", label, address: null, value: outTotal - fees, color: "var(--hot)" });
    if (fees > 0n) {
      from.push({ key: "fees", label: "Fees from this block", address: null, value: fees, color: "var(--viz-4)" });
    }
  }

  const sapling = shielded ? zat(shielded.saplingBalance) : 0n;
  const sprout = shielded ? zat(shielded.sproutOut) - zat(shielded.sproutIn) : 0n;
  if (sapling > 0n)
    from.push({
      key: "sapling-out",
      label: "Sapling pool",
      address: null,
      value: sapling,
      color: "var(--viz-5)",
      note: "shielded",
    });
  if (sprout > 0n)
    from.push({
      key: "sprout-out",
      label: "Sprout pool",
      address: null,
      value: sprout,
      color: "var(--viz-5)",
      note: "shielded",
    });

  for (const output of tx.outputs) {
    if (output.type === "opreturn") continue;
    const value = zat(output.value);
    const change = output.address !== null && spenders.has(output.address);
    const note =
      output.address === DEV_FUND_ADDRESS
        ? "dev fund"
        : output.address && isAppPaymentAddress(output.address, height || Number.MAX_SAFE_INTEGER)
          ? "app payment"
          : change
            ? "back to sender"
            : undefined;
    to.push({
      key: `out-${output.n}`,
      label: output.address ? shorten(output.address, 9, 6) : "Nonstandard script",
      address: output.address,
      value,
      color: change ? "var(--viz-other)" : note === "app payment" ? "var(--viz-2)" : "var(--viz-3)",
      note,
      dim: change,
    });
  }

  if (sapling < 0n)
    to.push({
      key: "sapling-in",
      label: "Sapling pool",
      address: null,
      value: -sapling,
      color: "var(--viz-5)",
      note: "shielded",
    });
  if (sprout < 0n)
    to.push({
      key: "sprout-in",
      label: "Sprout pool",
      address: null,
      value: -sprout,
      color: "var(--viz-5)",
      note: "shielded",
    });
  const fee = tx.fee ? zat(tx.fee) : 0n;
  if (fee > 0n && !tx.inputs.some((i) => i.coinbase !== undefined)) {
    to.push({
      key: "fee",
      label: "Fee",
      address: null,
      value: fee,
      color: "var(--viz-4)",
      note: tx.block && tx.block.height < PON_HEIGHT ? "to the miner" : "to the block's dev fund output",
    });
  }
  return { from, to };
}

function fold(list: Leg[]): Leg[] {
  if (list.length <= LIMIT) return list;
  const rest = list.slice(LIMIT - 1);
  return [
    ...list.slice(0, LIMIT - 1),
    {
      key: "rest",
      label: `${rest.length} more`,
      address: null,
      value: rest.reduce((a, l) => a + l.value, 0n),
      color: "var(--viz-other)",
    },
  ];
}

function LegList({ items, align }: { items: Leg[]; align: "left" | "right" }) {
  return (
    <ul className={align === "left" ? s.legsLeft : s.legsRight}>
      {items.map((leg) => (
        <li key={leg.key} style={{ height: ROW }} className={leg.dim ? s.dim : undefined}>
          <span className={s.legTop}>
            <span className={s.legDot} style={{ background: leg.color }} />
            {leg.address ? (
              <Link to="/address/$address" params={{ address: leg.address }} className="mono" title={leg.address}>
                {leg.label}
              </Link>
            ) : (
              <span>{leg.label}</span>
            )}
            {leg.note && <span className={s.legNote}>{leg.note}</span>}
          </span>
          <span className={s.legValue}>
            <Amount exact value={leg.value} />
          </span>
        </li>
      ))}
    </ul>
  );
}

function Streams({
  items,
  side,
  height,
  widest,
  total,
}: {
  items: Leg[];
  side: "in" | "out";
  height: number;
  widest: number;
  total: bigint;
}) {
  const listHeight = items.length * ROW;
  const offset = (height - listHeight) / 2;
  const widthOf = (v: bigint) => 1.5 + (fluxNumber(v) / widest) * 18;
  const stack = items.reduce((a, l) => a + widthOf(l.value), 0);
  let cursor = (height - stack) / 2;
  return (
    <svg
      className={s.curves}
      viewBox={`0 0 100 ${height}`}
      preserveAspectRatio="none"
      style={{ height }}
      aria-hidden="true"
    >
      {items.map((leg, i) => {
        const w = widthOf(leg.value);
        const center = cursor + w / 2;
        cursor += w;
        const y = offset + i * ROW + ROW / 2;
        const d =
          side === "in" ? `M0,${y} C55,${y} 45,${center} 100,${center}` : `M0,${center} C55,${center} 45,${y} 100,${y}`;
        const share = total > 0n ? Number((leg.value * 1000n) / total) / 10 : 0;
        return (
          <g key={leg.key} className={leg.dim ? s.dim : undefined}>
            <path d={d} className={s.ribbon} style={{ stroke: leg.color, strokeWidth: w }}>
              <title>{`${leg.label}: ${formatFlux(leg.value)} FLUX (${share}%)`}</title>
            </path>
            <path d={d} className={s.spark} style={{ stroke: leg.color, animationDelay: `${i * -0.27}s` }} />
          </g>
        );
      })}
    </svg>
  );
}

export function Flow({ tx }: { tx: Transaction }) {
  const all = legs(tx);
  const from = fold(all.from);
  const to = fold(all.to);
  if (from.length === 0 && to.length === 0) return null;
  const rows = Math.max(from.length, to.length, 1);
  const height = rows * ROW;
  const widest = Math.max(1e-8, ...[...from, ...to].map((l) => fluxNumber(l.value)));
  const total = to.reduce((a, l) => a + l.value, 0n);

  return (
    <div className={s.flow}>
      <div className={s.column} style={{ justifyContent: "center" }}>
        <LegList items={from} align="left" />
      </div>
      <Streams items={from} side="in" height={height} widest={widest} total={from.reduce((a, l) => a + l.value, 0n)} />
      <div className={s.core} style={{ height: Math.max(40, Math.min(height, 140)) }} aria-hidden="true" />
      <Streams items={to} side="out" height={height} widest={widest} total={total} />
      <div className={s.column} style={{ justifyContent: "center" }}>
        <LegList items={to} align="right" />
      </div>
    </div>
  );
}
