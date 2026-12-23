/** One FluxNode: when it is paid next, whether it is keeping up, what it earns, and where it runs. */
import { Link, useParams } from "@tanstack/react-router";
import { ServerOff } from "lucide-react";
import type { ReactNode } from "react";
import { hostOf, placeName, useLocations } from "@/app/locations";
import { usePriceNow } from "@/app/prices";
import { useNodeHistory, useRegistry, useStatus, useTipBlock } from "@/app/queries";
import shell from "@/app/shell.module.css";
import { useSource } from "@/app/source";
import {
  BLOCK_SECONDS,
  CONFIRM_EXPIRY_BLOCKS,
  dailyEarnings,
  PON_HEIGHT,
  payoutEtaSeconds,
  queuePlace,
  tierRewardAt,
} from "@/chain/protocol";
import { fluxNumber, formatCount, formatFlux, formatPercent, zat } from "@/chain/units";
import type { NodeEntry, NodeHistory } from "@/data/contract";
import { formatDateTime, formatDuration, useNow } from "@/lib/time";
import { worth } from "@/prices/daily";
import { PageHeader } from "@/ui/PageHeader";
import {
  Amount,
  Badge,
  EmptyState,
  ErrorState,
  Hash,
  HexMark,
  Meter,
  Panel,
  Skeleton,
  TierBadge,
  tierColor,
} from "@/ui/primitives";
import { ColumnsChart } from "@/viz/ColumnsChart";
import { Fleet, useFleet } from "../address/Fleet";
import block from "../block/block.module.css";
import { NetworkGlobe } from "../globe/NetworkGlobe";
import { Hardware } from "./Hardware";
import { NodeApps } from "./NodeApps";
import s from "./node.module.css";

/** How many of the blocks a node produced are listed. */
const LISTED = 40;
/** Blocks left before expiry at which a node counts as running late. */
const AT_RISK_LEFT = 80;

function NextPayment({
  node,
  size,
  tipTime,
  blocksSince,
}: {
  node: NodeEntry;
  size: number;
  tipTime: number | undefined;
  /** blocks since the registry, and with it the node's rank, was read */
  blocksSince: number;
}) {
  const now = useNow();
  const place = queuePlace(node.rank, size, blocksSince);
  const eta = tipTime ? tipTime + payoutEtaSeconds(place - 1) - now : payoutEtaSeconds(place - 1);
  return (
    <Panel title="Next payment" live className={s.hero} style={{ ["--tier" as string]: tierColor(node.tier) }}>
      <div className={s.stack}>
        <p className={s.big}>{eta > 0 ? formatDuration(eta) : "Any moment"}</p>
        <p className="muted">
          {place === 1
            ? "First in line: paid by the next block."
            : `Number ${formatCount(place)} in a queue of ${formatCount(size)}.`}
        </p>
        <Meter
          fraction={size > 0 ? 1 - (place - 1) / size : 0}
          color={tierColor(node.tier)}
          label="Progress through the payment queue"
        />
      </div>
    </Panel>
  );
}

function Confirmation({ node, tip }: { node: NodeEntry; tip: number }) {
  const since = Math.max(0, tip - node.lastConfirmed);
  const left = Math.max(0, CONFIRM_EXPIRY_BLOCKS - since);
  const late = left <= AT_RISK_LEFT;
  return (
    <Panel
      title="Keeping up"
      actions={<Badge tone={late ? "warn" : "ok"}>{late ? "Due to confirm" : "Confirmed"}</Badge>}
      className={s.hero}
    >
      <div className={s.stack}>
        <p className={s.big}>{formatDuration(left * BLOCK_SECONDS)}</p>
        <p className="muted">
          left to confirm again. Last confirmation {formatCount(since)} blocks ago, and a node expires after{" "}
          {formatCount(CONFIRM_EXPIRY_BLOCKS)}.
        </p>
        <Meter
          fraction={left / CONFIRM_EXPIRY_BLOCKS}
          color={late ? "var(--status-warn)" : "var(--status-ok)"}
          label="Time left before expiry"
        />
      </div>
    </Panel>
  );
}

