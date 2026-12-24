/** The chain over time, and whether the block lottery is fair. */
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useCapabilities, useDailyStats, useProducerStats, useStatus } from "@/app/queries";
import shell from "@/app/shell.module.css";
import { BLOCK_SECONDS, TIER_INFO } from "@/chain/protocol";
import { addZat, fluxNumber, formatCompact, formatCount, formatPercent } from "@/chain/units";
import { type DayStats, type ProducerStat, TIERS, type TxKind } from "@/data/contract";
import { dayToUnix, formatClock, unixToDay, useNow } from "@/lib/time";
import { NeedsIndex } from "@/ui/NeedsIndex";
import { PageHeader } from "@/ui/PageHeader";
import {
  EmptyState,
  ErrorState,
  HexMark,
  KIND_COLOR,
  KIND_LABEL,
  Panel,
  Segmented,
  Skeleton,
  shorten,
  tierColor,
} from "@/ui/primitives";
import { COMPOSITION_KINDS, RankedBars } from "@/viz/bars";
import { type TimePoint, TimeSeriesChart } from "@/viz/TimeSeriesChart";
import block from "../block/block.module.css";
import { FairnessChart } from "./FairnessChart";
import { fairnessBins } from "./fairness";
import s from "./observatory.module.css";

const RANGES = [
  { value: 30, label: "30 days" },
  { value: 90, label: "90 days" },
  { value: 365, label: "1 year" },
  { value: 0, label: "All" },
] as const;

const WINDOWS = [
  { value: 2_880, label: "1 day" },
  { value: 20_160, label: "1 week" },
  { value: 86_400, label: "30 days" },
] as const;

/** Kinds that carry what people do, as opposed to the ones FluxNodes send to stay registered. */
const SENT_KINDS: TxKind[] = ["transfer", "app", "shielded"];
const UPKEEP_KINDS: TxKind[] = ["confirm", "start"];

function countKinds(days: DayStats[], kinds: TxKind[]): number {
  return days.reduce((a, d) => a + kinds.reduce((b, k) => b + (d.txs[k] ?? 0), 0), 0);
}

/** Points for one or more numbers per day; a day with nothing known is left out. */
function series(days: DayStats[], pick: (d: DayStats) => (number | null)[]): TimePoint[] {
  return days.map((d) => ({ t: dayToUnix(d.date), v: pick(d) })).filter((p) => p.v.some((v) => v !== null));
}

function Trend({
  title,
  subtitle,
  data,
  names,
  colors,
  stacked,
  format,
  zero,
  wide,
}: {
  title: string;
  subtitle: string;
  data: TimePoint[];
  names: string[];
  colors: string[];
  stacked?: boolean;
  format?: (value: number) => string;
  zero?: boolean;
  /** takes the whole row */
  wide?: boolean;
}) {
  // Nothing at all: the source does not report it, which the note below the page says.
  if (data.length === 0) return null;
  return (
    <Panel title={title} subtitle={subtitle} className={wide ? s.wide : undefined}>
      {data.length > 1 ? (
        <TimeSeriesChart
          daily
          label={title}
          data={stacked ? data.map((p) => ({ t: p.t, v: p.v.map((v) => v ?? 0) })) : data}
          series={names.map((name, i) => ({ name, color: colors[i]! }))}
          stacked={stacked}
          fill={!stacked && names.length === 1}
          format={format}
          zero={zero}
          height={wide ? 260 : undefined}
        />
      ) : (
        <EmptyState title="Not enough data for this range" />
      )}
    </Panel>
  );
}

