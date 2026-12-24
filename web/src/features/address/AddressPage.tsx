import { Link, useParams } from "@tanstack/react-router";
import { CircleDashed } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { usePriceNow } from "@/app/prices";
import {
  type HistoryView,
  useAddress,
  useAddressTxs,
  useBalanceHistory,
  useBalanceTrail,
  useCapabilities,
  useIndexMissing,
  useUtxos,
} from "@/app/queries";
import shell from "@/app/shell.module.css";
import { useSource } from "@/app/source";
import { transparentKind } from "@/chain/address";
import { TIER_INFO, tiersPaid } from "@/chain/protocol";
import { formatCount, formatFlux, zat } from "@/chain/units";
import { type AddressSummary, type AddressTx, SourceError } from "@/data/contract";
import { addressLabel } from "@/lib/labels";
import { describeTime, formatDateTime } from "@/lib/time";
import { formatPrice, worth } from "@/prices/daily";
import { Fold } from "@/ui/Fold";
import { NeedsIndex } from "@/ui/NeedsIndex";
import { PageHeader } from "@/ui/PageHeader";
import {
  Amount,
  Badge,
  Button,
  cx,
  EmptyState,
  ErrorState,
  Hash,
  HexMark,
  isUnsupported,
  KindChip,
  Panel,
  Segmented,
  Skeleton,
  shorten,
  TimeAgo,
  tierColor,
} from "@/ui/primitives";
import table from "@/ui/table.module.css";
import { TimeSeriesChart } from "@/viz/TimeSeriesChart";
import block from "../block/block.module.css";
import { ConstellationPreview } from "../constellation/ConstellationPreview";
import s from "./address.module.css";
import { Counterparties } from "./Counterparties";
import { ExportPanel } from "./export/ExportPanel";
import { Fleet, useFleet } from "./Fleet";
import { ParallelAssets } from "./ParallelAssets";
import { recorded, trail } from "./trail";

/** Pages of 100 transactions the balance chart reads on its own, and more for each step further back. */
const TRAIL_PAGES = { public: 2, other: 10 };

/**
 * The balance over time: as the source keeps it, or walked back over as much history as has been read, more of
 * which is read on its own up to a limit. `shown` are the transactions of the table, whose balances the walk
 * gives.
 */
function useTrail(address: string, summary: AddressSummary | undefined, shown: readonly AddressTx[]) {
  const source = useSource();
  const capabilities = useCapabilities();
  const history = useBalanceHistory(address);
  const walking = !capabilities.balanceHistory || history.isError;
  const query = useBalanceTrail(address, walking);
  const step = source.id === "public" ? TRAIL_PAGES.public : TRAIL_PAGES.other;
  const [steps, setSteps] = useState(1);
  const pages = query.data?.pages.length ?? 0;
  const { hasNextPage, isFetching, isError, fetchNextPage } = query;
  const reading = walking && pages < steps * step && hasNextPage && !isError;

  useEffect(() => {
    if (reading && !isFetching) void fetchNextPage();
  }, [reading, isFetching, fetchNextPage]);

  const items = useMemo(
    () => (walking ? (query.data?.pages.flatMap((p) => p.items) ?? []) : shown),
    [walking, query.data, shown],
  );
  const walked = useMemo(
    () => (summary ? trail(summary, items, Math.floor(Date.now() / 1000)) : null),
    [summary, items],
  );
  const kept = useMemo(
    () =>
      history.data && summary
        ? recorded(history.data.items, summary.firstSeen?.time ?? null, Math.floor(Date.now() / 1000))
        : undefined,
    [history.data, summary],
  );

  if (!walking) {
    return {
      walking,
      points: kept,
      after: walked?.after,
      complete: history.data?.complete,
      read: items.length,
      reading: history.isPending,
      further: null,
    };
  }
  return {
    walking,
    ...walked,
    complete: undefined,
    read: items.length,
    reading: reading || query.isPending,
    further: hasNextPage ? () => setSteps((n) => n + 1) : null,
  };
}

/** What a block reward paid this address for, which the kind beside it does not say. */
function Reward({ tx }: { tx: AddressTx }) {
  const tiers = tx.height === null ? null : tiersPaid(tx.height, BigInt(tx.delta));
  if (!tiers) return <span className="muted">Block reward</span>;
  return (
    <span className={s.reward}>
      {tiers.map((tier) => (
        <HexMark key={tier} color={tierColor(tier)} />
      ))}
      {tiers.map((tier) => TIER_INFO[tier].name).join(" and ")}
      <span className="muted">node payout</span>
    </span>
  );
}