function History({ history }: { history: NodeHistory }) {
  const payouts = [...history.payouts].sort((a, b) => a.height - b.height).slice(-60);
  const total = history.payouts.reduce((a, p) => a + BigInt(p.value), 0n);
  const produced = [...history.producedBlocks].sort((a, b) => b - a);
  const gone = history.left !== null;
  // A node that left while blocks were still mined never had the chance to produce one.
  const couldProduce = history.left === null || history.left > PON_HEIGHT;
  return (
    <div className={couldProduce ? block.grid2 : undefined}>
      <Panel
        title="Payments received"
        subtitle={`${formatCount(history.payouts.length)} payments, ${formatFlux(total, { decimals: 2 })} FLUX`}
      >
        {payouts.length > 0 ? (
          <ColumnsChart
            label="FLUX received per payment"
            data={payouts.map((p) => ({
              key: String(p.height),
              title: formatDateTime(p.time),
              values: [fluxNumber(p.value)],
            }))}
            series={[{ name: "FLUX", color: "var(--viz-1)" }]}
          />
        ) : (
          <EmptyState title={gone ? "It was never paid" : "No payments yet"} />
        )}
      </Panel>
      {couldProduce && (
        <Panel
          title="Blocks produced"
          subtitle={`${formatCount(produced.length)} blocks signed by this node${
            produced.length > LISTED ? `, the latest ${LISTED} listed` : ""
          }`}
        >
          {produced.length > 0 ? (
            <ul className={s.blocks}>
              {produced.slice(0, LISTED).map((h) => (
                <li key={h}>
                  <Link to="/block/$id" params={{ id: String(h) }} className="mono">
                    {formatCount(h)}
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <EmptyState title={gone ? "It produced no blocks" : "No blocks yet"} />
          )}
        </Panel>
      )}
    </div>
  );
}

/** Seconds between two blocks: two minutes apart while they were mined, 30 seconds since. */
function secondsBetween(from: number, to: number): number {
  const mined = Math.max(0, Math.min(to, PON_HEIGHT) - from);
  return mined * 120 + Math.max(0, to - Math.max(from, PON_HEIGHT)) * BLOCK_SECONDS;
}

function BlockLink({ height }: { height: number | null }) {
  if (!height) return <span className="muted">Unknown</span>;
  return (
    <Link to="/block/$id" params={{ id: String(height) }}>
      {formatCount(height)}
    </Link>
  );
}

/** A node that is no longer in the list, as it was in the end. */
function Departed({ record, left, collateralLink }: { record: NodeHistory; left: number; collateralLink: ReactNode }) {
  // The record's own last payment covers only its last stay in the list; the payments cover all of them.
  const paid = record.payouts.at(-1)?.height ?? null;
  const tier = record.tier;
  return (
    <div className={shell.page}>
      <PageHeader
        kicker={
          <>
            {tier && <TierBadge tier={tier} />}
            <Badge tone="warn">Left the network</Badge>
          </>
        }
        title={record.ip || "FluxNode"}
        aside={
          tier ? (
            <span className={s.gone} style={{ ["--tier" as string]: tierColor(tier) }}>
              <HexMark color={tierColor(tier)} size={74} filled={false} />
            </span>
          ) : null
        }
      >
        <span className="muted">Collateral </span>
        {collateralLink}
      </PageHeader>

      <dl className={block.summary}>
        <div>
          <dt>Left at block</dt>
          <dd>
            <BlockLink height={left} />
          </dd>
        </div>
        <div>
          <dt>Added at block</dt>
          <dd>
            <BlockLink height={record.added} />
          </dd>
        </div>
        <div>
          <dt>Stayed about</dt>
          <dd>
            {record.added ? formatDuration(secondsBetween(record.added, left)).split(" ").slice(0, 2).join(" ") : "–"}
          </dd>
        </div>
        <div>
          <dt>Collateral</dt>
          <dd>{record.amount ? <Amount value={record.amount} unit={false} /> : "–"}</dd>
        </div>
        <div>
          <dt>Last paid at block</dt>
          <dd>{paid ? <BlockLink height={paid} /> : "Never"}</dd>
        </div>
      </dl>

      <dl className={s.facts}>
        <div>
          <dt>Payment address</dt>
          <dd>
            {record.address ? (
              <Hash value={record.address} lead={10} tail={6}>
                {(short) => (
                  <Link to="/address/$address" params={{ address: record.address! }}>
                    {short}
                  </Link>
                )}
              </Hash>
            ) : (
              <span className="muted">No address</span>
            )}
          </dd>
        </div>
        {record.pubkey && (
          <div>
            <dt>Node key</dt>
            <dd>
              <Hash value={record.pubkey} lead={10} tail={8} />
            </dd>
          </div>
        )}
      </dl>

      <History history={record} />
    </div>
  );
}

export function NodePage() {
  const { collateral } = useParams({ from: "/node/$collateral" });
  const source = useSource();
  const registry = useRegistry();
  const status = useStatus();
  const locations = useLocations();
  const price = usePriceNow();
  const history = useNodeHistory(collateral);
  const node = registry.data?.nodes.find((n) => n.collateral === collateral);
  const fleet = useFleet(node?.address ?? "");
  const [txid = "", vout = "0"] = collateral.split(":");
  const tipBlock = useTipBlock();
  const tip = Math.max(tipBlock?.height ?? 0, registry.data?.height ?? 0);
  const location = node ? locations.data?.get(hostOf(node.ip)) : undefined;
  const size = node ? (registry.data?.nodes.filter((n) => n.tier === node.tier).length ?? 0) : 0;
  const counts = status.data?.nodes;
  const reward = node && tip ? tierRewardAt(tip + 1, node.tier) : null;
  const daily = node && tip && counts ? dailyEarnings(tip, node.tier, counts) : null;

  const collateralLink = (
    <Hash value={txid} lead={14} tail={10}>
      {(short) => (
        <Link to="/tx/$txid" params={{ txid }}>
          {short}:{vout}
        </Link>
      )}
    </Hash>
  );

  if (registry.data && !node) {
    const record = source.capabilities.nodeHistory ? history.data : undefined;
    if (record && record.left !== null)
      return <Departed record={record} left={record.left} collateralLink={collateralLink} />;
    if (source.capabilities.nodeHistory && history.isPending) {
      return (
        <div className={shell.page}>
          <Skeleton height={320} />
        </div>
      );
    }
    return (
      <div className={shell.page}>
        <EmptyState
          heading
          title="This node is not in the registry"
          icon={<ServerOff size={44} strokeWidth={1.25} />}
          action={collateralLink}
        >
          {record
            ? "It was started and has not been heard of since."
            : "It may have expired, its collateral may have moved, or it never confirmed. The collateral transaction shows its history."}
        </EmptyState>
      </div>
    );
  }

  return (
    <div className={shell.page}>
      <PageHeader
        kicker={
          node ? (
            <>
              <TierBadge tier={node.tier} />
              <span className="muted">{placeName(location) ?? "Location unknown"}</span>
            </>
          ) : null
        }
        title={node ? node.ip || "FluxNode" : "FluxNode"}
        aside={
          node ? (
            <span className={s.crest} style={{ ["--tier" as string]: tierColor(node.tier) }}>
              <HexMark color={tierColor(node.tier)} size={74} filled={false} />
              <HexMark color={tierColor(node.tier)} size={26} />
            </span>
          ) : null
        }
      >
        <span className="muted">Collateral </span>
        {collateralLink}
      </PageHeader>

      {registry.isError && <ErrorState error={registry.error} retry={() => registry.refetch()} />}

      {!node ? (
        !registry.isError && <Skeleton height={320} />
      ) : (
        <>
          <div className={block.grid2}>
            <NextPayment
              node={node}
              size={size}
              tipTime={tipBlock?.time}
              blocksSince={tip - (registry.data?.height ?? tip)}
            />
            <Confirmation node={node} tip={tip} />
          </div>

          <dl className={block.summary}>
            <div>
              <dt>Collateral</dt>
              <dd>
                <Amount value={node.amount} unit={false} />
              </dd>
              {price !== null && <dd className={block.note}>{worth(node.amount, price)}</dd>}
            </div>
            <div>
              <dt>Reward per payment</dt>
              <dd>{reward ? <Amount value={reward} unit={false} /> : "…"}</dd>
            </div>
            <div>
              <dt>About, per day</dt>
              <dd>{daily !== null ? <Amount value={daily} decimals={2} unit={false} /> : "…"}</dd>
              {daily !== null && price !== null && <dd className={block.note}>{worth(daily, price)}</dd>}
            </div>
            <div>
              <dt>About, per year</dt>
              <dd>{daily !== null ? <Amount value={daily * 365n} compact unit={false} /> : "…"}</dd>
              {daily !== null && zat(node.amount) > 0n && (
                <dd className={block.note}>
                  {price !== null && `${worth(daily * 365n, price)}, `}
                  {formatPercent(Number(daily * 365n) / Number(zat(node.amount)))} of its collateral
                </dd>
              )}
            </div>
            <div>
              <dt>In the registry since</dt>
              <dd>
                {node.added >= PON_HEIGHT
                  ? `${formatDuration((tip - node.added) * BLOCK_SECONDS)
                      .split(" ")
                      .slice(0, 2)
                      .join(" ")} ago`
                  : `Block ${formatCount(node.added)}`}
              </dd>
            </div>
          </dl>
          <p className={block.fineprint}>
            Earnings are estimates in FLUX from the current queue length and reward, before any hosting costs. Dollar
            figures are at today's price.
          </p>

          <div className={block.grid2}>
            <Panel title="Where it runs" subtitle={location?.org ?? "Network owner unknown"}>
              {location ? (
                <NetworkGlobe
                  ids={[node.collateral]}
                  subject={node.collateral}
                  label="Globe turned to this node's location"
                  className={s.nodeGlobe}
                />
              ) : (
                <EmptyState title="No location for this address yet" />
              )}
              <dl className={s.facts}>
                <div>
                  <dt>Payment address</dt>
                  <dd>
                    {node.address ? (
                      <Hash value={node.address} lead={10} tail={6}>
                        {(short) => (
                          <Link to="/address/$address" params={{ address: node.address! }}>
                            {short}
                          </Link>
                        )}
                      </Hash>
                    ) : (
                      <span className="muted">No address</span>
                    )}
                  </dd>
                </div>
                <div>
                  <dt>Node key</dt>
                  <dd>
                    <Hash value={node.pubkey} lead={10} tail={8} />
                  </dd>
                </div>
                <div>
                  <dt>Last paid</dt>
                  <dd>
                    {node.lastPaid > 0 ? (
                      <Link to="/block/$id" params={{ id: String(node.lastPaid) }}>
                        Block {formatCount(node.lastPaid)}
                      </Link>
                    ) : (
                      "Never"
                    )}
                  </dd>
                </div>
              </dl>
            </Panel>
            {fleet.length > 1 ? (
              <Fleet nodes={fleet} title="Run by the same operator" subtitle="Nodes paid to the same address" />
            ) : (
              <Panel title="Run by the same operator">
                <EmptyState title="This is the only node paid to its address" />
              </Panel>
            )}
          </div>

          {source.id !== "demo" && node.ip && <Hardware ip={node.ip} />}
          {source.id !== "demo" && node.ip && <NodeApps ip={node.ip} />}

          {source.capabilities.nodeHistory ? (
            history.data ? (
              <History history={history.data} />
            ) : history.isError ? (
              <ErrorState error={history.error} retry={() => history.refetch()} />
            ) : (
              <Skeleton height={220} />
            )
          ) : null}
        </>
      )}
    </div>
  );
}
