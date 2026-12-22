import { Link, useParams } from "@tanstack/react-router";
import { CircleDashed } from "lucide-react";
import { useEffect, useState } from "react";
import { type HistoryView, useAddress, useAddressTxs, useCapabilities, useUtxos } from "@/app/queries";
import shell from "@/app/shell.module.css";
import { transparentKind } from "@/chain/address";
import { fluxNumber, formatCount, formatFlux, zat } from "@/chain/units";
import { type AddressSummary, type AddressTx, SourceError } from "@/data/contract";
import { addressLabel } from "@/lib/labels";
import { formatDateTime } from "@/lib/time";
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
  isUnsupported,
  KindChip,
  Panel,
  Segmented,
  Skeleton,
  shorten,
  TimeAgo,
} from "@/ui/primitives";
import table from "@/ui/table.module.css";
import { TimeSeriesChart } from "@/viz/TimeSeriesChart";
import block from "../block/block.module.css";
import { ConstellationPreview } from "../constellation/ConstellationPreview";
import s from "./address.module.css";
import { Counterparties } from "./Counterparties";
import { Fleet, useFleet } from "./Fleet";

/** Balance after each loaded transaction, walking back from the current balance. */
function history(summary: AddressSummary, txs: AddressTx[]) {
  // The balance counts what is in a block, up to the newest the summary knows of. Pending transactions,
  // and blocks that arrived after the summary was read, stay out of the walk back.
  const newest = summary.lastSeen?.height ?? Number.POSITIVE_INFINITY;
  txs = txs.filter((tx) => tx.height !== null && tx.height <= newest);
  let balance = zat(summary.balance);
  const points: { t: number; v: number[] }[] = [];
  const after = new Map<string, bigint>();
  for (const tx of txs) {
    after.set(tx.txid, balance);
    points.push({ t: tx.time, v: [fluxNumber(balance)] });
    balance -= zat(tx.delta);
  }
  const oldest = txs.at(-1);
  if (oldest) points.push({ t: oldest.time - 1, v: [fluxNumber(balance)] });
  points.reverse();
  // One point per second keeps the chart's x axis strictly increasing.
  const merged: typeof points = [];
  for (const p of points) {
    if (merged.at(-1)?.t === p.t) merged[merged.length - 1] = p;
    else merged.push(p);
  }
  const now = Math.floor(Date.now() / 1000);
  if (merged.length > 0 && merged.at(-1)!.t < now) merged.push({ t: now, v: [fluxNumber(summary.balance)] });
  return { points: merged, after };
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
            <th scope="col" className={table.hideSm}>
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
                <span title={formatDateTime(tx.time)}>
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
              <td className={table.hideSm}>
                <KindChip kind={tx.kind} />
              </td>
              <td className={table.hideSm}>
                {tx.kind === "coinbase" ? (
                  <span className="muted">Block reward</span>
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
  if (utxos.isError) {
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
      {utxos.hasNextPage && (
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
}: {
  address: string;
  after: Map<string, bigint>;
  paysRewards: boolean;
}) {
  const [view, setView] = useState<HistoryView>("all");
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
      {(paysRewards || view !== "all") && (
        <div className={s.filter}>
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
        </div>
      )}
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
  // A new address starts from the top, not with the choices made for the last one.
  return <Address key={address} address={address} />;
}

function Address({ address }: { address: string }) {
  const summary = useAddress(address);
  const txs = useAddressTxs(address);
  const fleet = useFleet(address);
  const capabilities = useCapabilities();
  const [tab, setTab] = useState<Tab>("txs");
  const kind = transparentKind(address);
  const label = addressLabel(address);
  const items = txs.data?.pages.flatMap((p) => p.items) ?? [];

  if (!kind) {
    return (
      <div className={shell.page}>
        <EmptyState title="That is not a Flux address" icon={<CircleDashed size={44} strokeWidth={1.25} />}>
          Transparent addresses start with t1 or t3 and carry a checksum. Shielded addresses have no public history.
        </EmptyState>
      </div>
    );
  }

  const data = summary.data;
  const computed = data ? history(data, items) : null;
  const total = data?.txCount ?? items.length;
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
              !data
                ? "Reading the history"
                : items.length < total
                  ? `From the latest ${formatCount(items.length)} of ${formatCount(total)} transactions`
                  : "Every transaction"
            }
            actions={
              txs.hasNextPage ? (
                <Button small onClick={() => txs.fetchNextPage()} disabled={txs.isFetchingNextPage}>
                  Go further back
                </Button>
              ) : undefined
            }
          >
            {computed && computed.points.length > 1 ? (
              <TimeSeriesChart
                label="Balance over time"
                data={computed.points}
                series={[{ name: "FLUX", color: "var(--viz-1)" }]}
                step
                fill
                zero={false}
                height={190}
                format={(v) => formatFlux(String(Math.round(v * 1e8)), { compact: true, decimals: 2 })}
                formatX={(t) => formatDateTime(t)}
              />
            ) : !data || txs.isPending ? (
              <Skeleton height={190} />
            ) : (
              <EmptyState title="No history yet" />
            )}
          </Panel>
        </div>
      )}

      {!failed && <ConstellationPreview address={address} />}

      {fleet.length > 0 && <Fleet nodes={fleet} />}

      {!failed && (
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
              after={computed?.after ?? new Map()}
              paysRewards={fleet.length > 0 || items.some((tx) => tx.kind === "coinbase")}
            />
          )}
          {tab === "peers" && <Counterparties address={address} />}
          {tab === "utxos" && <Utxos address={address} />}
        </Panel>
      )}
      <p className={block.fineprint}>
        Addresses are public chain data. Shielded transfers hide the other side, so some entries show no counterparty.
      </p>
    </div>
  );
}
