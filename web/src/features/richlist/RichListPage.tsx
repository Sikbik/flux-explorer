/** Who holds FLUX: concentration, balance buckets and the largest addresses. */
import { Link } from "@tanstack/react-router";
import { useCapabilities, useDistribution, useRichList, useStatus } from "@/app/queries";
import shell from "@/app/shell.module.css";
import { useSource } from "@/app/source";
import { addZat, fluxNumber, formatCompact, formatCount, formatPercent } from "@/chain/units";
import type { Distribution } from "@/data/contract";
import { addressLabel } from "@/lib/labels";
import { FleetMarks, useFleetTallies } from "@/ui/FleetMarks";
import { NeedsIndex } from "@/ui/NeedsIndex";
import { PageHeader } from "@/ui/PageHeader";
import { Amount, Badge, Button, cx, ErrorState, Meter, Panel, Skeleton, shorten } from "@/ui/primitives";
import table from "@/ui/table.module.css";
import { SegmentBar } from "@/viz/bars";
import { ColumnsChart } from "@/viz/ColumnsChart";
import block from "../block/block.module.css";
import { gini, lorenzCurve } from "./lorenz";
import s from "./richlist.module.css";

/** Balances under one FLUX keep their digits; larger ones are shortened. */
const amountTick = (zats: string) => {
  const flux = fluxNumber(zats);
  return flux < 1 ? String(flux) : formatCompact(flux);
};

type Bucket = Distribution["buckets"][number];

/** The first bucket is everything under its upper edge; the others are named by their lower one. */
const isFirst = (bucket: Bucket) => bucket.max !== null && BigInt(bucket.min) === 0n;

const bucketLabel = (bucket: Bucket) => {
  if (bucket.max === null) return `${amountTick(bucket.min)} and up`;
  return isFirst(bucket) ? `Under ${amountTick(bucket.max)}` : `${amountTick(bucket.min)} to ${amountTick(bucket.max)}`;
};

const bucketTick = (bucket: Bucket) => (isFirst(bucket) ? `<${amountTick(bucket.max!)}` : `${amountTick(bucket.min)}+`);

/** The split of all transparent FLUX between the largest holders and everyone else. */
function Holders({ data, held }: { data: Distribution; held: number }) {
  const top = (n: number) => {
    const total = data.top.find((t) => t.n === n)?.total;
    return total ? fluxNumber(total) : null;
  };
  const t10 = top(10);
  const t100 = top(100);
  const t1000 = top(1000);
  if (t10 === null || t100 === null || t1000 === null || held <= 0) return null;
  const parts = [
    { key: "10", label: "Largest 10", value: t10, color: "var(--seq-3)" },
    { key: "100", label: "11 to 100", value: t100 - t10, color: "var(--seq-4)" },
    { key: "1000", label: "101 to 1,000", value: t1000 - t100, color: "var(--seq-5)" },
    { key: "rest", label: "Everyone else", value: Math.max(0, held - t1000), color: "var(--viz-other)" },
  ];
  return (
    <>
      <SegmentBar
        tall
        label="Share of FLUX by holder group"
        parts={parts.map((p) => ({ ...p, text: formatPercent(p.value / held) }))}
      />
      <ul className={s.holders}>
        {parts.map((p) => (
          <li key={p.key}>
            <span className={s.key} style={{ background: p.color }} />
            <span>{p.label}</span>
            <strong>{formatPercent(p.value / held)}</strong>
            <span className="muted">{formatCompact(p.value)} FLUX</span>
          </li>
        ))}
      </ul>
    </>
  );
}

function Concentration() {
  const distribution = useDistribution();
  const data = distribution.data;
  if (distribution.isLoadingError)
    return <ErrorState error={distribution.error} retry={() => distribution.refetch()} />;
  if (!data) return <Skeleton height={420} />;

  const held = data.buckets.reduce((a, b) => a + fluxNumber(b.total), 0);
  const curve = lorenzCurve(data);
  const topHeld = (n: number) => data.top.find((t) => t.n === n)?.total;
  const buckets = [...data.buckets].sort((a, b) => (BigInt(a.min) < BigInt(b.min) ? -1 : 1));

  return (
    <>
      <dl className={block.summary}>
        <div>
          <dt>Addresses with FLUX</dt>
          <dd>{formatCount(data.addresses)}</dd>
        </div>
        {[10, 100, 1000].map((n) => {
          const total = topHeld(n);
          return (
            <div key={n}>
              <dt>Top {formatCount(n)} hold</dt>
              <dd>{total && held ? formatPercent(fluxNumber(total) / held) : "…"}</dd>
            </div>
          );
        })}
        <div>
          <dt>Gini coefficient</dt>
          <dd>{gini(curve).toFixed(3)}</dd>
          <dd className={block.note}>0 if all held the same, 1 if one held it all</dd>
        </div>
      </dl>
      <div className={block.grid2}>
        <Panel title="Who holds it" subtitle="Shares of all transparent FLUX, by the size of the holder">
          <Holders data={data} held={held} />
        </Panel>
        <Panel title="Balance sizes" subtitle="By what an address holds: how many there are, and what they hold">
          <div className={s.sizeCharts}>
            <ColumnsChart
              title="Addresses"
              label="Addresses by balance size"
              data={buckets.map((b) => ({
                key: b.min,
                title: `${bucketLabel(b)} FLUX`,
                tick: bucketTick(b),
                values: [b.count],
              }))}
              series={[{ name: "addresses", color: "var(--viz-1)" }]}
              format={(v) => formatCompact(v)}
            />
            <ColumnsChart
              title="FLUX they hold"
              label="FLUX held by balance size"
              data={buckets.map((b) => ({
                key: b.min,
                title: `${bucketLabel(b)} FLUX`,
                tick: bucketTick(b),
                values: [fluxNumber(b.total)],
              }))}
              series={[{ name: "FLUX", color: "var(--viz-3)" }]}
              format={(v) => formatCompact(v)}
            />
          </div>
        </Panel>
      </div>
    </>
  );
}

