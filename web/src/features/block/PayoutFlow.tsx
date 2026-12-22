/** The coinbase of a block, drawn as the four streams it pays. */
import { Link } from "@tanstack/react-router";
import { hostOf, placeName, useLocations } from "@/app/locations";
import { TIER_INFO } from "@/chain/protocol";
import { addZat, fluxNumber } from "@/chain/units";
import type { Payout } from "@/data/contract";
import { Amount, HexMark, shorten, tierColor } from "@/ui/primitives";
import s from "./block.module.css";

const ROW = 52;

const ROLE_LABEL: Record<Payout["role"], string> = {
  cumulus: "Cumulus node",
  nimbus: "Nimbus node",
  stratus: "Stratus node",
  dev: "Flux dev fund",
  miner: "Miner",
  fund: "Protocol fund",
};

const roleColor = (role: Payout["role"]) =>
  role === "cumulus" || role === "nimbus" || role === "stratus" ? tierColor(role) : "var(--accent-400)";

export function PayoutFlow({ payouts }: { payouts: Payout[] }) {
  const locations = useLocations();
  const total = addZat(...payouts.map((p) => p.value));
  const height = Math.max(1, payouts.length) * ROW;
  const widest = Math.max(1, ...payouts.map((p) => fluxNumber(p.value)));

  return (
    <div className={s.flow}>
      <div className={s.flowSource}>
        <span className="muted">Coinbase</span>
        <span className={s.flowTotal}>
          <Amount exact value={total} />
        </span>
      </div>
      <svg
        className={s.flowCurves}
        viewBox={`0 0 100 ${height}`}
        preserveAspectRatio="none"
        style={{ height }}
        aria-hidden="true"
      >
        {payouts.map((p, i) => {
          const y = i * ROW + ROW / 2;
          const width = 2 + (fluxNumber(p.value) / widest) * 12;
          const d = `M0,${height / 2} C55,${height / 2} 45,${y} 100,${y}`;
          return (
            <g key={`${p.role}-${p.address}-${p.value}`}>
              <path d={d} className={s.stream} style={{ stroke: roleColor(p.role), strokeWidth: width }} />
              <path d={d} className={s.sparks} style={{ stroke: roleColor(p.role), animationDelay: `${i * -0.35}s` }} />
            </g>
          );
        })}
      </svg>
      <ul className={s.flowTargets}>
        {payouts.map((p) => {
          const place = placeName(locations.data?.get(hostOf(p.node?.ip)));
          const tier = p.role === "cumulus" || p.role === "nimbus" || p.role === "stratus" ? p.role : null;
          return (
            <li key={`${p.role}-${p.address}-${p.value}`} style={{ height: ROW }}>
              <span className={s.flowRole}>
                {tier && <HexMark color={tierColor(tier)} />}
                {tier ? `${TIER_INFO[tier].name}` : ROLE_LABEL[p.role]}
                {p.node && (
                  <Link
                    to="/node/$collateral"
                    params={{ collateral: p.node.collateral }}
                    className={s.flowNode}
                    title={place ?? undefined}
                  >
                    {place ?? p.node.ip ?? "node"}
                  </Link>
                )}
              </span>
              <span className={s.flowAmount}>
                <Amount exact value={p.value} sign />
              </span>
              {p.address ? (
                <Link
                  to="/address/$address"
                  params={{ address: p.address }}
                  className={`mono ${s.flowAddress}`}
                  title={p.address}
                >
                  {shorten(p.address, 8, 6)}
                </Link>
              ) : (
                <span className={`muted ${s.flowAddress}`}>No address</span>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
