/** One app: what it runs, where it runs, and what was paid for it on chain. */
import { Link, useParams } from "@tanstack/react-router";
import { ExternalLink } from "lucide-react";
import { type ReactNode, useMemo } from "react";
import { hostOf, placeName, useLocations } from "@/app/locations";
import { useRegistry } from "@/app/queries";
import shell from "@/app/shell.module.css";
import { useSource } from "@/app/source";
import { BLOCK_SECONDS, TIER_INFO } from "@/chain/protocol";
import { formatCount } from "@/chain/units";
import type { NodeEntry } from "@/data/contract";
import type { AppInfo, AppInstance, AppMessage } from "@/fluxos/api";
import { appUrl, expiryHeight, places, resources } from "@/fluxos/apps";
import { bytes, cores, memory, timeLeft } from "@/fluxos/format";
import { useApp, useAppInstances, useAppMessages } from "@/fluxos/queries";
import { usePhone } from "@/lib/hooks";
import { formatAge, formatDate, formatDuration, useNow } from "@/lib/time";
import { useExpand } from "@/ui/Expand";
import { PageHeader } from "@/ui/PageHeader";
import {
  Amount,
  Badge,
  buttonClass,
  cx,
  EmptyState,
  ErrorState,
  Hash,
  HexMark,
  Moment,
  Panel,
  Skeleton,
  shorten,
  tierColor,
} from "@/ui/primitives";
import table from "@/ui/table.module.css";
import block from "../block/block.module.css";
import { NetworkGlobe } from "../globe/NetworkGlobe";
import s from "./apps.module.css";
import { CloudTabs } from "./CloudTabs";
import { NoSimulatedApps } from "./NoSimulatedApps";
import { useFluxTip } from "./tip";

/** A link to a block that works whatever data source is in use. */
function BlockLink({ height }: { height: number }) {
  return (
    <Link to="/block/$id" params={{ id: String(height) }} className="mono">
      {formatCount(height)}
    </Link>
  );
}

function Figure({ term, value, hint }: { term: string; value: ReactNode; hint?: ReactNode }) {
  return (
    <div>
      <dt>{term}</dt>
      <dd>{value}</dd>
      {hint && <dd className={s.hint}>{hint}</dd>}
    </div>
  );
}

function Summary({
  app,
  running,
  updated,
  tip,
}: {
  app: AppInfo;
  running: number | null;
  updated: AppMessage | undefined;
  tip: number;
}) {
  const now = useNow();
  const per = resources(app);
  const ends = expiryHeight(app.height, app.expire);
  return (
    <dl className={block.summary}>
      <Figure
        term="Copies running"
        value={running === null ? <Skeleton width={60} height={26} /> : formatCount(running)}
        hint={`${formatCount(app.instances)} asked for`}
      />
      <Figure
        term="Each copy"
        value={per ? cores(per.cores) : "Private"}
        hint={per ? `${memory(per.ramMb)} memory, ${bytes(per.hddGb)} storage` : "Sizes are encrypted"}
      />
      <Figure
        term="Across all copies"
        value={per ? cores(per.cores * app.instances) : "Unknown"}
        hint={
          per ? `${memory(per.ramMb * app.instances)} memory, ${bytes(per.hddGb * app.instances)} storage` : undefined
        }
      />
      <Figure
        term="Expires in"
        value={timeLeft(ends - tip)}
        hint={
          <>
            {ends > tip ? formatDate(now + (ends - tip) * BLOCK_SECONDS) : "Awaiting removal"}, block{" "}
            {formatCount(ends)}
          </>
        }
      />
      <Figure
        term="Last registered"
        value={updated ? formatAge(now - updated.time) : <BlockLink height={app.height} />}
        hint={
          updated ? (
            <>
              Block <BlockLink height={updated.height} />
            </>
          ) : undefined
        }
      />
    </dl>
  );
}

