/** The FluxNode network: its payment queues, where it runs, and how decentralized it is. */
import { Link, useNavigate, useRouterState, useSearch } from "@tanstack/react-router";
import { useDeferredValue, useEffect, useRef } from "react";
import { hostOf, useLocations } from "@/app/locations";
import { useRegistry, useStatus } from "@/app/queries";
import shell from "@/app/shell.module.css";
import { TIER_INFO } from "@/chain/protocol";
import { addZat, fluxNumber, formatCount, formatFlux, formatPercent } from "@/chain/units";
import { type NodeEntry, TIERS, type Tier } from "@/data/contract";
import { useUrlText } from "@/lib/hooks";
import { PageHeader } from "@/ui/PageHeader";
import { Badge, ErrorState, HexMark, Panel, Segmented, Skeleton, shorten, tierColor } from "@/ui/primitives";
import { RankedBars } from "@/viz/bars";
import { Heartbeat } from "@/viz/Heartbeat";
import block from "../block/block.module.css";
import s from "./nodes.module.css";
import { RegistryTable } from "./RegistryTable";
import type { NodesSearch } from "./search";
import { groupBy, nakamoto, topShare } from "./stats";

type TierFilter = Tier | "all";
type Sort = "queue" | "stale" | "new";

const collateralOf = (nodes: NodeEntry[]) => nodes.reduce((a, n) => a + TIER_INFO[n.tier].collateral, 0n);

function Coefficient({ value, label, detail }: { value: number; label: string; detail: string }) {
  return (
    <div className={s.coefficient}>
      <span className={s.coefficientValue}>{value > 0 ? formatCount(value) : "…"}</span>
      <span className={s.coefficientLabel}>{label}</span>
      <span className={s.coefficientDetail}>{detail}</span>
    </div>
  );
}

