/** Every app on the Flux cloud: what it asks for, what runs, and when it lapses. */
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { useVirtualizer } from "@tanstack/react-virtual";
import { X } from "lucide-react";
import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { useRegistry } from "@/app/queries";
import shell from "@/app/shell.module.css";
import { formatCount, formatPercent } from "@/chain/units";
import type { AppInfo } from "@/fluxos/api";
import { expiryHeight, groupBy, type Resources, resources } from "@/fluxos/apps";
import { bytes, cores, memory, timeLeft } from "@/fluxos/format";
import { useApps, useInstances } from "@/fluxos/queries";
import { PageHeader } from "@/ui/PageHeader";
import { Badge, cx, EmptyState, ErrorState, Panel, Segmented, Skeleton, shorten } from "@/ui/primitives";
import table from "@/ui/table.module.css";
import block from "../block/block.module.css";
import nodes from "../nodes/nodes.module.css";
import s from "./apps.module.css";
import { CloudTabs } from "./CloudTabs";
import { APP_SORTS, type AppSort, type AppsSearch } from "./search";
import { useFluxTip } from "./tip";

/** A week of blocks. */
const SOON = 20_160;
const ROW = 56;

interface Row {
  app: AppInfo;
  running: number | null;
  /** the block it expires at */
  ends: number;
  per: Resources | null;
}

const SORTS: Record<AppSort, (a: Row, b: Row) => number> = {
  new: (a, b) => b.app.height - a.app.height,
  copies: (a, b) => b.app.instances - a.app.instances,
  expiring: (a, b) => a.ends - b.ends,
  // Private apps keep their size to themselves, so they come last.
  largest: (a, b) => (b.per?.cores ?? -1) * b.app.instances - (a.per?.cores ?? -1) * a.app.instances,
};

const SORT_LABELS: Record<AppSort, string> = {
  new: "Newest",
  copies: "Most copies",
  expiring: "Expiring",
  largest: "Largest",
};

type Show = "all" | "public" | "private";