function Daily({ range }: { range: number }) {
  const today = unixToDay(useNow());
  const midnight = formatClock(dayToUnix(today)).slice(0, 5);
  const from = range === 0 ? "2018-01-01" : unixToDay(dayToUnix(today) - range * 86_400);
  const daily = useDailyStats(from, today);

  if (daily.isLoadingError) return <ErrorState error={daily.error} retry={() => daily.refetch()} />;
  if (!daily.data) return <Skeleton height={620} />;
  // Today is still filling up, so it would draw as a false drop.
  const days = daily.data.filter((d) => d.date < today);

  const txs = days.reduce((a, d) => a + d.txs.total, 0);
  const moved = days.reduce((a, d) => a + BigInt(d.transferred ?? "0"), 0n);
  const active = days.filter((d) => d.activeAddresses !== null);
  const slotted = days.filter((d) => d.missedSlots !== null);
  const missed = slotted.reduce((a, d) => a + d.missedSlots!, 0);
  const produced = slotted.reduce((a, d) => a + d.blocks, 0);
  const byKind = days.some((d) => COMPOSITION_KINDS.some((k) => d.txs[k] !== undefined));
  const sentKinds = SENT_KINDS.filter((k) => countKinds(days, [k]) > 0);
  const upkeep = countKinds(days, UPKEEP_KINDS);
  const upkeepShare = upkeep / Math.max(1, upkeep + countKinds(days, SENT_KINDS));
  const missing = [
    ...(byKind ? [] : ["transaction kinds"]),
    ...(active.length ? [] : ["address activity"]),
    ...(days.some((d) => d.fees !== null) ? [] : ["fees"]),
    ...(slotted.length ? [] : ["missed slots"]),
  ];

  return (
    <>
      <dl className={block.summary}>
        <div>
          <dt>Transactions</dt>
          <dd>{formatCompact(txs)}</dd>
          {byKind && <dd className={block.note}>Nearly all are nodes reporting in</dd>}
        </div>
        <div>
          <dt>FLUX moved</dt>
          <dd>{formatCompact(fluxNumber(moved))}</dd>
          <dd className={block.note}>Change sent back included</dd>
        </div>
        {active.length > 0 && (
          <div>
            <dt>Active addresses a day</dt>
            <dd>{formatCount(Math.round(active.reduce((a, d) => a + d.activeAddresses!, 0) / active.length))}</dd>
          </div>
        )}
        {produced > 0 && (
          <div>
            <dt>Slots missed</dt>
            <dd>{formatPercent(missed / (produced + missed), 2)}</dd>
            <dd className={block.note}>{BLOCK_SECONDS} second turns with no block</dd>
          </div>
        )}
        {byKind && (
          <div>
            <dt>App payments</dt>
            <dd>{formatCompact(countKinds(days, ["app"]))}</dd>
            <dd className={block.note}>To run apps on the Flux cloud</dd>
          </div>
        )}
      </dl>

      <div className={block.grid2}>
        <Trend
          title={byKind ? "Transfers and payments per day" : "Transactions per day"}
          subtitle={
            byKind
              ? `Nodes reporting in, ${formatPercent(upkeepShare, 0)} of all transactions here, are left out`
              : "All transactions, block rewards included"
          }
          data={series(days, (d) => (byKind ? sentKinds.map((k) => d.txs[k] ?? 0) : [d.txs.total]))}
          names={byKind ? sentKinds.map((k) => KIND_LABEL[k]) : ["Transactions"]}
          colors={byKind ? sentKinds.map((k) => KIND_COLOR[k]) : ["var(--viz-1)"]}
          stacked={byKind}
          format={(v) => formatCompact(v)}
          wide
        />
        <Trend
          title="FLUX moved per day"
          subtitle="Change sent back included; shielded amounts cannot be seen"
          data={series(days, (d) => [d.transferred === null ? null : fluxNumber(d.transferred)])}
          names={["FLUX"]}
          colors={["var(--viz-1)"]}
        />
        <Trend
          title="Addresses in use"
          subtitle="Active each day, and seen for the first time"
          data={series(days, (d) => [d.activeAddresses, d.newAddresses])}
          names={["Active", "New"]}
          colors={["var(--viz-1)", "var(--viz-2)"]}
        />
        <Trend
          title="FluxNodes over time"
          subtitle="Confirmed nodes by tier"
          data={series(days, (d) => TIERS.map((t) => d.nodes?.[t] ?? null))}
          names={TIERS.map((t) => TIER_INFO[t].name)}
          colors={TIERS.map((t) => `var(--tier-${t}-ink)`)}
          stacked
          format={(v) => formatCompact(v)}
        />
        {byKind && (
          <Trend
            title="Node starts per day"
            subtitle="Sent when a node joins, or returns after dropping out"
            data={series(days, (d) => [d.txs.start ?? null])}
            names={["Node starts"]}
            colors={[KIND_COLOR.start]}
            format={(v) => formatCount(Math.round(v))}
          />
        )}
        <Trend
          title="Missed slots per day"
          subtitle={`A slot is ${BLOCK_SECONDS} seconds; a missed one produced no block`}
          data={series(days, (d) => [d.missedSlots])}
          names={["Missed slots"]}
          colors={["var(--viz-4)"]}
          format={(v) => formatCount(Math.round(v))}
        />
        <Trend
          title="Shielded FLUX"
          subtitle="Held in the Sapling and Sprout pools"
          data={series(days, (d) =>
            d.supply ? [fluxNumber(d.supply.sapling), fluxNumber(d.supply.sprout)] : [null, null],
          )}
          names={["Sapling", "Sprout"]}
          colors={["var(--viz-3)", "var(--viz-5)"]}
          stacked
        />
        <Trend
          title="Fees per day"
          subtitle="FLUX paid on top of transfers"
          data={series(days, (d) => [d.fees === null ? null : fluxNumber(d.fees)])}
          names={["FLUX"]}
          colors={["var(--viz-1)"]}
          format={(v) => v.toLocaleString("en-US", { maximumFractionDigits: 4 })}
        />
        <Trend
          title="Supply"
          subtitle="All FLUX in existence"
          data={series(days, (d) =>
            d.supply?.transparent
              ? [fluxNumber(addZat(d.supply.transparent, d.supply.sprout, d.supply.sapling))]
              : [null],
          )}
          names={["FLUX"]}
          colors={["var(--viz-1)"]}
          zero={false}
        />
      </div>
      <p className={block.fineprint}>
        Days are counted in UTC{midnight !== "00:00" && `, so each one begins at ${midnight} your time`}.
        {missing.length > 0 &&
          ` This data source does not report ${missing.join(", ")}; a fluxd-rattle node with its explorer index does.`}
      </p>
    </>
  );
}