export function NodesPage() {
  const registry = useRegistry();
  const status = useStatus();
  const locations = useLocations();
  const navigate = useNavigate();
  const search = useSearch({ from: "/nodes" });
  const rewrite = useNavigate({ from: "/nodes" });
  const change = (next: Partial<NodesSearch>) =>
    void rewrite({
      search: (previous) => ({ ...previous, ...next }),
      replace: true,
      resetScroll: false,
      viewTransition: false,
    });
  const tier: TierFilter = search.tier ?? "all";
  const sort: Sort = search.sort ?? "queue";
  const [query, setQuery] = useUrlText(search.q, (q) => change({ q }));
  const needle = useDeferredValue(query.trim().toLowerCase());

  // A link to the list, from the search, shows the list once what stands above it has its height.
  const hash = useRouterState({ select: (state) => state.location.hash });
  const list = useRef<HTMLDivElement>(null);
  const ready = registry.data !== undefined && locations.data !== undefined;
  // biome-ignore lint/correctness/useExhaustiveDependencies: another link to the list shows it again.
  useEffect(() => {
    if (hash === "registry" && ready) list.current?.scrollIntoView();
  }, [hash, ready, search.q, search.tier]);

  const failed = registry.isError && !registry.data;
  const header = (
    <PageHeader kicker={!failed && <Badge tone="ok">Live registry</Badge>} title="FluxNodes">
      The computers that run Flux. Each locks FLUX as collateral, takes turns producing blocks, and is paid in queue
      order.
    </PageHeader>
  );
  // Without a registry there is nothing to count, rank or map.
  if (failed) {
    return (
      <div className={shell.page}>
        {header}
        <ErrorState error={registry.error} retry={() => registry.refetch()} />
      </div>
    );
  }

  const nodes = registry.data?.nodes ?? [];
  const tip = Math.max(status.data?.height ?? 0, registry.data?.height ?? 0);
  const byTier = (t: Tier) => nodes.filter((n) => n.tier === t).length;
  const locked = collateralOf(nodes);
  const supply = status.data?.supply;
  const supplyTotal = supply?.transparent ? addZat(supply.transparent, supply.sprout, supply.sapling) : null;

  const locate = (n: NodeEntry) => locations.data?.get(hostOf(n.ip));
  const operators = groupBy(nodes, (n) => n.address);
  const countries = groupBy(nodes, (n) => locate(n)?.countryCode);
  const providers = groupBy(nodes, (n) => locate(n)?.org);
  const located = nodes.filter((n) => locate(n)).length;
  // Only nodes whose network type is known count toward the data centre share.
  const typed = nodes.filter((n) => locate(n)?.hosting != null).length;
  const hosted = nodes.filter((n) => locate(n)?.hosting).length;
  const operatorWeights = operators.map((g) => fluxNumber(collateralOf(g.items)));

  const rows = nodes
    .filter((n) => tier === "all" || n.tier === tier)
    .filter((n) => {
      if (!needle) return true;
      const place = locate(n);
      const texts = [n.ip, n.address, n.collateral, place?.country, place?.region, place?.org];
      return texts.some((text) => text?.toLowerCase().includes(needle));
    })
    .sort((a, b) => {
      if (sort === "stale") return a.lastConfirmed - b.lastConfirmed;
      if (sort === "new") return b.added - a.added;
      return a.rank - b.rank || TIERS.indexOf(a.tier) - TIERS.indexOf(b.tier);
    });

  return (
    <div className={shell.page}>
      {header}

      {registry.isError && <ErrorState error={registry.error} retry={() => registry.refetch()} />}

      <dl className={block.summary}>
        <div>
          <dt>FluxNodes</dt>
          <dd>{registry.data ? formatCount(nodes.length) : <Skeleton width={90} height={26} />}</dd>
        </div>
        {TIERS.map((t) => (
          <div key={t}>
            <dt className={s.tierTerm}>
              <HexMark color={tierColor(t)} />
              {TIER_INFO[t].name}
            </dt>
            <dd>{registry.data ? formatCount(byTier(t)) : <Skeleton width={70} height={26} />}</dd>
            <dd className={s.tierHint}>{formatFlux(TIER_INFO[t].collateral)} FLUX each</dd>
          </div>
        ))}
        <div>
          <dt>Locked as collateral</dt>
          <dd>{registry.data ? formatFlux(locked, { compact: true }) : <Skeleton width={90} height={26} />}</dd>
          <dd className={s.tierHint}>
            {supplyTotal ? `${formatPercent(fluxNumber(locked) / fluxNumber(supplyTotal))} of all FLUX` : "FLUX"}
          </dd>
        </div>
      </dl>

      <Panel title="Payment queues" subtitle="One hexagon per node, first to be paid at the top left of each tier" live>
        {registry.data ? (
          <Heartbeat
            registry={registry.data}
            tip={tip}
            height={300}
            onSelect={(collateral) => void navigate({ to: "/node/$collateral", params: { collateral } })}
          />
        ) : (
          <Skeleton height={330} />
        )}
      </Panel>

      <div className={block.grid2}>
        <Panel
          title="How spread out it is"
          subtitle="The fewest needed to run more than half of all nodes. Higher is better."
        >
          <div className={s.coefficients}>
            <Coefficient
              value={nakamoto(operators.map((g) => g.items.length))}
              label="operators"
              detail={`${nakamoto(operatorWeights)} by locked FLUX`}
            />
            <Coefficient
              value={nakamoto(providers.map((g) => g.items.length))}
              label="hosting providers"
              detail={`${formatCount(providers.length)} in total`}
            />
            <Coefficient
              value={nakamoto(countries.map((g) => g.items.length))}
              label="countries"
              detail={`${formatCount(countries.length)} in total`}
            />
          </div>
          <dl className={s.spread}>
            <div>
              <dt>Largest 10 operators run</dt>
              <dd>
                {formatPercent(
                  topShare(
                    operators.map((g) => g.items.length),
                    10,
                  ),
                )}
              </dd>
            </div>
            <div>
              <dt>In data centres</dt>
              <dd>{typed ? formatPercent(hosted / typed) : "…"}</dd>
            </div>
            <div>
              <dt>Location known for</dt>
              <dd>{nodes.length ? formatPercent(located / nodes.length) : "…"}</dd>
            </div>
          </dl>
          <p className={block.fineprint}>
            Payment addresses stand in for operators. One operator may use several, so the true figure can be lower.
          </p>
        </Panel>
        <Panel title="Largest operators" subtitle="By nodes paid to one address">
          {registry.data ? (
            <RankedBars
              rows={operators.slice(0, 8).map((g) => ({
                key: g.key,
                name: (
                  <Link to="/address/$address" params={{ address: g.key }} className="mono">
                    {shorten(g.key, 10, 6)}
                  </Link>
                ),
                value: g.items.length,
                detail: (
                  <span className={s.barDetail}>{formatFlux(collateralOf(g.items), { compact: true })} FLUX</span>
                ),
              }))}
            />
          ) : (
            <Skeleton height={260} />
          )}
        </Panel>
      </div>

      <div className={block.grid2}>
        <Panel title="Countries" subtitle="From each node's public IP address">
          {locations.data ? (
            <RankedBars
              rows={countries.slice(0, 12).map((g) => ({
                key: g.key,
                name: locate(g.items[0]!)?.country ?? g.key,
                value: g.items.length,
                detail: <span className={s.barDetail}>{formatPercent(g.items.length / Math.max(1, located))}</span>,
              }))}
            />
          ) : (
            <Skeleton height={320} />
          )}
        </Panel>
        <Panel title="Hosting providers" subtitle="The network each node's address belongs to">
          {locations.data ? (
            <RankedBars
              color="var(--viz-3)"
              rows={providers.slice(0, 12).map((g) => ({
                key: g.key,
                name: g.key,
                value: g.items.length,
                detail: <span className={s.barDetail}>{formatPercent(g.items.length / Math.max(1, located))}</span>,
              }))}
            />
          ) : (
            <Skeleton height={320} />
          )}
        </Panel>
      </div>

      <div ref={list} className={s.anchor}>
        <Panel
          flush
          title="Registry"
          subtitle={`${formatCount(rows.length)} ${rows.length === 1 ? "node" : "nodes"}`}
          actions={
            <div className={s.filters}>
              <input
                type="search"
                className={s.search}
                placeholder="IP, address or country"
                aria-label="Filter nodes"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
              <Segmented<TierFilter>
                label="Tier"
                value={tier}
                onChange={(value) => change({ tier: value === "all" ? undefined : value })}
                options={[
                  { value: "all", label: "All" },
                  ...TIERS.map((t) => ({ value: t as TierFilter, label: TIER_INFO[t].name })),
                ]}
              />
              <Segmented<Sort>
                label="Sort by"
                caption="Sort by"
                value={sort}
                onChange={(value) => change({ sort: value === "queue" ? undefined : value })}
                options={[
                  { value: "queue", label: "Queue" },
                  { value: "stale", label: "Stalest" },
                  { value: "new", label: "Newest" },
                ]}
              />
            </div>
          }
        >
          {registry.data ? (
            <RegistryTable rows={rows} tip={tip} locations={locations.data} />
          ) : (
            <Skeleton height={420} />
          )}
        </Panel>
      </div>
    </div>
  );
}
