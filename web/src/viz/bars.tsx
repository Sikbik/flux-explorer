import type { CSSProperties, ReactNode } from "react";
import { formatCount } from "@/chain/units";
import type { KindCounts, TxKind } from "@/data/contract";
import { cx, KIND_COLOR, KIND_LABEL } from "@/ui/primitives";
import s from "./charts.module.css";

export function RankedBars({
  rows,
  format = formatCount,
  color,
}: {
  rows: { key: string; name: ReactNode; value: number; color?: string; detail?: ReactNode }[];
  format?: (value: number) => string;
  color?: string;
}) {
  const top = Math.max(1, ...rows.map((r) => r.value));
  return (
    <ul className={s.ranked}>
      {rows.map((row) => (
        <li key={row.key} className={s.rankedRow}>
          <span className={s.rankedName}>{row.name}</span>
          <span className={s.rankedValue}>
            {format(row.value)}
            {row.detail}
          </span>
          <span className={s.rankedTrack}>
            <span
              className={s.rankedFill}
              style={{ display: "block", width: `${(row.value / top) * 100}%`, background: row.color ?? color }}
            />
          </span>
        </li>
      ))}
    </ul>
  );
}

export interface Part {
  key: string;
  label: string;
  value: number;
  color: string;
  /** printed inside the tall variant when it fits */
  text?: string;
}

/** Fills too deep for dark labels, which get white ones instead. */
const DEEP_FILLS = ["nimbus", "--seq-1)", "--seq-2)", "--seq-3)", "--viz-other)"];
const labelInk = (fill: string) => (DEEP_FILLS.some((deep) => fill.includes(deep)) ? "#fff" : undefined);

/** One whole split into parts. The tall variant prints its amounts inside the blocks. */
export function SegmentBar({
  parts,
  tall,
  thin,
  label,
}: {
  parts: Part[];
  tall?: boolean;
  thin?: boolean;
  label: string;
}) {
  const shown = parts.filter((p) => p.value > 0);
  const total = shown.reduce((a, p) => a + p.value, 0);
  const describe = shown.map((p) => `${p.label} ${p.text ?? formatCount(p.value)}`).join(", ");
  return (
    <div
      className={cx(s.composition, tall && s.tall, thin && s.thin)}
      role="img"
      aria-label={`${label}: ${describe || "nothing"}`}
    >
      {shown.map((p) => (
        <span
          key={p.key}
          className={s.segment}
          title={`${p.label}: ${p.text ?? formatCount(p.value)} (${((p.value / total) * 100).toFixed(1)}%)`}
          style={{ flexGrow: p.value, flexBasis: 0, background: p.color, color: labelInk(p.color) } as CSSProperties}
        >
          {tall && p.text && <span className={s.segmentLabel}>{p.text}</span>}
        </span>
      ))}
    </div>
  );
}

/** Kinds in the order they stack. Coinbase is left out: every block has exactly one. */
export const COMPOSITION_KINDS: TxKind[] = ["transfer", "app", "confirm", "start", "shielded"];

/** `quiet` greys the confirmations, which fill most of every block, so the rest stands out. */
export function KindBar({
  kinds,
  tall,
  thin,
  quiet,
}: {
  kinds: KindCounts;
  tall?: boolean;
  thin?: boolean;
  quiet?: boolean;
}) {
  return (
    <SegmentBar
      label="Transactions by kind"
      tall={tall}
      thin={thin}
      parts={COMPOSITION_KINDS.map((kind) => ({
        key: kind,
        label: KIND_LABEL[kind],
        value: kinds[kind],
        color: quiet && kind === "confirm" ? "var(--surface-4)" : KIND_COLOR[kind],
        text: tall ? formatCount(kinds[kind]) : undefined,
      }))}
    />
  );
}
