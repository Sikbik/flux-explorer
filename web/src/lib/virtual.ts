/**
 * Only the rows in view of a long list are drawn. On a wide screen the list scrolls in a box of its own, under
 * its sticky head; on a phone it is part of the page, so that a finger never gets caught in it.
 */
import { useVirtualizer, useWindowVirtualizer } from "@tanstack/react-virtual";
import { useLayoutEffect, useRef, useState } from "react";
import { usePhone } from "./hooks";

export function useListRows({ count, size, overscan }: { count: number; size: number; overscan: number }) {
  // The virtualizer keeps mutable state that memoization would freeze.
  "use no memo";
  const box = useRef<HTMLDivElement>(null);
  const phone = usePhone();
  const [top, setTop] = useState(0);
  // Where the list begins on the page, which what stands above it decides.
  useLayoutEffect(() => {
    if (!phone || !box.current) return;
    const at = box.current.getBoundingClientRect().top + window.scrollY;
    if (Math.abs(at - top) > 1) setTop(at);
  });
  const estimateSize = () => size;
  const inBox = useVirtualizer({ count, getScrollElement: () => box.current, estimateSize, overscan, enabled: !phone });
  const inPage = useWindowVirtualizer({ count, estimateSize, overscan, enabled: phone, scrollMargin: top });
  const list = phone ? inPage : inBox;
  const margin = phone ? top : 0;
  const items = list.getVirtualItems();
  const last = items.at(-1);
  return {
    /** the element that holds the list */
    box,
    items,
    /** the height of the rows left out above and below those drawn */
    before: items[0] ? items[0].start - margin : 0,
    after: last ? list.getTotalSize() - (last.end - margin) : 0,
  };
}
