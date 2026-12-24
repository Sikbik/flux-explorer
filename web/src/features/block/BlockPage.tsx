import { Link, useNavigate, useParams } from "@tanstack/react-router";
import { ChevronLeft, ChevronRight, CircleDashed } from "lucide-react";
import { useState } from "react";
import { hostOf, placeName, useLocations } from "@/app/locations";
import { useBlock, useStatus, useTip } from "@/app/queries";
import shell from "@/app/shell.module.css";
import { useSource } from "@/app/source";
import { BLOCK_SECONDS, NODE_PAYMENTS_HEIGHT, PON_HEIGHT, TIER_INFO } from "@/chain/protocol";
import { formatBytes, formatCount, formatFlux } from "@/chain/units";
import { type Block, type BlockTx, SourceError, TX_KINDS, type TxKind } from "@/data/contract";
import { formatDuration } from "@/lib/time";
import { PageHeader } from "@/ui/PageHeader";
import {
  Amount,
  Badge,
  Button,
  buttonClass,
  CopyButton,
  cx,
  EmptyState,
  ErrorState,
  Hash,
  HexMark,
  KIND_COLOR,
  KIND_LABEL,
  KindChip,
  Moment,
  Panel,
  Segmented,
  Skeleton,
  shorten,
  TimeAgo,
  tierColor,
} from "@/ui/primitives";
import table from "@/ui/table.module.css";
import { KindBar } from "@/viz/bars";
import s from "./block.module.css";
import { PayoutFlow } from "./PayoutFlow";
import { VerifyPanel } from "./VerifyPanel";

function Producer({ block }: { block: Block }) {
  const locations = useLocations();
  const producer = block.producer;
  const place = placeName(locations.data?.get(hostOf(producer?.ip)));
  const location = locations.data?.get(hostOf(producer?.ip));

  if (!producer) {
    return (
      <Panel title="Produced by">
        <p className="muted">
          {block.type === "pow"
            ? "This block was mined. Proof of node began at block 2,020,000."
            : "The producing node is not known to this data source."}
        </p>
      </Panel>
    );
  }

  return (
    <Panel title="Produced by" subtitle="Chosen by lot for its 30 second slot">
      <Link to="/node/$collateral" params={{ collateral: producer.collateral }} className={s.producer}>
        <span className={s.producerHex} style={{ ["--tier" as string]: tierColor(producer.tier) }}>
          <HexMark color={tierColor(producer.tier)} size={30} />
        </span>
        <span className={s.producerText}>
          <span className={s.producerName}>{producer.tier ? `${TIER_INFO[producer.tier].name} node` : "FluxNode"}</span>
          <span className="muted">
            {[place, location?.org].filter(Boolean).join(" · ") || producer.ip || "Location unknown"}
          </span>
        </span>
        <ChevronRight size={18} className="muted" />
      </Link>
      <dl className={s.kv}>
        <dt>Address</dt>
        <dd>
          {producer.address ? (
            <Hash value={producer.address} lead={10} tail={8}>
              {(short) => (
                <Link to="/address/$address" params={{ address: producer.address! }}>
                  {short}
                </Link>
              )}
            </Hash>
          ) : (
            <span className="muted">Unknown</span>
          )}
        </dd>
        <dt>Collateral</dt>
        <dd>
          <Hash value={producer.collateral} lead={10} tail={8} />
        </dd>
        {producer.ip && (
          <>
            <dt>Node IP</dt>
            <dd className="mono">{producer.ip}</dd>
          </>
        )}
      </dl>
    </Panel>
  );
}

function Tiles({ txs }: { txs: BlockTx[] }) {
  const navigate = useNavigate();
  if (txs.length > 4000) return null;
  return (
    <ul className={s.tiles} aria-label="Every transaction in the block">
      {txs.map((tx, i) => (
        <li key={tx.txid}>
          <button
            type="button"
            className={cx(s.tile, tx.kind === "coinbase" && s.tileReward, "rise")}
            style={{
              background: tx.kind === "coinbase" ? undefined : KIND_COLOR[tx.kind],
              ["--i" as string]: Math.min(i, 40) / 4,
            }}
            aria-label={`${KIND_LABEL[tx.kind]} ${shorten(tx.txid)}`}
            title={`${KIND_LABEL[tx.kind]} ${shorten(tx.txid, 12, 8)}${tx.value !== "0" ? `, ${formatFlux(tx.value)} FLUX` : ""}`}
            onClick={() => void navigate({ to: "/tx/$txid", params: { txid: tx.txid } })}
          />
        </li>
      ))}
    </ul>
  );
}

