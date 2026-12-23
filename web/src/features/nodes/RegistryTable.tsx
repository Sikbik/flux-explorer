/** Every FluxNode, virtualized so thousands of rows scroll smoothly. */
import { Link } from "@tanstack/react-router";
import { hostOf, type NodeLocation, placeName } from "@/app/locations";
import type { Upkeep } from "@/app/upkeep";
import { BLOCK_SECONDS } from "@/chain/protocol";
import { formatCount } from "@/chain/units";
import type { NodeEntry } from "@/data/contract";
import { formatDuration } from "@/lib/time";
import { useListRows } from "@/lib/virtual";
import { cx, shorten, TierBadge } from "@/ui/primitives";
import table from "@/ui/table.module.css";
import s from "./nodes.module.css";

const ROW = 44;

export function RegistryTable({
  rows,
  upkeep,
  locations,
}: {
  rows: NodeEntry[];
  upkeep: Upkeep;
  locations: Map<string, NodeLocation> | undefined;
}) {
  // The virtualizer keeps mutable state that memoization would freeze.
  "use no memo";
  const { box, items, before, after } = useListRows({ count: rows.length, size: ROW, overscan: 16 });
  const ago = (blocks: number) => `${formatDuration(blocks * BLOCK_SECONDS)} ago`;

  return (
    <div ref={box} className={s.registryScroll}>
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
              <td style={{ height: before }} />
            </tr>
          )}
          {items.map((v) => {
            const n = rows[v.index]!;
            const location = locations?.get(hostOf(n.ip));
            const paid = n.lastPaid > 0 ? ago(Math.max(0, upkeep.height - n.lastPaid)) : null;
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
                  <span className={table.tucked560}>{paid ? `paid ${paid}` : "never paid"}</span>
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
                <td className={cx(table.right, table.hideSm, table.hideUnder900, upkeep.late(n) && s.stale)}>
                  {ago(upkeep.since(n))}
                </td>
                <td className={cx(table.right, table.hideUnder560)}>{paid ?? "never"}</td>
              </tr>
            );
          })}
          {after > 0 && (
            <tr className={s.spacer}>
              <td style={{ height: after }} />
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}
