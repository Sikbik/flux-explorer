import { Link, useParams } from "@tanstack/react-router";
import { CircleDashed, Lock } from "lucide-react";
import { usePriceAt, usePriceNow } from "@/app/prices";
import { useTip, useTx } from "@/app/queries";
import shell from "@/app/shell.module.css";
import { formatBytes, formatCount, zat } from "@/chain/units";
import { SourceError, type Transaction, type TxOutput } from "@/data/contract";
import { worth } from "@/prices/daily";
import { PageHeader } from "@/ui/PageHeader";
import {
  Amount,
  Badge,
  cx,
  EmptyState,
  ErrorState,
  Hash,
  KindChip,
  Moment,
  Panel,
  Skeleton,
  TimeAgo,
} from "@/ui/primitives";
import table from "@/ui/table.module.css";
import block from "../block/block.module.css";
import { AppMessage, opReturnText } from "./AppMessage";
import { Flow } from "./Flow";
import { NodeOp } from "./NodeOp";
import s from "./tx.module.css";

function Outputs({ tx }: { tx: Transaction }) {
  const known = tx.outputs.some((o) => o.spentBy !== undefined);
  return (
    <Panel title="Outputs" flush>
      <div className={table.scroll}>
        <table className={table.table}>
          <thead>
            <tr>
              <th scope="col" className={table.hideUnder560}>
                #
              </th>
              <th scope="col">To</th>
              <th scope="col" className={table.hideSm}>
                Script
              </th>
              {known && (
                <th scope="col" className={table.hideUnder560}>
                  Spent
                </th>
              )}
              <th scope="col" className={table.right}>
                FLUX
              </th>
            </tr>
          </thead>
          <tbody>
            {tx.outputs.map((output) => (
              <tr key={output.n}>
                <td className={cx("muted", table.hideUnder560)}>{output.n}</td>
                <td>
                  {output.address ? (
                    <Hash value={output.address} lead={12} tail={10} tight={[6, 5]}>
                      {(short) => (
                        <Link to="/address/$address" params={{ address: output.address! }}>
                          {short}
                        </Link>
                      )}
                    </Hash>
                  ) : output.data ? (
                    <span className={cx("mono", s.data)} title={output.data}>
                      {opReturnText(output.data)
                        .replace(/[^\x20-\x7e]/g, "·")
                        .slice(0, 64) || "data"}
                    </span>
                  ) : (
                    <span className="muted">No address</span>
                  )}
                  {known && (
                    <span className={table.tucked560}>
                      <Spent output={output} />
                    </span>
                  )}
                </td>
                <td className={table.hideSm}>
                  <span className="muted">{output.type === "opreturn" ? "OP_RETURN" : output.type.toUpperCase()}</span>
                </td>
                {known && (
                  <td className={table.hideUnder560}>
                    <Spent output={output} />
                  </td>
                )}
                <td className={table.right}>
                  <Amount exact value={output.value} unit={false} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Panel>
  );
}

function appHashOf(tx: Transaction): string | null {
  if (tx.kind !== "app") return null;
  const data = tx.outputs.find((o) => o.type === "opreturn" && o.data)?.data;
  const hash = data ? opReturnText(data) : "";
  return /^[0-9a-f]{64}$/i.test(hash) ? hash : null;
}

/** Where an output went, or that it is still there to spend. */
function Spent({ output }: { output: TxOutput }) {
  if (output.type === "opreturn") return <span className="muted">Data</span>;
  if (output.spentBy)
    return (
      <Link to="/tx/$txid" params={{ txid: output.spentBy.txid }}>
        at {formatCount(output.spentBy.height)}
      </Link>
    );
  if (output.spentBy === null) return <Badge tone="ok">Unspent</Badge>;
  return <span className="muted">Unknown</span>;
}

export function TxPage() {
  const { txid } = useParams({ from: "/tx/$txid" });
  const query = useTx(txid);
  const tip = useTip();
  // What it moved is priced as it was then; a transaction still waiting, as it is now.
  const priceThen = usePriceAt(query.data?.block?.time);
  const priceNow = usePriceNow();

  if (query.isPending) {
    return (
      <div className={shell.page}>
        <Skeleton width={300} height={44} />
        <Skeleton height={90} />
        <Skeleton height={280} />
      </div>
    );
  }

  // What is here stays when it cannot be read again just now. A transaction that waits may be dropped, though.
  const missing = query.error instanceof SourceError && query.error.kind === "notFound";
  if (query.isLoadingError || missing) {
    return (
      <div className={shell.page}>
        <PageHeader title="Transaction">
          <Hash value={txid} keep={12} />
        </PageHeader>
        {missing ? (
          <EmptyState title="No such transaction" icon={<CircleDashed size={44} strokeWidth={1.25} />}>
            No block holds a transaction with this ID, and none is waiting that this source knows of.
          </EmptyState>
        ) : (
          <ErrorState error={query.error} retry={() => query.refetch()} />
        )}
      </div>
    );
  }

  const tx = query.data;
  // Counted up to the newest block heard of, so the page does not go stale while open.
  const confirmations = tx.block ? Math.max(tx.confirmations, tip - tx.block.height + 1) : 0;
  const nodeOp = tx.fluxnode;
  const appHash = appHashOf(tx);
  const valueOut = tx.outputs.reduce((a, o) => a + zat(o.value), 0n);
  const price = tx.block ? priceThen : priceNow;

  return (
    <div className={shell.page}>
      <PageHeader
        kicker={
          <>
            <KindChip kind={tx.kind} />
            {tx.block ? (
              <span>
                {formatCount(confirmations)} {confirmations === 1 ? "confirmation" : "confirmations"}
              </span>
            ) : (
              <Badge tone="warn">Not yet in a block</Badge>
            )}
            {tx.shielded && (
              <Badge tone="info" icon={<Lock />}>
                Shielded parts are private
              </Badge>
            )}
          </>
        }
        title="Transaction"
      >
        <Hash value={tx.txid} keep={12} />
      </PageHeader>

      <dl className={block.summary}>
        <div>
          <dt>Block</dt>
          <dd>
            {tx.block ? (
              <Link to="/block/$id" params={{ id: String(tx.block.height) }}>
                {formatCount(tx.block.height)}
              </Link>
            ) : (
              "Pending"
            )}
          </dd>
        </div>
        <div>
          <dt>Time</dt>
          <dd>{tx.block ? <TimeAgo time={tx.block.time} /> : "Now"}</dd>
          {tx.block && (
            <dd className={block.note}>
              <Moment time={tx.block.time} />
            </dd>
          )}
        </div>
        <div>
          <dt>{nodeOp ? "FLUX moved" : "Output total"}</dt>
          <dd>{nodeOp ? "None" : <Amount exact minor value={valueOut} unit={false} />}</dd>
          {!nodeOp && valueOut > 0n && price !== null && (
            <dd className={block.note}>
              {worth(valueOut, price)}
              {tx.block ? " at the time" : ""}
            </dd>
          )}
        </div>
        <div>
          <dt>Fee</dt>
          <dd>
            {tx.kind === "coinbase" ? (
              "None"
            ) : tx.fee === null ? (
              "Unknown"
            ) : (
              <Amount exact value={tx.fee} unit={false} />
            )}
          </dd>
        </div>
        <div>
          <dt>Size</dt>
          <dd>{tx.size === null ? "Unknown" : formatBytes(tx.size)}</dd>
          <dd className={block.note}>Format version {tx.version}</dd>
        </div>
      </dl>

      {nodeOp ? (
        <NodeOp op={nodeOp} height={tx.block?.height} />
      ) : (
        <Panel title="Value flow" subtitle="Where the FLUX came from, and where it went">
          <Flow tx={tx} />
        </Panel>
      )}

      {appHash && <AppMessage hash={appHash} />}

      {tx.shielded && (
        <Panel
          title="Shielded activity"
          subtitle="Amounts and addresses inside the shielded pools cannot be seen by anyone"
        >
          <dl className={s.kv}>
            <dt>Sapling spends and outputs</dt>
            <dd>
              {formatCount(tx.shielded.saplingSpends)} spends, {formatCount(tx.shielded.saplingOutputs)} outputs
            </dd>
            <dt>Sprout JoinSplits</dt>
            <dd>{formatCount(tx.shielded.joinSplits)}</dd>
            <dt>Sapling value balance</dt>
            <dd>
              <Amount exact value={tx.shielded.saplingBalance} sign />
            </dd>
          </dl>
        </Panel>
      )}

      {tx.outputs.length > 0 && <Outputs tx={tx} />}
    </div>
  );
}
