/** The hardware FluxOS measured on one node, and how much of it apps have reserved. */
import { bandwidth, bytes } from "@/fluxos/format";
import { useCapacity } from "@/fluxos/queries";
import { EmptyState, Meter, Panel, Skeleton } from "@/ui/primitives";
import s from "./node.module.css";

export function Hardware({ ip }: { ip: string }) {
  const capacity = useCapacity();
  const node = capacity.data?.find((n) => n.ip === ip);

  return (
    <Panel title="Hardware" subtitle={node?.fluxos ? `FluxOS ${node.fluxos}, from its own benchmark` : "From FluxOS"}>
      {capacity.isPending ? (
        <Skeleton height={180} />
      ) : capacity.isLoadingError ? (
        <EmptyState title="FluxOS figures are unavailable right now" />
      ) : !node ? (
        <EmptyState title="FluxOS has no benchmark for this node" />
      ) : (
        <>
          <dl className={s.hardware}>
            {[
              {
                label: "CPU cores",
                value: String(node.cores),
                used: node.reservedCores / node.cores,
                reserved: `${Number(node.reservedCores.toFixed(1))} reserved`,
              },
              {
                label: "Memory",
                value: bytes(node.ramGb),
                used: node.reservedRamGb / Math.max(1, node.ramGb),
                reserved: `${bytes(node.reservedRamGb)} reserved`,
              },
              {
                label: "Storage",
                value: bytes(node.storageGb),
                used: node.reservedStorageGb / Math.max(1, node.storageGb),
                reserved: `${bytes(node.reservedStorageGb)} reserved`,
              },
            ].map((row) => (
              <div key={row.label}>
                <dt>{row.label}</dt>
                <dd>
                  {row.value}
                  <Meter fraction={row.used} label={`${row.label} reserved by apps`} />
                  <span className="muted">{row.reserved}</span>
                </dd>
              </div>
            ))}
          </dl>
          <p className={s.speed}>
            <span>{bandwidth(node.down)} down</span>
            <span>{bandwidth(node.up)} up</span>
          </p>
        </>
      )}
    </Panel>
  );
}