/** `after` is the balance after each transaction; a filtered history has none. */
function TransactionsTable({ txs, after }: { txs: AddressTx[]; after: Map<string, bigint> | null }) {
  return (
    <div className={table.scroll}>
      <table className={table.table}>
        <thead>
          <tr>
            <th scope="col">When</th>
            <th scope="col">Transaction</th>
            {/* The kind is what a table of this width can do without: large balances need the room. */}
            <th scope="col" className={table.hideUnder760}>
              Kind
            </th>
            <th scope="col" className={table.hideSm}>
              With
            </th>
            <th scope="col" className={table.right}>
              Change
            </th>
            {after && (
              <th scope="col" className={cx(table.right, table.hideSm)}>
                Balance
              </th>
            )}
          </tr>
        </thead>
        <tbody>
          {txs.map((tx) => (
            <tr key={tx.txid}>
              <td>
                <span title={describeTime(tx.time)}>
                  {tx.height === null ? (
                    <span className={s.pending}>Pending</span>
                  ) : (
                    <TimeAgo time={tx.time} className="muted" />
                  )}
                </span>
              </td>
              <td>
                <Link to="/tx/$txid" params={{ txid: tx.txid }} className="mono">
                  {shorten(tx.txid, 10, 6)}
                </Link>
              </td>
              <td className={table.hideUnder760}>
                <KindChip kind={tx.kind} />
              </td>
              <td className={table.hideSm}>
                {tx.kind === "coinbase" ? (
                  <Reward tx={tx} />
                ) : tx.counterparties.length === 0 ? (
                  <span className="muted">Itself or shielded</span>
                ) : (
                  <span className={s.counterparties}>
                    <Link to="/address/$address" params={{ address: tx.counterparties[0]! }} className="mono">
                      {shorten(tx.counterparties[0]!, 8, 5)}
                    </Link>
                    {tx.counterparties.length > 1 && <span className="muted">+{tx.counterparties.length - 1}</span>}
                  </span>
                )}
              </td>
              <td className={table.right}>
                <Amount exact value={tx.delta} sign tone unit={false} />
              </td>
              {after && (
                <td className={cx(table.right, table.hideSm)}>
                  {after.has(tx.txid) && <Amount exact value={after.get(tx.txid)!} unit={false} />}
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Utxos({ address }: { address: string }) {
  const utxos = useUtxos(address, true);
  const items = utxos.data?.pages.flatMap((p) => p.items) ?? [];
  if (utxos.isPending) return <Skeleton height={160} />;
  if (utxos.isLoadingError) {
    return utxos.error instanceof SourceError && utxos.error.kind === "unsupported" ? (
      <EmptyState title="Unspent outputs are not available from this data source" />
    ) : (
      <ErrorState error={utxos.error} retry={() => utxos.refetch()} />
    );
  }
  if (items.length === 0) return <EmptyState title="No unspent outputs" />;
  return (
    <>
      <div className={table.scroll}>
        <table className={table.table}>
          <thead>
            <tr>
              <th scope="col">Output</th>
              <th scope="col">Block</th>
              <th scope="col" className={table.hideSm}>
                Source
              </th>
              <th scope="col" className={table.right}>
                FLUX
              </th>
            </tr>
          </thead>
          <tbody>
            {items.map((u) => (
              <tr key={`${u.txid}:${u.vout}`}>
                <td>
                  <Link to="/tx/$txid" params={{ txid: u.txid }} className="mono">
                    {shorten(u.txid, 10, 6)}
                  </Link>
                  <span className="muted mono">:{u.vout}</span>
                </td>
                <td>
                  <Link to="/block/$id" params={{ id: String(u.height) }}>
                    {formatCount(u.height)}
                  </Link>
                </td>
                <td className={table.hideSm}>
                  <span className="muted">{u.coinbase ? "Block reward" : "Payment"}</span>
                </td>
                <td className={table.right}>
                  <Amount exact value={u.value} unit={false} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {utxos.isFetchNextPageError && <ErrorState error={utxos.error} retry={() => utxos.fetchNextPage()} />}
      {utxos.hasNextPage && !utxos.isFetchNextPageError && (
        <div className={table.more}>
          <Button onClick={() => utxos.fetchNextPage()} disabled={utxos.isFetchingNextPage}>
            Load more
          </Button>
        </div>
      )}
    </>
  );
}

/** How far a filtered history is read on its own while it has little to show. */
const FOLLOW = { rows: 10, pages: 8 };

/** The history, whole or with block rewards left out or alone. */
function History({
  address,
  after,
  paysRewards,
  summary,
}: {
  address: string;
  after: Map<string, bigint>;
  paysRewards: boolean;
  summary: AddressSummary | undefined;
}) {
  const [view, setView] = useState<HistoryView>("all");
  const [exporting, setExporting] = useState(false);
  const txs = useAddressTxs(address, view);
  const items = txs.data?.pages.flatMap((p) => p.items) ?? [];
  const pages = txs.data?.pages.length ?? 0;
  const { hasNextPage, isFetching, fetchNextPage } = txs;

  // A filtered page can be nearly empty though there is more, so a few further ones are fetched at once.
  useEffect(() => {
    if (view !== "all" && hasNextPage && !isFetching && items.length < FOLLOW.rows && pages < FOLLOW.pages) {
      void fetchNextPage();
    }
  }, [view, hasNextPage, isFetching, items.length, pages, fetchNextPage]);

  return (
    <>
      <div className={s.filter}>
        {(paysRewards || view !== "all") && (
          <Segmented<HistoryView>
            label="Show"
            value={view}
            onChange={setView}
            options={[
              { value: "all", label: "Everything" },
              { value: "none", label: "Without rewards" },
              { value: "only", label: "Block rewards" },
            ]}
          />
        )}
        {!!summary?.txCount && (
          <Button small aria-expanded={exporting} className={s.exportButton} onClick={() => setExporting((v) => !v)}>
            Export for tax software
          </Button>
        )}
      </div>
      {exporting && summary && <ExportPanel address={address} summary={summary} rewards={paysRewards} />}
      {txs.isPending && <Skeleton height={220} />}
      {txs.isError && <ErrorState error={txs.error} retry={() => txs.refetch()} />}
      {items.length > 0 && <TransactionsTable txs={items} after={view === "all" ? after : null} />}
      {!txs.isPending && !txs.isError && items.length === 0 && (
        <EmptyState
          title={
            hasNextPage ? "Nothing in the newest blocks" : view === "all" ? "No transactions yet" : "Nothing to show"
          }
        />
      )}
      {hasNextPage && (
        <div className={table.more}>
          <Button onClick={() => fetchNextPage()} disabled={txs.isFetchingNextPage}>
            {txs.isFetchingNextPage ? "Loading…" : "Load older"}
          </Button>
        </div>
      )}
    </>
  );
}

type Tab = "txs" | "peers" | "utxos";

const TITLES: Record<Tab, string> = { txs: "Transactions", peers: "Counterparties", utxos: "Unspent outputs" };

export function AddressPage() {
  const { address } = useParams({ from: "/address/$address" });
  if (!transparentKind(address)) {
    return (
      <div className={shell.page}>
        <PageHeader title="Address">
          <span className="mono">{address}</span>
        </PageHeader>
        <EmptyState title="That is not a Flux address" icon={<CircleDashed size={44} strokeWidth={1.25} />}>
          Transparent addresses start with t1 or t3 and carry a checksum. Shielded addresses have no public history.
        </EmptyState>
      </div>
    );
  }
  // A new address starts from the top, not with the choices made for the last one.
  return <Address key={address} address={address} />;
}

function Address({ address }: { address: string }) {
  const summary = useAddress(address);
  const txs = useAddressTxs(address);
  const fleet = useFleet(address);
  const capabilities = useCapabilities();
  const indexMissing = useIndexMissing();
  const [tab, setTab] = useState<Tab>("txs");
  const kind = transparentKind(address);
  const label = addressLabel(address);
  const items = useMemo(() => txs.data?.pages.flatMap((p) => p.items) ?? [], [txs.data]);
  const data = summary.data;
  const price = usePriceNow();
  const balance = useTrail(address, data, items);
  const total = data?.txCount ?? balance.read;
  const failed = summary.isError && !data;

  return (
    <div className={shell.page}>
      <PageHeader
        kicker={
          <>
            <Badge tone="info">{kind === "p2sh" ? "Script address (t3)" : "Key address (t1)"}</Badge>
            {label && <Badge tone="warn">{label}</Badge>}
            {data?.rank != null && <span>Number {formatCount(data.rank)} on the rich list</span>}
          </>
        }
        title="Address"
      >
        <Hash value={address} lead={40} tail={10} />
      </PageHeader>

      {failed &&
        (isUnsupported(summary.error) ? (
          <Panel>
            <NeedsIndex what="Address history" />
          </Panel>
        ) : (
          <ErrorState error={summary.error} retry={() => summary.refetch()} />
        ))}

      {!failed && (
        <div className={s.top}>
          <Panel className={s.balancePanel} live>
            <div className={s.stack}>
              <span className={s.balanceLabel}>Balance</span>
              {data ? (
                <span className={s.balance}>
                  <Amount exact minor value={data.balance} />
                </span>
              ) : (
                <Skeleton width={220} height={48} />
              )}
              {data && price !== null && zat(data.balance) > 0n && (
                <span className={s.worth}>
                  {worth(data.balance, price)} at {formatPrice(price)} a FLUX
                </span>
              )}
              {data && (
                <dl className={s.flowStats}>
                  <div>
                    <dt>Received</dt>
                    <dd>
                      <Amount value={data.received} compact unit={false} />
                    </dd>
                  </div>
                  <div>
                    <dt>Sent</dt>
                    <dd>
                      <Amount value={data.sent} compact unit={false} />
                    </dd>
                  </div>
                  <div>
                    <dt>Transactions</dt>
                    <dd>{formatCount(data.txCount)}</dd>
                  </div>
                  <div>
                    <dt>First seen</dt>
                    <dd>{data.firstSeen ? <TimeAgo time={data.firstSeen.time} /> : "Unknown"}</dd>
                  </div>
                  <div>
                    <dt>Last active</dt>
                    <dd>{data.lastSeen ? <TimeAgo time={data.lastSeen.time} /> : "Unknown"}</dd>
                  </div>
                </dl>
              )}
            </div>
          </Panel>
          <Panel
            title="Balance over time"
            subtitle={
              !data || (!balance.walking && balance.reading)
                ? "Reading the history"
                : !balance.walking
                  ? balance.complete
                    ? "Every change since it was first seen"
                    : "Its whole history, sampled"
                  : balance.read < total
                    ? `${balance.reading ? "Reading" : "From"} the latest ${formatCount(balance.read)} of ${formatCount(total)} transactions`
                    : "Every transaction"
            }
            actions={
              balance.further ? (
                <Button small onClick={balance.further} disabled={balance.reading}>
                  Go further back
                </Button>
              ) : undefined
            }
          >
            {balance.points && balance.points.length > 1 ? (
              <TimeSeriesChart
                label="Balance over time"
                data={balance.points}
                series={[{ name: "FLUX", color: "var(--viz-1)" }]}
                step
                fill
                zero={false}
                height={190}
                format={(v) => formatFlux(String(Math.round(v * 1e8)), { compact: true, decimals: 2 })}
                formatX={formatDateTime}
              />
            ) : !data || balance.reading ? (
              <Skeleton height={190} />
            ) : (
              <EmptyState title="No history yet" />
            )}
          </Panel>
        </div>
      )}

      {!failed && !indexMissing && (
        <Fold id="address.map" title="Constellation" summary="Who this address deals with" float>
          <ConstellationPreview address={address} />
        </Fold>
      )}

      {fleet.length > 0 && (
        <Fold
          id="address.nodes"
          title="FluxNodes"
          summary={fleet.length === 1 ? "1 node paid here" : `${formatCount(fleet.length)} nodes paid here`}
        >
          <Fleet nodes={fleet} />
        </Fold>
      )}

      {!failed && <ParallelAssets address={address} expected={fleet.length > 0} />}

      {!failed && (
        <Fold
          id="address.history"
          title="History"
          summary={
            data ? `${formatCount(data.txCount)} ${data.txCount === 1 ? "transaction" : "transactions"}` : undefined
          }
        >
          <Panel
            flush
            title={TITLES[tab]}
            actions={
              <Segmented<Tab>
                label="View"
                value={tab}
                onChange={setTab}
                options={[
                  { value: "txs" as const, label: "Transactions" },
                  ...(capabilities.counterparties ? [{ value: "peers" as const, label: "Counterparties" }] : []),
                  {
                    value: "utxos" as const,
                    label: data?.utxoCount != null ? `Unspent (${formatCount(data.utxoCount)})` : "Unspent",
                  },
                ]}
              />
            }
          >
            {tab === "txs" && (
              <History
                address={address}
                after={balance.after ?? new Map()}
                paysRewards={fleet.length > 0 || items.some((tx) => tx.kind === "coinbase")}
                summary={data}
              />
            )}
            {tab === "peers" && <Counterparties address={address} />}
            {tab === "utxos" && <Utxos address={address} />}
          </Panel>
        </Fold>
      )}
      <p className={block.fineprint}>
        Addresses are public chain data. Shielded transfers hide the other side, so some entries show no counterparty.
      </p>
    </div>
  );
}
