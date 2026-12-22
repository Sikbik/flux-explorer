/** The latest blocks running along the bottom of the live view. */
import { Link } from "@tanstack/react-router";
import { hostOf, placeName, useLocations } from "@/app/locations";
import { useRecentBlocks } from "@/app/queries";
import { TIER_INFO } from "@/chain/protocol";
import { formatCount, formatFlux } from "@/chain/units";
import type { BlockSummary } from "@/data/contract";
import { HexMark, tierColor } from "@/ui/primitives";
import s from "./pulse.module.css";

function Item({ block, place, hidden }: { block: BlockSummary; place: string | null; hidden?: boolean }) {
  const producer = block.producer;
  return (
    <Link
      to="/block/$id"
      params={{ id: String(block.height) }}
      className={s.tickerItem}
      aria-hidden={hidden || undefined}
      tabIndex={hidden ? -1 : undefined}
    >
      <HexMark color={tierColor(producer?.tier)} size={8} />
      <strong>{formatCount(block.height)}</strong>
      <span>{producer?.tier ? TIER_INFO[producer.tier].name : "FluxNode"}</span>
      {place && <span>{place}</span>}
      <span>{formatCount(block.txCount)} tx</span>
      {block.transferred !== "0" && <span>{formatFlux(block.transferred, { compact: true, decimals: 2 })} FLUX</span>}
    </Link>
  );
}

export function Ticker() {
  const blocks = useRecentBlocks();
  const locations = useLocations();
  const items = blocks.data?.items.slice(0, 14) ?? [];
  if (items.length === 0) return null;
  const place = (b: BlockSummary) => placeName(locations.data?.get(hostOf(b.producer?.ip)));

  return (
    <nav className={s.ticker} aria-label="Latest blocks ticker">
      {/* Two copies make the loop seamless; the second is hidden from assistive technology. */}
      <div className={s.tickerTrack}>
        {items.map((b) => (
          <Item key={b.hash} block={b} place={place(b)} />
        ))}
        {items.map((b) => (
          <Item key={`again-${b.hash}`} block={b} place={place(b)} hidden />
        ))}
      </div>
    </nav>
  );
}
