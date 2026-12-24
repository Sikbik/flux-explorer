/** The cloud the FluxNodes form: what it offers, what apps use of it, and what runs there. */
import { Link } from "@tanstack/react-router";
import shell from "@/app/shell.module.css";
import { useSource } from "@/app/source";
import { TIER_INFO } from "@/chain/protocol";
import { formatCount, formatPercent } from "@/chain/units";
import { bandwidth, bytes } from "@/fluxos/format";
import { useApps, useCapacity } from "@/fluxos/queries";
import { SPEED_BINS, speedHistogram, topImages, totals, totalsByTier, versionCounts } from "@/fluxos/summary";
import { PageHeader } from "@/ui/PageHeader";
import { Badge, buttonClass, cx, ErrorState, HexMark, Panel, Skeleton, tierColor } from "@/ui/primitives";
import table from "@/ui/table.module.css";
import { RankedBars, SegmentBar } from "@/viz/bars";
import { ColumnsChart } from "@/viz/ColumnsChart";
import { CloudTabs } from "../apps/CloudTabs";
import { NoSimulatedApps } from "../apps/NoSimulatedApps";
import block from "../block/block.module.css";
import s from "./cloud.module.css";
import { HexGauge } from "./HexGauge";

function Capacity() {
  const capacity = useCapacity();
  if (capacity.isLoadingError) return <ErrorState error={capacity.error} retry={() => capacity.refetch()} />;
  const nodes = capacity.data;
  if (!nodes) return <Skeleton height={420} />;

  const all = totals(nodes);
  const byTier = totalsByTier(nodes);
  const histogram = speedHistogram(nodes);
  const versions = versionCounts(nodes);

  return (
    <>
      <Panel title="Capacity" subtitle="What every node's benchmark adds up to" live>
        <div className={s.gauges}>
          <HexGauge fraction={all.reservedCores / all.cores} color="var(--accent-500)" label="Processor cores">
            <strong>{formatCount(all.cores)}</strong>
            <span>CPU cores</span>
          </HexGauge>
          <HexGauge fraction={all.reservedRamGb / all.ramGb} color="var(--viz-3)" label="Memory">
            <strong>{bytes(all.ramGb)}</strong>
            <span>memory</span>
          </HexGauge>
          <HexGauge fraction={all.reservedStorageGb / all.storageGb} color="var(--viz-4)" label="Storage">
            <strong>{bytes(all.storageGb)}</strong>
            <span>storage</span>
          </HexGauge>
          <div className={s.bandwidth}>
            <span className={s.bandwidthValue}>{bandwidth(all.down)}</span>
            <span>download across {formatCount(all.nodes)} nodes</span>
            <span className="muted">{bandwidth(all.up)} upload, both as measured by each node's own benchmark</span>
          </div>
        </div>
      </Panel>

      <div className={block.grid2}>
        <Panel flush title="By tier" subtitle="Hardware each tier brings, and how much apps have reserved">
          <div className={table.scroll}>
            <table className={table.table}>
              <thead>
                <tr>
                  <th scope="col">Tier</th>
                  <th scope="col" className={table.right}>
                    Nodes
                  </th>
                  <th scope="col" className={table.right}>
                    Cores
                  </th>
                  <th scope="col" className={cx(table.right, table.hideSm)}>
                    Memory
                  </th>
                  <th scope="col" className={cx(table.right, table.hideSm, table.hideUnder560)}>
                    Storage
                  </th>
                  <th scope="col" className={table.right}>
                    Cores reserved
                  </th>
                </tr>
              </thead>
              <tbody>
                {byTier.map(({ tier, totals: t }) => (
                  <tr key={tier}>
                    <th scope="row" className={s.tier}>
                      <span className={s.tierName}>
                        <HexMark color={tierColor(tier)} />
                        {TIER_INFO[tier].name}
                      </span>
                    </th>
                    <td className={table.right}>{formatCount(t.nodes)}</td>
                    <td className={table.right}>{formatCount(t.cores)}</td>
                    <td className={cx(table.right, table.hideSm)}>{bytes(t.ramGb)}</td>
                    <td className={cx(table.right, table.hideSm, table.hideUnder560)}>{bytes(t.storageGb)}</td>
                    <td className={table.right}>{t.cores ? formatPercent(t.reservedCores / t.cores) : "…"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
        <Panel title="Download speed" subtitle="Nodes by measured speed, in Mbit/s">
          <ColumnsChart
            label="Nodes by download speed"
            data={SPEED_BINS.map((bin, i) => ({
              key: bin.label,
              title: `${bin.label} Mbit/s`,
              tick: bin.tick,
              values: [histogram[i]!],
            }))}
            series={[{ name: "nodes", color: "var(--viz-1)" }]}
            format={(v) => formatCount(Math.round(v))}
          />
        </Panel>
      </div>

      <Panel title="FluxOS versions" subtitle="The software each node runs">
        {versions.length === 1 ? (
          <p className={s.oneVersion}>
            All {formatCount(versions[0]!.nodes)} nodes run FluxOS <span className="mono">{versions[0]!.version}</span>.
          </p>
        ) : (
          <>
            <SegmentBar
              label="Nodes by FluxOS version"
              parts={versions.map((v, i) => ({
                key: v.version,
                label: v.version,
                value: v.nodes,
                color: i === 0 ? "var(--viz-1)" : "var(--viz-other)",
              }))}
            />
            <ul className={s.versions}>
              {versions.slice(0, 5).map((v) => (
                <li key={v.version}>
                  <span className="mono">{v.version}</span>
                  <span className="muted">
                    {formatCount(v.nodes)} nodes, {formatPercent(v.nodes / nodes.length)}
                  </span>
                </li>
              ))}
            </ul>
          </>
        )}
      </Panel>
    </>
  );
}

function Apps() {
  const apps = useApps();
  if (apps.isLoadingError) return <ErrorState error={apps.error} retry={() => apps.refetch()} />;
  const list = apps.data;
  if (!list) return <Skeleton height={360} />;

  const instances = list.reduce((a, app) => a + app.instances, 0);
  const hidden = list.filter((app) => app.private).length;
  const newest = [...list].sort((a, b) => b.height - a.height).slice(0, 8);

  return (
    <>
      <dl className={block.summary}>
        <div>
          <dt>Apps</dt>
          <dd>{formatCount(list.length)}</dd>
        </div>
        <div>
          <dt>Instances asked for</dt>
          <dd>{formatCount(instances)}</dd>
        </div>
        <div>
          <dt>Instances per app</dt>
          <dd>{(instances / Math.max(1, list.length)).toFixed(1)}</dd>
        </div>
        <div>
          <dt>Private specifications</dt>
          <dd>{formatPercent(hidden / Math.max(1, list.length), 0)}</dd>
        </div>
        <div>
          <dt>Registered or updated this week</dt>
          <dd>{formatCount(list.filter((app) => app.height > newest[0]!.height - 20_160).length)}</dd>
        </div>
      </dl>
      <div className={block.grid2}>
        <Panel title="Most deployed images" subtitle="By instances asked for. Private apps do not show theirs.">
          <RankedBars
            rows={topImages(list, 10).map((i) => ({
              key: i.image,
              name: <span className="mono">{i.image}</span>,
              value: i.instances,
              detail: <span className={s.detail}>{i.apps === 1 ? "1 app" : `${formatCount(i.apps)} apps`}</span>,
            }))}
          />
        </Panel>
        <Panel title="Latest registrations" subtitle="New and updated apps">
          <ul className={s.apps}>
            {newest.map((app) => (
              <li key={app.name}>
                <div>
                  <Link to="/apps/$name" params={{ name: app.name }} className={s.appName}>
                    {app.name}
                  </Link>
                  <span className={s.appText}>{app.private ? "Private specification" : app.description}</span>
                </div>
                <div className={s.appMeta}>
                  <Link to="/block/$id" params={{ id: String(app.height) }} className="mono">
                    {formatCount(app.height)}
                  </Link>
                  <span className="muted">{app.instances === 1 ? "1 instance" : `${app.instances} instances`}</span>
                </div>
              </li>
            ))}
          </ul>
        </Panel>
      </div>
    </>
  );
}

export function CloudPage() {
  if (useSource().id === "demo") return <NoSimulatedApps title="Flux Cloud" />;
  return (
    <div className={shell.page}>
      <PageHeader kicker={<Badge tone="info">Live from FluxOS</Badge>} title="Flux Cloud" aside={<CloudTabs />}>
        What the FluxNodes offer, and what apps use of it. These figures come from FluxOS, not from the chain.
      </PageHeader>
      <Capacity />
      <h2 className={s.section}>
        Apps on the network
        <Link to="/apps" className={buttonClass(true)}>
          Browse all
        </Link>
      </h2>
      <Apps />
    </div>
  );
}
