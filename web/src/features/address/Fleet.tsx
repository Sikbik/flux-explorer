/** The FluxNodes that pay their rewards to an address. */
import { Link } from "@tanstack/react-router";
import { hostOf, placeName, useLocations } from "@/app/locations";
import { usePriceNow } from "@/app/prices";
import { useRegistry, useStatus, useTip } from "@/app/queries";
import { dailyEarnings, payoutEtaSeconds, queuePlace, TIER_INFO } from "@/chain/protocol";
import { formatCount } from "@/chain/units";
import { type NodeEntry, TIERS, type Tier } from "@/data/contract";
import { formatDuration } from "@/lib/time";
import { worth } from "@/prices/daily";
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
  const height = useTip() || undefined;
  const price = usePriceNow();
  const counts = status.data?.nodes;
  const collateral = nodes.reduce((a, n) => a + TIER_INFO[n.tier].collateral, 0n);
  const daily = height && counts ? nodes.reduce((a, n) => a + dailyEarnings(height, n.tier, counts), 0n) : null;
  // Ranks are as of the registry's height; each block since has moved every queue up by one.
  const registry = useRegistry();
  const readAt = registry.data?.height;
  const blocksSince = height && readAt ? height - readAt : 0;
  const sizeOf = (tier: Tier) => registry.data?.nodes.filter((n) => n.tier === tier).length ?? counts?.[tier] ?? 0;
  const sizes = { cumulus: sizeOf("cumulus"), nimbus: sizeOf("nimbus"), stratus: sizeOf("stratus") };
  const placeOf = (n: NodeEntry) => queuePlace(n.rank, sizes[n.tier], blocksSince);
  const sorted = [...nodes].sort((a, b) => placeOf(a) - placeOf(b));
  const next = sorted[0] ?? null;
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
        <Stat
          label="Collateral they lock"
          value={<Amount value={collateral} compact />}
          hint={price !== null ? worth(collateral, price) : undefined}
        />
        <Stat
          label="Earns about, per day"
          value={daily !== null ? <Amount value={daily} /> : "…"}
          hint={
            daily !== null && price !== null
              ? `${worth(daily, price)}, from queue length and today's reward`
              : "From queue length and today's reward"
          }
        />
        <Stat
          label="Next payment"
          value={next ? `in ${formatDuration(payoutEtaSeconds(placeOf(next) - 1))}` : "…"}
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
                title={`${TIER_INFO[n.tier].name} ${n.ip || shorten(n.collateral)}${place ? `, ${place}` : ""}: paid in about ${formatDuration(payoutEtaSeconds(placeOf(n) - 1))}`}
                aria-label={`${TIER_INFO[n.tier].name} node ${n.ip}`}
                style={{ ["--shade" as string]: 0.35 + 0.65 * (1 - (placeOf(n) - 1) / Math.max(1, sizes[n.tier])) }}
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
