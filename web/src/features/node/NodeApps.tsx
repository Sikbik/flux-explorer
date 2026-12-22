/** The apps FluxOS is running on one node right now. */
import { Link } from "@tanstack/react-router";
import { useInstances } from "@/fluxos/queries";
import { formatDuration, useNow } from "@/lib/time";
import { EmptyState, ErrorState, Panel, Skeleton } from "@/ui/primitives";
import s from "./node.module.css";

export function NodeApps({ ip }: { ip: string }) {
  const instances = useInstances();
  const now = useNow();
  const here = instances.data?.filter((i) => i.ip === ip).sort((a, b) => a.name.localeCompare(b.name));

  return (
    <Panel
      title="Apps running here"
      subtitle={
        here && here.length > 0 ? `${here.length === 1 ? "1 app" : `${here.length} apps`}, from FluxOS` : "From FluxOS"
      }
    >
      {instances.isError && !here ? (
        <ErrorState error={instances.error} retry={() => instances.refetch()} />
      ) : !here ? (
        <Skeleton height={80} />
      ) : here.length === 0 ? (
        <EmptyState title="No apps running here right now" />
      ) : (
        <ul className={s.apps}>
          {here.map((i) => (
            <li key={i.name}>
              <Link to="/apps/$name" params={{ name: i.name }} title={i.name}>
                {i.name}
              </Link>
              {i.since !== null && (
                <span className="muted">
                  running{" "}
                  {formatDuration(now - i.since)
                    .split(" ")
                    .slice(0, 2)
                    .join(" ")}
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}
