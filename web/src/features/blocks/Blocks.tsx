import { Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { hostOf, placeName, useLocations } from "@/app/locations";
import { useBlocksBetween, useOlderBlocks, useRecentBlocks } from "@/app/queries";
import shell from "@/app/shell.module.css";
import { TIER_INFO } from "@/chain/protocol";
import { formatBytes, formatCount } from "@/chain/units";
import type { BlockSummary } from "@/data/contract";
import { PageHeader } from "@/ui/PageHeader";
import { Amount, Button, cx, ErrorState, HexMark, Panel, Skeleton, TimeAgo, tierColor } from "@/ui/primitives";
import table from "@/ui/table.module.css";
import { KindBar } from "@/viz/bars";
import s from "./blocks.module.css";
import { keepBlocks, missingBlocks, NOTHING_KEPT } from "./kept";

function Row({ block, fresh }: { block: BlockSummary; fresh: boolean }) {
  const locations = useLocations();
  const navigate = useNavigate();
  const producer = block.producer;
  const place = placeName(locations.data?.get(hostOf(producer?.ip)));
  const open = () => void navigate({ to: "/block/$id", params: { id: String(block.height) } });

  return (
    // The height cell holds a real link; clicking elsewhere on the row is a convenience.
    <tr className={cx(table.clickable, fresh && table.fresh)} onClick={open}>
      <td>
        <Link
          to="/block/$id"
          params={{ id: String(block.height) }}
          className={s.height}
          onClick={(e) => e.stopPropagation()}
        >
          {formatCount(block.height)}
        </Link>
        <TimeAgo time={block.time} className={cx("muted", s.under)} />
      </td>
      <td className={table.hideSm}>
        <TimeAgo time={block.time} className="muted" />
      </td>
      <td>
        {producer ? (
          <span className={s.producer}>
            <HexMark color={tierColor(producer.tier)} />
            <span className={s.tierName}>{producer.tier ? TIER_INFO[producer.tier].name : "FluxNode"}</span>
            {place && <span className={cx("muted", table.hideSm)}>{place}</span>}
          </span>
        ) : (
          <span className="muted">{block.type === "pow" ? "Mined" : "Unknown"}</span>
        )}
      </td>
      <td className={s.mix}>
        <span className={s.count}>{formatCount(block.txCount)}</span>
        <KindBar kinds={block.kinds} />
      </td>
      <td className={table.right}>
        {block.transferred === "0" ? (
          <span className="muted">none</span>
        ) : (
          <Amount value={block.transferred} unit={false} compact />
        )}
      </td>
      <td className={cx(table.right, table.hideSm, table.hideUnder900)}>
        <Amount value={block.reward} unit={false} />
      </td>
      <td className={cx(table.right, table.hideSm, table.hideUnder900, "muted")}>{formatBytes(block.size)}</td>
    </tr>
  );
}

const PLACEHOLDERS = Array.from({ length: 12 }, (_, i) => `row-${i}`);

export function Blocks() {
  const recent = useRecentBlocks();
  const [kept, setKept] = useState(NOTHING_KEPT);
  const fresh = recent.data?.items;
  useEffect(() => {
    if (fresh) setKept((k) => keepBlocks(k, fresh));
  }, [fresh]);
  const bridge = useBlocksBetween(missingBlocks(kept));
  useEffect(() => {
    if (bridge.data) setKept((k) => keepBlocks(k, bridge.data.items));
  }, [bridge.data]);
  // Older pages hang off the oldest block first shown, so new blocks do not shift them.
  const older = useOlderBlocks(kept.anchor);
  const firstSeen = useRef<number | null>(null);
  if (firstSeen.current === null && fresh?.[0]) firstSeen.current = fresh[0].height;

  const byHeight = new Map<number, BlockSummary>();
  for (const b of older.data?.pages.flatMap((p) => p.items) ?? []) byHeight.set(b.height, b);
  for (const b of kept.blocks.values()) byHeight.set(b.height, b);
  for (const b of fresh ?? []) byHeight.set(b.height, b);
  const rows = [...byHeight.values()].sort((a, b) => b.height - a.height);

  return (
    <div className={shell.page}>
      <PageHeader title="Blocks">
        A FluxNode produces one every 30 seconds. The bar shows what each block carried: transfers, app payments,
        confirmations, node starts and shielded transactions.
      </PageHeader>
      <Panel flush>
        {recent.isError && <ErrorState error={recent.error} retry={() => recent.refetch()} />}
        <div className={table.scroll}>
          <table className={table.table}>
            <thead>
              <tr>
                <th scope="col">Height</th>
                <th scope="col" className={table.hideSm}>
                  Age
                </th>
                <th scope="col">
                  <span className={s.wide}>Producer</span>
                  <span className={s.narrow}>By</span>
                </th>
                <th scope="col">
                  <span className={s.wide}>Transactions</span>
                  <span className={s.narrow}>Txs</span>
                </th>
                <th scope="col" className={table.right}>
                  FLUX moved
                </th>
                <th scope="col" className={cx(table.right, table.hideSm, table.hideUnder900)}>
                  Reward
                </th>
                <th scope="col" className={cx(table.right, table.hideSm, table.hideUnder900)}>
                  Size
                </th>
              </tr>
            </thead>
            <tbody>
              {recent.isPending &&
                PLACEHOLDERS.map((n) => (
                  <tr key={n}>
                    <td colSpan={7}>
                      <Skeleton />
                    </td>
                  </tr>
                ))}
              {rows.map((block) => (
                <Row
                  key={block.hash}
                  block={block}
                  fresh={firstSeen.current !== null && block.height > firstSeen.current}
                />
              ))}
            </tbody>
          </table>
        </div>
        {rows.length > 0 && (
          <div className={table.more}>
            <Button
              onClick={() => older.fetchNextPage()}
              disabled={older.isFetchingNextPage || older.hasNextPage === false}
            >
              {older.isFetchingNextPage
                ? "Loading…"
                : older.hasNextPage === false
                  ? "This is the first block"
                  : "Load older blocks"}
            </Button>
          </div>
        )}
        {older.isError && <ErrorState error={older.error} retry={() => older.fetchNextPage()} />}
      </Panel>
    </div>
  );
}