function Instances({ name, instances }: { name: string; instances: AppInstance[] }) {
  const registry = useRegistry();
  const locations = useLocations();
  const now = useNow();
  const byIp = useMemo(() => new Map<string, NodeEntry>(registry.data?.nodes.map((n) => [n.ip, n])), [registry.data]);
  const rows = useMemo(
    () =>
      instances
        .map((instance) => ({ instance, node: byIp.get(instance.ip) }))
        .sort((a, b) => (a.instance.since ?? 0) - (b.instance.since ?? 0)),
    [instances, byIp],
  );
  const ids = useMemo(() => rows.flatMap((r) => (r.node ? [r.node.collateral] : [])), [rows]);
  // A wide screen has them all in a box of their own; a phone starts with a few.
  const phone = usePhone();
  const list = useExpand(rows.length, phone ? 12 : rows.length);

  return (
    <div className={s.where}>
      <NetworkGlobe
        ids={ids}
        subject={name}
        label="Globe showing the nodes running this app. Arrow keys turn it."
        interactive
      />
      <div ref={list.anchor} className={cx(table.scroll, s.instances)}>
        <table className={table.table}>
          <thead>
            <tr>
              <th scope="col">Node</th>
              <th scope="col" className={cx(table.hideSm, table.hideUnder440)}>
                Location
              </th>
              <th scope="col" className={table.right}>
                Running for
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.slice(0, list.shown).map(({ instance, node }) => (
              <tr key={instance.ip}>
                <td>
                  {node ? (
                    <span className={s.nodeCell}>
                      <span title={`${TIER_INFO[node.tier].name} node`}>
                        <HexMark color={tierColor(node.tier)} />
                      </span>
                      <span className="sr-only">{TIER_INFO[node.tier].name}</span>
                      <Link to="/node/$collateral" params={{ collateral: node.collateral }} className="mono">
                        {instance.ip}
                      </Link>
                    </span>
                  ) : (
                    <span className="mono muted">{instance.ip}</span>
                  )}
                  <span className={table.tucked440}>{placeName(locations.data?.get(hostOf(instance.ip)))}</span>
                </td>
                <td className={cx(table.hideSm, table.hideUnder440, s.clip)}>
                  {placeName(locations.data?.get(hostOf(instance.ip))) ?? <span className="muted">Unknown</span>}
                </td>
                <td className={table.right}>
                  {instance.since !== null
                    ? formatDuration(now - instance.since)
                        .split(" ")
                        .slice(0, 2)
                        .join(" ")
                    : "…"}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function Components({ app }: { app: AppInfo }) {
  if (app.private) {
    return (
      <p className={s.privacy}>
        This is an enterprise app. Its images, resources and ports are encrypted in the specification, so only the nodes
        that run it can read them.
      </p>
    );
  }
  return (
    <ul className={s.components}>
      {app.components.map((c) => (
        <li key={`${c.name}/${c.image}`}>
          <div className={s.componentHead}>
            <span className={s.componentName}>{c.name}</span>
            <code className={s.componentImage}>{c.image}</code>
          </div>
          <dl className={s.componentFacts}>
            <div>
              <dt>Each copy</dt>
              <dd>
                {cores(c.cpu)}, {memory(c.ramMb)} memory, {bytes(c.hddGb)} storage
              </dd>
            </div>
            <div>
              <dt>Open ports</dt>
              <dd className="mono">{c.ports.length > 0 ? c.ports.join(", ") : "None"}</dd>
            </div>
            {c.domains.length > 0 && (
              <div>
                <dt>Own domains</dt>
                <dd>
                  {c.domains.map((domain) => (
                    <a key={domain} href={`https://${domain}`} target="_blank" rel="noopener noreferrer nofollow">
                      {domain}
                    </a>
                  ))}
                </dd>
              </div>
            )}
          </dl>
        </li>
      ))}
    </ul>
  );
}

function Rules({ app }: { app: AppInfo }) {
  const { only, never } = places(app.geolocation);
  return (
    <dl className={s.facts}>
      <div>
        <dt>Web address</dt>
        <dd>
          <a href={appUrl(app.name)} target="_blank" rel="noopener noreferrer nofollow">
            {appUrl(app.name).slice("https://".length)}
          </a>
        </dd>
      </div>
      <div>
        <dt>May run</dt>
        <dd>{only.length > 0 ? only.join("; ") : "Anywhere"}</dd>
      </div>
      {never.length > 0 && (
        <div>
          <dt>Never in</dt>
          <dd>{never.join("; ")}</dd>
        </div>
      )}
      <div>
        <dt>Static IP</dt>
        <dd>{app.staticIp ? "Only on nodes with one" : "Not needed"}</dd>
      </div>
      <div>
        <dt>Owner (Flux ID)</dt>
        <dd>
          <Hash value={app.owner} lead={10} tail={6}>
            {(short) => (
              <Link to="/apps" search={{ owner: app.owner }} title="Every app of this owner">
                {short}
              </Link>
            )}
          </Hash>
        </dd>
      </div>
      <div>
        <dt>Specification</dt>
        <dd>Version {app.version}</dd>
      </div>
    </dl>
  );
}

/** How many entries of history to show before asking. */
const FEW = 12;

function History({ messages }: { messages: AppMessage[] }) {
  const list = useExpand(messages.length, FEW);
  const shown = messages.slice(0, list.shown);
  return (
    <>
      {/* On a wide screen all of them scroll in their own box, so the page does not grow long. */}
      <div
        ref={list.anchor}
        className={cx(table.scroll, list.boxed && s.historyScroll)}
        {...(list.boxed && { role: "region", "aria-label": "Registration history", tabIndex: 0 })}
      >
        <table className={table.table}>
          <thead>
            <tr>
              <th scope="col">Date</th>
              <th scope="col">Change</th>
              <th scope="col" className={cx(table.right, table.hideSm)}>
                Block
              </th>
              <th scope="col" className={table.right}>
                Paid
              </th>
              <th scope="col" className={table.hideSm}>
                Transaction
              </th>
            </tr>
          </thead>
          <tbody>
            {shown.map((m) => (
              <tr key={m.txid}>
                <td>
                  <Moment date time={m.time} />
                </td>
                <td>
                  <Link to="/tx/$txid" params={{ txid: m.txid }}>
                    {m.update ? "Updated" : "Registered"}
                  </Link>
                </td>
                <td className={cx(table.right, table.hideSm)}>
                  <BlockLink height={m.height} />
                </td>
                <td className={table.right}>
                  <Amount value={m.paid} />
                </td>
                <td className={table.hideSm}>
                  <Link to="/tx/$txid" params={{ txid: m.txid }} className="mono">
                    {shorten(m.txid, 8, 6)}
                  </Link>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {list.buttons}
    </>
  );
}

function App({ name }: { name: string }) {
  const app = useApp(name);
  const instances = useAppInstances(name);
  const messages = useAppMessages(name);
  const tip = useFluxTip(app.data ? [app.data] : undefined);
  const data = app.data;
  const history = messages.data ?? [];

  if (app.isError && data === undefined) {
    return (
      <div className={shell.page}>
        <PageHeader title={<span className={s.title}>{name}</span>} aside={<CloudTabs />} />
        <ErrorState error={app.error} retry={() => app.refetch()} />
      </div>
    );
  }

  return (
    <div className={shell.page}>
      <PageHeader
        kicker={
          data ? (
            <>
              <Badge tone={data.private ? "warn" : "info"}>
                {data.private ? "Private specification" : "App on Flux Cloud"}
              </Badge>
              {data.staticIp && <Badge>Static IP</Badge>}
            </>
          ) : data === null ? (
            <Badge tone="warn">Not registered</Badge>
          ) : undefined
        }
        title={<span className={s.title}>{name}</span>}
        aside={<CloudTabs />}
      >
        {data
          ? data.description || "No description"
          : data === null
            ? "No app is registered under this name now."
            : null}
      </PageHeader>

      {data === undefined && <Skeleton height={360} />}

      {data && (
        <>
          <Summary app={data} running={instances.data?.length ?? null} updated={history[0]} tip={tip} />

          <Panel title="Where it runs" subtitle="The nodes FluxOS has placed it on" live>
            {instances.isError && !instances.data ? (
              <ErrorState error={instances.error} retry={() => instances.refetch()} />
            ) : !instances.data ? (
              <Skeleton height={320} />
            ) : instances.data.length === 0 ? (
              <EmptyState title="No copy is running right now" />
            ) : (
              <Instances name={data.name} instances={instances.data} />
            )}
          </Panel>

          <div className={block.grid2}>
            <Panel title="What it runs" subtitle={data.private ? "Kept private" : "Containers and what they reserve"}>
              <Components app={data} />
            </Panel>
            <Panel title="Settings">
              <Rules app={data} />
              {!data.private && data.components.some((c) => c.ports.length > 0) && (
                <a
                  href={appUrl(data.name)}
                  className={cx(buttonClass(), s.visit)}
                  target="_blank"
                  rel="noopener noreferrer nofollow"
                >
                  <ExternalLink size={13} />
                  Open the app
                </a>
              )}
            </Panel>
          </div>
        </>
      )}

      {data === null && history.length === 0 && !messages.isPending && (
        <EmptyState
          title="Nothing is known about this app"
          action={
            <Link to="/apps" className={buttonClass()}>
              Browse all apps
            </Link>
          }
        />
      )}

      {(data || history.length > 0) && (
        <Panel flush title="Registration history" subtitle="Each change was paid for on chain">
          {messages.isError && !messages.data ? (
            <ErrorState error={messages.error} retry={() => messages.refetch()} />
          ) : !messages.data ? (
            <Skeleton height={160} />
          ) : history.length === 0 ? (
            <EmptyState title="FluxOS has no record of its payments" />
          ) : (
            <History messages={history} />
          )}
        </Panel>
      )}
    </div>
  );
}

export function AppPage() {
  const { name } = useParams({ from: "/apps/$name" });
  if (useSource().id === "demo") return <NoSimulatedApps title={name} />;
  // Another app starts fresh, not with the last one's choices.
  return <App key={name} name={name} />;
}
