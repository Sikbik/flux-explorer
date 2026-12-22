/** Shown where the current data source cannot answer, with a way to see the feature anyway. */
import { DatabaseZap } from "lucide-react";
import { useStatus } from "@/app/queries";
import { SourceFallback, useSource } from "@/app/source";
import { formatCount, formatPercent } from "@/chain/units";
import { EmptyState, Meter } from "./primitives";
import s from "./ui.module.css";

export function NeedsIndex({ what }: { what: string }) {
  const source = useSource();
  const status = useStatus().data;
  const index = source.id === "rattle" ? status?.index : undefined;

  if (status && index && !index.ready) {
    const done = Math.min(1, index.height / Math.max(1, status.height));
    return (
      <EmptyState
        icon={<DatabaseZap className={s.stateIcon} strokeWidth={1.25} />}
        title={`${what} is not ready yet`}
        action={
          <div className={s.progress}>
            <Meter fraction={done} label="Explorer index" />
            <span>
              Block {formatCount(index.height)} of {formatCount(status.height)}
            </span>
          </div>
        }
      >
        The node behind this site is building its explorer index, and is {formatPercent(done, 0)} of the way. This page
        fills in by itself.
      </EmptyState>
    );
  }

  return (
    <EmptyState
      icon={<DatabaseZap size={44} strokeWidth={1.25} />}
      title={`${what} needs the fluxd-rattle explorer index`}
      action={<SourceFallback />}
    >
      {source.id === "rattle"
        ? "The node behind this site runs without its explorer index. Blocks and FluxNodes work without it."
        : `${source.label} does not provide this. A fluxd-rattle node with its explorer index switched on does.`}
    </EmptyState>
  );
}
