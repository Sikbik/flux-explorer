/** A FluxNode start or confirmation: a node telling the chain it is alive. */
import { Link } from "@tanstack/react-router";
import { hostOf, placeName, useLocations } from "@/app/locations";
import { useRegistry } from "@/app/queries";
import { CONFIRM_EXPIRY_BLOCKS, PON_HEIGHT, START_EXPIRY_BLOCKS, TIER_INFO } from "@/chain/protocol";
import { formatCount } from "@/chain/units";
import type { FluxNodeOp } from "@/data/contract";
import { Hash, HexMark, Moment, Panel, tierColor } from "@/ui/primitives";
import s from "./tx.module.css";

export function NodeOp({ op, height }: { op: FluxNodeOp; height?: number }) {
  // The block limits below are today's; before proof of node, blocks came at another pace.
  const older = height !== undefined && height < PON_HEIGHT;
  const registry = useRegistry();
  const locations = useLocations();
  const node = registry.data?.nodes.find((n) => n.collateral === op.collateral);
  const tier = op.tier ?? node?.tier ?? null;
  const ip = op.ip ?? node?.ip ?? null;
  const location = locations.data?.get(hostOf(ip));

  return (
    <Panel
      title={op.type === "start" ? "A node asks to join" : "A node proves it is alive"}
      subtitle={
        op.type === "start"
          ? older
            ? "It had to be confirmed soon after to enter the network."
            : `It must be confirmed within ${formatCount(START_EXPIRY_BLOCKS)} blocks to enter the network.`
          : older
            ? "Confirmed nodes had to send these regularly to stay."
            : `Confirmed nodes must send one of these at least every ${formatCount(CONFIRM_EXPIRY_BLOCKS)} blocks to stay.`
      }
      live
    >
      <div className={s.op}>
        <span className={s.beat} style={{ ["--tier" as string]: tierColor(tier) }} aria-hidden="true">
          <HexMark color={tierColor(tier)} size={44} />
        </span>
        <dl className={s.kv}>
          <dt>Node</dt>
          <dd>
            <Link to="/node/$collateral" params={{ collateral: op.collateral }}>
              {tier ? `${TIER_INFO[tier].name} node` : "FluxNode"}
              {location ? ` in ${placeName(location)}` : ""}
            </Link>
          </dd>
          <dt>Collateral</dt>
          <dd>
            <Hash value={op.collateral} lead={12} tail={10} />
          </dd>
          {ip && (
            <>
              <dt>IP</dt>
              <dd className="mono">{ip}</dd>
            </>
          )}
          {op.updateType && (
            <>
              <dt>Type</dt>
              <dd>{op.updateType === "initial" ? "First confirmation" : "Renewal"}</dd>
            </>
          )}
          {op.signTime && (
            <>
              <dt>Signed</dt>
              <dd>
                <Moment time={op.signTime} />
              </dd>
            </>
          )}
          {op.benchmarkTime && (
            <>
              <dt>Benchmarked</dt>
              <dd>
                <Moment time={op.benchmarkTime} />
              </dd>
            </>
          )}
        </dl>
      </div>
    </Panel>
  );
}
