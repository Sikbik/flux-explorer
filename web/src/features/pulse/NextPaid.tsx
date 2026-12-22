import { Link } from "@tanstack/react-router";
import { hostOf, placeName, useLocations } from "@/app/locations";
import { useStatus } from "@/app/queries";
import { TIER_INFO, tierRewardAt } from "@/chain/protocol";
import { formatFlux } from "@/chain/units";
import { TIERS } from "@/data/contract";
import { HexMark, Skeleton, shorten, tierColor } from "@/ui/primitives";
import s from "./pulse.module.css";

/** The three nodes the next block will pay, known in advance from the payment queues. */
export function NextPaid() {
  const status = useStatus();
  const locations = useLocations();
  const height = status.data?.height;

  return (
    <section className={s.nextPaid} aria-label="Paid by the next block">
      {TIERS.map((tier) => {
        const node = status.data?.nextPayees[tier];
        const reward = height ? tierRewardAt(height + 1, tier) : null;
        const place = placeName(locations.data?.get(hostOf(node?.ip)));
        const body = (
          <>
            <span className={s.nextTier}>
              <HexMark color={tierColor(tier)} />
              {TIER_INFO[tier].name} is next
              <span className={s.nextReward}>{reward ? `+${formatFlux(reward)}` : ""}</span>
            </span>
            {status.isPending ? (
              <Skeleton width={140} height={14} />
            ) : (
              <span className={s.nextNode}>{node ? (place ?? node.ip ?? shorten(node.collateral)) : "Not known"}</span>
            )}
          </>
        );
        return node ? (
          <Link
            key={tier}
            to="/node/$collateral"
            params={{ collateral: node.collateral }}
            className={s.nextCard}
            style={{ ["--tier" as string]: tierColor(tier) }}
          >
            {body}
          </Link>
        ) : (
          <div key={tier} className={s.nextCard} style={{ ["--tier" as string]: tierColor(tier) }}>
            {body}
          </div>
        );
      })}
    </section>
  );
}
