import { Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { hostOf, placeName, useLocations } from "@/app/locations";
import { useBlocksBetween, useOlderBlocks, useRecentBlocks } from "@/app/queries";
import shell from "@/app/shell.module.css";
import { TIER_INFO } from "@/chain/protocol";
import { formatBytes, formatCount } from "@/chain/units";
import type { BlockSummary, KindCounts } from "@/data/contract";
import { PageHeader } from "@/ui/PageHeader";
import {
  Amount,
  Button,
  cx,
  ErrorState,
  HexMark,
  KIND_LABEL,
  KindChip,
  Panel,
  Skeleton,
  TimeAgo,
  tierColor,
} from "@/ui/primitives";
import table from "@/ui/table.module.css";
import { KindBar } from "@/viz/bars";
import s from "./blocks.module.css";
import { keepBlocks, missingBlocks, NOTHING_KEPT } from "./kept";

/** What a block carried besides the confirmations every block is full of. */
const carried = (kinds: KindCounts) =>
  (["transfer", "app", "start", "shielded"] as const)
    .filter((kind) => kinds[kind] > 0)
    .map((kind) => {
      const plural = kinds[kind] > 1 && kind !== "shielded" ? "s" : "";
      return { kind, text: `${formatCount(kinds[kind])} ${KIND_LABEL[kind].toLowerCase()}${plural}` };
    });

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
        <span className={s.count}>
          {formatCount(block.txCount)}
          <span className={s.carried}>
            {carried(block.kinds).map(({ kind, text }) => (
              <KindChip key={kind} kind={kind}>
                {text}
              </KindChip>
            ))}
          </span>
        </span>
        <KindBar kinds={block.kinds} quiet />
      </td>
      <td className={table.right}>
        {block.transferred === "0" ? (
          <span className="sr-only">none</span>
        ) : (
          <Amount value={block.transferred} unit={false} compact />
        )}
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
        A FluxNode produces one every 30 seconds. Most of a block is nodes confirming they are still running, the grey
        part of each bar; anything else it carried is named above it.
      </PageHeader>
      <Panel flush>
        {recent.isError && <ErrorState error={recent.error} retry={() => recent.refetch()} />}
        {/* A head over nothing says less than the error alone. */}
        <div className={table.scroll} hidden={recent.isError && rows.length === 0}>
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
                  Size
                </th>
              </tr>
            </thead>
            <tbody>
              {recent.isPending &&
                PLACEHOLDERS.map((n) => (
                  <tr key={n}>
                    <td colSpan={6}>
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
