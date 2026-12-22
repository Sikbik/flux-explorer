/**
 * Lists that move the way a feed does: a new item drops in and the others slide to their new places, with the
 * browser's own animations.
 */
import { useLayoutEffect, useRef } from "react";

/** The same spring as `--ease-spring`. */
const SPRING = "linear(0, 0.07 4%, 0.25 9%, 0.55 18%, 0.79 27%, 0.93 36%, 1.01 45%, 1.025 56%, 1.012 70%, 1)";
const TIMING: KeyframeAnimationOptions = { duration: 440, easing: SPRING };

/**
 * For a list whose items carry `data-key`. `order` is anything that changes when the items do.
 */
export function useShifting<T extends HTMLElement>(order: string, still: boolean) {
  const list = useRef<T>(null);
  const places = useRef(new Map<string, number>());

  // biome-ignore lint/correctness/useExhaustiveDependencies: `order` says when the items moved.
  useLayoutEffect(() => {
    const items = [...(list.current?.children ?? [])] as HTMLElement[];
    const before = places.current;
    places.current = new Map(items.map((item) => [item.dataset.key ?? "", item.offsetTop]));
    // Nothing to compare with yet, or nothing to add: the list simply appears.
    if (still || before.size === 0) return;
    for (const item of items) {
      const was = before.get(item.dataset.key ?? "");
      if (was === undefined) {
        item.animate(
          [
            { opacity: 0, transform: "translateY(-18px) scale(0.97)" },
            { opacity: 1, transform: "none" },
          ],
          TIMING,
        );
      } else if (was !== item.offsetTop) {
        item.animate([{ transform: `translateY(${was - item.offsetTop}px)` }, { transform: "none" }], TIMING);
      }
    }
  }, [order, still]);

  return list;
}
