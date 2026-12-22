import { Link } from "@tanstack/react-router";
import { AnimatePresence, motion } from "motion/react";
import { hostOf, placeName, useLocations } from "@/app/locations";
import { useRecentBlocks } from "@/app/queries";
import { TIER_INFO } from "@/chain/protocol";
import { formatCount, formatFlux } from "@/chain/units";
import { useReducedMotion } from "@/lib/hooks";
import { ErrorState, HexMark, Skeleton, TimeAgo, tierColor } from "@/ui/primitives";
import { KindBar } from "@/viz/bars";
import s from "./pulse.module.css";

export function BlockStream({ count = 5 }: { count?: number }) {
  const blocks = useRecentBlocks();
  const locations = useLocations();
  const reduced = useReducedMotion();

  return (
    <div className={s.stream}>
      <div className={s.streamHead}>
        <h2>Latest blocks</h2>
        <Link to="/blocks">All blocks</Link>
      </div>
      {blocks.isPending &&
        Array.from({ length: count }, (_, i) => `slot-${i}`).map((key) => <Skeleton key={key} height={86} />)}
      {blocks.isError && <ErrorState error={blocks.error} retry={() => blocks.refetch()} />}
      <ol className={s.streamList}>
        <AnimatePresence initial={false}>
          {blocks.data?.items.slice(0, count).map((block) => {
            const producer = block.producer;
            const place = placeName(locations.data?.get(hostOf(producer?.ip)));
            return (
              <motion.li
                key={block.hash}
                layout={!reduced}
                initial={reduced ? false : { opacity: 0, y: -18, scale: 0.97 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, transition: { duration: 0.2 } }}
                transition={{ type: "spring", stiffness: 380, damping: 34 }}
              >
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
              </motion.li>
            );
          })}
        </AnimatePresence>
      </ol>
    </div>
  );
}
