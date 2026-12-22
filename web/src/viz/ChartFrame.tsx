import { ChartColumn, Table2 } from "lucide-react";
import { type ReactNode, useState } from "react";
import s from "./charts.module.css";

export interface LegendItem {
  name: string;
  color: string;
  /** line charts key with a stroke, filled charts with a square */
  line?: boolean;
}

export interface TableData {
  columns: string[];
  rows: (string | number)[][];
}

/** A chart with its legend and a table twin, so no value is only reachable by hovering. */
export function ChartFrame({
  legend,
  table,
  label,
  title,
  children,
}: {
  legend?: LegendItem[];
  table: () => TableData;
  /** names the table for assistive technology */
  label: string;
  /** in place of a legend, for a chart of one series that needs naming */
  title?: string;
  children: ReactNode;
}) {
  const [asTable, setAsTable] = useState(false);
  const data = asTable ? table() : null;
  return (
    <div className={s.frame}>
      <div className={s.toolbar}>
        {legend && legend.length > 1 ? (
          <ul className={s.legend} style={{ margin: 0, padding: 0, listStyle: "none" }}>
            {legend.map((item) => (
              <li key={item.name} className={s.legendItem}>
                <span className={item.line ? s.legendLine : s.legendKey} style={{ background: item.color }} />
                {item.name}
              </li>
            ))}
          </ul>
        ) : (
          <span className={s.title}>{title}</span>
        )}
        <button type="button" className={s.tableToggle} onClick={() => setAsTable((v) => !v)} aria-pressed={asTable}>
          {asTable ? <ChartColumn size={13} /> : <Table2 size={13} />}
          {asTable ? "Chart" : "Table"}
        </button>
      </div>
      {data ? (
        <div className={s.tableWrap}>
          <table className={s.dataTable} aria-label={label}>
            <thead>
              <tr>
                {data.columns.map((column) => (
                  <th key={column} scope="col">
                    {column}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data.rows.map((row, i) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: table rows are static and have no identity of their own.
                <tr key={`${row[0]}-${i}`}>
                  {row.map((cell, j) => (
                    <td key={data.columns[j]}>{cell}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        children
      )}
    </div>
  );
}

export function Tooltip({
  x,
  width,
  title,
  rows,
}: {
  x: number;
  width: number;
  title: ReactNode;
  rows: { name: string; value: string; color?: string; line?: boolean }[];
}) {
  const left = x > width / 2 ? undefined : x + 12;
  const right = x > width / 2 ? width - x + 12 : undefined;
  return (
    <div className={s.tooltip} style={{ left, right, top: 4 }}>
      <div className={s.tooltipTitle}>{title}</div>
      {rows.map((row) => (
        <div key={row.name} className={s.tooltipRow}>
          {row.color && <span className={row.line ? s.legendLine : s.legendKey} style={{ background: row.color }} />}
          <span className={s.tooltipValue}>{row.value}</span>
          <span className={s.tooltipName}>{row.name}</span>
        </div>
      ))}
    </div>
  );
}
