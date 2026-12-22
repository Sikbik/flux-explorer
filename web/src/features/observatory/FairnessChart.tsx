/** Nodes by how many blocks they produced, against what a fair draw would give. */
import { max } from "d3-array";
import { scaleBand, scaleLinear } from "d3-scale";
import { useRef, useState } from "react";
import { formatCompact, formatCount } from "@/chain/units";
import { useElementSize } from "@/lib/hooks";
import { ChartFrame, Tooltip } from "@/viz/ChartFrame";
import charts from "@/viz/charts.module.css";
import type { FairnessBin } from "./fairness";

export function FairnessChart({ bins, height = 240 }: { bins: FairnessBin[]; height?: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const { width } = useElementSize(ref);
  const [hover, setHover] = useState<number | null>(null);
  const margin = { top: 8, right: 6, bottom: 30, left: 44 };
  const innerWidth = Math.max(0, width - margin.left - margin.right);
  const innerHeight = height - margin.top - margin.bottom;
  const x = scaleBand<number>()
    .domain(bins.map((b) => b.blocks))
    .range([0, innerWidth])
    .paddingInner(0.3)
    .paddingOuter(0.1);
  const y = scaleLinear()
    .domain([0, max(bins, (b) => Math.max(b.actual, b.expected)) ?? 1])
    .nice(4)
    .range([innerHeight, 0]);
  const column = Math.min(24, x.bandwidth());
  const every = Math.max(1, Math.ceil(bins.length / Math.max(1, innerWidth / 28)));
  const label = (b: FairnessBin) => (b === bins.at(-1) ? `${b.blocks} or more` : String(b.blocks));
  const hovered = hover !== null ? bins[hover] : undefined;

  return (
    <ChartFrame
      label="Nodes by blocks produced, actual and expected"
      legend={[
        { name: "Actual nodes", color: "var(--viz-1)" },
        { name: "If perfectly random", color: "var(--hot)", line: true },
      ]}
      table={() => ({
        columns: ["Blocks produced", "Actual nodes", "Expected"],
        rows: bins.map((b) => [label(b), formatCount(b.actual), b.expected.toFixed(1)]),
      })}
    >
      <div ref={ref} className={charts.plot} style={{ height }}>
        {width > 0 && (
          <svg width={width} height={height} role="img" aria-label="Nodes by blocks produced, actual and expected">
            <g transform={`translate(${margin.left},${margin.top})`}>
              {y.ticks(4).map((tick) => (
                <g key={tick} transform={`translate(0,${y(tick)})`}>
                  <line className={charts.grid} x1={0} x2={innerWidth} />
                  <text className={charts.tick} x={-8} dy="0.32em" textAnchor="end">
                    {formatCompact(tick)}
                  </text>
                </g>
              ))}
              {bins.map((b, i) => {
                const left = (x(b.blocks) ?? 0) + (x.bandwidth() - column) / 2;
                const h = innerHeight - y(b.actual);
                const r = Math.min(4, column / 2, h);
                return (
                  <g
                    key={b.blocks}
                    className={hover !== null && hover !== i ? `${charts.column} ${charts.dimmed}` : charts.column}
                  >
                    {h > 0 && (
                      <path
                        className={charts.grow}
                        fill="var(--viz-1)"
                        d={`M${left},${innerHeight}V${y(b.actual) + r}q0,${-r} ${r},${-r}h${column - 2 * r}q${r},0 ${r},${r}V${innerHeight}z`}
                      />
                    )}
                    <line
                      x1={left - 3}
                      x2={left + column + 3}
                      y1={y(b.expected)}
                      y2={y(b.expected)}
                      stroke="var(--hot)"
                      strokeWidth={2}
                    />
                    {i % every === 0 && (
                      <text
                        className={charts.tick}
                        x={(x(b.blocks) ?? 0) + x.bandwidth() / 2}
                        y={innerHeight + 14}
                        textAnchor="middle"
                      >
                        {b === bins.at(-1) ? `${b.blocks}+` : b.blocks}
                      </text>
                    )}
                    <rect
                      className={charts.hit}
                      x={x(b.blocks) ?? 0}
                      y={0}
                      width={x.step()}
                      height={innerHeight}
                      onPointerEnter={() => setHover(i)}
                      onPointerLeave={() => setHover(null)}
                    />
                  </g>
                );
              })}
              <line className={charts.axis} x1={0} x2={innerWidth} y1={innerHeight} y2={innerHeight} />
              <text className={charts.tick} x={innerWidth / 2} y={innerHeight + 28} textAnchor="middle">
                Blocks produced in the window
              </text>
            </g>
          </svg>
        )}
        {hovered && (
          <Tooltip
            x={margin.left + (x(hovered.blocks) ?? 0) + x.bandwidth() / 2}
            width={width}
            title={`${label(hovered)} ${hovered.blocks === 1 ? "block" : "blocks"}`}
            rows={[
              { name: "nodes", value: formatCount(hovered.actual), color: "var(--viz-1)" },
              { name: "expected", value: formatCount(Math.round(hovered.expected)), color: "var(--hot)", line: true },
            ]}
          />
        )}
      </div>
    </ChartFrame>
  );
}
