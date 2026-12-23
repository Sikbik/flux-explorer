/**
 * A long list that starts short. On a wide screen all of it opens in a box that scrolls on its own, so what
 * follows stays close; on a phone it grows in the page, a stretch at a time.
 */
import { useRef, useState } from "react";
import { formatCount } from "@/chain/units";
import { usePhone } from "@/lib/hooks";
import { Button } from "./primitives";
import table from "./table.module.css";

/** How many more a phone shows at a time. */
const STEP = 25;
/** Room above a list for the site's header and the list's own heading. */
const CLEAR = 120;

export function useExpand(total: number, few: number) {
  const phone = usePhone();
  const [steps, setSteps] = useState(0);
  const anchor = useRef<HTMLDivElement>(null);
  const shown = steps === 0 ? Math.min(few, total) : phone ? Math.min(few + steps * STEP, total) : total;
  const close = () => {
    setSteps(0);
    // Back to where the list begins, if it closed out of sight above.
    requestAnimationFrame(() => {
      const list = anchor.current;
      if (!list || list.getBoundingClientRect().top >= CLEAR) return;
      list.style.scrollMarginTop = `${CLEAR}px`;
      list.scrollIntoView();
    });
  };
  return {
    /** put on the element holding the list */
    anchor,
    shown,
    /** open and scrolling in its own box */
    boxed: steps > 0 && !phone,
    /** the buttons below the list, or nothing if all of it fits */
    buttons:
      total > few ? (
        <div className={table.more}>
          <Button onClick={() => (shown < total ? setSteps(steps + 1) : close())} aria-expanded={steps > 0}>
            {shown === total
              ? "Show fewer"
              : phone
                ? `Show ${formatCount(Math.min(STEP, total - shown))} more`
                : `Show all ${formatCount(total)}`}
          </Button>
          {steps > 0 && shown < total && <Button onClick={close}>Show fewer</Button>}
        </div>
      ) : null,
  };
}
