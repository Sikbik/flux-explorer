/** What a FLUX is worth today, and how the last month went. */
import { Link } from "@tanstack/react-router";
import { useDailyPrices } from "@/app/prices";
import { changeSince, formatPrice, latestPrice } from "@/prices/daily";
import { Change } from "@/ui/primitives";
import { Sparkline } from "@/viz/Sparkline";
import s from "./pulse.module.css";

export function PriceLine() {
  const daily = useDailyPrices().data;
  const price = daily ? latestPrice(daily) : null;
  if (!daily || price === null) return null;
  const week = changeSince(daily, 7);
  return (
    <Link to="/supply" hash="price" className={s.price}>
      <span className={s.priceLabel}>FLUX price</span>
      <span className={s.priceNow}>{formatPrice(price)}</span>
      {week !== null && (
        <span className={s.priceChange}>
          <Change by={week} /> in 7 days
        </span>
      )}
      <span className={s.priceShape}>
        <Sparkline values={daily.close.slice(-30)} />
      </span>
    </Link>
  );
}
