/** Writes an address's history as a CSV file for tax software. It is all done in the browser. */
import { useEffect, useRef, useState } from "react";
import { usePriceSite } from "@/app/prices";
import { useSource } from "@/app/source";
import { formatCount, formatFlux } from "@/chain/units";
import type { AddressSummary } from "@/data/contract";
import { loadPrices } from "@/prices/client";
import { Button, Segmented } from "@/ui/primitives";
import { ALL_TIME, type Collected, collect, type Progress, type Range } from "./collect";
import { combineRewards, priced } from "./entries";
import s from "./export.module.css";
import { FORMATS, type FormatId, toCsv } from "./formats";

/** The most transactions that are read from APIs everyone shares. */
const MOST_FROM_PUBLIC = 2_000;

interface Saved {
  name: string;
  rows: number;
  rewards: bigint;
  /** in US dollars, if every reward could be priced */
  rewardValue: number | null;
  unpriced: number;
  priceSource: string | null;
  adds: Collected["adds"];
}

type State =
  | { step: "idle" }
  | { step: "reading"; progress: Progress | null }
  | { step: "saved"; saved: Saved }
  | { step: "empty" }
  | { step: "failed"; message: string };

const yearRange = (year: number): Range => ({ from: Date.UTC(year, 0, 1) / 1000, to: Date.UTC(year + 1, 0, 1) / 1000 });

/** The years the address was active in, newest first. */
function yearsOf({ firstSeen, lastSeen }: AddressSummary): number[] {
  if (!firstSeen || !lastSeen) return [];
  const first = new Date(firstSeen.time * 1000).getUTCFullYear();
  const last = new Date(lastSeen.time * 1000).getUTCFullYear();
  return Array.from({ length: last - first + 1 }, (_, i) => last - i);
}