function TierShares({ stats }: { stats: ProducerStat[] }) {
  const status = useStatus();
  const nodes = status.data?.nodes;
  if (!nodes) return null;
  const allNodes = TIERS.reduce((a, t) => a + nodes[t], 0);
  const allBlocks = stats.reduce((a, p) => a + p.blocks, 0);
  return (
    <table className={s.shares}>
      <thead>
        <tr>
          <th scope="col">Tier</th>
          <th scope="col">Share of nodes</th>
          <th scope="col">Share of blocks</th>
        </tr>
      </thead>
      <tbody>
        {TIERS.map((t) => (
          <tr key={t}>
            <th scope="row">
              <HexMark color={tierColor(t)} /> {TIER_INFO[t].name}
            </th>
            <td>{formatPercent(nodes[t] / Math.max(1, allNodes))}</td>
            <td>
              {formatPercent(
                stats.filter((p) => p.tier === t).reduce((a, p) => a + p.blocks, 0) / Math.max(1, allBlocks),
              )}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function Lottery() {
  const [window, setWindow] = useState<number>(20_160);
  const producers = useProducerStats(window);
  const status = useStatus();
  const nodes = status.data?.nodes;
  const total = nodes ? nodes.cumulus + nodes.nimbus + nodes.stratus : 0;
  const stats = producers.data ?? [];
  const bins = fairnessBins(
    stats.map((p) => p.blocks),
    total,
  );
  const top = [...stats].sort((a, b) => b.blocks - a.blocks).slice(0, 10);
  // Two nodes can report one address; their collateral then tells them apart.
  const shared = new Set(top.filter((p, i) => top.findIndex((q) => q.ip === p.ip) !== i).map((p) => p.ip));

  return (
    <>
      <div className={s.sectionHead}>
        <div>
          <h2>Who produces the blocks</h2>
          <p>
            Every {BLOCK_SECONDS} seconds each node draws a number, and a low enough one makes the next block. Tier does
            not matter: every node has the same chance. Here is how that played out.
          </p>
        </div>
        <Segmented<number> label="Window" value={window} onChange={setWindow} options={WINDOWS} />
      </div>
      {producers.isLoadingError ? (
        <ErrorState error={producers.error} retry={() => producers.refetch()} />
      ) : (
        <div className={block.grid2}>
          <Panel title="Blocks per node" subtitle="Bars are what happened; the white marks are what chance predicts">
            {bins.length > 0 ? <FairnessChart bins={bins} /> : <Skeleton height={260} />}
          </Panel>
          <Panel title="By tier" subtitle="Each tier's share of blocks should match its share of nodes">
            {producers.data ? <TierShares stats={producers.data} /> : <Skeleton height={140} />}
            <h3 className={s.subhead}>Most blocks in the window</h3>
            <RankedBars
              rows={top.map((p) => ({
                key: p.collateral,
                name: (
                  <Link to="/node/$collateral" params={{ collateral: p.collateral }} className="mono">
                    {p.ip ?? shorten(p.collateral)}
                    {p.ip && shared.has(p.ip) && <span className="muted"> ({p.collateral.slice(0, 6)}…)</span>}
                  </Link>
                ),
                value: p.blocks,
                color: p.tier ? `var(--tier-${p.tier}-ink)` : "var(--viz-other)",
              }))}
            />
          </Panel>
        </div>
      )}
    </>
  );
}

export function Observatory() {
  const [range, setRange] = useState<number>(90);
  const { dailyStats, producerStats } = useCapabilities();

  return (
    <div className={shell.page}>
      <PageHeader
        title="Observatory"
        aside={
          dailyStats ? <Segmented<number> label="Range" value={range} onChange={setRange} options={RANGES} /> : null
        }
      >
        How the Flux chain behaves over time: what it carries, who uses it, and how steadily it keeps time.
      </PageHeader>
      {dailyStats ? (
        <Daily range={range} />
      ) : (
        <Panel>
          <NeedsIndex what="Daily history" />
        </Panel>
      )}
      {producerStats && <Lottery />}
    </div>
  );
}
