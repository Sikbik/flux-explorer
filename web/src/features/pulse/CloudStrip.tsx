/** The cloud the FluxNodes form, in four numbers. */
import { Link } from "@tanstack/react-router";
import { useRef } from "react";
import { formatCount, formatPercent } from "@/chain/units";
import { bandwidth, bytes } from "@/fluxos/format";
import { useCapacity } from "@/fluxos/queries";
import { totals } from "@/fluxos/summary";
import { useOnScreen } from "@/lib/hooks";
import { Panel, Skeleton } from "@/ui/primitives";
import s from "./pulse.module.css";

export function CloudStrip() {
  const ref = useRef<HTMLDivElement>(null);
  // Fetched only once someone scrolls near it.
  const near = useOnScreen(ref, "400px");
  const capacity = useCapacity(near);
  const all = capacity.data ? totals(capacity.data) : null;

  const facts = all
    ? [
        {
          label: "CPU cores",
          value: formatCount(all.cores),
          hint: `${formatPercent(all.reservedCores / all.cores, 0)} reserved by apps`,
        },
        {
          label: "Memory",
          value: bytes(all.ramGb),
          hint: `${formatPercent(all.reservedRamGb / all.ramGb, 0)} reserved`,
        },
        {
          label: "Storage",
          value: bytes(all.storageGb),
          hint: `${formatPercent(all.reservedStorageGb / all.storageGb, 0)} reserved`,
        },
        { label: "Download", value: bandwidth(all.down), hint: "across all nodes" },
      ]
    : null;

  return (
    <div ref={ref}>
      <Panel
        title="The cloud underneath"
        subtitle="What FluxNodes offer to apps, from FluxOS"
        actions={<Link to="/cloud">Explore Flux Cloud</Link>}
      >
        {capacity.isLoadingError ? (
          <p className="muted">FluxOS figures are unavailable right now.</p>
        ) : facts ? (
          <dl className={s.cloud}>
            {facts.map((f) => (
              <div key={f.label}>
                <dt>{f.label}</dt>
                <dd>{f.value}</dd>
                <span>{f.hint}</span>
              </div>
            ))}
          </dl>
        ) : (
          <Skeleton height={80} />
        )}
      </Panel>
    </div>
  );
}