function Table() {
  const list = useRichList();
  const fleets = useFleetTallies();
  const status = useStatus();
  const supply = status.data?.supply;
  const total = supply?.transparent ? fluxNumber(addZat(supply.transparent, supply.sprout, supply.sapling)) : null;
  const items = list.data?.pages.flatMap((p) => p.items) ?? [];
  const largest = items[0] ? fluxNumber(items[0].balance) : 1;
  const counted = items.some((e) => e.txCount !== null);

  if (list.isLoadingError) return <ErrorState error={list.error} retry={() => list.refetch()} />;
  if (!list.data) return <Skeleton height={520} />;

  return (
    <>
      <div className={table.scroll}>
        <table className={table.table}>
          <thead>
            <tr>
              <th scope="col">Rank</th>
              <th scope="col">Address</th>
              <th scope="col" className={table.right}>
                Balance
              </th>
              <th scope="col" className={cx(table.right, table.hideSm)}>
                Of supply
              </th>
              <th scope="col" className={cx(table.hideSm, table.hideUnder900, s.barHead)}>
                Relative size
              </th>
              {counted && (
                <th scope="col" className={cx(table.right, table.hideSm)}>
                  Transactions
                </th>
              )}
            </tr>
          </thead>
          <tbody>
            {items.map((entry) => {
              const label = addressLabel(entry.address);
              const fleet = fleets.get(entry.address);
              return (
                <tr key={entry.address}>
                  <td className="num">{formatCount(entry.rank)}</td>
                  <td>
                    <Link to="/address/$address" params={{ address: entry.address }} className="mono">
                      <span data-roomy="">{shorten(entry.address, 12, 8)}</span>
                      <span data-tight="">{shorten(entry.address, 6, 5)}</span>
                    </Link>
                    {(label || fleet) && (
                      <span className={s.about}>
                        {label && <Badge tone="info">{label}</Badge>}
                        <FleetMarks tally={fleet} />
                      </span>
                    )}
                  </td>
                  <td className={table.right}>
                    <Amount value={entry.balance} unit={false} />
                  </td>
                  <td className={cx(table.right, table.hideSm)}>
                    {total ? formatPercent(fluxNumber(entry.balance) / total, 2) : "…"}
                  </td>
                  <td className={cx(table.hideSm, table.hideUnder900)}>
                    <Meter
                      fraction={fluxNumber(entry.balance) / largest}
                      label={`Size relative to the largest balance`}
                    />
                  </td>
                  {counted && (
                    <td className={cx(table.right, table.hideSm)}>
                      {entry.txCount === null ? <span className="muted">Unknown</span> : formatCount(entry.txCount)}
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {list.isFetchNextPageError && <ErrorState error={list.error} retry={() => list.fetchNextPage()} />}
      {list.hasNextPage && !list.isFetchNextPageError && (
        <div className={table.more}>
          <Button onClick={() => list.fetchNextPage()} disabled={list.isFetchingNextPage}>
            {list.isFetchingNextPage ? "Loading…" : "Load more"}
          </Button>
        </div>
      )}
    </>
  );
}

export function RichListPage() {
  const { richList, distribution } = useCapabilities();
  // The public APIs list only the largest thousand.
  const publicList = useSource().id === "public";

  return (
    <div className={shell.page}>
      <PageHeader title="Rich list">
        {publicList ? "The thousand largest transparent addresses" : "Every transparent address with a balance"},
        largest first. Shielded FLUX has no visible owner and is not counted.
      </PageHeader>
      {!richList && !distribution ? (
        <Panel>
          <NeedsIndex what="The rich list" />
        </Panel>
      ) : (
        <>
          {distribution && <Concentration />}
          {richList && (
            <Panel flush title="Largest addresses">
              <Table />
            </Panel>
          )}
        </>
      )}
    </div>
  );
}
