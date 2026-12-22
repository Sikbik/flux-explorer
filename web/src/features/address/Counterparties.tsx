/** With whom an address dealt, the largest sums first: what came from each and what went to it. */
import { Link } from "@tanstack/react-router";
import { ChevronRight } from "lucide-react";
import { type CSSProperties, Fragment, useState } from "react";
import { useCounterparties } from "@/app/queries";
import { useSource } from "@/app/source";
import { formatCount, zat } from "@/chain/units";
import { useMediaQuery } from "@/lib/hooks";
import { addressLabel } from "@/lib/labels";
import { formatDateTime } from "@/lib/time";
import { FleetMarks, useFleetTallies } from "@/ui/FleetMarks";
import { Amount, Button, cx, EmptyState, ErrorState, Skeleton, shorten, TimeAgo } from "@/ui/primitives";
import table from "@/ui/table.module.css";
import block from "../block/block.module.css";
import { usePairHistory } from "../constellation/usePairHistory";
import s from "./address.module.css";

/** A sum over a bar that compares it with the largest sum in the list. */
function Side({ value, largest, color }: { value: string; largest: bigint; color: string }) {
  const amount = zat(value);
  if (amount === 0n) return <span className="muted">–</span>;
  const share = Number((amount * 10_000n) / largest) / 10_000;
  return (
    <span className={s.side} style={{ "--share": share, "--side": color } as CSSProperties}>
      <Amount value={value} compact unit={false} />
    </span>
  );
}

/** Every payment between the two, from all of history, under the row it was opened from. */
function PairPayments({ address, other }: { address: string; other: string }) {
  const history = usePairHistory(address, other);
  if (history.isPending) return <Skeleton height={120} />;
  if (history.isError && !history.data) return <ErrorState error={history.error} retry={() => history.refetch()} />;
  const pages = history.data.pages;
  const items = pages.flatMap((page) => page.items);
  const { received, sent, txCount } = pages[0]!;
  return (
    <div className={s.pair}>
      <p className={s.pairSum}>
        In all of history: <Amount value={received} unit={false} /> FLUX received from them and{" "}
        <Amount value={sent} unit={false} /> FLUX sent to them, in {formatCount(txCount)}{" "}
        {txCount === 1 ? "transaction" : "transactions"}.
      </p>
      <ul className={s.pairList}>
        {items.map((tx) => (
          <li key={tx.txid}>
            <Link to="/tx/$txid" params={{ txid: tx.txid }}>
              {formatDateTime(tx.time)}
            </Link>
            {tx.sent !== "0" ? (
              <Amount exact value={`-${tx.sent}`} sign tone unit={false} />
            ) : (
              <Amount exact value={tx.received} sign tone unit={false} />
            )}
          </li>
        ))}
      </ul>
      <div className={s.pairActions}>
        {history.hasNextPage && (
          <Button small onClick={() => history.fetchNextPage()} disabled={history.isFetchingNextPage}>
            {history.isFetchingNextPage ? "Loading…" : "Show older"}
          </Button>
        )}
        <Link to="/constellation/$address" params={{ address }} search={{ star: other }}>
          See the two on the map
        </Link>
      </div>
    </div>
  );
}

export function Counterparties({ address }: { address: string }) {
  const query = useCounterparties(address);
  const fleets = useFleetTallies();
  const pairs = useSource().capabilities?.pairHistory ?? false;
  const [open, setOpen] = useState<string | null>(null);
  // A narrow table shows three of its six columns, and a row across it must span as many as there are.
  const narrow = useMediaQuery("(max-width: 720px)");
  if (query.isPending) return <Skeleton height={220} />;
  if (query.isError && !query.data) return <ErrorState error={query.error} retry={() => query.refetch()} />;
  const pages = query.data?.pages ?? [];
  const items = pages.flatMap((page) => page.items);
  const { total = 0, txs = 0, complete = true } = pages[0] ?? {};
  if (items.length === 0) {
    return (
      <EmptyState title={complete ? "It has dealt with nobody else" : "Nobody else in its newest transactions"}>
        {complete ? "Every transaction here is a block reward, or moves its own money." : undefined}
      </EmptyState>
    );
  }
  let largest = 1n;
  for (const c of items) {
    for (const value of [zat(c.received), zat(c.sent)]) if (value > largest) largest = value;
  }

  return (
    <>
      <div className={table.scroll}>
        <table className={table.table}>
          <thead>
            <tr>
              <th scope="col">Address</th>
              <th scope="col" className={table.right}>
                Received
              </th>
              <th scope="col" className={table.right}>
                Sent
              </th>
              <th scope="col" className={cx(table.right, table.hideSm)}>
                Together
              </th>
              <th scope="col" className={table.hideSm}>
                First
              </th>
              <th scope="col" className={table.hideSm}>
                Last
              </th>
            </tr>
          </thead>
          <tbody>
            {items.map((c) => (
              <Fragment key={c.address}>
                <tr>
                  <td>
                    {pairs && (
                      <button
                        type="button"
                        className={s.disclose}
                        aria-expanded={open === c.address}
                        aria-label={`Payments with ${shorten(c.address, 8, 5)}`}
                        onClick={() => setOpen((shown) => (shown === c.address ? null : c.address))}
                      >
                        <ChevronRight size={14} aria-hidden="true" />
                      </button>
                    )}
                    <Link to="/address/$address" params={{ address: c.address }} className="mono">
                      {shorten(c.address, 8, 5)}
                    </Link>
                    {addressLabel(c.address) && <span className={s.knownAs}>{addressLabel(c.address)}</span>}
                    <FleetMarks tally={fleets.get(c.address)} />
                  </td>
                  <td className={table.right}>
                    <Side value={c.received} largest={largest} color="var(--viz-1)" />
                  </td>
                  <td className={table.right}>
                    <Side value={c.sent} largest={largest} color="var(--viz-2)" />
                  </td>
                  <td className={cx(table.right, table.hideSm)}>{formatCount(c.txCount)}</td>
                  <td className={table.hideSm}>
                    <TimeAgo time={c.firstSeen.time} className="muted" />
                  </td>
                  <td className={table.hideSm}>
                    <TimeAgo time={c.lastSeen.time} className="muted" />
                  </td>
                </tr>
                {open === c.address && (
                  <tr className={s.pairRow}>
                    <td colSpan={narrow ? 3 : 6}>
                      <PairPayments address={address} other={c.address} />
                    </td>
                  </tr>
                )}
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>
      {query.hasNextPage && (
        <div className={table.more}>
          <Button onClick={() => query.fetchNextPage()} disabled={query.isFetchingNextPage}>
            {query.isFetchingNextPage ? "Loading…" : "Show more"}
          </Button>
        </div>
      )}
      <p className={block.fineprint}>
        {total > items.length
          ? `The largest ${formatCount(items.length)} of ${formatCount(total)} addresses, from `
          : "From "}
        {complete ? "its whole history" : `its newest ${formatCount(txs)} transactions`}, block rewards aside. Where
        several addresses paid together, each one's share is an estimate.{" "}
        <Link to="/constellation/$address" params={{ address }}>
          See them on the map
        </Link>
      </p>
    </>
  );
}
