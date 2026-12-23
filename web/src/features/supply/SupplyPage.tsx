/** Where FLUX is, how fast new FLUX is made, and what running a node earns. */
import { usePriceNow } from "@/app/prices";
import { useStatus } from "@/app/queries";
import shell from "@/app/shell.module.css";
import {
  BLOCK_SECONDS,
  dailyEarnings,
  devRewardAt,
  MAX_REDUCTIONS,
  mintedBetween,
  nextReduction,
  PON_HEIGHT,
  REDUCTION_INTERVAL,
  reductionSchedule,
  subsidyAt,
  TIER_INFO,
  tierRewardAt,
} from "@/chain/protocol";
import { addZat, fluxNumber, formatCount, formatFlux, formatPercent } from "@/chain/units";
import { TIERS } from "@/data/contract";
import { formatDate, formatDuration } from "@/lib/time";
import { formatUsd, usdOf, worth } from "@/prices/daily";
import { PageHeader } from "@/ui/PageHeader";
import { Amount, cx, ErrorState, HexMark, Meter, Panel, Skeleton, tierColor } from "@/ui/primitives";
import table from "@/ui/table.module.css";
import { type TimePoint, TimeSeriesChart } from "@/viz/TimeSeriesChart";
import block from "../block/block.module.css";
import { PricePanel } from "./PricePanel";
import s from "./supply.module.css";

const BLOCKS_PER_DAY = BigInt(86_400 / BLOCK_SECONDS);

