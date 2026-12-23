/** The price of FLUX over time, from the price service. */
import { useRouterState } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { useDailyPrices, usePriceSite } from "@/app/prices";
import { formatDate } from "@/lib/time";
import { changeSince, dailyPoints, formatPrice, highestPrice, latestPrice } from "@/prices/daily";
import { Change, Panel, Segmented } from "@/ui/primitives";
import { TimeSeriesChart } from "@/viz/TimeSeriesChart";
import s from "./supply.module.css";

const RANGES = [
  { value: 30, label: "30 days" },
  { value: 365, label: "1 year" },
  { value: 0, label: "All" },
] as const;

const SINCE = [
  { days: 7, label: "In 7 days" },
  { days: 30, label: "In 30 days" },
  { days: 365, label: "In a year" },
];

export function PricePanel() {
  const daily = useDailyPrices().data;
  const site = usePriceSite();
  const [range, setRange] = useState<number>(365);
  const price = daily ? latestPrice(daily) : null;
  // A link to the price shows it once the chart is there, which may be after the page is.
  const hash = useRouterState({ select: (state) => state.location.hash });
  const anchor = useRef<HTMLDivElement>(null);
  const ready = price !== null;
  useEffect(() => {
    if (hash === "price" && ready) anchor.current?.scrollIntoView();
  }, [hash, ready]);
  if (!daily || price === null) return null;
  const high = highestPrice(daily)!;
  const points = dailyPoints(daily);
  return (
    // The home page's price line and the search lead here.
    <div id="price" ref={anchor} className={s.anchor}>
      <Panel
        title="Price"
        subtitle={
          <>
            One FLUX in US dollars at the end of each day (UTC)
            {site && (
              <>
                , from{" "}
                <a href={site.origin} rel="noreferrer" target="_blank">
                  {site.host}
                </a>
              </>
            )}
          </>
        }
        actions={<Segmented<number> label="Range" value={range} onChange={setRange} options={RANGES} />}
      >
        <dl className={s.figures}>
          <div>
            <dt>Now</dt>
            <dd>{formatPrice(price)}</dd>
          </div>
          {SINCE.map(({ days, label }) => {
            const by = changeSince(daily, days);
            return by === null ? null : (
              <div key={days}>
                <dt>{label}</dt>
                <dd>
                  <Change by={by} />
                </dd>
              </div>
            );
          })}
          <div>
            <dt>Highest since {formatDate(daily.from * 86_400).replace(/^\d+ /, "")}</dt>
            <dd title={formatDate(high.time)}>{formatPrice(high.price)}</dd>
          </div>
        </dl>
        <TimeSeriesChart
          label="Price of one FLUX in US dollars"
          data={range ? points.slice(-range) : points}
          series={[{ name: "A FLUX", color: "var(--viz-1)" }]}
          zero={false}
          height={240}
          format={formatPrice}
          formatX={formatDate}
        />
      </Panel>
    </div>
  );
}
