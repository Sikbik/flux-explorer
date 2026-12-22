import { max } from "d3-array";
import { scaleBand, scaleLinear } from "d3-scale";
import { useRef, useState } from "react";
import { formatCompact } from "@/chain/units";
import { useElementSize } from "@/lib/hooks";
import { ChartFrame, Tooltip } from "./ChartFrame";
import s from "./charts.module.css";

export interface Series {
  name: string;
  color: string;
}

export interface ColumnDatum {
  key: string;
  /** shown in the tooltip */
  title: string;
  /** shown on the axis, when this column gets a tick */
  tick?: string;
  /** one value per series, stacked from the baseline up */
  values: number[];
  /** overrides the colour of a single-series column, e.g. a late block */
  color?: string;
}

/** The width of one character of an axis label: 10.5px mono with its letter spacing. */
const TICK_CHAR = 6.7;

export function ColumnsChart({
  data,
  series,
  height = 160,
  format = formatCompact,
  reference,
  onSelect,
  label,
  title,
  yTicks = 3,
}: {
  data: ColumnDatum[];
  series: Series[];
  height?: number;
  format?: (value: number) => string;
  reference?: { value: number; label: string };
  onSelect?: (key: string) => void;
  label: string;
  /** shown above, where nothing else says what this chart counts */
  title?: string;
  yTicks?: number;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const { width } = useElementSize(ref);
  const [hover, setHover] = useState<number | null>(null);

  const margin = { top: 8, right: 4, bottom: 18, left: 40 };
  const innerWidth = Math.max(0, width - margin.left - margin.right);
  const innerHeight = height - margin.top - margin.bottom;
  const totals = data.map((d) => d.values.reduce((a, b) => a + b, 0));
  const top = Math.max(max(totals) ?? 0, reference?.value ?? 0, 1);
  const y = scaleLinear().domain([0, top]).nice(yTicks).range([innerHeight, 0]);
  const x = scaleBand<number>()
    .domain(data.map((_, i) => i))
    .range([0, innerWidth])
    .paddingInner(data.length > 60 ? 0.12 : 0.28)
    .paddingOuter(0.05);
  const columnWidth = Math.min(24, x.bandwidth());
  const gap = columnWidth >= 4 ? 2 : 0;

  const hovered = hover !== null ? data[hover] : undefined;

  return (
    <ChartFrame
      title={title}
      label={label}
      legend={series}
      table={() => ({
        columns: ["", ...series.map((v) => v.name)],
        rows: [...data].reverse().map((d) => [d.title, ...d.values.map(format)]),
      })}
    >
      <div ref={ref} className={s.plot} style={{ height }}>
        {width > 0 && (
          <svg width={width} height={height} role="img" aria-label={label}>
            <g transform={`translate(${margin.left},${margin.top})`}>
              {y.ticks(yTicks).map((tick) => (
                <g key={tick} transform={`translate(0,${y(tick)})`}>
                  <line className={s.grid} x1={0} x2={innerWidth} />
                  <text className={s.tick} x={-8} dy="0.32em" textAnchor="end">
                    {format(tick)}
                  </text>
                </g>
              ))}
              {data.map((d, i) => {
                const left = (x(i) ?? 0) + (x.bandwidth() - columnWidth) / 2;
                let offset = 0;
                const segments = d.values.map((value, j) => ({ value, j })).filter((v) => v.value > 0);
                return (
                  <g key={d.key} className={hover !== null && hover !== i ? `${s.column} ${s.dimmed}` : s.column}>
                    <g className={s.grow} style={{ animationDelay: `${Math.min(i * 8, 320)}ms` }}>
                      {segments.map(({ value, j }, order) => {
                        const y0 = y(offset);
                        offset += value;
                        const y1 = y(offset);
                        const isTop = order === segments.length - 1;
                        const h = Math.max(1, y0 - y1 - (isTop || gap === 0 ? 0 : gap));
                        const r = isTop ? Math.min(4, columnWidth / 2, h) : 0;
                        const yTop = y0 - h;
                        return (
                          <path
                            key={series[j]!.name}
                            fill={series.length === 1 ? (d.color ?? series[j]!.color) : series[j]!.color}
                            d={`M${left},${y0}V${yTop + r}q0,${-r} ${r},${-r}h${columnWidth - 2 * r}q${r},0 ${r},${r}V${y0}z`}
                          />
                        );
                      })}
                    </g>
                  </g>
                );
              })}
              <line className={s.axis} x1={0} x2={innerWidth} y1={innerHeight} y2={innerHeight} />
              {reference && (
                <g transform={`translate(0,${y(reference.value)})`}>
                  <line className={s.reference} x1={0} x2={innerWidth} />
                  <text className={s.referenceLabel} x={innerWidth} y={-5} textAnchor="end">
                    {reference.label}
                  </text>
                </g>
              )}
              {data.map((d, i) => {
                if (!d.tick) return null;
                // Centred under its column, unless that would run off either side of the chart.
                const centre = (x(i) ?? 0) + x.bandwidth() / 2;
                const half = (d.tick.length * TICK_CHAR) / 2;
                const anchor =
                  centre - half < -margin.left ? "start" : centre + half > innerWidth + margin.right ? "end" : "middle";
                return (
                  <text
                    key={d.key}
                    className={s.tick}
                    x={anchor === "start" ? 0 : anchor === "end" ? innerWidth : centre}
                    y={innerHeight + 14}
                    textAnchor={anchor}
                  >
                    {d.tick}
                  </text>
                );
              })}
              {/* Full-height hit targets, bigger than the marks. */}
              {data.map((d, i) => (
                // biome-ignore lint/a11y/noStaticElementInteractions: a pointer shortcut; the table view carries the values.
                <rect
                  key={d.key}
                  className={s.hit}
                  x={x(i) ?? 0}
                  y={0}
                  width={x.step()}
                  height={innerHeight}
                  onPointerEnter={() => setHover(i)}
                  onPointerLeave={() => setHover((v) => (v === i ? null : v))}
                  onClick={onSelect ? () => onSelect(d.key) : undefined}
                  style={onSelect ? { cursor: "pointer" } : undefined}
                />
              ))}
            </g>
          </svg>
        )}
        {hovered && (
          <Tooltip
            x={margin.left + (x(hover!) ?? 0) + x.bandwidth() / 2}
            width={width}
            title={hovered.title}
            rows={series
              .map((v, j) => ({
                name: v.name,
                color: series.length > 1 ? v.color : undefined,
                value: format(hovered.values[j] ?? 0),
                raw: hovered.values[j] ?? 0,
              }))
              .filter((v) => series.length === 1 || v.raw > 0)}
          />
        )}
      </div>
    </ChartFrame>
  );
}
