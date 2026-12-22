/** Shown where the current data source cannot answer, with a way to see the feature anyway. */
import { DatabaseZap } from "lucide-react";
import { SourceFallback, useSource } from "@/app/source";
import { EmptyState } from "./primitives";

export function NeedsIndex({ what }: { what: string }) {
  const source = useSource();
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
