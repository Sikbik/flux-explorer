import { Link } from "@tanstack/react-router";
import { hostOf, placeName, useLocations } from "@/app/locations";
import { useRecentBlocks } from "@/app/queries";
import { TIER_INFO } from "@/chain/protocol";
import { formatCount, formatFlux } from "@/chain/units";
import { useShifting } from "@/lib/flip";
import { useReducedMotion } from "@/lib/hooks";
import { ErrorState, HexMark, Skeleton, TimeAgo, tierColor } from "@/ui/primitives";
import { KindBar } from "@/viz/bars";
import s from "./pulse.module.css";

export function BlockStream({ count = 5 }: { count?: number }) {
  const blocks = useRecentBlocks();
  const locations = useLocations();
  const reduced = useReducedMotion();
  const shown = blocks.data?.items.slice(0, count) ?? [];
  const list = useShifting<HTMLOListElement>(shown.map((block) => block.hash).join(), reduced);

  return (
    <div className={s.stream}>
      <div className={s.streamHead}>
        <h2>Latest blocks</h2>
        <Link to="/blocks">All blocks</Link>
      </div>
      {blocks.isPending &&
        Array.from({ length: count }, (_, i) => `slot-${i}`).map((key) => <Skeleton key={key} height={86} />)}
      {blocks.isError && <ErrorState error={blocks.error} retry={() => blocks.refetch()} />}
      <ol ref={list} className={s.streamList}>
        {shown.map((block) => {
          const producer = block.producer;
          const place = placeName(locations.data?.get(hostOf(producer?.ip)));
          return (
            <li key={block.hash} data-key={block.hash}>
              <Link to="/block/$id" params={{ id: String(block.height) }} className={s.blockCard}>
                <span className={s.cardTop}>
                  <span className={s.cardHeight}>{formatCount(block.height)}</span>
                  <TimeAgo time={block.time} className="muted" />
                </span>
                <span className={s.cardProducer}>
                  {producer ? (
                    <>
                      <HexMark color={tierColor(producer.tier)} />
                      {producer.tier ? TIER_INFO[producer.tier].name : "Node"}
                      {place ? ` in ${place}` : ""}
                    </>
                  ) : (
                    <span className="muted">{block.type === "pow" ? "Mined block" : "Unknown producer"}</span>
                  )}
                </span>
                <KindBar thin kinds={block.kinds} />
                <span className={s.cardFoot}>
                  <span>
                    {formatCount(block.txCount)} {block.txCount === 1 ? "transaction" : "transactions"}
                  </span>
                  <span>
                    {block.transferred === "0"
                      ? "no transfers"
                      : `${formatFlux(block.transferred, { compact: true, decimals: 2 })} FLUX moved`}
                  </span>
                </span>
              </Link>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