function Transactions({ block }: { block: Block }) {
  const [filter, setFilter] = useState<TxKind | "all">("all");
  const [limit, setLimit] = useState(50);
  const locations = useLocations();
  const present = TX_KINDS.filter((k) => block.txs.some((t) => t.kind === k));
  const rows = filter === "all" ? block.txs : block.txs.filter((t) => t.kind === filter);

  return (
    <Panel
      title="Transactions"
      flush
      actions={
        present.length > 1 ? (
          <div className={s.filters}>
            <Segmented<TxKind | "all">
              label="Filter by kind"
              value={filter}
              onChange={(v) => {
                setFilter(v);
                setLimit(50);
              }}
              options={[{ value: "all", label: "All" }, ...present.map((k) => ({ value: k, label: KIND_LABEL[k] }))]}
            />
          </div>
        ) : undefined
      }
    >
      <div className={table.scroll}>
        <table className={table.table}>
          <thead>
            <tr>
              <th scope="col">Transaction</th>
              <th scope="col" className={table.hideUnder440}>
                Kind
              </th>
              <th scope="col" className={table.hideSm}>
                Details
              </th>
              <th scope="col" className={table.right}>
                FLUX
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.slice(0, limit).map((tx) => {
              const location = locations.data?.get(hostOf(tx.node?.ip));
              return (
                <tr key={tx.txid}>
                  <td>
                    <Hash value={tx.txid} lead={10} tail={8}>
                      {(short) => (
                        <Link to="/tx/$txid" params={{ txid: tx.txid }}>
                          {short}
                        </Link>
                      )}
                    </Hash>
                    <span className={table.tucked440}>
                      <KindChip kind={tx.kind} />
                    </span>
                  </td>
                  <td className={table.hideUnder440}>
                    <KindChip kind={tx.kind} />
                  </td>
                  <td className={table.hideSm}>
                    {tx.node ? (
                      <Link to="/node/$collateral" params={{ collateral: tx.node.collateral }} className={s.nodeLink}>
                        <HexMark color={tierColor(tx.node.tier)} />
                        {placeName(location) ?? tx.node.ip ?? shorten(tx.node.collateral)}
                      </Link>
                    ) : (
                      <span className="muted">
                        {tx.inputs} in, {tx.outputs} out
                      </span>
                    )}
                  </td>
                  <td className={table.right}>
                    {tx.kind === "confirm" || tx.kind === "start" ? (
                      <span className="sr-only">none</span>
                    ) : (
                      <Amount exact value={tx.value} unit={false} />
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {rows.length > limit && (
        <div className={table.more}>
          <Button onClick={() => setLimit((n) => n + 200)}>Show more of {formatCount(rows.length)}</Button>
        </div>
      )}
    </Panel>
  );
}

function HeaderFields({ block }: { block: Block }) {
  const [raw, setRaw] = useState(false);
  const fields: [string, string | null, boolean?][] = [
    ["Version", String(block.version)],
    ["Merkle root", block.merkleRoot, true],
    ["Sapling root", block.saplingRoot, true],
    ["Previous block", block.previousHash, true],
    ["Difficulty bits", block.bits],
  ];
  // Long runs of hex, wanted by few readers.
  const bytes: [string, string | null, boolean?][] = [
    ["Producer key", block.producerPubKey, true],
    ["Signature", block.signature, true],
    ["Raw header", block.header, true],
  ];
  const hasBytes = bytes.some(([, value]) => value);
  return (
    <Panel title="Header">
      <dl className={s.kv}>
        {(raw ? [...fields, ...bytes] : fields).map(([name, value, long]) =>
          value ? (
            <div key={name} className={s.kvRow}>
              <dt>{name}</dt>
              <dd className={long ? `mono ${s.breakable}` : undefined}>
                {value}
                {long && <CopyButton value={value} />}
              </dd>
            </div>
          ) : null,
        )}
      </dl>
      {hasBytes && (
        <div className={s.rawToggle}>
          <Button small aria-expanded={raw} onClick={() => setRaw((v) => !v)}>
            {raw ? "Hide the raw bytes" : "Show the raw bytes"}
          </Button>
        </div>
      )}
    </Panel>
  );
}

function paidWhom(height: number): string {
  if (height >= PON_HEIGHT) return "Every block pays one node of each tier and the dev fund";
  if (height >= NODE_PAYMENTS_HEIGHT) return "Mined blocks pay their miner and one FluxNode of each tier";
  return "Mined blocks of this time paid their miner";
}

/** How long until a block ahead of the chain is due, as a person would say it. */
function until(blocks: number): string {
  const seconds = blocks * BLOCK_SECONDS;
  const days = seconds / 86_400;
  if (days < 60) return formatDuration(seconds).split(" ").slice(0, 4).join(" ");
  if (days < 730) return `${Math.round(days / 30.44)} months`;
  return `${formatCount(Math.round(days / 365.25))} years`;
}

export function BlockPage() {
  const { id } = useParams({ from: "/block/$id" });
  const key = /^\d+$/.test(id) ? Number(id) : id;
  const block = useBlock(key);
  const status = useStatus();
  const tip = useTip();
  const source = useSource();

  if (block.isPending) {
    return (
      <div className={shell.page}>
        <Skeleton width={320} height={44} />
        <div className={s.grid2}>
          <Skeleton height={260} />
          <Skeleton height={260} />
        </div>
        <Skeleton height={300} />
      </div>
    );
  }

  // A block that is here stays when it cannot be read again just now. A reorganisation may take it away, though.
  const missing = block.error instanceof SourceError && block.error.kind === "notFound";
  if (block.isLoadingError || missing) {
    const future = typeof key === "number" && status.data && key > status.data.height;
    return (
      <div className={shell.page}>
        {missing || future ? (
          <EmptyState
            heading
            title={future ? "This block has not been produced yet" : "No such block"}
            icon={<CircleDashed size={44} strokeWidth={1.25} />}
            action={<Link to="/blocks">See the latest blocks</Link>}
          >
            {future && status.data
              ? `The chain is at block ${formatCount(status.data.height)}. Block ${formatCount(key)} is due in about ${until(key - status.data.height)}.`
              : "Check the height or hash and try again."}
          </EmptyState>
        ) : (
          <>
            <PageHeader title={typeof key === "number" ? `Block ${formatCount(key)}` : "Block"} />
            <ErrorState error={block.error} retry={() => block.refetch()} />
          </>
        )}
      </div>
    );
  }

  const b = block.data;
  // Counted up to the newest block heard of, so the page does not go stale while open.
  const confirmations = b.confirmations > 0 ? Math.max(b.confirmations, tip - b.height + 1) : b.confirmations;
  return (
    <div className={shell.page}>
      <PageHeader
        kicker={
          <>
            <Badge tone="info">{b.type === "pon" ? "Proof of node" : "Proof of work"}</Badge>
            <span>
              {formatCount(confirmations)} {confirmations === 1 ? "confirmation" : "confirmations"}
            </span>
            <span>
              <TimeAgo time={b.time} /> · <Moment time={b.time} />
            </span>
          </>
        }
        title={`Block ${formatCount(b.height)}`}
        aside={
          <>
            <Link
              to="/block/$id"
              params={{ id: String(b.height - 1) }}
              disabled={b.height === 0}
              className={buttonClass(true)}
              aria-disabled={b.height === 0}
            >
              <ChevronLeft size={15} />
              Previous
            </Link>
            <Link
              to="/block/$id"
              params={{ id: String(b.height + 1) }}
              disabled={!b.nextHash && b.height >= tip}
              className={buttonClass(true)}
              aria-disabled={!b.nextHash && b.height >= tip}
            >
              Next
              <ChevronRight size={15} />
            </Link>
          </>
        }
      >
        <Hash value={b.hash} keep={12} />
      </PageHeader>

      <dl className={s.summary}>
        <div>
          <dt>Transactions</dt>
          <dd>{formatCount(b.txCount)}</dd>
        </div>
        <div>
          <dt>FLUX moved</dt>
          <dd>{formatFlux(b.transferred, { compact: true })}</dd>
        </div>
        <div>
          <dt>Block reward</dt>
          <dd>{formatFlux(b.reward, { decimals: 8 })}</dd>
        </div>
        <div>
          <dt>Fees</dt>
          <dd>{b.fees === null ? "Unknown" : formatFlux(b.fees, { decimals: 8 })}</dd>
        </div>
        <div>
          <dt>Size</dt>
          <dd>{formatBytes(b.size)}</dd>
        </div>
      </dl>

      <div className={s.grid2}>
        <Producer block={b} />
        <Panel title="Who it paid" subtitle={paidWhom(b.height)} live>
          {b.payouts.length > 0 ? <PayoutFlow payouts={b.payouts} /> : <p className="muted">Unknown.</p>}
        </Panel>
      </div>

      <div className={s.grid2}>
        <VerifyPanel block={b} simulated={source.id === "demo"} />
        <Panel title="What is in it">
          <KindBar kinds={b.kinds} tall />
          <ul className={s.kindKey}>
            {TX_KINDS.filter((k) => b.kinds[k] > 0).map((k) => (
              <li key={k}>
                <span className={s.kindSwatch} style={{ background: KIND_COLOR[k] }} />
                {KIND_LABEL[k]} <span className="muted">{formatCount(b.kinds[k])}</span>
              </li>
            ))}
          </ul>
          <Tiles txs={b.txs} />
        </Panel>
      </div>

      <Transactions block={b} />
      <HeaderFields block={b} />
    </div>
  );
}
