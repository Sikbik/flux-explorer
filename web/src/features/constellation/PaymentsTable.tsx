/** The same map as a table: who paid whom, sortable, for reading, searching and screen readers. */
import { useState } from "react";
import { formatCount, formatFlux } from "@/chain/units";
import type { Session, Snapshot } from "@/constellation/session";
import { type Payment, payments } from "@/constellation/structure";
import { formatDate } from "@/lib/time";
import { cx, EmptyState } from "@/ui/primitives";
import table from "@/ui/table.module.css";
import { Estimate, StarName } from "./Inspector";
import s from "./map.module.css";
import { plural } from "./words";

type Column = "value" | "count" | "first" | "last";

/** `wide` columns are left out on phones, where the amount matters most. */
const COLUMNS: { id: Column; label: string; wide?: boolean }[] = [
  { id: "value", label: "FLUX" },
  { id: "count", label: "Transfers", wide: true },
  { id: "first", label: "First", wide: true },
  { id: "last", label: "Latest", wide: true },
];

const STEP = 100;

export function PaymentsTable({
  session,
  snapshot,
  onGoTo,
}: {
  session: Session;
  snapshot: Snapshot;
  onGoTo: (id: string) => void;
}) {
  const [sort, setSort] = useState<{ by: Column; up: boolean }>({ by: "value", up: false });
  const [shown, setShown] = useState(STEP);
  const all = payments(snapshot.structure, snapshot.weights.passes);
  const rows = sorted(all, sort);
  const selected = snapshot.selection?.type === "star" ? snapshot.selection.id : null;

  if (rows.length === 0) {
    return (
      <div className={s.tableView}>
        <EmptyState title="No payments to list">Widen the time window or lower the minimum amount.</EmptyState>
      </div>
    );
  }
  const party = (id: string) => (
    <button
      type="button"
      className={cx("mono", s.inline, s.party)}
      title={id}
      onClick={() => {
        onGoTo(id);
        session.select({ type: "star", id });
      }}
    >
      <StarName snapshot={snapshot} id={id} />
    </button>
  );
  return (
    <div className={s.tableView}>
      <div className={s.tableScroll}>
        <table className={table.table}>
          <caption className="sr-only">Payments on this map, {plural(rows.length, "row")}</caption>
          <thead>
            <tr>
              <th scope="col">From</th>
              <th scope="col">To</th>
              {COLUMNS.map((column) => (
                <th
                  key={column.id}
                  scope="col"
                  className={cx(table.right, column.wide && s.wideOnly)}
                  aria-sort={sort.by === column.id ? (sort.up ? "ascending" : "descending") : "none"}
                >
                  <button
                    type="button"
                    className={s.sort}
                    onClick={() => setSort({ by: column.id, up: sort.by === column.id && !sort.up })}
                  >
                    {column.label}
                    <span aria-hidden="true">{sort.by === column.id ? (sort.up ? " ↑" : " ↓") : ""}</span>
                  </button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.slice(0, shown).map((p) => (
              <tr key={`${p.from}>${p.to}`} className={cx((p.from === selected || p.to === selected) && s.rowOn)}>
                <td>{party(p.from)}</td>
                <td>{party(p.to)}</td>
                <td className={table.right}>
                  {p.estimated && <Estimate />}
                  {formatFlux(p.value)}
                </td>
                <td className={cx(table.right, s.wideOnly)}>{formatCount(p.count)}</td>
                <td className={cx(table.right, s.wideOnly)}>{formatDate(p.first)}</td>
                <td className={cx(table.right, s.wideOnly)}>{formatDate(p.last)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {rows.length > shown && (
          <button type="button" className={cx(s.inline, s.tableMore)} onClick={() => setShown((n) => n + STEP)}>
            Show {formatCount(Math.min(STEP, rows.length - shown))} more of {formatCount(rows.length)}
          </button>
        )}
      </div>
    </div>
  );
}

function sorted(rows: Payment[], { by, up }: { by: Column; up: boolean }): Payment[] {
  const order = (a: Payment, b: Payment) => (a[by] < b[by] ? -1 : a[by] > b[by] ? 1 : 0);
  return [...rows].sort((a, b) => (up ? order(a, b) : order(b, a)));
}
