/** The home page: the network live, on a globe and as a field of nodes. */
import { Link, useNavigate } from "@tanstack/react-router";
import { useLive } from "@/app/live";
import { hostOf, placeName, useLocations } from "@/app/locations";
import { useRegistry, useStatus } from "@/app/queries";
import shell from "@/app/shell.module.css";
import { useSource } from "@/app/source";
import { devRewardAt, nextReduction, subsidyAt, TIER_INFO, tierRewardAt } from "@/chain/protocol";
import { addZat, fluxNumber, formatCount, formatFlux, formatPercent } from "@/chain/units";
import { TIERS } from "@/data/contract";
import { formatDuration } from "@/lib/time";
import { Badge, ErrorState, HexMark, Meter, Panel, RollingNumber, Skeleton, tierColor } from "@/ui/primitives";
import { SegmentBar } from "@/viz/bars";
import { Heartbeat } from "@/viz/Heartbeat";
import { Activity } from "./Activity";
import { BlockStream } from "./BlockStream";
import { CloudStrip } from "./CloudStrip";
import { GlobeStage } from "./GlobeStage";
import { NextPaid } from "./NextPaid";
import { PriceLine } from "./PriceLine";
import s from "./pulse.module.css";
import { SlotRing } from "./SlotRing";
import { Ticker } from "./Ticker";

function Hero() {
  const source = useSource();
  const status = useStatus();
  const latest = useLive((state) => state.latest);
  const connection = useLive((state) => state.connection);
  const locations = useLocations();
  const height = Math.max(latest?.block.height ?? 0, status.data?.height ?? 0);
  const time = latest?.block.time ?? status.data?.time;
  const producer = latest?.block.producer;
  const place = placeName(locations.data?.get(hostOf(producer?.ip)));
  const nodes = status.data?.nodes;
  const total = nodes ? nodes.cumulus + nodes.nimbus + nodes.stratus : 0;
  const supply = status.data?.supply;
  const supplyTotal = supply?.transparent ? addZat(supply.transparent, supply.sprout, supply.sapling) : null;
  const shielded = supply ? addZat(supply.sprout, supply.sapling) : null;
  const cut = height ? nextReduction(height) : null;
  // Null until proof of node, which a syncing node has not reached yet.
  const reward = height ? subsidyAt(height) : null;
  // A figure not here yet is drawn as loading, and one that could not be asked for as a dash.
  const failed = status.isError && !status.data;
  const awaited = (width: number, size = 24) => (failed ? "–" : <Skeleton width={width} height={size} />);

  return (
    <section className={s.hero} aria-label="The Flux network, live">
      <GlobeStage />
      <div className={s.overlay}>
        <div className={s.headline}>
          <span className={s.eyebrow}>
            {source.id === "demo" ? (
              <Badge tone="warn">Simulation</Badge>
            ) : status.data && !status.data.synced ? (
              <Badge tone="warn">Syncing</Badge>
            ) : (
              <Badge tone={connection === "offline" ? "crit" : connection === "live" ? "ok" : "warn"}>
                {connection === "offline" ? "Offline" : connection === "connecting" ? "Connecting" : "Live"}
              </Badge>
            )}
            {source.id === "demo" ? "A made-up network" : "Flux mainnet, proof of node"}
          </span>
          <h1 className={s.height}>
            <span className="sr-only">Block height </span>
            {height ? <RollingNumber value={height} /> : awaited(320, 72)}
          </h1>
          <p className={s.lede}>
            Every 30 seconds one FluxNode produces a block and three more are paid, one from each tier.
          </p>
          {/* A node still syncing has old blocks, and no next one to count down to. */}
          {time && status.data?.synced !== false ? (
            <SlotRing lastBlockTime={time}>
              {producer && (
                <p className={s.producer}>
                  <span className="muted">Latest produced by </span>
                  <Link to="/node/$collateral" params={{ collateral: producer.collateral }} className={s.producerLink}>
                    <HexMark color={tierColor(producer.tier)} />
                    {producer.tier ? `a ${TIER_INFO[producer.tier].name} node` : "a FluxNode"}
                    {place ? ` in ${place}` : ""}
                  </Link>
                </p>
              )}
            </SlotRing>
          ) : null}

          <PriceLine />

          <dl className={s.facts}>
            <div>
              <dt>FluxNodes</dt>
              {/* None yet is a real answer, early in the chain that a syncing node is at. */}
              <dd>{nodes ? formatCount(total) : awaited(80)}</dd>
              {nodes && (
                <dd className={s.tierSplit}>
                  <SegmentBar
                    label="FluxNodes by tier"
                    parts={TIERS.map((t) => ({
                      key: t,
                      label: TIER_INFO[t].name,
                      value: nodes[t],
                      color: `var(--tier-${t}-ink)`,
                    }))}
                  />
                </dd>
              )}
            </div>
            <div>
              <dt>Supply</dt>
              <dd>{supplyTotal ? formatFlux(supplyTotal, { compact: true }) : awaited(90)}</dd>
              <dd className={s.factHint}>
                {shielded !== null ? `${formatFlux(shielded, { compact: true })} shielded` : ""}
              </dd>
            </div>
            <div>
              <dt>Block reward</dt>
              <dd>{reward !== null ? formatFlux(reward) : height || failed ? "–" : "…"}</dd>
              <dd className={s.factHint}>FLUX, split four ways</dd>
            </div>
            <div>
              <dt>Next reward cut</dt>
              <dd>{cut ? formatDuration(cut.secondsAway).split(" ").slice(0, 2).join(" ") : failed ? "–" : "…"}</dd>
              <dd className={s.factHint}>{cut ? `10% less, from block ${formatCount(cut.height)}` : ""}</dd>
            </div>
          </dl>
        </div>
        <div className={s.side}>
          <BlockStream />
        </div>
        <div className={s.bottom}>
          <NextPaid />
        </div>
      </div>
    </section>
  );
}

