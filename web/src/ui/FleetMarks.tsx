/** Beside an address in a list: the FluxNodes it is paid for, one hexagon and count per tier. */
import { useMemo } from "react";
import { useRegistry } from "@/app/queries";
import { formatCount } from "@/chain/units";
import { type NodeEntry, TIERS, type Tier } from "@/data/contract";
import { HexMark, tierColor } from "./primitives";
import s from "./ui.module.css";

export type TierTally = Record<Tier, number>;

/** How many nodes of each tier every payment address runs. */
export function tallyFleets(nodes: readonly NodeEntry[]): Map<string, TierTally> {
  const fleets = new Map<string, TierTally>();
  for (const node of nodes) {
    if (!node.address) continue;
    let tally = fleets.get(node.address);
    if (!tally) {
      tally = { cumulus: 0, nimbus: 0, stratus: 0 };
      fleets.set(node.address, tally);
    }
    tally[node.tier]++;
  }
  return fleets;
}

export function useFleetTallies(): ReadonlyMap<string, TierTally> {
  const registry = useRegistry();
  return useMemo(() => tallyFleets(registry.data?.nodes ?? []), [registry.data]);
}

export function FleetMarks({ tally }: { tally: TierTally | undefined }) {
  if (!tally) return null;
  const tiers = TIERS.filter((tier) => tally[tier] > 0);
  const spoken = tiers.map((tier) => `${formatCount(tally[tier])} ${tier}`).join(", ");
  return (
    <span className={s.fleet} title={`FluxNodes paid here: ${spoken}`}>
      <span className="sr-only">FluxNodes paid here: {spoken}</span>
      {tiers.map((tier) => (
        <span key={tier} aria-hidden="true">
          <HexMark color={tierColor(tier)} size={9} />
          {formatCount(tally[tier])}
        </span>
      ))}
    </span>
  );
}