function download(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  // The browser may still be reading it.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

const dollars = (value: number) => value.toLocaleString("en-US", { style: "currency", currency: "USD" });

function reading(progress: Progress | null): string {
  if (!progress) return "Reading…";
  const of = progress.total === null ? "" : ` of ${formatCount(progress.total)}`;
  return progress.stage === "history"
    ? `Reading ${formatCount(progress.done)}${of} transactions`
    : `Looking up fees: ${formatCount(progress.done)}${of}`;
}

export function ExportPanel({
  address,
  summary,
  rewards,
}: {
  address: string;
  summary: AddressSummary;
  /** whether block rewards are among its transactions */
  rewards: boolean;
}) {
  const source = useSource();
  const priceSite = usePriceSite();
  const [format, setFormat] = useState<FormatId>("koinly");
  /** 0 is every year */
  const [year, setYear] = useState(0);
  const [daily, setDaily] = useState(false);
  const [state, setState] = useState<State>({ step: "idle" });
  const abort = useRef<AbortController | null>(null);
  useEffect(() => () => abort.current?.abort(), []);
  const chosen = FORMATS.find((f) => f.id === format)!;

  if (source.id === "public" && summary.txCount > MOST_FROM_PUBLIC) {
    return (
      <div className={s.panel}>
        <p className={s.status}>
          This address has {formatCount(summary.txCount)} transactions, too many to read from the public APIs without
          straining them. The explorer's own node can export it.
        </p>
      </div>
    );
  }

  async function save() {
    const controller = new AbortController();
    abort.current = controller;
    const { signal } = controller;
    setState({ step: "reading", progress: null });
    try {
      const range = year === 0 ? ALL_TIME : yearRange(year);
      const show = (progress: Progress) => setState({ step: "reading", progress });
      const { entries, adds } = await collect(source, address, range, show, signal);
      if (entries.length === 0) {
        setState({ step: "empty" });
        return;
      }
      // Without prices the file still has every amount. The simulation's FLUX is worth nothing.
      const times = entries.map((e) => e.time);
      const prices = source.id === "demo" ? null : await loadPrices(times, signal).catch(() => null);
      signal.throwIfAborted();
      const each = priced(entries, prices);
      const rows = daily ? combineRewards(each) : each;
      const name = `flux-${address.slice(0, 8)}-${year || "all-years"}-${format}.csv`;
      download(name, toCsv(chosen, rows));
      const got = rows.filter((e) => e.type === "reward");
      setState({
        step: "saved",
        saved: {
          name,
          rows: rows.length,
          rewards: got.reduce((sum, e) => sum + e.amount, 0n),
          rewardValue: got.every((e) => e.value !== null) ? got.reduce((sum, e) => sum + e.value!, 0) : null,
          unpriced: prices ? rows.filter((e) => e.value === null).length : 0,
          priceSource: prices?.source ?? null,
          adds,
        },
      });
    } catch (error) {
      if (signal.aborted) setState({ step: "idle" });
      else setState({ step: "failed", message: error instanceof Error ? error.message : String(error) });
    }
  }

  const busy = state.step === "reading";
  const years = yearsOf(summary);
  return (
    <div className={s.panel}>
      <div className={s.row}>
        <span className={s.name}>For</span>
        <Segmented<FormatId>
          label="Tax software"
          value={format}
          onChange={setFormat}
          options={FORMATS.map((f) => ({ value: f.id, label: f.label }))}
        />
        <p className={s.hint}>{chosen.about}</p>
      </div>
      <div className={s.row}>
        <span className={s.name}>Years</span>
        <Segmented<number>
          label="Years"
          value={year}
          onChange={setYear}
          options={[{ value: 0, label: "All" }, ...years.map((y) => ({ value: y, label: String(y) }))]}
        />
        <p className={s.hint}>Take all years the first time: tax tools need the whole history to work out costs.</p>
      </div>
      {rewards && (
        <label className={s.check}>
          <input type="checkbox" checked={daily} onChange={(e) => setDaily(e.target.checked)} />
          <span>
            One row per day for block rewards <span className={s.hint}>(tax tools often charge by the row)</span>
          </span>
        </label>
      )}
      <div className={s.row}>
        {busy ? (
          <>
            <Button small onClick={() => abort.current?.abort()}>
              Stop
            </Button>
            <span className={s.status} aria-live="polite">
              {reading(state.progress)}
            </span>
          </>
        ) : (
          <Button small variant="primary" onClick={save}>
            Download CSV
          </Button>
        )}
      </div>
      <div className={s.result} aria-live="polite">
        {state.step === "empty" && <p>There are no transactions in {year}.</p>}
        {state.step === "failed" && <p className={s.warn}>The export failed: {state.message}</p>}
        {state.step === "saved" && <Summary saved={state.saved} />}
      </div>
      <p className={s.hint}>
        If you have more than one address, give each its own wallet in your tax tool, so that moves between them are not
        counted as sales. Times are UTC.{" "}
        {priceSite ? (
          <>
            Prices are in US dollars, one for every five minutes, from{" "}
            <a href={priceSite.origin} rel="noreferrer" target="_blank">
              {priceSite.host}
            </a>
            , which is asked only for the months an export covers.
          </>
        ) : (
          "This explorer has no prices, so the file has amounts only."
        )}{" "}
        Check the file against your own records; this is not tax advice.
      </p>
    </div>
  );
}

function Summary({ saved }: { saved: Saved }) {
  return (
    <>
      <p>
        Saved <span className="mono">{saved.name}</span> with {formatCount(saved.rows)}{" "}
        {saved.rows === 1 ? "row" : "rows"}.
      </p>
      {saved.rewards > 0n && (
        <p>
          Block rewards: {formatFlux(saved.rewards, { decimals: 8 })} FLUX
          {saved.rewardValue === null ? "." : `, worth ${dollars(saved.rewardValue)} when they arrived.`}
        </p>
      )}
      {saved.adds &&
        (saved.adds.matches ? (
          <p className={s.ok}>It adds up to the balance, {formatFlux(saved.adds.balance, { decimals: 8 })} FLUX.</p>
        ) : (
          <p className={s.warn}>
            It does not add up to the balance of {formatFlux(saved.adds.balance, { decimals: 8 })} FLUX. Try again, and
            check the file before relying on it.
          </p>
        ))}
      {saved.priceSource === null && <p>There are no prices in it, only amounts.</p>}
      {saved.unpriced > 0 && (
        <p className={s.warn}>
          {formatCount(saved.unpriced)} {saved.unpriced === 1 ? "row has" : "rows have"} no price near their time.
        </p>
      )}
    </>
  );
}