function RewardPanel({ height }: { height: number }) {
  // Before proof of node the reward was mined, with another split.
  if (subsidyAt(height + 1) === null) return null;
  const parts = [
    { key: "dev", label: "Dev fund", value: devRewardAt(height + 1)!, color: "var(--viz-other)" },
    ...TIERS.map((t) => ({
      key: t,
      label: TIER_INFO[t].name,
      value: tierRewardAt(height + 1, t)!,
      color: `var(--tier-${t}-ink)`,
    })),
  ];
  const cut = nextReduction(height);
  return (
    <Panel title="Where each block reward goes" subtitle="Paid by the coinbase of the next block">
      <SegmentBar
        tall
        label="Block reward split"
        parts={parts.map((p) => ({
          key: p.key,
          label: p.label,
          value: fluxNumber(p.value),
          color: p.color,
          text: formatFlux(p.value),
        }))}
      />
      <ul className={s.split}>
        {parts.map((p) => (
          <li key={p.key}>
            <span className={s.splitKey} style={{ background: p.color }} />
            {p.label}
          </li>
        ))}
      </ul>
      {cut && (
        <p className={s.note}>
          The reward falls 10% each year. The next cut, to {formatFlux(cut.after)} FLUX a block, comes at block{" "}
          {formatCount(cut.height)}, in about {formatDuration(cut.secondsAway).split(" ").slice(0, 2).join(" ")}.
        </p>
      )}
    </Panel>
  );
}

function SupplyPanel() {
  const status = useStatus();
  const supply = status.data?.supply;
  if (!supply) return <Skeleton height={200} />;
  const sprout = fluxNumber(supply.sprout);
  const sapling = fluxNumber(supply.sapling);
  const transparent = supply.transparent ? fluxNumber(supply.transparent) : null;
  const total = transparent !== null ? transparent + sprout + sapling : null;
  const rows = [
    {
      label: "Transparent",
      value: supply.transparent,
      share: total && transparent !== null ? transparent / total : null,
    },
    { label: "Sapling shielded", value: supply.sapling, share: total ? sapling / total : null },
    { label: "Sprout shielded", value: supply.sprout, share: total ? sprout / total : null },
  ];
  return (
    <Panel
      title="Where FLUX sits"
      subtitle="Value pools at the tip"
      actions={<Link to="/supply">Supply and emission</Link>}
    >
      <ul className={s.pools}>
        {rows.map((row) => (
          <li key={row.label}>
            <span className={s.poolName}>{row.label}</span>
            <span className={s.poolValue}>
              {row.value ? `${formatFlux(row.value, { compact: true })} FLUX` : "Not yet known"}
              {row.share !== null && <span className="muted"> · {formatPercent(row.share, 2)}</span>}
            </span>
            <Meter fraction={row.share ?? 0} label={`${row.label} share of supply`} />
          </li>
        ))}
      </ul>
    </Panel>
  );
}

export function Pulse() {
  const source = useSource();
  const registry = useRegistry();
  const status = useStatus();
  const navigate = useNavigate();
  const height = status.data?.height ?? 0;
  // With no answer at all there is nothing to draw: say so once rather than leave boxes loading.
  const unreachable = status.isError && !status.data;

  return (
    <>
      <Hero />
      <Ticker />
      <div className={shell.page}>
        {unreachable ? (
          <ErrorState error={status.error} retry={() => status.refetch()} />
        ) : (
          <Panel
            title="Heartbeat of the network"
            subtitle="One hexagon per FluxNode, in payment order. Each block the paid three move to the back."
            actions={<Link to="/nodes">Explore FluxNodes</Link>}
            live
          >
            {registry.data ? (
              <Heartbeat
                registry={registry.data}
                tip={height}
                onSelect={(collateral) => void navigate({ to: "/node/$collateral", params: { collateral } })}
              />
            ) : registry.isError ? (
              <ErrorState error={registry.error} retry={() => registry.refetch()} />
            ) : (
              <Skeleton height={260} />
            )}
          </Panel>
        )}
        <Activity />
        {source.id !== "demo" && <CloudStrip />}
        {!unreachable && (
          <div className={s.grid2}>
            {height ? <RewardPanel height={height} /> : <Skeleton height={200} />}
            <SupplyPanel />
          </div>
        )}
      </div>
    </>
  );
}
