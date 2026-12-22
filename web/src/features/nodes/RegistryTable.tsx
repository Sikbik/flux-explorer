/** Every FluxNode, virtualized so thousands of rows scroll smoothly. */
import { Link } from "@tanstack/react-router";
import { useVirtualizer } from "@tanstack/react-virtual";
import { useRef } from "react";
import { hostOf, type NodeLocation, placeName } from "@/app/locations";
import { BLOCK_SECONDS, CONFIRM_EXPIRY_BLOCKS } from "@/chain/protocol";
import { formatCount } from "@/chain/units";
import type { NodeEntry } from "@/data/contract";
import { formatDuration } from "@/lib/time";
import { cx, shorten, TierBadge } from "@/ui/primitives";
import table from "@/ui/table.module.css";
import s from "./nodes.module.css";

const ROW = 44;

export function RegistryTable({
  rows,
  tip,
  locations,
}: {
  rows: NodeEntry[];
  tip: number;
  locations: Map<string, NodeLocation> | undefined;
}) {
  // The virtualizer keeps mutable state that memoization would freeze.
  "use no memo";
  const parent = useRef<HTMLDivElement>(null);
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => parent.current,
    estimateSize: () => ROW,
    overscan: 16,
  });
  const items = virtualizer.getVirtualItems();
  const before = items[0]?.start ?? 0;
  const after = virtualizer.getTotalSize() - (items.at(-1)?.end ?? 0);
  const ago = (height: number) =>
    height > 0 ? `${formatDuration(Math.max(0, tip - height) * BLOCK_SECONDS)} ago` : "never";

  return (
    <div ref={parent} className={s.registryScroll}>
      <table className={cx(table.table, s.registry)} aria-rowcount={rows.length + 1}>
        <thead>
          <tr>
            <th scope="col">Queue</th>
            <th scope="col">Tier</th>
            <th scope="col">Node</th>
            <th scope="col" className={table.hideSm}>
              Location
            </th>
            <th scope="col" className={cx(table.hideSm, table.hideUnder760)}>
              Paid to
            </th>
            <th scope="col" className={cx(table.right, table.hideSm, table.hideUnder900)}>
              Confirmed
            </th>
            <th scope="col" className={cx(table.right, table.hideUnder560)}>
              Last paid
            </th>
          </tr>
        </thead>
        <tbody>
          {before > 0 && (
            <tr className={s.spacer}>
              <td colSpan={7} style={{ height: before }} />
            </tr>
          )}
          {items.map((v) => {
            const n = rows[v.index]!;
            const location = locations?.get(hostOf(n.ip));
            const stale = tip - n.lastConfirmed >= CONFIRM_EXPIRY_BLOCKS - 80;
            return (
              <tr key={n.collateral} className={s.row} aria-rowindex={v.index + 2}>
                <td className="num">{n.rank === 0 ? <strong>Next</strong> : formatCount(n.rank + 1)}</td>
                <td>
                  <TierBadge tier={n.tier} />
                </td>
                <td>
                  <Link to="/node/$collateral" params={{ collateral: n.collateral }} className="mono">
                    {n.ip || shorten(n.collateral)}
                  </Link>
                  <span className={table.tucked560}>{n.lastPaid > 0 ? `paid ${ago(n.lastPaid)}` : "never paid"}</span>
                </td>
                <td className={table.hideSm} title={location?.org ?? undefined}>
                  <span className={s.place}>{placeName(location) ?? <span className="muted">Unknown</span>}</span>
                </td>
                <td className={cx(table.hideSm, table.hideUnder760)}>
                  {n.address ? (
                    <Link to="/address/$address" params={{ address: n.address }} className="mono">
                      {shorten(n.address, 8, 5)}
                    </Link>
                  ) : (
                    <span className="muted">No address</span>
                  )}
                </td>
                <td className={cx(table.right, table.hideSm, table.hideUnder900, stale && s.stale)}>
                  {ago(n.lastConfirmed)}
                </td>
                <td className={cx(table.right, table.hideUnder560)}>{ago(n.lastPaid)}</td>
              </tr>
            );
          })}
          {after > 0 && (
            <tr className={s.spacer}>
              <td colSpan={7} style={{ height: after }} />
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}