export function SupplyPage() {
  const status = useStatus();
  const data = status.data;
  const price = usePriceNow();

  if (!data) {
    return (
      <div className={shell.page}>
        <PageHeader title="Supply" />
        {status.isError ? (
          <ErrorState error={status.error} retry={() => status.refetch()} />
        ) : (
          <Skeleton height={480} />
        )}
      </div>
    );
  }

  const { height, time, supply, nodes } = data;
  const total = supply.transparent ? addZat(supply.transparent, supply.sprout, supply.sapling) : null;
  // Null before proof of node, which a syncing node has not reached yet.
  const perBlock = subsidyAt(height + 1);
  const cut = nextReduction(height);
  /** Expected time of a future block; missed slots would push it a little later. */
  const timeOf = (h: number) => time + (h - height) * BLOCK_SECONDS;

  const reductions = reductionSchedule();
  const rewardSteps: TimePoint[] = [
    { t: timeOf(PON_HEIGHT), v: [fluxNumber(subsidyAt(PON_HEIGHT)!)] },
    ...reductions.map((r) => ({ t: timeOf(r.height), v: [fluxNumber(r.after)] })),
    { t: timeOf(PON_HEIGHT + (MAX_REDUCTIONS + 5) * REDUCTION_INTERVAL), v: [fluxNumber(reductions.at(-1)!.after)] },
  ];
  // Supply a year apart, from the first proof-of-node year on, measured from the tip.
  const yearly = Array.from({ length: 26 }, (_, i) => PON_HEIGHT + i * REDUCTION_INTERVAL);
  const points = [...new Set([...yearly, height])].sort((a, b) => a - b);
  const projected: TimePoint[] = points.map((h) => {
    const delta = h >= height ? mintedBetween(height, h) : -mintedBetween(h, height);
    const value = total !== null ? total + delta : mintedBetween(PON_HEIGHT - 1, h);
    return { t: timeOf(h), v: [fluxNumber(value)] };
  });

  return (
    <div className={shell.page}>
      <PageHeader title="Supply">
        Since proof of node, new FLUX comes only from block rewards, and the reward falls by a tenth every year.
      </PageHeader>

      <dl className={block.summary}>
        <div>
          <dt>Supply</dt>
          <dd>{total !== null ? <Amount value={total} compact unit={false} /> : "Not known"}</dd>
          {total !== null && price !== null && <dd className={block.note}>{worth(total, price)}</dd>}
        </div>
        <div>
          <dt>Shielded</dt>
          <dd>
            <Amount value={addZat(supply.sapling, supply.sprout)} compact unit={false} />
          </dd>
        </div>
        <div>
          <dt>New per block</dt>
          <dd>{perBlock !== null ? <Amount value={perBlock} unit={false} /> : "Not yet"}</dd>
        </div>
        <div>
          <dt>New per day</dt>
          <dd>{perBlock !== null ? <Amount value={perBlock * BLOCKS_PER_DAY} unit={false} /> : "Not yet"}</dd>
          {perBlock !== null && price !== null && (
            <dd className={block.note}>{worth(perBlock * BLOCKS_PER_DAY, price)}</dd>
          )}
        </div>
        <div>
          <dt>Next cut in</dt>
          <dd>{cut ? formatDuration(cut.secondsAway).split(" ").slice(0, 2).join(" ") : "None left"}</dd>
        </div>
      </dl>

      <div className={block.grid2}>
        <Panel title="Block reward over time" subtitle="FLUX per block. A tenth less each year, twenty times.">
          <TimeSeriesChart
            label="Block reward over time, FLUX per block"
            data={rewardSteps}
            series={[{ name: "FLUX per block", color: "var(--viz-1)" }]}
            step
            fill
            zero
            format={(v) => formatFlux(String(Math.round(v * 1e8)), { decimals: 2 })}
            formatX={formatDate}
            markers={[{ t: time, label: "Now" }]}
          />
        </Panel>
        {/* Before proof of node the schedule says nothing about what mining still made. */}
        {height >= PON_HEIGHT && (
          <Panel
            title={total !== null ? "Supply ahead" : "FLUX made since proof of node"}
            subtitle="Following the reward schedule; dates assume no missed slots"
          >
            <TimeSeriesChart
              label="Projected supply, FLUX"
              data={projected}
              series={[{ name: "FLUX", color: "var(--viz-3)" }]}
              fill
              zero={false}
              format={(v) => formatFlux(String(Math.round(v * 1e8)), { compact: true, decimals: 0 })}
              formatX={formatDate}
              markers={[{ t: time, label: "Now" }]}
            />
          </Panel>
        )}
      </div>

      <PricePanel />

      {perBlock !== null && (
        <Panel
          flush
          title="What a node earns"
          subtitle={
            price === null
              ? "From today's queue lengths and reward, before hosting costs"
              : "From today's queue lengths, reward and price, before hosting costs"
          }
        >
          <div className={table.scroll}>
            <table className={table.table}>
              <thead>
                <tr>
                  <th scope="col">Tier</th>
                  <th scope="col" className={cx(table.right, table.hideUnder560)}>
                    Nodes
                  </th>
                  <th scope="col" className={table.right}>
                    Per payment
                  </th>
                  <th scope="col" className={cx(table.right, table.hideSm, table.hideUnder900)}>
                    Payments a month
                  </th>
                  <th scope="col" className={table.right}>
                    FLUX a year
                  </th>
                  {price !== null && (
                    <th scope="col" className={cx(table.right, table.hideUnder560)}>
                      Worth a month
                    </th>
                  )}
                  <th scope="col" className={cx(table.right, table.hideSm)}>
                    Return a year
                  </th>
                </tr>
              </thead>
              <tbody>
                {TIERS.map((t) => {
                  const yearly = dailyEarnings(height, t, nodes) * 365n;
                  return (
                    <tr key={t}>
                      <th scope="row" className={s.tier}>
                        <span className={s.tierName}>
                          <HexMark color={tierColor(t)} />
                          {TIER_INFO[t].name}
                          <span className={cx("muted", s.collateral)}>
                            {formatFlux(TIER_INFO[t].collateral)} FLUX collateral
                            {price !== null && `, ${worth(TIER_INFO[t].collateral, price)}`}
                          </span>
                        </span>
                      </th>
                      <td className={cx(table.right, table.hideUnder560)}>{formatCount(nodes[t])}</td>
                      <td className={table.right}>
                        <Amount value={tierRewardAt(height + 1, t)!} unit={false} />
                      </td>
                      <td className={cx(table.right, table.hideSm, table.hideUnder900)}>
                        {nodes[t] > 0 ? (Number(BLOCKS_PER_DAY * 30n) / nodes[t]).toFixed(1) : "None"}
                      </td>
                      <td className={table.right}>{nodes[t] > 0 ? <Amount value={yearly} unit={false} /> : "None"}</td>
                      {price !== null && (
                        <td className={cx(table.right, table.hideUnder560)}>
                          {nodes[t] > 0 ? formatUsd(usdOf(yearly / 12n, price)) : "None"}
                        </td>
                      )}
                      <td className={cx(table.right, table.hideSm)}>
                        {nodes[t] > 0
                          ? formatPercent(fluxNumber(yearly) / fluxNumber(TIER_INFO[t].collateral))
                          : "None"}
                      </td>
                    </tr>
                  );
                })}
                <tr>
                  <th scope="row" className={s.tier}>
                    <span className={s.tierName}>
                      <HexMark color="var(--viz-other)" />
                      Dev fund
                    </span>
                  </th>
                  <td className={table.hideUnder560} />
                  <td className={table.right}>
                    <Amount value={devRewardAt(height + 1)!} unit={false} />
                  </td>
                  <td className={cx(table.hideSm, table.hideUnder900)} />
                  <td className={table.right}>
                    <Amount value={devRewardAt(height + 1)! * BLOCKS_PER_DAY * 365n} compact unit={false} />
                  </td>
                  {price !== null && <td className={table.hideUnder560} />}
                  <td className={table.hideSm} />
                </tr>
              </tbody>
            </table>
          </div>
        </Panel>
      )}

      <Panel flush title="The schedule" subtitle="Every cut to the block reward, past and to come">
        <div className={table.scroll}>
          <table className={table.table}>
            <thead>
              <tr>
                <th scope="col">Cut</th>
                <th scope="col">Block</th>
                <th scope="col" className={table.hideSm}>
                  About
                </th>
                <th scope="col" className={table.right}>
                  Reward after
                </th>
                <th scope="col" className={cx(table.hideSm, s.barHead)}>
                  Against the first
                </th>
              </tr>
            </thead>
            <tbody>
              {reductions.map((r) => (
                <tr key={r.index} className={cx(r.height <= height && s.past, cut?.index === r.index && s.next)}>
                  <td>{r.index}</td>
                  <td className="num">{formatCount(r.height)}</td>
                  <td className={table.hideSm}>{formatDate(timeOf(r.height))}</td>
                  <td className={table.right}>
                    <Amount value={r.after} unit={false} />
                  </td>
                  <td className={table.hideSm}>
                    <Meter
                      fraction={fluxNumber(r.after) / fluxNumber(subsidyAt(PON_HEIGHT)!)}
                      label={`Reward after cut ${r.index}`}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Panel>
      <p className={block.fineprint}>
        After the twentieth cut the reward stays where it is. Fees are paid on top of the reward and create no new FLUX.
      </p>
    </div>
  );
}
