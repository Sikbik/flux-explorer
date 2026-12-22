/** A hexagon whose outline fills with the share of a resource that apps have reserved. */
import { type ReactNode, useId } from "react";
import { formatPercent } from "@/chain/units";
import s from "./cloud.module.css";

const HEX = "M50 4 L89.8 27 L89.8 73 L50 96 L10.2 73 L10.2 27 Z";

export function HexGauge({
  fraction,
  color,
  label,
  children,
}: {
  fraction: number;
  color: string;
  label: string;
  children: ReactNode;
}) {
  const gradient = useId();
  const clamped = Math.max(0, Math.min(1, fraction));
  return (
    <figure className={s.gauge}>
      <div className={s.gaugeFrame}>
        <svg viewBox="0 0 100 100" role="img" aria-label={`${label}: ${formatPercent(clamped)} reserved by apps`}>
          <defs>
            <radialGradient id={gradient}>
              <stop offset="0" stopColor={color} stopOpacity="0.2" />
              <stop offset="1" stopColor={color} stopOpacity="0" />
            </radialGradient>
          </defs>
          <path d={HEX} fill={`url(#${gradient})`} stroke="var(--line-2)" strokeWidth="3" />
          <path
            className={s.gaugeFill}
            style={{ color }}
            d={HEX}
            fill="none"
            stroke={color}
            strokeWidth="3.5"
            strokeLinejoin="round"
            strokeLinecap="round"
            pathLength={1}
            strokeDasharray={`${clamped} 1`}
          />
        </svg>
        <div className={s.gaugeCenter}>
          <span className={s.gaugeValue}>{formatPercent(clamped, 0)}</span>
          <span className={s.gaugeWord}>reserved</span>
        </div>
      </div>
      <figcaption>{children}</figcaption>
    </figure>
  );
}
