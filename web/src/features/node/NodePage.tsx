/** One FluxNode: when it is paid next, whether it is keeping up, what it earns, and where it runs. */
import { Link, useParams } from "@tanstack/react-router";
import { ServerOff } from "lucide-react";
import { hostOf, placeName, useLocations } from "@/app/locations";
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
import { fluxNumber, formatCount, formatFlux } from "@/chain/units";
import type { NodeEntry, NodeHistory } from "@/data/contract";
import { formatDateTime, formatDuration, useNow } from "@/lib/time";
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
import { Hardware } from "./Hardware";
import { NodeGlobe } from "./NodeGlobe";
import s from "./node.module.css";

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
  return (
    <div className={block.grid2}>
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
          <EmptyState title="No payments yet" />
        )}
      </Panel>
      <Panel title="Blocks produced" subtitle={`${formatCount(produced.length)} blocks signed by this node`}>
        {produced.length > 0 ? (
          <ul className={s.blocks}>
            {produced.slice(0, 40).map((h) => (
              <li key={h}>
                <Link to="/block/$id" params={{ id: String(h) }} className="mono">
                  {formatCount(h)}
                </Link>
              </li>
            ))}
          </ul>
        ) : (
          <EmptyState title="No blocks yet" />
        )}
      </Panel>
    </div>
  );
}

export function NodePage() {
  const { collateral } = useParams({ from: "/node/$collateral" });
  const source = useSource();
  const registry = useRegistry();
  const status = useStatus();
  const locations = useLocations();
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
    return (
      <div className={shell.page}>
        <EmptyState
          title="This node is not in the registry"
          icon={<ServerOff size={44} strokeWidth={1.25} />}
          action={collateralLink}
        >
          It may have expired, its collateral may have moved, or it never confirmed. The collateral transaction shows
          its history.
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
            </div>
            <div>
              <dt>Reward per payment</dt>
              <dd>{reward ? <Amount value={reward} unit={false} /> : "…"}</dd>
            </div>
            <div>
              <dt>About, per day</dt>
              <dd>{daily !== null ? <Amount value={daily} decimals={2} unit={false} /> : "…"}</dd>
            </div>
            <div>
              <dt>About, per year</dt>
              <dd>{daily !== null ? <Amount value={daily * 365n} compact unit={false} /> : "…"}</dd>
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
            Earnings are estimates from the current queue length and reward, before any hosting costs, in FLUX.
          </p>

          <div className={block.grid2}>
            <Panel title="Where it runs" subtitle={location?.org ?? "Network owner unknown"}>
              {location ? <NodeGlobe id={node.collateral} /> : <EmptyState title="No location for this address yet" />}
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