function AppTable({ rows, tip, onOwner }: { rows: Row[]; tip: number; onOwner: (owner: string) => void }) {
  // The virtualizer keeps mutable state that memoization would freeze.
  "use no memo";
  const parent = useRef<HTMLDivElement>(null);
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => parent.current,
    estimateSize: () => ROW,
    overscan: 12,
  });
  const items = virtualizer.getVirtualItems();
  const before = items[0]?.start ?? 0;
  const after = virtualizer.getTotalSize() - (items.at(-1)?.end ?? 0);

  return (
    <div ref={parent} className={cx(nodes.registryScroll, s.scroll)}>
      <table className={cx(table.table, nodes.registry, s.apps)} aria-rowcount={rows.length + 1}>
        <thead>
          <tr>
            <th scope="col" className={s.colApp}>
              App
            </th>
            <th scope="col" className={cx(table.hideSm, table.hideUnder760, s.colImage)}>
              Images
            </th>
            <th scope="col" className={cx(table.right, s.colCopies)}>
              Copies
            </th>
            <th scope="col" className={cx(table.right, table.hideSm, s.colSize)}>
              Each copy
            </th>
            <th scope="col" className={cx(table.right, s.colEnds)}>
              Expires
            </th>
            <th scope="col" className={cx(table.hideSm, table.hideUnder900, s.colOwner)}>
              Owner
            </th>
          </tr>
        </thead>
        <tbody>
          {before > 0 && (
            <tr className={nodes.spacer}>
              <td colSpan={6} style={{ height: before }} />
            </tr>
          )}
          {items.map((v) => {
            const { app, running, ends, per } = rows[v.index]!;
            const left = ends - tip;
            return (
              <tr key={app.name} className={s.row} aria-rowindex={v.index + 2}>
                <td>
                  <Link to="/apps/$name" params={{ name: app.name }} className={s.name}>
                    {app.name}
                  </Link>
                  <span className={s.text}>{app.private ? "Private specification" : app.description}</span>
                </td>
                <td className={cx(table.hideSm, table.hideUnder760)}>
                  {app.images.length > 0 ? (
                    <span className={cx("mono", s.image)} title={app.images.join("\n")}>
                      {app.images[0]}
                      {app.images.length > 1 && <span className="muted"> +{app.images.length - 1}</span>}
                    </span>
                  ) : (
                    <span className="muted">Encrypted</span>
                  )}
                </td>
                <td className={cx(table.right, running !== null && running < app.instances && s.short)}>
                  {running === null ? "…" : formatCount(running)}
                  <span className="muted"> / {formatCount(app.instances)}</span>
                </td>
                <td className={cx(table.right, table.hideSm)}>
                  {per ? (
                    <span title={`${cores(per.cores)}, ${memory(per.ramMb)} memory, ${bytes(per.hddGb)} storage`}>
                      {cores(per.cores)} · {memory(per.ramMb)}
                    </span>
                  ) : (
                    <span className="muted">Private</span>
                  )}
                </td>
                <td className={cx(table.right, left < SOON && s.short)}>{timeLeft(left)}</td>
                <td className={cx(table.hideSm, table.hideUnder900)}>
                  <button type="button" className={cx("mono", s.owner)} onClick={() => onOwner(app.owner)}>
                    {shorten(app.owner, 6, 4)}
                  </button>
                </td>
              </tr>
            );
          })}
          {after > 0 && (
            <tr className={nodes.spacer}>
              <td colSpan={6} style={{ height: after }} />
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}

export function AppsPage() {
  const search = useSearch({ from: "/apps" });
  const navigate = useNavigate({ from: "/apps" });
  const apps = useApps();
  const instances = useInstances();
  const registry = useRegistry();
  const tip = useFluxTip(apps.data);
  const change = (next: Partial<AppsSearch>) =>
    void navigate({
      search: (previous) => ({ ...previous, ...next }),
      replace: true,
      resetScroll: false,
      viewTransition: false,
    });

  // The field updates at once; the address bar follows when typing pauses.
  const [query, setQuery] = useState(search.q ?? "");
  const written = useRef(search.q ?? "");
  useEffect(() => {
    const next = search.q ?? "";
    if (next !== written.current) {
      written.current = next;
      setQuery(next);
    }
  }, [search.q]);
  useEffect(() => {
    if (query === written.current) return;
    const timer = setTimeout(() => {
      written.current = query;
      void navigate({
        search: (previous) => ({ ...previous, q: query || undefined }),
        replace: true,
        resetScroll: false,
        viewTransition: false,
      });
    }, 300);
    return () => clearTimeout(timer);
  }, [query, navigate]);
  const needle = useDeferredValue(query.trim().toLowerCase());

  const sort = search.sort ?? "new";
  const show: Show = search.show ?? "all";
  const owner = search.owner;

  const all: Row[] = useMemo(() => {
    const running = instances.data ? groupBy(instances.data, "name") : null;
    return (apps.data ?? []).map((app) => ({
      app,
      running: running ? (running.get(app.name)?.length ?? 0) : null,
      ends: expiryHeight(app.height, app.expire),
      per: resources(app),
    }));
  }, [apps.data, instances.data]);

  const rows = useMemo(
    () =>
      all
        .filter(({ app }) => !owner || app.owner === owner)
        .filter(({ app }) => show === "all" || app.private === (show === "private"))
        .filter(
          ({ app }) =>
            !needle ||
            app.name.toLowerCase().includes(needle) ||
            app.description.toLowerCase().includes(needle) ||
            app.images.some((image) => image.toLowerCase().includes(needle)) ||
            app.owner.toLowerCase() === needle,
        )
        .sort((a, b) => SORTS[sort](a, b) || a.app.name.localeCompare(b.app.name)),
    [all, owner, show, needle, sort],
  );

  const asked = all.reduce((n, r) => n + r.app.instances, 0);
  const running = instances.data?.length;
  const hosts = instances.data ? new Set(instances.data.map((i) => i.ip)).size : null;
  const total = registry.data?.nodes.length;
  const hidden = all.filter((r) => r.app.private).length;
  const lapsing = all.filter((r) => r.ends - tip < SOON).length;

  return (
    <div className={shell.page}>
      <PageHeader kicker={<Badge tone="info">Live from FluxOS</Badge>} title="Apps" aside={<CloudTabs />}>
        Everything deployed on the Flux cloud, what it asks for and where it runs. Read from FluxOS, not from the chain.
      </PageHeader>

      {apps.isError && !apps.data && <ErrorState error={apps.error} retry={() => apps.refetch()} />}

      <dl className={block.summary}>
        <div>
          <dt>Apps</dt>
          <dd>{apps.data ? formatCount(all.length) : <Skeleton width={90} height={26} />}</dd>
        </div>
        <div>
          <dt>Copies running</dt>
          <dd>{running !== undefined ? formatCount(running) : <Skeleton width={90} height={26} />}</dd>
          <dd className={s.hint}>{apps.data ? `${formatCount(asked)} asked for` : " "}</dd>
        </div>
        <div>
          <dt>Nodes running apps</dt>
          <dd>{hosts !== null ? formatCount(hosts) : <Skeleton width={90} height={26} />}</dd>
          <dd className={s.hint}>
            {hosts !== null && total ? `${formatPercent(hosts / total, 0)} of all nodes` : " "}
          </dd>
        </div>
        <div>
          <dt>Private specifications</dt>
          <dd>
            {apps.data ? formatPercent(hidden / Math.max(1, all.length), 0) : <Skeleton width={70} height={26} />}
          </dd>
          <dd className={s.hint}>Encrypted for the nodes that run them</dd>
        </div>
        <div>
          <dt>Expiring within a week</dt>
          <dd>{apps.data ? formatCount(lapsing) : <Skeleton width={70} height={26} />}</dd>
        </div>
      </dl>

      <Panel
        flush
        title="Directory"
        subtitle={
          owner ? (
            <span className={s.ownerFilter}>
              {formatCount(rows.length)} apps owned by <span className="mono">{shorten(owner, 8, 6)}</span>
              <button type="button" onClick={() => change({ owner: undefined })} aria-label="Show every owner">
                <X size={13} />
              </button>
            </span>
          ) : (
            `${formatCount(rows.length)} ${rows.length === 1 ? "app" : "apps"}`
          )
        }
        actions={
          <div className={nodes.filters}>
            <input
              type="search"
              className={nodes.search}
              placeholder="Name, image or owner"
              aria-label="Filter apps"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
            <Segmented<Show>
              label="Show"
              value={show}
              onChange={(value) => change({ show: value === "all" ? undefined : value })}
              options={[
                { value: "all", label: "All" },
                { value: "public", label: "Public" },
                { value: "private", label: "Private" },
              ]}
            />
            <Segmented<AppSort>
              label="Sort by"
              value={sort}
              onChange={(value) => change({ sort: value === "new" ? undefined : value })}
              options={APP_SORTS.map((value) => ({ value, label: SORT_LABELS[value] }))}
            />
          </div>
        }
      >
        {!apps.data ? (
          <Skeleton height={420} />
        ) : rows.length === 0 ? (
          <EmptyState title="No app matches" />
        ) : (
          <AppTable rows={rows} tip={tip} onOwner={(value) => change({ owner: value })} />
        )}
      </Panel>
    </div>
  );
}
