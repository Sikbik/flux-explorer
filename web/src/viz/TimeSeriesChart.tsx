import { bisector, extent, max } from "d3-array";
import { scaleLinear, scaleTime, scaleUtc } from "d3-scale";
import { area, curveMonotoneX, curveStepAfter, line } from "d3-shape";
import { type PointerEvent, useId, useRef, useState } from "react";
import { formatCompact } from "@/chain/units";
import { useElementSize } from "@/lib/hooks";
import { formatClock, formatDate, formatDay } from "@/lib/time";
import { ChartFrame, Tooltip } from "./ChartFrame";
import type { Series } from "./ColumnsChart";
import s from "./charts.module.css";

export interface TimePoint {
  /** unix seconds */
  t: number;
  /** one value per series; null leaves a gap */
  v: (number | null)[];
}

export function TimeSeriesChart({
  data,
  series,
  height = 220,
  format = formatCompact,
  daily = false,
  formatX = daily ? formatDay : formatDate,
  stacked = false,
  fill = false,
  step = false,
  markers = [],
  label,
  zero = true,
}: {
  data: TimePoint[];
  series: Series[];
  height?: number;
  format?: (value: number) => string;
  /** the points are days of the statistics, which begin at midnight UTC, and not moments in the visitor's time */
  daily?: boolean;
  formatX?: (unix: number) => string;
  /** stack series as areas */
  stacked?: boolean;
  /** wash under a single line */
  fill?: boolean;
  step?: boolean;
  markers?: { t: number; label: string }[];
  label: string;
  /** start the y axis at zero */
  zero?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const { width } = useElementSize(ref);
  const [hover, setHover] = useState<number | null>(null);
  const gradient = useId();

  const margin = { top: 10, right: 8, bottom: 20, left: 48 };
  const innerWidth = Math.max(0, width - margin.left - margin.right);
  const innerHeight = height - margin.top - margin.bottom;

  const stackedValues = data.map((d) => {
    let sum = 0;
    return d.v.map((v) => {
      sum += v ?? 0;
      return sum;
    });
  });
  const tops = stacked
    ? stackedValues.map((v) => v[v.length - 1] ?? 0)
    : data.map((d) => max(d.v.map((v) => v ?? 0)) ?? 0);
  const bottoms = data.flatMap((d) => d.v.filter((v): v is number => v !== null));
  const yMin = zero || stacked ? 0 : Math.min(...bottoms);
  const highest = max(tops) ?? 0;
  const y = scaleLinear()
    // A flat series still needs some height; one of small values gets an axis of its own size.
    .domain([yMin, highest > yMin ? highest : yMin + 1])
    .nice(4)
    .range([innerHeight, 0]);
  const [t0 = 0, t1 = 1] = extent(data, (d) => d.t);
  const x = (daily ? scaleUtc() : scaleTime()).domain([t0 * 1000, t1 * 1000]).range([0, innerWidth]);
  const px = (t: number) => x(t * 1000);
  const curve = step ? curveStepAfter : curveMonotoneX;

  const onMove = (event: PointerEvent<SVGRectElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    const t = x.invert(event.clientX - box.left).getTime() / 1000;
    const i = bisector((d: TimePoint) => d.t).center(data, t);
    setHover(i);
  };

  const hovered = hover !== null ? data[hover] : undefined;
  const xTicks = x.ticks(Math.max(3, Math.floor(innerWidth / 110)));
  // Short spans are labelled by clock time; days and longer spans by the calendar.
  const short = !daily && t1 - t0 < 3 * 86_400;
  const tickFormat = short ? (d: Date) => formatClock(d.getTime() / 1000).slice(0, 5) : x.tickFormat();

  return (
    <ChartFrame
      label={label}
      legend={series.map((v) => ({ ...v, line: !stacked }))}
      table={() => ({
        columns: ["Date", ...series.map((v) => v.name)],
        rows: [...data].reverse().map((d) => [formatX(d.t), ...d.v.map((v) => (v === null ? "unknown" : format(v)))]),
      })}
    >
      <div ref={ref} className={s.plot} style={{ height }}>
        {width > 0 && data.length > 0 && (
          <svg width={width} height={height} role="img" aria-label={label}>
            {fill && !stacked && (
              <defs>
                <linearGradient id={gradient} x1="0" x2="0" y1="0" y2="1">
                  <stop offset="0" stopColor={series[0]!.color} stopOpacity="0.22" />
                  <stop offset="1" stopColor={series[0]!.color} stopOpacity="0" />
                </linearGradient>
              </defs>
            )}
            <g transform={`translate(${margin.left},${margin.top})`}>
              {y.ticks(4).map((tick) => (
                <g key={tick} transform={`translate(0,${y(tick)})`}>
                  <line className={s.grid} x1={0} x2={innerWidth} />
                  <text className={s.tick} x={-8} dy="0.32em" textAnchor="end">
                    {format(tick)}
                  </text>
                </g>
              ))}
              {xTicks.map((tick) => (
                <text key={tick.getTime()} className={s.tick} x={x(tick)} y={innerHeight + 15} textAnchor="middle">
                  {tickFormat(tick)}
                </text>
              ))}
              {markers
                .filter((m) => m.t >= t0 && m.t <= t1)
                .map((m) => (
                  <g key={m.t} transform={`translate(${px(m.t)},0)`}>
                    <line className={s.marker} y1={0} y2={innerHeight} />
                    <text className={s.referenceLabel} x={4} y={9}>
                      {m.label}
                    </text>
                  </g>
                ))}
              {stacked
                ? series.map((v, j) => (
                    <path
                      key={v.name}
                      fill={v.color}
                      fillOpacity={0.85}
                      stroke="var(--void)"
                      strokeWidth={j === series.length - 1 ? 0 : 2}
                      d={
                        area<TimePoint>()
                          .x((d) => px(d.t))
                          .y0((_, i) => y(j === 0 ? 0 : stackedValues[i]![j - 1]!))
                          .y1((_, i) => y(stackedValues[i]![j]!))
                          .curve(curve)(data) ?? undefined
                      }
                    />
                  ))
                : series.map((v, j) => (
                    <g key={v.name}>
                      {fill && series.length === 1 && (
                        <path
                          fill={`url(#${gradient})`}
                          d={
                            area<TimePoint>()
                              .defined((d) => d.v[j] !== null)
                              .x((d) => px(d.t))
                              .y0(innerHeight)
                              .y1((d) => y(d.v[j]!))
                              .curve(curve)(data) ?? undefined
                          }
                        />
                      )}
                      <path
                        className={`${s.line} ${s.drawIn}`}
                        pathLength={1}
                        stroke={v.color}
                        d={
                          line<TimePoint>()
                            .defined((d) => d.v[j] !== null)
                            .x((d) => px(d.t))
                            .y((d) => y(d.v[j]!))
                            .curve(curve)(data) ?? undefined
                        }
                      />
                    </g>
                  ))}
              <line className={s.axis} x1={0} x2={innerWidth} y1={innerHeight} y2={innerHeight} />
              {hovered && (
                <g transform={`translate(${px(hovered.t)},0)`}>
                  <line className={s.crosshair} y1={0} y2={innerHeight} />
                  {!stacked &&
                    hovered.v.map((v, j) =>
                      v === null ? null : (
                        <circle
                          key={series[j]!.name}
                          cy={y(v)}
                          r={4.5}
                          fill={series[j]!.color}
                          stroke="var(--void)"
                          strokeWidth={2}
                        />
                      ),
                    )}
                </g>
              )}
              <rect
                className={s.hit}
                width={innerWidth}
                height={innerHeight}
                onPointerMove={onMove}
                onPointerLeave={() => setHover(null)}
              />
            </g>
          </svg>
        )}
        {hovered && (
          <Tooltip
            x={margin.left + px(hovered.t)}
            width={width}
            title={formatX(hovered.t)}
            rows={series.map((v, j) => ({
              name: v.name,
              color: series.length > 1 ? v.color : undefined,
              line: !stacked,
              value: hovered.v[j] === null || hovered.v[j] === undefined ? "unknown" : format(hovered.v[j]!),
            }))}
          />
        )}
      </div>
    </ChartFrame>
  );
}
