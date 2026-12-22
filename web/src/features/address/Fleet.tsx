/** The FluxNodes that pay their rewards to an address. */
import { Link } from "@tanstack/react-router";
import { hostOf, placeName, useLocations } from "@/app/locations";
import { useRegistry, useStatus } from "@/app/queries";
import { dailyEarnings, payoutEtaSeconds, TIER_INFO } from "@/chain/protocol";
import { formatCount } from "@/chain/units";
import { type NodeEntry, TIERS } from "@/data/contract";
import { formatDuration } from "@/lib/time";
import { Amount, HexMark, Panel, Stat, shorten, tierColor } from "@/ui/primitives";
import s from "./address.module.css";

export function useFleet(address: string): NodeEntry[] {
  const registry = useRegistry();
  return registry.data?.nodes.filter((n) => n.address === address) ?? [];
}

export function Fleet({
  nodes,
  title = "FluxNodes paid to this address",
  subtitle = "Payment address in the node registry",
}: {
  nodes: NodeEntry[];
  title?: string;
  subtitle?: string;
}) {
  const status = useStatus();
  const locations = useLocations();
  const height = status.data?.height;
  const counts = status.data?.nodes;
  const collateral = nodes.reduce((a, n) => a + TIER_INFO[n.tier].collateral, 0n);
  const daily = height && counts ? nodes.reduce((a, n) => a + dailyEarnings(height, n.tier, counts), 0n) : null;
  const next = nodes.reduce<NodeEntry | null>((best, n) => (!best || n.rank < best.rank ? n : best), null);
  const sorted = [...nodes].sort((a, b) => a.rank - b.rank);
  const countries = new Set(nodes.map((n) => locations.data?.get(hostOf(n.ip))?.countryCode).filter(Boolean));

  return (
    <Panel title={title} subtitle={subtitle} live>
      <div className={s.fleetStats}>
        <Stat
          label="Nodes"
          value={formatCount(nodes.length)}
          hint={TIERS.map((t) => `${nodes.filter((n) => n.tier === t).length} ${TIER_INFO[t].name}`)
            .filter((v) => !v.startsWith("0 "))
            .join(", ")}
        />
        <Stat label="Collateral they lock" value={<Amount value={collateral} compact />} />
        <Stat
          label="Earns about, per day"
          value={daily !== null ? <Amount value={daily} /> : "…"}
          hint="From queue length and today's reward"
        />
        <Stat
          label="Next payment"
          value={next ? `in ${formatDuration(payoutEtaSeconds(next.rank))}` : "…"}
          hint={
            countries.size > 0
              ? `Nodes in ${countries.size} ${countries.size === 1 ? "country" : "countries"}`
              : undefined
          }
        />
      </div>
      <ul className={s.hive}>
        {sorted.slice(0, 600).map((n) => {
          const place = placeName(locations.data?.get(hostOf(n.ip)));
          return (
            <li key={n.collateral}>
              <Link
                to="/node/$collateral"
                params={{ collateral: n.collateral }}
                title={`${TIER_INFO[n.tier].name} ${n.ip || shorten(n.collateral)}${place ? `, ${place}` : ""}: paid in about ${formatDuration(payoutEtaSeconds(n.rank))}`}
                aria-label={`${TIER_INFO[n.tier].name} node ${n.ip}`}
                style={{ ["--shade" as string]: 0.35 + 0.65 * (1 - n.rank / Math.max(1, counts?.[n.tier] ?? 1)) }}
              >
                <HexMark color={tierColor(n.tier)} size={16} />
              </Link>
            </li>
          );
        })}
      </ul>
      {sorted.length > 600 && <p className="muted">Showing the 600 nodes paid soonest.</p>}
      <p className={s.hiveNote}>
        <HexMark color="var(--text-2)" /> Brighter hexagons are paid sooner.
      </p>
    </Panel>
  );
}
