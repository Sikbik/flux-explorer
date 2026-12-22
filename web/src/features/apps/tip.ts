/** The chain height that FluxOS figures are measured against. */
import { useStatus } from "@/app/queries";
import { useSource } from "@/app/source";
import type { AppInfo } from "@/fluxos/api";

export function useFluxTip(apps: readonly Pick<AppInfo, "height">[] | undefined): number {
  const source = useSource();
  const status = useStatus();
  // The newest specification is a floor: the simulator's blocks are not real ones.
  const newest = apps?.reduce((max, app) => Math.max(max, app.height), 0) ?? 0;
  return source.id === "demo" ? newest : Math.max(newest, status.data?.height ?? 0);
}
